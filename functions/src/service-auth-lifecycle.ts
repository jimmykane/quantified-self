import * as admin from 'firebase-admin';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import * as logger from 'firebase-functions/logger';
import { cleanupObservation, cleanupProvider } from './cleanup-monitoring';
import {
  Auth2ServiceTokenInterface,
  ServiceNames,
  WahooAPIAuth2ServiceTokenInterface,
} from '@sports-alliance/sports-lib';
import { GarminAPIAuth2ServiceTokenInterface } from './garmin/auth/adapter';
import { getServiceAdapter } from './auth/factory';
import { TokenNotFoundError } from './utils';
import {
  clearServiceConnectionState,
  markServiceReconnectRequired,
} from './service-connection-meta';
import {
  getServiceDisconnectLifecycleGuardFromRootData,
  isRetryableSubscriptionEnforcementDisconnectStatus,
  PendingServiceDisconnectFailure,
  ServiceDisconnectLifecycleGuard,
} from './service-disconnect-pending';
import { doesRootMatchServiceDisconnectLifecycleGuard } from './service-disconnect-pending-state';
import {
  DeleteLocalServiceTokenOptions,
  deleteLocalServiceToken,
  getServiceTokenCollectionRef,
  getServiceTokenRootDocumentRef,
  OAUTH_FLOW_GENERATION_FIELD,
  SERVICE_DISCONNECT_OPERATION_GENERATION_FIELD,
} from './service-token-store';
import { cleanupProviderOperationalDocsForServiceToken } from './service-operational-cleanup';
import { stageServiceDisconnectCleanup } from './service-disconnect-cleanup';
import { getUserDeletionGuardStateInTransaction } from './shared/user-deletion-guard';
import {
  doesSuuntoHealthWebhookBindingMatch,
  getSuuntoHealthWebhookAccountBindingRef,
  parseSuuntoHealthWebhookAccountBinding,
} from './suunto/health-webhook-binding';
import {
  ACTIVE_OAUTH_CREDENTIAL_GENERATION_FIELD,
  areTokenCredentialSnapshotsEqual,
  getTokenCredentialSnapshot,
  isRefreshLeaseActive,
} from './token-refresh-coordinator';

export type StoredServiceToken =
  | Auth2ServiceTokenInterface
  | GarminAPIAuth2ServiceTokenInterface
  | WahooAPIAuth2ServiceTokenInterface;

type QueryDocumentSnapshot = admin.firestore.QueryDocumentSnapshot;

type DocumentSnapshot = admin.firestore.DocumentSnapshot;

const ACCOUNT_DELETION_DEAUTH_REFRESH_BUFFER_MS = 60_000;

export const SERVICE_AUTH_CLEANUP_REASONS = {
  UserDisconnect: 'user_disconnect',
  AccountDeletion: 'account_deletion',
  TerminalAuthFailure: 'terminal_auth_failure',
  PartnerDisconnect: 'partner_disconnect',
  DuplicateConnectionCleanup: 'duplicate_connection_cleanup',
  OrphanCleanup: 'orphan_cleanup',
  SubscriptionEnforcement: 'subscription_enforcement',
} as const;

export type ServiceAuthCleanupReason = typeof SERVICE_AUTH_CLEANUP_REASONS[keyof typeof SERVICE_AUTH_CLEANUP_REASONS];

/** Record before local cleanup/metadata writes can fail or remove the last credential. */
function observePartnerRevocationFailure(serviceName: ServiceNames, reason: ServiceAuthCleanupReason): void {
  switch (reason) {
    case SERVICE_AUTH_CLEANUP_REASONS.AccountDeletion:
      cleanupObservation('account', cleanupProvider(serviceName), 'remote_unconfirmed');
      break;
    case SERVICE_AUTH_CLEANUP_REASONS.UserDisconnect:
    case SERVICE_AUTH_CLEANUP_REASONS.SubscriptionEnforcement:
    case SERVICE_AUTH_CLEANUP_REASONS.TerminalAuthFailure:
      cleanupObservation('disconnect', cleanupProvider(serviceName), 'remote_unconfirmed',
        reason === SERVICE_AUTH_CLEANUP_REASONS.UserDisconnect ? 'explicit'
          : reason === SERVICE_AUTH_CLEANUP_REASONS.SubscriptionEnforcement ? 'subscription' : 'scheduler');
      break;
  }
}

export type MissingTokensBehavior = 'throw' | 'ignore';

export interface RefreshFailureDetails {
  statusCode: number | null;
  providerErrorCode: string | null;
  providerErrorMessage: string | null;
  isInvalidGrant: boolean;
  isTerminalAuthFailure: boolean;
  isTransientError: boolean;
  logMessage: string;
}

export interface TerminalAuthFailureInput {
  providerUserId: string;
  statusCode: number | null;
  providerErrorCode: string | null;
  providerErrorMessage: string | null;
}

/**
 * Applies provider-specific policy after the provider payload has been
 * normalized. Keep temporary outage exceptions here so token refresh and
 * downstream provider operations make the same terminal-auth decision.
 */
export function isTerminalRefreshFailureForService(
  serviceName: ServiceNames,
  failure: Pick<RefreshFailureDetails, 'isInvalidGrant' | 'isTerminalAuthFailure' | 'statusCode'>,
): boolean {
  // Temporary Suunto policy: during the July 2026 outage Suunto returned false
  // 400 invalid_grant responses, then accepted the same refresh token later.
  // TODO: Revert this provider-specific downgrade once Suunto patches this.
  if (serviceName === ServiceNames.SuuntoApp && failure.isInvalidGrant && failure.statusCode === 400) {
    return false;
  }

  // Google can return 401 for invalid client authentication, which says nothing
  // about the user's grant. Only an invalid grant confirms revoked credentials.
  if (serviceName === ServiceNames.GoogleHealthAPI) return failure.isInvalidGrant;

  return failure.isTerminalAuthFailure;
}

export interface ServiceAuthCleanupOutcome {
  reason: ServiceAuthCleanupReason;
  tokenCount: number;
  deletedTokenCount: number;
  preservedTokenCount: number;
  partnerDeauthorizeAttempted: number;
  partnerDeauthorizeFailed: number;
  localCleanupStatus: 'completed' | 'partial' | 'no_tokens_found';
  connectionStateUpdate: 'reconnect_required' | 'cleared' | 'unchanged';
  fallbackTokenRootCleanupPerformed: boolean;
  skippedByCondition?: boolean;
  tokensToArchive?: ServiceAuthCleanupArchiveToken[];
  retryableDisconnectFailures?: PendingServiceDisconnectFailure[];
}

interface CleanupServiceTokenByIdOptions {
  shouldDeleteInTransaction?: DeleteLocalServiceTokenOptions['shouldDeleteInTransaction'];
}

export interface ServiceAuthCleanupArchiveToken {
  tokenID: string;
  tokenData: Record<string, unknown>;
  errorMessage: string;
}

export type TerminalServiceAuthFailureResolution =
  | {
    kind: 'terminal_error';
    error: TerminalServiceAuthError;
  }
  | {
    kind: 'retry_with_latest_snapshot';
    latestSnapshot: DocumentSnapshot;
  };

export class TerminalServiceAuthError extends Error {
  public readonly name = 'TerminalServiceAuthError';
  public readonly dlqContext: 'INVALID_GRANT' | 'AUTH_RECONNECT_REQUIRED';

  constructor(
    public readonly serviceName: ServiceNames,
    public readonly firebaseUserID: string | null,
    public readonly providerUserId: string,
    public readonly statusCode: number | null,
    public readonly providerErrorCode: string | null,
    public readonly providerErrorMessage: string | null,
    public readonly originalError: unknown,
    public readonly cleanupOutcome?: ServiceAuthCleanupOutcome,
  ) {
    const message = `${serviceName} connection requires reconnect${providerErrorMessage ? `: ${providerErrorMessage}` : ''}`;
    super(message);
    const invalidGrantHint = `${providerErrorCode || ''} ${providerErrorMessage || ''}`.toLowerCase();
    this.dlqContext = invalidGrantHint.includes('invalid_grant')
      ? 'INVALID_GRANT'
      : 'AUTH_RECONNECT_REQUIRED';
  }
}

export class ServiceTokenCleanupError extends Error {
  public readonly name = 'ServiceTokenCleanupError';

  constructor(
    public readonly userID: string,
    public readonly serviceName: ServiceNames,
    public readonly tokenID: string,
    public readonly cleanupOutcome: ServiceAuthCleanupOutcome,
    public readonly originalError: unknown,
  ) {
    super(`Failed to delete local ${serviceName} token ${tokenID} for user ${userID}`);
  }
}

export class ServiceConnectionCleanupError extends Error {
  public readonly name = 'ServiceConnectionCleanupError';

  constructor(
    public readonly userID: string,
    public readonly serviceName: ServiceNames,
    public readonly reason: ServiceAuthCleanupReason,
    public readonly cleanupOutcome: ServiceAuthCleanupOutcome,
    public readonly originalErrors: readonly unknown[],
  ) {
    super(`Failed to fully clean up ${serviceName} connection for user ${userID}`);
  }
}

interface ServiceAuthCleanupPolicy {
  attemptPartnerDeauthorize: boolean;
  clearConnectionStateWhenNoTokensRemain: boolean;
  preserveLocalTokenOnPartnerFailure: boolean;
  persistReconnectRequired: boolean;
  guaranteeLocalCleanup: boolean;
}

interface CleanupServiceConnectionOptions {
  missingTokensBehavior?: MissingTokensBehavior;
  tokenResolver?: (doc: QueryDocumentSnapshot) => Promise<StoredServiceToken>;
  terminalAuthFailure?: TerminalAuthFailureInput;
  disconnectLifecycleGuard?: ServiceDisconnectLifecycleGuard;
  /** Explicit disconnect captures tokens atomically with its lifecycle fence. */
  initialTokenQuerySnapshot?: admin.firestore.QuerySnapshot;
  /** Explicit disconnect persists queue cleanup with token deletion and runs it asynchronously. */
  deferOperationalCleanup?: boolean;
}

interface CleanupServiceTokenResolution {
  serviceToken: StoredServiceToken;
  refreshedTokenData?: Auth2ServiceTokenInterface;
}

function normalizeErrorString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const trimmed = value.trim();

  return trimmed.length ? trimmed : null;
}

function getErrorStatusCode(error: any): number | null {
  const rawStatusCode = error?.statusCode || error?.output?.statusCode;

  if (typeof rawStatusCode === 'number' && Number.isFinite(rawStatusCode)) {
    return rawStatusCode;
  }

  if (typeof rawStatusCode === 'string' && rawStatusCode.trim().length > 0) {
    const parsed = Number(rawStatusCode);

    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
}

function isLegacyProviderUnavailableStatus(statusCode: number | null): boolean {
  return statusCode === 500 || statusCode === 502;
}

function isRetryableAccountDeletionPartnerFailure(statusCode: number | null): boolean {
  return statusCode === null
    || statusCode === 408
    || statusCode === 429
    || (statusCode >= 500 && statusCode <= 599);
}

function isPendingDisconnectTokenUseSkip(error: unknown): boolean {
  return error instanceof Error && error.name === 'TokenUseSkippedForPendingDisconnectError';
}

function isDeletedUserTokenRefreshSkip(error: unknown): boolean {
  return error instanceof Error && error.name === 'TokenRefreshSkippedForDeletedUserError';
}

function addAccountDeletionTokenArchive(
  outcome: ServiceAuthCleanupOutcome,
  tokenID: string,
  tokenData: Record<string, unknown>,
  errorMessage: string,
): void {
  outcome.tokensToArchive = outcome.tokensToArchive || [];
  outcome.tokensToArchive.push({
    tokenID,
    tokenData,
    errorMessage,
  });
}

function addRetryableDisconnectFailure(
  outcome: ServiceAuthCleanupOutcome,
  tokenID: string,
  statusCode: number | null,
  errorMessage: string,
  lifecycleGuard: ServiceDisconnectLifecycleGuard,
): void {
  outcome.retryableDisconnectFailures = outcome.retryableDisconnectFailures || [];
  outcome.retryableDisconnectFailures.push({
    tokenID,
    statusCode,
    errorMessage,
    lifecycleGuard,
  });
}

function isCurrentServiceDisconnectLifecycleGuard(
  rootData: Record<string, unknown> | null,
  lifecycleGuard: ServiceDisconnectLifecycleGuard,
): boolean {
  return doesRootMatchServiceDisconnectLifecycleGuard(rootData, lifecycleGuard);
}

function resolvedServiceTokenMatchesSnapshot(
  serviceToken: StoredServiceToken,
  snapshot: DocumentSnapshot,
): boolean {
  if (!snapshot.exists) return false;
  const current = snapshot.data() as Partial<Auth2ServiceTokenInterface> | undefined;

  return current?.accessToken === serviceToken.accessToken
    && current?.refreshToken === serviceToken.refreshToken
    && Number(current?.expiresAt || 0) === Number(serviceToken.expiresAt || 0);
}

async function captureCleanupTokenSnapshotIfCurrent(
  rootRef: admin.firestore.DocumentReference,
  tokenRef: admin.firestore.DocumentReference,
  lifecycleGuard: ServiceDisconnectLifecycleGuard,
  matchesSnapshot: (snapshot: DocumentSnapshot) => boolean,
): Promise<DocumentSnapshot | null> {
  return admin.firestore().runTransaction(async transaction => {
    const [rootSnapshot, tokenSnapshot] = await Promise.all([
      transaction.get(rootRef),
      transaction.get(tokenRef),
    ]);

    const rootData = rootSnapshot.exists ? rootSnapshot.data() as Record<string, unknown> : null;

    if (!isCurrentServiceDisconnectLifecycleGuard(rootData, lifecycleGuard)
      || !tokenSnapshot.exists || !matchesSnapshot(tokenSnapshot)) {
      return null;
    }

    return tokenSnapshot;
  });
}

async function isServiceDisconnectLifecycleGuardCurrent(
  rootRef: admin.firestore.DocumentReference,
  lifecycleGuard: ServiceDisconnectLifecycleGuard,
  transaction?: admin.firestore.Transaction,
): Promise<boolean> {
  const snapshot = transaction
    ? await transaction.get(rootRef)
    : await rootRef.get();

  return isCurrentServiceDisconnectLifecycleGuard(
    snapshot.exists ? snapshot.data() as Record<string, unknown> : null,
    lifecycleGuard,
  );
}

async function deleteEmptyTokenRootForDisconnectEpisode(
  rootRef: admin.firestore.DocumentReference,
  lifecycleGuard: ServiceDisconnectLifecycleGuard,
): Promise<'deleted' | 'preserved_oauth_context' | 'stale' | 'tokens_present'> {
  return admin.firestore().runTransaction(async transaction => {
    const [rootSnapshot, tokenSnapshot] = await Promise.all([
      transaction.get(rootRef),
      transaction.get(rootRef.collection('tokens').limit(1)),
    ]);

    if (!isCurrentServiceDisconnectLifecycleGuard(
      rootSnapshot.exists ? rootSnapshot.data() as Record<string, unknown> : null,
      lifecycleGuard,
    )) {
      return 'stale';
    }

    if (!tokenSnapshot.empty) {
      return 'tokens_present';
    }

    if (hasPendingOAuthFlowContext(rootSnapshot)) {
      return 'preserved_oauth_context';
    }

    if (rootSnapshot.exists) {
      transaction.delete(rootRef);
    }

    return 'deleted';
  });
}

async function validateEmptyTokenRootForDisconnectEpisode(
  rootRef: admin.firestore.DocumentReference,
  lifecycleGuard: ServiceDisconnectLifecycleGuard,
): Promise<'current_empty' | 'stale' | 'tokens_present'> {
  return admin.firestore().runTransaction(async transaction => {
    const [rootSnapshot, tokenSnapshot] = await Promise.all([
      transaction.get(rootRef),
      transaction.get(rootRef.collection('tokens').limit(1)),
    ]);

    if (!isCurrentServiceDisconnectLifecycleGuard(
      rootSnapshot.exists ? rootSnapshot.data() as Record<string, unknown> : null,
      lifecycleGuard,
    )) {
      return 'stale';
    }

    return tokenSnapshot.empty ? 'current_empty' : 'tokens_present';
  });
}

function getSnapshotDataForOperationalCleanup(snapshot: DocumentSnapshot | QueryDocumentSnapshot): Record<string, unknown> | null {
  if (typeof snapshot.data !== 'function') {
    return null;
  }

  const data = snapshot.data();

  return data && typeof data === 'object'
    ? data as Record<string, unknown>
    : null;
}

function areFirestoreTimestampsEqual(
  left: Timestamp | null | undefined,
  right: Timestamp | null | undefined,
): boolean {
  if (!left || !right) {
    return left === right;
  }

  if (typeof left.isEqual === 'function') {
    return left.isEqual(right);
  }

  const leftSeconds = typeof (left as { seconds?: unknown }).seconds === 'number'
    ? (left as { seconds: number }).seconds
    : null;

  const rightSeconds = typeof (right as { seconds?: unknown }).seconds === 'number'
    ? (right as { seconds: number }).seconds
    : null;

  const leftNanoseconds = typeof (left as { nanoseconds?: unknown }).nanoseconds === 'number'
    ? (left as { nanoseconds: number }).nanoseconds
    : null;

  const rightNanoseconds = typeof (right as { nanoseconds?: unknown }).nanoseconds === 'number'
    ? (right as { nanoseconds: number }).nanoseconds
    : null;

  if (leftSeconds !== null && rightSeconds !== null && leftNanoseconds !== null && rightNanoseconds !== null) {
    return leftSeconds === rightSeconds && leftNanoseconds === rightNanoseconds;
  }

  return left.toMillis() === right.toMillis();
}

export function extractRefreshFailureDetails(error: any): RefreshFailureDetails {
  const statusCode = getErrorStatusCode(error);

  const providerErrorCode = normalizeErrorString(
    error?.data?.payload?.error
    || error?.data?.error
    || error?.error?.error,
  );

  const providerErrorMessage = normalizeErrorString(
    error?.data?.payload?.error_description
    || error?.data?.payload?.message
    || error?.data?.error_description
    || error?.error?.error_description
    || error?.message
    || providerErrorCode,
  );

  const errorFragments = [
    providerErrorCode,
    providerErrorMessage,
    normalizeErrorString(error?.message),
  ].filter((value): value is string => !!value)
    .map(value => value.toLowerCase());

  const isInvalidGrant = errorFragments.some(value => value.includes('invalid_grant'));
  const isTerminalAuthFailure = statusCode === 401 || isInvalidGrant;

  const isTransientError = statusCode === 400
    || statusCode === 401
    || statusCode === 500
    || statusCode === 502
    || (statusCode === 406 && errorFragments.some(value => value.includes('json compatible')));

  return {
    statusCode,
    providerErrorCode,
    providerErrorMessage,
    isInvalidGrant,
    isTerminalAuthFailure,
    isTransientError,
    logMessage: providerErrorMessage || providerErrorCode || 'Unknown token refresh failure',
  };
}

export function buildStoredServiceToken(
  serviceName: ServiceNames,
  tokenData: Auth2ServiceTokenInterface,
): StoredServiceToken {
  switch (serviceName) {
    case ServiceNames.SuuntoApp:
      return {
        serviceName,
        accessToken: tokenData.accessToken,
        refreshToken: tokenData.refreshToken,
        expiresAt: tokenData.expiresAt,
        scope: tokenData.scope,
        tokenType: tokenData.tokenType,
        userName: (tokenData as any).userName,
        dateRefreshed: tokenData.dateRefreshed,
        dateCreated: tokenData.dateCreated,
      } as Auth2ServiceTokenInterface;
    case ServiceNames.COROSAPI:
      return {
        serviceName,
        accessToken: tokenData.accessToken,
        refreshToken: tokenData.refreshToken,
        expiresAt: tokenData.expiresAt,
        scope: tokenData.scope,
        tokenType: tokenData.tokenType,
        openId: (tokenData as any).openId,
        dateRefreshed: tokenData.dateRefreshed,
        dateCreated: tokenData.dateCreated,
      } as Auth2ServiceTokenInterface;
    case ServiceNames.GarminAPI:
      return {
        serviceName,
        accessToken: tokenData.accessToken,
        refreshToken: tokenData.refreshToken,
        expiresAt: tokenData.expiresAt,
        scope: tokenData.scope,
        tokenType: tokenData.tokenType,
        userID: (tokenData as any).userID,
        permissions: (tokenData as any).permissions,
        permissionsLastChangedAt: (tokenData as any).permissionsLastChangedAt,
        dateRefreshed: tokenData.dateRefreshed,
        dateCreated: tokenData.dateCreated,
      } as GarminAPIAuth2ServiceTokenInterface;
    case ServiceNames.GoogleHealthAPI:
      // Revoke the stored refresh token directly, even when the access token has expired.
      return {
        id: tokenData.id, serviceName, accessToken: tokenData.accessToken,
        refreshToken: tokenData.refreshToken, expiresAt: tokenData.expiresAt,
        scope: tokenData.scope, tokenType: tokenData.tokenType,
        dateRefreshed: tokenData.dateRefreshed, dateCreated: tokenData.dateCreated,
      };
    case ServiceNames.WahooAPI:
      return {
        serviceName,
        accessToken: tokenData.accessToken,
        refreshToken: tokenData.refreshToken,
        expiresAt: tokenData.expiresAt,
        scope: tokenData.scope,
        tokenType: tokenData.tokenType,
        wahooUserID: (tokenData as WahooAPIAuth2ServiceTokenInterface).wahooUserID,
        dateRefreshed: tokenData.dateRefreshed,
        dateCreated: tokenData.dateCreated,
      } as WahooAPIAuth2ServiceTokenInterface;
    default:
      throw new Error(`Unsupported service ${serviceName}`);
  }
}

function getResponseTokenExpiryMillis(responseTokenData: Record<string, any>, fallbackExpiresAt: number | undefined): number | undefined {
  const expiresAt = responseTokenData.expires_at;

  if (expiresAt instanceof Date && Number.isFinite(expiresAt.getTime())) {
    return expiresAt.getTime();
  }

  if (expiresAt && typeof expiresAt.toDate === 'function') {
    const date = expiresAt.toDate();

    return date instanceof Date && Number.isFinite(date.getTime()) ? date.getTime() : fallbackExpiresAt;
  }

  if (typeof responseTokenData.expires_in === 'number' && Number.isFinite(responseTokenData.expires_in)) {
    return Date.now() + (responseTokenData.expires_in * 1000);
  }

  return fallbackExpiresAt;
}

function shouldRefreshBeforeAccountDeletionDeauth(tokenData: Auth2ServiceTokenInterface): boolean {
  return Boolean(
    tokenData.refreshToken
    && Number.isFinite(tokenData.expiresAt)
    && tokenData.expiresAt <= Date.now() + ACCOUNT_DELETION_DEAUTH_REFRESH_BUFFER_MS,
  );
}

async function buildServiceTokenForCleanup(
  serviceName: ServiceNames,
  tokenData: Auth2ServiceTokenInterface,
  reason: ServiceAuthCleanupReason,
): Promise<CleanupServiceTokenResolution> {
  if (serviceName === ServiceNames.GoogleHealthAPI
    || reason !== SERVICE_AUTH_CLEANUP_REASONS.AccountDeletion || !shouldRefreshBeforeAccountDeletionDeauth(tokenData)) {
    return {
      serviceToken: buildStoredServiceToken(serviceName, tokenData),
    };
  }

  const adapter = getServiceAdapter(serviceName, true);

  const token = adapter.getOAuth2Client(true).createToken({
    access_token: tokenData.accessToken,
    refresh_token: tokenData.refreshToken,
    expires_at: new Date(tokenData.expiresAt),
  });

  const responseToken = await token.refresh();
  const responseTokenData = responseToken.token as Record<string, any>;

  if (responseTokenData.message && responseTokenData.message !== 'OK') {
    throw new Error(`${serviceName} account-deletion token refresh failed: ${responseTokenData.message}`);
  }

  logger.info(`Refreshed ${serviceName} token in memory for account-deletion deauthorization. Refreshed token will not be persisted.`);

  const refreshedTokenData = {
    ...tokenData,
    accessToken: responseTokenData.access_token || tokenData.accessToken,
    refreshToken: responseTokenData.refresh_token || tokenData.refreshToken,
    expiresAt: getResponseTokenExpiryMillis(responseTokenData, tokenData.expiresAt),
    scope: responseTokenData.scope || tokenData.scope,
    tokenType: responseTokenData.token_type || tokenData.tokenType,
    dateRefreshed: Date.now(),
  } as Auth2ServiceTokenInterface;

  return {
    serviceToken: buildStoredServiceToken(serviceName, refreshedTokenData),
    refreshedTokenData,
  };
}

function resolveCleanupPolicy(reason: ServiceAuthCleanupReason): ServiceAuthCleanupPolicy {
  switch (reason) {
    case SERVICE_AUTH_CLEANUP_REASONS.UserDisconnect:
    case SERVICE_AUTH_CLEANUP_REASONS.SubscriptionEnforcement:
      return {
        attemptPartnerDeauthorize: true,
        clearConnectionStateWhenNoTokensRemain: true,
        preserveLocalTokenOnPartnerFailure: true,
        persistReconnectRequired: false,
        guaranteeLocalCleanup: false,
      };
    case SERVICE_AUTH_CLEANUP_REASONS.AccountDeletion:
      return {
        attemptPartnerDeauthorize: true,
        clearConnectionStateWhenNoTokensRemain: false,
        preserveLocalTokenOnPartnerFailure: true,
        persistReconnectRequired: false,
        guaranteeLocalCleanup: false,
      };
    case SERVICE_AUTH_CLEANUP_REASONS.TerminalAuthFailure:
      return {
        attemptPartnerDeauthorize: true,
        clearConnectionStateWhenNoTokensRemain: false,
        preserveLocalTokenOnPartnerFailure: false,
        persistReconnectRequired: true,
        guaranteeLocalCleanup: true,
      };
    case SERVICE_AUTH_CLEANUP_REASONS.PartnerDisconnect:
    case SERVICE_AUTH_CLEANUP_REASONS.DuplicateConnectionCleanup:
    case SERVICE_AUTH_CLEANUP_REASONS.OrphanCleanup:
      return {
        attemptPartnerDeauthorize: false,
        clearConnectionStateWhenNoTokensRemain: true,
        preserveLocalTokenOnPartnerFailure: false,
        persistReconnectRequired: false,
        guaranteeLocalCleanup: false,
      };
    default:
      throw new Error(`Unsupported cleanup reason ${reason}`);
  }
}

async function clearServiceConnectionStateBestEffort(userID: string, serviceName: ServiceNames): Promise<boolean> {
  try {
    return await clearServiceConnectionState(userID, serviceName);
  } catch (error: any) {
    logger.error(`Failed to clear service connection state for ${serviceName} and user ${userID}: ${error?.message || error}`);

    return false;
  }
}

async function applyPostCleanupConnectionState(
  userID: string,
  serviceName: ServiceNames,
  reason: ServiceAuthCleanupReason,
  outcome: ServiceAuthCleanupOutcome,
  knownNoTokensRemain = false,
  disconnectLifecycleGuard?: ServiceDisconnectLifecycleGuard,
): Promise<void> {
  const policy = resolveCleanupPolicy(reason);

  if (!policy.clearConnectionStateWhenNoTokensRemain) {
    return;
  }

  if (outcome.preservedTokenCount > 0) {
    return;
  }

  if (!knownNoTokensRemain) {
    const remainingTokens = await getServiceTokenCollectionRef(userID, serviceName).limit(1).get();

    if (!remainingTokens.empty) {
      return;
    }
  }

  const cleared = disconnectLifecycleGuard
    ? await clearServiceConnectionState(userID, serviceName, {
      expectedDisconnectLifecycleGuard: disconnectLifecycleGuard,
      ...(disconnectLifecycleGuard.disconnectGeneration ? {
        expectedPendingDisconnectGeneration: disconnectLifecycleGuard.disconnectGeneration,
      } : {}),
    }).catch((error: unknown) => {
      logger.error(`Failed to clear guarded service connection state for ${serviceName} and user ${userID}: ${error instanceof Error ? error.message : error}`);

      return false;
    })
    : await clearServiceConnectionStateBestEffort(userID, serviceName);

  if (cleared) {
    outcome.connectionStateUpdate = 'cleared';
  }
}

async function fallbackRecursiveDeleteTokenRoot(
  userID: string,
  serviceName: ServiceNames,
  outcome: ServiceAuthCleanupOutcome,
): Promise<void> {
  try {
    await admin.firestore().recursiveDelete(getServiceTokenRootDocumentRef(userID, serviceName));
    outcome.fallbackTokenRootCleanupPerformed = true;
    outcome.localCleanupStatus = 'completed';
    logger.warn(`Completed fallback recursive cleanup for ${serviceName} user ${userID}`);
  } catch (fallbackError) {
    outcome.localCleanupStatus = 'partial';
    logger.error(`Fallback recursive cleanup failed for ${serviceName} user ${userID}`, fallbackError);
  }
}

interface DeleteCurrentTerminalAuthTokenResult {
  connectionStateGeneration: string | null;
  latestSnapshot: DocumentSnapshot | null;
  remainingTokenCount: number;
  skippedBecauseTokenChanged: boolean;
  tokenRootDeleted: boolean;
  tokenRootPreservedForOAuthFlow: boolean;
  tokenDeleted: boolean;
}

function hasPendingOAuthFlowContext(snapshot: DocumentSnapshot): boolean {
  if (!snapshot.exists) {
    return false;
  }

  const data = snapshot.data() as Record<string, unknown> | undefined;
  const state = typeof data?.state === 'string' ? data.state.trim() : '';
  const codeVerifier = typeof data?.codeVerifier === 'string' ? data.codeVerifier.trim() : '';

  const oauthFlowGeneration = typeof data?.[OAUTH_FLOW_GENERATION_FIELD] === 'string'
    ? data[OAUTH_FLOW_GENERATION_FIELD].trim()
    : '';

  const disconnectOperationGeneration = typeof data?.[SERVICE_DISCONNECT_OPERATION_GENERATION_FIELD] === 'string'
    ? data[SERVICE_DISCONNECT_OPERATION_GENERATION_FIELD].trim()
    : '';

  // Explicit disconnect rotates the OAuth generation as a fence. That value
  // is not a reconnect context and must not keep an otherwise empty root
  // alive after the guarded disconnect has completed.
  return state.length > 0
    || codeVerifier.length > 0
    || (oauthFlowGeneration.length > 0 && disconnectOperationGeneration.length === 0);
}

async function deleteCurrentTerminalAuthToken(
  tokenSnapshot: DocumentSnapshot,
  serviceName: ServiceNames,
): Promise<DeleteCurrentTerminalAuthTokenResult> {
  const userID = tokenSnapshot.ref.parent.parent?.id;

  if (!userID) {
    throw new Error(`Could not resolve user for ${serviceName} token ${tokenSnapshot.id}`);
  }

  const tokenRootRef = getServiceTokenRootDocumentRef(userID, serviceName);
  const tokenCollectionRef = tokenRootRef.collection('tokens');
  const expectedUpdateTime = tokenSnapshot.updateTime || null;

  return admin.firestore().runTransaction(async (transaction) => {
    const currentTokenSnapshot = await transaction.get(tokenSnapshot.ref);

    if (!currentTokenSnapshot.exists) {
      return {
        connectionStateGeneration: null,
        latestSnapshot: null,
        remainingTokenCount: 0,
        skippedBecauseTokenChanged: true,
        tokenRootDeleted: false,
        tokenRootPreservedForOAuthFlow: false,
        tokenDeleted: false,
      };
    }

    if (expectedUpdateTime && currentTokenSnapshot.updateTime
      && !areFirestoreTimestampsEqual(currentTokenSnapshot.updateTime, expectedUpdateTime)) {
      return {
        connectionStateGeneration: null,
        latestSnapshot: currentTokenSnapshot,
        remainingTokenCount: 1,
        skippedBecauseTokenChanged: true,
        tokenRootDeleted: false,
        tokenRootPreservedForOAuthFlow: false,
        tokenDeleted: false,
      };
    }

    const [tokenQuerySnapshot, tokenRootSnapshot, serviceMetaSnapshot] = await Promise.all([
      transaction.get(tokenCollectionRef),
      transaction.get(tokenRootRef),
      transaction.get(
        admin.firestore().collection('users').doc(userID).collection('meta').doc(serviceName),
      ),
    ]);

    const remainingTokenCount = tokenQuerySnapshot.docs.filter((doc) => doc.id !== tokenSnapshot.id).length;
    const preserveTokenRootForOAuthFlow = remainingTokenCount === 0 && hasPendingOAuthFlowContext(tokenRootSnapshot);
    const preserveGoogleImportLinks = serviceName === ServiceNames.GoogleHealthAPI;

    const connectionStateGeneration = typeof serviceMetaSnapshot.data()?.connectionStateGeneration === 'string'
      ? `${serviceMetaSnapshot.data()?.connectionStateGeneration}`
      : null;

    const currentTokenData = currentTokenSnapshot.data() as Record<string, unknown> | undefined;

    const suuntoProviderUserId = serviceName === ServiceNames.SuuntoApp
      ? `${currentTokenData?.userName || tokenSnapshot.id}`.trim()
      : '';

    const suuntoBindingRef = suuntoProviderUserId
      ? getSuuntoHealthWebhookAccountBindingRef(
        admin.firestore(),
        suuntoProviderUserId,
        userID,
      )
      : null;

    const suuntoBindingSnapshot = suuntoBindingRef
      ? await transaction.get(suuntoBindingRef)
      : null;

    transaction.delete(tokenSnapshot.ref);

    if (suuntoBindingRef
      && doesSuuntoHealthWebhookBindingMatch(
        parseSuuntoHealthWebhookAccountBinding(suuntoBindingSnapshot?.data()),
        userID,
        suuntoProviderUserId,
        typeof currentTokenData?.tokenCredentialGeneration === 'string'
          ? currentTokenData.tokenCredentialGeneration
          : null,
      )) {
      // Suunto webhook bindings are permanent leaf documents: clients cannot
      // create descendants and no Admin writer defines a child collection.
      // Keep this transaction-fenced document delete to avoid erasing a
      // binding recreated concurrently by a reconnect.
      transaction.delete(suuntoBindingRef);
    }

    if (remainingTokenCount === 0 && !preserveTokenRootForOAuthFlow) {
      if (preserveGoogleImportLinks) {
        // Google import links identify retained workouts after reconnect. Old ingress is
        // fenced by the removed credential and expires normally. Keep their owning root.
        if (tokenRootSnapshot.exists) transaction.update(tokenRootRef, { [ACTIVE_OAUTH_CREDENTIAL_GENERATION_FIELD]: FieldValue.delete() });
      } else {
        // Other service roots only contain token leaves after the OAuth flow ends.
        transaction.delete(tokenRootRef);
      }
    }

    return {
      connectionStateGeneration,
      latestSnapshot: currentTokenSnapshot,
      remainingTokenCount,
      skippedBecauseTokenChanged: false,
      tokenRootDeleted: remainingTokenCount === 0 && !preserveTokenRootForOAuthFlow && !preserveGoogleImportLinks,
      tokenRootPreservedForOAuthFlow: preserveTokenRootForOAuthFlow,
      tokenDeleted: true,
    };
  });
}

export async function cleanupServiceTokenById(
  userID: string,
  serviceName: ServiceNames,
  tokenID: string,
  reason: ServiceAuthCleanupReason,
  options: CleanupServiceTokenByIdOptions = {},
): Promise<ServiceAuthCleanupOutcome> {
  const outcome: ServiceAuthCleanupOutcome = {
    reason,
    tokenCount: 1,
    deletedTokenCount: 0,
    preservedTokenCount: 0,
    partnerDeauthorizeAttempted: 0,
    partnerDeauthorizeFailed: 0,
    localCleanupStatus: 'completed',
    connectionStateUpdate: 'unchanged',
    fallbackTokenRootCleanupPerformed: false,
  };

  try {
    const tokenSnapshot = await getServiceTokenCollectionRef(userID, serviceName).doc(tokenID).get();

    const tokenDataForOperationalCleanup = tokenSnapshot.exists
      ? getSnapshotDataForOperationalCleanup(tokenSnapshot)
      : null;

    const deleteResult = await deleteLocalServiceToken(userID, serviceName, tokenID, {
      preserveOAuthFlowContext: reason !== SERVICE_AUTH_CLEANUP_REASONS.UserDisconnect
        && reason !== SERVICE_AUTH_CLEANUP_REASONS.AccountDeletion
        && reason !== SERVICE_AUTH_CLEANUP_REASONS.SubscriptionEnforcement,
      shouldDeleteInTransaction: options.shouldDeleteInTransaction,
    });

    if (deleteResult.skippedByCondition) {
      outcome.skippedByCondition = true;
      logger.info(`Skipped stale duplicate-token cleanup for ${serviceName} user ${userID} token ${tokenID}.`);

      return outcome;
    }

    outcome.deletedTokenCount = 1;

    if (tokenDataForOperationalCleanup) {
      try {
        await cleanupProviderOperationalDocsForServiceToken(
          userID,
          serviceName,
          tokenDataForOperationalCleanup,
        );
      } catch (operationalCleanupError) {
        logger.error(`Failed to clean provider-keyed operational docs for ${serviceName} token ${tokenID} and user ${userID}`, operationalCleanupError);
      }
    }

    await applyPostCleanupConnectionState(userID, serviceName, reason, outcome, deleteResult.tokenRootDeleted);
  } catch (error) {
    logger.error(`Failed to delete token ${tokenID} for ${serviceName} user ${userID}`, error);
    outcome.localCleanupStatus = 'partial';
    throw new ServiceTokenCleanupError(userID, serviceName, tokenID, outcome, error);
  }

  return outcome;
}

export async function cleanupDuplicateServiceTokens(
  currentUserID: string,
  serviceName: ServiceNames,
  matches: readonly QueryDocumentSnapshot[],
): Promise<void> {
  for (const doc of matches) {
    const otherUserID = doc.ref.parent.parent?.id;
    const data = doc.data();

    if (!otherUserID || otherUserID === currentUserID || data.serviceName !== serviceName
      || doc.ref.path !== getServiceTokenCollectionRef(otherUserID, serviceName).doc(doc.id).path) continue;

    await cleanupServiceTokenById(otherUserID, serviceName, doc.id, SERVICE_AUTH_CLEANUP_REASONS.DuplicateConnectionCleanup, {
      // A reconnect can replace a Suunto token at the same path during provider I/O.
      shouldDeleteInTransaction: serviceName === ServiceNames.SuuntoApp ? async transaction => {
        const current = await transaction.get(doc.ref);
        const expected = getTokenCredentialSnapshot(data);
        const actual = getTokenCredentialSnapshot(current.data());

        return current.exists && (expected.credentialGeneration
          ? actual.credentialGeneration === expected.credentialGeneration
          : areTokenCredentialSnapshotsEqual(actual, expected));
      } : undefined,
    });
  }
}

async function cleanupTerminalAuthToken(
  tokenSnapshot: DocumentSnapshot,
  serviceName: ServiceNames,
  terminalAuthFailure: TerminalAuthFailureInput,
  options: { opaqueTelemetry?: boolean } = {},
): Promise<{
  latestSnapshot: DocumentSnapshot | null;
  outcome: ServiceAuthCleanupOutcome;
  skippedBecauseTokenChanged: boolean;
}> {
  const userID = tokenSnapshot.ref.parent.parent?.id;

  if (!userID) {
    throw new Error(`Could not resolve user for ${serviceName} token ${tokenSnapshot.id}`);
  }

  const outcome: ServiceAuthCleanupOutcome = {
    reason: SERVICE_AUTH_CLEANUP_REASONS.TerminalAuthFailure,
    tokenCount: 1,
    deletedTokenCount: 0,
    preservedTokenCount: 0,
    partnerDeauthorizeAttempted: 0,
    partnerDeauthorizeFailed: 0,
    localCleanupStatus: 'completed',
    connectionStateUpdate: 'unchanged',
    fallbackTokenRootCleanupPerformed: false,
  };

  const tokenDataAtFailure = typeof tokenSnapshot.data === 'function'
    ? tokenSnapshot.data() as Record<string, unknown> | undefined
    : undefined;

  let deleteResult: DeleteCurrentTerminalAuthTokenResult | null = null;

  try {
    deleteResult = await deleteCurrentTerminalAuthToken(tokenSnapshot, serviceName);

    if (deleteResult.skippedBecauseTokenChanged) {
      outcome.preservedTokenCount = Math.max(deleteResult.remainingTokenCount, 1);

      return {
        latestSnapshot: deleteResult.latestSnapshot,
        outcome,
        skippedBecauseTokenChanged: true,
      };
    }

    outcome.deletedTokenCount = deleteResult.tokenDeleted ? 1 : 0;
    outcome.tokenCount = 1 + deleteResult.remainingTokenCount;
    outcome.preservedTokenCount = deleteResult.remainingTokenCount;

    const tokenDataForOperationalCleanup = deleteResult.latestSnapshot?.exists
      ? getSnapshotDataForOperationalCleanup(deleteResult.latestSnapshot)
      : null;

    if (tokenDataForOperationalCleanup) {
      try {
        await cleanupProviderOperationalDocsForServiceToken(
          userID,
          serviceName,
          tokenDataForOperationalCleanup,
        );
      } catch (operationalCleanupError) {
        if (options.opaqueTelemetry) {
          logger.error('[ServiceAuth] Failed to clean provider-keyed operational data after terminal auth cleanup.', {
            serviceName,
            errorName: operationalCleanupError instanceof Error ? operationalCleanupError.name : 'UnknownError',
          });
        } else {
          logger.error(`Failed to clean provider-keyed operational docs after terminal auth cleanup for ${serviceName} user ${userID}`, operationalCleanupError);
        }
      }
    }

    if (deleteResult.remainingTokenCount === 0 || serviceName === ServiceNames.WahooAPI) {
      try {
        const didMarkReconnectRequired = await markServiceReconnectRequired(
          userID,
          serviceName,
          terminalAuthFailure.providerErrorCode,
          terminalAuthFailure.providerErrorMessage,
          Date.now(),
          {
            expectedConnectionStateGeneration: deleteResult.connectionStateGeneration,
            providerUserId: terminalAuthFailure.providerUserId,
            ...(deleteResult.remainingTokenCount === 0 ? {
              requireEmptyTokenCollection: tokenSnapshot.ref.parent,
            } : {
              // Other legacy Wahoo accounts do not make this pinned account
              // healthy. Only a replacement for the exact failed account may
              // supersede its reconnect-required transition.
              requireMissingToken: tokenSnapshot.ref,
            }),
          },
        );

        if (didMarkReconnectRequired) {
          outcome.connectionStateUpdate = 'reconnect_required';
        }
      } catch (metaError) {
        if (options.opaqueTelemetry) {
          logger.error('[ServiceAuth] Failed to persist reconnect-required state after terminal auth cleanup.', {
            serviceName,
            errorName: metaError instanceof Error ? metaError.name : 'UnknownError',
          });
        } else {
          logger.error(`Failed to persist reconnect-required state for ${serviceName} user ${userID}`, metaError);
        }
      }
    }

    return {
      latestSnapshot: deleteResult.latestSnapshot,
      outcome,
      skippedBecauseTokenChanged: false,
    };
  } catch (error) {
    if (options.opaqueTelemetry) {
      logger.error('[ServiceAuth] Failed to delete terminal-auth provider token.', {
        serviceName,
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
    } else {
      logger.error(`Failed to delete terminal auth token ${tokenSnapshot.id} for ${serviceName} user ${userID}`, error);
    }

    outcome.localCleanupStatus = 'partial';

    try {
      if (!deleteResult && !tokenDataAtFailure) {
        throw new Error('Could not prove the failed credential generation after terminal token cleanup failed.');
      }

      const didMarkReconnectRequired = await markServiceReconnectRequired(
        userID,
        serviceName,
        terminalAuthFailure.providerErrorCode,
        terminalAuthFailure.providerErrorMessage,
        Date.now(),
        {
          ...(deleteResult ? {
            expectedConnectionStateGeneration: deleteResult.connectionStateGeneration,
            providerUserId: terminalAuthFailure.providerUserId,
            ...(deleteResult.remainingTokenCount === 0 ? {
              requireEmptyTokenCollection: tokenSnapshot.ref.parent,
            } : serviceName === ServiceNames.WahooAPI ? {
              requireMissingToken: tokenSnapshot.ref,
            } : {}),
          } : {
            providerUserId: terminalAuthFailure.providerUserId,
            expectedTokenCredential: {
              tokenRef: tokenSnapshot.ref,
              credential: getTokenCredentialSnapshot(tokenDataAtFailure),
            },
            expectedTokenRootCredentialGeneration: {
              documentRef: getServiceTokenRootDocumentRef(userID, serviceName),
              fieldName: ACTIVE_OAUTH_CREDENTIAL_GENERATION_FIELD,
              expectedGeneration: getTokenCredentialSnapshot(tokenDataAtFailure).credentialGeneration,
            },
          }),
        },
      );

      if (didMarkReconnectRequired) {
        outcome.connectionStateUpdate = 'reconnect_required';
      }
    } catch (metaError) {
      if (options.opaqueTelemetry) {
        logger.error('[ServiceAuth] Failed to persist reconnect-required state after terminal-auth deletion failure.', {
          serviceName,
          errorName: metaError instanceof Error ? metaError.name : 'UnknownError',
        });
      } else {
        logger.error(`Failed to persist reconnect-required state for ${serviceName} user ${userID}`, metaError);
      }
    }

    return {
      latestSnapshot: tokenSnapshot,
      outcome,
      skippedBecauseTokenChanged: false,
    };
  }
}

export async function cleanupServiceConnectionForUser(
  userID: string,
  serviceName: ServiceNames,
  reason: ServiceAuthCleanupReason,
  options: CleanupServiceConnectionOptions = {},
): Promise<ServiceAuthCleanupOutcome> {
  const policy = resolveCleanupPolicy(reason);
  const adapter = getServiceAdapter(serviceName);
  const userDocRef = getServiceTokenRootDocumentRef(userID, serviceName);

  const needsDisconnectLifecycleGuard = reason === SERVICE_AUTH_CLEANUP_REASONS.SubscriptionEnforcement
    || reason === SERVICE_AUTH_CLEANUP_REASONS.UserDisconnect
    || !!options.disconnectLifecycleGuard;

  const tokenCollectionRef = getServiceTokenCollectionRef(userID, serviceName);

  const [tokenQuerySnapshots, initialTokenRootSnapshot] = needsDisconnectLifecycleGuard
    ? options.initialTokenQuerySnapshot
      ? [
        options.initialTokenQuerySnapshot,
        await admin.firestore().runTransaction(transaction => transaction.get(userDocRef)),
      ]
      : await admin.firestore().runTransaction(async transaction => Promise.all([
        transaction.get(tokenCollectionRef),
        transaction.get(userDocRef),
      ]))
    : [await tokenCollectionRef.get(), null];

  const outcome: ServiceAuthCleanupOutcome = {
    reason,
    tokenCount: tokenQuerySnapshots.size,
    deletedTokenCount: 0,
    preservedTokenCount: 0,
    partnerDeauthorizeAttempted: 0,
    partnerDeauthorizeFailed: 0,
    localCleanupStatus: 'completed',
    connectionStateUpdate: 'unchanged',
    fallbackTokenRootCleanupPerformed: false,
  };

  const disconnectLifecycleGuard = needsDisconnectLifecycleGuard
    ? options.disconnectLifecycleGuard || getServiceDisconnectLifecycleGuardFromRootData(
      initialTokenRootSnapshot?.exists
        ? initialTokenRootSnapshot.data() as Record<string, unknown>
        : null,
    )
    : {
      disconnectGeneration: null,
      oauthCredentialGeneration: null,
      oauthFlowGeneration: null,
      disconnectOperationGeneration: null,
    };

  if (options.disconnectLifecycleGuard && !isCurrentServiceDisconnectLifecycleGuard(
    initialTokenRootSnapshot?.exists
      ? initialTokenRootSnapshot.data() as Record<string, unknown>
      : null,
    disconnectLifecycleGuard,
  )) {
    outcome.skippedByCondition = true;

    return outcome;
  }

  if (policy.persistReconnectRequired && options.terminalAuthFailure) {
    try {
      await markServiceReconnectRequired(
        userID,
        serviceName,
        options.terminalAuthFailure.providerErrorCode,
        options.terminalAuthFailure.providerErrorMessage,
        Date.now(),
        { providerUserId: options.terminalAuthFailure.providerUserId },
      );
      outcome.connectionStateUpdate = 'reconnect_required';
    } catch (metaError) {
      logger.error(`Failed to persist reconnect-required state for ${serviceName} user ${userID}`, metaError);
    }
  }

  if (tokenQuerySnapshots.empty) {
    const log = reason === SERVICE_AUTH_CLEANUP_REASONS.AccountDeletion ? logger.info : logger.warn;
    log(`No tokens found for user ${userID} in ${adapter.tokenCollectionName}. Cleaning up abandoned data.`);

    if (needsDisconnectLifecycleGuard) {
      const emptyRootValidation = await validateEmptyTokenRootForDisconnectEpisode(
        userDocRef,
        disconnectLifecycleGuard,
      );

      if (emptyRootValidation !== 'current_empty') {
        outcome.skippedByCondition = true;

        return outcome;
      }
    } else {
      await admin.firestore().recursiveDelete(userDocRef);
    }

    outcome.localCleanupStatus = 'no_tokens_found';

    await applyPostCleanupConnectionState(
      userID,
      serviceName,
      reason,
      outcome,
      false,
      needsDisconnectLifecycleGuard
        ? disconnectLifecycleGuard
        : undefined,
    );

    if (needsDisconnectLifecycleGuard
      && outcome.connectionStateUpdate === 'cleared') {
      await deleteEmptyTokenRootForDisconnectEpisode(userDocRef, disconnectLifecycleGuard);
    }

    if ((options.missingTokensBehavior || 'throw') === 'throw') {
      throw new TokenNotFoundError('No tokens found');
    }

    return outcome;
  }

  logger.info(`Found ${tokenQuerySnapshots.size} tokens for user ${userID}`);

  const cleanupErrors: unknown[] = [];
  let knownNoTokensRemain = false;

  for (const tokenQueryDocumentSnapshot of tokenQuerySnapshots.docs) {
    let shouldDeleteToken = true;
    let serviceToken: StoredServiceToken | null = null;
    let tokenResolution: CleanupServiceTokenResolution | null = null;
    let tokenSnapshotForCleanup: DocumentSnapshot = tokenQueryDocumentSnapshot;
    let recheckFailedRefreshSnapshot = false;

    if (needsDisconnectLifecycleGuard
      && !(await isServiceDisconnectLifecycleGuardCurrent(userDocRef, disconnectLifecycleGuard))) {
      outcome.skippedByCondition = true;

      return outcome;
    }

    if (policy.attemptPartnerDeauthorize) {
      try {
        tokenResolution = options.tokenResolver
          ? { serviceToken: await options.tokenResolver(tokenQueryDocumentSnapshot) }
          : await buildServiceTokenForCleanup(
            serviceName,
            tokenQueryDocumentSnapshot.data() as Auth2ServiceTokenInterface,
            reason,
          );
        const resolvedToken = tokenResolution.serviceToken;

        serviceToken = resolvedToken;

        if (needsDisconnectLifecycleGuard) {
          const currentResolvedSnapshot = await captureCleanupTokenSnapshotIfCurrent(
            userDocRef,
            tokenQueryDocumentSnapshot.ref,
            disconnectLifecycleGuard,
            snapshot => resolvedServiceTokenMatchesSnapshot(resolvedToken, snapshot),
          );

          if (!currentResolvedSnapshot) {
            outcome.skippedByCondition = true;

            return outcome;
          }

          // The resolver may have refreshed and persisted this credential. Use
          // the post-refresh version as the conditional local-delete guard.
          tokenSnapshotForCleanup = currentResolvedSnapshot;
        }
      } catch (error: any) {
        if (!isPendingDisconnectTokenUseSkip(error)) observePartnerRevocationFailure(serviceName, reason);
        const statusCode = getErrorStatusCode(error);

        if (reason === SERVICE_AUTH_CLEANUP_REASONS.AccountDeletion && isRetryableAccountDeletionPartnerFailure(statusCode)) {
          addAccountDeletionTokenArchive(
            outcome,
            tokenQueryDocumentSnapshot.id,
            tokenQueryDocumentSnapshot.data() as Record<string, unknown>,
            error?.message || `${serviceName} account-deletion token refresh failed with ${statusCode || 'unknown status'}`,
          );
          logger.error(`Refreshing token failed with ${statusCode || 'unknown status'} for ${tokenQueryDocumentSnapshot.id}. Archiving stored token material and proceeding with local cleanup.`);
        } else if (isDeletedUserTokenRefreshSkip(error)) {
          logger.warn(`Token refresh for ${tokenQueryDocumentSnapshot.id} was skipped because the user is missing or deletion is in progress. Proceeding with local cleanup.`);
        } else if (reason === SERVICE_AUTH_CLEANUP_REASONS.SubscriptionEnforcement
          && isRetryableSubscriptionEnforcementDisconnectStatus(statusCode)) {
          addRetryableDisconnectFailure(
            outcome,
            tokenQueryDocumentSnapshot.id,
            statusCode,
            error?.message || `${serviceName} subscription-enforcement token refresh failed with ${statusCode || 'unknown status'}`,
            disconnectLifecycleGuard,
          );
          logger.error(`Refreshing token failed with ${statusCode || 'unknown status'} for ${tokenQueryDocumentSnapshot.id}. Preserving local token for subscription-enforcement retry.`);
          shouldDeleteToken = false;
        } else if (isPendingDisconnectTokenUseSkip(error)) {
          logger.warn(`Token ${tokenQueryDocumentSnapshot.id} is already pending disconnect. Preserving local token for the scheduled retry worker.`);
          shouldDeleteToken = false;
        } else if (isLegacyProviderUnavailableStatus(statusCode) && policy.preserveLocalTokenOnPartnerFailure) {
          logger.error(`Refreshing token failed with ${statusCode || 'unknown status'} for ${tokenQueryDocumentSnapshot.id}. Preserving local token.`);
          shouldDeleteToken = false;
        } else {
          logger.warn(`Refreshing token failed for ${tokenQueryDocumentSnapshot.id} (${statusCode || 'unknown error'}). Proceeding with local cleanup.`);
          recheckFailedRefreshSnapshot = needsDisconnectLifecycleGuard
            && !!options.tokenResolver && serviceToken === null && statusCode !== null;
        }
      }

      if (shouldDeleteToken && serviceToken) {
        // Capture legacy owners before revoking. Only a successful revoke invalidates their connections.
        const suuntoUserName = serviceName === ServiceNames.SuuntoApp
          ? resolveProviderUserId(serviceName, serviceToken, tokenQueryDocumentSnapshot.id)
          : null;

        const duplicates = suuntoUserName
          ? await adapter.getDuplicateConnectionQuery(suuntoUserName).get().catch(() => {
            logger.error('Failed to look up duplicate Suunto connections before revocation.');

            return null;
          })
          : null;

        if (needsDisconnectLifecycleGuard
          && !(await isServiceDisconnectLifecycleGuardCurrent(userDocRef, disconnectLifecycleGuard))) {
          outcome.skippedByCondition = true;

          return outcome;
        }

        outcome.partnerDeauthorizeAttempted += 1;

        try {
          await adapter.deauthorize(serviceToken);
          logger.info(`Deauthorized ${serviceName} token ${tokenQueryDocumentSnapshot.id} for ${userID}`);

          if (duplicates) {
            await cleanupDuplicateServiceTokens(userID, serviceName, duplicates.docs).catch(() => {
              logger.error('Failed to clean up duplicate Suunto connections after revocation.');
            });
          }
        } catch (apiError: any) {
          observePartnerRevocationFailure(serviceName, reason);
          const statusCode = getErrorStatusCode(apiError);

          const shouldRetainTokenForAccountDeletionRetry = reason === SERVICE_AUTH_CLEANUP_REASONS.AccountDeletion
            && isRetryableAccountDeletionPartnerFailure(statusCode);

          outcome.partnerDeauthorizeFailed += 1;

          if (shouldRetainTokenForAccountDeletionRetry && tokenResolution?.refreshedTokenData) {
            addAccountDeletionTokenArchive(
              outcome,
              tokenQueryDocumentSnapshot.id,
              tokenResolution.refreshedTokenData as unknown as Record<string, unknown>,
              apiError?.message || `${serviceName} API deauthorization failed with ${statusCode || 'unknown status'}`,
            );
            logger.error(`${serviceName} API deauthorization failed with ${statusCode || 'unknown status'} for ${userID} after in-memory refresh. Archiving refreshed token material and deleting the stale local token root.`);
          } else if (shouldRetainTokenForAccountDeletionRetry) {
            addAccountDeletionTokenArchive(
              outcome,
              tokenQueryDocumentSnapshot.id,
              tokenQueryDocumentSnapshot.data() as Record<string, unknown>,
              apiError?.message || `${serviceName} API deauthorization failed with ${statusCode || 'unknown status'}`,
            );
            logger.error(`${serviceName} API deauthorization failed with ${statusCode || 'unknown status'} for ${userID}. Archiving stored token material and proceeding with local cleanup.`);
          } else if (reason === SERVICE_AUTH_CLEANUP_REASONS.SubscriptionEnforcement
            && isRetryableSubscriptionEnforcementDisconnectStatus(statusCode)) {
            addRetryableDisconnectFailure(
              outcome,
              tokenQueryDocumentSnapshot.id,
              statusCode,
              apiError?.message || `${serviceName} API deauthorization failed with ${statusCode || 'unknown status'}`,
              disconnectLifecycleGuard,
            );
            logger.error(`${serviceName} API deauthorization failed with ${statusCode || 'unknown status'} for ${userID}. Preserving local token for subscription-enforcement retry.`);
            shouldDeleteToken = false;
          } else if (policy.preserveLocalTokenOnPartnerFailure && (
            isLegacyProviderUnavailableStatus(statusCode)
          )) {
            logger.error(`${serviceName} API deauthorization failed with ${statusCode || 'unknown status'} for ${userID}. Preserving local token.`);
            shouldDeleteToken = false;
          } else {
            logger.warn(`Failed to deauthorize on ${serviceName} API for ${userID}: ${apiError?.message}. Proceeding with local cleanup.`);
          }
        }
      }
    }

    if (!shouldDeleteToken) {
      outcome.preservedTokenCount += 1;
      continue;
    }

    try {
      if (recheckFailedRefreshSnapshot) {
        // A rejected refresh can acquire and release its own lease without
        // changing the credential. Re-capture only that same document and
        // credential under the original disconnect lifecycle, then keep the
        // exact-version check in the deletion transaction.
        const expectedCredential = getTokenCredentialSnapshot(tokenQueryDocumentSnapshot.data());

        const currentSnapshot = await captureCleanupTokenSnapshotIfCurrent(
          userDocRef,
          tokenQueryDocumentSnapshot.ref,
          disconnectLifecycleGuard,
          snapshot => {
            const currentData = snapshot.data();

            return areFirestoreTimestampsEqual(snapshot.createTime, tokenQueryDocumentSnapshot.createTime)
              && areTokenCredentialSnapshotsEqual(getTokenCredentialSnapshot(currentData), expectedCredential)
              && !isRefreshLeaseActive(currentData, Date.now());
          },
        );

        if (!currentSnapshot) {
          outcome.skippedByCondition = true;

          return outcome;
        }

        tokenSnapshotForCleanup = currentSnapshot;
      }

      const tokenDataForOperationalCleanup = getSnapshotDataForOperationalCleanup(tokenSnapshotForCleanup);

      const expectedTokenCredential = getTokenCredentialSnapshot(
        tokenDataForOperationalCleanup || undefined,
      );

      const expectedTokenUpdateTime = tokenSnapshotForCleanup.updateTime || null;

      const deleteResult = await deleteLocalServiceToken(userID, serviceName, tokenQueryDocumentSnapshot.id, {
        preserveOAuthFlowContext: reason !== SERVICE_AUTH_CLEANUP_REASONS.UserDisconnect
          && reason !== SERVICE_AUTH_CLEANUP_REASONS.AccountDeletion
          && reason !== SERVICE_AUTH_CLEANUP_REASONS.SubscriptionEnforcement,
        ...(needsDisconnectLifecycleGuard ? {
          preserveTokenRootWhenEmpty: true,
          shouldDeleteInTransaction: async (transaction: admin.firestore.Transaction) => {
            if (options.deferOperationalCleanup
              && (await getUserDeletionGuardStateInTransaction(admin.firestore(), transaction, userID)).shouldSkip) return false;
            const [lifecycleCurrent, currentTokenSnapshot] = await Promise.all([
              isServiceDisconnectLifecycleGuardCurrent(userDocRef, disconnectLifecycleGuard, transaction),
              transaction.get(tokenQueryDocumentSnapshot.ref),
            ]);
            if (!lifecycleCurrent || !currentTokenSnapshot.exists) {
              return false;
            }
            if (expectedTokenUpdateTime && currentTokenSnapshot.updateTime) {
              return areFirestoreTimestampsEqual(
                currentTokenSnapshot.updateTime,
                expectedTokenUpdateTime,
              );
            }
            return areTokenCredentialSnapshotsEqual(
              getTokenCredentialSnapshot(
                currentTokenSnapshot.data() as Record<string, unknown> | undefined,
              ),
              expectedTokenCredential,
            );
          },
        } : {}),
        ...(options.deferOperationalCleanup && tokenDataForOperationalCleanup ? {
          onDeleteInTransaction: (transaction: admin.firestore.Transaction) => stageServiceDisconnectCleanup(
            transaction, userID, serviceName, tokenDataForOperationalCleanup,
            disconnectLifecycleGuard,
          ),
        } : {}),
      });

      if (deleteResult.skippedByCondition) {
        outcome.skippedByCondition = true;

        return outcome;
      }

      outcome.deletedTokenCount += 1;
      knownNoTokensRemain = needsDisconnectLifecycleGuard
        ? deleteResult.remainingTokenCount === 0
        : deleteResult.tokenRootDeleted;

      if (tokenDataForOperationalCleanup && !options.deferOperationalCleanup) {
        try {
          await cleanupProviderOperationalDocsForServiceToken(
            userID,
            serviceName,
            tokenDataForOperationalCleanup,
          );
        } catch (operationalCleanupError) {
          logger.error(`Failed to clean provider-keyed operational docs for ${serviceName} token ${tokenQueryDocumentSnapshot.id} and user ${userID}`, operationalCleanupError);
        }
      }
    } catch (deleteError: any) {
      cleanupErrors.push(deleteError);
      logger.error(`Failed to delete local token ${tokenQueryDocumentSnapshot.id}: ${deleteError?.message || deleteError}`);

      if (reason === SERVICE_AUTH_CLEANUP_REASONS.SubscriptionEnforcement) {
        addRetryableDisconnectFailure(
          outcome,
          tokenQueryDocumentSnapshot.id,
          null,
          `${serviceName} local cleanup failed after subscription-enforcement deauthorization: ${deleteError?.message || deleteError}`,
          disconnectLifecycleGuard,
        );
      }
    }
  }

  if (cleanupErrors.length > 0) {
    outcome.localCleanupStatus = 'partial';

    if (policy.guaranteeLocalCleanup) {
      await fallbackRecursiveDeleteTokenRoot(userID, serviceName, outcome);
      knownNoTokensRemain = true;
    }
  }

  if (reason === SERVICE_AUTH_CLEANUP_REASONS.UserDisconnect && outcome.localCleanupStatus === 'partial') {
    throw new ServiceConnectionCleanupError(userID, serviceName, reason, outcome, cleanupErrors);
  }

  await applyPostCleanupConnectionState(
    userID,
    serviceName,
    reason,
    outcome,
    knownNoTokensRemain,
    needsDisconnectLifecycleGuard
      ? disconnectLifecycleGuard
      : undefined,
  );

  if (needsDisconnectLifecycleGuard
    && knownNoTokensRemain
    && outcome.connectionStateUpdate === 'cleared') {
    await deleteEmptyTokenRootForDisconnectEpisode(userDocRef, disconnectLifecycleGuard);
  }

  return outcome;
}

function resolveProviderUserId(
  serviceName: ServiceNames,
  serviceTokenData: Auth2ServiceTokenInterface,
  fallbackID: string,
): string {
  switch (serviceName) {
    case ServiceNames.SuuntoApp:
      return `${(serviceTokenData as any).userName || fallbackID}`;
    case ServiceNames.COROSAPI:
      return `${(serviceTokenData as any).openId || fallbackID}`;
    case ServiceNames.GarminAPI:
      return `${(serviceTokenData as any).userID || fallbackID}`;
    default:
      return fallbackID;
  }
}

export async function handleTerminalServiceAuthFailure(
  doc: DocumentSnapshot,
  serviceName: ServiceNames,
  serviceTokenData: Auth2ServiceTokenInterface,
  failure: RefreshFailureDetails,
  originalError: unknown,
  options: { opaqueTelemetry?: boolean } = {},
): Promise<TerminalServiceAuthFailureResolution> {
  const firebaseUserID = doc.ref.parent.parent?.id || null;
  const providerUserId = resolveProviderUserId(serviceName, serviceTokenData, doc.id);

  const lifecycleFailure: RefreshFailureDetails = options.opaqueTelemetry
    ? {
      ...failure,
      providerErrorCode: failure.isInvalidGrant ? 'invalid_grant' : 'provider_auth_failed',
      providerErrorMessage: 'Provider authentication failed.',
      logMessage: 'Provider authentication failed.',
    }
    : failure;

  const lifecycleOriginalError = options.opaqueTelemetry
    ? new Error('Provider token refresh failed.')
    : originalError;

  if (!firebaseUserID) {
    let localCleanupStatus: ServiceAuthCleanupOutcome['localCleanupStatus'] = 'completed';
    let deletedTokenCount = 1;

    try {
      await admin.firestore().recursiveDelete(doc.ref);

      if (options.opaqueTelemetry) {
        logger.warn('[ServiceAuth] Recursively deleted a terminal-auth token without a Firebase user root.', {
          serviceName,
        });
      } else {
        logger.warn(`Recursively deleted token ${doc.id} after terminal auth failure because the user root could not be resolved.`);
      }
    } catch (deleteError) {
      localCleanupStatus = 'partial';
      deletedTokenCount = 0;

      if (options.opaqueTelemetry) {
        logger.error('[ServiceAuth] Could not delete terminal-auth token without a Firebase user root.', {
          serviceName,
          errorName: deleteError instanceof Error ? deleteError.name : 'UnknownError',
        });
      } else {
        logger.error(`Could not delete token ${doc.id} after terminal auth failure`, deleteError);
      }
    }

    return {
      kind: 'terminal_error',
      error: new TerminalServiceAuthError(
        serviceName,
        null,
        providerUserId,
        lifecycleFailure.statusCode,
        lifecycleFailure.providerErrorCode,
        lifecycleFailure.providerErrorMessage,
        lifecycleOriginalError,
        {
          reason: SERVICE_AUTH_CLEANUP_REASONS.TerminalAuthFailure,
          tokenCount: 1,
          deletedTokenCount,
          preservedTokenCount: 0,
          partnerDeauthorizeAttempted: 0,
          partnerDeauthorizeFailed: 0,
          localCleanupStatus,
          connectionStateUpdate: 'unchanged',
          fallbackTokenRootCleanupPerformed: false,
        },
      ),
    };
  }

  let cleanupOutcome: ServiceAuthCleanupOutcome;
  let latestSnapshot: DocumentSnapshot | null = null;

  try {
    const cleanupResult = await cleanupTerminalAuthToken(
      doc,
      serviceName,
      {
        providerUserId,
        statusCode: lifecycleFailure.statusCode,
        providerErrorCode: lifecycleFailure.providerErrorCode,
        providerErrorMessage: lifecycleFailure.providerErrorMessage,
      },
      options,
    );

    cleanupOutcome = cleanupResult.outcome;
    latestSnapshot = cleanupResult.latestSnapshot;

    if (cleanupResult.skippedBecauseTokenChanged && latestSnapshot) {
      if (options.opaqueTelemetry) {
        logger.info('[ServiceAuth] Skipping terminal-auth cleanup because a newer token snapshot exists.', {
          serviceName,
        });
      } else {
        logger.info(`Skipping terminal auth cleanup for ${serviceName} token ${doc.id} because a newer token snapshot already exists.`);
      }

      return {
        kind: 'retry_with_latest_snapshot',
        latestSnapshot,
      };
    }
  } catch (cleanupError) {
    if (options.opaqueTelemetry) {
      logger.error('[ServiceAuth] Failed to clean up provider token after terminal auth failure.', {
        serviceName,
        errorName: cleanupError instanceof Error ? cleanupError.name : 'UnknownError',
      });
    } else {
      logger.error(`Failed to clean up ${serviceName} token ${doc.id} after terminal auth failure. Preserving any newer reconnect state and returning a terminal auth error.`, cleanupError);
    }

    cleanupOutcome = {
      reason: SERVICE_AUTH_CLEANUP_REASONS.TerminalAuthFailure,
      tokenCount: 1,
      deletedTokenCount: 0,
      preservedTokenCount: 0,
      partnerDeauthorizeAttempted: 0,
      partnerDeauthorizeFailed: 0,
      localCleanupStatus: 'partial',
      connectionStateUpdate: 'unchanged',
      fallbackTokenRootCleanupPerformed: false,
    };

    try {
      const didMarkReconnectRequired = await markServiceReconnectRequired(
        firebaseUserID,
        serviceName,
        lifecycleFailure.providerErrorCode,
        lifecycleFailure.providerErrorMessage,
        Date.now(),
        {
          providerUserId,
          expectedTokenCredential: {
            tokenRef: doc.ref,
            credential: getTokenCredentialSnapshot(
              serviceTokenData as unknown as Record<string, unknown>,
            ),
          },
        },
      );

      if (didMarkReconnectRequired) {
        cleanupOutcome.connectionStateUpdate = 'reconnect_required';
      }
    } catch (metaError) {
      if (options.opaqueTelemetry) {
        logger.error('[ServiceAuth] Failed to persist reconnect-required state after terminal auth failure.', {
          serviceName,
          errorName: metaError instanceof Error ? metaError.name : 'UnknownError',
        });
      } else {
        logger.error(`Failed to persist reconnect-required state for ${serviceName} user ${firebaseUserID}`, metaError);
      }
    }
  }

  const terminalError = new TerminalServiceAuthError(
    serviceName,
    firebaseUserID,
    providerUserId,
    lifecycleFailure.statusCode,
    lifecycleFailure.providerErrorCode,
    lifecycleFailure.providerErrorMessage,
    lifecycleOriginalError,
    cleanupOutcome,
  );

  logger.warn('Service auth failure requires reconnect', options.opaqueTelemetry
    ? {
      serviceName,
      statusCode: lifecycleFailure.statusCode,
      providerErrorCode: lifecycleFailure.providerErrorCode,
      dlqContext: terminalError.dlqContext,
      cleanupOutcome,
    }
    : {
      serviceName,
      firebaseUserID,
      providerUserId,
      statusCode: lifecycleFailure.statusCode,
      providerErrorCode: lifecycleFailure.providerErrorCode,
      providerErrorMessage: lifecycleFailure.providerErrorMessage,
      dlqContext: terminalError.dlqContext,
      cleanupOutcome,
    });

  return {
    kind: 'terminal_error',
    error: terminalError,
  };
}
