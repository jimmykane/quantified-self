import type { ManualImportGuard } from '../shared/manual-import-guard';
import { TrainingLoadSourceWrite } from '../training-load/training-load-source-write';
import { onRequest } from 'firebase-functions/v2/https';
import * as logger from 'firebase-functions/logger';
import * as admin from 'firebase-admin';
import { FieldValue } from 'firebase-admin/firestore';
import { EventInterface, Privacy } from '@sports-alliance/sports-lib';
import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { gunzipSync } from 'node:zlib';

import {
  ALLOWED_CORS_ORIGINS,
  ENFORCE_APP_CHECK,
  assertEventWriteUserActive,
  EventWriteSkippedForDeletedUserError,
  hasProAccess,
  isFunctionsEmulator,
  setEventDocumentIfUserActive,
} from '../utils';
import { EventWriter, FirestoreAdapter, StorageAdapter, OriginalFile } from '../shared/event-writer';
import { getContentAddressedOriginalPath, saveChecksummedStorageFile } from '../shared/storage-file-save';
import { generateActivityID } from '../shared/id-generator';
import { EVENT_PROCESSING_ENTITY, ProcessingMetaData } from '../shared/processing-metadata.interface';
import { SPORTS_LIB_VERSION } from '../shared/sports-lib-version.node';
import { sportsLibVersionToCode } from '../reparse/sports-lib-reparse.service';
import { USAGE_LIMITS } from '../../../shared/limits';
import { FUNCTIONS_MANIFEST } from '../../../shared/functions-manifest';
import {
  ACTIVITY_PROCESSING_HTTPS_RUNTIME_OPTIONS,
  MAX_ACTIVITY_DECOMPRESSED_BYTES,
  MAX_ACTIVITY_DECOMPRESSED_BYTES_LABEL,
  MAX_ACTIVITY_UPLOAD_BYTES,
  MAX_ACTIVITY_UPLOAD_BYTES_LABEL,
} from '../shared/activity-processing-config';
import { parseActivityFilePayload } from '../shared/activity-file-parser';
import type { JsonParserFailures } from '../shared/activity-file-parser';
import { getActivityParserDiagnostics } from '../shared/activity-parser-diagnostics';
import { inspectFitPayload } from '../shared/fit-payload';
import { uploadDebugFile } from '../debug-utils';
import { isSupportedActivityFileBaseExtension } from '../../../shared/activity-file-formats';
import { prepareImportedEventWrite, preserveImportedActivityEdits, preserveImportedEventEdits } from '../shared/import-preservation';
import { ACTIVITY_IDENTITY_CONFLICT_MESSAGE, isActivityIdentityConflict } from '../shared/activity-identity-conflict';

const ROUTE_OR_COURSE_ACTIVITY_UPLOAD_ERROR_MESSAGE = 'This file looks like a route/course, not a workout activity. Use route upload for routes.';
const NON_ACTIVITY_FIT_UPLOAD_ERROR_MESSAGE = 'This FIT file is not a recorded workout. Please select an activity FIT file instead of monitoring, settings or segment data.';
const ACCOUNT_DELETION_UPLOAD_ERROR_MESSAGE = 'Account deletion is in progress. Please sign in again.';
const ROUTE_ONLY_PARSER_ERROR_PATTERN = /no activities found in gpx.*importroutesfromgpx.*routes/i;
const ROUTE_OR_COURSE_ACTIVITY_TYPES = new Set(['route', 'course']);

class HttpStatusError extends Error {
  constructor(public readonly status: number, message: string, public readonly code?: string) {
    super(message);
    this.name = 'HttpStatusError';
  }
}

function normalizeString(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function getUnknownMethodResult(target: Record<string, unknown>, methodName: string): unknown {
  const method = target[methodName];

  if (typeof method !== 'function') {
    return undefined;
  }

  try {
    return method.call(target);
  } catch {
    return undefined;
  }
}

function isRouteOrCourseActivityType(value: unknown): boolean {
  return ROUTE_OR_COURSE_ACTIVITY_TYPES.has(normalizeString(value));
}

function isRouteOrCourseActivity(activity: unknown): boolean {
  if (!isObjectRecord(activity)) {
    return false;
  }

  const activityJSON = getUnknownMethodResult(activity, 'toJSON');
  const activityJSONRecord = isObjectRecord(activityJSON) ? activityJSON : null;

  return [
    activity.type,
    activity.activityType,
    getUnknownMethodResult(activity, 'getType'),
    getUnknownMethodResult(activity, 'getActivityType'),
    activityJSONRecord?.type,
    activityJSONRecord?.activityType,
  ].some(isRouteOrCourseActivityType);
}

function assertUploadedActivitiesAreWorkouts(activities: readonly unknown[]): void {
  if (activities.some(isRouteOrCourseActivity)) {
    throw new HttpStatusError(400, ROUTE_OR_COURSE_ACTIVITY_UPLOAD_ERROR_MESSAGE, 'route_file_in_activity_upload');
  }
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  if (typeof error === 'string') {
    return error;
  }

  return '';
}

function isRouteOnlyParserError(error: unknown): boolean {
  return ROUTE_ONLY_PARSER_ERROR_PATTERN.test(getErrorMessage(error));
}

function hasGzipMagic(data: Buffer): boolean {
  return data.length > 2 && data[0] === 0x1f && data[1] === 0x8b;
}

function normalizeExtension(extension: string): string {
  const normalized = extension.trim().toLowerCase();

  return normalized.startsWith('.') ? normalized.slice(1) : normalized;
}

function getBaseExtension(extension: string): string {
  return extension.endsWith('.gz') ? extension.slice(0, -3) : extension;
}

function getRejectedUploadContext(userID: string, payload: Buffer, extension: string) {
  return {
    userID,
    // A content digest links exact parser inputs and their debug captures across re-uploads,
    // including after account recreation, without logging potentially private filenames.
    payloadSha256: createHash('sha256').update(payload).digest('hex'),
    ...(getBaseExtension(extension) === 'fit'
      ? { fitEnvelopeReason: inspectFitPayload(payload).reason }
      : {}),
  };
}

function resolveExtensionFromFilename(filename?: string): string | null {
  if (!filename) {
    return null;
  }

  const name = basename(filename).toLowerCase().trim();

  if (!name.includes('.')) {
    return null;
  }

  const parts = name.split('.').filter(Boolean);

  if (parts.length < 2) {
    return null;
  }

  const ext = parts[parts.length - 1];

  if (ext === 'gz' && parts.length >= 3) {
    return `${parts[parts.length - 2]}.gz`;
  }

  return ext;
}

function resolveUploadExtension(
  extensionHeader?: string,
  originalFilenameHeader?: string,
): string {
  const fromHeader = extensionHeader ? normalizeExtension(extensionHeader) : '';
  const fromFilename = resolveExtensionFromFilename(originalFilenameHeader);
  const resolved = fromHeader || (fromFilename ? normalizeExtension(fromFilename) : '');

  if (!resolved) {
    throw new HttpStatusError(400, 'File extension is required.');
  }

  const baseExtension = getBaseExtension(resolved);

  if (!isSupportedActivityFileBaseExtension(baseExtension)) {
    throw new HttpStatusError(400, `Unsupported file extension: ${baseExtension}. Supported: fit, gpx, tcx, json, sml.`);
  }

  if (resolved.endsWith('.gz')) {
    return `${baseExtension}.gz`;
  }

  return baseExtension;
}

function resolveStoredExtension(resolvedExtension: string, payload: Buffer): string {
  const baseExtension = getBaseExtension(resolvedExtension);

  if (resolvedExtension.endsWith('.gz')) {
    return `${baseExtension}.gz`;
  }

  if (hasGzipMagic(payload)) {
    return `${baseExtension}.gz`;
  }

  return baseExtension;
}

function maybeDecompressPayloadForParsing(payload: Buffer, resolvedExtension: string): Buffer {
  const shouldDecompress = resolvedExtension.endsWith('.gz')
    || hasGzipMagic(payload);

  if (!shouldDecompress) {
    return payload;
  }

  try {
    return gunzipSync(payload, { maxOutputLength: MAX_ACTIVITY_DECOMPRESSED_BYTES });
  } catch (error) {
    logger.warn('[uploadActivity] Gzip decompression failed', {
      error,
      compressedBytes: payload.length,
      maxDecompressedBytes: MAX_ACTIVITY_DECOMPRESSED_BYTES,
      resolvedExtension,
    });

    if ((error as { code?: unknown } | undefined)?.code === 'ERR_BUFFER_TOO_LARGE') {
      throw new HttpStatusError(
        400,
        `File is too large after decompression. Maximum decompressed size is ${MAX_ACTIVITY_DECOMPRESSED_BYTES_LABEL}.`,
      );
    }

    throw new HttpStatusError(400, 'Could not decompress uploaded payload.');
  }
}

function resolveEventNameFromHeader(originalFilenameHeader?: string): string | null {
  if (!originalFilenameHeader) {
    return null;
  }

  const baseName = basename(originalFilenameHeader).trim();

  if (!baseName) {
    return null;
  }

  const noExtension = baseName.replace(/\.(fit|gpx|tcx|json|sml)(\.gz)?$/i, '').trim();

  return noExtension || null;
}

function resolveOriginalFilename(
  encodedOriginalFilenameHeader?: string,
  originalFilenameHeader?: string,
): string | undefined {
  const trimmedEncodedHeader = encodedOriginalFilenameHeader?.trim();

  if (trimmedEncodedHeader) {
    try {
      const decodedFilename = decodeURIComponent(trimmedEncodedHeader).trim();

      if (decodedFilename) {
        return decodedFilename;
      }
    } catch (error) {
      logger.warn('[uploadActivity] Failed to decode original filename header', error);
    }
  }

  const trimmedOriginalFilename = originalFilenameHeader?.trim();

  return trimmedOriginalFilename || undefined;
}

async function verifyFirebaseUserIDFromAuthorizationHeader(
  authorizationHeader?: string,
): Promise<string> {
  if (!authorizationHeader || !authorizationHeader.startsWith('Bearer ')) {
    throw new HttpStatusError(401, 'Missing or invalid Authorization header.');
  }

  const token = authorizationHeader.substring('Bearer '.length).trim();

  if (!token) {
    throw new HttpStatusError(401, 'Missing Firebase ID token.');
  }

  try {
    const decodedToken = await admin.auth().verifyIdToken(token, true);

    return decodedToken.uid;
  } catch (error) {
    logger.warn('[uploadActivity] Firebase ID token verification failed', error);
    const authErrorCode = (error as { code?: string } | undefined)?.code;

    if (authErrorCode === 'auth/id-token-revoked' || authErrorCode === 'auth/user-disabled') {
      throw new HttpStatusError(401, 'Session expired. Please sign in again.');
    }

    throw new HttpStatusError(401, 'Unauthenticated request.');
  }
}

async function verifyAppCheckHeader(appCheckHeader?: string): Promise<void> {
  if (!ENFORCE_APP_CHECK || (process.env.GCLOUD_PROJECT === 'demo-qs-mobile' && isFunctionsEmulator())) {
    return;
  }

  if (!appCheckHeader) {
    throw new HttpStatusError(401, 'Missing App Check token.');
  }

  try {
    await admin.appCheck().verifyToken(appCheckHeader);
  } catch (error) {
    logger.warn('[uploadActivity] App Check verification failed', error);
    throw new HttpStatusError(401, 'Invalid App Check token.');
  }
}

async function resolveUploadLimitForUser(userID: string): Promise<number | null> {
  if (await hasProAccess(userID)) {
    return null;
  }

  return USAGE_LIMITS.free;
}

async function getEventCountForUser(userID: string): Promise<number> {
  const countSnapshot = await admin.firestore()
    .collection('users')
    .doc(userID)
    .collection('events')
    .count()
    .get();

  return countSnapshot.data().count;
}

async function eventExistsForUser(userID: string, eventID: string): Promise<boolean> {
  const snapshot = await admin.firestore()
    .doc(`users/${userID}/events/${eventID}`)
    .get();

  return snapshot.exists;
}

export function generateUploadEventID(userID: string, payload: Buffer, resolvedExtension: string): string {
  const baseExtension = getBaseExtension(resolvedExtension);

  return createHash('sha256')
    .update(baseExtension)
    .update(':')
    .update(userID)
    .update(':')
    .update(payload)
    .digest('hex');
}

function getFirestoreAdapter(userID: string, sourceWrite: TrainingLoadSourceWrite, guard?: ManualImportGuard): FirestoreAdapter {
  const writeEvent: typeof preserveImportedEventEdits = guard
    ? (incoming, existing) => ({ ...preserveImportedEventEdits(incoming, existing), syntheticDemo: true })
    : preserveImportedEventEdits;

  return {
    prepareTrainingLoad: sourceWrite.prepareTrainingLoad,
    setDoc: async (path: string[], data: unknown) => {
      const documentPath = path.join('/');
      const documentRef = admin.firestore().doc(documentPath);
      const isEventDocument = path.length === 4 && path[0] === 'users' && path[2] === 'events';
      const isActivityDocument = path.length === 4 && path[0] === 'users' && path[2] === 'activities';
      await setEventDocumentIfUserActive(
        userID,
        `activity_upload_writer:${documentPath}`,
        documentRef,
        data,
        undefined,
        isEventDocument ? writeEvent : isActivityDocument ? preserveImportedActivityEdits : undefined,
        sourceWrite.assertCurrent,
      );
    },
    createBlob: (data: Uint8Array) => Buffer.from(data),
    generateID: () => admin.firestore().collection('tmp').doc().id,
  };
}

function getStorageAdapter(userID: string, guard?: ManualImportGuard): StorageAdapter {
  return {
    uploadFile: async (path: string, data: unknown) => {
      if (!guard) await assertEventWriteUserActive(userID, `activity_upload_original_file:${path}`);

      if (!Buffer.isBuffer(data)) throw new Error('Expected binary activity upload.');

      const targetPath = getContentAddressedOriginalPath(path, data);

      if (guard) return { path: targetPath, generation: await guard.retain(targetPath, data) };
      const file = admin.storage().bucket().file(targetPath);
      await saveChecksummedStorageFile(file, data);
      const [metadata] = await file.getMetadata();

      return { path: targetPath, generation: metadata.generation };
    },
    getBucketName: () => admin.storage().bucket().name,
  };
}

async function persistProcessingMetadata(userID: string, eventID: string, sourceWrite: TrainingLoadSourceWrite): Promise<void> {
  const processingPayload: ProcessingMetaData = {
    processingEntity: EVENT_PROCESSING_ENTITY,
    sportsLibVersion: SPORTS_LIB_VERSION,
    sportsLibVersionCode: sportsLibVersionToCode(SPORTS_LIB_VERSION),
    processedAt: FieldValue.serverTimestamp(),
  };

  const processingRef = admin.firestore()
    .doc(`users/${userID}/events/${eventID}/metaData/processing`);

  await setEventDocumentIfUserActive(
    userID,
    'activity_upload_processing_metadata',
    processingRef,
    processingPayload,
    { merge: true },
    undefined,
    sourceWrite.assertCurrent,
  );
}

async function persistManualUploadOrigin(
  userID: string,
  eventID: string,
  sourceWrite: TrainingLoadSourceWrite,
  attemptHeader: string | undefined,
): Promise<void> {
  // The event ID is stable across uploads. Clear the previous attempt on legacy requests, too.
  const attemptId = attemptHeader && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(attemptHeader)
    ? attemptHeader : null;

  await setEventDocumentIfUserActive(
    userID,
    'activity_upload_origin_metadata',
    admin.firestore().doc(`users/${userID}/events/${eventID}/metaData/manualUploadOrigin`),
    { kind: 'manualUpload', version: 1, attemptId },
    { merge: true },
    undefined,
    sourceWrite.assertCurrent,
  );
}

export const uploadActivity = onRequest({
  region: FUNCTIONS_MANIFEST.uploadActivity.region,
  ...ACTIVITY_PROCESSING_HTTPS_RUNTIME_OPTIONS,
  cors: ALLOWED_CORS_ORIGINS,
}, async (request, response) => {
  if (request.method !== 'POST') {
    response.status(405).json({ error: 'Method Not Allowed. Use POST.' });

    return;
  }

  try {
    const userID = await verifyFirebaseUserIDFromAuthorizationHeader(request.header('authorization'));
    await verifyAppCheckHeader(request.header('X-Firebase-AppCheck') || request.header('x-firebase-appcheck'));
    await assertEventWriteUserActive(userID, 'activity_upload_start');

    const originalFilename = resolveOriginalFilename(
      request.header('X-Original-Filename-Encoded') || request.header('x-original-filename-encoded') || undefined,
      request.header('X-Original-Filename') || request.header('x-original-filename') || undefined,
    );

    const resolvedExtension = resolveUploadExtension(
      request.header('X-File-Extension') || request.header('x-file-extension') || undefined,
      originalFilename,
    );

    const result = await importManualActivity(userID, request.rawBody, resolvedExtension,
      originalFilename, request.header('X-Upload-Attempt-Id'));

    response.status(200).json(result);
  } catch (error) {
    if (isActivityIdentityConflict(error)) {
      response.status(409).json({ error: ACTIVITY_IDENTITY_CONFLICT_MESSAGE, code: error.code });

      return;
    }

    if (error instanceof EventWriteSkippedForDeletedUserError) {
      response.status(409).json({
        error: ACCOUNT_DELETION_UPLOAD_ERROR_MESSAGE,
        code: error.code,
      });

      return;
    }

    if (error instanceof Error && 'code' in error && error.code === 'permission-denied') {
      response.status(403).json({ error: error.message });

      return;
    }

    if (error instanceof HttpStatusError) {
      const body = error.code ? { error: error.message, code: error.code } : { error: error.message };
      response.status(error.status).json(body);

      return;
    }

    logger.error('[uploadActivity] Upload failed', error);
    response.status(500).json({ error: 'Could not upload activity.' });
  }
});

/** Auth and App Check belong to the transport. Every caller retains the same quota and deletion checks. */
export async function importManualActivity(
  userID: string, rawBody: Buffer, resolvedExtension: string, originalFilename?: string,
  attemptId?: string, guard?: ManualImportGuard,
) {
  if (!rawBody || rawBody.length === 0) {
    throw new HttpStatusError(400, 'File payload is empty.');
  }

  if (rawBody.length > MAX_ACTIVITY_UPLOAD_BYTES) {
    throw new HttpStatusError(400, `File is too large (${(rawBody.length / 1024 / 1024).toFixed(1)}MB). Maximum size is ${MAX_ACTIVITY_UPLOAD_BYTES_LABEL}.`);
  }

  const payloadForParsing = maybeDecompressPayloadForParsing(rawBody, resolvedExtension);
  const eventID = generateUploadEventID(userID, payloadForParsing, resolvedExtension);
  const eventAlreadyExists = await eventExistsForUser(userID, eventID);

  const currentCount = await getEventCountForUser(userID);
  const uploadLimit = await resolveUploadLimitForUser(userID);

  if (uploadLimit !== null && currentCount >= uploadLimit && !eventAlreadyExists) {
    throw new HttpStatusError(429, `Upload limit reached for your tier. You have ${currentCount} events. Limit is ${uploadLimit}.`);
  }

  let event: EventInterface;
  let jsonParserFailures: JsonParserFailures | undefined;

  try {
    event = await parseActivityFilePayload(payloadForParsing, resolvedExtension, undefined, failures => {
      jsonParserFailures = failures;
    });
  } catch (error) {
    if (error instanceof HttpStatusError) {
      throw error;
    }

    if (getBaseExtension(resolvedExtension) === 'fit' && isObjectRecord(error)
      && error.code === 'PARSING_LIB_ERROR' && error.message === 'FIT file is not an activity file') {
      logger.info('[uploadActivity] Rejected non-activity FIT file', {
        ...getRejectedUploadContext(userID, payloadForParsing, resolvedExtension),
        resolvedExtension,
        reason: 'fit_not_activity',
      });
      throw new HttpStatusError(400, NON_ACTIVITY_FIT_UPLOAD_ERROR_MESSAGE, 'fit_not_activity');
    }

    if (isRouteOnlyParserError(error)) {
      logger.warn('[uploadActivity] Rejected route/course file submitted to activity upload', {
        ...getRejectedUploadContext(userID, payloadForParsing, resolvedExtension),
        resolvedExtension,
        reason: 'route_only',
      });
      throw new HttpStatusError(400, ROUTE_OR_COURSE_ACTIVITY_UPLOAD_ERROR_MESSAGE, 'route_file_in_activity_upload');
    }

    if (guard) throw new Error('Generated activity failed parsing.');
    const rejectedUploadContext = getRejectedUploadContext(userID, payloadForParsing, resolvedExtension);
    logger.warn('[uploadActivity] Activity parsing failed', {
      ...getActivityParserDiagnostics(error, payloadForParsing, resolvedExtension, jsonParserFailures),
      ...rejectedUploadContext,
    });

    try {
      await assertEventWriteUserActive(userID, 'activity_upload_debug_file');
      // Retain bounded original bytes (including gzip), keyed by the logged parser-payload digest.
      await uploadDebugFile(
        rawBody,
        resolveStoredExtension(resolvedExtension, rawBody),
        rejectedUploadContext.payloadSha256,
        'manualUpload',
        userID,
      );
    } catch {
      // Diagnostic storage or a failed deletion check must not replace the parser's HTTP 400.
      logger.warn('[uploadActivity] Could not retain rejected upload for debugging', rejectedUploadContext);
    }

    throw new HttpStatusError(400, 'Could not parse uploaded payload.');
  }

  const activities = event.getActivities();
  assertUploadedActivitiesAreWorkouts(activities);

  event.setID(eventID);

  if (guard) event.privacy = Privacy.Private;

  const resolvedEventName = resolveEventNameFromHeader(originalFilename);

  if (resolvedEventName) {
    event.name = resolvedEventName;
  }

  for (let i = 0; i < activities.length; i++) {
    if (!activities[i].getID()) {
      activities[i].setID(await generateActivityID(eventID, i));
    }
  }

  const originalFile: OriginalFile = {
    data: rawBody,
    extension: resolveStoredExtension(resolvedExtension, rawBody),
    startDate: event.startDate,
    originalFilename,
  };

  const sourceWrite = new TrainingLoadSourceWrite(userID, event => guard
    ? prepareImportedEventWrite(userID, event, guard.authorize) : prepareImportedEventWrite(userID, event),
    guard?.authorize);

  const writer = new EventWriter(getFirestoreAdapter(userID, sourceWrite, guard), getStorageAdapter(userID, guard));
  await writer.writeAllEventData(userID, event, originalFile);
  await persistProcessingMetadata(userID, eventID, sourceWrite);
  await persistManualUploadOrigin(userID, eventID, sourceWrite, attemptId);

  return {
    eventId: eventID,
    activitiesCount: activities.length,
    uploadLimit,
    uploadCountAfterWrite: eventAlreadyExists ? currentCount : (currentCount + 1),
  };
}
