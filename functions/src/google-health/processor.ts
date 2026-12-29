import { randomUUID } from 'node:crypto';
import * as admin from 'firebase-admin';
import { GoogleHealthAPIEventMetaData, ServiceNames } from '@sports-alliance/sports-lib';
import { z } from 'zod';
import { currentHistoryExecution, withLiveWriteGuard } from '../connection-history/context';
import { HistoryLifecycleChangedError } from '../connection-history/execution';
import { assertProviderImportDuplicateCurrentInTransaction, providerImportReservationRef, resolveProviderImportTarget } from '../queue/provider-event-id';
import type { GoogleHealthWorkoutQueueItem } from '../queue/queue-item.interface';
import { getActiveRevisionProcessingLease } from '../queue/revision-processing-lease';
import { deferWorkoutQueueItemForTokenRefreshContention } from '../queue/token-refresh-contention';
import { increaseRetryCountForQueueItem, markQueueItemSkipped, moveToDeadLetterQueue, QueueResult, updateToProcessed } from '../queue-utils';
import { ActivityIdentityConflictError, isActivityIdentityConflict } from '../shared/activity-identity-conflict';
import { ProviderImportDuplicateError, ProviderImportInProgressError } from '../shared/provider-import-duplicate';
import { TerminalServiceAuthError, TokenRefreshInProgressError } from '../tokens';
import { generateEventID, setEvent, UsageLimitExceededError } from '../utils';
import { GoogleHealthError } from './client';
import { GOOGLE_HEALTH_WORKOUT_QUEUE, GOOGLE_WORKOUT_LEASE_MS, googleExerciseTypeSchema } from './constants';
import { googleWorkoutKey } from './history';
import { googleImportIdentity, googleLiveExecution, liveGeneration } from './live';
import { withGoogleHealthClient, type GoogleExecution } from './request';
import { downloadGoogleRecording, InvalidGoogleRecording, parseGoogleRecording } from './workout';

const serviceName = ServiceNames.GoogleHealthAPI;

// Preserve this control-flow signal across the shared event writer, including a deletion during staging.
class GoogleExerciseRemoved extends HistoryLifecycleChangedError {}

export async function processGoogleHealthWorkout(item: GoogleHealthWorkoutQueueItem, taskRecoveryGeneration?: number): Promise<QueueResult> {
  const history = currentHistoryExecution();

  if (history && !item.liveConnection) {
    try {
      return await processRecording(item, history, taskRecoveryGeneration);
    } catch (error) {
      if (!(error instanceof GoogleExerciseRemoved)) throw error;

      return markQueueItemSkipped(item, undefined, 'google_removed');
    }
  }

  const generation = liveGeneration.safeParse(item.liveConnection);

  if (history || item.connectionHistoryRunId || item.fromHistory || !generation.success || !item.ref) return QueueResult.Failed;
  const execution = googleLiveExecution(item.firebaseUserID, item.googleHealthAccountKey, generation.data, item.ref.id);

  try {
    return await withLiveWriteGuard(execution.inTransaction, () => processRecording(item, execution, taskRecoveryGeneration));
  } catch (error) {
    if (!(error instanceof HistoryLifecycleChangedError)) throw error;

    return markQueueItemSkipped(item, undefined, 'google_live_superseded');
  }
}

async function processRecording(item: GoogleHealthWorkoutQueueItem, execution: GoogleExecution, taskRecoveryGeneration?: number) {
  const { ref, firebaseUserID: userID, workoutID, googleHealthAccountKey, queueRevision } = item;
  // A snapshot can contain another invocation's lease. Only use our own claim.
  delete item.processingOwner;
  delete item.processingRevision;

  if (!ref || ref.parent.id !== GOOGLE_HEALTH_WORKOUT_QUEUE || !queueRevision
    || ref.id !== googleWorkoutKey(userID, googleHealthAccountKey, workoutID)
    || execution.serviceName !== serviceName || execution.runId !== item.connectionHistoryRunId
    || execution.userID !== userID || execution.providerUserId !== googleHealthAccountKey) {
    throw new HistoryLifecycleChangedError();
  }

  const owner = randomUUID();
  const identity = googleImportIdentity(userID, ref.id);

  // History may already have queued the exercise when a deletion arrives.
  const readIdentity = async (tx: admin.firestore.Transaction) => {
    const link = await tx.get(identity);
    const removed = link.get('removedGeneration');

    if (execution.runId && removed) {
      const connection = await tx.get(admin.firestore().doc(`users/${userID}/meta/${serviceName}`));

      if (connection.get('connectionStateGeneration') === removed) throw new GoogleExerciseRemoved();
    }

    return link;
  };

  const matches = (current: admin.firestore.DocumentData | undefined) => !!current && !current.processed
    && current.queueRevision === queueRevision && current.connectionHistoryRunId === execution.runId
    && current.firebaseUserID === userID && current.workoutID === workoutID && current.googleHealthAccountKey === googleHealthAccountKey;

  const claim = await admin.firestore().runTransaction(async tx => {
    await execution.inTransaction(tx);
    const current = (await tx.get(ref)).data();

    if (!matches(current)) return 'stale';

    if (getActiveRevisionProcessingLease(current)) return 'busy';

    const linked = await readIdentity(tx);
    tx.update(ref, { processingOwner: owner, processingRevision: queueRevision, processingLeaseExpiresAt: Date.now() + GOOGLE_WORKOUT_LEASE_MS });

    // Discovery may have corrected the listing since the task read its snapshot.
    return { exerciseType: current?.exerciseType, hasGps: current?.hasGps, sourcePlatform: current?.sourcePlatform,
      linkedEventID: z.string().regex(/^[a-f0-9]{64}$/).safeParse(linked.get('eventID')).data };
  });

  if (claim === 'stale') return QueueResult.Processed;

  if (claim === 'busy') return QueueResult.Failed;
  item.processingOwner = owner;
  item.processingRevision = queueRevision;

  let target = '';
  let primaryEventID: string;
  let expectedStartMs: number;

  const assertWriteAuthorizationInTransaction = async (_db: admin.firestore.Firestore, tx: admin.firestore.Transaction) => {
    await execution.inTransaction(tx);
    const current = (await tx.get(ref)).data();

    if (!matches(current) || getActiveRevisionProcessingLease(current)?.processingOwner !== owner) {
      throw new HistoryLifecycleChangedError();
    }

    const retained = (await readIdentity(tx)).get('eventID');

    if (retained && retained !== target) throw new ActivityIdentityConflictError();
    // A verified alias can only be reused while the retained event still exists at the recorded start.

    if (target !== primaryEventID) {
      const existing = await tx.get(_db.doc(`users/${userID}/events/${target}`));

      if (!existing.exists || existing.get('startDate') !== expectedStartMs || existing.get('privateWorkout') === true) throw new ActivityIdentityConflictError();
    }
  };

  try {
    const listedType = googleExerciseTypeSchema.safeParse(claim.exerciseType).data;

    const recording = await downloadGoogleRecording(claim.hasGps,
      partial => withGoogleHealthClient(execution, api => api.exportTcx(workoutID, partial)), listedType);

    // A notification can beat Google's sample upload. Use the existing scheduled retry path.
    if ((!recording || !Object.keys(recording.samples).length) && item.liveConnection && item.retryCount < 2) {
      throw new GoogleHealthError('unavailable');
    }

    if (!recording) return markQueueItemSkipped(item, undefined, 'google_summary_only');

    // Reject a moved native ID inside the reservation transaction, before it takes a second start-time slot.
    expectedStartMs = +recording.event.startDate;
    primaryEventID = await generateEventID(userID, recording.event.startDate);
    target = claim.linkedEventID ?? primaryEventID;
    let matchedMetadata: admin.firestore.DocumentData | undefined;

    if (target === primaryEventID) {
      const resolved = await resolveProviderImportTarget({
        coordinateCrossProviderCopies: true,
        userID, startDate: recording.event.startDate, serviceName, providerEventID: workoutID, providerEventIDField: 'serviceWorkoutID',
        providerEventSecondaryID: googleHealthAccountKey, providerEventSecondaryIDField: 'serviceUserID',
        privateImportKey: ref.id,
        assertWriteAuthorizationInTransaction,
      });

      target = resolved.eventID;
      matchedMetadata = resolved.matchedMetadata;
    }

    // A repeat listing may omit the code. Only then replay the same bytes with the
    // verified previous code so derived metrics and the saved sport stay in sync.
    const exerciseType = listedType ?? googleExerciseTypeSchema.safeParse(matchedMetadata?.exerciseType).data;
    const classified = exerciseType && !listedType ? await parseGoogleRecording(recording.bytes, exerciseType) : recording;

    if (!classified || +classified.event.startDate !== +recording.event.startDate) throw new InvalidGoogleRecording();
    const { event, bytes, samples, originalTcxSport } = classified;
    const source = new GoogleHealthAPIEventMetaData(workoutID, googleHealthAccountKey, new Date());
    const details: Pick<GoogleHealthWorkoutQueueItem, 'sourcePlatform' | 'exerciseType'> = {};

    if (exerciseType) details.exerciseType = exerciseType;

    if (claim.sourcePlatform) details.sourcePlatform = claim.sourcePlatform;

    const metadata = { serviceName, toJSON: () => ({ ...source.toJSON(), samples, ...details }) };
    await setEvent(userID, target, event, metadata,
      { data: bytes, extension: 'tcx', startDate: event.startDate, privateWorkout: true, googleHealthExerciseType: exerciseType },
      undefined, undefined, undefined, { stageOriginalFilesUntilEventWrite: true, assertWriteAuthorizationInTransaction,
        privateImportIdentity: identity, googleExactCopySport: originalTcxSport });

    return updateToProcessed(item, undefined, { resultStatus: 'success' });
  } catch (caughtError) {
    let error = caughtError;

    if (error instanceof ProviderImportDuplicateError) {
      // The queue expires. Remember the retained event so a later notification respects owner deletion.
      const duplicate = error;
      const previousTarget = target;
      target = duplicate.eventID;
      const db = admin.firestore();

      try {
        return await updateToProcessed(item, undefined, {
          resultStatus: 'skipped', skippedReason: 'cross_provider_duplicate', duplicateEventID: duplicate.eventID,
        }, {
          userID,
          isCurrent: current => matches(current) && getActiveRevisionProcessingLease(current)?.processingOwner === owner,
          throwOnFailure: true,
          beforeComplete: async tx => {
            await assertProviderImportDuplicateCurrentInTransaction(db, tx, userID, primaryEventID, duplicate);
            await assertWriteAuthorizationInTransaction(db, tx);

            if (previousTarget !== target) {
              const reservationRef = await providerImportReservationRef(db, { userID, serviceName }, primaryEventID);
              const reservation = await tx.get(reservationRef);
              const entries = Object.entries(reservation.get('providerIdentities') ?? {});

              if (reservation.get('privateImportKey') !== ref.id || entries.length !== 1) throw new ActivityIdentityConflictError();
              const [key, rawEntry] = entries[0];
              const entry = z.object({ eventID: z.string() }).passthrough().safeParse(rawEntry);

              if (!entry.success || entry.data.eventID !== previousTarget) throw new ActivityIdentityConflictError();
              tx.set(reservationRef, { providerIdentities: { [key]: { ...entry.data, eventID: target } } }, { merge: true });
            }

            tx.set(identity, { eventID: target }, { merge: true });
          },
        });
      } catch (settlementError) {
        // Retry through the claimed queue revision path if the copy changed during settlement.
        error = settlementError;
      }
    }

    if (error instanceof HistoryLifecycleChangedError) throw error;

    if (error instanceof TokenRefreshInProgressError) {
      return deferWorkoutQueueItemForTokenRefreshContention({
        serviceName, queueItem: item, userID, phase: 'google_health_workout_refresh', logPrefix: 'GoogleHealthWorkout',
        isCurrent: current => matches(current) && current.processingOwner === owner, taskRecoveryGeneration,
      });
    }

    if (error instanceof ProviderImportInProgressError) {
      return increaseRetryCountForQueueItem(item, error, 1, undefined, 'PROVIDER_IMPORT_IN_PROGRESS');
    }

    const fail = (context: string) => moveToDeadLetterQueue(item, new Error(context), undefined, context);

    if (isActivityIdentityConflict(error)) return fail('ACTIVITY_IDENTITY_CONFLICT');

    if (error instanceof UsageLimitExceededError) return fail('USAGE_LIMIT_EXCEEDED');
    const code = error instanceof GoogleHealthError ? error.code : '';

    if (error instanceof TerminalServiceAuthError || ['forbidden', 'expired', 'account_not_linked', 'missing_scope'].includes(code)) {
      return fail('PERMISSION_MISSING');
    }

    if (error instanceof InvalidGoogleRecording || ['too_large', 'malformed', 'invalid_id'].includes(code)) {
      return fail('INVALID_GOOGLE_HEALTH_RECORDING');
    }

    return increaseRetryCountForQueueItem(item, new Error(code || 'Google Health import failed.'), 1, undefined, 'GOOGLE_HEALTH_IMPORT_FAILED');
  }
}
