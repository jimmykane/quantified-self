import { randomUUID } from 'node:crypto';
import * as admin from 'firebase-admin';
import { GoogleHealthAPIEventMetaData, ServiceNames } from '@sports-alliance/sports-lib';
import { GOOGLE_HEALTH_IMPORT_ENABLED } from '../../../shared/google-health';
import { currentHistoryExecution, withLiveWriteGuard } from '../connection-history/context';
import { HistoryLifecycleChangedError } from '../connection-history/execution';
import { resolveProviderImportTarget } from '../queue/provider-event-id';
import type { GoogleHealthWorkoutQueueItem } from '../queue/queue-item.interface';
import { getActiveRevisionProcessingLease } from '../queue/revision-processing-lease';
import { deferWorkoutQueueItemForTokenRefreshContention } from '../queue/token-refresh-contention';
import { increaseRetryCountForQueueItem, markQueueItemSkipped, moveToDeadLetterQueue, QueueResult, updateToProcessed } from '../queue-utils';
import { ActivityIdentityConflictError, isActivityIdentityConflict } from '../shared/activity-identity-conflict';
import { ProviderImportDuplicateError } from '../shared/provider-import-duplicate';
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
    || execution.userID !== userID || execution.providerUserId !== googleHealthAccountKey || !GOOGLE_HEALTH_IMPORT_ENABLED) {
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

    if (execution.runId) await readIdentity(tx);
    tx.update(ref, { processingOwner: owner, processingRevision: queueRevision, processingLeaseExpiresAt: Date.now() + GOOGLE_WORKOUT_LEASE_MS });

    // Discovery may have corrected the listing since the task read its snapshot.
    return { exerciseType: current?.exerciseType, hasGps: current?.hasGps, sourcePlatform: current?.sourcePlatform };
  });

  if (claim === 'stale') return QueueResult.Processed;

  if (claim === 'busy') return QueueResult.Failed;
  item.processingOwner = owner;
  item.processingRevision = queueRevision;

  let target: string;

  const assertWriteAuthorizationInTransaction = async (_db: admin.firestore.Firestore, tx: admin.firestore.Transaction) => {
    await execution.inTransaction(tx);
    const current = (await tx.get(ref)).data();

    if (!GOOGLE_HEALTH_IMPORT_ENABLED || !matches(current) || getActiveRevisionProcessingLease(current)?.processingOwner !== owner) {
      throw new HistoryLifecycleChangedError();
    }

    const retained = (await readIdentity(tx)).get('eventID');

    if (retained && retained !== target) throw new ActivityIdentityConflictError();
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
    target = await generateEventID(userID, recording.event.startDate);

    const { eventID, matchedMetadata } = await resolveProviderImportTarget({
      userID, startDate: recording.event.startDate, serviceName, providerEventID: workoutID, providerEventIDField: 'serviceWorkoutID',
      providerEventSecondaryID: googleHealthAccountKey, providerEventSecondaryIDField: 'serviceUserID',
      privateImportKey: ref.id,
      assertWriteAuthorizationInTransaction,
    });

    target = eventID;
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
    await setEvent(userID, eventID, event, metadata,
      { data: bytes, extension: 'tcx', startDate: event.startDate, privateWorkout: true, googleHealthExerciseType: exerciseType },
      undefined, undefined, undefined, { stageOriginalFilesUntilEventWrite: true, assertWriteAuthorizationInTransaction,
        privateImportIdentity: identity, googleExactCopySport: originalTcxSport });

    return updateToProcessed(item, undefined, { resultStatus: 'success' });
  } catch (error) {
    if (error instanceof HistoryLifecycleChangedError) throw error;

    if (error instanceof TokenRefreshInProgressError) {
      return deferWorkoutQueueItemForTokenRefreshContention({
        serviceName, queueItem: item, userID, phase: 'google_health_workout_refresh', logPrefix: 'GoogleHealthWorkout',
        isCurrent: current => matches(current) && current.processingOwner === owner, taskRecoveryGeneration,
      });
    }

    if (error instanceof ProviderImportDuplicateError) {
      // The queue expires. Remember the retained event so a later notification respects owner deletion.
      await admin.firestore().runTransaction(async tx => {
        await assertWriteAuthorizationInTransaction(admin.firestore(), tx);
        tx.set(identity, { eventID: error.eventID }, { merge: true });
      });

      return markQueueItemSkipped(item, undefined, 'cross_provider_duplicate', { duplicateEventID: error.eventID });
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
