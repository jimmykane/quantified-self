import { replacesSupersededHistoryWork } from './connection-history/queue-replacement';
import { randomUUID } from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { type HistoryExecution, HistoryImportAdmissionError, HistoryLifecycleChangedError, HistoryWindowTooLargeError, assertHistoryReservation } from './connection-history/execution';
import { ServiceNames } from '@sports-alliance/sports-lib';
import * as logger from 'firebase-functions/logger';
import * as admin from 'firebase-admin';
import { activityHistoryNextAllowedAt } from '../../shared/history-import.constants';
import { isServiceUnavailableForSyncConnection } from '../../shared/service-connection';
import { UserServiceMetaInterface } from '@sports-alliance/sports-lib';
import { getTokenData, TokenRefreshSkippedForDeletedUserError, TokenUseSkippedForPendingDisconnectError } from './tokens';
import * as requestPromise from './request-helper';
import { config } from './config';
import { generateIDFromParts } from './utils';
import { COROSAPIWorkoutQueueItemInterface, SuuntoAppWorkoutQueueItemInterface } from './queue/queue-item.interface';
import { getServiceConfig } from './OAuth2';
import { getServiceWorkoutQueueName } from './shared/queue-names';
import {
  COROS_API_REQUEST_TIMEOUT_MS,
  COROSAPI_ACCESS_TOKENS_COLLECTION_NAME,
  PRODUCTION_URL,
  STAGING_URL,
  USE_STAGING,
} from './coros/constants';
import {
  COROSAPIAuth2ServiceTokenInterface,
  SuuntoAPIAuth2ServiceTokenInterface,
} from '@sports-alliance/sports-lib';
import { convertCOROSWorkoutsToQueueItems } from './coros/queue';
import { formatCOROSCalendarDate } from './coros/date-range';
import { parseCOROSJSON } from './coros/json';
import { getExpireAtTimestamp, TTL_CONFIG } from './shared/ttl-config';
import {
  assertActiveCOROSAccountInTransaction,
  getActiveCOROSTokenSnapshot,
  normalizeCOROSOpenId,
} from './coros/account';
import {
  getUserDeletionGuardState,
  getUserDeletionGuardStateInTransaction,
  UserDeletionGuardReadError,
} from './shared/user-deletion-guard';
import { getActiveRevisionProcessingLease } from './queue/revision-processing-lease';
import { toSuuntoAuthorizationHeader } from './suunto/authorization-header';
import { ProviderPendingDisconnectError } from './shared/provider-pending-disconnect-error';

const BATCH_SIZE = 450;
const SUUNTO_WORKOUT_HISTORY_MAX_RESULT_LIMIT = 1_000_000;

// Exceeds the bounded manual callables (COROS: 300 seconds). A crashed request
// recovers by expiry; every read/write still fences an expired or replaced owner.
const ACTIVITY_HISTORY_IMPORT_LEASE_MS = 30 * 60_000;

interface ManualHistoryImportLease {
  owner: string;
  connectionStateGeneration: unknown;
  corosCredentialGeneration: unknown;
}

async function readCOROSHistoryCredentialGeneration(
  userID: string, transaction: admin.firestore.Transaction, phase: 'admission' | 'execution' = 'execution',
): Promise<unknown> {
  const root = await transaction.get(admin.firestore().collection(COROSAPI_ACCESS_TOKENS_COLLECTION_NAME).doc(userID));
  const data = root.data();

  if (!root.exists || data?.disconnectOperationGeneration || data?.disconnectGeneration) {
    if (phase === 'admission') {
      if (!root.exists) throw new HistoryImportAdmissionError('unauthenticated', 'Reconnect COROS before importing history.');
      throw new HistoryImportAdmissionError('failed-precondition', 'COROS disconnect is pending.');
    }

    throw new HistoryLifecycleChangedError();
  }

  return data?.activeOAuthCredentialGeneration;
}

async function assertManualHistoryCredentialCurrent(
  userID: string, serviceName: ServiceNames, transaction: admin.firestore.Transaction, lease: ManualHistoryImportLease,
): Promise<void> {
  if (serviceName === ServiceNames.COROSAPI
    && await readCOROSHistoryCredentialGeneration(userID, transaction) !== lease.corosCredentialGeneration) {
    throw new HistoryLifecycleChangedError();
  }
}

function assertManualHistoryImportLease(
  meta: admin.firestore.DocumentData | undefined,
  lease: ManualHistoryImportLease,
): void {
  if (meta?.historyImportLeaseOwner !== lease.owner
    || !Number.isFinite(meta?.historyImportLeaseExpiresAt)
    || meta.historyImportLeaseExpiresAt <= Date.now()
    || meta.connectionStateGeneration !== lease.connectionStateGeneration
    || isServiceUnavailableForSyncConnection(meta)) {
    throw new HistoryLifecycleChangedError();
  }
}

async function assertManualHistoryImportCurrent(
  userID: string, serviceName: ServiceNames, lease: ManualHistoryImportLease,
): Promise<void> {
  const db = admin.firestore();
  await db.runTransaction(async transaction => {
    const deletion = await getUserDeletionGuardStateInTransaction(db, transaction, userID);

    if (deletion.shouldSkip) throw new HistoryImportSkippedForDeletedUserError(userID, 'manual_lease');
    const snapshot = await transaction.get(db.collection('users').doc(userID).collection('meta').doc(serviceName));
    assertHistoryReservation(snapshot.data());
    assertManualHistoryImportLease(snapshot.data(), lease);
    await assertManualHistoryCredentialCurrent(userID, serviceName, transaction, lease);
  });
}

// Define result interface
export interface HistoryImportResult {
  successCount: number;
  failureCount: number;
  processedBatches: number;
  failedBatches: number;
}

export interface HistoryImportOptions {
  execution?: HistoryExecution;
  maxItems?: number;
  expectedProviderUserId?: string;
  cumulativeMetadata?: {
    startDate: Date;
    endDate: Date;
    processedActivitiesCountOffset: number;
  };
}

interface COROSHistoryResponse {
  result?: unknown;
  message?: unknown;
  data?: unknown;
}

export class HistoryImportSkippedForDeletedUserError extends HistoryImportAdmissionError {
  readonly name = 'HistoryImportSkippedForDeletedUserError';

  constructor(public readonly userID: string, public readonly phase: string) {
    super('failed-precondition', 'Account is being deleted or no longer exists.');
  }
}

async function assertHistoryImportUserActive(userID: string, phase: string): Promise<void> {
  let deletionGuard;

  try {
    deletionGuard = await getUserDeletionGuardState(admin.firestore(), userID);
  } catch (error) {
    throw new UserDeletionGuardReadError(userID, `history_import:${phase}`, error);
  }

  if (deletionGuard.shouldSkip) {
    throw new HistoryImportSkippedForDeletedUserError(userID, phase);
  }
}

async function commitHistoryBatchForActiveUser(params: {
  userID: string;
  serviceName: ServiceNames;
  providerUserId: string;
  workoutQueueItems: Array<Record<string, unknown>>;
  startDate: Date;
  endDate: Date;
  processedActivitiesCount: number;
  execution?: HistoryExecution;
  manualLease?: ManualHistoryImportLease;
}): Promise<void> {
  const db = admin.firestore();
  await db.runTransaction(async transaction => {
    await params.execution?.inTransaction(transaction);
    const reservationMeta = await transaction.get(db.collection('users').doc(params.userID).collection('meta').doc(params.serviceName));
    assertHistoryReservation(reservationMeta.data(), params.execution?.runId);

    if (params.manualLease) assertManualHistoryImportLease(reservationMeta.data(), params.manualLease);

    if (params.manualLease) await assertManualHistoryCredentialCurrent(params.userID, params.serviceName, transaction, params.manualLease);
    let deletionGuard;

    try {
      deletionGuard = await getUserDeletionGuardStateInTransaction(db, transaction, params.userID);
    } catch (error) {
      throw new UserDeletionGuardReadError(params.userID, 'history_import_queue_transaction', error);
    }

    if (deletionGuard.shouldSkip) {
      throw new HistoryImportSkippedForDeletedUserError(params.userID, 'before_queue_write');
    }

    if (params.serviceName === ServiceNames.COROSAPI) {
      await assertActiveCOROSAccountInTransaction(
        params.userID,
        params.providerUserId,
        transaction,
      );
    }

    const queueWrites = params.workoutQueueItems.map(workoutQueueItem => ({
      workoutQueueItem,
      queueRef: db.collection(getServiceWorkoutQueueName(params.serviceName)).doc(`${workoutQueueItem.id}`),
    }));

    const existingQueueSnapshots = queueWrites.length > 0
      ? await transaction.getAll(...queueWrites.map(({ queueRef }) => queueRef))
      : [];

    const nowMs = Date.now();

    for (let index = 0; index < queueWrites.length; index++) {
      const { workoutQueueItem, queueRef } = queueWrites[index];
      const existingQueueData = existingQueueSnapshots[index]?.data() || {};

      if (params.execution && existingQueueSnapshots[index]?.exists
        && existingQueueData.firebaseUserID && existingQueueData.firebaseUserID !== params.userID) {
        throw new Error('Provider queue ownership is still changing. Retry after connection cleanup.');
      }

      // A manual import refetches completed recordings through the ordinary identity/edit-preserving writer.
      // Preserve in-flight work and completed children already admitted by this run.
      if (params.execution && existingQueueSnapshots[index]?.exists && !replacesSupersededHistoryWork(
        existingQueueData, { connectionHistoryRunId: params.execution.runId, firebaseUserID: params.userID,
          reimportCompletedActivities: params.execution.reimportCompletedActivities },
      )) continue;

      const activeProcessingLease = params.serviceName === ServiceNames.COROSAPI
        ? getActiveRevisionProcessingLease(
          existingQueueSnapshots[index]?.exists
            ? existingQueueSnapshots[index].data() as Record<string, unknown>
            : null,
          nowMs,
        )
        : null;

      // The read and replacement share this transaction with the worker's
      // lease claim. Whichever commits second must observe the other: either
      // the old worker is superseded before writing, or its active lease is
      // carried onto the replacement until event persistence finishes.
      transaction.set(queueRef, {
        ...workoutQueueItem,
        firebaseUserID: params.userID,
        expireAt: getExpireAtTimestamp(TTL_CONFIG.QUEUE_ITEM_IN_DAYS),
        fromHistory: true,
        queueRevision: workoutQueueItem.queueRevision || randomUUID(),
        ...(params.execution ? { connectionHistoryRunId: params.execution.runId } : {}),
        dispatchedToCloudTask: null,
        ...(activeProcessingLease || {}),
      });
    }

    transaction.set(
      db.collection('users').doc(params.userID).collection('meta').doc(params.serviceName),
      <UserServiceMetaInterface>{
        didLastHistoryImport: params.execution?.cooldownStartedAtMs ?? Date.now(),
        lastHistoryImportStartDate: params.startDate.getTime(),
        lastHistoryImportEndDate: params.endDate.getTime(),
        processedActivitiesFromLastHistoryImportCount: params.processedActivitiesCount,
      },
      { merge: true },
    );
  });
}

export async function addHistoryToQueue(
  userID: string,
  serviceName: ServiceNames,
  startDate: Date,
  endDate: Date,
  options: HistoryImportOptions = {},
): Promise<HistoryImportResult> {
  if (options.execution) return addHistoryToQueueOperation(userID, serviceName, startDate, endDate, options);

  return withActivityHistoryImportReservation(userID, serviceName, importWindow => importWindow(startDate, endDate, options));
}

/** Reserve once for a complete manual import, including every provider window. */
export async function withActivityHistoryImportReservation<T>(
  userID: string,
  serviceName: ServiceNames,
  operation: (importWindow: (startDate: Date, endDate: Date, options?: HistoryImportOptions) => Promise<HistoryImportResult>) => Promise<T>,
): Promise<T> {
  const owner = randomUUID(); const db = admin.firestore();
  const ref = db.collection('users').doc(userID).collection('meta').doc(serviceName);

  const lease = await db.runTransaction(async transaction => {
    const deletion = await getUserDeletionGuardStateInTransaction(db, transaction, userID);

    if (deletion.shouldSkip) throw new HistoryImportSkippedForDeletedUserError(userID, 'reservation');
    const snapshot = await transaction.get(ref); const meta = snapshot.data();
    assertHistoryReservation(meta);

    if (Number(meta?.historyImportLeaseExpiresAt) > Date.now()) throw new HttpsError('already-exists', 'Another history import is running.');
    const next = activityHistoryNextAllowedAt(Number(meta?.didLastHistoryImport), Number(meta?.processedActivitiesFromLastHistoryImportCount));

    if (next > Date.now()) throw new HistoryImportAdmissionError('permission-denied', `History import is not allowed until ${new Date(next).toISOString()}`);

    if (isServiceUnavailableForSyncConnection(meta)) throw new HistoryImportAdmissionError('failed-precondition', 'Reconnect before importing history.');

    const corosCredentialGeneration = serviceName === ServiceNames.COROSAPI
      ? await readCOROSHistoryCredentialGeneration(userID, transaction, 'admission') : undefined;

    transaction.set(ref, { historyImportLeaseOwner: owner, historyImportLeaseExpiresAt: Date.now() + ACTIVITY_HISTORY_IMPORT_LEASE_MS,
      connectionHistoryReservation: FieldValue.delete(), connectionHistoryReservationExpiresAt: FieldValue.delete() }, { merge: true });

    return { owner, connectionStateGeneration: meta?.connectionStateGeneration, corosCredentialGeneration };
  });

  try {
    const result = await operation(async (startDate, endDate, options = {}) => {
      try {
        return await addHistoryToQueueOperation(userID, serviceName, startDate, endDate, options, lease);
      } catch (error) {
        // Token lookup/refresh has its own lifecycle guards. Normalize only
        // those trusted refusals before the manual callable handles failures.
        if (error instanceof TokenRefreshSkippedForDeletedUserError) {
          throw new HistoryImportSkippedForDeletedUserError(userID, 'manual_token_resolution');
        }

        if (error instanceof TokenUseSkippedForPendingDisconnectError
          || error instanceof ProviderPendingDisconnectError) throw new HistoryLifecycleChangedError();
        throw error;
      }
    });

    await assertManualHistoryImportCurrent(userID, serviceName, lease);

    return result;
  }
  finally {
    await db.runTransaction(async transaction => {
      const deletion = await getUserDeletionGuardStateInTransaction(db, transaction, userID);
      const snapshot = await transaction.get(ref);

      if (deletion.shouldSkip || snapshot.data()?.historyImportLeaseOwner !== owner) return;
      transaction.set(ref, { historyImportLeaseOwner: FieldValue.delete(), historyImportLeaseExpiresAt: FieldValue.delete() }, { merge: true });
    });
  }
}

async function addHistoryToQueueOperation(
  userID: string, serviceName: ServiceNames, startDate: Date, endDate: Date, options: HistoryImportOptions,
  manualLease?: ManualHistoryImportLease,
): Promise<HistoryImportResult> {
  await assertHistoryImportUserActive(userID, 'before_token_lookup');
  const metadataStartDate = options.cumulativeMetadata?.startDate ?? startDate;
  const metadataEndDate = options.cumulativeMetadata?.endDate ?? endDate;
  const processedActivitiesCountOffset = options.cumulativeMetadata?.processedActivitiesCountOffset ?? 0;

  if (!Number.isFinite(metadataStartDate.getTime())
    || !Number.isFinite(metadataEndDate.getTime())
    || !Number.isSafeInteger(processedActivitiesCountOffset)
    || processedActivitiesCountOffset < 0) {
    throw new Error('Invalid history import cumulative metadata.');
  }

  const serviceConfig = getServiceConfig(serviceName);

  const tokenDocuments = options.execution
    ? [await admin.firestore().doc(options.execution.tokenPath).get()]
    : serviceName === ServiceNames.COROSAPI
    ? [options.expectedProviderUserId
      ? await getActiveCOROSTokenSnapshot(userID, options.expectedProviderUserId)
      : await getActiveCOROSTokenSnapshot(userID)]
    : (await admin.firestore().collection(serviceConfig.tokenCollectionName).doc(userID).collection('tokens').get()).docs;

  logger.info(`Found ${tokenDocuments.length} active ${serviceName} token(s) for user ${userID}`);

  // Get the history for those tokens
  let totalProcessedWorkoutsCount = 0;
  let totalFailedWorkoutsCount = 0;
  let processedBatchesCount = 0;
  let failedBatchesCount = 0;

  for (const tokenQueryDocumentSnapshot of tokenDocuments) {
    await options.execution?.beforeRequest();
    const serviceToken = await getTokenData(tokenQueryDocumentSnapshot, serviceName, false);
    await assertHistoryImportUserActive(userID, 'before_provider_request');

    if (serviceName === ServiceNames.COROSAPI) {
      await getActiveCOROSTokenSnapshot(userID, tokenQueryDocumentSnapshot.id);
    }

    let workoutQueueItems: any;

    try {
      const requestOptions = {
        ...(options.maxItems ? { suuntoResultLimit: options.maxItems + 1, maxItems: options.maxItems } : {}),
      };

      try {
        await options.execution?.beforeRequest();

        if (manualLease) await assertManualHistoryImportCurrent(userID, serviceName, manualLease);
        workoutQueueItems = await getWorkoutQueueItems(serviceName,
          serviceToken as COROSAPIAuth2ServiceTokenInterface | SuuntoAPIAuth2ServiceTokenInterface,
          startDate, endDate, requestOptions);
      } catch (error: unknown) {
        const statusCode = (error as { statusCode?: unknown } | null)?.statusCode;

        if (serviceName !== ServiceNames.SuuntoApp || (statusCode !== 401 && statusCode !== 403)) {
          throw error;
        }

        // Reuse only this account's credential; never select a replacement account.
        await options.execution?.beforeRequest();
        const refreshedToken = await getTokenData(tokenQueryDocumentSnapshot, serviceName, true);

        if ((refreshedToken as SuuntoAPIAuth2ServiceTokenInterface).userName
          !== (serviceToken as SuuntoAPIAuth2ServiceTokenInterface).userName) {
          throw new Error('Suunto history account changed during token refresh.');
        }

        await assertHistoryImportUserActive(userID, 'before_refreshed_provider_request');
        await options.execution?.beforeRequest();

        if (manualLease) await assertManualHistoryImportCurrent(userID, serviceName, manualLease);
        workoutQueueItems = await getWorkoutQueueItems(serviceName,
          refreshedToken as SuuntoAPIAuth2ServiceTokenInterface, startDate, endDate, requestOptions);
      }

      if (options.maxItems && workoutQueueItems.length > options.maxItems) throw new HistoryWindowTooLargeError();

      if (serviceName === ServiceNames.SuuntoApp) {
        for (const item of workoutQueueItems) item.id = await generateIDFromParts([item.userName, item.workoutID, userID]);
      }
    } catch (e: any) {
      logger.warn('[HistoryImport] Could not retrieve provider history.', {
        serviceName,
        userID,
        providerUserId: tokenQueryDocumentSnapshot.id,
        errorName: e instanceof Error ? e.name : typeof e,
        code: typeof e?.code === 'string' || typeof e?.code === 'number' ? e.code : undefined,
        statusCode: Number.isFinite(Number(e?.statusCode)) ? Number(e.statusCode) : undefined,
      });
      // If we can't even get the items, that's a failure for this token
      // But we don't know the count. 
      // Let's re-throw for now as the original logic did?
      // Original logic threw: "throw e;" (line 44)
      throw e;
    }

    const retainedFailures = options.execution?.retainedFailedChildPaths;

    if (retainedFailures?.size) {
      workoutQueueItems = workoutQueueItems.filter((item: { id: string }) =>
        !retainedFailures.has(`${getServiceWorkoutQueueName(serviceName)}/${item.id}`));
    }

    if (workoutQueueItems.length === 0) {
      logger.info(`No workouts to add to history for token ${tokenQueryDocumentSnapshot.id} for user ${userID} and for the dates of ${startDate} to ${endDate}`);

      if (options.cumulativeMetadata) {
        await commitHistoryBatchForActiveUser({
          userID,
          serviceName,
          execution: options.execution,
          manualLease,
          providerUserId: tokenQueryDocumentSnapshot.id,
          workoutQueueItems: [],
          startDate: metadataStartDate,
          endDate: metadataEndDate,
          processedActivitiesCount: processedActivitiesCountOffset + totalProcessedWorkoutsCount,
        });
      }

      continue;
    }

    logger.info(`Found ${workoutQueueItems.length} workouts for the dates of ${startDate} to ${endDate} for token ${tokenQueryDocumentSnapshot.id} for user ${userID}`);

    const batchCount = Math.ceil(workoutQueueItems.length / BATCH_SIZE);
    const batchesToProcess: any[] = [];
    (Array(batchCount)).fill(null).forEach((justNull, index) => {
      const start = index * BATCH_SIZE;
      const end = (index + 1) * BATCH_SIZE;
      batchesToProcess.push(workoutQueueItems.slice(start, end));
    });

    logger.info(`Created ${batchCount} batches for token ${tokenQueryDocumentSnapshot.id} for user ${userID}`);

    for (const batchToProcess of batchesToProcess) {
      const processedWorkoutsCount = batchToProcess.length;

      // Try to commit it
      try {
        await commitHistoryBatchForActiveUser({
          userID,
          serviceName,
          execution: options.execution,
          manualLease,
          providerUserId: tokenQueryDocumentSnapshot.id,
          workoutQueueItems: batchToProcess,
          startDate: metadataStartDate,
          endDate: metadataEndDate,
          processedActivitiesCount: processedActivitiesCountOffset
            + totalProcessedWorkoutsCount
            + processedWorkoutsCount,
        });

        for (const item of batchToProcess) options.execution?.onQueued(`${getServiceWorkoutQueueName(serviceName)}/${item.id}`);

        if (options.execution) {
          try {
            const { dispatchConnectionHistoryWorkoutBatch } = await import('./queue');
            await dispatchConnectionHistoryWorkoutBatch(options.execution, batchToProcess.map((item: { id: string }) => item.id));
          } catch (error) {
            if (error instanceof HistoryLifecycleChangedError) throw error;

            // Admission is durable. Do not reset rows or restart provider history
            // after a dispatch/read failure; the existing dispatcher recovers them.
            try { logger.warn('[ConnectionHistory] Activity batch dispatch deferred to scheduled recovery.', { service: serviceName }); }
            catch { /* A diagnostic failure cannot invalidate durable admission. */ }
          }
        }

        processedBatchesCount++;
        totalProcessedWorkoutsCount += processedWorkoutsCount;

        logger.info(`Batch #${processedBatchesCount} with ${processedWorkoutsCount} activities saved for token ${tokenQueryDocumentSnapshot.id} and user ${userID} `);
      } catch (e: any) {
        if (options.execution) throw e;

        if (e instanceof HistoryImportSkippedForDeletedUserError
          || e instanceof HistoryLifecycleChangedError
          || e instanceof UserDeletionGuardReadError
          || (e instanceof HttpsError && e.code === 'already-exists')
          || (serviceName === ServiceNames.COROSAPI && `${e?.code || ''}`.replace(/^functions\//, '') === 'unauthenticated')) {
          throw e;
        }

        logger.error(`Could not save batch for token ${tokenQueryDocumentSnapshot.id} and user ${userID}`, e);
        failedBatchesCount++;
        totalFailedWorkoutsCount += processedWorkoutsCount; // These failed to save
        continue;
      }
    }
  }

  logger.info(`Total: ${totalProcessedWorkoutsCount} workouts via ${processedBatchesCount} batches added to queue for user ${userID}. Failed: ${totalFailedWorkoutsCount} via ${failedBatchesCount} batches.`);

  return {
    successCount: totalProcessedWorkoutsCount,
    failureCount: totalFailedWorkoutsCount,
    processedBatches: processedBatchesCount,
    failedBatches: failedBatchesCount
  };
}

export async function getWorkoutQueueItems(
  serviceName: ServiceNames,
  serviceToken: COROSAPIAuth2ServiceTokenInterface | SuuntoAPIAuth2ServiceTokenInterface,
  startDate: Date,
  endDate: Date,
  options: { suuntoResultLimit?: number; maxItems?: number } = {},
): Promise<SuuntoAppWorkoutQueueItemInterface | COROSAPIWorkoutQueueItemInterface[]> {
  let result;

  switch (serviceName) {
    default:
      throw new Error('Not implemented');
    case ServiceNames.SuuntoApp: {
      const requestedLimit = options.suuntoResultLimit
        ?? SUUNTO_WORKOUT_HISTORY_MAX_RESULT_LIMIT;

      if (!Number.isSafeInteger(requestedLimit)
        || requestedLimit <= 0
        || requestedLimit > SUUNTO_WORKOUT_HISTORY_MAX_RESULT_LIMIT) {
        throw new Error(
          `Suunto workout result limit must be between 1 and ${SUUNTO_WORKOUT_HISTORY_MAX_RESULT_LIMIT}.`,
        );
      }

      result = await requestPromise.get({
        headers: {
          'Authorization': toSuuntoAuthorizationHeader(serviceToken.accessToken),
          'Ocp-Apim-Subscription-Key': config.suuntoapp.subscription_key,
          'json': true,
        },
        ...(options.maxItems ? { timeout: 30_000, maxResponseBytes: 16 * 1024 * 1024 } : {}),
        url: `https://cloudapi.suunto.com/v3/workouts?since=${startDate.getTime()}&until=${endDate.getTime()}&limit=${requestedLimit}&filter-by-modification-time=false`,
      });

      try {
        result = JSON.parse(result);
      } catch {
        result = undefined;
      }

      if (result?.error) {
        throw new Error(result.error);
      }

      const payload = result?.payload;
      const responseItemCount = Array.isArray(payload) ? payload.length : null;

      if (responseItemCount === null || (options.maxItems && responseItemCount > options.maxItems)) {
        const invalidPayload = responseItemCount === null;
        const log = invalidPayload ? logger.warn : logger.info;

        log('[HistoryImport][Suunto] Workout-list response rejected.', {
          reason: invalidPayload ? 'invalid_payload' : 'item_limit_exceeded',
          parsedJson: result !== undefined,
          payloadType: Object.prototype.toString.call(payload),
          responseItemCount,
          startMs: startDate.getTime(),
          endMs: endDate.getTime(),
          requestedLimit,
          maxItems: options.maxItems ?? null,
        });

        if (invalidPayload) {
          throw new Error('Suunto workout history returned an invalid response.');
        }

        throw new HistoryWindowTooLargeError();
      }

      return await Promise.all(payload
        // .filter((item: any) => (new Date(item.startTime)) >= startDate && (new Date(item.startTime)) <= endDate)
        .filter((item: any) => !!item.workoutKey)
        .map(async (item: any) => {
          return {
            id: await generateIDFromParts([serviceToken.userName, item.workoutKey]),
            dateCreated: new Date().getTime(),
            userName: serviceToken.userName,
            workoutID: item.workoutKey,
            retryCount: 0, // So it can be re-processed
            processed: false, // So it can be re-processed
            dispatchedToCloudTask: null,
          };
        }));
    }

    case ServiceNames.COROSAPI: {
      const accessToken = typeof serviceToken.accessToken === 'string' ? serviceToken.accessToken.trim() : '';
      const openId = normalizeCOROSOpenId((serviceToken as COROSAPIAuth2ServiceTokenInterface).openId);

      if (!accessToken || !openId) {
        throw new Error('Connected COROS token is incomplete.');
      }

      result = await requestPromise.get({
        url: `${USE_STAGING ? STAGING_URL : PRODUCTION_URL}/v2/coros/sport/list?token=${encodeURIComponent(accessToken)}&openId=${encodeURIComponent(openId)}&startDate=${formatCOROSCalendarDate(startDate)}&endDate=${formatCOROSCalendarDate(endDate)}`,
        timeout: COROS_API_REQUEST_TIMEOUT_MS,
        ...(options.maxItems ? { maxResponseBytes: 16 * 1024 * 1024 } : {}),
      });
      const corosResult = parseCOROSJSON<COROSHistoryResponse>(result);
      const resultCode = `${corosResult.result ?? ''}`.trim();

      if (!/^0+$/.test(resultCode) || (corosResult.message && corosResult.message !== 'OK')) {
        throw new Error(`COROS API Error with code ${corosResult.result}`);
      }

      if (!Array.isArray(corosResult.data)) {
        throw new Error('COROS returned an invalid history response.');
      }

      if (options.maxItems && corosResult.data.length > options.maxItems) throw new HistoryWindowTooLargeError();

      return await convertCOROSWorkoutsToQueueItems(corosResult.data, openId);
    }
  }
}

export async function getNextAllowedHistoryImportDate(userID: string, serviceName: ServiceNames): Promise<Date | null> {
  const userServiceMetaDocumentSnapshot = await admin.firestore().collection('users').doc(userID).collection('meta').doc(serviceName).get();

  if (!userServiceMetaDocumentSnapshot.exists) {
    return null;
  }

  const data = <UserServiceMetaInterface>userServiceMetaDocumentSnapshot.data();

  if (data.processedActivitiesFromLastHistoryImportCount === 0) {
    return null;
  }

  return new Date(activityHistoryNextAllowedAt(data.didLastHistoryImport, data.processedActivitiesFromLastHistoryImportCount));
}

export async function isAllowedToDoHistoryImport(userID: string, serviceName: ServiceNames): Promise<boolean> {
  const nextHistoryImportAvailableDate = await getNextAllowedHistoryImportDate(userID, serviceName);

  if (!nextHistoryImportAvailableDate) {
    return true;
  }

  return !(nextHistoryImportAvailableDate > new Date());
}
