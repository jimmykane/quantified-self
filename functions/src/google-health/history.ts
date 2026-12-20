import { createHash, randomUUID } from 'node:crypto';
import * as admin from 'firebase-admin';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { GOOGLE_HEALTH_HISTORY_DAYS, GOOGLE_HEALTH_IMPORT_ENABLED } from '../../../shared/google-health';
import { HistoryLifecycleChangedError, type HistoryExecution } from '../connection-history/execution';
import type { ConnectionHistoryRun, HistoryStep } from '../connection-history/model';
import { replacesSupersededHistoryWork } from '../connection-history/queue-replacement';
import type { GoogleHealthWorkoutQueueItem } from '../queue/queue-item.interface';
import { getActiveRevisionProcessingLease } from '../queue/revision-processing-lease';
import { getExpireAtTimestamp, TTL_CONFIG } from '../shared/ttl-config';
import { GoogleHealthError, type GoogleHealthClient } from './client';
import { GOOGLE_HEALTH_WORKOUT_QUEUE, googleExerciseTypeSchema } from './constants';
import { withGoogleHealthClient } from './request';

const platforms = new Set([
  'FITBIT', 'HEALTH_CONNECT', 'HEALTH_KIT', 'FIT', 'FITBIT_WEB_API', 'NEST', 'GOOGLE_WEB_API', 'GOOGLE_PARTNER_INTEGRATION',
]);

const DAY_MS = 86400000;
export const civilDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function googleHistoryWindow(startMs: number, endMs: number) {
  const startDay = civilDay(startMs);
  // Calendar labels, even on days whose physical duration is 23 or 25 hours.
  const endDay = civilDay(endMs + DAY_MS);

  if (startMs > endMs || Date.parse(endDay) - Date.parse(startDay) > GOOGLE_HEALTH_HISTORY_DAYS * DAY_MS) {
    throw new RangeError('Invalid Google Health history interval.');
  }

  return { startDay, endDay };
}

type Exercise = Awaited<ReturnType<GoogleHealthClient['listExercises']>>['points'][number];

export function completedExercises(points: Exercise[], startDay: string, endDay: string, now: number) {
  const workouts = new Map<string, Exercise>();

  for (const point of points) {
    const interval = point.exercise.interval;

    if (!interval?.endTime) continue;
    const start = Date.parse(interval.startTime ?? '');
    const end = Date.parse(interval.endTime);
    const offset = interval.startUtcOffset ?? '0s';

    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || !/^-?\d{1,5}s$/.test(offset)) {
      throw new GoogleHealthError('malformed');
    }

    const civilStart = new Date(start + Number(offset.slice(0, -1)) * 1000).toISOString();
    const day = civilStart.slice(0, startDay.length);

    if (day >= startDay && day < endDay && end <= now) workouts.set(point.id, point);
  }

  return [...workouts.values()];
}

export function googleWorkoutKey(uid: string, accountKey: string, workoutID: string) {
  return createHash('sha256').update(JSON.stringify([ServiceNames.GoogleHealthAPI, uid, accountKey, workoutID])).digest('hex');
}

/** Only server-selected fields may enter the shared workout queue. */
export function googleWorkoutEntry(
  { userID, providerUserId }: Pick<HistoryExecution, 'userID' | 'providerUserId'>,
  { id, exercise, dataSource }: Exercise, now: number,
  origin: { connectionHistoryRunId: string; fromHistory: true }
    | { liveConnection: NonNullable<GoogleHealthWorkoutQueueItem['liveConnection']>; liveChangeAt: number },
) {
  const db = admin.firestore();
  const key = googleWorkoutKey(userID, providerUserId, id);

  const data: GoogleHealthWorkoutQueueItem = {
    id: key, firebaseUserID: userID, googleHealthAccountKey: providerUserId, workoutID: id,
    ...origin, queueRevision: randomUUID(),
    dateCreated: now, processed: false, dispatchedToCloudTask: null, retryCount: 0, totalRetryCount: 0,
    expireAt: getExpireAtTimestamp(TTL_CONFIG.QUEUE_ITEM_IN_DAYS),
  };

  if (exercise.exerciseMetadata?.hasGps !== undefined) data.hasGps = exercise.exerciseMetadata.hasGps;

  const exerciseType = googleExerciseTypeSchema.safeParse(exercise.exerciseType).data;

  if (exerciseType) data.exerciseType = exerciseType;

  if (dataSource?.platform && platforms.has(dataSource.platform)) data.sourcePlatform = dataSource.platform;

  return { ref: db.collection(GOOGLE_HEALTH_WORKOUT_QUEUE).doc(key), data };
}

/** One bounded page and one transaction. Replaying a page must recover all child paths. */
export async function importGoogleHealthPage(run: ConnectionHistoryRun, step: HistoryStep, execution: HistoryExecution) {
  const { startDay, endDay } = googleHistoryWindow(run.startMs, run.endMs);
  const page = await withGoogleHealthClient(execution, (api, owner) => api.listExercises(owner, startDay, endDay, step.pageToken));
  const now = Date.now();
  const db = admin.firestore();

  const entries = completedExercises(page.points, startDay, endDay, now)
    .map(point => googleWorkoutEntry(run, point, now, { connectionHistoryRunId: run.id, fromHistory: true }))
    .filter(({ ref }) => !execution.retainedFailedChildPaths?.has(ref.path));

  let count = 0;

  if (entries.length) {
    const admitted = await db.runTransaction(async tx => {
      if (!GOOGLE_HEALTH_IMPORT_ENABLED) throw new HistoryLifecycleChangedError();
      await execution.inTransaction(tx);
      const snapshots = await tx.getAll(...entries.map(entry => entry.ref));
      // A worker can finish before the coordinator checkpoints the page. A failed
      // row moves out of the live queue and must stay failed until an explicit retry.
      const missing = snapshots.filter(row => !row.exists).map(row => db.collection('failed_jobs').doc(row.id));

      const failures = missing.length ? await tx.getAll(...missing, {
        fieldMask: ['originalCollection', 'connectionHistoryRunId', 'connectionHistoryPage'],
      }) : [];

      const failedPages = new Map(failures.filter(row => row.get('originalCollection') === GOOGLE_HEALTH_WORKOUT_QUEUE
        && row.get('connectionHistoryRunId') === run.id).map(row => [row.id, row.get('connectionHistoryPage')]));

      const scheduled = entries.filter(({ ref, data }, index) => {
        if (failedPages.has(ref.id)) return failedPages.get(ref.id) === step.page;
        const previous = snapshots[index].data();

        if (previous) {
          if (previous.firebaseUserID !== data.firebaseUserID || previous.googleHealthAccountKey !== data.googleHealthAccountKey
            || previous.workoutID !== data.workoutID) throw new HistoryLifecycleChangedError();

          // A replay must recover this page's children, but a later overlapping page must not charge them twice.
          if (previous.connectionHistoryRunId === run.id) return previous.connectionHistoryPage === step.page;

          if (previous.liveConnection && previous.processed && previous.skippedReason) {
            // A live refusal does not consume an explicit owner's import request.
            if (!execution.reimportCompletedActivities) return false;
          } else if (!replacesSupersededHistoryWork(previous, { ...data, reimportCompletedActivities: execution.reimportCompletedActivities })) return false;
        }

        tx.set(ref, { ...data, connectionHistoryPage: step.page, ...getActiveRevisionProcessingLease(previous, now) });

        return true;
      });

      if (scheduled.length) {
        tx.set(db.doc(`users/${run.userID}/meta/${run.serviceName}`), {
          didLastHistoryImport: execution.cooldownStartedAtMs,
          lastHistoryImportStartDate: run.startMs,
          lastHistoryImportEndDate: run.endMs,
          processedActivitiesFromLastHistoryImportCount: step.count + scheduled.length,
        }, { merge: true });
      }

      return scheduled;
    });

    count = admitted.length;

    for (const { ref } of admitted) execution.onQueued(ref.path);

    if (count) {
      const { dispatchConnectionHistoryWorkoutBatch } = await import('../queue');
      await dispatchConnectionHistoryWorkoutBatch(execution, admitted.map(({ ref }) => ref.id));
    }
  }

  return page.nextPageToken
    ? { count, nextStartMs: run.startMs, nextPage: step.page + 1, nextPageToken: page.nextPageToken }
    : { count, nextStartMs: run.endMs + 1, nextPage: 1 };
}
