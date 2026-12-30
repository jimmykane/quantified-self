import { FUNCTIONS_REGION } from '../../shared/functions-manifest';
import { withHistoryQueueExecution, type HistoryExecution } from './connection-history/execution';
import { notifyNewActivityAfterPersistence } from './web-push/activity-admission';
import * as functions from 'firebase-functions/v1';
import { fitActivityReferencesFromEvent, retainSuuntoGuideCompletions } from './suunto/guide-completion';
import { retainCOROSTrainingCompletion } from './coros/training-completion';
import { config } from './config';
import { PROVIDER_MAX_RETRY_COUNT, QUEUE_SCHEDULE, MAX_PENDING_TASKS, DISPATCH_SPREAD_SECONDS } from './shared/queue-config';
import { getExpireAtTimestamp, TTL_CONFIG } from './shared/ttl-config';
import { QueueErrors, QueueLogs } from './shared/constants';
import * as admin from 'firebase-admin';
import * as logger from 'firebase-functions/logger';
import * as crypto from 'crypto';

import { deferQueueItemForPendingDisconnect, increaseRetryCountForQueueItem, markQueueItemSkipped, QUEUE_SKIPPED_REASONS, updateToProcessed, moveToDeadLetterQueue, QueueResult } from './queue-utils';
import { processGarminAPIActivityQueueItem } from './garmin/queue';
import { restoreCompletedGarminActivity, type GarminActivityHistoryRestoration } from './garmin/activity-history-restoration';
import {
  QueueItemInterface,
  COROSAPIWorkoutQueueItemInterface,
  GarminAPIActivityQueueItemInterface,
  SuuntoAppWorkoutQueueItemInterface,
  GoogleHealthWorkoutQueueItem,
  WahooAPIWorkoutQueueItemInterface,
} from './queue/queue-item.interface';
import { generateIDFromParts, setEvent, UsageLimitExceededError, enqueueWorkoutTask, UserNotFoundError, getCloudTaskQueueDepth, EventWriteSkippedForDeletedUserError } from './utils';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { getServiceWorkoutQueueName } from './shared/queue-names';
import {
  COROSAPIAuth2ServiceTokenInterface,
  SuuntoAPIAuth2ServiceTokenInterface,
} from '@sports-alliance/sports-lib';
import {
  getTokenData,
  TerminalServiceAuthError,
  TokenRefreshInProgressError,
  TokenRefreshSkippedForDeletedUserError,
} from './tokens';
import { EventImporterFIT } from '@sports-alliance/sports-lib';
import { SuuntoAppEventMetaData } from '@sports-alliance/sports-lib';
import { uploadDebugFile } from './debug-utils';
import { isActivityIdentityConflict } from './shared/activity-identity-conflict';
import { authorizeIndependentRecording, authorizeProviderConflictToken, createProviderConflictReview, type ProviderConflictReview } from './queue/provider-conflict-capture';
import type { ProviderWorkoutConflictSource } from './shared/provider-summary-conflict';
import { getCOROSQueueRevisionIdentity } from './coros/queue-revision';
import { getActiveRevisionProcessingLease } from './queue/revision-processing-lease';
import { ProviderImportDuplicateError, ProviderImportInProgressError } from './shared/provider-import-duplicate';
import { createParsingOptions } from '../../shared/parsing-options';
import { inspectFitPayload, normalizeDownloadedFitPayload } from './shared/fit-payload';
import { enqueueActivitySyncAfterEventPersistence } from './activity-sync/enqueue-after-event-persistence';
import { isActivitySyncOutboundEcho } from './activity-sync/outbound-fingerprint';
import { shouldSkipQueueWorkForDeletedUser } from './queue/user-deletion-skip';
import { ProviderQueueUserDeletedOrDeletingError, ProviderQueueUserNotConnectedError } from './queue/provider-queue-errors';
import { getUserDeletionGuardState, getUserDeletionGuardStateInTransaction, UserDeletionGuardReadError } from './shared/user-deletion-guard';
import {
  QueueItemUserGuardedUpdateResult,
  markQueueItemDispatchedIfUserActive,
  QueueDispatchMarkerResult,
  updateQueueItemIfUserActive,
} from './queue/dispatch-marker';
import {
  markQueueItemDeletedForUserCleanup,
  QUEUE_CLEANUP_TOMBSTONE_REASONS,
} from './queue/cleanup-tombstone';
import { assertIndependentProviderReservationCurrent, recoverIndependentProviderEventID, resolveProviderImportEventID, settleProviderImportDuplicateInTransaction, type ProviderImportEventIDRequest } from './queue/provider-event-id';
import { processWahooWorkoutQueueItem } from './wahoo/processor';
import {
  deferWorkoutQueueItemForTokenRefreshContention,
} from './queue/token-refresh-contention';
import { getActiveCOROSTokenSnapshot } from './coros/account';
import {
  downloadCOROSFITFile,
  PermanentCOROSFITDownloadError,
} from './coros/file-download';
import { COROSEventMetaData } from './coros/event-metadata';
import {
  COROSFITDetailAuthError,
  PermanentCOROSFITDetailError,
  recoverCOROSFITFileURL,
  RetryableCOROSFITDetailError,
} from './coros/workout-detail';
import {
  enqueueWorkoutTaskWithDispatchRecovery,
  markWorkoutTaskDispatchedWithRetry,
} from './shared/cloud-tasks';
import {
  claimCOROSEventWriteRevision,
  completeCOROSEventWriteRevision,
  releaseCOROSEventWriteRevision,
} from './coros/queue-processing';
import {
  hasMatchingQueueRevision,
  normalizeQueueRevision,
} from './queue/revision-identity';
import {
  createSessionlessSuuntoFITError,
  downloadSuuntoFITFile,
  isSuspiciouslySmallSuuntoFIT,
  RetryableSuuntoFITPayloadError,
  SUUNTO_FIT_RETRY_EXHAUSTED_CONTEXT,
} from './suunto/fit-download';
import { getServiceTokenRootDocumentRef } from './service-token-store';
import { ResponseBodyTooLargeError } from './request-helper';
import { SUUNTO_FIT_DOWNLOAD_TOO_LARGE_CONTEXT } from './suunto/constants';
import { observeImportQueue, recordImportCompletion, recordImportDispatch, recordImportQueueUnavailable } from './queue/import-monitoring';
import { isSuuntoImportDisconnected } from './suunto/disconnected-import';

type ProviderWorkoutQueueItem = SuuntoAppWorkoutQueueItemInterface
  | GarminAPIActivityQueueItemInterface
  | COROSAPIWorkoutQueueItemInterface
  | WahooAPIWorkoutQueueItemInterface
  | GoogleHealthWorkoutQueueItem;

export {
  ProviderQueueUserDeletedOrDeletingError,
  ProviderQueueUserNotConnectedError,
  isProviderQueueSkippedWithoutRetryError,
  isProviderQueueUserDeletedOrDeletingError,
  isProviderQueueUserNotConnectedError,
} from './queue/provider-queue-errors';

function markWorkoutQueueItemSkippedForDeletedUser(
  queueItem: QueueItemInterface,
  bulkWriter?: admin.firestore.BulkWriter,
): Promise<QueueResult.Processed | QueueResult.Failed> {
  return markQueueItemSkipped(queueItem, bulkWriter, QUEUE_SKIPPED_REASONS.UserDeletedOrDeleting, {
    skippedContext: 'USER_DELETION_GUARD',
  });
}

function deferWorkoutQueueItemForPendingDisconnect(
  queueItem: QueueItemInterface,
  firebaseUserID: string,
  serviceName: ServiceNames,
  bulkWriter?: admin.firestore.BulkWriter,
): Promise<QueueResult.Deferred | QueueResult.Processed | QueueResult.Failed> {
  return deferQueueItemForPendingDisconnect(queueItem, bulkWriter, {}, {
    userID: firebaseUserID,
    serviceName,
  });
}

function markWorkoutQueueItemSkippedForInactiveProviderAccount(
  queueItem: QueueItemInterface,
  bulkWriter?: admin.firestore.BulkWriter,
): Promise<QueueResult.Processed | QueueResult.Failed> {
  return markQueueItemSkipped(queueItem, bulkWriter, 'inactive_provider_account', {
    skippedContext: 'INACTIVE_PROVIDER_ACCOUNT',
  });
}


function toArrayBuffer(payload: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(payload.byteLength);
  copy.set(payload);

  return copy.buffer;
}

function selectPreferredTerminalAuthError(
  current: TerminalServiceAuthError | null,
  candidate: TerminalServiceAuthError,
): TerminalServiceAuthError {
  if (!current) {
    return candidate;
  }

  if (candidate.dlqContext === 'INVALID_GRANT' && current.dlqContext !== 'INVALID_GRANT') {
    return candidate;
  }

  return current;
}

function isTokenRefreshSkippedForDeletedUserError(error: unknown): error is TokenRefreshSkippedForDeletedUserError {
  return error instanceof TokenRefreshSkippedForDeletedUserError
    || (error instanceof Error && error.name === 'TokenRefreshSkippedForDeletedUserError');
}

function isTokenUseSkippedForPendingDisconnectError(error: unknown): boolean {
  return error instanceof Error && error.name === 'TokenUseSkippedForPendingDisconnectError';
}

function isEventWriteSkippedForDeletedUserError(error: unknown): error is EventWriteSkippedForDeletedUserError {
  return error instanceof EventWriteSkippedForDeletedUserError
    || (error instanceof Error && error.name === 'EventWriteSkippedForDeletedUserError');
}

function isUserDeletionGuardReadError(error: unknown): boolean {
  return error instanceof Error && error.name === 'UserDeletionGuardReadError';
}

interface WorkoutQueueDispatchContext {
  firebaseUserID: string;
  providerUserID: string;
}

type WorkoutQueueInsertIntent = 'provider_webhook' | 'manual_or_history_reprocess';

type WorkoutQueueDispatchMode = 'immediate' | 'deferred';

interface WorkoutQueueInsertOptions {
  garminHistoryRestoration?: GarminActivityHistoryRestoration;
  intent: WorkoutQueueInsertIntent;
  dispatchMode: WorkoutQueueDispatchMode;
  activityNotificationOrigin?: 'live';
}

type StoredWorkoutQueueItem = Omit<Partial<QueueItemInterface>, 'processed'> & { processed?: boolean };

enum WorkoutQueueGuardedUpdateResult {
  Updated = 'updated',
  SkippedDeletedUser = 'skipped_deleted_user',
  NotCurrent = 'not_current',
  AlreadyMovedToFailedJobs = 'already_moved_to_failed_jobs',
}

function getProviderUserIDForQueueItem(
  serviceName: ServiceNames,
  queueItem: ProviderWorkoutQueueItem,
): { fieldName: 'userName' | 'openId' | 'userID' | 'wahooUserID'; value: string } | null {
  switch (serviceName) {
    case ServiceNames.SuuntoApp:
      return { fieldName: 'userName', value: `${(queueItem as SuuntoAppWorkoutQueueItemInterface).userName || ''}` };
    case ServiceNames.COROSAPI:
      return { fieldName: 'openId', value: `${(queueItem as COROSAPIWorkoutQueueItemInterface).openId || ''}` };
    case ServiceNames.GarminAPI:
      return { fieldName: 'userID', value: `${(queueItem as GarminAPIActivityQueueItemInterface).userID || ''}` };
    case ServiceNames.WahooAPI:
      return { fieldName: 'wahooUserID', value: `${(queueItem as WahooAPIWorkoutQueueItemInterface).wahooUserID || ''}` };
    default:
      return null;
  }
}

async function resolveFirebaseUserIDForQueueItem(
  serviceName: ServiceNames,
  queueItem: ProviderWorkoutQueueItem,
): Promise<string | null> {
  if (queueItem.firebaseUserID) {
    return queueItem.firebaseUserID;
  }

  const providerUserID = getProviderUserIDForQueueItem(serviceName, queueItem);

  if (!providerUserID || providerUserID.value.trim().length === 0) {
    return null;
  }

  return resolveFirebaseUserIDForProviderIdentity(
    serviceName,
    providerUserID.fieldName,
    providerUserID.value,
    `${serviceName} queue item ${queueItem.id}`,
  );
}

async function resolveFirebaseUserIDForProviderIdentity(
  serviceName: ServiceNames,
  providerFieldName: 'userName' | 'openId' | 'userID' | 'wahooUserID',
  providerUserID: string,
  logContext: string,
): Promise<string | null> {
  const trimmedProviderUserID = providerUserID.trim();

  if (trimmedProviderUserID.length === 0) {
    return null;
  }

  try {
    const tokenSnapshot = await admin.firestore()
      .collectionGroup('tokens')
      .where(providerFieldName, '==', trimmedProviderUserID)
      .where('serviceName', '==', serviceName)
      .limit(1)
      .get();

    return tokenSnapshot.docs[0]?.ref.parent.parent?.id || null;
  } catch (error) {
    logger.error(`Could not resolve Firebase uid for ${logContext}; rejecting enqueue so provider can retry instead of creating an orphan queue document.`, error);
    throw error;
  }
}

export function resolveFirebaseUserIDForGarminUserID(userID: string): Promise<string | null> {
  return resolveFirebaseUserIDForProviderIdentity(
    ServiceNames.GarminAPI,
    'userID',
    userID,
    `Garmin API user ${userID.trim() || 'unknown'}`,
  );
}

async function attachFirebaseUserIDToQueueItem<T extends ProviderWorkoutQueueItem>(
  queueItem: T,
  serviceName: ServiceNames,
): Promise<T> {
  const firebaseUserID = await resolveFirebaseUserIDForQueueItem(serviceName, queueItem);
  const providerUserID = getProviderUserIDForQueueItem(serviceName, queueItem)?.value.trim() || 'unknown';

  if (!firebaseUserID) {
    throw new ProviderQueueUserNotConnectedError(serviceName, providerUserID, queueItem.id);
  }

  let deletionGuard;

  try {
    deletionGuard = await getUserDeletionGuardState(admin.firestore(), firebaseUserID);
  } catch (error) {
    throw new UserDeletionGuardReadError(firebaseUserID, `provider_workout_queue:${serviceName}`, error);
  }

  if (deletionGuard.shouldSkip) {
    logger.warn(`Skipping ${serviceName} queue item ${queueItem.id} for provider user ${providerUserID} because Firebase user ${firebaseUserID} is missing or deletion is in progress.`);
    throw new ProviderQueueUserDeletedOrDeletingError(serviceName, firebaseUserID, providerUserID, queueItem.id);
  }

  return {
    ...queueItem,
    firebaseUserID,
  };
}


export async function dispatchQueueItemTasks(serviceName: ServiceNames) {
  try {
    await dispatchQueueItemTasksInternal(serviceName);
    recordImportDispatch(serviceName, 'completed');
  } catch (error) {
    recordImportDispatch(serviceName, 'failed');
    throw error;
  } finally {
    // Keep even client initialization/unexpected observation errors outside the
    // dispatch result. A failed observation must not replace a dispatch error.
    try { await observeImportQueue(admin.firestore(), serviceName); }
    catch { recordImportQueueUnavailable(serviceName); }
  }
}

interface HistoryWorkoutBatch {
  execution: Pick<HistoryExecution, 'userID' | 'providerUserId' | 'serviceName' | 'beforeRequest'> & { runId?: string };
  queueItemIds: readonly string[];
}

const CONNECTION_HISTORY_DISPATCH_SPREAD_SECONDS = 60;

/** Dispatch only this coordinator's bounded batch, without changing bulk import/recovery schedules. */
export async function dispatchConnectionHistoryWorkoutBatch(execution: HistoryExecution, queueItemIds: readonly string[]): Promise<void> {
  if (![ServiceNames.SuuntoApp, ServiceNames.COROSAPI, ServiceNames.GoogleHealthAPI].includes(execution.serviceName) || queueItemIds.length > 100) {
    throw new Error('Unsupported connection-history activity batch.');
  }

  if (!queueItemIds.length) return;
  await execution.beforeRequest();
  await dispatchQueueItemTasksInternal(execution.serviceName, { execution, queueItemIds });
}

export async function dispatchGoogleLiveBatch(execution: HistoryWorkoutBatch['execution'], queueItemIds: readonly string[]) {
  if (!queueItemIds.length) return;

  if (execution.serviceName !== ServiceNames.GoogleHealthAPI || execution.runId || queueItemIds.length > 25) {
    throw new Error('Unsupported live exercise batch.');
  }

  await execution.beforeRequest();
  await dispatchQueueItemTasksInternal(execution.serviceName, { execution, queueItemIds });
}

async function dispatchQueueItemTasksInternal(serviceName: ServiceNames, historyBatch?: HistoryWorkoutBatch) {
  // Check queue depth
  const pendingTasks = await getCloudTaskQueueDepth(true);

  if (pendingTasks >= MAX_PENDING_TASKS) {
    logger.info(`Queue busy (${pendingTasks} pending tasks), skipping dispatch to limit load.`);

    return;
  }

  const availableSlots = MAX_PENDING_TASKS - pendingTasks;
  // Use availableSlots as batch limit (effectively capping concurrent tasks)
  const batchSize = availableSlots; // Caps at 1000 max

  // @todo add queue item sort date for creation
  const querySnapshot = historyBatch
    ? await readHistoryWorkoutBatch(serviceName, historyBatch, batchSize)
    : await admin.firestore()
    .collection(getServiceWorkoutQueueName(serviceName))
    .where('processed', '==', false)
    .where('dispatchedToCloudTask', '==', null)
    .where('retryCount', '<', PROVIDER_MAX_RETRY_COUNT)
    .limit(batchSize)
    .get();

  if (querySnapshot.empty) {
    logger.info(`No undispatched items found for ${serviceName}`);

    return;
  }

  logger.info(`Dispatching ${querySnapshot.size} items for ${serviceName} (${pendingTasks} already pending)`);

  const spreadSeconds = historyBatch ? CONNECTION_HISTORY_DISPATCH_SPREAD_SECONDS : DISPATCH_SPREAD_SECONDS;
  const delayPerItem = spreadSeconds / querySnapshot.size;

  const promises = querySnapshot.docs.map(async (doc, index): Promise<boolean> => {
    const delay = Math.floor(index * delayPerItem);
    const data = doc.data() as QueueItemInterface;

    if (!data.dateCreated) {
      logger.error(`Queue item ${doc.id} missing dateCreated, skipping dispatch.`);

      return false;
    }

    let dispatchContext: WorkoutQueueDispatchContext;

    try {
      dispatchContext = await assertWorkoutQueueCanDispatch(
        doc.ref,
        Object.assign({}, data, { id: doc.id }) as ProviderWorkoutQueueItem,
        serviceName,
        `workout_queue_scheduled_dispatch:${serviceName}`,
      );
    } catch (error) {
      if (error instanceof ProviderQueueUserDeletedOrDeletingError) {
        logger.info(`Skipped ${serviceName} queue item ${doc.id} dispatch because the owning user is missing or deletion is in progress.`);

        return false;
      }

      if (error instanceof ProviderQueueUserNotConnectedError) {
        logger.info(`Skipped ${serviceName} queue item ${doc.id} dispatch because the provider user no longer resolves to a local token.`);

        return false;
      }

      if (isUserDeletionGuardReadError(error)) {
        logger.error(`Could not check deletion guard for ${serviceName} queue item ${doc.id}; leaving item undispatched for a future run.`, error);

        return false;
      }

      throw error;
    }

    try {
      const queueItemForDispatch = Object.assign({}, data, { id: doc.id }) as QueueItemInterface;

      const wasTaskEnqueued = await enqueueWorkoutTaskWithDispatchRecovery({
        serviceName,
        queueItem: queueItemForDispatch,
        scheduleDelaySeconds: delay,
        enqueueTask: enqueueWorkoutTask,
        advanceDispatchRecoveryGeneration: (queueItem) => advanceWorkoutQueueDispatchRecoveryGeneration(
          doc.ref,
          queueItem,
          serviceName,
          dispatchContext.firebaseUserID,
        ),
      });

      if (!wasTaskEnqueued) {
        logger.info(`Task not enqueued for ${serviceName} queue item ${doc.id}; leaving dispatch marker unchanged.`);

        return false;
      }

      const didMarkDispatched = await markWorkoutQueueItemDispatchedAfterTaskEnqueue(
        doc.ref,
        doc.id,
        serviceName,
        dispatchContext.firebaseUserID,
        queueItemForDispatch,
      );

      if (!didMarkDispatched) {
        logger.info(`Skipped ${serviceName} queue item ${doc.id} dispatch marker because it is no longer current or the owning user is missing or deletion is in progress.`);

        return false;
      }

      return true;
    } catch (error) {
      if (error instanceof ProviderQueueUserDeletedOrDeletingError) {
        logger.info(`Skipped ${serviceName} queue item ${doc.id} dispatch marker because the owning user is missing or deletion is in progress.`);

        return false;
      }

      if (error instanceof ProviderQueueUserNotConnectedError) {
        logger.info(`Skipped ${serviceName} queue item ${doc.id} dispatch marker because the provider user no longer resolves to a local token.`);

        return false;
      }

      if (isUserDeletionGuardReadError(error)) {
        logger.error(`Could not re-check deletion guard for ${serviceName} queue item ${doc.id}; leaving dispatch marker untouched for a future run.`, error);

        return false;
      }

      throw error;
    }
  });

  // Finish every started enqueue before the coordinator checkpoints its child paths.
  // Failed immediate attempts keep their durable rows for the scheduled safety net.
  const dispatchResults = await Promise.all(historyBatch ? promises.map(promise => promise.catch(() => {
    try { logger.warn('[ConnectionHistory] Activity dispatch deferred to scheduled recovery.', { service: serviceName }); }
    catch { /* Diagnostics must not interrupt other enqueues or durable admission. */ }

    return false;
  })) : promises);

  const dispatchedCount = dispatchResults.filter(Boolean).length;
  logger.info(`Dispatched ${dispatchedCount}/${querySnapshot.size} tasks spread over ${spreadSeconds}s`);
}

async function readHistoryWorkoutBatch(serviceName: ServiceNames, batch: HistoryWorkoutBatch, limit: number) {
  const db = admin.firestore();
  const snapshots = await db.getAll(...batch.queueItemIds.map(id => db.collection(getServiceWorkoutQueueName(serviceName)).doc(id)));
  const now = Date.now();

  const docs = snapshots.filter(snapshot => {
    const data = snapshot.data();

    return !!data && data.connectionHistoryRunId === batch.execution.runId
      && (!!batch.execution.runId || !!data.liveConnection)
      && data.firebaseUserID === batch.execution.userID
      && data[serviceName === ServiceNames.GoogleHealthAPI ? 'googleHealthAccountKey'
        : serviceName === ServiceNames.SuuntoApp ? 'userName' : 'openId'] === batch.execution.providerUserId
      && data.processed === false && data.dispatchedToCloudTask === null && data.retryCount === 0
      && !data.resultStatus && !(Number(data.processingLeaseExpiresAt) > now);
  }).slice(0, limit);

  return { docs, size: docs.length, empty: docs.length === 0 };
}

const TIMEOUT_DEFAULT = 300;
const MEMORY_DEFAULT = '256MB';
const TIMEOUT_HIGH = 540;
const MEMORY_MEDIUM = '512MB';
const MEMORY_HIGH = '1GB';

export const parseGarminAPIActivityQueue = functions.region(FUNCTIONS_REGION).runWith({
  timeoutSeconds: TIMEOUT_HIGH,
  memory: MEMORY_MEDIUM,
  maxInstances: 1,
}).pubsub.schedule(QUEUE_SCHEDULE).onRun(async () => {
  await dispatchQueueItemTasks(ServiceNames.GarminAPI);
});

export const parseCOROSAPIWorkoutQueue = functions.region(FUNCTIONS_REGION).runWith({
  timeoutSeconds: TIMEOUT_DEFAULT,
  memory: MEMORY_DEFAULT,
  maxInstances: 1,
}).pubsub.schedule(QUEUE_SCHEDULE).onRun(async () => {
  await dispatchQueueItemTasks(ServiceNames.COROSAPI);
});

export const parseSuuntoAppActivityQueue = functions.region(FUNCTIONS_REGION).runWith({
  timeoutSeconds: TIMEOUT_HIGH,
  memory: MEMORY_HIGH,
  maxInstances: 1,
}).pubsub.schedule(QUEUE_SCHEDULE).onRun(async () => {
  await dispatchQueueItemTasks(ServiceNames.SuuntoApp);
});

export const parseGoogleHealthAPIWorkoutQueue = functions.region(FUNCTIONS_REGION).runWith({
  timeoutSeconds: TIMEOUT_HIGH,
  memory: MEMORY_MEDIUM,
  maxInstances: 1,
}).pubsub.schedule(QUEUE_SCHEDULE).onRun(async () => {
  await dispatchQueueItemTasks(ServiceNames.GoogleHealthAPI);
});

export const parseWahooAPIWorkoutQueue = functions.region(FUNCTIONS_REGION).runWith({
  timeoutSeconds: TIMEOUT_HIGH,
  memory: MEMORY_MEDIUM,
  maxInstances: 1,
}).pubsub.schedule(QUEUE_SCHEDULE).onRun(async () => {
  await dispatchQueueItemTasks(ServiceNames.WahooAPI);
});



/**
 * Needed to create and stamp an id
 * @param queueItem
 */
export async function addToQueueForSuunto(queueItem: {
  userName: string,
  workoutID: string,
  firebaseUserID?: string,
  /** Only authenticated webhook callers opt in; recovery uses the same insertion semantics. */
  activityNotificationOrigin?: 'live',
}): Promise<admin.firestore.DocumentReference> {
  logger.info(`Inserting to queue ${queueItem.userName} ${queueItem.workoutID}`);

  return addToWorkoutQueue(await attachFirebaseUserIDToQueueItem({
    id: await generateIDFromParts([
      queueItem.userName,
      queueItem.workoutID,
      ...(queueItem.firebaseUserID ? [queueItem.firebaseUserID] : []),
    ]),
    dateCreated: new Date().getTime(),
    firebaseUserID: queueItem.firebaseUserID,
    userName: queueItem.userName,
    workoutID: queueItem.workoutID,
    retryCount: 0,
    processed: false,
    dispatchedToCloudTask: null,
  }, ServiceNames.SuuntoApp), ServiceNames.SuuntoApp, {
    intent: 'provider_webhook',
    dispatchMode: 'immediate',
    activityNotificationOrigin: queueItem.activityNotificationOrigin,
  });
}

/**
 * Needed to create and stamp an id
 * @param queueItem
 */
export async function addToQueueForGarmin(queueItem: { userID: string, startTimeInSeconds: number, manual: boolean, activityFileID: string, activityFileType: 'FIT' | 'TCX' | 'GPX', token: string, userAccessToken: string, callbackURL: string, firebaseUserID?: string, suppressAutomaticActivitySync?: boolean, historyRestoration?: GarminActivityHistoryRestoration }): Promise<admin.firestore.DocumentReference> {
  const queueID = await generateIDFromParts([queueItem.userID, queueItem.activityFileID]);
  logger.info(`Inserting to queue ${queueID} for ${queueItem.userID} fileID ${queueItem.activityFileID}`);

  return addToWorkoutQueue(await attachFirebaseUserIDToQueueItem({
    id: queueID,
    dateCreated: new Date().getTime(),
    firebaseUserID: queueItem.firebaseUserID,
    userID: queueItem.userID,
    startTimeInSeconds: queueItem.startTimeInSeconds,
    manual: queueItem.manual,
    activityFileID: queueItem.activityFileID,
    token: queueItem.token,
    activityFileType: queueItem.activityFileType,
    retryCount: 0,
    processed: false,
    userAccessToken: queueItem.userAccessToken,
    callbackURL: queueItem.callbackURL,
    ...(queueItem.suppressAutomaticActivitySync === true ? { suppressAutomaticActivitySync: true } : {}),
    ...(queueItem.historyRestoration ? { queueRevision: queueItem.historyRestoration.id } : {}),
    dispatchedToCloudTask: null,
  }, ServiceNames.GarminAPI), ServiceNames.GarminAPI, {
    intent: 'provider_webhook',
    dispatchMode: queueItem.manual ? 'deferred' : 'immediate',
    activityNotificationOrigin: 'live',
    garminHistoryRestoration: queueItem.historyRestoration,
  });
}

/**
 * NOT Needed to create and stamp an id COROS workouts should already have a queue item with more data sorry....
 * @param queueItem
 */
export async function addToQueueForCOROS(queueItem: COROSAPIWorkoutQueueItemInterface): Promise<admin.firestore.DocumentReference> {
  logger.info('Inserting COROS workout into the provider queue.', { queueItemId: queueItem.id });

  return addToWorkoutQueue(await attachFirebaseUserIDToQueueItem(queueItem, ServiceNames.COROSAPI), ServiceNames.COROSAPI, {
    intent: 'provider_webhook',
    dispatchMode: 'immediate',
    activityNotificationOrigin: 'live',
  });
}

function getCOROSFITDownloadStatusCode(error: unknown): number | null {
  const statusCode = Number((error as { statusCode?: unknown } | null)?.statusCode);

  return Number.isFinite(statusCode) ? statusCode : null;
}

function shouldRecoverCOROSFITUrl(error: unknown): boolean {
  const statusCode = getCOROSFITDownloadStatusCode(error);

  return statusCode === 401 || statusCode === 403 || statusCode === 404 || statusCode === 410;
}

async function persistRecoveredCOROSFITUrl(
  queueItem: COROSAPIWorkoutQueueItemInterface,
  firebaseUserID: string,
  fitFileURI: string,
): Promise<void> {
  if (!queueItem.ref) {
    queueItem.FITFileURI = fitFileURI;

    return;
  }

  const updateResult = await updateQueueItemIfUserActive({
    queueItemDocument: queueItem.ref,
    queueItemId: queueItem.id,
    userID: firebaseUserID,
    phase: 'coros_fit_detail_url_persist',
    updateData: { FITFileURI: fitFileURI },
    logPrefix: 'COROSFITDetail',
    actionDescription: 'recovered FIT URL write',
    isCurrent: currentQueueItem => currentQueueItem.processed !== true
      && workoutQueueGenerationMatches(queueItem, currentQueueItem)
      && currentQueueItem.openId === queueItem.openId
      && `${currentQueueItem.workoutID ?? ''}` === queueItem.workoutID
      && (queueItem.componentKey
        ? currentQueueItem.componentKey === queueItem.componentKey
        : currentQueueItem.FITFileURI === queueItem.FITFileURI),
  });

  if (updateResult === QueueItemUserGuardedUpdateResult.SkippedDeletedUser) {
    throw new TokenRefreshSkippedForDeletedUserError(
      firebaseUserID,
      ServiceNames.COROSAPI,
      queueItem.openId,
      'before_persist',
    );
  }

  if (updateResult === QueueItemUserGuardedUpdateResult.NotCurrent) {
    throw new RetryableCOROSFITDetailError('queue_item_changed');
  }

  queueItem.FITFileURI = fitFileURI;
}

async function recoverAndPersistCOROSFITUrl(
  queueItem: COROSAPIWorkoutQueueItemInterface,
  serviceToken: COROSAPIAuth2ServiceTokenInterface,
  firebaseUserID: string,
): Promise<string> {
  const fitFileURI = await recoverCOROSFITFileURL(serviceToken, queueItem);
  await persistRecoveredCOROSFITUrl(queueItem, firebaseUserID, fitFileURI);

  return fitFileURI;
}

async function downloadCOROSWorkoutWithRecovery(
  queueItem: COROSAPIWorkoutQueueItemInterface,
  serviceToken: COROSAPIAuth2ServiceTokenInterface,
  firebaseUserID: string,
  recoverBeforeDownload = false,
): Promise<Buffer> {
  let fitFileURI = queueItem.FITFileURI;

  if (recoverBeforeDownload || !fitFileURI) {
    fitFileURI = await recoverAndPersistCOROSFITUrl(queueItem, serviceToken, firebaseUserID);
  }

  try {
    return await downloadCOROSFITFile(fitFileURI);
  } catch (error) {
    if (recoverBeforeDownload || !shouldRecoverCOROSFITUrl(error)) throw error;
    const recoveredFitFileURI = await recoverAndPersistCOROSFITUrl(queueItem, serviceToken, firebaseUserID);

    return downloadCOROSFITFile(recoveredFitFileURI);
  }
}

export function getWorkoutForService(
  serviceName: ServiceNames,
  workoutQueueItem: COROSAPIWorkoutQueueItemInterface | SuuntoAppWorkoutQueueItemInterface | GarminAPIActivityQueueItemInterface,
  serviceToken?: SuuntoAPIAuth2ServiceTokenInterface | COROSAPIAuth2ServiceTokenInterface): Promise<any> {
  switch (serviceName) {
    default:
      throw new Error('Not Implemented');
    case ServiceNames.COROSAPI: {
      const fitFileURI = (workoutQueueItem as COROSAPIWorkoutQueueItemInterface).FITFileURI;

      if (!fitFileURI) {
        throw new PermanentCOROSFITDownloadError('COROS FIT URL is missing.');
      }

      return downloadCOROSFITFile(fitFileURI);
    }

    case ServiceNames.SuuntoApp:
      return downloadSuuntoFITFile(
        (serviceToken as SuuntoAPIAuth2ServiceTokenInterface).accessToken,
        (workoutQueueItem as SuuntoAppWorkoutQueueItemInterface).workoutID,
      );
  }
}

function getTokenQueryForWorkoutQueueItem(
  serviceName: ServiceNames,
  queueItem: COROSAPIWorkoutQueueItemInterface | SuuntoAppWorkoutQueueItemInterface,
): admin.firestore.Query {
  switch (serviceName) {
    default:
      throw new Error('Not Implemented');
    case ServiceNames.COROSAPI:
      return admin.firestore().collectionGroup('tokens')
        .where('openId', '==', (queueItem as COROSAPIWorkoutQueueItemInterface).openId)
        .where('serviceName', '==', ServiceNames.COROSAPI);
    case ServiceNames.SuuntoApp:
      return ((queueItem as SuuntoAppWorkoutQueueItemInterface).firebaseUserID
        ? getServiceTokenRootDocumentRef(
          (queueItem as SuuntoAppWorkoutQueueItemInterface).firebaseUserID!,
          ServiceNames.SuuntoApp,
        ).collection('tokens')
        : admin.firestore().collectionGroup('tokens'))
        .where('userName', '==', (queueItem as SuuntoAppWorkoutQueueItemInterface).userName)
        .where('serviceName', '==', ServiceNames.SuuntoApp);
  }
}

interface COROSQueueProcessingClaim {
  processingOwner: string | null;
  userID: string | null;
}

async function claimCOROSRevisionForProcessing(
  queueItem: COROSAPIWorkoutQueueItemInterface,
  userID: string,
  claimState: COROSQueueProcessingClaim,
  bulkWriter?: admin.firestore.BulkWriter,
): Promise<QueueResult.Processed | QueueResult.Failed | null> {
  const processingOwner = crypto.randomUUID();

  const claimResult = await claimCOROSEventWriteRevision(
    queueItem,
    userID,
    processingOwner,
  );

  if (claimResult === 'deleted_user') {
    return markWorkoutQueueItemSkippedForDeletedUser(queueItem, bulkWriter);
  }

  if (claimResult === 'superseded') {
    logger.info('Skipping stale COROS queue revision before processing.', {
      queueItemId: queueItem.id,
      queueRevision: queueItem.queueRevision || 'legacy',
    });

    return QueueResult.Processed;
  }

  if (claimResult === 'busy') {
    logger.info('Retrying COROS delivery after the active revision lease expires.', {
      queueItemId: queueItem.id,
      queueRevision: queueItem.queueRevision || 'legacy',
    });

    return QueueResult.Failed;
  }

  claimState.processingOwner = processingOwner;
  claimState.userID = userID;

  return null;
}

async function releaseCOROSRevisionClaimIfHeld(
  queueItem: COROSAPIWorkoutQueueItemInterface,
  claimState: COROSQueueProcessingClaim,
): Promise<void> {
  if (!claimState.processingOwner || !claimState.userID) return;
  const processingOwner = claimState.processingOwner;

  try {
    await releaseCOROSEventWriteRevision(queueItem, claimState.userID, processingOwner);
    claimState.processingOwner = null;
  } catch (error) {
    logger.error('Could not release the COROS revision lease after processing ended.', {
      queueItemId: queueItem.id,
      queueRevision: queueItem.queueRevision || 'legacy',
      error,
    });
    throw error;
  }
}

export async function parseWorkoutQueueItemForServiceName(
  serviceName: ServiceNames,
  queueItem: ProviderWorkoutQueueItem,
  bulkWriter?: admin.firestore.BulkWriter,
  tokenCache?: Map<string, Promise<admin.firestore.QuerySnapshot>>,
  usageCache?: Map<string, Promise<{ role: string, limit: number, currentCount: number }>>,
  pendingWrites?: Map<string, number>,
  taskRecoveryGeneration?: number,
): Promise<QueueResult> {
  if (serviceName !== ServiceNames.COROSAPI) {
    return parseWorkoutQueueItemForServiceNameInternal(
      serviceName,
      queueItem,
      bulkWriter,
      tokenCache,
      usageCache,
      pendingWrites,
      undefined,
      taskRecoveryGeneration,
    );
  }

  const corosQueueItem = queueItem as COROSAPIWorkoutQueueItemInterface;

  const claimState: COROSQueueProcessingClaim = {
    processingOwner: null,
    userID: null,
  };

  const firebaseUserID = typeof corosQueueItem.firebaseUserID === 'string'
    ? corosQueueItem.firebaseUserID.trim()
    : '';

  if (normalizeQueueRevision(corosQueueItem.queueRevision) && !firebaseUserID) {
    logger.error('Refusing to process a revisioned COROS queue item without its Firebase owner.', {
      queueItemId: corosQueueItem.id,
      queueRevision: corosQueueItem.queueRevision,
    });

    return QueueResult.Failed;
  }

  if (firebaseUserID) {
    const earlyResult = await claimCOROSRevisionForProcessing(
      corosQueueItem,
      firebaseUserID,
      claimState,
      bulkWriter,
    );

    if (earlyResult) return earlyResult;
  }

  try {
    return await parseWorkoutQueueItemForServiceNameInternal(
      serviceName,
      queueItem,
      bulkWriter,
      tokenCache,
      usageCache,
      pendingWrites,
      claimState,
      taskRecoveryGeneration,
    );
  } finally {
    await releaseCOROSRevisionClaimIfHeld(corosQueueItem, claimState);
  }
}


async function parseWorkoutQueueItemForServiceNameInternal(
  serviceName: ServiceNames,
  queueItem: ProviderWorkoutQueueItem,
  bulkWriter?: admin.firestore.BulkWriter,
  tokenCache?: Map<string, Promise<admin.firestore.QuerySnapshot>>,
  usageCache?: Map<string, Promise<{ role: string, limit: number, currentCount: number }>>,
  pendingWrites?: Map<string, number>,
  corosClaimState?: COROSQueueProcessingClaim,
  taskRecoveryGeneration?: number,
): Promise<QueueResult> {
  return withHistoryQueueExecution(queueItem, () => parseHistoryGuardedWorkoutQueueItem(
    serviceName,
    queueItem,
    bulkWriter,
    tokenCache,
    usageCache,
    pendingWrites,
    corosClaimState,
    taskRecoveryGeneration,
  ));
}

async function parseHistoryGuardedWorkoutQueueItem(
  serviceName: ServiceNames,
  queueItem: ProviderWorkoutQueueItem,
  bulkWriter?: admin.firestore.BulkWriter,
  tokenCache?: Map<string, Promise<admin.firestore.QuerySnapshot>>,
  usageCache?: Map<string, Promise<{ role: string, limit: number, currentCount: number }>>,
  pendingWrites?: Map<string, number>,
  corosClaimState?: COROSQueueProcessingClaim,
  taskRecoveryGeneration?: number,
): Promise<QueueResult> {
  if (serviceName === ServiceNames.GarminAPI) {
    return processGarminAPIActivityQueueItem(
      queueItem as GarminAPIActivityQueueItemInterface,
      bulkWriter,
      tokenCache,
      usageCache,
      pendingWrites,
      taskRecoveryGeneration,
    );
  }

  if (serviceName === ServiceNames.GoogleHealthAPI) {
    const { processGoogleHealthWorkout } = await import('./google-health/processor');

    if (!('googleHealthAccountKey' in queueItem)) return QueueResult.Failed;

    return processGoogleHealthWorkout(queueItem, taskRecoveryGeneration);
  }

  if (serviceName === ServiceNames.WahooAPI) {
    return processWahooWorkoutQueueItem(queueItem as WahooAPIWorkoutQueueItemInterface);
  }

  logger.info(`Processing queue item ${queueItem.id} at retry count ${queueItem.retryCount}`);
  // queueItem is never undefined for query queueItem snapshots
  let tokenQuerySnapshots: admin.firestore.QuerySnapshot | undefined;

  const providerUserID = (queueItem as COROSAPIWorkoutQueueItemInterface).openId
    || (queueItem as SuuntoAppWorkoutQueueItemInterface).userName;

  const providerUserKey = `${serviceName}:${providerUserID}`;

  const userKey = serviceName === ServiceNames.SuuntoApp
    ? `${providerUserKey}:${queueItem.firebaseUserID || 'legacy'}`
    : providerUserKey;

  if (tokenCache) {
    let tokenPromise = tokenCache.get(userKey);

    if (!tokenPromise) {
      tokenPromise = getTokenQueryForWorkoutQueueItem(serviceName, queueItem as COROSAPIWorkoutQueueItemInterface | SuuntoAppWorkoutQueueItemInterface).get();
      tokenCache.set(userKey, tokenPromise);
    }

    try {
      tokenQuerySnapshots = await tokenPromise;
    } catch (e: unknown) {
      const error = e as Error;
      logger.error(error);

      // If the promise fails, we might want to remove it from cache so next ones can retry,
      // but for this batch execution it might be better to just fail.
      return increaseRetryCountForQueueItem(queueItem, error, 1, bulkWriter);
    }

  } else {
    try {
      tokenQuerySnapshots = await getTokenQueryForWorkoutQueueItem(serviceName, queueItem as COROSAPIWorkoutQueueItemInterface | SuuntoAppWorkoutQueueItemInterface).get();
    } catch (e: unknown) {
      const error = e as Error;
      logger.error(error);

      return increaseRetryCountForQueueItem(queueItem, error, 1, bulkWriter);
    }

  }

  const tokenQueryDocuments = serviceName === ServiceNames.SuuntoApp
    && queueItem.firebaseUserID
    ? tokenQuerySnapshots.docs.filter(tokenSnapshot =>
      tokenSnapshot.ref.parent.parent?.id === queueItem.firebaseUserID
    )
    : tokenQuerySnapshots.docs;

  // Only a confirmed completed disconnect turns missing credentials into a skip.
  if (!tokenQueryDocuments.length) {
    const expected = { ...queueItem } as SuuntoAppWorkoutQueueItemInterface;
    const owner = expected.firebaseUserID;

    if (serviceName === ServiceNames.SuuntoApp && owner
      && await isSuuntoImportDisconnected(owner)) {
      if (!expected.ref) throw new Error('Missing Suunto queue document reference.');
      const completion = { processed: true, processedAt: Date.now(), resultStatus: 'skipped', skippedReason: 'service_disconnected' };

      const result = await updateQueueItemIfUserActive({
        queueItemDocument: expected.ref,
        queueItemId: expected.id,
        userID: owner,
        phase: 'suunto_disconnected_import',
        logPrefix: 'SuuntoWorkoutQueue',
        actionDescription: 'disconnected import skip',
        updateData: completion,
        cleanupOnDeletedUser: false,
        isCurrent: current => current.processed !== true
          && current.firebaseUserID === owner
          && current.userName === expected.userName
          && current.workoutID === expected.workoutID
          && current.dateCreated === expected.dateCreated
          && current.queueRevision === expected.queueRevision,
      });

      if (result === QueueItemUserGuardedUpdateResult.Updated) {
        recordImportCompletion(expected.ref.parent.id, completion);
        logger.info('[SuuntoWorkoutQueue] Import skipped after completed disconnect.', {
          queueItemId: expected.id, reason: 'service_disconnected',
        });
      }

      return QueueResult.Processed;
    }

    logger.warn(QueueLogs.NO_TOKEN_FOUND.replace('${id}', queueItem.id));

    // return updateToProcessed(queueItem, bulkWriter, { processingError: 'NO_TOKEN_FOUND' });
    return moveToDeadLetterQueue(queueItem, new Error(QueueErrors.NO_TOKEN_FOUND), bulkWriter, 'NO_TOKEN_FOUND');
  }

  let oneSuccess = false;
  let sourceIdentityConflict: Error | null = null;
  let identityConflictReview: ProviderConflictReview | undefined;
  let retryIncrement = 1;
  let lastError = new Error(QueueErrors.ALL_TOKENS_FAILED);
  let retryableSuuntoFITPayloadError: RetryableSuuntoFITPayloadError | null = null;
  let terminalAuthError: TerminalServiceAuthError | null = null;
  let sawRetryableFailure = false;
  let sawUserDeletionSkip = false;
  let sawPendingDisconnectSkip = false;
  let pendingDisconnectFirebaseUserID: string | null = null;
  let tokenRefreshContentionFirebaseUserID: string | null = null;
  let sawInactiveProviderAccount = false;
  let suuntoAccessDeniedError: Error | undefined;
  let processedAdditionalData: Record<string, unknown> | undefined;

  for (const tokenQueryDocumentSnapshot of tokenQueryDocuments) {
    let serviceToken;
    const parent1 = tokenQueryDocumentSnapshot.ref.parent;

    if (!parent1) {
      throw new Error(`No parent found for ${tokenQueryDocumentSnapshot.id}`);
    }

    const parentID = parent1.parent!.id;

    if (serviceName === ServiceNames.COROSAPI) {
      if (!corosClaimState) {
        throw new Error(`Missing COROS revision claim state for queue item ${queueItem.id}`);
      }

      if (corosClaimState.processingOwner && corosClaimState.userID !== parentID) {
        sawInactiveProviderAccount = true;
        logger.warn('Skipping a COROS token whose owner does not match the claimed queue revision.', {
          queueItemId: queueItem.id,
          claimedUserID: corosClaimState.userID,
          tokenUserID: parentID,
        });
        continue;
      }
    }

    if (await shouldSkipQueueWorkForDeletedUser(parentID, serviceName, queueItem.id, 'before_token_refresh')) {
      sawUserDeletionSkip = true;
      continue;
    }

    if (serviceName === ServiceNames.COROSAPI) {
      try {
        await getActiveCOROSTokenSnapshot(
          parentID,
          (queueItem as COROSAPIWorkoutQueueItemInterface).openId,
        );
      } catch (error) {
        if (isTokenUseSkippedForPendingDisconnectError(error)) {
          sawPendingDisconnectSkip = true;
          pendingDisconnectFirebaseUserID = parentID;
          logger.info(`Deferring COROS queue item ${queueItem.id} because service disconnect is pending.`);
          continue;
        }

        const code = `${(error as { code?: unknown } | null)?.code || ''}`;

        if (code === 'unauthenticated' || code === 'failed-precondition') {
          sawInactiveProviderAccount = true;
          logger.info(`Skipping COROS queue item ${queueItem.id} because no matching active COROS account is available.`);
          continue;
        }

        lastError = error instanceof Error ? error : new Error(`${error}`);
        sawRetryableFailure = true;
        continue;
      }
    }

    try {
      serviceToken = await getTokenData(tokenQueryDocumentSnapshot, serviceName);
    } catch (e: any) {
      if (e instanceof TokenRefreshInProgressError) {
        tokenRefreshContentionFirebaseUserID ??= parentID;
        continue;
      }

      if (isTokenRefreshSkippedForDeletedUserError(e)) {
        sawUserDeletionSkip = true;
        logger.warn(`Skipping ${serviceName} queue item ${queueItem.id} for token ${tokenQueryDocumentSnapshot.id} because the owning user is missing or deletion is in progress.`);
        continue;
      }

      if (isTokenUseSkippedForPendingDisconnectError(e)) {
        sawPendingDisconnectSkip = true;
        pendingDisconnectFirebaseUserID = parentID;
        logger.warn(`Skipping ${serviceName} queue item ${queueItem.id} for token ${tokenQueryDocumentSnapshot.id} because service disconnect is pending.`);
        continue;
      }

      if (e instanceof TerminalServiceAuthError) {
        logger.warn(`Terminal auth failure for ${serviceName} token ${tokenQueryDocumentSnapshot.id} while processing ${queueItem.id}; trying any remaining matching tokens before DLQ.`);
        terminalAuthError = selectPreferredTerminalAuthError(terminalAuthError, e);
        continue;
      }

      const statusCode = e.statusCode || (e.output && e.output.statusCode);
      const errorDescription = e.message || (e.error && (e.error.error_description || e.error.error));
      const isTransientError = statusCode === 500 || statusCode === 502 || (statusCode === 406 && String(errorDescription).toLowerCase().includes('json compatible'));
      lastError = e instanceof Error ? e : new Error(`${e}`);
      sawRetryableFailure = true;

      if (isTransientError) {
        logger.warn(`Refreshing token failed with transient error (${statusCode}), skipping this token with id ${tokenQueryDocumentSnapshot.id}`);
      } else {
        logger.error(e);
        logger.error(new Error(`Refreshing token failed skipping this token with id ${tokenQueryDocumentSnapshot.id}`));
      }

      continue;
    }

    logger.info(`Found user id ${parentID} for queue item ${queueItem.id}`);

    if (serviceName === ServiceNames.COROSAPI) {
      try {
        await getActiveCOROSTokenSnapshot(
          parentID,
          (queueItem as COROSAPIWorkoutQueueItemInterface).openId,
        );
      } catch (error) {
        if (isTokenUseSkippedForPendingDisconnectError(error)) {
          sawPendingDisconnectSkip = true;
          pendingDisconnectFirebaseUserID = parentID;
          logger.info(`Deferring COROS queue item ${queueItem.id} because service disconnect started before the FIT download.`);
          continue;
        }

        const code = `${(error as { code?: unknown } | null)?.code || ''}`.replace(/^functions\//, '');

        if (code === 'unauthenticated' || code === 'failed-precondition') {
          sawInactiveProviderAccount = true;
          logger.info(`Skipping COROS queue item ${queueItem.id} because its account changed before the FIT download.`);
          continue;
        }

        lastError = error instanceof Error ? error : new Error(`${error}`);
        sawRetryableFailure = true;
        continue;
      }
    }

    let result: Buffer | undefined;
    let downloadedFit: Buffer | undefined;

    try {
      logger.info(`Downloading ${serviceName} workoutID: ${(queueItem as any).workoutID} for queue item ${queueItem.id}`);
      logger.info('Starting timer: DownloadFit');

      const downloadedPayload = serviceName === ServiceNames.COROSAPI
        ? await downloadCOROSWorkoutWithRecovery(
          queueItem as COROSAPIWorkoutQueueItemInterface,
          serviceToken as COROSAPIAuth2ServiceTokenInterface,
          parentID,
        )
        : await getWorkoutForService(
          serviceName,
          queueItem as SuuntoAppWorkoutQueueItemInterface | GarminAPIActivityQueueItemInterface,
          serviceToken as SuuntoAPIAuth2ServiceTokenInterface,
        );

      const normalizedPayload = normalizeDownloadedFitPayload(downloadedPayload);

      if (normalizedPayload.normalizedFromMultipart) {
        const downloadedSize = typeof downloadedPayload?.length === 'number' ? downloadedPayload.length : downloadedPayload?.byteLength;
        logger.warn(`[Queue] Unwrapped multipart payload for ${queueItem.id} (offset=${normalizedPayload.fitOffset}, size=${downloadedSize || normalizedPayload.data.length} -> ${normalizedPayload.data.length})`);
      }

      result = normalizedPayload.data;
      downloadedFit = downloadedPayload;
      logger.info(`Downloaded FIT file for ${queueItem.id}`);
    } catch (e: any) {
      logger.info('Ending timer: DownloadFit');

      if (serviceName === ServiceNames.COROSAPI) {
        if (e instanceof PermanentCOROSFITDetailError) {
          return moveToDeadLetterQueue(queueItem, e, bulkWriter, 'COROS_FIT_DETAIL_REJECTED');
        }

        if (e instanceof PermanentCOROSFITDownloadError) {
          return moveToDeadLetterQueue(queueItem, e, bulkWriter, 'COROS_FIT_DOWNLOAD_REJECTED');
        }

        if (isTokenRefreshSkippedForDeletedUserError(e)) {
          sawUserDeletionSkip = true;
          continue;
        }

        if (e instanceof COROSFITDetailAuthError) {
          logger.warn(`COROS FIT detail authorization failed for ${queueItem.id}; refreshing the provider token once.`);

          try {
            serviceToken = await getTokenData(tokenQueryDocumentSnapshot, serviceName, true);
            await getActiveCOROSTokenSnapshot(
              parentID,
              (queueItem as COROSAPIWorkoutQueueItemInterface).openId,
            );

            const downloadedPayload = await downloadCOROSWorkoutWithRecovery(
              queueItem as COROSAPIWorkoutQueueItemInterface,
              serviceToken as COROSAPIAuth2ServiceTokenInterface,
              parentID,
              true,
            );

            result = normalizeDownloadedFitPayload(downloadedPayload).data;
            downloadedFit = downloadedPayload;
          } catch (retryError: unknown) {
            if (retryError instanceof TokenRefreshInProgressError) {
              tokenRefreshContentionFirebaseUserID ??= parentID;
              continue;
            }

            if (isTokenUseSkippedForPendingDisconnectError(retryError)) {
              sawPendingDisconnectSkip = true;
              pendingDisconnectFirebaseUserID = parentID;
              continue;
            }

            if (isTokenRefreshSkippedForDeletedUserError(retryError)) {
              sawUserDeletionSkip = true;
              continue;
            }

            if (retryError instanceof PermanentCOROSFITDetailError) {
              return moveToDeadLetterQueue(queueItem, retryError, bulkWriter, 'COROS_FIT_DETAIL_REJECTED');
            }

            if (retryError instanceof PermanentCOROSFITDownloadError) {
              return moveToDeadLetterQueue(queueItem, retryError, bulkWriter, 'COROS_FIT_DOWNLOAD_REJECTED');
            }

            if (retryError instanceof COROSFITDetailAuthError) {
              return moveToDeadLetterQueue(queueItem, retryError, bulkWriter, 'COROS_FIT_DETAIL_AUTH_REQUIRED');
            }

            const retryCode = `${(retryError as { code?: unknown } | null)?.code || ''}`.replace(/^functions\//, '');

            if (retryCode === 'unauthenticated' || retryCode === 'failed-precondition') {
              sawInactiveProviderAccount = true;
              continue;
            }

            if (retryError instanceof TerminalServiceAuthError) {
              terminalAuthError = selectPreferredTerminalAuthError(terminalAuthError, retryError);
              continue;
            }

            lastError = new RetryableCOROSFITDetailError();
            sawRetryableFailure = true;
            logger.warn(`COROS FIT detail recovery still failed for ${queueItem.id} after one token refresh.`, {
              errorName: retryError instanceof Error ? retryError.name : typeof retryError,
            });
            continue;
          }
        } else {
          lastError = e instanceof RetryableCOROSFITDetailError
            ? e
            : new RetryableCOROSFITDetailError();
          sawRetryableFailure = true;
          logger.warn(`COROS FIT download or detail recovery failed retryably for ${queueItem.id}.`, {
            errorName: e instanceof Error ? e.name : typeof e,
            statusCode: getCOROSFITDownloadStatusCode(e),
          });
          continue;
        }
      } else if (e instanceof PermanentCOROSFITDownloadError) {
        return moveToDeadLetterQueue(queueItem, e, bulkWriter, 'COROS_FIT_DOWNLOAD_REJECTED');
      } else if (serviceName === ServiceNames.SuuntoApp && e instanceof ResponseBodyTooLargeError) {
        return moveToDeadLetterQueue(queueItem,
          new Error('Suunto FIT response exceeded the 128 MiB download limit.'),
          bulkWriter, SUUNTO_FIT_DOWNLOAD_TOO_LARGE_CONTEXT);
      } else if (e instanceof RetryableSuuntoFITPayloadError) {
        logger.warn('Suunto FIT response was incomplete and will be retried.', {
          queueItemId: queueItem.id,
          workoutID: (queueItem as SuuntoAppWorkoutQueueItemInterface).workoutID,
          reason: e.reason,
          responseBytes: e.byteLength,
          contentTypeCategory: e.contentTypeCategory,
        });
        lastError = e;
        retryableSuuntoFITPayloadError = e;
        sawRetryableFailure = true;
        continue;
      } else if (e.statusCode === 401 || (serviceName === ServiceNames.SuuntoApp && e.statusCode === 403)) {
        logger.warn('Workout download authorization rejected; refreshing the same account token once.', {
          queueItemId: queueItem.id,
          serviceName,
          providerStatusCode: e.statusCode,
        });
        let refreshedDownloadStarted = false;

        try {
          // Force refresh token and save
          serviceToken = await getTokenData(tokenQueryDocumentSnapshot, serviceName, true);

          if (serviceName === ServiceNames.SuuntoApp
            && (serviceToken as SuuntoAPIAuth2ServiceTokenInterface).userName
              !== (queueItem as SuuntoAppWorkoutQueueItemInterface).userName) {
            sawInactiveProviderAccount = true;
            continue;
          }

          refreshedDownloadStarted = true;

          const downloadedPayload = await getWorkoutForService(
            serviceName,
            queueItem as SuuntoAppWorkoutQueueItemInterface | GarminAPIActivityQueueItemInterface,
            serviceToken as SuuntoAPIAuth2ServiceTokenInterface,
          );

          const normalizedPayload = normalizeDownloadedFitPayload(downloadedPayload);

          if (normalizedPayload.normalizedFromMultipart) {
            const downloadedSize = typeof downloadedPayload?.length === 'number' ? downloadedPayload.length : downloadedPayload?.byteLength;
            logger.warn(`[Queue] Unwrapped multipart payload for ${queueItem.id} (offset=${normalizedPayload.fitOffset}, size=${downloadedSize || normalizedPayload.data.length} -> ${normalizedPayload.data.length})`);
          }

          result = normalizedPayload.data;
          downloadedFit = downloadedPayload;
        } catch (retryError: any) {
          if (retryError instanceof TokenRefreshInProgressError) {
            tokenRefreshContentionFirebaseUserID ??= parentID;
            continue;
          }

          if (isTokenUseSkippedForPendingDisconnectError(retryError)) {
            sawPendingDisconnectSkip = true;
            pendingDisconnectFirebaseUserID = parentID;
            logger.info(`Deferring ${serviceName} queue item ${queueItem.id} because service disconnect started before the refreshed FIT download.`);
            continue;
          }

          if (retryError instanceof PermanentCOROSFITDownloadError) {
            return moveToDeadLetterQueue(queueItem, retryError, bulkWriter, 'COROS_FIT_DOWNLOAD_REJECTED');
          }

          if (isTokenRefreshSkippedForDeletedUserError(retryError)) {
            sawUserDeletionSkip = true;
            logger.warn(`Skipping ${serviceName} queue item ${queueItem.id} during forced refresh because user ${parentID} is missing or deletion is in progress.`);
            continue;
          }

          if (retryError instanceof TerminalServiceAuthError) {
            logger.warn(`Terminal auth failure during forced refresh for ${serviceName} token ${tokenQueryDocumentSnapshot.id} while processing ${queueItem.id}; trying any remaining matching tokens before DLQ.`);
            terminalAuthError = selectPreferredTerminalAuthError(terminalAuthError, retryError);
            continue;
          }

          if (serviceName === ServiceNames.SuuntoApp && retryError instanceof ResponseBodyTooLargeError) {
            return moveToDeadLetterQueue(queueItem,
              new Error('Suunto FIT response exceeded the 128 MiB download limit.'),
              bulkWriter, SUUNTO_FIT_DOWNLOAD_TOO_LARGE_CONTEXT);
          }

          if (retryError instanceof RetryableSuuntoFITPayloadError) {
            logger.warn('Suunto FIT response remained incomplete after token refresh and will be retried.', {
              queueItemId: queueItem.id,
              workoutID: (queueItem as SuuntoAppWorkoutQueueItemInterface).workoutID,
              reason: retryError.reason,
              responseBytes: retryError.byteLength,
              contentTypeCategory: retryError.contentTypeCategory,
            });
            lastError = retryError;
            retryableSuuntoFITPayloadError = retryError;
            sawRetryableFailure = true;
            continue;
          }

          if (refreshedDownloadStarted && serviceName === ServiceNames.SuuntoApp && retryError.statusCode === 403) {
            suuntoAccessDeniedError = new Error('Suunto workout access denied after token refresh (HTTP 403).');
            logger.warn('Suunto workout access remains denied after one token refresh.', {
              queueItemId: queueItem.id,
              providerStatusCode: 403,
            });
            continue;
          }

          lastError = retryError instanceof Error ? retryError : new Error(`${retryError}`);
          sawRetryableFailure = true;
          logger.error(new Error(`Could not get workout for ${queueItem.id} even after force refresh: ${retryError.message}`));
          // Continue to next token
          continue;
        }

      } else if (e.statusCode === 500) {
        logger.warn(`Partner service internal error (500) for ${queueItem.id}, will retry soon.`);
        retryIncrement = 1;
        lastError = e;
        sawRetryableFailure = true;
        continue;
      } else if (e.statusCode === 502) {
        logger.warn(`Partner service unavailable (502) for ${queueItem.id}, will retry soon.`);
        retryIncrement = 1;
        lastError = e;
        sawRetryableFailure = true;
        continue;
      } else {
        logger.error(new Error(`Could not get workout for ${queueItem.id}. Trying to refresh token and update retry count from ${queueItem.retryCount} to ${queueItem.retryCount + 1} -> ${e.message}`));
        lastError = e instanceof Error ? e : new Error(`${e}`);
        sawRetryableFailure = true;
        continue;
      }

    }

    if (!result) {
      logger.error(new Error(`No FIT payload downloaded for ${queueItem.id}; skipping token.`));
      sawRetryableFailure = true;
      continue;
    }

    logger.info('Ending timer: DownloadFit');
    logger.info(`File size: ${result.byteLength || result.length} bytes for queue item ${queueItem.id}`);
    const conflictSource: ProviderWorkoutConflictSource = { bytes: downloadedFit ?? result, format: 'fit' };
    let reservationRequest: ProviderImportEventIDRequest | undefined;
    let reservedEventID: string | undefined;

    try {
      logger.info('Starting timer: CreateEvent');
      const event = await EventImporterFIT.getFromArrayBuffer(toArrayBuffer(result), createParsingOptions());
      logger.info('Ending timer: CreateEvent');
      event.name = event.startDate.toJSON(); // @todo improve
      logger.info(`Created Event from FIT file of ${queueItem.id}`);
      logger.info('Starting timer: InsertEvent');

      if (await shouldSkipQueueWorkForDeletedUser(parentID, serviceName, queueItem.id, 'before_event_write')) {
        sawUserDeletionSkip = true;
        continue;
      }

      if (serviceName === ServiceNames.COROSAPI) {
        try {
          await getActiveCOROSTokenSnapshot(
            parentID,
            (queueItem as COROSAPIWorkoutQueueItemInterface).openId,
          );
        } catch (error) {
          if (isTokenUseSkippedForPendingDisconnectError(error)) {
            sawPendingDisconnectSkip = true;
            pendingDisconnectFirebaseUserID = parentID;
            logger.info(`Deferring COROS queue item ${queueItem.id} because service disconnect started before event persistence.`);
            continue;
          }

          const code = `${(error as { code?: unknown } | null)?.code || ''}`.replace(/^functions\//, '');

          if (code === 'unauthenticated' || code === 'failed-precondition') {
            sawInactiveProviderAccount = true;
            logger.info(`Skipping COROS queue item ${queueItem.id} because its account changed before event persistence.`);
            continue;
          }

          throw error;
        }
      }

      if (await isActivitySyncOutboundEcho({
        userID: parentID,
        sourceServiceName: serviceName,
        fileBuffer: Buffer.from(result),
      })) {
        logger.info('[ActivitySync] Skipped an inbound provider echo before event persistence.', {
          userID: parentID,
          sourceServiceName: serviceName,
          queueItemId: queueItem.id,
        });

        const echoCompletionData = {
          resultStatus: 'skipped',
          skippedReason: 'outbound_provider_echo',
        };

        if (serviceName === ServiceNames.COROSAPI && corosClaimState?.processingOwner) {
          const completionResult = await completeCOROSEventWriteRevision(
            queueItem as COROSAPIWorkoutQueueItemInterface,
            parentID,
            corosClaimState.processingOwner,
            echoCompletionData,
          );

          corosClaimState.processingOwner = null;

          return completionResult;
        }

        oneSuccess = true;
        processedAdditionalData = echoCompletionData;
        break;
      }

      if (serviceName === ServiceNames.COROSAPI && !corosClaimState?.processingOwner) {
        const claimResult = await claimCOROSRevisionForProcessing(
          queueItem as COROSAPIWorkoutQueueItemInterface,
          parentID,
          corosClaimState!,
          bulkWriter,
        );

        if (claimResult) return claimResult;
      }

      switch (serviceName) {
        default:
          throw new Error('Not Implemented');
        case ServiceNames.COROSAPI: {
          const corosWorkoutQueueItem = queueItem as COROSAPIWorkoutQueueItemInterface;
          const corosMetaData = new COROSEventMetaData(corosWorkoutQueueItem, new Date());

          const hasStableComponentIdentity = typeof corosWorkoutQueueItem.componentKey === 'string'
            && corosWorkoutQueueItem.componentKey.length > 0;

          reservationRequest = {
            coordinateCrossProviderCopies: true,
            userID: parentID,
            startDate: event.startDate,
            serviceName: ServiceNames.COROSAPI,
            providerEventID: corosWorkoutQueueItem.workoutID,
            providerEventIDField: 'serviceWorkoutID',
            providerEventSecondaryID: hasStableComponentIdentity
              ? corosWorkoutQueueItem.componentKey
              : corosWorkoutQueueItem.FITFileURI,
            providerEventSecondaryIDField: hasStableComponentIdentity
              ? 'serviceWorkoutComponentKey'
              : 'serviceFITFileURI',
            ...(hasStableComponentIdentity && corosWorkoutQueueItem.FITFileURI
              ? {
                legacyProviderEventSecondaryIdentities: [{
                  field: 'serviceFITFileURI',
                  value: corosWorkoutQueueItem.FITFileURI,
                }],
                ...(corosWorkoutQueueItem.componentKey === 'root'
                  ? { allowLegacySecondaryFieldPresenceMatch: true }
                  : {}),
              }
              : {}),
          };
          const deterministicID = await resolveProviderImportEventID(reservationRequest);
          reservedEventID = deterministicID;

          const setEventResult = await setEvent(parentID, deterministicID, event, corosMetaData,
            { data: result, extension: 'fit', startDate: event.startDate }, bulkWriter, usageCache, pendingWrites,
            { identityConflictSource: conflictSource });

          if (!bulkWriter) await notifyNewActivityAfterPersistence(parentID, ServiceNames.COROSAPI, corosWorkoutQueueItem,
            setEventResult, event.startDate, event.endDate, tokenQueryDocumentSnapshot.data().dateCreated);

          if (corosWorkoutQueueItem.planWorkoutId) {
            await retainCOROSTrainingCompletion(
              admin.firestore(),
              parentID,
              deterministicID,
              corosWorkoutQueueItem.openId,
              tokenQueryDocumentSnapshot.id,
              typeof tokenQueryDocumentSnapshot.data().tokenCredentialGeneration === 'string'
                ? tokenQueryDocumentSnapshot.data().tokenCredentialGeneration
                : null,
              corosWorkoutQueueItem.planWorkoutId,
              corosWorkoutQueueItem.componentKey,
              fitActivityReferencesFromEvent(event),
            );
          }

          if (!bulkWriter) {
            const skippedAfterDeletionStarted = await enqueueActivitySyncAfterEventPersistence({
              userID: parentID,
              eventID: deterministicID,
              sourceServiceName: ServiceNames.COROSAPI,
              sourceActivityID: corosWorkoutQueueItem.workoutID,
              fromHistory: corosWorkoutQueueItem.fromHistory === true,
              setEventResult,
              sourceFileData: Buffer.from(result),
            });

            if (skippedAfterDeletionStarted) {
              await releaseCOROSRevisionClaimIfHeld(corosWorkoutQueueItem, corosClaimState!);

              return markWorkoutQueueItemSkippedForDeletedUser(queueItem, bulkWriter);
            }
          }

          if (!corosClaimState?.processingOwner) {
            throw new Error(`COROS queue item ${queueItem.id} reached event completion without a revision claim.`);
          }

          const completionResult = await completeCOROSEventWriteRevision(
            corosWorkoutQueueItem,
            parentID,
            corosClaimState.processingOwner,
          );

          corosClaimState.processingOwner = null;
          logger.info('Ending timer: InsertEvent');
          logger.info(`Created Event ${event.getID()} for ${queueItem.id} user id ${parentID} and token user ${serviceToken.openId || serviceToken.userName}`);
          logger.info(`Parsed item successfully for ${queueItem.id}`);

          return completionResult;
        }

        case ServiceNames.SuuntoApp: {
          const suuntoWorkoutQueueItem = queueItem as SuuntoAppWorkoutQueueItemInterface;
          const suuntoMetaData = new SuuntoAppEventMetaData(suuntoWorkoutQueueItem.workoutID, suuntoWorkoutQueueItem.userName, new Date());
          reservationRequest = {
            coordinateCrossProviderCopies: true,
            userID: parentID,
            startDate: event.startDate,
            serviceName: ServiceNames.SuuntoApp,
            providerEventID: suuntoWorkoutQueueItem.workoutID,
            providerEventIDField: 'serviceWorkoutID',
            providerAccountID: suuntoWorkoutQueueItem.userName,
          };
          let retainedDuplicateEventID: string | undefined;
          let deterministicID = await resolveProviderImportEventID(reservationRequest, id => { retainedDuplicateEventID = id; });
          reservedEventID = deterministicID;

          const authorize = authorizeIndependentRecording({ ...suuntoWorkoutQueueItem }, parentID,
            authorizeProviderConflictToken(parentID, ServiceNames.SuuntoApp, suuntoWorkoutQueueItem.userName, 'userName', tokenQueryDocumentSnapshot),
            current => current.userName === suuntoWorkoutQueueItem.userName && current.workoutID === suuntoWorkoutQueueItem.workoutID);

          const authorizeTarget = async (db: admin.firestore.Firestore, tx: admin.firestore.Transaction) => {
            await authorize(db, tx);
            await assertIndependentProviderReservationCurrent(db, tx, reservationRequest!, deterministicID);
          };

          const setEventResult = await setEvent(parentID, deterministicID, event, suuntoMetaData,
            { data: result, extension: 'fit', startDate: event.startDate }, bulkWriter, usageCache, pendingWrites,
            { identityConflictSource: conflictSource, ...(retainedDuplicateEventID && { retainedDuplicateEventID }),
              authorizeIndependentRecording: authorizeTarget, recoverIndependentRecording: async conflict => {
              deterministicID = await recoverIndependentProviderEventID({ ...reservationRequest!, assertWriteAuthorizationInTransaction: authorize }, conflict);
              reservedEventID = deterministicID;

              return { eventID: deterministicID, authorize: authorizeTarget };
            } });

          if (!bulkWriter) await notifyNewActivityAfterPersistence(parentID, ServiceNames.SuuntoApp, suuntoWorkoutQueueItem,
            setEventResult, event.startDate, event.endDate, tokenQueryDocumentSnapshot.data().dateCreated);
          await retainSuuntoGuideCompletions(admin.firestore(), parentID, deterministicID, suuntoWorkoutQueueItem.userName,
            String(tokenQueryDocumentSnapshot.data().tokenCredentialGeneration ?? ''), Buffer.from(result), config.suuntoapp.client_id,
            fitActivityReferencesFromEvent(event));

          if (!bulkWriter) {
            const skippedAfterDeletionStarted = await enqueueActivitySyncAfterEventPersistence({
              userID: parentID,
              eventID: deterministicID,
              sourceServiceName: ServiceNames.SuuntoApp,
              sourceActivityID: suuntoWorkoutQueueItem.workoutID,
              fromHistory: suuntoWorkoutQueueItem.fromHistory === true,
              setEventResult,
              sourceFileData: Buffer.from(result),
            });

            if (skippedAfterDeletionStarted) {
              return markWorkoutQueueItemSkippedForDeletedUser(queueItem, bulkWriter);
            }
          }
        }
      }

      logger.info('Ending timer: InsertEvent');
      logger.info(`Created Event ${event.getID()} for ${queueItem.id} user id ${parentID} and token user ${serviceToken.openId || serviceToken.userName}`);
      logger.info(`Parsed item successfully for ${queueItem.id}`);
      oneSuccess = true;
      break;
    } catch (e: any) {
      if (e instanceof ProviderImportDuplicateError) {
        logger.info('Skipping a verified cross-provider recording of an existing activity.', {
          serviceName, queueItemId: queueItem.id, eventID: e.eventID,
        });
        const completionData = { resultStatus: 'skipped', skippedReason: 'cross_provider_duplicate', duplicateEventID: e.eventID };
        const request = reservationRequest;
        const reserved = reservedEventID;

        const settle = request && reserved && (serviceName === ServiceNames.SuuntoApp || reserved !== e.eventID) ? async (tx: admin.firestore.Transaction) => {
          const coros = serviceName === ServiceNames.COROSAPI;
          // SAFETY: this worker only reaches the COROS or Suunto recording branches.
          const providerUserID = coros ? (queueItem as COROSAPIWorkoutQueueItemInterface).openId : (queueItem as SuuntoAppWorkoutQueueItemInterface).userName;
          const authorize = authorizeProviderConflictToken(parentID, serviceName, providerUserID, coros ? 'openId' : 'userName', tokenQueryDocumentSnapshot);

          if (!(await authorize(tx))) throw new ProviderImportInProgressError();
          await settleProviderImportDuplicateInTransaction(admin.firestore(), tx, request, reserved, e);
        } : undefined;

        if (serviceName === ServiceNames.COROSAPI) {
          if (!corosClaimState?.processingOwner) throw new Error('COROS duplicate completion requires its revision claim.');

          const result = await completeCOROSEventWriteRevision(queueItem as COROSAPIWorkoutQueueItemInterface,
            parentID, corosClaimState.processingOwner, completionData, ...(settle ? [settle] : []));

          corosClaimState.processingOwner = null;

          return result;
        }

        if (settle) {
          // SAFETY: this branch handles the Suunto queue after the COROS-specific completion above.
          const suunto = queueItem as SuuntoAppWorkoutQueueItemInterface;

          return updateToProcessed(queueItem, bulkWriter, completionData, {
            userID: parentID,
            isCurrent: current => current.userName === suunto.userName && current.workoutID === suunto.workoutID,
            beforeComplete: settle,
          });
        }

        oneSuccess = true;
        processedAdditionalData = completionData;
        break;
      }

      if (e instanceof ProviderImportInProgressError) {
        lastError = e;
        sawRetryableFailure = true;
        continue;
      }

      if (isActivityIdentityConflict(e)) {
        sourceIdentityConflict = e;
        const coros = serviceName === ServiceNames.COROSAPI;
        identityConflictReview = createProviderConflictReview(e, conflictSource, queueItem, parentID,
          authorizeProviderConflictToken(parentID, serviceName,
            coros ? (queueItem as COROSAPIWorkoutQueueItemInterface).openId : (queueItem as SuuntoAppWorkoutQueueItemInterface).userName,
            coros ? 'openId' : 'userName', tokenQueryDocumentSnapshot));
        continue; // A legacy shared-provider row can still have another usable token.
      }

      // @todo should delete event  or separate catch
      logger.error(e);

      if (isEventWriteSkippedForDeletedUserError(e)) {
        sawUserDeletionSkip = true;
        logger.warn(`Skipping ${serviceName} queue item ${queueItem.id} because event write detected user ${e.userID} is missing or deletion is in progress.`);
        continue;
      } else if (e instanceof UsageLimitExceededError) {
        logger.error(new Error(`Usage limit exceeded for ${queueItem.id}. Aborting retries. ${e.message}`));
        retryIncrement = 20;
        lastError = e;
        sawRetryableFailure = true;
        break; // Stop checking other tokens if usage limit exceeded
      } else if (e instanceof UserNotFoundError) {
        logger.error(new Error(`User for queue item ${queueItem.id} not found. Aborting retries. ${e.message}`));

        return moveToDeadLetterQueue(queueItem, e, bulkWriter, 'USER_NOT_FOUND');
      } else if (
        (e as any).code === 'EVENT_EMPTY_ERROR'
        && serviceName === ServiceNames.SuuntoApp
        && result
        && isSuspiciouslySmallSuuntoFIT(result.length)
      ) {
        const retryableError = createSessionlessSuuntoFITError(result.length);
        logger.warn('Suspiciously small Suunto FIT contained no activity session and will be downloaded again.', {
          queueItemId: queueItem.id,
          workoutID: (queueItem as SuuntoAppWorkoutQueueItemInterface).workoutID,
          responseBytes: result.length,
        });
        lastError = retryableError;
        retryableSuuntoFITPayloadError = retryableError;
        sawRetryableFailure = true;
        continue;
      } else if ((e as any).code === 'EVENT_EMPTY_ERROR') {
        const payloadInspection = result ? inspectFitPayload(result) : null;
        logger.error(`FIT file for ${queueItem.id} contains no activities. Aborting retries.`, {
          queueItemId: queueItem.id,
          serviceName,
          responseBytes: result?.length || 0,
          fitEnvelopeReason: payloadInspection?.reason || 'unavailable',
          fitHeaderSize: payloadInspection?.headerSize ?? null,
          fitDeclaredDataSize: payloadInspection?.declaredDataSize ?? null,
        });

        return moveToDeadLetterQueue(queueItem, e, bulkWriter, 'EVENT_EMPTY_ERROR');
      }

      // Attempt to upload debug file
      if (result) {
        await uploadDebugFile(result, 'fit', queueItem.id, serviceName, parentID);
      }

      logger.error(new Error(`Could not save event for ${queueItem.id} trying to update retry count from ${queueItem.retryCount} and token user ${serviceToken.openId || serviceToken.userName} to ${queueItem.retryCount + 1} due to ${e.message}`));
      lastError = e instanceof Error ? e : new Error(`${e}`);
      sawRetryableFailure = true;
      continue;
    }
  }

  if (oneSuccess) {
    // If we made it here, the workout was processed successfully for at least one token.
    // We can stop and mark as processed.
    return updateToProcessed(queueItem, bulkWriter, processedAdditionalData);
  }

  // Refresh-lease contention means a usable credential is being rotated by a
  // different worker. It outranks terminal/inactive sibling tokens on legacy
  // shared-provider rows, but not an unrelated retryable provider failure.
  if (tokenRefreshContentionFirebaseUserID && !sawRetryableFailure) {
    const contentionUserID = tokenRefreshContentionFirebaseUserID;

    return deferWorkoutQueueItemForTokenRefreshContention({
      serviceName,
      queueItem,
      userID: contentionUserID,
      phase: `workout_queue_token_refresh_contention:${serviceName}`,
      logPrefix: 'WorkoutQueue',
      isCurrent: currentQueueItem => isCurrentWorkoutQueueItemForTokenRefreshContention(
        queueItem,
        serviceName,
        contentionUserID,
        currentQueueItem,
      ),
      taskRecoveryGeneration,
    });
  }

  if (sawPendingDisconnectSkip && !sawRetryableFailure) {
    logger.warn(`Deferring ${serviceName} queue item ${queueItem.id} because at least one matching token is pending disconnect and no token succeeded.`);

    return deferWorkoutQueueItemForPendingDisconnect(
      queueItem,
      pendingDisconnectFirebaseUserID!,
      serviceName,
      bulkWriter,
    );
  }

  if (sourceIdentityConflict && !sawRetryableFailure) {
    if (identityConflictReview) {
      const isCurrentPayload = (current: Record<string, unknown>) => {
        if (serviceName === ServiceNames.SuuntoApp) {
          const item = queueItem as SuuntoAppWorkoutQueueItemInterface;

          return current.userName === item.userName && current.workoutID === item.workoutID;
        }

        const item = queueItem as COROSAPIWorkoutQueueItemInterface;
        const lease = getActiveRevisionProcessingLease(current);

        const sameComponent = !!lease && lease.processingOwner === corosClaimState?.processingOwner
          && lease.processingRevision === getCOROSQueueRevisionIdentity(item)
          && current.openId === item.openId && current.workoutID === item.workoutID
          && current.componentKey === item.componentKey && current.componentIndex === item.componentIndex;

        if (sameComponent && current.FITFileURI !== item.FITFileURI) {
          throw new Error('COROS queue payload changed during identity review.');
        }

        return sameComponent;
      };

      return moveToDeadLetterQueue(queueItem, sourceIdentityConflict, bulkWriter, 'ACTIVITY_IDENTITY_CONFLICT',
        identityConflictReview, isCurrentPayload);
    }

    return moveToDeadLetterQueue(queueItem, sourceIdentityConflict, bulkWriter, 'ACTIVITY_IDENTITY_CONFLICT');
  }

  if (terminalAuthError && !sawRetryableFailure) {
    logger.warn(`At least one matching ${serviceName} token for ${queueItem.id} failed with terminal auth and none succeeded; moving queue item to DLQ with ${terminalAuthError.dlqContext}`);

    return moveToDeadLetterQueue(queueItem, terminalAuthError, bulkWriter, terminalAuthError.dlqContext);
  }

  if (terminalAuthError) {
    logger.warn(`At least one matching ${serviceName} token for ${queueItem.id} failed with terminal auth, but another matching token only failed retryably. Keeping the queue item retryable.`);
  }

  if (suuntoAccessDeniedError && !sawRetryableFailure) {
    return moveToDeadLetterQueue(queueItem, suuntoAccessDeniedError, bulkWriter, 'SUUNTO_WORKOUT_ACCESS_DENIED');
  }

  if (sawUserDeletionSkip && !sawRetryableFailure) {
    logger.warn(`Skipping ${serviceName} queue item ${queueItem.id} without retry because every usable token owner is missing or deletion is in progress.`);

    return markWorkoutQueueItemSkippedForDeletedUser(queueItem, bulkWriter);
  }

  if (sawInactiveProviderAccount && !sawRetryableFailure) {
    logger.info(`Skipping ${serviceName} queue item ${queueItem.id} without retry because it belongs to an inactive provider account.`);

    return markWorkoutQueueItemSkippedForInactiveProviderAccount(queueItem, bulkWriter);
  }

  // If we finished the loop without returning, it means every token attempt failed.
  const retryError = retryableSuuntoFITPayloadError || lastError;
  const effectiveRetryIncrement = retryableSuuntoFITPayloadError ? 1 : retryIncrement;
  logger.error(new Error(`Could not process ANY tokens for ${queueItem.id} after checking all ${tokenQueryDocuments.length} bound tokens. Last error: ${retryError.message}. Increasing retry count.`));

  return increaseRetryCountForQueueItem(
    queueItem,
    retryError,
    effectiveRetryIncrement,
    bulkWriter,
    retryableSuuntoFITPayloadError
      ? SUUNTO_FIT_RETRY_EXHAUSTED_CONTEXT
      : undefined,
  );
}

function isCurrentWorkoutQueueItemForTokenRefreshContention(
  queueItem: ProviderWorkoutQueueItem,
  serviceName: ServiceNames,
  firebaseUserID: string,
  currentQueueItem: Record<string, unknown>,
): boolean {
  if (currentQueueItem.processed === true) return false;

  if (typeof currentQueueItem.firebaseUserID === 'string'
    && currentQueueItem.firebaseUserID !== firebaseUserID) return false;

  if (currentQueueItem.dispatchedToCloudTask !== queueItem.dispatchedToCloudTask) return false;

  if (serviceName === ServiceNames.COROSAPI) {
    return workoutQueueGenerationMatches(queueItem, currentQueueItem);
  }

  return currentQueueItem.dateCreated === queueItem.dateCreated;
}

function isFirestoreAlreadyExistsError(error: unknown): boolean {
  const code = (error as any)?.code;
  const message = `${(error as any)?.message || ''}`;

  return code === 6 || code === 'already-exists' || code === 'ALREADY_EXISTS' || message.includes('ALREADY_EXISTS');
}

function isFirestoreNotFoundError(error: unknown): boolean {
  const code = (error as any)?.code;
  const message = `${(error as any)?.message || ''}`;

  return code === 5 || code === 'not-found' || code === 'NOT_FOUND' || message.includes('NOT_FOUND') || message.includes('No document to update');
}

function workoutQueueDispatchRecoveryGeneration(queueItem: { dispatchRecoveryGeneration?: unknown } | null | undefined): number {
  return typeof queueItem?.dispatchRecoveryGeneration === 'number' && Number.isFinite(queueItem.dispatchRecoveryGeneration)
    ? Math.max(0, Math.floor(queueItem.dispatchRecoveryGeneration))
    : 0;
}

function workoutQueueGenerationMatches(
  attemptedQueueItem: Pick<QueueItemInterface, 'queueRevision' | 'dateCreated'>,
  currentQueueItem: Record<string, unknown>,
): boolean {
  return hasMatchingQueueRevision({
    currentQueueItem,
    attemptedQueueItem,
    legacyIdentityMatches: currentQueueItem.dateCreated === attemptedQueueItem.dateCreated,
  });
}

async function advanceWorkoutQueueDispatchRecoveryGeneration(
  queueItemDocument: admin.firestore.DocumentReference,
  queueItem: QueueItemInterface,
  serviceName: ServiceNames,
  firebaseUserID: string,
): Promise<QueueItemInterface | null> {
  const attemptedGeneration = workoutQueueDispatchRecoveryGeneration(queueItem);

  try {
    const result = await admin.firestore().runTransaction(async (transaction) => {
      let deletionGuard;

      try {
        deletionGuard = await getUserDeletionGuardStateInTransaction(admin.firestore(), transaction, firebaseUserID);
      } catch (error) {
        throw new UserDeletionGuardReadError(firebaseUserID, `workout_queue_dispatch_recovery_generation:${serviceName}`, error);
      }

      if (deletionGuard.shouldSkip) {
        return { status: 'skipped_deleted_user' as const };
      }

      const queueItemSnapshot = await transaction.get(queueItemDocument);

      if (!queueItemSnapshot.exists) {
        return { status: 'not_current' as const };
      }

      const currentQueueItem = queueItemSnapshot.data() as Partial<QueueItemInterface>;

      // A reserved old task name cannot authorize a replacement. Garmin's
      // legacy callbacks can now be replaced by explicit manual restoration.
      if ((currentQueueItem as { processed?: unknown }).processed === true
        || ((serviceName === ServiceNames.COROSAPI || serviceName === ServiceNames.GarminAPI || normalizeQueueRevision(queueItem.queueRevision) !== null)
          && !workoutQueueGenerationMatches(queueItem, currentQueueItem as Record<string, unknown>))
        || currentQueueItem.dispatchedToCloudTask !== null && currentQueueItem.dispatchedToCloudTask !== undefined) {
        return { status: 'not_current' as const };
      }

      const currentGeneration = workoutQueueDispatchRecoveryGeneration(currentQueueItem);

      if (currentGeneration > attemptedGeneration) {
        return {
          status: 'advanced' as const,
          queueItem: Object.assign({}, queueItem, currentQueueItem, { id: queueItem.id }) as QueueItemInterface,
        };
      }

      const nextGeneration = Math.max(currentGeneration, attemptedGeneration) + 1;
      transaction.update(queueItemDocument, { dispatchRecoveryGeneration: nextGeneration });

      return {
        status: 'advanced' as const,
        queueItem: Object.assign({}, queueItem, currentQueueItem, {
          id: queueItem.id,
          dispatchRecoveryGeneration: nextGeneration,
        }) as QueueItemInterface,
      };
    });

    if (result.status === 'skipped_deleted_user') {
      await deleteWorkoutQueueDocBeforeDispatch(
        queueItemDocument,
        queueItem.id,
        serviceName,
        `Firebase user ${firebaseUserID} is missing or deletion is in progress before dispatch recovery generation advance`,
      );

      return null;
    }

    if (result.status === 'not_current') {
      return null;
    }

    return result.queueItem;
  } catch (error) {
    if (!isFirestoreNotFoundError(error)) {
      throw error;
    }

    if (await wasQueueItemMovedToFailedJobs(queueItem.id, serviceName)) {
      logger.info(`Queue item ${queueItem.id} for ${serviceName} was already moved to failed_jobs before dispatch recovery generation update.`);

      return null;
    }

    throw error;
  }
}

async function wasQueueItemMovedToFailedJobs(
  queueItemId: string,
  serviceName: ServiceNames,
): Promise<boolean> {
  const failedJobSnapshot = await admin.firestore().collection('failed_jobs').doc(queueItemId).get();
  const failedJob = failedJobSnapshot.exists ? failedJobSnapshot.data() as { originalCollection?: unknown } : null;
  const originalCollection = typeof failedJob?.originalCollection === 'string' ? failedJob.originalCollection : null;

  return originalCollection === getServiceWorkoutQueueName(serviceName);
}

async function markWorkoutQueueItemDispatched(
  queueItemDocument: admin.firestore.DocumentReference,
  queueItemId: string,
  serviceName: ServiceNames,
  firebaseUserID: string,
  queueItem?: QueueItemInterface,
): Promise<boolean> {
  try {
    const isCurrent = queueItem
      ? createWorkoutQueueDispatchCurrentGuard(queueItem, serviceName)
      : undefined;

    const result = await markQueueItemDispatchedIfUserActive({
      queueItemDocument,
      queueItemId,
      userID: firebaseUserID,
      phase: `workout_queue_dispatch_marker:${serviceName}`,
      dispatchedAtMs: Date.now(),
      logPrefix: 'WorkoutQueue',
      isCurrent,
    });

    return result === QueueDispatchMarkerResult.Marked;
  } catch (error) {
    if (!isFirestoreNotFoundError(error)) {
      throw error;
    }

    if (await wasQueueItemMovedToFailedJobs(queueItemId, serviceName)) {
      logger.info(`Queue item ${queueItemId} for ${serviceName} was already moved to failed_jobs before dispatch timestamp update.`);

      return true;
    }

    throw error;
  }
}

async function markWorkoutQueueItemDispatchedAfterTaskEnqueue(
  queueItemDocument: admin.firestore.DocumentReference,
  queueItemId: string,
  serviceName: ServiceNames,
  firebaseUserID: string,
  queueItem?: QueueItemInterface,
): Promise<boolean> {
  return markWorkoutTaskDispatchedWithRetry({
    serviceName,
    queueItemId,
    markDispatched: () => markWorkoutQueueItemDispatched(
      queueItemDocument,
      queueItemId,
      serviceName,
      firebaseUserID,
      queueItem,
    ),
  });
}

function createWahooQueueRevisionCurrentGuard(
  queueItem: QueueItemInterface,
): (currentQueueItem: Record<string, unknown>) => boolean {
  const wahooQueueItem = queueItem as Partial<WahooAPIWorkoutQueueItemInterface>;

  return (currentQueueItem) => currentQueueItem.processed !== true
    && currentQueueItem.dispatchedToCloudTask === null
    && currentQueueItem.workoutSummaryID === wahooQueueItem.workoutSummaryID
    && currentQueueItem.summaryUpdatedAt === wahooQueueItem.summaryUpdatedAt;
}

function createWorkoutQueueDispatchCurrentGuard(
  queueItem: QueueItemInterface,
  serviceName: ServiceNames,
): ((currentQueueItem: Record<string, unknown>) => boolean) | undefined {
  if (serviceName === ServiceNames.WahooAPI) {
    return createWahooQueueRevisionCurrentGuard(queueItem);
  }

  const hasQueueRevision = normalizeQueueRevision(queueItem.queueRevision) !== null;

  if (!hasQueueRevision && serviceName !== ServiceNames.COROSAPI && serviceName !== ServiceNames.GarminAPI) {
    return undefined;
  }

  return currentQueueItem => currentQueueItem.processed !== true
    && currentQueueItem.dispatchedToCloudTask === null
    && workoutQueueGenerationMatches(queueItem, currentQueueItem);
}

async function backfillWorkoutQueueFirebaseUserID(
  queueItemDocument: admin.firestore.DocumentReference,
  queueItemId: string,
  serviceName: ServiceNames,
  firebaseUserID: string,
): Promise<WorkoutQueueGuardedUpdateResult> {
  try {
    const result = await updateQueueItemIfUserActive({
      queueItemDocument,
      queueItemId,
      userID: firebaseUserID,
      phase: `workout_queue_duplicate_uid_backfill:${serviceName}`,
      updateData: { firebaseUserID },
      logPrefix: 'WorkoutQueue',
      actionDescription: 'duplicate Firebase uid backfill',
    });

    return result === QueueItemUserGuardedUpdateResult.Updated
      ? WorkoutQueueGuardedUpdateResult.Updated
      : WorkoutQueueGuardedUpdateResult.SkippedDeletedUser;
  } catch (error) {
    if (!isFirestoreNotFoundError(error)) {
      throw error;
    }

    if (await wasQueueItemMovedToFailedJobs(queueItemId, serviceName)) {
      logger.info(`Queue item ${queueItemId} for ${serviceName} was already moved to failed_jobs before duplicate uid backfill.`);

      return WorkoutQueueGuardedUpdateResult.AlreadyMovedToFailedJobs;
    }

    throw error;
  }
}

async function deleteWorkoutQueueDocBeforeDispatch(
  queueItemDocument: admin.firestore.DocumentReference,
  queueItemId: string,
  serviceName: ServiceNames,
  reason: string,
): Promise<void> {
  try {
    const tombstoneWritten = await markQueueItemDeletedForUserCleanup(
      getServiceWorkoutQueueName(serviceName),
      queueItemId,
      QUEUE_CLEANUP_TOMBSTONE_REASONS.UserDeletionGuard,
    );

    if (!tombstoneWritten) {
      logger.error(`Failed to write cleanup tombstone for ${serviceName} queue item ${queueItemId}; leaving item in place to avoid missing-doc Cloud Task retries.`);

      return;
    }

    await admin.firestore().recursiveDelete(queueItemDocument);
    logger.info(`Deleted ${serviceName} queue item ${queueItemId} before Cloud Task dispatch: ${reason}.`);
  } catch (error) {
    logger.error(`Failed to delete ${serviceName} queue item ${queueItemId} before dispatch after ${reason}`, error);
  }
}

async function assertWorkoutQueueCanDispatch(
  queueItemDocument: admin.firestore.DocumentReference,
  queueItem: ProviderWorkoutQueueItem,
  serviceName: ServiceNames,
  phase: string,
): Promise<WorkoutQueueDispatchContext> {
  const providerUserID = getProviderUserIDForQueueItem(serviceName, queueItem)?.value.trim() || 'unknown';
  let firebaseUserID: string | null | undefined = (queueItem as QueueItemInterface).firebaseUserID;

  if (!firebaseUserID) {
    if (providerUserID === 'unknown') {
      logger.warn(`Skipping ${serviceName} queue item ${queueItem.id} dispatch because it has neither firebaseUserID nor provider user id.`);
      await deleteWorkoutQueueDocBeforeDispatch(
        queueItemDocument,
        queueItem.id,
        serviceName,
        'missing firebaseUserID and provider user id',
      );
      throw new ProviderQueueUserNotConnectedError(serviceName, providerUserID, queueItem.id);
    }

    try {
      firebaseUserID = await resolveFirebaseUserIDForQueueItem(serviceName, queueItem);
    } catch (error) {
      throw new UserDeletionGuardReadError(providerUserID, `${phase}:resolve_legacy_firebase_uid`, error);
    }

    if (!firebaseUserID) {
      logger.warn(`Skipping ${serviceName} queue item ${queueItem.id} dispatch because provider user ${providerUserID} no longer resolves to a local token.`);
      await deleteWorkoutQueueDocBeforeDispatch(
        queueItemDocument,
        queueItem.id,
        serviceName,
        `provider user ${providerUserID} no longer resolves to a local token`,
      );
      throw new ProviderQueueUserNotConnectedError(serviceName, providerUserID, queueItem.id);
    }
  }

  let deletionGuard;

  try {
    deletionGuard = await getUserDeletionGuardState(admin.firestore(), firebaseUserID);
  } catch (error) {
    throw new UserDeletionGuardReadError(firebaseUserID, phase, error);
  }

  if (!deletionGuard.shouldSkip) {
    return {
      firebaseUserID,
      providerUserID,
    };
  }

  logger.warn(`Skipping ${serviceName} queue item ${queueItem.id} dispatch because Firebase user ${firebaseUserID} is missing or deletion is in progress.`);
  await deleteWorkoutQueueDocBeforeDispatch(
    queueItemDocument,
    queueItem.id,
    serviceName,
    `Firebase user ${firebaseUserID} is missing or deletion is in progress`,
  );
  throw new ProviderQueueUserDeletedOrDeletingError(serviceName, firebaseUserID, providerUserID, queueItem.id);
}

function getDuplicateProviderWebhookRefreshData(
  serviceName: ServiceNames,
  queuePayload: SuuntoAppWorkoutQueueItemInterface | GarminAPIActivityQueueItemInterface | COROSAPIWorkoutQueueItemInterface,
  existingQueueItem: StoredWorkoutQueueItem,
): Record<string, unknown> {
  const refreshCandidates: Record<string, unknown> = {};

  switch (serviceName) {
    case ServiceNames.GarminAPI: {
      const garminQueuePayload = queuePayload as GarminAPIActivityQueueItemInterface;
      refreshCandidates.token = garminQueuePayload.token;
      refreshCandidates.callbackURL = garminQueuePayload.callbackURL;
      refreshCandidates.userAccessToken = garminQueuePayload.userAccessToken;
      refreshCandidates.activityFileType = garminQueuePayload.activityFileType;
      refreshCandidates.startTimeInSeconds = garminQueuePayload.startTimeInSeconds;
      break;
    }

    case ServiceNames.COROSAPI: {
      const corosQueuePayload = queuePayload as COROSAPIWorkoutQueueItemInterface;

      for (const field of [
        'FITFileURI',
        'mode',
        'subMode',
        'detailMode',
        'detailSubMode',
        'deviceName',
        'startTimezone',
        'endTimezone',
        'planWorkoutId',
        'componentIndex',
        'componentKey',
      ] as const) {
        refreshCandidates[field] = corosQueuePayload[field];
      }

      break;
    }

    default:
      return {};
  }

  return Object.fromEntries(Object.entries(refreshCandidates)
    .filter(([field, value]) => typeof value !== 'undefined' && (existingQueueItem as Record<string, unknown>)[field] !== value));
}

async function updateDuplicateProviderWebhookPayloadIfNeeded(
  queueItemDocument: admin.firestore.DocumentReference,
  queueItemId: string,
  serviceName: ServiceNames,
  firebaseUserID: string,
  updateData: Record<string, unknown>,
  expectedQueueItem?: Pick<QueueItemInterface, 'queueRevision' | 'dateCreated'>,
): Promise<WorkoutQueueGuardedUpdateResult> {
  if (!Object.keys(updateData).length) {
    return WorkoutQueueGuardedUpdateResult.Updated;
  }

  try {
    const result = await updateQueueItemIfUserActive({
      queueItemDocument,
      queueItemId,
      userID: firebaseUserID,
      phase: `workout_queue_duplicate_payload_refresh:${serviceName}`,
      updateData,
      logPrefix: 'WorkoutQueue',
      actionDescription: 'duplicate provider payload refresh',
      isCurrent: expectedQueueItem && (serviceName === ServiceNames.COROSAPI || serviceName === ServiceNames.GarminAPI)
        ? currentQueueItem => currentQueueItem.processed !== true
          && workoutQueueGenerationMatches(expectedQueueItem, currentQueueItem)
        : undefined,
    });

    if (result === QueueItemUserGuardedUpdateResult.Updated) return WorkoutQueueGuardedUpdateResult.Updated;

    if (result === QueueItemUserGuardedUpdateResult.NotCurrent) return WorkoutQueueGuardedUpdateResult.NotCurrent;

    return WorkoutQueueGuardedUpdateResult.SkippedDeletedUser;
  } catch (error) {
    if (!isFirestoreNotFoundError(error)) {
      throw error;
    }

    if (await wasQueueItemMovedToFailedJobs(queueItemId, serviceName)) {
      logger.info(`Queue item ${queueItemId} for ${serviceName} was already moved to failed_jobs before duplicate payload refresh.`);

      return WorkoutQueueGuardedUpdateResult.AlreadyMovedToFailedJobs;
    }

    throw error;
  }
}

function isWorkoutQueueItemDispatched(queueItem: { dispatchedToCloudTask?: unknown } | null | undefined): boolean {
  return queueItem?.dispatchedToCloudTask !== null && typeof queueItem?.dispatchedToCloudTask !== 'undefined';
}

async function handleDuplicateProviderWebhookQueueItem(
  queueItemDocument: admin.firestore.DocumentReference,
  queuePayload: SuuntoAppWorkoutQueueItemInterface | GarminAPIActivityQueueItemInterface | COROSAPIWorkoutQueueItemInterface,
  serviceName: ServiceNames,
  dispatchMode: WorkoutQueueDispatchMode,
): Promise<admin.firestore.DocumentReference> {
  const existingSnapshot = await queueItemDocument.get();
  const existingQueueItem = existingSnapshot.data() as (StoredWorkoutQueueItem | undefined);

  if (!existingSnapshot.exists || !existingQueueItem) {
    if (await wasQueueItemMovedToFailedJobs(queuePayload.id, serviceName)) {
      logger.info(`Queue item ${queuePayload.id} for ${serviceName} was already moved to failed_jobs before duplicate provider webhook lookup.`);

      return queueItemDocument;
    }

    throw new Error(`Queue item ${queuePayload.id} for ${serviceName} already existed during create but could not be read.`);
  }

  const providerUserID = getProviderUserIDForQueueItem(serviceName, queuePayload)?.value.trim() || 'unknown';

  if (existingQueueItem.processed === true) {
    logger.info('workout_queue_duplicate_processed_skipped', {
      serviceName,
      queueItemId: queuePayload.id,
      providerUserID,
    });

    return queueItemDocument;
  }

  const duplicateDispatchContext = await assertWorkoutQueueCanDispatch(
    queueItemDocument,
    queuePayload,
    serviceName,
    `workout_queue_duplicate_dispatch:${serviceName}`,
  );

  const firebaseUserID = queuePayload.firebaseUserID;

  if (firebaseUserID && existingQueueItem.firebaseUserID !== firebaseUserID) {
    const backfillFirebaseUserIDResult = await backfillWorkoutQueueFirebaseUserID(
      queueItemDocument,
      queuePayload.id,
      serviceName,
      firebaseUserID,
    );

    if (backfillFirebaseUserIDResult === WorkoutQueueGuardedUpdateResult.AlreadyMovedToFailedJobs) {
      return queueItemDocument;
    }

    if (backfillFirebaseUserIDResult === WorkoutQueueGuardedUpdateResult.SkippedDeletedUser) {
      throw new ProviderQueueUserDeletedOrDeletingError(
        serviceName,
        duplicateDispatchContext.firebaseUserID,
        duplicateDispatchContext.providerUserID,
        queuePayload.id,
      );
    }
  }

  const refreshData = getDuplicateProviderWebhookRefreshData(serviceName, queuePayload, existingQueueItem);

  const refreshResult = await updateDuplicateProviderWebhookPayloadIfNeeded(
    queueItemDocument,
    queuePayload.id,
    serviceName,
    duplicateDispatchContext.firebaseUserID,
    refreshData,
    typeof existingQueueItem.dateCreated === 'number'
      ? {
        dateCreated: existingQueueItem.dateCreated,
        ...(typeof existingQueueItem.queueRevision === 'string'
          ? { queueRevision: existingQueueItem.queueRevision }
          : {}),
      }
      : undefined,
  );

  if (refreshResult === WorkoutQueueGuardedUpdateResult.AlreadyMovedToFailedJobs) {
    return queueItemDocument;
  }

  if (refreshResult === WorkoutQueueGuardedUpdateResult.SkippedDeletedUser) {
    throw new ProviderQueueUserDeletedOrDeletingError(
      serviceName,
      duplicateDispatchContext.firebaseUserID,
      duplicateDispatchContext.providerUserID,
      queuePayload.id,
    );
  }

  if (refreshResult === WorkoutQueueGuardedUpdateResult.NotCurrent) {
    logger.info('Duplicate provider queue item changed revision during payload refresh; skipping stale dispatch.', {
      serviceName,
      queueItemId: queuePayload.id,
    });

    return queueItemDocument;
  }

  logger.info('workout_queue_duplicate_pending_refreshed', {
    serviceName,
    queueItemId: queuePayload.id,
    providerUserID,
    refreshedFields: Object.keys(refreshData),
    willDispatch: dispatchMode === 'immediate' && !isWorkoutQueueItemDispatched(existingQueueItem),
  });

  if (isWorkoutQueueItemDispatched(existingQueueItem)) {
    logger.info(`Duplicate ${serviceName} queue item ${queuePayload.id} is already dispatched; preserving lifecycle state and skipping duplicate Cloud Task enqueue.`);

    return queueItemDocument;
  }

  if (dispatchMode === 'deferred') {
    logger.info(`Duplicate ${serviceName} queue item ${queuePayload.id} is deferred; preserving lifecycle state and skipping immediate Cloud Task enqueue.`);

    return queueItemDocument;
  }

  const dateCreated = typeof existingQueueItem.dateCreated === 'number'
    ? existingQueueItem.dateCreated
    : queuePayload.dateCreated;

  const queueItemForDuplicateDispatch = Object.assign(
    {},
    queuePayload,
    existingQueueItem,
    refreshData,
    { id: queuePayload.id, dateCreated },
  ) as QueueItemInterface;

  if (typeof existingQueueItem.queueRevision !== 'string') {
    delete queueItemForDuplicateDispatch.queueRevision;
  }

  const wasDuplicateTaskEnqueued = await enqueueWorkoutTaskWithDispatchRecovery({
    serviceName,
    queueItem: queueItemForDuplicateDispatch,
    enqueueTask: enqueueWorkoutTask,
    advanceDispatchRecoveryGeneration: (queueItem) => advanceWorkoutQueueDispatchRecoveryGeneration(
      queueItemDocument,
      queueItem,
      serviceName,
      duplicateDispatchContext.firebaseUserID,
    ),
  });

  if (wasDuplicateTaskEnqueued) {
    const didMarkDuplicateDispatched = await markWorkoutQueueItemDispatchedAfterTaskEnqueue(
      queueItemDocument,
      queuePayload.id,
      serviceName,
      duplicateDispatchContext.firebaseUserID,
      queueItemForDuplicateDispatch,
    );

    if (!didMarkDuplicateDispatched) {
      throw new ProviderQueueUserDeletedOrDeletingError(
        serviceName,
        duplicateDispatchContext.firebaseUserID,
        duplicateDispatchContext.providerUserID,
        queuePayload.id,
      );
    }
  } else {
    logger.info(`Task not enqueued for duplicate ${serviceName} queue item ${queuePayload.id}; leaving dispatch marker unchanged.`);
  }

  return queueItemDocument;
}

async function addToWorkoutQueue(queueItem: SuuntoAppWorkoutQueueItemInterface | GarminAPIActivityQueueItemInterface | COROSAPIWorkoutQueueItemInterface, serviceName: ServiceNames, options: WorkoutQueueInsertOptions): Promise<admin.firestore.DocumentReference> {
  const queueItemDocument = admin.firestore().collection(getServiceWorkoutQueueName(serviceName)).doc(queueItem.id);

  const queuePayload = Object.assign({}, queueItem, {
    ...(options.intent === 'provider_webhook' && options.activityNotificationOrigin === 'live' ? { activityNotificationOrigin: 'live' as const } : {}),
    expireAt: getExpireAtTimestamp(TTL_CONFIG.QUEUE_ITEM_IN_DAYS),
    dispatchedToCloudTask: null,
  });

  if (options.intent === 'provider_webhook') {
    try {
      await queueItemDocument.create(queuePayload);
    } catch (error) {
      if (isFirestoreAlreadyExistsError(error)) {
        const restored = serviceName === ServiceNames.GarminAPI && options.garminHistoryRestoration
          && await restoreCompletedGarminActivity(queueItemDocument, {
            ...queuePayload as GarminAPIActivityQueueItemInterface, fromHistory: true, suppressAutomaticActivitySync: true,
            ...(options.garminHistoryRestoration.runId ? { connectionHistoryRunId: options.garminHistoryRestoration.runId } : {}),
          }, options.garminHistoryRestoration);

        if (!restored) return handleDuplicateProviderWebhookQueueItem(queueItemDocument, queuePayload, serviceName, options.dispatchMode);
      } else {
        throw error;
      }
    }
  } else {
    await queueItemDocument.set(queuePayload);
  }

  const dispatchContext = await assertWorkoutQueueCanDispatch(queueItemDocument, queuePayload, serviceName, `workout_queue_after_write:${serviceName}`);

  if (options.dispatchMode === 'immediate') {
    // Dispatch a Cloud Task for immediate processing
    const wasTaskEnqueued = await enqueueWorkoutTaskWithDispatchRecovery({
      serviceName,
      queueItem: queuePayload,
      enqueueTask: enqueueWorkoutTask,
      advanceDispatchRecoveryGeneration: (queueItem) => advanceWorkoutQueueDispatchRecoveryGeneration(
        queueItemDocument,
        queueItem,
        serviceName,
        dispatchContext.firebaseUserID,
      ),
    });

    if (wasTaskEnqueued) {
      const didMarkDispatched = await markWorkoutQueueItemDispatchedAfterTaskEnqueue(
        queueItemDocument,
        queueItem.id,
        serviceName,
        dispatchContext.firebaseUserID,
        queuePayload,
      );

      if (!didMarkDispatched) {
        throw new ProviderQueueUserDeletedOrDeletingError(
          serviceName,
          dispatchContext.firebaseUserID,
          dispatchContext.providerUserID,
          queueItem.id,
        );
      }
    } else {
      logger.info(`Task not enqueued for immediate ${serviceName} queue item ${queueItem.id}; leaving dispatch marker unchanged.`);
    }
  }

  return queueItemDocument;
}
