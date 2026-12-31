import { z } from 'zod';
import { onRequest } from 'firebase-functions/v2/https';
import * as logger from 'firebase-functions/logger';
import * as admin from 'firebase-admin';
import { FieldValue } from 'firebase-admin/firestore';
import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { gunzipSync } from 'node:zlib';
import {
  EventInterface,
  EventUtilities,
} from '@sports-alliance/sports-lib';

import {
  ALLOWED_CORS_ORIGINS,
  ENFORCE_APP_CHECK,
  assertEventWriteUserActive,
  hasProAccess,
  setEventDocumentIfUserActive,
  type SetEventWriteOptions,
} from '../utils';
import { EventWriter, FirestoreAdapter, OriginalFile, StorageAdapter } from '../shared/event-writer';
import { saveChecksummedStorageFile } from '../shared/storage-file-save';
import { generateActivityID } from '../shared/id-generator';
import { EVENT_PROCESSING_ENTITY, ProcessingMetaData } from '../shared/processing-metadata.interface';
import { SPORTS_LIB_VERSION } from '../shared/sports-lib-version.node';
import { sportsLibVersionToCode } from '../reparse/sports-lib-reparse.service';
import { USAGE_LIMITS } from '../../../shared/limits';
import { FUNCTIONS_MANIFEST } from '../../../shared/functions-manifest';
import { sanitizeEventFirestoreWritePayload } from '../../../shared/firestore-write-sanitizer';
import { preserveEventTagsOnRewrite } from '../../../shared/event-tags';
import {
  TOOL_COMPARISON_EVENT_ID_HEADER,
  buildToolComparisonContentHashParts,
  buildToolComparisonEventIDHashParts,
  getToolComparisonBaseExtension,
  normalizeToolComparisonEventIDHint,
} from '../../../shared/tool-comparison-id';
import { isSupportedActivityFileBaseExtension } from '../../../shared/activity-file-formats';
import {
  ACTIVITY_PROCESSING_HTTPS_RUNTIME_OPTIONS,
  MAX_ACTIVITY_DECOMPRESSED_BYTES,
  MAX_ACTIVITY_DECOMPRESSED_BYTES_LABEL,
  MAX_ACTIVITY_UPLOAD_BYTES,
  MAX_ACTIVITY_UPLOAD_BYTES_LABEL,
} from '../shared/activity-processing-config';
import { parseActivityFilePayload } from '../shared/activity-file-parser';
import { getActivityParserDiagnostics } from '../shared/activity-parser-diagnostics';
import { getUserDeletionGuardState } from '../shared/user-deletion-guard';
import { prepareBenchmarkEvidence } from '../../../shared/benchmark-evidence-snapshot';
import { toBenchmarkRecording } from '../../../shared/benchmark-group-evidence';
import { benchmarkSourceDigest, saveBenchmarkEvidence } from './benchmark-evidence-store';

const FILE_MANIFEST_HEADER = 'X-Tool-Comparison-Files-Encoded';
const TITLE_HEADER = 'X-Tool-Comparison-Title-Encoded';
const MIN_COMPARISON_FILES = 2;
const MAX_COMPARISON_FILES = 10;
const MAX_AUTOMATIC_EVIDENCE_SAMPLES = 2_000_000;
const MAX_TOOL_COMPARISON_UPLOAD_BYTES = 30 * 1024 * 1024;
const MAX_TOOL_COMPARISON_DECOMPRESSED_BYTES = MAX_ACTIVITY_DECOMPRESSED_BYTES;
const MAX_FILE_MANIFEST_HEADER_BYTES = 16 * 1024;
const MAX_TITLE_HEADER_BYTES = 1024;
const MAX_ORIGINAL_FILENAME_LENGTH = 240;
const MAX_COMPARISON_TITLE_LENGTH = 120;
const GENERATED_MERGE_DESCRIPTION_PREFIX = 'a merge of 2 or more activit';
const DUPLICATE_FILE_CONTENT_MESSAGE = 'Selected files include identical file content. Remove duplicates and try again.';

interface ToolComparisonManifestFile {
  originalFilename?: unknown;
  extension?: unknown;
  byteLength?: unknown;
}

interface NormalizedComparisonFile {
  originalFilename?: string;
  extension: string;
  baseExtension: string;
  byteLength: number;
  startOffset: number;
  endOffset: number;
}

interface ParsedComparisonFile {
  event: EventInterface;
  originalFile: OriginalFile;
}

interface MergedComparisonWriteData {
  mergedEvent: EventInterface;
  originalFiles: OriginalFile[];
  activitiesCount: number;
  benchmarkDevices: string[];
  deviceLabels?: (string | null)[];
}

interface PreparedComparisonFile {
  file: NormalizedComparisonFile;
  rawBytes: Buffer;
  payloadForParsing: Buffer;
  contentHash: string;
}

interface ExistingComparisonEventData {
  exists: boolean;
  isBenchmarkComparison: boolean;
  isMerge: boolean;
  mergeType: string | null;
  toolSource: string | null;
  comparisonTitle: string | null;
  sourceFilesCount: number | null;
  activitiesCount: number | null;
  benchmarkStatus: string | null;
  benchmarkDevices: string[];
  originalFilesCount: number;
  hasProcessingMetadata: boolean;
}

interface ExistingComparisonRepairResult {
  comparisonEvent: ExistingComparisonEventData;
  needsRewrite: boolean;
}

type ComparisonConflictReason = 'account_deletion_in_progress' | 'account_setup_incomplete'
  | 'duplicate_file_content' | 'comparison_file_mismatch' | 'existing_non_benchmark_event'
  | 'account_unavailable_during_persistence';

export class HttpStatusError extends Error {
  constructor(public readonly status: number, message: string, public readonly conflictReason?: ComparisonConflictReason) {
    super(message);
    this.name = 'HttpStatusError';
  }
}

function logComparisonConflict(reason: ComparisonConflictReason | 'unknown_conflict'): void {
  try {
    const diagnostics = { statusCode: 409, reason };

    if (reason === 'existing_non_benchmark_event') {
      logger.error('[createToolComparisonEvent] Deterministic comparison ID points to a non-benchmark event.', diagnostics);
    } else {
      logger.warn('[createToolComparisonEvent] Comparison rejected', diagnostics);
    }
  } catch { /* Diagnostic logging must not change the HTTP response. */ }
}

function sha256Hex(parts: ReadonlyArray<string | Buffer>): string {
  const hash = createHash('sha256');

  for (const part of parts) {
    hash.update(part);
  }

  return hash.digest('hex');
}

function hasGzipMagic(data: Buffer): boolean {
  return data.length > 2 && data[0] === 0x1f && data[1] === 0x8b;
}

function normalizeExtension(extension: string): string {
  const normalized = extension.trim().toLowerCase();

  return normalized.startsWith('.') ? normalized.slice(1) : normalized;
}

function resolveExtensionFromFilename(filename?: string): string | null {
  if (!filename) {
    return null;
  }

  const name = sanitizeOriginalFilename(filename)?.toLowerCase().trim();

  if (!name || !name.includes('.')) {
    return null;
  }

  const parts = name.split('.').filter(Boolean);

  if (parts.length < 2) {
    return null;
  }

  const extension = parts[parts.length - 1];

  if (extension === 'gz' && parts.length >= 3) {
    return `${parts[parts.length - 2]}.gz`;
  }

  return extension;
}

function resolveComparisonExtension(extensionHeader?: string, originalFilename?: string): string {
  const fromHeader = extensionHeader ? normalizeExtension(extensionHeader) : '';
  const fromFilename = resolveExtensionFromFilename(originalFilename);
  const resolved = fromHeader || (fromFilename ? normalizeExtension(fromFilename) : '');

  if (!resolved) {
    throw new HttpStatusError(400, 'File extension is required.');
  }

  const baseExtension = getToolComparisonBaseExtension(resolved);

  if (!isSupportedActivityFileBaseExtension(baseExtension)) {
    throw new HttpStatusError(400, `Unsupported file extension: ${baseExtension}. Supported: fit, gpx, tcx, json, sml.`);
  }

  if (resolved.endsWith('.gz')) {
    return `${baseExtension}.gz`;
  }

  return baseExtension;
}

function detectComparisonExtension(payload: Buffer): string {
  if (payload.length >= 12 && payload.subarray(8, 12).toString('ascii') === '.FIT') return 'fit';
  const prefix = payload.subarray(0, 8192).toString('utf8').trimStart();

  if (prefix.startsWith('{') || prefix.startsWith('[')) return 'json';
  const root = prefix.replace(/^(?:\s*<\?[^?]*\?>|\s*<!--[\s\S]*?-->)*\s*/, '').match(/^<(?:[\w.-]+:)?(gpx|trainingcenterdatabase|sml)(?=[\s/>])/i)?.[1]?.toLowerCase();

  if (root === 'trainingcenterdatabase') return 'tcx';

  if (root === 'gpx' || root === 'sml') return root;
  throw new HttpStatusError(400, 'Could not identify the attached recording format. Use a named FIT, TCX, GPX, SML or JSON file.');
}

function resolveStoredExtension(resolvedExtension: string, payload: Buffer): string {
  const baseExtension = getToolComparisonBaseExtension(resolvedExtension);

  if (resolvedExtension.endsWith('.gz')) {
    return `${baseExtension}.gz`;
  }

  if (hasGzipMagic(payload)) {
    return `${baseExtension}.gz`;
  }

  return baseExtension;
}

function maybeDecompressPayloadForParsing(payload: Buffer, resolvedExtension: string, maximumBytes = MAX_ACTIVITY_DECOMPRESSED_BYTES): Buffer {
  const shouldDecompress = resolvedExtension.endsWith('.gz') || hasGzipMagic(payload);

  if (!shouldDecompress) {
    return payload;
  }

  try {
    return gunzipSync(payload, { maxOutputLength: maximumBytes });
  } catch (error) {
    logger.warn('[createToolComparisonEvent] Gzip decompression failed', {
      error,
      compressedBytes: payload.length,
      maxDecompressedBytes: maximumBytes,
      resolvedExtension,
    });

    if ((error as { code?: unknown } | undefined)?.code === 'ERR_BUFFER_TOO_LARGE') {
      throw new HttpStatusError(
        400,
        `File is too large after decompression. Maximum decompressed size is ${maximumBytes === MAX_ACTIVITY_DECOMPRESSED_BYTES ? MAX_ACTIVITY_DECOMPRESSED_BYTES_LABEL : `${maximumBytes / 1024 / 1024}MB`}.`,
      );
    }

    throw new HttpStatusError(400, 'Could not decompress uploaded payload.');
  }
}

function sanitizeOriginalFilename(filename?: string): string | undefined {
  const trimmed = `${filename || ''}`.trim();

  if (!trimmed) {
    return undefined;
  }

  const normalizedSeparators = trimmed.replace(/\\/g, '/');
  const baseName = basename(normalizedSeparators).trim();

  if (!baseName) {
    return undefined;
  }

  return baseName.slice(0, MAX_ORIGINAL_FILENAME_LENGTH);
}

function stripComparisonFileExtension(filename: string): string {
  return filename.replace(/\.(fit|gpx|tcx|json|sml)(\.gz)?$/i, '').trim();
}

function decodeOptionalHeaderValue(encodedValue?: string): string | undefined {
  const trimmed = encodedValue?.trim();

  if (!trimmed) {
    return undefined;
  }

  if (Buffer.byteLength(trimmed, 'utf8') > MAX_TITLE_HEADER_BYTES) {
    throw new HttpStatusError(400, 'Encoded request header is too large.');
  }

  try {
    return decodeURIComponent(trimmed).trim() || undefined;
  } catch (error) {
    logger.warn('[createToolComparisonEvent] Failed to decode header value', error);
    throw new HttpStatusError(400, 'Encoded request header is invalid.');
  }
}

function getRequestHeader(request: { header: (name: string) => string | undefined }, name: string): string | undefined {
  return request.header(name) || request.header(name.toLowerCase()) || undefined;
}

function parseFileManifest(encodedManifest?: string): ToolComparisonManifestFile[] {
  const trimmedManifest = encodedManifest?.trim();

  if (!trimmedManifest) {
    throw new HttpStatusError(400, `${FILE_MANIFEST_HEADER} header is required.`);
  }

  if (Buffer.byteLength(trimmedManifest, 'utf8') > MAX_FILE_MANIFEST_HEADER_BYTES) {
    throw new HttpStatusError(400, 'File manifest header is too large.');
  }

  let decodedManifest: string;

  try {
    decodedManifest = decodeURIComponent(trimmedManifest);
  } catch (error) {
    logger.warn('[createToolComparisonEvent] Failed to decode file manifest header', error);
    throw new HttpStatusError(400, 'File manifest header is invalid.');
  }

  let parsedManifest: unknown;

  try {
    parsedManifest = JSON.parse(decodedManifest);
  } catch (error) {
    logger.warn('[createToolComparisonEvent] Failed to parse file manifest JSON', error);
    throw new HttpStatusError(400, 'File manifest header is invalid JSON.');
  }

  if (!Array.isArray(parsedManifest)) {
    throw new HttpStatusError(400, 'File manifest must be an array.');
  }

  if (parsedManifest.length < MIN_COMPARISON_FILES) {
    throw new HttpStatusError(400, `At least ${MIN_COMPARISON_FILES} files are required for comparison.`);
  }

  if (parsedManifest.length > MAX_COMPARISON_FILES) {
    throw new HttpStatusError(400, `You can compare up to ${MAX_COMPARISON_FILES} files at once.`);
  }

  return parsedManifest as ToolComparisonManifestFile[];
}

function normalizeManifestFiles(
  manifestFiles: ToolComparisonManifestFile[],
  rawBodyLength: number,
  detectMissingExtension = false,
): NormalizedComparisonFile[] {
  let currentOffset = 0;

  const normalizedFiles = manifestFiles.map((file, index) => {
    const byteLength = file?.byteLength;

    if (typeof byteLength !== 'number' || !Number.isSafeInteger(byteLength) || byteLength <= 0) {
      throw new HttpStatusError(400, `File ${index + 1} has an invalid byte length.`);
    }

    if (byteLength > MAX_ACTIVITY_UPLOAD_BYTES) {
      throw new HttpStatusError(
        400,
        `File ${index + 1} is too large (${(byteLength / 1024 / 1024).toFixed(1)}MB). Maximum file size is ${MAX_ACTIVITY_UPLOAD_BYTES_LABEL}.`,
      );
    }

    const originalFilename = sanitizeOriginalFilename(
      typeof file?.originalFilename === 'string' ? file.originalFilename : undefined,
    );

    const suppliedExtension = z.string().safeParse(file?.extension).data;
    const extension = detectMissingExtension && !suppliedExtension ? 'auto' : resolveComparisonExtension(suppliedExtension, originalFilename);

    const startOffset = currentOffset;
    const endOffset = startOffset + byteLength;
    currentOffset = endOffset;

    return {
      originalFilename,
      extension,
      baseExtension: getToolComparisonBaseExtension(extension),
      byteLength,
      startOffset,
      endOffset,
    };
  });

  if (currentOffset !== rawBodyLength) {
    throw new HttpStatusError(400, 'File manifest byte lengths do not match request payload.');
  }

  if (currentOffset > MAX_TOOL_COMPARISON_UPLOAD_BYTES) {
    throw new HttpStatusError(
      400,
      `Combined file payload is too large (${(currentOffset / 1024 / 1024).toFixed(1)}MB). Maximum combined size is 30MB.`,
    );
  }

  return normalizedFiles;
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
    logger.warn('[createToolComparisonEvent] Firebase ID token verification failed', error);
    const authErrorCode = (error as { code?: string } | undefined)?.code;

    if (authErrorCode === 'auth/id-token-revoked' || authErrorCode === 'auth/user-disabled') {
      throw new HttpStatusError(401, 'Session expired. Please sign in again.');
    }

    throw new HttpStatusError(401, 'Unauthenticated request.');
  }
}

async function verifyAppCheckHeader(appCheckHeader?: string): Promise<void> {
  if (!ENFORCE_APP_CHECK) {
    return;
  }

  if (!appCheckHeader) {
    throw new HttpStatusError(401, 'Missing App Check token.');
  }

  try {
    await admin.appCheck().verifyToken(appCheckHeader);
  } catch (error) {
    logger.warn('[createToolComparisonEvent] App Check verification failed', error);
    throw new HttpStatusError(401, 'Invalid App Check token.');
  }
}

async function assertComparisonWriteAllowedForUser(userID: string): Promise<void> {
  let deletionGuard;

  try {
    deletionGuard = await getUserDeletionGuardState(admin.firestore(), userID);
  } catch (error) {
    logger.error('[createToolComparisonEvent] Failed to read user deletion guard before comparison write', {
      userID,
      error: serializeError(error),
    });
    throw new HttpStatusError(503, 'Could not verify account state. Please try again shortly.');
  }

  if (!deletionGuard.shouldSkip && !deletionGuard.demo) {
    return;
  }

  throw new HttpStatusError(
    409,
    deletionGuard.deletionInProgress
      ? 'Account deletion is in progress. Please sign in again.'
      : 'Complete your account setup before creating a comparison.',
    deletionGuard.deletionInProgress ? 'account_deletion_in_progress' : 'account_setup_incomplete',
  );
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

async function resolveUploadQuotaStateForUser(userID: string): Promise<{
  currentCount: number;
  uploadLimit: number | null;
}> {
  const [currentCount, uploadLimit] = await Promise.all([
    getEventCountForUser(userID),
    resolveUploadLimitForUser(userID),
  ]);

  return { currentCount, uploadLimit };
}

function getNonNegativeInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function getOptionalString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function hasUsableOriginalFileStartDate(value: unknown): boolean {
  if (value instanceof Date) {
    return !Number.isNaN(value.getTime());
  }

  if (typeof value === 'string') {
    return !!value.trim() && !Number.isNaN(Date.parse(value));
  }

  if (!value || typeof value !== 'object') {
    return false;
  }

  const maybeTimestamp = value as { seconds?: unknown; toDate?: unknown };

  if (typeof maybeTimestamp.toDate === 'function') {
    return true;
  }

  return typeof maybeTimestamp.seconds === 'number' && Number.isFinite(maybeTimestamp.seconds);
}

function hasUsableOriginalFileMetadata(value: unknown): boolean {
  return !!value
    && typeof value === 'object'
    && typeof (value as { path?: unknown }).path === 'string'
    && !!(value as { path: string }).path.trim()
    && hasUsableOriginalFileStartDate((value as { startDate?: unknown }).startDate);
}

function countUsableOriginalFileMetadata(data: Record<string, unknown> | undefined): number {
  const originalFiles = data?.originalFiles;

  if (Array.isArray(originalFiles)) {
    return originalFiles.filter(hasUsableOriginalFileMetadata).length;
  }

  return hasUsableOriginalFileMetadata(data?.originalFile) ? 1 : 0;
}

async function getExistingComparisonEventData(
  userID: string,
  eventID: string,
): Promise<ExistingComparisonEventData> {
  const snapshot = await admin.firestore()
    .doc(`users/${userID}/events/${eventID}`)
    .get();

  if (!snapshot.exists) {
    return {
      exists: false,
      isBenchmarkComparison: false,
      isMerge: false,
      mergeType: null,
      toolSource: null,
      comparisonTitle: null,
      sourceFilesCount: null,
      activitiesCount: null,
      benchmarkStatus: null,
      benchmarkDevices: [],
      originalFilesCount: 0,
      hasProcessingMetadata: false,
    };
  }

  const processingMetadataSnapshot = await admin.firestore()
    .doc(`users/${userID}/events/${eventID}/metaData/processing`)
    .get();

  const data = snapshot.data() as Record<string, unknown> | undefined;
  const mergeType = getOptionalString(data?.mergeType);
  const isMerge = data?.isMerge === true;

  return {
    exists: true,
    // EventWriter persists isMerge before the metadata finalizer adds mergeType.
    // Treat a merge at this deterministic ID with no mergeType as a repairable
    // partial benchmark comparison instead of blocking retries forever.
    isBenchmarkComparison: mergeType === 'benchmark' || (!mergeType && isMerge),
    isMerge,
    mergeType,
    toolSource: getOptionalString(data?.toolSource),
    comparisonTitle: getOptionalString(data?.comparisonTitle),
    sourceFilesCount: getNonNegativeInteger(data?.sourceFilesCount),
    activitiesCount: getNonNegativeInteger(data?.activitiesCount),
    benchmarkStatus: getOptionalString(data?.benchmarkStatus),
    benchmarkDevices: Array.isArray(data?.benchmarkDevices)
      ? data.benchmarkDevices
        .map(normalizeBenchmarkDeviceName)
        .filter((deviceName): deviceName is string => !!deviceName)
      : [],
    originalFilesCount: countUsableOriginalFileMetadata(data),
    hasProcessingMetadata: processingMetadataSnapshot.exists,
  };
}

async function countActivitiesForEvent(userID: string, eventID: string): Promise<number> {
  const countSnapshot = await admin.firestore()
    .collection('users')
    .doc(userID)
    .collection('activities')
    .where('eventID', '==', eventID)
    .count()
    .get();

  return getNonNegativeInteger(countSnapshot.data().count) ?? 0;
}

type ComparisonAuthorization = NonNullable<SetEventWriteOptions['assertWriteAuthorizationInTransaction']>;

function getFirestoreAdapter(userID: string, authorize?: ComparisonAuthorization): FirestoreAdapter {
  return {
    setDoc: async (path: string[], data: unknown) => {
      const documentPath = path.join('/');
      const isEventDocument = path.length === 4 && path[0] === 'users' && path[2] === 'events';
      await setEventDocumentIfUserActive(
        userID,
        `tool_comparison_writer:${documentPath}`,
        admin.firestore().doc(documentPath),
        data,
        undefined,
        isEventDocument ? preserveEventTagsOnRewrite : undefined,
        ...(authorize ? [authorize] as const : []),
      );
    },
    createBlob: (data: Uint8Array) => Buffer.from(data),
    generateID: () => admin.firestore().collection('tmp').doc().id,
  };
}

function getStorageAdapter(userID: string, authorize?: ComparisonAuthorization): StorageAdapter {
  return {
    uploadFile: async (path: string, data: unknown) => {
      await assertEventWriteUserActive(userID, `tool_comparison_original_file_upload:${path}`);

      if (authorize) {
        const db = admin.firestore();
        await db.runTransaction(tx => authorize(db, tx));
      }

      const file = admin.storage().bucket().file(path);
      await saveChecksummedStorageFile(file, data as Buffer);
      const [metadata] = await file.getMetadata();

      return { generation: metadata.generation };
    },
    getBucketName: () => admin.storage().bucket().name,
  };
}

async function persistProcessingMetadata(userID: string, eventID: string, authorize?: ComparisonAuthorization): Promise<void> {
  const processingPayload: ProcessingMetaData = {
    processingEntity: EVENT_PROCESSING_ENTITY,
    sportsLibVersion: SPORTS_LIB_VERSION,
    sportsLibVersionCode: sportsLibVersionToCode(SPORTS_LIB_VERSION),
    processedAt: FieldValue.serverTimestamp(),
  };

  await setEventDocumentIfUserActive(
    userID,
    'tool_comparison_processing_metadata',
    admin.firestore().doc(`users/${userID}/events/${eventID}/metaData/processing`),
    processingPayload,
    { merge: true },
    undefined, authorize,
  );
}

function serializeError(error: unknown): Record<string, unknown> {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
      stack: error.stack,
    };
  }

  return { value: `${error}` };
}

function isEventWriteSkippedForDeletedUserError(error: unknown): error is Error {
  return error instanceof Error && error.name === 'EventWriteSkippedForDeletedUserError';
}

function isUserDeletionGuardReadError(error: unknown): error is Error {
  return error instanceof Error && error.name === 'UserDeletionGuardReadError';
}

function clearGeneratedMergeDescription(event: EventInterface): void {
  const eventAny = event as { description?: unknown; setDescription?: (description: string) => unknown };
  const description = eventAny.description;

  if (typeof description !== 'string') {
    return;
  }

  const normalized = description.trim().toLowerCase();

  if (!normalized.startsWith(GENERATED_MERGE_DESCRIPTION_PREFIX)) {
    return;
  }

  if (typeof eventAny.setDescription === 'function') {
    eventAny.setDescription('');

    return;
  }

  eventAny.description = '';
}

function resolveComparisonTitle(
  encodedTitle: string | undefined,
  files: NormalizedComparisonFile[],
): string {
  const requestedTitle = decodeOptionalHeaderValue(encodedTitle);

  if (requestedTitle) {
    return requestedTitle.slice(0, MAX_COMPARISON_TITLE_LENGTH);
  }

  const fileNames = files
    .map(file => file.originalFilename)
    .filter((filename): filename is string => !!filename)
    .map(stripComparisonFileExtension)
    .filter(Boolean);

  if (fileNames.length >= 2) {
    const suffix = fileNames.length > 2 ? ` +${fileNames.length - 2}` : '';

    return `Benchmark comparison: ${fileNames[0]} vs ${fileNames[1]}${suffix}`.slice(0, MAX_COMPARISON_TITLE_LENGTH);
  }

  return 'Benchmark comparison';
}

function normalizeBenchmarkDeviceName(name: unknown): string | null {
  if (typeof name !== 'string') {
    return null;
  }

  const normalized = name.trim().replace(/\s+/g, ' ').toLowerCase();

  return normalized || null;
}

function getActivityCreatorName(activity: unknown): string | null {
  if (!activity || typeof activity !== 'object') {
    return null;
  }

  const creator = (activity as { creator?: { name?: unknown } }).creator;

  return normalizeBenchmarkDeviceName(creator?.name);
}

function extractBenchmarkDevicesFromActivities(activities: unknown[]): string[] {
  const devices = new Set<string>();

  for (const activity of activities) {
    const deviceName = getActivityCreatorName(activity);

    if (deviceName) {
      devices.add(deviceName);
    }
  }

  return Array.from(devices);
}

function prepareComparisonFilesForParsing(
  rawBody: Buffer,
  normalizedFiles: NormalizedComparisonFile[],
  maximumDecompressedBytes = MAX_TOOL_COMPARISON_DECOMPRESSED_BYTES,
): PreparedComparisonFile[] {
  const preparedFiles: PreparedComparisonFile[] = [];
  const seenHashByFilename = new Map<string, string>();
  let totalDecompressedBytes = 0;

  for (const normalized of normalizedFiles) {
    const rawBytes = rawBody.subarray(normalized.startOffset, normalized.endOffset);
    const remaining = maximumDecompressedBytes - totalDecompressedBytes;

    if (remaining <= 0) throw new HttpStatusError(400, 'Combined files exceed the decompression limit.');
    const payloadForParsing = maybeDecompressPayloadForParsing(rawBytes, normalized.extension, maximumDecompressedBytes === MAX_TOOL_COMPARISON_DECOMPRESSED_BYTES ? maximumDecompressedBytes : remaining);
    totalDecompressedBytes += payloadForParsing.length;

    if (totalDecompressedBytes > maximumDecompressedBytes) {
      throw new HttpStatusError(
        400,
        `Combined files are too large after decompression. Maximum decompressed size is ${maximumDecompressedBytes === MAX_TOOL_COMPARISON_DECOMPRESSED_BYTES ? MAX_ACTIVITY_DECOMPRESSED_BYTES_LABEL : `${maximumDecompressedBytes / 1024 / 1024}MB`}.`,
      );
    }

    const baseExtension = normalized.extension === 'auto' ? detectComparisonExtension(payloadForParsing) : normalized.baseExtension;
    const file = normalized.extension === 'auto' ? { ...normalized, baseExtension, extension: resolveStoredExtension(baseExtension, rawBytes) } : normalized;
    const contentHash = sha256Hex(buildToolComparisonContentHashParts(file.baseExtension, payloadForParsing));
    const duplicateFilename = seenHashByFilename.get(contentHash);

    if (duplicateFilename) {
      const currentName = file.originalFilename || `file ${preparedFiles.length + 1}`;
      throw new HttpStatusError(409, `${DUPLICATE_FILE_CONTENT_MESSAGE} Conflicting files: ${duplicateFilename} and ${currentName}.`, 'duplicate_file_content');
    }

    seenHashByFilename.set(contentHash, file.originalFilename || `file ${preparedFiles.length + 1}`);

    preparedFiles.push({
      file,
      rawBytes,
      payloadForParsing,
      contentHash,
    });
  }

  return preparedFiles;
}

function generateComparisonEventID(userID: string, preparedFiles: PreparedComparisonFile[]): string {
  return sha256Hex(buildToolComparisonEventIDHashParts(
    userID,
    preparedFiles.map(preparedFile => preparedFile.contentHash),
  ));
}

async function parseComparisonFiles(
  preparedFiles: PreparedComparisonFile[],
  maxSelectedSamples?: number,
  assertWithinBudget?: () => void,
): Promise<ParsedComparisonFile[]> {
  const parsedFiles: ParsedComparisonFile[] = [];
  let samples = 0;

  for (const [fileIndex, preparedFile] of preparedFiles.entries()) {
    assertWithinBudget?.();
    const { file, payloadForParsing, rawBytes } = preparedFile;
    let event: EventInterface;

    try {
      event = await parseActivityFilePayload(payloadForParsing, file.extension);
    } catch (error) {
      if (error instanceof HttpStatusError) {
        throw error;
      }

      try {
        logger.warn('[createToolComparisonEvent] Activity parsing failed', {
          ...getActivityParserDiagnostics(error, payloadForParsing, file.extension),
          fileIndex, fileCount: preparedFiles.length,
        });
      } catch { /* Diagnostics must preserve the existing parser rejection. */ }

      throw new HttpStatusError(400, `Could not parse uploaded file${file.originalFilename ? `: ${file.originalFilename}` : ''}.`);
    }

    assertWithinBudget?.();
    const activities = event.getActivities?.() || [];

    if (activities.length === 0) {
      throw new HttpStatusError(400, `Uploaded file has no activities${file.originalFilename ? `: ${file.originalFilename}` : ''}.`);
    }

    if (maxSelectedSamples !== undefined) {
      samples += activities.reduce((sum, activity) => sum + activity.getAllStreams().reduce((count, stream) => count + stream.getData().length, 0), 0);

      if (samples > maxSelectedSamples) throw new HttpStatusError(400, 'Comparison exceeds the MCP recording sample limit. Use Tools / Compare.');
    }

    parsedFiles.push({
      event,
      originalFile: {
        data: rawBytes,
        extension: resolveStoredExtension(file.extension, rawBytes),
        startDate: event.startDate || new Date(),
        originalFilename: file.originalFilename,
      },
    });
  }

  return parsedFiles;
}

async function buildMergedComparisonWriteData(params: {
  preparedFiles: PreparedComparisonFile[];
  mergedEventID: string;
  comparisonTitle: string;
  maxSelectedSamples?: number;
  fileLabels?: (string | null)[];
  assertWithinBudget?: () => void;
}): Promise<MergedComparisonWriteData> {
  const parsedFiles = await parseComparisonFiles(params.preparedFiles, params.maxSelectedSamples, params.assertWithinBudget);
  const sourceEvents = parsedFiles.map(file => file.event);
  const originalFiles = parsedFiles.map(file => file.originalFile);

  const labels = new Map(params.fileLabels ? parsedFiles.flatMap((file, index) => file.event.getActivities()
    .map(activity => [activity, params.fileLabels?.[index] ?? null] as const)) : []);

  const mergedEvent = EventUtilities.mergeEvents(sourceEvents);
  mergedEvent.setID(params.mergedEventID);
  mergedEvent.name = params.comparisonTitle;
  (mergedEvent as { isMerge?: boolean; mergeType?: 'benchmark' }).isMerge = true;
  (mergedEvent as { isMerge?: boolean; mergeType?: 'benchmark' }).mergeType = 'benchmark';
  clearGeneratedMergeDescription(mergedEvent);

  const activities = mergedEvent.getActivities();

  if (params.maxSelectedSamples !== undefined) {
    const samples = activities.reduce((sum, activity) => sum + activity.getAllStreams().reduce((count, stream) => count + stream.getData().length, 0), 0);

    if (activities.length > MAX_COMPARISON_FILES || samples > params.maxSelectedSamples) {
      throw new HttpStatusError(400, 'Comparison exceeds the MCP recording or sample limit. Use Tools / Compare.');
    }
  }

  for (let i = 0; i < activities.length; i++) {
    activities[i].setID(await generateActivityID(params.mergedEventID, i));
  }

  return {
    mergedEvent,
    originalFiles,
    activitiesCount: activities.length,
    benchmarkDevices: extractBenchmarkDevicesFromActivities(activities),
    deviceLabels: params.fileLabels ? activities.map(activity => labels.get(activity) ?? null) : undefined,
  };
}

async function finalizeToolComparisonMetadata(params: {
  userID: string;
  eventID: string;
  sourceFilesCount: number;
  activitiesCount: number;
  benchmarkDevices: string[];
  comparisonTitle: string;
  authorize?: ComparisonAuthorization;
}): Promise<void> {
  const comparisonMetadataPayload = sanitizeEventFirestoreWritePayload({
    isMerge: true,
    mergeType: 'benchmark',
    toolSource: 'tools/compare',
    sourceFilesCount: params.sourceFilesCount,
    activitiesCount: params.activitiesCount,
    benchmarkDevices: params.benchmarkDevices,
    comparisonTitle: params.comparisonTitle,
    benchmarkStatus: 'draft',
  });

  const results = await Promise.allSettled([
    setEventDocumentIfUserActive(
      params.userID,
      'tool_comparison_metadata',
      admin.firestore().doc(`users/${params.userID}/events/${params.eventID}`),
      comparisonMetadataPayload,
      { merge: true },
      undefined, params.authorize,
    ),
    persistProcessingMetadata(params.userID, params.eventID, params.authorize),
  ]);

  const failures = results
    .map((result, index) => ({ result, index }))
    .filter((entry): entry is { result: PromiseRejectedResult; index: number } => entry.result.status === 'rejected');

  if (!failures.length) {
    return;
  }

  const controlFlowFailure = failures.find(({ result }) =>
    isEventWriteSkippedForDeletedUserError(result.reason) || isUserDeletionGuardReadError(result.reason)
  );

  if (controlFlowFailure) {
    throw controlFlowFailure.result.reason;
  }

  logger.error('[createToolComparisonEvent] Comparison event was written but metadata finalization failed; returning failure.', {
    userID: params.userID,
    eventID: params.eventID,
    failures: failures.map(({ result, index }) => ({
      write: index === 0 ? 'comparisonMetadata' : 'processingMetadata',
      error: serializeError(result.reason),
    })),
  });

  throw new HttpStatusError(500, 'Could not create comparison.');
}

function hasStoredExpectedActivityCountMarker(comparisonEvent: ExistingComparisonEventData): boolean {
  return !!comparisonEvent.benchmarkStatus;
}

function canRepairWithoutExpectedActivityCount(
  comparisonEvent: ExistingComparisonEventData,
  sourceFilesCount: number,
): boolean {
  // Finalized/saved comparisons have a stored activity count we can validate
  // against linked activity docs. Older partial metadata needs a parsed count.
  return hasStoredExpectedActivityCountMarker(comparisonEvent)
    && comparisonEvent.sourceFilesCount === sourceFilesCount
    && comparisonEvent.activitiesCount !== null
    && comparisonEvent.activitiesCount >= sourceFilesCount
    && comparisonEvent.originalFilesCount >= sourceFilesCount
    && !!comparisonEvent.comparisonTitle;
}

async function repairExistingComparisonMetadata(params: {
  userID: string;
  eventID: string;
  existingComparisonEvent: ExistingComparisonEventData;
  sourceFilesCount: number;
  expectedActivitiesCount?: number;
  benchmarkDevices?: string[];
  comparisonTitle: string;
}): Promise<ExistingComparisonRepairResult> {
  const repairedComparisonEvent: ExistingComparisonEventData = {
    ...params.existingComparisonEvent,
  };

  const repairPayload: Record<string, unknown> = {};

  if (!repairedComparisonEvent.isMerge) {
    repairPayload.isMerge = true;
    repairedComparisonEvent.isMerge = true;
  }

  if (repairedComparisonEvent.mergeType !== 'benchmark') {
    repairPayload.mergeType = 'benchmark';
    repairedComparisonEvent.mergeType = 'benchmark';
  }

  if (!repairedComparisonEvent.toolSource) {
    repairPayload.toolSource = 'tools/compare';
    repairedComparisonEvent.toolSource = 'tools/compare';
  }

  if (repairedComparisonEvent.sourceFilesCount !== params.sourceFilesCount) {
    repairPayload.sourceFilesCount = params.sourceFilesCount;
    repairedComparisonEvent.sourceFilesCount = params.sourceFilesCount;
  }

  if (repairedComparisonEvent.originalFilesCount < params.sourceFilesCount) {
    return {
      comparisonEvent: repairedComparisonEvent,
      needsRewrite: true,
    };
  }

  const activitiesCount = await countActivitiesForEvent(params.userID, params.eventID);

  if (params.expectedActivitiesCount !== undefined && activitiesCount !== params.expectedActivitiesCount) {
    return {
      comparisonEvent: repairedComparisonEvent,
      needsRewrite: true,
    };
  }

  if (
    params.expectedActivitiesCount === undefined
    && hasStoredExpectedActivityCountMarker(repairedComparisonEvent)
    && repairedComparisonEvent.activitiesCount !== null
    && activitiesCount !== repairedComparisonEvent.activitiesCount
  ) {
    return {
      comparisonEvent: repairedComparisonEvent,
      needsRewrite: true,
    };
  }

  if (params.expectedActivitiesCount === undefined && activitiesCount < params.sourceFilesCount) {
    return {
      comparisonEvent: repairedComparisonEvent,
      needsRewrite: true,
    };
  }

  const resolvedActivitiesCount = params.expectedActivitiesCount ?? activitiesCount;

  if (repairedComparisonEvent.activitiesCount !== resolvedActivitiesCount) {
    repairPayload.activitiesCount = resolvedActivitiesCount;
    repairedComparisonEvent.activitiesCount = resolvedActivitiesCount;
  }

  if (!repairedComparisonEvent.comparisonTitle) {
    repairPayload.comparisonTitle = params.comparisonTitle;
    repairedComparisonEvent.comparisonTitle = params.comparisonTitle;
  }

  if (params.benchmarkDevices && params.benchmarkDevices.length > 0 && repairedComparisonEvent.benchmarkDevices.length === 0) {
    repairPayload.benchmarkDevices = params.benchmarkDevices;
    repairedComparisonEvent.benchmarkDevices = params.benchmarkDevices;
  }

  if (params.expectedActivitiesCount !== undefined && !hasStoredExpectedActivityCountMarker(repairedComparisonEvent)) {
    repairPayload.benchmarkStatus = 'draft';
    repairedComparisonEvent.benchmarkStatus = 'draft';
  }

  if (Object.keys(repairPayload).length === 0) {
    if (repairedComparisonEvent.hasProcessingMetadata) {
      return {
        comparisonEvent: repairedComparisonEvent,
        needsRewrite: false,
      };
    }

    await persistProcessingMetadata(params.userID, params.eventID);
    repairedComparisonEvent.hasProcessingMetadata = true;

    return {
      comparisonEvent: repairedComparisonEvent,
      needsRewrite: false,
    };
  }

  await Promise.all([
    setEventDocumentIfUserActive(
      params.userID,
      'tool_comparison_repair_metadata',
      admin.firestore().doc(`users/${params.userID}/events/${params.eventID}`),
      sanitizeEventFirestoreWritePayload(repairPayload),
      { merge: true },
    ),
    persistProcessingMetadata(params.userID, params.eventID),
  ]);
  repairedComparisonEvent.hasProcessingMetadata = true;

  return {
    comparisonEvent: repairedComparisonEvent,
    needsRewrite: false,
  };
}

async function deleteLinkedActivitiesBeforeComparisonRewrite(userID: string, eventID: string): Promise<void> {
  await assertEventWriteUserActive(userID, `tool_comparison_rewrite_activity_cleanup:${eventID}`);

  const activitySnapshot = await admin.firestore()
    .collection('users')
    .doc(userID)
    .collection('activities')
    .where('eventID', '==', eventID)
    .get();

  if (!activitySnapshot.docs.length) {
    return;
  }

  await Promise.all(
    activitySnapshot.docs.map((doc) => admin.firestore().recursiveDelete(doc.ref)),
  );
}

export async function createToolComparisonFromPayload(userID: string, rawBody: Buffer | undefined, manifestHeader: string | undefined,
  titleHeader?: string, eventHint?: string, options: { authorize?: ComparisonAuthorization; maxDecompressedBytes?: number; maxSelectedSamples?: number; fileLabels?: (string | null)[]; maxParseMs?: number; detectMissingExtension?: boolean } = {}) {
  const { authorize, maxDecompressedBytes, maxSelectedSamples, fileLabels } = options;
  const startedAt = Date.now();

  const assertWithinBudget = () => {
    if (options.maxParseMs !== undefined && Date.now() - startedAt > options.maxParseMs) {
      throw new HttpStatusError(408, 'Comparison processing exceeded the MCP time limit. Use Tools / Compare.');
    }
  };

  await assertComparisonWriteAllowedForUser(userID);

  if (authorize) {
    const db = admin.firestore();
    await db.runTransaction(tx => authorize(db, tx));
  }

  if (!rawBody || rawBody.length === 0) {
    throw new HttpStatusError(400, 'File payload is empty.');
  }

  if (rawBody.length > MAX_TOOL_COMPARISON_UPLOAD_BYTES) {
    throw new HttpStatusError(
      400,
      `Combined file payload is too large (${(rawBody.length / 1024 / 1024).toFixed(1)}MB). Maximum combined size is 30MB.`,
    );
  }

  const manifest = parseFileManifest(manifestHeader);
  const normalizedFiles = normalizeManifestFiles(manifest, rawBody.length, options.detectMissingExtension);
  const comparisonTitle = resolveComparisonTitle(titleHeader, normalizedFiles);
  const eventIDHint = normalizeToolComparisonEventIDHint(eventHint);
  const { currentCount, uploadLimit } = await resolveUploadQuotaStateForUser(userID);
  const isOverUploadLimit = uploadLimit !== null && currentCount >= uploadLimit;
  // Reject new over-limit uploads before gzip decompression/hashing. Existing
  // comparison retries can use the deterministic hint for a cheap lookup, but
  // any repair/rewrite still recomputes and verifies the ID from the payload.

  let preparedFiles: PreparedComparisonFile[] | null = null;
  let mergedEventID: string;
  let existingComparisonEvent: ExistingComparisonEventData;

  const prepareFilesAndResolveEventID = (): PreparedComparisonFile[] => {
    if (!preparedFiles) {
      preparedFiles = prepareComparisonFilesForParsing(rawBody, normalizedFiles, maxDecompressedBytes);
    }

    const resolvedEventID = generateComparisonEventID(userID, preparedFiles);

    if (resolvedEventID !== mergedEventID) {
      throw new HttpStatusError(409, 'Uploaded files do not match the existing comparison.', 'comparison_file_mismatch');
    }

    return preparedFiles;
  };

  if (isOverUploadLimit && eventIDHint) {
    mergedEventID = eventIDHint;
    existingComparisonEvent = await getExistingComparisonEventData(userID, mergedEventID);
  } else if (isOverUploadLimit && !authorize) {
    throw new HttpStatusError(429, `Upload limit reached for your tier. You have ${currentCount} events. Limit is ${uploadLimit}.`);
  } else {
    preparedFiles = prepareComparisonFilesForParsing(rawBody, normalizedFiles, maxDecompressedBytes);
    mergedEventID = generateComparisonEventID(userID, preparedFiles);
    existingComparisonEvent = await getExistingComparisonEventData(userID, mergedEventID);
  }

  if (isOverUploadLimit && !existingComparisonEvent.exists) {
    throw new HttpStatusError(429, `Upload limit reached for your tier. You have ${currentCount} events. Limit is ${uploadLimit}.`);
  }

  let mergedComparisonWriteData: MergedComparisonWriteData | null = null;

  const getMergedComparisonWriteData = async (): Promise<MergedComparisonWriteData> => {
    if (!mergedComparisonWriteData) {
      const resolvedPreparedFiles = prepareFilesAndResolveEventID();
      mergedComparisonWriteData = await buildMergedComparisonWriteData({
        preparedFiles: resolvedPreparedFiles,
        mergedEventID,
        comparisonTitle,
        maxSelectedSamples, fileLabels, assertWithinBudget,
      });
    }

    return mergedComparisonWriteData;
  };

  if (existingComparisonEvent.exists) {
    if (!existingComparisonEvent.isBenchmarkComparison) {
      throw new HttpStatusError(409, 'A different event already exists for this comparison.', 'existing_non_benchmark_event');
    }

    await assertComparisonWriteAllowedForUser(userID);

    if (authorize) {
      const count = await countActivitiesForEvent(userID, mergedEventID);

      if (!canRepairWithoutExpectedActivityCount(existingComparisonEvent, normalizedFiles.length)
        || count !== existingComparisonEvent.activitiesCount || !existingComparisonEvent.hasProcessingMetadata) {
        throw new HttpStatusError(409, 'This comparison needs repair in Tools / Compare.');
      }

      return { eventId: mergedEventID, mergeType: 'benchmark' as const, sourceFilesCount: normalizedFiles.length,
        activitiesCount: count, uploadLimit, uploadCountAfterWrite: currentCount, alreadyExists: true };
    }

    const needsExpectedActivitiesCount = !canRepairWithoutExpectedActivityCount(
      existingComparisonEvent,
      normalizedFiles.length,
    );

    const expectedComparisonWriteData = needsExpectedActivitiesCount
      ? await getMergedComparisonWriteData()
      : null;

    const expectedActivitiesCount = expectedComparisonWriteData?.activitiesCount;

    const repairResult = await repairExistingComparisonMetadata({
      userID,
      eventID: mergedEventID,
      existingComparisonEvent,
      sourceFilesCount: normalizedFiles.length,
      expectedActivitiesCount,
      benchmarkDevices: expectedComparisonWriteData?.benchmarkDevices,
      comparisonTitle,
    });

    if (!repairResult.needsRewrite) {
      return {
        eventId: mergedEventID,
        mergeType: 'benchmark' as const,
        sourceFilesCount: repairResult.comparisonEvent.sourceFilesCount ?? normalizedFiles.length,
        activitiesCount: repairResult.comparisonEvent.activitiesCount ?? 0,
        uploadLimit,
        uploadCountAfterWrite: currentCount,
        alreadyExists: true,
      };
    }

    logger.warn('[createToolComparisonEvent] Rewriting incomplete existing comparison.', {
      userID,
      eventID: mergedEventID,
    });
    await deleteLinkedActivitiesBeforeComparisonRewrite(userID, mergedEventID);
  }

  const comparisonWriteData = await getMergedComparisonWriteData();
  assertWithinBudget();

  await assertComparisonWriteAllowedForUser(userID);
  const writer = new EventWriter(getFirestoreAdapter(userID, authorize), getStorageAdapter(userID, authorize));

  const uploadedSources = await writer.writeAllEventData(
    userID,
    comparisonWriteData.mergedEvent,
    comparisonWriteData.originalFiles,
  );

  await finalizeToolComparisonMetadata({
    userID,
    eventID: mergedEventID,
    sourceFilesCount: comparisonWriteData.originalFiles.length,
    activitiesCount: comparisonWriteData.activitiesCount,
    benchmarkDevices: comparisonWriteData.benchmarkDevices,
    comparisonTitle,
    authorize,
  });

  // The upload already has every selected stream in memory. Failure to prepare
  // evidence never changes a successful comparison upload into a failed one.
  if (!existingComparisonEvent.exists && uploadedSources?.length) {
    try {
      const activities = comparisonWriteData.mergedEvent.getActivities();

      if (activities.length >= 2 && activities.length <= MAX_COMPARISON_FILES
        && activities.reduce((sum, activity) => sum + activity.getAllStreams().reduce((count, stream) => count + stream.getData().length, 0), 0) <= MAX_AUTOMATIC_EVIDENCE_SAMPLES) {
        const input = prepareBenchmarkEvidence({ eventId: mergedEventID, activityIds: activities.map(activity => activity.getID()!),
          sourceRevision: 0, reference: null, autoAlignTime: true, deviceLabels: comparisonWriteData.deviceLabels }, activities.map(toBenchmarkRecording));

        await saveBenchmarkEvidence(userID, input, 'upload', { expectedDigest: benchmarkSourceDigest({ originalFiles: uploadedSources }), authorize });
      }
    } catch {
      logger.info('[createToolComparisonEvent] Deterministic evidence unavailable; owner can prepare it in the app.');
    }
  }

  return {
    eventId: mergedEventID,
    mergeType: 'benchmark' as const,
    sourceFilesCount: comparisonWriteData.originalFiles.length,
    activitiesCount: comparisonWriteData.activitiesCount,
    uploadLimit,
    uploadCountAfterWrite: existingComparisonEvent.exists ? currentCount : currentCount + 1,
    alreadyExists: false,
  };
}

export const createToolComparisonEvent = onRequest({
  region: FUNCTIONS_MANIFEST.createToolComparisonEvent.region,
  ...ACTIVITY_PROCESSING_HTTPS_RUNTIME_OPTIONS,
  cors: ALLOWED_CORS_ORIGINS,
}, async (request, response) => {
  if (request.method !== 'POST') {
    response.status(405).json({ error: 'Method Not Allowed. Use POST.' });

    return;
  }

  try {
    const userID = await verifyFirebaseUserIDFromAuthorizationHeader(getRequestHeader(request, 'authorization'));
    await verifyAppCheckHeader(getRequestHeader(request, 'X-Firebase-AppCheck'));

    const result = await createToolComparisonFromPayload(userID, request.rawBody, getRequestHeader(request, FILE_MANIFEST_HEADER),
      getRequestHeader(request, TITLE_HEADER), getRequestHeader(request, TOOL_COMPARISON_EVENT_ID_HEADER));

    response.status(200).json(result);
  } catch (error) {
    if (error instanceof HttpStatusError) {
      if (error.status === 409) {
        logComparisonConflict(error.conflictReason ?? 'unknown_conflict');
      }

      response.status(error.status).json({ error: error.message });

      return;
    }

    if (isEventWriteSkippedForDeletedUserError(error)) {
      logComparisonConflict('account_unavailable_during_persistence');
      response.status(409).json({ error: 'Account deletion is in progress. Please sign in again.' });

      return;
    }

    if (isUserDeletionGuardReadError(error)) {
      logger.error('[createToolComparisonEvent] Failed to read user deletion guard during guarded persistence', {
        error: serializeError(error),
      });
      response.status(503).json({ error: 'Could not verify account state. Please try again shortly.' });

      return;
    }

    logger.error('[createToolComparisonEvent] Comparison creation failed', error);
    response.status(500).json({ error: 'Could not create comparison.' });
  }
});
