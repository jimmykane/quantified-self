import * as crypto from 'crypto';
import { isActivityIdentityConflict } from '../shared/activity-identity-conflict';
import type { ProviderWorkoutConflictSource } from '../shared/provider-summary-conflict';
import { createProviderConflictReview } from '../queue/provider-conflict-capture';
import { ProviderImportDuplicateError, ProviderImportInProgressError } from '../shared/provider-import-duplicate';
import * as admin from 'firebase-admin';
import { notifyNewActivityAfterPersistence } from '../web-push/activity-admission';
import * as logger from 'firebase-functions/logger';
import {
  EventImporterFIT,
  ServiceNames,
  WahooAPIEventMetaData,
  WahooAPIAuth2ServiceTokenInterface,
} from '@sports-alliance/sports-lib';
import { createParsingOptions } from '../../../shared/parsing-options';
import {
  deferQueueItemForPendingDisconnect,
  deferQueueItemForPendingDisconnectIfCurrentUserActive,
  deferQueueItemForReconnectRequiredIfCurrentUserActive,
  markQueueItemSkipped,
  QueueResult,
} from '../queue-utils';
import { WahooAPIWorkoutQueueItemInterface } from '../queue/queue-item.interface';
import { shouldSkipQueueWorkForDeletedUser } from '../queue/user-deletion-skip';
import { isServiceDisconnectPendingForUser } from '../service-disconnect-pending';
import { resolveProviderImportEventID, settleProviderImportDuplicateInTransaction, type ProviderImportEventIDRequest } from '../queue/provider-event-id';
import { hasProAccess, setEvent } from '../utils';
import { enqueueActivitySyncAfterEventPersistence } from '../activity-sync/enqueue-after-event-persistence';
import { isActivitySyncOutboundEcho } from '../activity-sync/outbound-fingerprint';
import { ACTIVITY_SYNC_ROUTES, ACTIVITY_SYNC_ROUTE_IDS } from '../../../shared/activity-sync-routes';
import { assertAllowedWahooFileUrl, downloadWahooFITFile } from './file-download';
import { getTokenData } from '../tokens';
import { requestWahooAPI, WahooAPIRequestError } from './auth/api';
import { hasCurrentWahooThirdPartySummary, parseWahooIdentifier, parseWahooWorkout, wahooWorkoutSummarySourceSchema } from './workout-payload';
import { getWahooErrorLogDetails, getWahooRetryError } from './error-details';
import { PROVIDER_CLOUD_TASK_RETRY_CONFIG } from '../shared/queue-config';
import {
  assertWahooActiveAccountGuardCurrent,
  assertWahooActiveAccountGuardCurrentInTransaction,
  captureWahooActiveAccountGuard,
  getActiveWahooTokenSnapshot,
  type WahooActiveAccountGuard,
} from './account';
import { isWahooReconnectRequiredError } from './refresh-recovery';
import { fitActivityReferencesFromEvent } from '../suunto/guide-completion';
import { retainWahooTrainingCompletion } from './training-completion';
import {
  assertClaimedWahooWorkoutDownloadCurrentInTransaction,
  claimWahooWorkoutQueueRevision,
  completeWahooWorkoutQueueRevision,
  failWahooWorkoutQueueRevision,
  isClaimedWahooWorkoutQueueRevisionCurrent,
  upsertWahooWorkoutQueueItem,
  type WahooQueueClaimResult,
} from './queue-store';

function isPendingDisconnectError(error: unknown): boolean {
  return (error as { name?: unknown } | null)?.name === 'TokenUseSkippedForPendingDisconnectError';
}

function isWahooAccountUnavailableError(error: unknown): boolean {
  return `${(error as { code?: unknown } | null)?.code || ''}`.endsWith('unauthenticated');
}

function isCurrentClaimedWahooRevision(
  current: Record<string, unknown>,
  queueItem: WahooAPIWorkoutQueueItemInterface,
  processingOwner: string,
): boolean {
  return current.processingOwner === processingOwner
    && current.workoutSummaryID === queueItem.workoutSummaryID
    && current.summaryUpdatedAt === queueItem.summaryUpdatedAt;
}

async function deferClaimedWahooQueueItemForReconnect(
  queueItem: WahooAPIWorkoutQueueItemInterface,
  userID: string,
  processingOwner: string,
): Promise<QueueResult.Deferred | QueueResult.Processed | QueueResult.Failed> {
  return deferQueueItemForReconnectRequiredIfCurrentUserActive({
    queueItem,
    userID,
    serviceName: ServiceNames.WahooAPI,
    phase: 'wahoo_workout_reconnect_required_transition',
    logPrefix: 'WahooWorkoutQueue',
    isCurrent: current => isCurrentClaimedWahooRevision(current, queueItem, processingOwner),
  });
}

async function deferClaimedWahooQueueItemForPendingDisconnect(
  queueItem: WahooAPIWorkoutQueueItemInterface,
  userID: string,
  processingOwner: string,
): Promise<QueueResult.Deferred | QueueResult.Processed | QueueResult.Failed> {
  return deferQueueItemForPendingDisconnectIfCurrentUserActive({
    queueItem,
    userID,
    serviceName: ServiceNames.WahooAPI,
    phase: 'wahoo_workout_pending_disconnect_transition',
    logPrefix: 'WahooWorkoutQueue',
    isCurrent: current => isCurrentClaimedWahooRevision(current, queueItem, processingOwner),
  });
}

function toArrayBuffer(payload: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(payload.byteLength);
  copy.set(payload);

  return copy.buffer;
}

const WAHOO_RECORDING_UNAVAILABLE_RETRY = 'Wahoo workout summary is temporarily unavailable.';

interface WahooFitRecoveryDependencies {
  getToken: typeof getTokenData;
  requestAPI: typeof requestWahooAPI;
  assertAllowedFileUrl: typeof assertAllowedWahooFileUrl;
  assertClaimedDownloadCurrent: typeof assertClaimedWahooWorkoutDownloadCurrentInTransaction;
  upsert: typeof upsertWahooWorkoutQueueItem;
}

async function fetchCurrentWahooWorkout(
  userID: string,
  queueItem: WahooAPIWorkoutQueueItemInterface,
  accountGuard: WahooActiveAccountGuard,
  recovery: WahooFitRecoveryDependencies,
): Promise<{ id?: unknown; workout_summary?: unknown }> {
  await assertWahooActiveAccountGuardCurrent(userID, accountGuard);
  const snapshot = await getActiveWahooTokenSnapshot(userID, queueItem.wahooUserID);
  // SAFETY: the pinned Wahoo snapshot is refreshed through the Wahoo adapter.
  const token = await recovery.getToken(snapshot, ServiceNames.WahooAPI, false, { opaqueTelemetry: true }) as WahooAPIAuth2ServiceTokenInterface;

  if (token.wahooUserID !== queueItem.wahooUserID) {
    throw new Error('Wahoo workout recovery token did not match the queued account.');
  }

  const requestGuard = await captureWahooActiveAccountGuard(userID, queueItem.wahooUserID, token.accessToken);
  await assertWahooActiveAccountGuardCurrent(userID, accountGuard);
  await assertWahooActiveAccountGuardCurrent(userID, requestGuard);
  let data: { id?: unknown; workout_summary?: unknown };

  try {
    ({ data } = await recovery.requestAPI<typeof data>(token.accessToken, `/v1/workouts/${encodeURIComponent(queueItem.workoutID)}`));
  } catch (error) {
    if (error instanceof WahooAPIRequestError) {
      throw new WahooAPIRequestError('Wahoo workout metadata request failed.', error.statusCode, error.resetAfterSeconds);
    }

    throw error;
  }

  await assertWahooActiveAccountGuardCurrent(userID, accountGuard);

  if (!data || parseWahooIdentifier(data.id) !== queueItem.workoutID) {
    throw new Error('Wahoo workout recovery response did not match the queued workout.');
  }

  return data;
}

export async function processWahooWorkoutQueueItem(
  queueItem: WahooAPIWorkoutQueueItemInterface,
  recovery: WahooFitRecoveryDependencies = {
    getToken: getTokenData,
    requestAPI: requestWahooAPI,
    assertAllowedFileUrl: assertAllowedWahooFileUrl,
    assertClaimedDownloadCurrent: assertClaimedWahooWorkoutDownloadCurrentInTransaction,
    upsert: upsertWahooWorkoutQueueItem,
  },
): Promise<QueueResult> {
  const userID = `${queueItem.firebaseUserID || ''}`.trim();

  if (!userID || await shouldSkipQueueWorkForDeletedUser(userID, ServiceNames.WahooAPI, queueItem.id, 'before_token_refresh')) {
    return markQueueItemSkipped(queueItem, undefined, 'user_deleted_or_deleting');
  }

  if (await isServiceDisconnectPendingForUser(userID, ServiceNames.WahooAPI)) {
    return deferQueueItemForPendingDisconnect(queueItem, undefined, {}, {
      userID,
      serviceName: ServiceNames.WahooAPI,
    });
  }

  const processingOwner = crypto.randomUUID();
  const claimResult: WahooQueueClaimResult = await claimWahooWorkoutQueueRevision(queueItem, processingOwner);

  if (claimResult.status === 'superseded') return QueueResult.Processed;

  if (claimResult.status === 'busy') {
    logger.info('Skipped duplicate Wahoo task while another worker owns the current revision', {
      queueItemId: queueItem.id,
    });

    return QueueResult.Processed;
  }

  let conflictSource: ProviderWorkoutConflictSource | undefined;
  let conflictAccountGuard: WahooActiveAccountGuard | undefined;
  let reservationRequest: ProviderImportEventIDRequest | undefined;
  let reservedEventID: string | undefined;

  try {
    const lastError = claimResult.lastError;

    const awaitingConfirmation = claimResult.retryCount > 0 && lastError?.error === WAHOO_RECORDING_UNAVAILABLE_RETRY
      && Number.isFinite(lastError.date);

    if (awaitingConfirmation && Date.now() - lastError.date < PROVIDER_CLOUD_TASK_RETRY_CONFIG.minBackoffSeconds * 1000) {
      return await failWahooWorkoutQueueRevision(
        queueItem, processingOwner, new Error(WAHOO_RECORDING_UNAVAILABLE_RETRY), undefined, 'defer_confirmation',
      );
    }

    if (!(await hasProAccess(userID))) {
      return completeWahooWorkoutQueueRevision(queueItem, processingOwner, {
        resultStatus: 'skipped',
        skippedReason: 'pro_access_required',
      });
    }

    const activeToken = await getActiveWahooTokenSnapshot(userID, queueItem.wahooUserID);
    const accountGuard = await captureWahooActiveAccountGuard(userID, queueItem.wahooUserID);

    let fitFile: Buffer;

    try {
      fitFile = await downloadWahooFITFile(queueItem.FITFileURI);
    } catch (error) {
      // SAFETY: the FIT downloader attaches the HTTP status to its thrown error.
      if ((error as { statusCode?: unknown } | null)?.statusCode !== 403) throw error;

      if (!(await isClaimedWahooWorkoutQueueRevisionCurrent(queueItem, processingOwner))) {
        return completeWahooWorkoutQueueRevision(queueItem, processingOwner);
      }

      const workout = await fetchCurrentWahooWorkout(userID, queueItem, accountGuard, recovery);
      const attemptedQueueItem = queueItem;

      const assertRecoveryCurrent = async (transaction: admin.firestore.Transaction) => {
        await recovery.assertClaimedDownloadCurrent(transaction, attemptedQueueItem, processingOwner);
        await assertWahooActiveAccountGuardCurrentInTransaction(transaction, userID, accountGuard);
      };

      if (workout.workout_summary === null) {
        // A workout can temporarily have no summary while Wahoo updates it.
        // Confirm on a separate normal retry before closing this recording.
        if (!awaitingConfirmation) {
          return await failWahooWorkoutQueueRevision(
            queueItem, processingOwner, new Error(WAHOO_RECORDING_UNAVAILABLE_RETRY), undefined, 'record_confirmation',
          );
        }

        return await completeWahooWorkoutQueueRevision(queueItem, processingOwner, {
          resultStatus: 'skipped', skippedReason: 'wahoo_recording_unavailable',
        }, false, assertRecoveryCurrent);
      }

      const summarySource = wahooWorkoutSummarySourceSchema.safeParse(workout.workout_summary);

      if (summarySource.success && hasCurrentWahooThirdPartySummary(summarySource.data, queueItem.summaryUpdatedAt)) {
        return await completeWahooWorkoutQueueRevision(queueItem, processingOwner, {
          resultStatus: 'skipped', skippedReason: 'wahoo_third_party_recording',
        }, false, assertRecoveryCurrent);
      }

      const refreshed = parseWahooWorkout(queueItem.wahooUserID, workout);

      if (!refreshed || refreshed.workoutSummaryID !== queueItem.workoutSummaryID
        || Date.parse(refreshed.summaryUpdatedAt) < Date.parse(queueItem.summaryUpdatedAt)
        || refreshed.FITFileURI === queueItem.FITFileURI) throw error;

      recovery.assertAllowedFileUrl(refreshed.FITFileURI);

      const replacement: Parameters<typeof upsertWahooWorkoutQueueItem>[0] = {
        ...refreshed, id: queueItem.id, firebaseUserID: userID,
      };

      if (queueItem.fromHistory) replacement.fromHistory = true;

      if (queueItem.activityNotificationOrigin) replacement.activityNotificationOrigin = queueItem.activityNotificationOrigin;

      if (queueItem.connectionHistoryRunId) replacement.connectionHistoryRunId = queueItem.connectionHistoryRunId;

      if (queueItem.queueRevision) replacement.queueRevision = queueItem.queueRevision;

      const result = await recovery.upsert(replacement, 'deferred', assertRecoveryCurrent, queueItem.queueRevision);

      if (result.queued || await shouldSkipQueueWorkForDeletedUser(userID, ServiceNames.WahooAPI, queueItem.id, 'before_wahoo_recovered_download')) {
        return await completeWahooWorkoutQueueRevision(queueItem, processingOwner);
      }

      await assertWahooActiveAccountGuardCurrent(userID, accountGuard);
      logger.info('[WahooFITDownload] Recovered current FIT URL.', { queueItemId: queueItem.id });
      queueItem = { ...queueItem, FITFileURI: refreshed.FITFileURI };

      if (refreshed.workoutToken) queueItem.workoutToken = refreshed.workoutToken;

      if (refreshed.planID) queueItem.planID = refreshed.planID;

      fitFile = await downloadWahooFITFile(queueItem.FITFileURI);
    }

    const event = await EventImporterFIT.getFromArrayBuffer(toArrayBuffer(fitFile), createParsingOptions());
    event.name = event.startDate.toJSON();

    if (await shouldSkipQueueWorkForDeletedUser(userID, ServiceNames.WahooAPI, queueItem.id, 'before_event_write')) {
      return completeWahooWorkoutQueueRevision(queueItem, processingOwner, {
        resultStatus: 'skipped',
        skippedReason: 'user_deleted_or_deleting',
      });
    }

    if (!(await isClaimedWahooWorkoutQueueRevisionCurrent(queueItem, processingOwner))) {
      return completeWahooWorkoutQueueRevision(queueItem, processingOwner);
    }

    if (await isActivitySyncOutboundEcho({
      userID,
      sourceServiceName: ServiceNames.WahooAPI,
      fileBuffer: Buffer.from(fitFile),
    })) {
      logger.info('[ActivitySync] Skipped an inbound Wahoo provider echo before event persistence.', {
        userID,
        queueItemId: queueItem.id,
      });

      return completeWahooWorkoutQueueRevision(queueItem, processingOwner, {
        resultStatus: 'skipped',
        skippedReason: 'outbound_provider_echo',
      });
    }

    // Event-ID resolution persists a provider-identity reservation. Guard it
    // separately from the later event write so neither durable mutation can
    // be attributed to an account that was replaced during parsing.
    await assertWahooActiveAccountGuardCurrent(userID, accountGuard);
    reservationRequest = {
      coordinateCrossProviderCopies: true,
      userID,
      startDate: event.startDate,
      serviceName: ServiceNames.WahooAPI,
      providerEventID: queueItem.workoutID,
      providerEventIDField: 'serviceWorkoutID',
      providerEventSecondaryID: queueItem.wahooUserID,
      providerEventSecondaryIDField: 'serviceUserID',
      preferProviderIdentityEventID: true,
      assertWriteAuthorizationInTransaction: async (_db, transaction) => {
        await assertWahooActiveAccountGuardCurrentInTransaction(
          transaction,
          userID,
          accountGuard,
        );
      },
    };
    const eventID = await resolveProviderImportEventID(reservationRequest);
    reservedEventID = eventID;

    const metadata = new WahooAPIEventMetaData(
      queueItem.workoutID,
      queueItem.workoutSummaryID,
      queueItem.wahooUserID,
      queueItem.summaryUpdatedAt,
      new Date(),
      queueItem.manual,
      queueItem.edited,
      queueItem.fitnessAppID,
    );

    // Event-id migration can also outlive a disconnect/reconnect. Prove this
    // inbound item still belongs to the same connection immediately before
    // the event and original-file persistence transaction.
    if (!(await isClaimedWahooWorkoutQueueRevisionCurrent(queueItem, processingOwner))) {
      return completeWahooWorkoutQueueRevision(queueItem, processingOwner);
    }

    await assertWahooActiveAccountGuardCurrent(userID, accountGuard);
    conflictAccountGuard = accountGuard;
    conflictSource = { bytes: fitFile, format: 'fit' };

    const setEventResult = await setEvent(
      userID,
      eventID,
      event,
      metadata,
      { data: fitFile, extension: 'fit', startDate: event.startDate },
      undefined,
      undefined,
      undefined,
      {
        identityConflictSource: conflictSource,
        stageOriginalFilesUntilEventWrite: true,
        assertWriteAuthorizationInTransaction: async (_db, transaction) => {
          await assertWahooActiveAccountGuardCurrentInTransaction(
            transaction,
            userID,
            accountGuard,
          );
        },
      },
    );

    await notifyNewActivityAfterPersistence(userID, ServiceNames.WahooAPI, queueItem, setEventResult,
      event.startDate, event.endDate, activeToken.data()?.dateCreated);
    await retainWahooTrainingCompletion(
      admin.firestore(),
      userID,
      eventID,
      accountGuard,
      queueItem.workoutID,
      queueItem.planID,
      queueItem.workoutToken,
      queueItem.workoutSummaryID,
      fitActivityReferencesFromEvent(event),
      undefined,
      fitFile,
    );

    const skippedAfterDeletionStarted = await enqueueActivitySyncAfterEventPersistence({
      userID,
      eventID,
      sourceServiceName: ACTIVITY_SYNC_ROUTES[ACTIVITY_SYNC_ROUTE_IDS.WahooAPI_to_SuuntoApp].sourceServiceName,
      sourceActivityID: queueItem.workoutID,
      fromHistory: queueItem.fromHistory === true,
      setEventResult,
      sourceFileData: Buffer.from(fitFile),
    });

    if (skippedAfterDeletionStarted) {
      return completeWahooWorkoutQueueRevision(queueItem, processingOwner, {
        resultStatus: 'skipped',
        skippedReason: 'user_deleted_or_deleting',
      });
    }

    return completeWahooWorkoutQueueRevision(queueItem, processingOwner, {}, true);
  } catch (caughtError) {
    let error = caughtError;

    if (error instanceof ProviderImportDuplicateError) {
      logger.info('Skipping a verified cross-provider recording of an existing activity.', {
        serviceName: ServiceNames.WahooAPI, queueItemId: queueItem.id, eventID: error.eventID,
      });

      if (!reservationRequest || !reservedEventID || !conflictAccountGuard) {
        return failWahooWorkoutQueueRevision(queueItem, processingOwner, new ProviderImportInProgressError());
      }

      const request = reservationRequest;
      const reserved = reservedEventID;
      const guard = conflictAccountGuard;
      const duplicate = error;

      try {
        return await completeWahooWorkoutQueueRevision(queueItem, processingOwner, {
          resultStatus: 'skipped', skippedReason: 'cross_provider_duplicate', duplicateEventID: duplicate.eventID,
        }, false, async transaction => {
          await assertWahooActiveAccountGuardCurrentInTransaction(transaction, userID, guard);
          await settleProviderImportDuplicateInTransaction(admin.firestore(), transaction, request, reserved, duplicate);
        });
      } catch (completionError) {
        // A failed settlement rolls back the queue completion. Use the same claimed-worker
        // retry/deferral path to release the lease instead of acknowledging a later task as busy.
        error = completionError;
      }
    }

    if (error instanceof ProviderImportInProgressError) {
      return failWahooWorkoutQueueRevision(queueItem, processingOwner, error);
    }

    if (isActivityIdentityConflict(error)) {
      const guard = conflictAccountGuard;

      const review = guard && createProviderConflictReview(error, conflictSource, queueItem, userID, async transaction => {
        await assertWahooActiveAccountGuardCurrentInTransaction(transaction, userID, guard);

        return true;
      });

      return review ? failWahooWorkoutQueueRevision(queueItem, processingOwner, error, review)
        : failWahooWorkoutQueueRevision(queueItem, processingOwner, error);
    }

    if (isWahooReconnectRequiredError(error)) {
      return deferClaimedWahooQueueItemForReconnect(queueItem, userID, processingOwner);
    }

    if (isPendingDisconnectError(error)) {
      return deferClaimedWahooQueueItemForPendingDisconnect(queueItem, userID, processingOwner);
    }

    if (isWahooAccountUnavailableError(error)) {
      return completeWahooWorkoutQueueRevision(queueItem, processingOwner, {
        resultStatus: 'skipped',
        skippedReason: 'provider_not_connected',
      });
    }

    logger.error('Wahoo activity processing failed', {
      queueItemId: queueItem.id,
      error: getWahooErrorLogDetails(error),
    });

    return failWahooWorkoutQueueRevision(queueItem, processingOwner, getWahooRetryError(error));
  }
}
