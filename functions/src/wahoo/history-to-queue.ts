import { readHistoryNotificationConsent } from '../web-push/history-consent';
import { assertHistoryWrite, currentHistoryExecution } from '../connection-history/context';
import { type HistoryExecution, assertHistoryReservation } from '../connection-history/execution';
import * as admin from 'firebase-admin';
import { FieldValue } from 'firebase-admin/firestore';
import * as crypto from 'crypto';
import * as logger from 'firebase-functions/logger';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { ServiceNames, WahooAPIAuth2ServiceTokenInterface } from '@sports-alliance/sports-lib';
import { FUNCTIONS_MANIFEST } from '../../../shared/functions-manifest';
import type { ConnectionHistoryStatusProjection } from '../../../shared/connection-history';
import { getNextAllowedHistoryImportDate, HistoryImportResult } from '../history';
import { isServiceDisconnectPendingForUser } from '../service-disconnect-pending';
import {
  getUserDeletionGuardState,
  getUserDeletionGuardStateInTransaction,
  UserDeletionGuardReadError,
} from '../shared/user-deletion-guard';
import { getTokenData } from '../tokens';
import { ALLOWED_CORS_ORIGINS, enforceAppCheck, generateIDFromParts, hasProAccess, PRO_REQUIRED_MESSAGE } from '../utils';
import { requestWahooAPI, WahooAPIRequestError } from './auth/api';
import { SERVICE_NAME, WAHOO_API_WORKOUT_QUEUE_COLLECTION_NAME } from './constants';
import { upsertWahooWorkoutQueueItem } from './queue-store';
import { parseWahooWorkout } from './workout-payload';
import { ParsedWahooWorkout } from './workout-payload';
import { getWahooErrorLogDetails } from './error-details';
import { FUNCTION_SECRET_BINDINGS } from '../secrets';
import {
  assertWahooActiveAccountGuardCurrent,
  assertWahooActiveAccountGuardCurrentInTransaction,
  captureWahooActiveAccountGuard,
  getActiveWahooTokenSnapshot,
  normalizeWahooUserID,
  type WahooActiveAccountGuard,
} from './account';
import {
  assertWahooConnectionAvailable,
  isWahooRefreshContentionError,
  isWahooReconnectRequiredError,
  isWahooRefreshBackoffError,
} from './refresh-recovery';
import { isTerminalServiceAuthError } from '../shared/provider-operation-error';

const PAGE_SIZE = 100;
const HISTORY_LEASE_MS = 15 * 60 * 1000;

interface HistoryToQueueRequest {
  startDate: string;
  endDate: string;
  background?: boolean;
  notification?: unknown;
}

interface WahooWorkoutsResponse {
  workouts?: unknown[];
  total?: number;
  page?: number;
  per_page?: number;
}

export interface WahooHistoryImportResult extends HistoryImportResult {
  skippedCount: number;
  pagesFetched: number;
  nextPage?: number;
}

export function toWahooHistoryCallableError(error: unknown): HttpsError | null {
  if (isWahooReconnectRequiredError(error) || isTerminalServiceAuthError(error)) {
    return new HttpsError('unauthenticated', 'Reconnect Wahoo before importing history.');
  }

  if (isWahooRefreshBackoffError(error)) {
    return new HttpsError(
      'unavailable',
      'Wahoo token refresh is temporarily paused. Please retry later.',
      { retryAt: error.retryAt },
    );
  }

  if (isWahooRefreshContentionError(error)) {
    return new HttpsError('unavailable', 'Wahoo credentials are being refreshed. Please retry shortly.');
  }

  return null;
}

/** Recheck mutable lifecycle state immediately before each Wahoo history page. */
async function assertWahooHistoryProviderActionAllowed(userID: string): Promise<void> {
  const deletionGuard = await getUserDeletionGuardState(admin.firestore(), userID);

  if (deletionGuard.shouldSkip) {
    throw new HttpsError('failed-precondition', 'Account deletion is in progress.');
  }

  if (await isServiceDisconnectPendingForUser(userID, SERVICE_NAME)) {
    throw new HttpsError('failed-precondition', 'Wahoo disconnect is pending.');
  }

  await assertWahooConnectionAvailable(userID);
}

export function selectWahooHistoryPage(
  wahooUserID: string,
  workouts: unknown[],
  startDate: Date,
  endDate: Date,
): { items: ParsedWahooWorkout[]; skippedCount: number; reachedStart: boolean } {
  const items: ParsedWahooWorkout[] = [];
  let skippedCount = 0;
  let reachedStart = false;

  for (const workout of workouts) {
    const startsValue = workout && typeof workout === 'object'
      ? (workout as Record<string, unknown>).starts
      : undefined;

    const startsMs = typeof startsValue === 'string' ? Date.parse(startsValue) : Number.NaN;

    if (!Number.isFinite(startsMs)) {
      skippedCount++;
      continue;
    }

    if (startsMs < startDate.getTime()) {
      reachedStart = true;
      break;
    }

    if (startsMs > endDate.getTime()) continue;
    const parsed = parseWahooWorkout(wahooUserID, workout);

    if (!parsed) {
      skippedCount++;
      continue;
    }

    items.push(parsed);
  }

  return { items, skippedCount, reachedStart };
}

async function acquireHistoryLease(userID: string, leaseOwner: string, execution?: HistoryExecution): Promise<void> {
  const db = admin.firestore();
  const metaRef = db.collection('users').doc(userID).collection('meta').doc(SERVICE_NAME);
  const now = Date.now();
  await db.runTransaction(async (transaction) => {
    await assertHistoryWrite(transaction);
    let deletionGuard;

    try {
      deletionGuard = await getUserDeletionGuardStateInTransaction(db, transaction, userID, now);
    } catch (error) {
      throw new UserDeletionGuardReadError(userID, 'wahoo_history_lease', error);
    }

    if (deletionGuard.shouldSkip) {
      throw new HttpsError('failed-precondition', 'Account deletion is in progress.');
    }

    const meta = await transaction.get(metaRef);
    await execution?.inTransaction(transaction);
    assertHistoryReservation(meta.data(), execution?.runId);
    const currentOwner = `${meta.data()?.historyImportLeaseOwner || ''}`;
    const currentExpiry = Number(meta.data()?.historyImportLeaseExpiresAt || 0);

    if (currentOwner && currentOwner !== leaseOwner && currentExpiry > now) {
      throw new HttpsError('already-exists', 'A Wahoo history import is already running.');
    }

    transaction.set(metaRef, {
      historyImportLeaseOwner: leaseOwner,
      historyImportLeaseExpiresAt: now + HISTORY_LEASE_MS,
    }, { merge: true });
  });
}

export async function finishWahooHistoryLease(
  userID: string,
  leaseOwner: string,
  startDate: Date,
  endDate: Date,
  processedCount: number,
  completed: boolean,
  accountGuard?: WahooActiveAccountGuard | null,
): Promise<void> {
  const db = admin.firestore();
  const metaRef = db.collection('users').doc(userID).collection('meta').doc(SERVICE_NAME);
  await db.runTransaction(async (transaction) => {
    await assertHistoryWrite(transaction);
    let deletionGuard;

    try {
      deletionGuard = await getUserDeletionGuardStateInTransaction(db, transaction, userID);
    } catch (error) {
      throw new UserDeletionGuardReadError(userID, 'wahoo_history_finish', error);
    }

    if (deletionGuard.shouldSkip) return;

    const snapshot = await transaction.get(metaRef);

    if (`${snapshot.data()?.historyImportLeaseOwner || ''}` !== leaseOwner) return;
    let accountIsCurrent = true;

    if (accountGuard) {
      try {
        await assertWahooActiveAccountGuardCurrentInTransaction(
          transaction,
          userID,
          accountGuard,
        );
      } catch {
        accountIsCurrent = false;
      }
    }

    const update: Record<string, unknown> = {
      historyImportLeaseOwner: FieldValue.delete(),
      historyImportLeaseExpiresAt: FieldValue.delete(),
    };

    if (completed && accountIsCurrent) {
      if (!currentHistoryExecution()) {
        update.connectionHistoryReservation = FieldValue.delete(); update.connectionHistoryReservationExpiresAt = FieldValue.delete();
      }

      update.didLastHistoryImport = currentHistoryExecution()?.cooldownStartedAtMs ?? Date.now();
      update.lastHistoryImportStartDate = startDate.getTime();
      update.lastHistoryImportEndDate = endDate.getTime();
      update.processedActivitiesFromLastHistoryImportCount = processedCount;
    }

    transaction.set(metaRef, update, { merge: true });
  });
}

export async function importWahooHistory(
  userID: string,
  startDate: Date,
  endDate: Date,
  options: { execution?: HistoryExecution; page?: number; singlePage?: boolean; processedCountOffset?: number } = {},
): Promise<WahooHistoryImportResult> {
  if (await isServiceDisconnectPendingForUser(userID, SERVICE_NAME)) {
    throw new HttpsError('failed-precondition', 'Wahoo disconnect is pending.');
  }

  const leaseOwner = crypto.randomUUID();
  await acquireHistoryLease(userID, leaseOwner, options.execution);

  const stats: WahooHistoryImportResult = {
    successCount: 0,
    failureCount: 0,
    processedBatches: 0,
    failedBatches: 0,
    skippedCount: 0,
    pagesFetched: 0,
  };

  let completed = false;
  let historyAccountGuard: WahooActiveAccountGuard | null = null;

  try {
    const initialTokenSnapshot = await getActiveWahooTokenSnapshot(userID);
    const providerUserId = initialTokenSnapshot.id;
    {
      let page = options.page ?? 1;
      let reachedStart = false;

      while (!reachedStart) {
        // Wahoo rotates refresh tokens and limits unrevoked tokens. Re-read and refresh
        // immediately before the API request so this call always uses the newest token.
        await options.execution?.beforeRequest();
        const currentTokenSnapshot = await getActiveWahooTokenSnapshot(userID, providerUserId);
        const token = await getTokenData(currentTokenSnapshot, ServiceNames.WahooAPI, false) as WahooAPIAuth2ServiceTokenInterface;

        if (normalizeWahooUserID(token.wahooUserID) !== providerUserId) {
          throw new HttpsError('unauthenticated', 'Reconnect Wahoo before importing history.');
        }

        const pageAccountGuard = await captureWahooActiveAccountGuard(userID, providerUserId);
        historyAccountGuard = pageAccountGuard;

        const providerRequestGuard = await captureWahooActiveAccountGuard(
          userID,
          providerUserId,
          token.accessToken,
        );

        await assertWahooHistoryProviderActionAllowed(userID);
        await assertWahooActiveAccountGuardCurrent(userID, providerRequestGuard);
        let response: WahooWorkoutsResponse;

        try {
          response = (await requestWahooAPI<WahooWorkoutsResponse>(
            token.accessToken,
            `/v1/workouts?page=${page}&per_page=${PAGE_SIZE}`,
          )).data;
        } catch (error) {
          if (error instanceof WahooAPIRequestError && error.statusCode === 429) {
            throw new HttpsError('resource-exhausted', 'Wahoo rate limit reached. Try again after the reset window.', {
              retryAfterSeconds: error.resetAfterSeconds,
            });
          }

          throw error;
        }

        await assertWahooActiveAccountGuardCurrent(userID, pageAccountGuard);
        stats.pagesFetched++;
        const workouts = Array.isArray(response.workouts) ? response.workouts : [];

        if (options.execution && workouts.length > PAGE_SIZE) throw new Error('Wahoo returned more workouts than the requested page limit.');
        const selectedPage = selectWahooHistoryPage(token.wahooUserID, workouts, startDate, endDate);
        stats.skippedCount += selectedPage.skippedCount;
        reachedStart = selectedPage.reachedStart;

        for (const parsed of selectedPage.items) {
          const id = await generateIDFromParts([parsed.wahooUserID, parsed.workoutID]);

          if (options.execution?.retainedFailedChildPaths?.has(`${WAHOO_API_WORKOUT_QUEUE_COLLECTION_NAME}/${id}`)) {
            stats.skippedCount++; continue;
          }

          try {
            const queued = await upsertWahooWorkoutQueueItem({
              ...parsed,
              id,
              firebaseUserID: userID,
              fromHistory: true,
              ...(options.execution ? { connectionHistoryRunId: options.execution.runId } : {}),
            }, 'deferred', async transaction => {
              await options.execution?.inTransaction(transaction);
              await assertWahooActiveAccountGuardCurrentInTransaction(
                transaction,
                userID,
                pageAccountGuard,
              );

              if (!options.execution) {
                const meta = await transaction.get(admin.firestore().collection('users').doc(userID).collection('meta').doc(SERVICE_NAME));
                const lease = meta.data();

                if (lease?.historyImportLeaseOwner !== leaseOwner || Number(lease?.historyImportLeaseExpiresAt) <= Date.now()
                  || !Number.isFinite(lease?.historyImportLeaseExpiresAt)) {
                  throw new HttpsError('already-exists', 'This Wahoo history import is no longer active. Please retry.');
                }
              }
            }, options.execution ? undefined : leaseOwner);

            options.execution?.onQueued(`wahooAPIWorkoutQueue/${id}`);

            if (queued.queued) stats.successCount++;
            else stats.skippedCount++;
          } catch (error) {
            // A queue transaction can lose the account generation after the
            // page-level check. Do not reduce that lifecycle fence to an
            // ordinary per-item failure and continue through the old page.
            await assertWahooActiveAccountGuardCurrent(userID, pageAccountGuard);

            if (options.execution || (error instanceof HttpsError && error.code === 'already-exists')) throw error;
            stats.failureCount++;
            logger.error('Could not queue a Wahoo history item', {
              userID,
              workoutID: parsed.workoutID,
              error: getWahooErrorLogDetails(error),
            });
          }
        }

        stats.processedBatches++;
        const total = Number(response.total || 0);
        const isLastPage = workouts.length < PAGE_SIZE || (total > 0 && page * PAGE_SIZE >= total);

        if (isLastPage || reachedStart) break;
        page++;

        if (options.singlePage) { stats.nextPage = page; break; }
      }
    }

    completed = true;

    return stats;
  } finally {
    await finishWahooHistoryLease(
      userID,
      leaseOwner,
      startDate,
      endDate,
      stats.successCount + (options.processedCountOffset || 0),
      completed,
      historyAccountGuard,
    );
  }
}

export const addWahooAPIHistoryToQueue = onCall({
  region: FUNCTIONS_MANIFEST.addWahooAPIHistoryToQueue.region,
  secrets: FUNCTION_SECRET_BINDINGS.addWahooAPIHistoryToQueue,
  cors: ALLOWED_CORS_ORIGINS,
  memory: '512MiB',
  timeoutSeconds: 540,
  maxInstances: 10,
}, async (request): Promise<{ result: string; stats?: WahooHistoryImportResult; historyImport?: ConnectionHistoryStatusProjection }> => {
  enforceAppCheck(request);

  if (!request.auth) throw new HttpsError('unauthenticated', 'User must be authenticated.');

  if (!(await hasProAccess(request.auth.uid))) throw new HttpsError('permission-denied', PRO_REQUIRED_MESSAGE);
  const { startDate: startValue, endDate: endValue, background, notification: notificationValue } = (request.data || {}) as HistoryToQueueRequest;

  if (background !== undefined && typeof background !== 'boolean') {
    throw new HttpsError('invalid-argument', 'Invalid background option.');
  }

  const startDate = new Date(startValue);
  const endDate = new Date(endValue);

  if (!Number.isFinite(startDate.getTime()) || !Number.isFinite(endDate.getTime())) {
    throw new HttpsError('invalid-argument', 'No valid start and/or end date was provided.');
  }

  if (startDate > endDate) throw new HttpsError('invalid-argument', 'Start date is after the end date.');
  const notification = readHistoryNotificationConsent(notificationValue, request.rawRequest?.get?.('origin'), request.auth.token?.impersonatedBy);

  if (notification && background !== true) throw new HttpsError('invalid-argument', 'Notifications require a background import.');

  if (background === true) {
    const { startManualActivityHistory } = await import('../connection-history/manual-activity');
    const historyImport = await startManualActivityHistory(request.auth.uid, SERVICE_NAME, startDate, endDate, ...(notification ? [notification] as const : [] as const));

    return { result: 'History import accepted', historyImport };
  }

  const nextAllowedDate = await getNextAllowedHistoryImportDate(request.auth.uid, SERVICE_NAME);

  if (nextAllowedDate && nextAllowedDate > new Date()) {
    throw new HttpsError('permission-denied', `History import is not allowed until ${nextAllowedDate.toISOString()}`);
  }

  let stats: WahooHistoryImportResult;

  try {
    stats = await importWahooHistory(request.auth.uid, startDate, endDate);
  } catch (error) {
    const callableError = toWahooHistoryCallableError(error);

    if (callableError) throw callableError;
    throw error;
  }

  return { result: 'Wahoo history items added to queue', stats };
});
