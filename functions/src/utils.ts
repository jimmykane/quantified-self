import { complimentaryProExpiry, roleWithComplimentaryPro } from '../../shared/complimentary-pro';
import { readComplimentaryProStatus } from './stripe/complimentary-pro';
import { HttpsError } from 'firebase-functions/v2/https';
import { ALLOWED_CORS_ORIGINS } from './shared/callable-policy';
import { assertHistoryWrite, currentHistoryExecution } from './connection-history/context';
import { TrainingLoadSourceWrite } from './training-load/training-load-source-write';
import * as functions from 'firebase-functions/v1';
type Request = functions.https.Request;
type Response = functions.Response;
import * as admin from 'firebase-admin';
import { createFirebaseCustomToken } from './bootstrap';
import { FieldValue } from 'firebase-admin/firestore';
import * as crypto from 'crypto';
import * as logger from 'firebase-functions/logger';
import { type ActivityTypes, EventInterface, ServiceNames } from '@sports-alliance/sports-lib';

import * as base58 from 'bs58';
import { EventWriter, FirestoreAdapter, StorageAdapter, LogAdapter, OriginalFile } from './shared/event-writer';
import { getContentAddressedOriginalPath, saveChecksummedStorageFile } from './shared/storage-file-save';
import { generateIDFromParts as sharedGenerateIDFromParts, generateEventID as sharedGenerateEventID } from './shared/id-generator';
import { SPORTS_LIB_VERSION } from './shared/sports-lib-version.node';
import { EVENT_PROCESSING_ENTITY, ProcessingMetaData } from './shared/processing-metadata.interface';
import { sportsLibVersionToCode } from './reparse/sports-lib-reparse.service';
import { OriginalFileMetaData } from '../../shared/app-event.interface';
import { prepareImportedEventWrite, preserveImportedActivityEdits, preserveImportedEventEdits } from './shared/import-preservation';
import type { ProviderWorkoutConflictSource } from './shared/provider-summary-conflict';
import { IndependentProviderRecordingError } from './shared/provider-import-duplicate';
import {
  createMissingEventTagCatalogEntriesInTransaction,
  newlyAssignedEventTags,
  storedEventTagNames,
} from './events/event-tag-catalog';
import {
  getUserDeletionGuardState,
  getUserDeletionGuardStateInTransaction,
  UserDeletionGuardReadError,
} from './shared/user-deletion-guard';


export function generateIDFromPartsOld(parts: string[]): string {
  return base58.encode(Buffer.from(`${parts.join(':')}`));
}

export async function generateIDFromParts(parts: string[]): Promise<string> {
  return sharedGenerateIDFromParts(parts);
}

export async function generateEventID(userID: string, startDate: Date): Promise<string> {
  return sharedGenerateEventID(userID, startDate);
}

export async function getUserIDFromFirebaseToken(req: Request): Promise<string | null> {
  logger.info('Check if request is authorized with Firebase ID token');

  if ((!req.headers.authorization || !req.headers.authorization.startsWith('Bearer ')) &&
    !(req.cookies && req.cookies.__session)) {
    logger.error('No Firebase ID token was passed as a Bearer token in the Authorization header.',
      'Make sure you authorize your request by providing the following HTTP header:',
      'Authorization: Bearer <Firebase ID Token>',
      'or by passing a "__session" cookie.');
    return null;
  }

  let idToken;
  if (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
    logger.info('Found "Authorization" header');
    // Read the ID Token from the Authorization header.
    idToken = req.headers.authorization.split('Bearer ')[1];
  } else if (req.cookies) {
    logger.info('Found "__session" cookie');
    // Read the ID Token from cookie.
    idToken = req.cookies.__session;
  } else {
    // No cookie
    return null;
  }

  try {
    const decodedIdToken = await admin.auth().verifyIdToken(idToken);
    logger.info('ID Token correctly decoded');

    return decodedIdToken.uid;
  } catch (error) {
    logger.error('Error while verifying Firebase ID token:', error);
    return null;
  }
}

const ALLOWED_REDIRECT_PATTERNS = [
  /^https?:\/\/localhost(:\d+)?(\/.*)?$/,
  /^https:\/\/(beta\.)?quantified-self\.io(\/.*)?$/
];

export function determineRedirectURI(req: Request): string {
  // For POST requests, check body first (frontend sends redirectUri in body)
  // For GET requests, check query params
  let redirectUri = req.body?.redirectUri || req.query.redirect_uri;

  if (Array.isArray(redirectUri)) {
    redirectUri = redirectUri[0];
  }

  if (!redirectUri) return '';

  const uri = String(redirectUri);
  const isAllowed = ALLOWED_REDIRECT_PATTERNS.some(pattern => pattern.test(uri));

  if (!isAllowed) {
    logger.warn(`Blocked invalid redirect_uri: ${uri}`);
    return '';
  }

  return uri;
}

export function setAccessControlHeadersOnResponse(req: Request, res: Response) {
  res.set('Access-Control-Allow-Origin', `${req.get('origin')}`);
  res.set('Access-Control-Allow-Methods', 'POST');
  res.set('Access-Control-Allow-Headers', 'origin, content-type, accept, authorization');
  return res;
}

// Preserve existing imports while isolated callables use the lightweight owner.
export { ALLOWED_CORS_ORIGINS, ENFORCE_APP_CHECK, isFunctionsEmulator, shouldEnforceAppCheck, enforceAppCheck } from './shared/callable-policy';

export function isCorsAllowed(req: Request) {
  const origin = <string>req.get('origin') || '';
  logger.info(`CORS check for origin: ${origin}`);
  return ALLOWED_CORS_ORIGINS.some(allowed => {
    if (allowed instanceof RegExp) {
      return allowed.test(origin);
    }
    return allowed === origin;
  });
}

export interface SetEventResult {
  eventID: string;
  savedOriginalFiles: OriginalFileMetaData[];
  /** True only for the transaction that created the canonical parent, after all writes succeed. */
  created?: boolean;
}

export class EventWriteSkippedForDeletedUserError extends Error {
  public readonly name = 'EventWriteSkippedForDeletedUserError';
  public readonly code = 'user_deleted_or_deleting';

  constructor(
    public readonly userID: string,
    public readonly phase: string,
  ) {
    super(`Skipping event write for user ${userID} during ${phase} because the user is missing or deletion is in progress.`);
  }
}

export interface SetEventWriteOptions {
  /** Source bytes used only after a provider activity identity conflict. */
  identityConflictSource?: ProviderWorkoutConflictSource;
  /** Parser-normalized TCX sport used only for the incoming Google exact-copy check. */
  googleExactCopySport?: ActivityTypes;
  /**
   * Keep original files outside user-readable Storage paths until every
   * deletion-guarded Firestore write has succeeded.
   *
   * It is opt-in so existing provider imports retain their established
   * Storage behavior.
   */
  stageOriginalFilesUntilEventWrite?: boolean;
  /** Record the provider's stable identity atomically with the private parent. */
  privateImportIdentity?: admin.firestore.DocumentReference;
  /** Provider/account ownership predicate evaluated in every event-write transaction. */
  assertWriteAuthorizationInTransaction?: (
    db: admin.firestore.Firestore,
    transaction: admin.firestore.Transaction,
  ) => Promise<void>;
  /** Resolve the exact failed reservation before re-entering the normal source writer. */
  recoverIndependentRecording?: (conflict: IndependentProviderRecordingError) => Promise<{
    eventID: string;
    authorize: NonNullable<SetEventWriteOptions['assertWriteAuthorizationInTransaction']>;
  }>;
  /** Required when a new native ID is admitted beside a proven independent recording. */
  authorizeIndependentRecording?: NonNullable<SetEventWriteOptions['assertWriteAuthorizationInTransaction']>;
  /** Invocation-local proof reused only with the same retained document versions. */
  independentRecordingProof?: IndependentProviderRecordingError;
  /** Existing duplicate alias whose retained event still exists; only copy verification is allowed. */
  retainedDuplicateEventID?: string;
}

export async function assertEventWriteUserActive(userID: string, phase: string): Promise<void> {
  let deletionGuard;
  try {
    deletionGuard = await getUserDeletionGuardState(admin.firestore(), userID);
  } catch (error) {
    throw new UserDeletionGuardReadError(userID, phase, error);
  }

  if (!deletionGuard.shouldSkip) {
    return;
  }

  logger.warn(`[EventWrite] Skipping write for user ${userID} during ${phase} because the user is missing or deletion is in progress.`);
  throw new EventWriteSkippedForDeletedUserError(userID, phase);
}

async function assertEventWriteAuthorizationInTransaction(
  db: admin.firestore.Firestore,
  transaction: admin.firestore.Transaction,
  userID: string,
  phase: string,
): Promise<void> {
  let deletionGuard;
  try {
    deletionGuard = await getUserDeletionGuardStateInTransaction(db, transaction, userID);
  } catch (error) {
    throw new UserDeletionGuardReadError(userID, phase, error);
  }

  if (deletionGuard.shouldSkip) {
    logger.warn(`[EventWrite] Skipping transactional write for user ${userID} during ${phase} because the user is missing or deletion is in progress.`);
    throw new EventWriteSkippedForDeletedUserError(userID, phase);
  }
}

async function assertEventWriteAuthorizationCurrent(
  userID: string,
  phase: string,
  assertAdditionalAuthorization?: SetEventWriteOptions['assertWriteAuthorizationInTransaction'],
): Promise<void> {
  const db = admin.firestore();
  await db.runTransaction(async (transaction) => {
    await assertHistoryWrite(transaction);
    await assertEventWriteAuthorizationInTransaction(db, transaction, userID, phase);
    if (assertAdditionalAuthorization) {
      await assertAdditionalAuthorization(db, transaction);
    }
  });
}

export async function setEventDocumentIfUserActive(
  userID: string,
  phase: string,
  docRef: admin.firestore.DocumentReference,
  data: unknown,
  options?: admin.firestore.SetOptions,
  transformExistingData?: (
    incomingData: admin.firestore.DocumentData,
    existingData: admin.firestore.DocumentData | null,
  ) => admin.firestore.DocumentData,
  assertAdditionalAuthorization?: SetEventWriteOptions['assertWriteAuthorizationInTransaction'],
  providerSource?: EventServiceMetaData,
  privateImportIdentity?: admin.firestore.DocumentReference,
): Promise<boolean> {
  const db = admin.firestore();
  return db.runTransaction(async (transaction) => {
    await assertHistoryWrite(transaction);
    await assertEventWriteAuthorizationInTransaction(db, transaction, userID, phase);
    if (assertAdditionalAuthorization) {
      await assertAdditionalAuthorization(db, transaction);
    }

    const incomingData = data as admin.firestore.DocumentData;
    let resolvedData = incomingData;
    const isEventDocument = docRef.path.startsWith(`users/${userID}/events/`)
      && docRef.path.split('/').length === 4;
    const needsExistingTags = isEventDocument && storedEventTagNames(incomingData).length > 0;
    let existingData: admin.firestore.DocumentData | null = null;
    let created = false;
    if (transformExistingData || needsExistingTags) {
      const existingSnapshot = await transaction.get(docRef);
      created = isEventDocument && !existingSnapshot.exists;
      existingData = existingSnapshot.exists ? existingSnapshot.data() || null : null;
      if (transformExistingData) resolvedData = transformExistingData(incomingData, existingData);
    }

    if (isEventDocument) {
      await createMissingEventTagCatalogEntriesInTransaction(db, transaction, userID,
        newlyAssignedEventTags(existingData, resolvedData));

      // A retry requires verified provenance as soon as the parent exists.
      if (providerSource) {
        transaction.set(docRef.collection('metaData').doc(providerSource.serviceName), providerSource.toJSON());

        if (privateImportIdentity) transaction.set(privateImportIdentity, { eventID: docRef.id }, { merge: true });
      }
    }

    if (options) {
      transaction.set(docRef, resolvedData, options);
      return created;
    }

    transaction.set(docRef, resolvedData);
    return created;
  });
}

interface EventServiceMetaData {
  serviceName: string;
  toJSON(): object;
}

export async function setEvent(userID: string, eventID: string, event: EventInterface, metaData: EventServiceMetaData, originalFile?: OriginalFile, _bulkWriter?: admin.firestore.BulkWriter, usageCache?: Map<string, Promise<{ role: string, limit: number, currentCount: number }>>, pendingWrites?: Map<string, number>, writeOptions: SetEventWriteOptions = {}): Promise<SetEventResult> {
  await assertEventWriteAuthorizationCurrent(
    userID,
    'event_write_start',
    writeOptions.assertWriteAuthorizationInTransaction,
  );
  const stageOriginalFilesUntilEventWrite = writeOptions.stageOriginalFilesUntilEventWrite === true || !!currentHistoryExecution();
  const stagedOriginalFiles: { stagingPath: string; targetPath: string }[] = [];
  const stagingBucket = stageOriginalFilesUntilEventWrite ? admin.storage().bucket() : undefined;

  const cleanupStagedOriginalFiles = async (): Promise<void> => {
    if (!stagingBucket || stagedOriginalFiles.length === 0) {
      return;
    }

    await Promise.all(stagedOriginalFiles.map(async ({ stagingPath }) => {
      try {
        await stagingBucket.file(stagingPath).delete({ ignoreNotFound: true });
      } catch (cleanupError) {
        // Do not turn a deletion rejection into a retried import.
        // The staged path is deliberately outside every client-readable path.
        logger.error('[EventWrite] Failed to clean up staged original file', {
          stagingPath,
          error: cleanupError,
        });
      }
    }));
  };

  const promoteStagedOriginalFiles = async (): Promise<void> => {
    if (!stagingBucket || stagedOriginalFiles.length === 0) {
      return;
    }

    for (const { stagingPath, targetPath } of stagedOriginalFiles) {
      await stagingBucket.file(stagingPath).copy(stagingBucket.file(targetPath));
    }

    await cleanupStagedOriginalFiles();
  };

  // Enforce Usage Limit
  const pendingReserved = await reserveEventUsage(userID, usageCache, pendingWrites);

  event.setID(eventID);

  // Pre-assign Activity IDs to match legacy behavior (deterministic IDs)
  const activities = event.getActivities();
  for (let i = 0; i < activities.length; i++) {
    const activity = activities[i];
    if (!activity.getID()) {
      activity.setID(await generateIDFromParts([<string>event.getID(), i.toString()]));
    }
  }

  // SAFETY: Each provider serializes its metadata as a field-keyed object, and import preparation verifies its provenance.
  const providerMetadata = metaData.toJSON() as NonNullable<Parameters<typeof prepareImportedEventWrite>[3]>;

  const commitProviderWithParent = originalFile?.privateWorkout || metaData.serviceName === ServiceNames.GarminAPI
    || metaData.serviceName === ServiceNames.SuuntoApp;

  let independentWrite = false;

  const authorizeWrite: NonNullable<SetEventWriteOptions['assertWriteAuthorizationInTransaction']> = async (db, tx) => {
    await writeOptions.assertWriteAuthorizationInTransaction?.(db, tx);

    if (independentWrite && writeOptions.authorizeIndependentRecording !== writeOptions.assertWriteAuthorizationInTransaction)
      await writeOptions.authorizeIndependentRecording?.(db, tx);
  };

  const sourceWrite = new TrainingLoadSourceWrite(userID, event => prepareImportedEventWrite(userID, event, async (db, transaction) => {
    await assertHistoryWrite(transaction);
    await authorizeWrite(db, transaction);
  }, providerMetadata, writeOptions.identityConflictSource, writeOptions.googleExactCopySport, true,
  writeOptions.authorizeIndependentRecording ? async (db, tx) => {
    if (writeOptions.authorizeIndependentRecording !== writeOptions.assertWriteAuthorizationInTransaction)
      await writeOptions.authorizeIndependentRecording!(db, tx);
    independentWrite = true;
  } : undefined, writeOptions.independentRecordingProof, writeOptions.retainedDuplicateEventID));

  const assertSourceWrite: NonNullable<SetEventWriteOptions['assertWriteAuthorizationInTransaction']> = async (db, transaction) => {
    await authorizeWrite(db, transaction);
    await sourceWrite.assertCurrent(db, transaction);
  };
  let created = false;
  const adapter: FirestoreAdapter = {
    prepareTrainingLoad: sourceWrite.prepareTrainingLoad,
    setDoc: async (path: string[], data: any) => {
      // path is ['users', userID, 'events', eventID, ...]
      let ref: any = admin.firestore();
      for (const part of path) {
        if (ref.collection) {
          ref = ref.collection(part);
        } else {
          ref = ref.doc(part);
        }
      }
      // ref should be a DocumentReference now
      // Iterate path to build reference is tricky with mix of col/doc.
      // Better way:
      // data is strictly set()
      // admin.firestore().doc(path.join('/')) works for simple paths but might fail if IDs have slashes?
      // Our IDs might be base58 or hashes, so safe-ish.
      // Safer to chain:
      // admin.firestore().collection(p0).doc(p1).collection(p2).doc(p3)

      let docRef = admin.firestore().collection(path[0]).doc(path[1]);
      for (let i = 2; i < path.length; i += 2) {
        docRef = docRef.collection(path[i]).doc(path[i + 1]);
      }
      const isEventDocument = path.length === 4 && path[0] === 'users' && path[2] === 'events';
      const isActivityDocument = path.length === 4 && path[0] === 'users' && path[2] === 'activities';
      const wasCreated = await setEventDocumentIfUserActive(
        userID,
        `event_writer:${path.join('/')}`,
        docRef,
        data,
        undefined,
        isEventDocument ? preserveImportedEventEdits : isActivityDocument ? preserveImportedActivityEdits : undefined,
        assertSourceWrite,
        isEventDocument && commitProviderWithParent ? metaData : undefined,
        writeOptions.privateImportIdentity,
      );
      if (isEventDocument) created = wasCreated === true;
    },
    createBlob: (data: Uint8Array) => {
      return Buffer.from(data);
    },
    generateID: () => {
      return admin.firestore().collection('dummy').doc().id;
    }
  };

  const storageAdapter: StorageAdapter = {
    uploadFile: async (path: string, data: any) => {
      await assertEventWriteAuthorizationCurrent(
        userID,
        `event_original_file_upload:${path}`,
        authorizeWrite,
      );
      const targetPath = getContentAddressedOriginalPath(path, data);
      if (stagingBucket) {
        // These objects are backend-only: no user ID appears in the path, so
        // they cannot match the Storage rules' user-readable `/users/**` paths.
        const stagingPath = `event-write-staging/${crypto.randomUUID()}`;
        stagedOriginalFiles.push({ stagingPath, targetPath });
        await saveChecksummedStorageFile(stagingBucket.file(stagingPath), data);
        return { path: targetPath };
      }
      const bucket = admin.storage().bucket();
      const file = bucket.file(targetPath);
      await saveChecksummedStorageFile(file, data);
      const [metadata] = await file.getMetadata();
      return { path: targetPath, generation: metadata.generation };
    },
    getBucketName: () => {
      return admin.storage().bucket().name;
    }
  };

  // Create a logger adapter using firebase-functions/logger
  const logAdapter: LogAdapter = {
    info: (message: string, ...args: unknown[]) => logger.info('[EventWriter]', message, ...args),
    warn: (message: string, ...args: unknown[]) => logger.warn('[EventWriter]', message, ...args),
    error: (message: string | Error, ...args: unknown[]) => logger.error('[EventWriter]', message, ...args),
  };

  const writer = new EventWriter(adapter, storageAdapter, undefined, logAdapter);
  try {
    const savedOriginalFiles = await writer.writeAllEventData(userID, event, originalFile);

    const processingMetaData: ProcessingMetaData = {
      processingEntity: EVENT_PROCESSING_ENTITY,
      sportsLibVersion: SPORTS_LIB_VERSION,
      sportsLibVersionCode: sportsLibVersionToCode(SPORTS_LIB_VERSION),
      processedAt: FieldValue.serverTimestamp(),
    };

    const processingMetaRef = admin.firestore()
      .collection('users')
      .doc(userID)
      .collection('events')
      .doc(<string>event.getID())
      .collection('metaData')
      .doc('processing');

    await setEventDocumentIfUserActive(
      userID,
      'event_processing_metadata',
      processingMetaRef,
      processingMetaData,
      undefined,
      undefined,
      assertSourceWrite,
    );

    if (!commitProviderWithParent) {
      const metaRef = admin.firestore()
        .collection('users')
        .doc(userID)
        .collection('events')
        .doc(eventID)
        .collection('metaData')
        .doc(metaData.serviceName);

      await setEventDocumentIfUserActive(
        userID,
        `event_service_metadata:${metaData.serviceName}`,
        metaRef,
        metaData.toJSON(),
        undefined,
        undefined,
        assertSourceWrite,
      );
    }

    // Storage cannot join the Firestore transaction. Recheck immediately
    // before promotion, then only expose the user-readable copy after every
    // deletion-guarded event write has committed.
    await assertEventWriteAuthorizationCurrent(
      userID,
      'event_original_file_promotion',
      authorizeWrite,
    );
    await promoteStagedOriginalFiles();

    return {
      eventID: <string>event.getID(),
      savedOriginalFiles,
      created,
    };
  } catch (error) {
    await cleanupStagedOriginalFiles();

    if (error instanceof IndependentProviderRecordingError && writeOptions.recoverIndependentRecording) {
      const target = await writeOptions.recoverIndependentRecording(error);
      // The abort occurred before bindings or source writes. IDs derived from the
      // occupied event must never be reused for the newly selected event.

      for (let index = 0; index < activities.length; index++) {
        activities[index].setID(await generateIDFromParts([target.eventID, index.toString()]));
      }

      if (pendingReserved && pendingWrites) pendingWrites.set(userID, (pendingWrites.get(userID) ?? 1) - 1);

      return setEvent(userID, target.eventID, event, metaData, originalFile, _bulkWriter, usageCache, pendingWrites, {
        ...writeOptions, recoverIndependentRecording: undefined, assertWriteAuthorizationInTransaction: target.authorize,
        independentRecordingProof: error,
      });
    }

    throw error;
  }
}

/**
 * Creates a Firebase account with the given user profile and returns a custom auth token allowing
 * signing-in this account.
 *
 * @returns {Promise<string>} The Firebase custom auth token in a promise.
 */
export async function createFirebaseAccount(serviceUserID: string) {
  // The UID we'll assign to the user.
  const uid = await generateIDFromParts(['suuntoApp', serviceUserID]);
  // Save the access token to the Firestore
  // const databaseTask  = admin.firestore().collection('suuntoAppAccessTokens').doc(`${uid}`).set({accessToken: accessToken});

  // Create or update the user account.
  try {
    await admin.auth().updateUser(uid, {
      displayName: serviceUserID,
      // photoURL: photoURL,
    });
  } catch (e: any) {
    if (e.code === 'auth/user-not-found') {
      await admin.auth().createUser({
        uid: uid,
        displayName: serviceUserID,
        // photoURL: photoURL,
      });
    }
  }
  // Create a Firebase custom auth token.
  const token = await createFirebaseCustomToken(uid);
  logger.info('Created Custom token for UID "', uid, '" Token:', token);
  return token;
}

export async function getUserRoleAndGracePeriod(userID: string): Promise<{ role: string, gracePeriodUntil?: number, complimentaryProUntil?: number }> {
  try {
    const userRecord = await admin.auth().getUser(userID);
    const role = (userRecord.customClaims?.['stripeRole'] as string) || 'free';
    const gracePeriodUntil = userRecord.customClaims?.['gracePeriodUntil'] as number;
    const status = role === 'pro' ? undefined : await readComplimentaryProStatus(admin.firestore(), userID);
    const now = Date.now();
    const complimentaryProUntil = complimentaryProExpiry(status?.complimentaryProUntil);
    return { role: roleWithComplimentaryPro(role, status, now), gracePeriodUntil,
      ...(complimentaryProUntil !== undefined && complimentaryProUntil > now ? { complimentaryProUntil } : {}) };
  } catch (e: any) {
    if (e.code === 'auth/user-not-found') {
      throw new UserNotFoundError(`User ${userID} not found in Auth`);
    }
    logger.error('[getUserRoleAndGracePeriod] Could not resolve role context.', {
      errorName: e instanceof Error ? e.name : 'unknown',
      errorCode: typeof e?.code === 'string' ? e.code : 'unknown',
    });
    // An unreadable role is not a free account: let workers retry instead of
    // turning an Auth outage into a terminal usage-limit rejection.
    throw new HttpsError('unavailable', 'Could not verify subscription access. Please try again.');
  }
}

/**
 * Checks if the grace period is still active.
 */
export function isGracePeriodActive(gracePeriodUntil?: number): boolean {
  return !!gracePeriodUntil && gracePeriodUntil > Date.now();
}


export class UsageLimitExceededError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageLimitExceededError';
  }
}

export class TokenNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TokenNotFoundError';
  }
}

export class UserNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UserNotFoundError';
  }
}

import { getUsageLimitForRole } from '../../shared/limits';

export async function checkEventUsageLimit(userID: string, usageCache?: Map<string, Promise<{ role: string, limit: number, currentCount: number, gracePeriodUntil?: number }>>, pendingWrites?: Map<string, number>): Promise<void> {
  await reserveEventUsage(userID, usageCache, pendingWrites);
}

async function reserveEventUsage(userID: string, usageCache?: Map<string, Promise<{ role: string, limit: number, currentCount: number, gracePeriodUntil?: number }>>, pendingWrites?: Map<string, number>): Promise<boolean> {
  const { role, gracePeriodUntil } = await getUserRoleAndGracePeriod(userID);

  if (role === 'pro') return false;

  // Bypass limit if in active grace period
  if (isGracePeriodActive(gracePeriodUntil)) {
    logger.info(`[UsageCheck] User: ${userID}, Role: ${role}, In Active Grace Period until ${new Date(gracePeriodUntil!).toISOString()}. Bypassing limit.`);

    return false;
  }

  let roleData: { role: string, limit: number, currentCount: number, gracePeriodUntil?: number };

  if (usageCache) {
    let usagePromise = usageCache.get(userID);
    if (!usagePromise) {
      usagePromise = (async () => {
        const limit = getUsageLimitForRole(role);
        if (limit === null) {
          throw new Error(`Role '${role}' should not reach limited usage checks.`);
        }
        const eventsCollection = admin.firestore().collection('users').doc(userID).collection('events');
        const snapshot = await eventsCollection.count().get();
        return { role, limit, currentCount: snapshot.data().count, gracePeriodUntil };
      })();
      usageCache.set(userID, usagePromise);
    }
    roleData = await usagePromise;
  } else {
    const limit = getUsageLimitForRole(role);
    if (limit === null) {
      throw new Error(`Role '${role}' should not reach limited usage checks.`);
    }
    const eventsCollection = admin.firestore().collection('users').doc(userID).collection('events');
    const snapshot = await eventsCollection.count().get();
    roleData = { role, limit, currentCount: snapshot.data().count, gracePeriodUntil };
  }

  const { limit, currentCount } = roleData;

  const currentPending = (pendingWrites?.get(userID) || 0);
  const totalCount = currentCount + currentPending;

  logger.info(`[UsageCheck] User: ${userID}, Role: ${role}, Count: ${currentCount}, Pending: ${currentPending}, Limit: ${limit}`);

  if (totalCount >= limit) {
    throw new UsageLimitExceededError(`Upload limit reached for ${role} tier. You have ${currentCount} events (+${currentPending} pending). Limit is ${limit}. Please upgrade to upload more.`);
  }

  // If we passed the check, increment pending writes
  if (pendingWrites) {
    pendingWrites.set(userID, currentPending + 1);

    return true;
  }

  return false;
}


export const PRO_REQUIRED_MESSAGE = 'Service sync is a Pro feature. Please upgrade to Pro.';

/**
 * Checks if the user has Pro access (either 'pro' role or active grace period).
 */
export async function hasProAccess(userID: string): Promise<boolean> {
  const { role, gracePeriodUntil } = await getUserRoleAndGracePeriod(userID);
  const hasAccess = role === 'pro' || isGracePeriodActive(gracePeriodUntil);
  if (!hasAccess) {
    logger.warn(`[hasProAccess] Access Denied. User: ${userID}, Role: ${role}, GracePeriodUntil: ${gracePeriodUntil}, Active: ${isGracePeriodActive(gracePeriodUntil)}`);
  }
  return hasAccess;
}

// Re-export Cloud Tasks utilities from shared module for backward compatibility
export {
  getCloudTaskQueueDepth,
  getCloudTaskQueueDepthForQueue,
  getCloudTaskQueueStatsForQueue,
  enqueueActivitySyncTask,
  enqueueRouteDeliverySyncTask,
  enqueueRouteSyncTask,
  enqueueSleepSyncTask,
  enqueueGarminHealthBackfillTask,
  enqueueWorkoutTask,
  resetCloudTaskQueueDepthCache,
} from './shared/cloud-tasks';
