'use strict';

import * as logger from 'firebase-functions/logger';
import { config } from '../config';
import * as admin from 'firebase-admin';
import * as requestPromise from '../request-helper';
import { executeWithTokenRetry } from './retry-helper';
import { isSuuntoSubscriptionKeyRejection } from './authorization-recovery';
import {
  getUserDeletionGuardState,
  UserDeletionGuardReadError,
} from '../shared/user-deletion-guard';
import { hasProAccess, PRO_REQUIRED_MESSAGE } from '../utils';
import { SERVICE_NAME, SUUNTOAPP_ACCESS_TOKENS_COLLECTION_NAME } from './constants';
import { toSuuntoAuthorizationHeader } from './authorization-header';



/**
 * Uploads an activity to Suunto app
 */
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { FUNCTIONS_MANIFEST } from '../../../shared/functions-manifest';
import { ALLOWED_CORS_ORIGINS, enforceAppCheck } from '../utils';
import { MAX_ACTIVITY_CALLABLE_UPLOAD_BYTES, MAX_ACTIVITY_CALLABLE_UPLOAD_BYTES_LABEL } from '../shared/activity-processing-config';
import { ServiceNames } from '@sports-alliance/sports-lib';
import {
  extractRefreshFailureDetails,
  isTerminalRefreshFailureForService,
} from '../service-auth-lifecycle';
import {
  isProviderOperationError,
  isTerminalServiceAuthError,
  isTransientProviderTransportError,
  ProviderOperation,
  ProviderOperationError,
  ProviderRetryMode,
  toProviderOperationLogDetails,
} from '../shared/provider-operation-error';
import { isServiceDisconnectPendingForUser } from '../service-disconnect-pending';
import { ProviderPendingDisconnectError } from '../shared/provider-pending-disconnect-error';
import { FUNCTION_SECRET_BINDINGS } from '../secrets';
import { recordSuccessfulActivityUpload } from '../activity-sync/upload-count';
import {
  ActivitySyncOutboundFingerprintSkippedForDeletedUserError,
  recordActivitySyncOutboundFingerprint,
} from '../activity-sync/outbound-fingerprint';

const SUUNTO_ALWAYS_TRANSIENT_STATUS_CODES = new Set([408, 502, 503, 504]);
const SUUNTO_MAX_TRANSIENT_RETRIES = 2;
const SUUNTO_TRANSIENT_BACKOFF_MS = 1000;
const SUUNTO_STATUS_POLL_DELAY_MS = 10_000;
const SUUNTO_MAX_STATUS_REQUEST_ATTEMPTS = 5;
const MAX_BASE64_ACTIVITY_UPLOAD_LENGTH = Math.ceil(MAX_ACTIVITY_CALLABLE_UPLOAD_BYTES / 3) * 4 + 4;
const SUUNTO_UPLOAD_ID_PATTERN = /^[A-Za-z0-9_-]{1,200}$/;
const SUUNTO_PROVIDER_USER_ID_MAX_LENGTH = 200;
const SUUNTO_BLOB_UPLOAD_URL_MAX_LENGTH = 8000;
const SUUNTO_BLOB_HEADER_NAME_PATTERN = /^[A-Za-z0-9-]{1,100}$/;
const SUUNTO_BLOB_HEADER_VALUE_MAX_LENGTH = 2000;
const SUUNTO_BLOB_HEADER_LIMIT = 50;

const SUUNTO_EXPLICIT_CONTENT_REJECTION_PATTERNS = [
  /\bunsupported\s+(?:activity|file|fit|payload|workout)\b/i,
  /\b(?:activity|file|fit|payload|workout)\s+(?:is\s+)?unsupported\b/i,
  /\b(?:invalid|malformed|corrupt(?:ed)?)\s+(?:activity|file|fit|payload|workout)\b/i,
  /\b(?:activity|file|fit|payload|workout)\s+(?:is\s+)?(?:invalid|malformed|corrupt(?:ed)?)\b/i,
];

function getStatusCode(error: unknown): number | undefined {
  const directStatusCode = (error as { statusCode?: unknown } | null)?.statusCode;

  if (typeof directStatusCode === 'number') {
    return directStatusCode;
  }

  const responseStatusCode = (error as { response?: { statusCode?: unknown } } | null)?.response?.statusCode;

  return typeof responseStatusCode === 'number' ? responseStatusCode : undefined;
}

function getSuuntoErrorMessage(error: unknown): string | undefined {
  const errorPayload = (error as any)?.error;

  if (typeof errorPayload === 'string') {
    return errorPayload;
  }

  if (typeof errorPayload?.message === 'string') {
    return errorPayload.message;
  }

  if (typeof errorPayload?.error === 'string') {
    return errorPayload.error;
  }

  if (typeof errorPayload?.error_description === 'string') {
    return errorPayload.error_description;
  }

  return undefined;
}

function normalizeSuuntoUploadId(value: unknown): string | null {
  const uploadId = `${value || ''}`.trim();

  return SUUNTO_UPLOAD_ID_PATTERN.test(uploadId) ? uploadId : null;
}

function normalizeSuuntoProviderUserId(value: unknown): string | null {
  const providerUserId = `${value || ''}`.trim();

  return providerUserId
    && providerUserId.length <= SUUNTO_PROVIDER_USER_ID_MAX_LENGTH
    && !providerUserId.includes('/')
    ? providerUserId
    : null;
}

function normalizeSuuntoBlobUploadUrl(value: unknown): string | null {
  const rawUrl = `${value || ''}`.trim();

  if (!rawUrl || rawUrl.length > SUUNTO_BLOB_UPLOAD_URL_MAX_LENGTH) {
    return null;
  }

  try {
    const parsedUrl = new URL(rawUrl);

    return parsedUrl.protocol === 'https:' && !parsedUrl.username && !parsedUrl.password
      ? rawUrl
      : null;
  } catch {
    return null;
  }
}

function responseValueType(value: unknown): string {
  return value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
}

function suuntoInitializationDiagnostics(
  response: unknown,
  metadata: requestPromise.ResponseMetadata | null,
  requestStartedAtMs: number,
) {
  const fields = response && typeof response === 'object' && !Array.isArray(response)
    ? response as Record<string, unknown> : {};

  const mediaType = metadata?.contentType?.split(';', 1)[0].trim().toLowerCase();

  const contentTypeCategory = !mediaType ? 'missing'
    : ['application/json', 'application/problem+json', 'text/html', 'text/plain'].includes(mediaType)
      ? mediaType : 'other';

  return {
    statusCode: metadata?.statusCode ?? null,
    contentTypeCategory,
    responseType: responseValueType(response),
    uploadIdType: responseValueType(fields.id),
    uploadUrlType: responseValueType(fields.url),
    uploadHeadersType: responseValueType(fields.headers),
    uploadIdValid: !!normalizeSuuntoUploadId(fields.id),
    uploadUrlValid: !!normalizeSuuntoBlobUploadUrl(fields.url),
    requestElapsedMs: Math.max(0, Date.now() - requestStartedAtMs),
  };
}

function normalizeSuuntoBlobHeaders(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }

  const normalizedHeaders: Record<string, string> = {};

  for (const [name, rawValue] of Object.entries(value).slice(0, SUUNTO_BLOB_HEADER_LIMIT)) {
    if (!SUUNTO_BLOB_HEADER_NAME_PATTERN.test(name)) {
      continue;
    }

    if (typeof rawValue !== 'string' && typeof rawValue !== 'number' && typeof rawValue !== 'boolean') {
      continue;
    }

    const headerValue = `${rawValue}`.trim();

    if (headerValue && headerValue.length <= SUUNTO_BLOB_HEADER_VALUE_MAX_LENGTH) {
      normalizedHeaders[name] = headerValue;
    }
  }

  return normalizedHeaders;
}

function isLikelyPermanentSuunto500(error: unknown): boolean {
  const statusCode = getStatusCode(error);

  if (statusCode !== 500) {
    return false;
  }

  const message = getSuuntoErrorMessage(error);

  if (!message) {
    return false;
  }

  return isExplicitSuuntoContentRejectionMessage(message);
}

function isExplicitSuuntoContentRejectionMessage(message: string): boolean {
  return SUUNTO_EXPLICIT_CONTENT_REJECTION_PATTERNS.some((pattern) => pattern.test(message));
}

function isRetryableSuuntoTransientError(error: unknown, retryOnInternalServerError = false): boolean {
  const statusCode = getStatusCode(error);

  if (statusCode === undefined) {
    return isTransientProviderTransportError(error);
  }

  if (SUUNTO_ALWAYS_TRANSIENT_STATUS_CODES.has(statusCode)) {
    return true;
  }

  return statusCode === 500 && retryOnInternalServerError && !isLikelyPermanentSuunto500(error);
}

export class SuuntoActivityUploadSkippedForDeletedUserError extends Error {
  public readonly name = 'SuuntoActivityUploadSkippedForDeletedUserError';
  public readonly code = 'user_deleted_or_deleting';

  constructor(
    public readonly userID: string,
    public readonly phase: string,
  ) {
    super(`Skipping Suunto activity upload for user ${userID} during ${phase} because the user is missing or deletion is in progress.`);
  }
}

async function assertSuuntoActivityUploadUserActive(userID: string, phase: string): Promise<void> {
  let deletionGuard;

  try {
    deletionGuard = await getUserDeletionGuardState(admin.firestore(), userID);
  } catch (error) {
    throw new UserDeletionGuardReadError(userID, `suunto_activity_upload:${phase}`, error);
  }

  if (!deletionGuard.shouldSkip) {
    if (await isServiceDisconnectPendingForUser(userID, SERVICE_NAME)) {
      throw new ProviderPendingDisconnectError(
        userID,
        ServiceNames.SuuntoApp,
        phase,
      );
    }

    return;
  }

  logger.warn(`Skipping Suunto activity upload for user ${userID} during ${phase} because the user is missing or deletion is in progress.`);
  throw new SuuntoActivityUploadSkippedForDeletedUserError(userID, phase);
}

interface SuuntoActivityUploadCountContext {
  uploadId: string;
  queueItemRef?: admin.firestore.DocumentReference;
}

async function incrementUploadedActivitiesCountIfUserActive(
  userID: string,
  countContext?: SuuntoActivityUploadCountContext,
): Promise<boolean> {
  if (!countContext) {
    return false;
  }

  return recordSuccessfulActivityUpload({
    userID,
    serviceName: ServiceNames.SuuntoApp,
    uploadId: countContext.uploadId,
    queueItemRef: countContext.queueItemRef,
  });
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function withSuuntoTransientRetry<T>(
  operationName: string,
  operation: () => Promise<T>,
  maxRetries = SUUNTO_MAX_TRANSIENT_RETRIES,
  retryOnInternalServerError = false
): Promise<T> {
  let attempt = 0;
  let lastError: unknown;

  while (attempt <= maxRetries) {
    try {
      return await operation();
    } catch (error: unknown) {
      lastError = error;
      attempt++;

      if (!isRetryableSuuntoTransientError(error, retryOnInternalServerError) || attempt > maxRetries) {
        throw error;
      }

      const statusCode = getStatusCode(error);
      logger.warn(`${operationName} failed with transient status ${statusCode}. Retrying attempt ${attempt}/${maxRetries}.`);
      await sleep(SUUNTO_TRANSIENT_BACKOFF_MS * attempt);
    }
  }

  throw lastError;
}

export interface SuuntoActivityUploadResult {
  status: 'success' | 'info' | 'pending';
  code?: string;
  message: string;
  workoutKey?: string;
  uploadId?: string;
  providerUserId?: string;
  /** Provider state used internally to decide whether a persisted blob PUT still needs replay. */
  providerStatus?: string;
}

export interface SuuntoActivityBlobContinuation {
  uploadUrl: string;
  uploadHeaders: Record<string, string>;
}

export interface SuuntoActivityUploadResumeIdentifiers {
  uploadId: string;
  providerUserId: string;
}

export interface SuuntoActivityUploadInitializationState extends SuuntoActivityUploadResumeIdentifiers {
  blobContinuation: SuuntoActivityBlobContinuation;
}

export interface SuuntoActivityUploadOptions {
  expectedProviderUserId?: string;
  /** Direct clients can own bounded polling without occupying this invocation. */
  statusPollOptions?: { maxAttempts: number; pollDelayMs: number };
  /** Runs after account validation and immediately before upload initialization. */
  beforeProviderRequest?: () => Promise<void>;
  /**
   * Persists the provider identifiers before the FIT blob is sent. Returning
   * false means the caller's guarded state was removed and the upload must stop.
   */
  persistUploadStateBeforeBlob?: (state: SuuntoActivityUploadInitializationState) => Promise<boolean>;
}

export class SuuntoActivityUploadStatePersistenceSkippedError extends Error {
  public readonly name = 'SuuntoActivityUploadStatePersistenceSkippedError';
  public readonly code = 'user_deleted_or_deleting';

  constructor(
    public readonly userID: string,
    public readonly uploadId: string,
  ) {
    super(`Skipping Suunto activity blob upload ${uploadId} because its guarded queue state was removed.`);
  }
}

export class SuuntoActivityUploadStatePersistenceError extends Error {
  public readonly name = 'SuuntoActivityUploadStatePersistenceError';
  public readonly code?: unknown;
  public readonly status?: unknown;
  public readonly statusCode?: unknown;

  constructor(
    public readonly originalError: unknown,
    public readonly uploadId: string,
    public readonly providerUserId: string,
  ) {
    super('Could not persist Suunto activity upload state before sending the activity blob.');

    const errorLike = originalError as {
      code?: unknown;
      status?: unknown;
      statusCode?: unknown;
    } | null;

    this.code = errorLike?.code;
    this.status = errorLike?.status;
    this.statusCode = errorLike?.statusCode;
  }
}

interface SuuntoProviderErrorContext {
  operation: ProviderOperation;
  retryMode: ProviderRetryMode;
  providerUserId?: string;
  uploadId?: string;
  retryQueuedInitializationAfterRefresh?: boolean;
}

function shouldPreserveServiceLifecycleError(error: unknown): boolean {
  return error instanceof Error && (
    error.name === 'TokenRefreshSkippedForDeletedUserError'
    || error.name === 'TokenUseSkippedForPendingDisconnectError'
    || error.name === 'UserDeletionGuardReadError'
    || error.name === 'SuuntoActivityUploadSkippedForDeletedUserError'
    || error.name === 'SuuntoActivityUploadStatePersistenceSkippedError'
    || error.name === 'SuuntoActivityUploadStatePersistenceError'
    || error.name === 'ActivitySyncOutboundFingerprintSkippedForDeletedUserError'
  );
}

function toSuuntoProviderOperationError(
  error: unknown,
  context: SuuntoProviderErrorContext,
): ProviderOperationError {
  if (isProviderOperationError(error)) {
    return error;
  }

  const terminalAuthError = isTerminalServiceAuthError(error) ? error : null;
  const refreshFailure = extractRefreshFailureDetails(error);

  // The OAuth SDK reports a local refresh timeout in output.statusCode.
  const statusCode = getStatusCode(error) ?? terminalAuthError?.statusCode
    ?? (refreshFailure.statusCode === 504 ? 504 : undefined);

  const isTemporarilyRetryableAuthFailure = refreshFailure.isTerminalAuthFailure
    && !isTerminalRefreshFailureForService(ServiceNames.SuuntoApp, refreshFailure);

  const providerMessage = getSuuntoErrorMessage(error);
  const message = providerMessage || (error instanceof Error ? error.message : `${error || 'Suunto operation failed.'}`);

  const common = {
    serviceName: ServiceNames.SuuntoApp,
    operation: context.operation,
    providerUserId: terminalAuthError?.providerUserId || context.providerUserId,
    providerOperationId: context.uploadId,
    statusCode,
  } as const;

  if (terminalAuthError) {
    return new ProviderOperationError({
      ...common,
      disposition: 'auth_required',
      retryMode: 'none',
      code: 'unauthenticated',
      message: terminalAuthError.providerErrorMessage
        ? `Authentication failed: ${terminalAuthError.providerErrorMessage}`
        : 'Authentication failed. Please re-connect your Suunto account.',
      providerCode: terminalAuthError.providerErrorCode || undefined,
      dlqContext: terminalAuthError.dlqContext || 'SUUNTO_AUTH_REQUIRED',
    });
  }

  // The blob PUT uses a provider-issued signed storage URL rather than the
  // user's OAuth access token. A rejected continuation must not disconnect an
  // otherwise healthy Suunto account.
  if (context.operation === 'activity_upload_blob' && (statusCode === 401 || statusCode === 403)) {
    return new ProviderOperationError({
      ...common,
      disposition: 'permanent',
      retryMode: 'none',
      code: 'failed-precondition',
      message: 'Suunto rejected the saved activity upload continuation.',
      dlqContext: 'SUUNTO_ACTIVITY_UPLOAD_CONTINUATION_REJECTED',
    });
  }

  if (isSuuntoSubscriptionKeyRejection(statusCode, (error as { error?: unknown } | null)?.error)) {
    return new ProviderOperationError({
      ...common,
      disposition: 'permanent',
      code: 'failed-precondition',
      message: 'Suunto application subscription access is unavailable.',
      providerCode: 'subscription_key_rejected',
      dlqContext: 'SUUNTO_APPLICATION_ACCESS_REQUIRED',
    });
  }

  const retryInitialization401 = statusCode === 401
    && context.operation === 'activity_upload_init'
    && context.retryQueuedInitializationAfterRefresh;

  if (statusCode === 401 && !retryInitialization401) {
    return new ProviderOperationError({
      ...common,
      disposition: 'auth_required',
      retryMode: 'none',
      code: 'unauthenticated',
      message: 'Authentication failed. Please re-connect your Suunto account.',
      dlqContext: 'SUUNTO_AUTH_REQUIRED',
    });
  }

  if (statusCode === 403) {
    return new ProviderOperationError({
      ...common,
      disposition: 'permission_required',
      retryMode: 'none',
      code: 'permission-denied',
      message: 'Suunto rejected this operation because the connection lacks permission.',
      dlqContext: 'SUUNTO_PERMISSION_REQUIRED',
    });
  }

  if (
    retryInitialization401
    || isTemporarilyRetryableAuthFailure
    || statusCode === 408
    || statusCode === 429
    // A fresh provider-issued blob endpoint can temporarily return 404.
    // Resume the same signed PUT through the existing bounded queue policy;
    // initialization/status 404s must not authorize replacement uploads.
    || (context.operation === 'activity_upload_blob' && statusCode === 404)
    || (statusCode !== undefined && statusCode >= 500 && !isLikelyPermanentSuunto500(error))
    || (statusCode === undefined && isTransientProviderTransportError(error))
  ) {
    return new ProviderOperationError({
      ...common,
      disposition: 'retryable',
      retryMode: context.retryMode,
      code: statusCode === 429 ? 'resource-exhausted' : 'unavailable',
      message: 'Suunto activity upload is temporarily unavailable. Please retry.',
      dlqContext: 'SUUNTO_ACTIVITY_UPLOAD_RETRY_EXHAUSTED',
    });
  }

  const httpsCode = error instanceof HttpsError ? error.code : undefined;

  if (httpsCode === 'unauthenticated') {
    return new ProviderOperationError({
      ...common,
      disposition: 'auth_required',
      retryMode: 'none',
      code: 'unauthenticated',
      message,
      dlqContext: 'SUUNTO_AUTH_REQUIRED',
    });
  }

  if (httpsCode === 'permission-denied') {
    return new ProviderOperationError({
      ...common,
      disposition: 'permission_required',
      retryMode: 'none',
      code: 'permission-denied',
      message,
      dlqContext: 'SUUNTO_PERMISSION_REQUIRED',
    });
  }

  if (httpsCode === 'unavailable' || httpsCode === 'deadline-exceeded' || httpsCode === 'resource-exhausted') {
    return new ProviderOperationError({
      ...common,
      disposition: 'retryable',
      retryMode: context.retryMode,
      code: httpsCode,
      message,
      dlqContext: 'SUUNTO_ACTIVITY_UPLOAD_RETRY_EXHAUSTED',
    });
  }

  const internalFailure = statusCode === undefined && httpsCode === undefined;

  return new ProviderOperationError({
    ...common,
    disposition: 'permanent',
    retryMode: 'none',
    code: internalFailure ? 'internal' : 'failed-precondition',
    message,
    dlqContext: internalFailure
      ? 'SUUNTO_ACTIVITY_UPLOAD_INTERNAL_ERROR'
      : 'SUUNTO_ACTIVITY_UPLOAD_REJECTED',
  });
}

function toSuuntoProcessingStatusError(
  providerMessage: string,
  providerUserId: string,
  uploadId: string,
): ProviderOperationError {
  const message = `Suunto processing failed: ${providerMessage || 'Unknown provider error'}`;
  const permanent = isExplicitSuuntoContentRejectionMessage(providerMessage);

  return new ProviderOperationError({
    serviceName: ServiceNames.SuuntoApp,
    operation: 'activity_upload_status',
    disposition: permanent ? 'permanent' : 'retryable',
    retryMode: permanent ? 'none' : 'restart',
    code: permanent ? 'failed-precondition' : 'unavailable',
    message,
    providerCode: 'ERROR',
    providerUserId,
    providerOperationId: uploadId,
    dlqContext: permanent
      ? 'SUUNTO_ACTIVITY_UPLOAD_REJECTED'
      : 'SUUNTO_ACTIVITY_UPLOAD_RETRY_EXHAUSTED',
  });
}

async function pollSuuntoActivityUploadStatus(
  userID: string,
  providerUserId: string,
  uploadId: string,
  accessToken: string,
  options: {
    maxAttempts?: number;
    pollDelayMs?: number;
  } = {},
): Promise<SuuntoActivityUploadResult> {
  const maxAttempts = options.maxAttempts ?? SUUNTO_MAX_STATUS_REQUEST_ATTEMPTS;
  const pollDelayMs = options.pollDelayMs ?? SUUNTO_STATUS_POLL_DELAY_MS;
  // UNKNOWN is deliberate: a missing or malformed response must remain
  // distinguishable from an explicit provider status in retry diagnostics.
  let status = 'UNKNOWN';
  let statusRequestAttempts = 0;

  while (statusRequestAttempts < maxAttempts) {
    if (statusRequestAttempts > 0 && pollDelayMs > 0) {
      await sleep(pollDelayMs);
    }

    await assertSuuntoActivityUploadUserActive(userID, 'before_status_poll');

    try {
      // Status retries stay in this outer loop so every provider request uses
      // the same poll interval instead of the shorter generic transport retry.
      statusRequestAttempts++;

      const statusJson = await requestPromise.get({
        headers: {
          'Authorization': toSuuntoAuthorizationHeader(accessToken),
          'Ocp-Apim-Subscription-Key': config.suuntoapp.subscription_key,
        },
        json: true,
        url: `https://cloudapi.suunto.com/v2/upload/${encodeURIComponent(uploadId)}`,
      });

      if (!statusJson || !statusJson.status) {
        logger.warn('Suunto activity status response omitted status.', {
          userID,
          providerUserId,
          uploadId,
          statusRequestAttempts,
        });
        continue;
      }

      status = `${statusJson.status}`.trim().toUpperCase();
      const providerMessage = typeof statusJson.message === 'string' ? statusJson.message.trim() : '';

      if (status === 'ERROR' && providerMessage.toLowerCase() === 'already exists') {
        logger.info('Activity already exists in Suunto.', { userID, providerUserId, uploadId });

        return {
          status: 'info',
          code: 'ALREADY_EXISTS',
          message: 'Activity already exists in Suunto',
          uploadId,
          providerUserId,
        };
      }

      logger.info('Suunto activity upload status received.', {
        userID,
        providerUserId,
        uploadId,
        status,
        statusRequestAttempts,
        maxStatusRequestAttempts: maxAttempts,
      });

      if (status === 'PROCESSED') {
        return {
          status: 'success',
          message: 'Activity uploaded to Suunto',
          workoutKey: typeof statusJson.workoutKey === 'string' ? statusJson.workoutKey : undefined,
          uploadId,
          providerUserId,
        };
      }

      if (status === 'ERROR') {
        throw toSuuntoProcessingStatusError(providerMessage, providerUserId, uploadId);
      }
    } catch (error: unknown) {
      if (isProviderOperationError(error) || shouldPreserveServiceLifecycleError(error)) {
        throw error;
      }

      if (isRetryableSuuntoTransientError(error, true) && statusRequestAttempts < maxAttempts) {
        logger.warn('Transient Suunto activity status request failed; continuing current upload.', {
          userID,
          providerUserId,
          uploadId,
          statusCode: getStatusCode(error),
          statusRequestAttempts,
          maxStatusRequestAttempts: maxAttempts,
        });
        continue;
      }

      throw toSuuntoProviderOperationError(error, {
        operation: 'activity_upload_status',
        retryMode: 'resume',
        providerUserId,
        uploadId,
      });
    }
  }

  return {
    status: 'pending',
    code: 'PROCESSING',
    message: `Suunto is still processing the activity with status ${status}.`,
    uploadId,
    providerUserId,
    providerStatus: status,
  };
}

async function countSuccessfulSuuntoActivityUpload(userID: string, result: SuuntoActivityUploadResult): Promise<void> {
  if (result.status !== 'success' || !result.uploadId) {
    return;
  }

  try {
    await incrementUploadedActivitiesCountIfUserActive(userID, { uploadId: result.uploadId });
  } catch (error: unknown) {
    logger.error('Could not update uploadedActivities count', error);
  }
}

export async function recordSuccessfulSuuntoActivityUploadForQueueItem(
  userID: string,
  queueItemRef: admin.firestore.DocumentReference,
  uploadId: string,
): Promise<void> {
  try {
    await incrementUploadedActivitiesCountIfUserActive(userID, {
      queueItemRef,
      uploadId,
    });
  } catch (error: unknown) {
    logger.error('Could not idempotently update uploadedActivities count for activity-sync queue item', error);
  }
}

function logSuuntoActivityProviderFailure(userID: string, error: ProviderOperationError): void {
  const details = {
    userID,
    serviceName: error.serviceName,
    ...toProviderOperationLogDetails(error),
  };

  if (error.disposition === 'retryable') {
    logger.warn('[SuuntoActivityUpload] Retryable provider operation failure.', details);
  } else {
    logger.error('[SuuntoActivityUpload] Provider operation failed permanently.', details);
  }
}

function getValidatedSuuntoBlobContinuation(
  continuation: SuuntoActivityBlobContinuation,
  providerUserId: string,
  uploadId: string,
): SuuntoActivityBlobContinuation {
  const uploadUrl = normalizeSuuntoBlobUploadUrl(continuation?.uploadUrl);
  const uploadHeaders = normalizeSuuntoBlobHeaders(continuation?.uploadHeaders);

  if (!uploadUrl) {
    throw new ProviderOperationError({
      serviceName: ServiceNames.SuuntoApp,
      operation: 'activity_upload_blob',
      disposition: 'permanent',
      retryMode: 'none',
      code: 'failed-precondition',
      message: 'Suunto upload continuation is missing a valid HTTPS blob URL.',
      providerUserId,
      providerOperationId: uploadId,
      dlqContext: 'SUUNTO_ACTIVITY_UPLOAD_INVALID_CONTINUATION',
    });
  }

  return { uploadUrl, uploadHeaders };
}

async function putSuuntoActivityBlob(
  userID: string,
  fileBuffer: Buffer,
  state: SuuntoActivityUploadInitializationState,
): Promise<void> {
  const continuation = getValidatedSuuntoBlobContinuation(
    state.blobContinuation,
    state.providerUserId,
    state.uploadId,
  );

  await assertSuuntoActivityUploadUserActive(userID, 'before_blob_upload');

  try {
    await withSuuntoTransientRetry(
      `Upload activity blob ${state.uploadId} for provider user ${state.providerUserId}`,
      async () => requestPromise.put({
        headers: { ...continuation.uploadHeaders },
        json: false,
        url: continuation.uploadUrl,
        body: fileBuffer,
      }),
      SUUNTO_MAX_TRANSIENT_RETRIES,
      true,
    );
    logger.info('Suunto activity blob upload completed.', {
      userID,
      providerUserId: state.providerUserId,
      uploadId: state.uploadId,
    });
  } catch (error: unknown) {
    throw toSuuntoProviderOperationError(error, {
      operation: 'activity_upload_blob',
      // Retrying this exact signed PUT is idempotent. Never initialize a new
      // provider job when acceptance of this request is ambiguous.
      retryMode: 'resume',
      providerUserId: state.providerUserId,
      uploadId: state.uploadId,
    });
  }
}

export async function resumeSuuntoActivityBlobUpload(
  userID: string,
  fileBufferOrLoader: Buffer | (() => Promise<Buffer>),
  state: SuuntoActivityUploadInitializationState,
): Promise<SuuntoActivityUploadResult> {
  const uploadId = normalizeSuuntoUploadId(state.uploadId);
  const providerUserId = normalizeSuuntoProviderUserId(state.providerUserId);

  if (!uploadId || !providerUserId) {
    throw new ProviderOperationError({
      serviceName: ServiceNames.SuuntoApp,
      operation: 'activity_upload_blob',
      disposition: 'permanent',
      retryMode: 'none',
      code: 'failed-precondition',
      message: 'Suunto upload continuation has invalid resume identifiers.',
      providerUserId: providerUserId || undefined,
      providerOperationId: uploadId || undefined,
      dlqContext: 'SUUNTO_ACTIVITY_UPLOAD_INVALID_CONTINUATION',
    });
  }

  const normalizedState: SuuntoActivityUploadInitializationState = {
    uploadId,
    providerUserId,
    blobContinuation: getValidatedSuuntoBlobContinuation(state.blobContinuation, providerUserId, uploadId),
  };

  const currentStatus = await getSuuntoActivityUploadStatusInternal(
    userID,
    uploadId,
    providerUserId,
    { maxAttempts: 1, pollDelayMs: 0 },
  );

  if (currentStatus.status !== 'pending') {
    return currentStatus;
  }

  if (currentStatus.providerStatus === 'NEW') {
    const fileBuffer = typeof fileBufferOrLoader === 'function'
      ? await fileBufferOrLoader()
      : fileBufferOrLoader;

    await putSuuntoActivityBlob(userID, fileBuffer, normalizedState);
  }

  return getSuuntoActivityUploadStatus(userID, uploadId, providerUserId);
}

async function pollSuuntoActivityUploadStatusWithToken(
  userID: string,
  uploadId: string,
  providerUserId: string,
  tokenSnapshot: admin.firestore.QueryDocumentSnapshot | admin.firestore.DocumentSnapshot,
  options: {
    maxAttempts?: number;
    pollDelayMs?: number;
  } = {},
): Promise<SuuntoActivityUploadResult> {
  try {
    return await executeWithTokenRetry(
      tokenSnapshot,
      async (accessToken) => pollSuuntoActivityUploadStatus(
        userID,
        providerUserId,
        uploadId,
        accessToken,
        options,
      ),
      `Check activity upload ${uploadId} for user ${userID}`,
    );
  } catch (error: unknown) {
    if (shouldPreserveServiceLifecycleError(error) || error instanceof HttpsError) {
      throw error;
    }

    const normalizedError = toSuuntoProviderOperationError(error, {
      operation: 'activity_upload_status',
      retryMode: 'resume',
      providerUserId,
      uploadId,
    });

    logSuuntoActivityProviderFailure(userID, normalizedError);
    throw normalizedError;
  }
}

export async function getSuuntoActivityUploadStatus(
  userID: string,
  uploadId: string,
  providerUserId: string,
): Promise<SuuntoActivityUploadResult> {
  return getSuuntoActivityUploadStatusInternal(userID, uploadId, providerUserId);
}

async function getSuuntoActivityUploadStatusInternal(
  userID: string,
  uploadId: string,
  providerUserId: string,
  options: {
    maxAttempts?: number;
    pollDelayMs?: number;
  } = {},
): Promise<SuuntoActivityUploadResult> {
  const normalizedUploadId = normalizeSuuntoUploadId(uploadId);
  const normalizedProviderUserId = normalizeSuuntoProviderUserId(providerUserId);

  if (!normalizedUploadId || !normalizedProviderUserId) {
    throw new HttpsError('invalid-argument', 'Invalid Suunto upload resume identifiers.');
  }

  await assertSuuntoActivityUploadUserActive(userID, 'before_token_lookup');

  const tokenSnapshot = await admin.firestore()
    .collection(SUUNTOAPP_ACCESS_TOKENS_COLLECTION_NAME)
    .doc(userID)
    .collection('tokens')
    .doc(normalizedProviderUserId)
    .get();

  if (!tokenSnapshot.exists) {
    throw new HttpsError('unauthenticated', 'No connected Suunto account found.');
  }

  return pollSuuntoActivityUploadStatusWithToken(
    userID,
    normalizedUploadId,
    normalizedProviderUserId,
    tokenSnapshot,
    options,
  );
}

export async function uploadActivityFileToSuunto(
  userID: string,
  fileBuffer: Buffer,
  options: SuuntoActivityUploadOptions = {},
): Promise<SuuntoActivityUploadResult> {
  await assertSuuntoActivityUploadUserActive(userID, 'before_token_lookup');

  const tokenQuerySnapshots = await admin.firestore().collection(SUUNTOAPP_ACCESS_TOKENS_COLLECTION_NAME).doc(userID).collection('tokens').get();
  logger.info(`Found ${tokenQuerySnapshots.size} tokens for user ${userID}`);

  if (tokenQuerySnapshots.empty) {
    throw new HttpsError('unauthenticated', 'No connected Suunto account found.');
  }

  const selectedTokens = options.expectedProviderUserId ? tokenQuerySnapshots.docs.filter(token => token.id === options.expectedProviderUserId) : tokenQuerySnapshots.docs;

  if (!selectedTokens.length) throw new HttpsError('unauthenticated', 'The reviewed Suunto account is no longer connected.');

  for (const tokenQueryDocumentSnapshot of selectedTokens) {
    const providerUserId = tokenQueryDocumentSnapshot.id;
    let initializationResponseMetadata: requestPromise.ResponseMetadata | null = null;
    let initializationRequestStartedAtMs = Date.now();

    try {
      const initializedUpload = await executeWithTokenRetry(
        tokenQueryDocumentSnapshot,
        async (accessToken, _token, afterRefresh) => {
          await assertSuuntoActivityUploadUserActive(userID, 'before_init_upload');

          if (options.beforeProviderRequest) {
            await options.beforeProviderRequest();
            await assertSuuntoActivityUploadUserActive(userID, 'after_pre_request_write');
          }

          try {
            return await withSuuntoTransientRetry(
              `Init activity upload for token ${tokenQueryDocumentSnapshot.id} for user ${userID}`,
              async () => {
                initializationRequestStartedAtMs = Date.now();
                initializationResponseMetadata = null;

                return requestPromise.post({
                  onResponseMetadata: (metadata: requestPromise.ResponseMetadata) => {
                    initializationResponseMetadata = metadata;
                  },
                  headers: {
                    'Authorization': toSuuntoAuthorizationHeader(accessToken),
                    'Content-Type': 'application/json',
                    'Ocp-Apim-Subscription-Key': config.suuntoapp.subscription_key,
                  },
                  json: true,
                  body: {
                    notifyUser: true,
                  },
                  url: 'https://cloudapi.suunto.com/v2/upload',
                });
              },
              SUUNTO_MAX_TRANSIENT_RETRIES,
              true
            );
          } catch (error: unknown) {
            throw toSuuntoProviderOperationError(error, {
              operation: 'activity_upload_init',
              retryMode: 'restart',
              providerUserId,
              // Only queue-owned uploads have durable retry and guarded blob persistence.
              retryQueuedInitializationAfterRefresh: afterRefresh && !!options.persistUploadStateBeforeBlob,
            });
          }
        },
        `Initialize activity upload for user ${userID}`
      );

      const uploadId = normalizeSuuntoUploadId(initializedUpload?.id);
      const providerUserIdForUpload = normalizeSuuntoProviderUserId(providerUserId);
      const uploadUrl = normalizeSuuntoBlobUploadUrl(initializedUpload?.url);

      if (!uploadId || !providerUserIdForUpload || !uploadUrl) {
        try {
          logger.warn('[SuuntoActivityUpload] Initialization response validation failed.', {
            ...suuntoInitializationDiagnostics(initializedUpload, initializationResponseMetadata, initializationRequestStartedAtMs),
            providerUserIdValid: !!providerUserIdForUpload,
          });
        } catch { /* Diagnostics must preserve the original validation failure. */ }

        // Initialization alone sends no FIT bytes. An unusable provider reply
        // can therefore use the existing bounded restart policy, unlike a
        // failure after blob delivery. Invalid local account identity stays terminal.
        throw new ProviderOperationError({
          serviceName: ServiceNames.SuuntoApp,
          operation: 'activity_upload_init',
          disposition: providerUserIdForUpload ? 'retryable' : 'permanent',
          retryMode: providerUserIdForUpload ? 'restart' : 'none',
          code: providerUserIdForUpload ? 'unavailable' : 'internal',
          message: 'Invalid response from Suunto initialization.',
          providerUserId,
          dlqContext: 'SUUNTO_ACTIVITY_UPLOAD_INVALID_RESPONSE',
        });
      }

      const uploadState: SuuntoActivityUploadInitializationState = {
        uploadId,
        providerUserId: providerUserIdForUpload,
        blobContinuation: {
          uploadUrl,
          uploadHeaders: normalizeSuuntoBlobHeaders(initializedUpload.headers),
        },
      };

      logger.info('Suunto activity upload initialized.', {
        userID,
        providerUserId: providerUserIdForUpload,
        uploadId,
        ...suuntoInitializationDiagnostics(initializedUpload, initializationResponseMetadata, initializationRequestStartedAtMs),
      });

      if (options.persistUploadStateBeforeBlob) {
        let persisted: boolean;

        try {
          persisted = await options.persistUploadStateBeforeBlob(uploadState);
        } catch (error: unknown) {
          throw new SuuntoActivityUploadStatePersistenceError(
            error,
            uploadId,
            providerUserIdForUpload,
          );
        }

        if (!persisted) {
          throw new SuuntoActivityUploadStatePersistenceSkippedError(userID, uploadId);
        }
      }

      await putSuuntoActivityBlob(userID, fileBuffer, uploadState);

      // Token refresh may repeat status polling, but must never repeat upload
      // initialization or blob delivery after Suunto has issued an upload ID.
      return pollSuuntoActivityUploadStatusWithToken(
        userID,
        uploadId,
        providerUserIdForUpload,
        tokenQueryDocumentSnapshot,
        options.statusPollOptions,
      );
    } catch (error: unknown) {
      if (shouldPreserveServiceLifecycleError(error)) {
        throw error;
      }

      const normalizedError = toSuuntoProviderOperationError(error, {
        operation: 'activity_upload_init',
        retryMode: 'restart',
        providerUserId,
      });

      logSuuntoActivityProviderFailure(userID, normalizedError);
      throw normalizedError;
    }
  }

  return {
    status: 'success',
    message: 'Activity upload completed',
  };
}

function toSuuntoActivityCallableError(error: ProviderOperationError): HttpsError {
  const canResumeAfterConnectionRecovery = error.operation === 'activity_upload_status'
    && (error.disposition === 'auth_required' || error.disposition === 'permission_required')
    && !!error.providerOperationId
    && !!error.providerUserId;

  const callableRetryMode = error.retryMode === 'resume' || canResumeAfterConnectionRecovery
    ? 'resume'
    : error.retryMode;

  const details = {
    retryMode: callableRetryMode,
    ...(callableRetryMode === 'resume' && error.providerOperationId && error.providerUserId
      ? {
        resumeUploadId: error.providerOperationId,
        resumeProviderUserId: error.providerUserId,
      }
      : {}),
  };

  switch (error.disposition) {
    case 'retryable':
      return new HttpsError(
        error.code === 'resource-exhausted' ? 'resource-exhausted' : 'unavailable',
        'Suunto activity upload is temporarily unavailable. Please retry.',
        details,
      );
    case 'auth_required':
      return new HttpsError('unauthenticated', 'Authentication failed. Please re-connect your Suunto account.', details);
    case 'permission_required':
      return new HttpsError('permission-denied', 'Suunto rejected this operation because the connection lacks permission.', details);
    case 'permanent':
    default:
      return new HttpsError(
        error.code === 'internal' ? 'internal' : 'failed-precondition',
        error.message,
        details,
      );
  }
}

function decodeSuuntoActivityUpload(value: unknown): Buffer {
  if (typeof value !== 'string' || value.length === 0) {
    logger.error('No file provided');
    throw new HttpsError('invalid-argument', 'File content missing');
  }

  if (
    value.length > MAX_BASE64_ACTIVITY_UPLOAD_LENGTH
    || value.length % 4 !== 0
    || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)
  ) {
    throw new HttpsError('invalid-argument', 'File content is not valid base64.');
  }

  const fileBuffer = Buffer.from(value, 'base64');

  if (fileBuffer.length === 0) {
    logger.error('File content is empty');
    throw new HttpsError('invalid-argument', 'File content is empty');
  }

  if (fileBuffer.length > MAX_ACTIVITY_CALLABLE_UPLOAD_BYTES) {
    throw new HttpsError('invalid-argument', `Cannot upload activity because the size is greater than ${MAX_ACTIVITY_CALLABLE_UPLOAD_BYTES_LABEL}`);
  }

  return fileBuffer;
}

interface SuuntoActivityCallableData {
  file?: unknown;
  resumeUploadId?: unknown;
  resumeProviderUserId?: unknown;
  supportsPendingStatus?: unknown;
}

interface SuuntoActivityCallableRequest {
  auth?: { uid: string } | null;
  app?: { appId: string } | null;
  data?: SuuntoActivityCallableData | null;
}

function getSuuntoActivityCallableResumeState(data: SuuntoActivityCallableData | null | undefined): SuuntoActivityUploadResumeIdentifiers | null {
  const requestData = data;

  const rawUploadId = requestData?.resumeUploadId;
  const rawProviderUserId = requestData?.resumeProviderUserId;

  if (rawUploadId !== undefined && rawUploadId !== null && typeof rawUploadId !== 'string') {
    throw new HttpsError('invalid-argument', 'Suunto resume identifiers must be strings.');
  }

  if (rawProviderUserId !== undefined && rawProviderUserId !== null && typeof rawProviderUserId !== 'string') {
    throw new HttpsError('invalid-argument', 'Suunto resume identifiers must be strings.');
  }

  const uploadId = `${rawUploadId || ''}`.trim();
  const providerUserId = `${rawProviderUserId || ''}`.trim();

  if (!uploadId && !providerUserId) {
    return null;
  }

  if (
    !normalizeSuuntoUploadId(uploadId)
    || !normalizeSuuntoProviderUserId(providerUserId)
  ) {
    throw new HttpsError('invalid-argument', 'Both Suunto resume identifiers are required.');
  }

  return { uploadId, providerUserId };
}

function toPendingSuuntoActivityUploadError(result: SuuntoActivityUploadResult): ProviderOperationError {
  return new ProviderOperationError({
    serviceName: ServiceNames.SuuntoApp,
    operation: 'activity_upload_status',
    disposition: 'retryable',
    retryMode: 'resume',
    code: 'deadline-exceeded',
    message: result.message || 'Suunto is still processing the activity.',
    providerOperationId: result.uploadId,
    providerUserId: result.providerUserId,
    dlqContext: 'SUUNTO_ACTIVITY_UPLOAD_RETRY_EXHAUSTED',
  });
}

function toSuuntoActivityCallableResult(
  result: SuuntoActivityUploadResult,
): Omit<SuuntoActivityUploadResult, 'providerStatus'> {
  return {
    status: result.status,
    message: result.message,
    ...(result.code !== undefined ? { code: result.code } : {}),
    ...(result.workoutKey !== undefined ? { workoutKey: result.workoutKey } : {}),
    ...(result.uploadId !== undefined ? { uploadId: result.uploadId } : {}),
    ...(result.status === 'pending' ? { providerUserId: result.providerUserId } : {}),
  };
}

/**
 * Uploads an activity to Suunto app
 */
export async function handleImportActivityToSuuntoApp(request: SuuntoActivityCallableRequest): Promise<Omit<SuuntoActivityUploadResult, 'providerStatus'>> {
  logger.info('START importActivityToSuuntoApp v_POLLING_FIX_1765906212');

  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'The function must be called while authenticated.');
  }

  enforceAppCheck(request);

  const userID = request.auth.uid;

  if (!(await hasProAccess(userID))) {
    logger.warn(`Blocking activity upload for non-pro user ${userID}`);
    throw new HttpsError('permission-denied', PRO_REQUIRED_MESSAGE);
  }

  const resumeState = getSuuntoActivityCallableResumeState(request.data);
  // Older clients expect a retryable error and cannot automatically poll a
  // successful pending response. Keep that contract until they opt in.
  const supportsPendingStatus = request.data?.supportsPendingStatus === true;
  const statusPollOptions = supportsPendingStatus ? { maxAttempts: 1, pollDelayMs: 0 } : undefined;
  let fileBuffer: Buffer | null = null;

  if (!resumeState) {
    fileBuffer = decodeSuuntoActivityUpload(request.data?.file);
    const size = fileBuffer.length;
    logger.info(`Received upload request. size=${size} bytes`);
  }

  try {
    const startDirectUpload = (buffer: Buffer) => uploadActivityFileToSuunto(userID, buffer, {
      statusPollOptions,
      beforeProviderRequest: async () => {
        await recordActivitySyncOutboundFingerprint({
          userID,
          destinationServiceName: ServiceNames.SuuntoApp,
          fileBuffer: buffer,
        });
      },
    });

    let result: SuuntoActivityUploadResult;

    if (resumeState) {
      result = await getSuuntoActivityUploadStatusInternal(
        userID, resumeState.uploadId, resumeState.providerUserId, statusPollOptions,
      );
    } else {
      result = await startDirectUpload(fileBuffer as Buffer);
    }

    if (result.status === 'pending') {
      if (!supportsPendingStatus || !['NEW', 'PROCESSING'].includes(result.providerStatus || '')) {
        throw toPendingSuuntoActivityUploadError(result);
      }

      logger.info('[SuuntoActivityUpload] Activity is still processing; client status check required.', {
        uploadId: result.uploadId,
        providerStatus: result.providerStatus,
      });
    }

    await countSuccessfulSuuntoActivityUpload(userID, result);

    return toSuuntoActivityCallableResult(result);
  } catch (error: unknown) {
    if (error instanceof Error && error.name === 'TokenUseSkippedForPendingDisconnectError') {
      throw new HttpsError('failed-precondition', 'Suunto disconnect is pending.');
    }

    if (error instanceof UserDeletionGuardReadError) {
      throw new HttpsError('unavailable', 'Could not verify account state. Please retry.');
    }

    if (
      error instanceof ActivitySyncOutboundFingerprintSkippedForDeletedUserError
      || error instanceof SuuntoActivityUploadSkippedForDeletedUserError
    ) {
      throw new HttpsError('failed-precondition', 'Account is being deleted or no longer exists.');
    }

    if (isProviderOperationError(error)) {
      throw toSuuntoActivityCallableError(error);
    }

    throw error;
  }
}

export const importActivityToSuuntoApp = onCall({
  region: FUNCTIONS_MANIFEST.importActivityToSuuntoApp.region,
  secrets: FUNCTION_SECRET_BINDINGS.importActivityToSuuntoApp,
  cors: ALLOWED_CORS_ORIGINS,
  memory: '512MiB',
  timeoutSeconds: 300,
  concurrency: 1,
  maxInstances: 1,
}, handleImportActivityToSuuntoApp);
