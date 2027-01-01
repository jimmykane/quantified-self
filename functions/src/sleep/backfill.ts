import { FieldValue } from 'firebase-admin/firestore';
import { HistoryUnavailableError, type HistoryExecution, assertHistoryReservation } from '../connection-history/execution';
import type { HistoryResource } from '../../../shared/connection-history';
import * as admin from 'firebase-admin';
import * as logger from 'firebase-functions/logger';
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/v2/https';
import { z } from 'zod';
import { ServiceNames } from '@sports-alliance/sports-lib';
import {
    SLEEP_PROVIDERS,
    SLEEP_SYNC_STATE_COLLECTION_ID,
    SLEEP_SYNC_STATUSES,
    SleepSyncState,
    SleepProvider,
} from '../../../shared/sleep';
import {
    getHealthBackfillStartMs,
    normalizeSleepBackfillDateRange,
    GARMIN_SLEEP_BACKFILL_REQUIRED_PERMISSIONS,
    getSleepBackfillCooldownMs,
    getSleepBackfillWindowDays,
    SleepBackfillQueueResponse,
} from '../../../shared/sleep-backfill';
import { FUNCTIONS_MANIFEST } from '../../../shared/functions-manifest';
import { ALLOWED_CORS_ORIGINS, enforceAppCheck, hasProAccess, PRO_REQUIRED_MESSAGE } from '../utils';
import { getTokenData } from '../tokens';
import { isSleepProviderEnabled, isSleepSyncUserAllowed } from './provider-flags';
import { addSleepSyncQueueItem } from './queue';
import { updateSleepSyncState } from './writer';
import * as requestPromise from '../request-helper';
import { GARMIN_API_TOKENS_COLLECTION_NAME } from '../garmin/constants';
import {
    getUserDeletionGuardState,
    getUserDeletionGuardStateInTransaction,
    UserDeletionGuardReadError,
} from '../shared/user-deletion-guard';
import { getActiveCOROSTokenSnapshot } from '../coros/account';
import { isServiceUnavailableForSyncForUser } from '../service-connection-meta';
import { FUNCTION_SECRET_BINDINGS } from '../secrets';
import { chunkCOROSInclusiveTimestampRange } from '../coros/date-range';
import { suuntoHistoryWindowDays, SUUNTO_HISTORY_WINDOWS_PER_BATCH } from '../suunto/history-windows';
import { isSuuntoHealthSyncEnabled } from '../suunto/health-flags';
import {
    SUUNTO_HEALTH_BACKFILL_MAX_ACCOUNTS,
    SUUNTO_HEALTH_MAX_PROVIDER_ACCOUNT_ID_LENGTH,
} from '../suunto/health';
import { isGarminHealthSyncEnabled } from '../garmin/health-flags';
import {
    countGarminHealthBackfillRequests,
    floorToGarminBackfillSecond,
} from '../garmin/health-backfill-range';
import {
    captureActiveGarminHealthWriteLifecycleGuards,
    doesGarminHealthTokenDataMatchGuard,
} from '../garmin/health-lifecycle';
import type { GarminHealthWriteLifecycleGuards } from '../garmin/health-lifecycle';

const GARMIN_SLEEP_BACKFILL_URI = 'https://apis.garmin.com/wellness-api/rest/backfill/sleeps';
const GARMIN_BACKFILL_SECOND_MS = 1000;
const GARMIN_SLEEP_BACKFILL_RETRY_HEADROOM_MS = 30_000;
const GARMIN_SLEEP_BACKFILL_MAX_ATTEMPTS = 3;
const GARMIN_SLEEP_HISTORY_UNAVAILABLE = 'Garmin does not provide Sleep history for this date range.';
const SUUNTO_BACKFILL_WINDOW_BATCH_SIZE = 4;
const SUUNTO_BACKFILL_MAX_WINDOWS = 512;

interface SleepBackfillWindow {
    startMs: number;
    endMs: number;
}

interface SuuntoSleepBackfillToken {
    providerUserId: string;
}

interface GarminSleepBackfillToken {
    accessToken: string;
    providerUserId: string;
    lifecycleGuards: GarminHealthWriteLifecycleGuards;
}

interface CorosSleepBackfillToken {
    providerUserId: string;
}

type GarminSleepBackfillRequestResult = 'requested' | 'already-requested' | 'skipped' | 'unavailable' | 'aborted';

interface GarminSleepBackfillRequestContext {
    providerUserId: string;
    providerMinStartMs: number | null;
}

function sleepSyncStateRef(userID: string, provider: SleepProvider): admin.firestore.DocumentReference {
    return admin.firestore()
        .collection('users')
        .doc(userID)
        .collection(SLEEP_SYNC_STATE_COLLECTION_ID)
        .doc(provider);
}

export function chunkSleepBackfillRange(startMs: number, endMs: number, windowDays: number): SleepBackfillWindow[] {
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || !Number.isFinite(windowDays) || windowDays <= 0) {
        throw new Error('Invalid sleep backfill range');
    }

    if (endMs <= startMs) {
        return [];
    }

    const windowMs = Math.floor(windowDays * 24 * 60 * 60 * 1000);
    const windows: SleepBackfillWindow[] = [];
    let cursorMs = startMs;

    while (cursorMs < endMs) {
        const rangeEndMs = Math.min(endMs, cursorMs + windowMs);

        if (rangeEndMs <= cursorMs) {
            break;
        }

        windows.push({
            startMs: cursorMs,
            endMs: rangeEndMs,
        });
        cursorMs = rangeEndMs;
    }

    return windows;
}

async function getSuuntoSleepBackfillTokens(
    userID: string,
    maxAccounts?: number,
    execution?: HistoryExecution,
): Promise<SuuntoSleepBackfillToken[]> {
    const tokenCollection = admin.firestore()
        .collection('suuntoAppAccessTokens')
        .doc(userID)
        .collection('tokens');

    const tokenSnapshot = execution ? { docs: [await admin.firestore().doc(execution.tokenPath).get()] } : await (maxAccounts
        ? tokenCollection.limit(maxAccounts + 1).get()
        : tokenCollection.get());

    if (maxAccounts && tokenSnapshot.docs.length > maxAccounts) {
        throw new HttpsError(
            'resource-exhausted',
            `Suunto Health history supports at most ${maxAccounts} connected accounts per request.`,
        );
    }

    const tokens: SuuntoSleepBackfillToken[] = [];

    for (const tokenDoc of tokenSnapshot.docs) {
        const tokenDocData = tokenDoc.data() as Record<string, unknown>;
        const storedServiceName = tokenDocData.serviceName;

        if (storedServiceName && storedServiceName !== ServiceNames.SuuntoApp) {
            continue;
        }

        try {
            const tokenData = await getTokenData(tokenDoc, ServiceNames.SuuntoApp, false, {
                opaqueTelemetry: true,
            }) as { userName?: unknown };

            const providerUserId = `${tokenData.userName || ''}`.trim();

            if (providerUserId) {
                tokens.push({
                    providerUserId,
                });
            }
        } catch (error) {
            if (execution) throw error;
            logger.warn('[SleepBackfill] Could not use a connected Suunto token.', {
                userID,
                errorName: error instanceof Error ? error.name : 'UnknownError',
            });
        }
    }

    if (tokens.length === 0) {
        throw new HttpsError('failed-precondition', 'Connected Suunto token is required for sleep backfill.');
    }

    return tokens;
}

async function getGarminSleepBackfillToken(userID: string, execution?: HistoryExecution): Promise<GarminSleepBackfillToken> {
    const tokenSnapshot = execution ? { empty: false, docs: [await admin.firestore().doc(execution.tokenPath).get()] } : await admin.firestore()
        .collection(GARMIN_API_TOKENS_COLLECTION_NAME)
        .doc(userID)
        .collection('tokens')
        .get();

    if (tokenSnapshot.empty) {
        throw new HttpsError('failed-precondition', 'Connected Garmin token is required for sleep backfill.');
    }

    let bestMissingPermissions: string[] | null = null;
    let foundIncompletePermittedToken = false;
    let lastTokenReadError: unknown = null;

    for (const tokenDoc of tokenSnapshot.docs) {
        try {
            const tokenData = await getTokenData(tokenDoc, ServiceNames.GarminAPI) as {
                accessToken?: unknown;
                userID?: unknown;
                permissions?: unknown;
            };

            const missingPermissions = getMissingGarminSleepBackfillPermissions(tokenData);

            if (missingPermissions.length) {
                if (!bestMissingPermissions || missingPermissions.length < bestMissingPermissions.length) {
                    bestMissingPermissions = missingPermissions;
                }

                continue;
            }

            const accessToken = `${tokenData.accessToken || ''}`.trim();
            const providerUserId = `${tokenData.userID || tokenDoc.id || ''}`.trim();

            if (!accessToken || !providerUserId) {
                foundIncompletePermittedToken = true;
                logger.warn(`[SleepBackfill] Skipping incomplete Garmin token ${tokenDoc.id} for ${userID}`);
                continue;
            }

            const currentTokenDoc = await tokenDoc.ref.get();

            const lifecycleGuards = await captureActiveGarminHealthWriteLifecycleGuards(
                admin.firestore(),
                userID,
                providerUserId,
                currentTokenDoc,
            );

            if (!lifecycleGuards
                || !doesGarminHealthTokenDataMatchGuard(
                    tokenData as Record<string, unknown>,
                    lifecycleGuards,
                )) {
                logger.warn(`[SleepBackfill] Skipping inactive connected Garmin token for ${userID}`);
                continue;
            }

            return {
                accessToken,
                providerUserId,
                lifecycleGuards,
            };
        } catch (error) {
            lastTokenReadError = error;
            logger.warn(`[SleepBackfill] Could not use Garmin token ${tokenDoc.id} for ${userID}`, error);
        }
    }

    if (foundIncompletePermittedToken) {
        throw new HttpsError('failed-precondition', 'Connected Garmin token is incomplete for sleep backfill.');
    }

    if (lastTokenReadError) {
        if (execution) throw lastTokenReadError;
        throw new HttpsError('internal', 'Could not read connected Garmin token for sleep backfill.');
    }

    if (bestMissingPermissions) {
        await markGarminSleepBackfillPermissionsMissing(userID, bestMissingPermissions);
    }

    throw new HttpsError('failed-precondition', 'Connected Garmin token is required for sleep backfill.');
}

async function getCorosSleepBackfillToken(userID: string, execution?: HistoryExecution): Promise<CorosSleepBackfillToken> {
    try {
        const tokenDoc = await getActiveCOROSTokenSnapshot(userID, execution?.providerUserId);
        const tokenData = await getTokenData(tokenDoc, ServiceNames.COROSAPI) as { openId?: unknown };
        const providerUserId = typeof tokenData.openId === 'string' ? tokenData.openId.trim() : '';

        if (providerUserId && providerUserId === tokenDoc.id) {
            return { providerUserId };
        }
    } catch (error) {
        if (execution) throw error;
        logger.warn(`[SleepBackfill] Could not use the active COROS token for ${userID}`, error);
    }

    throw new HttpsError('failed-precondition', 'Connected COROS token is required for sleep backfill.');
}

function getMissingGarminSleepBackfillPermissions(tokenData: { permissions?: unknown }): string[] {
    const permissions = Array.isArray(tokenData.permissions) ? tokenData.permissions : [];

    return GARMIN_SLEEP_BACKFILL_REQUIRED_PERMISSIONS
        .filter(permission => !permissions.includes(permission));
}

async function markGarminSleepBackfillPermissionsMissing(userID: string, missingPermissions: readonly string[]): Promise<never> {
    try {
        await updateSleepSyncState(userID, SLEEP_PROVIDERS.GarminAPI, {
            status: SLEEP_SYNC_STATUSES.PermissionMissing,
            lastError: `Missing required Garmin permissions: ${missingPermissions.join(', ')}`,
        });
    } catch (error) {
        logger.warn(`[SleepBackfill] Failed to mark Garmin sleep permissions missing for ${userID}`, error);
    }

    throw new HttpsError(
        'failed-precondition',
        'Missing required Garmin permissions (Historical Data Export, Health Export). Please reconnect Garmin and grant health permissions.',
    );
}

async function shouldAbortGarminSleepBackfillRequests(userID: string): Promise<boolean> {
    let deletionGuard;

    try {
        deletionGuard = await getUserDeletionGuardState(admin.firestore(), userID);
    } catch (error) {
        throw new UserDeletionGuardReadError(userID, 'garmin_sleep_backfill_before_provider_request', error);
    }

    if (!deletionGuard.shouldSkip) {
        return false;
    }

    logger.warn(`[SleepBackfill] Aborting Garmin sleep backfill requests for ${userID} because the user is missing or deletion is in progress.`);

    return true;
}

async function assertSleepBackfillCooldownAllows(userID: string, provider: SleepProvider, nowMs: number, execution?: HistoryExecution): Promise<void> {
    const stateSnapshot = await sleepSyncStateRef(userID, provider).get();
    const state = stateSnapshot.exists ? stateSnapshot.data() as SleepSyncState : null;

    if (execution && stateSnapshot.data()?.connectionHistoryReservation === execution.runId) return;
    const nextAllowedAtMs = Number(state?.nextBackfillAllowedAtMs);

    if (Number.isFinite(nextAllowedAtMs) && nextAllowedAtMs > nowMs) {
        throw new HttpsError('resource-exhausted', `Sleep backfill is not allowed until ${new Date(nextAllowedAtMs).toISOString()}`);
    }
}

async function claimSleepBackfillCooldown(
    userID: string,
    provider: SleepProvider,
    startMs: number,
    endMs: number,
    nextAllowedAtMs: number,
    execution?: HistoryExecution,
    requestedAtMs = endMs,
): Promise<boolean> {
    const db = admin.firestore();

    const stateRef = db.collection('users')
        .doc(userID)
        .collection(SLEEP_SYNC_STATE_COLLECTION_ID)
        .doc(provider);

    return db.runTransaction(async (transaction) => {
        let deletionGuard;

        try {
            deletionGuard = await getUserDeletionGuardStateInTransaction(db, transaction, userID);
        } catch (error) {
            throw new UserDeletionGuardReadError(userID, 'sleep_backfill_cooldown_claim', error);
        }

        if (deletionGuard.shouldSkip) {
            logger.warn(`[SleepBackfill] Skipping ${provider} sleep backfill cooldown claim for ${userID} because the user is missing or deletion is in progress.`);

            return false;
        }

        await execution?.inTransaction(transaction);
        const stateSnapshot = await transaction.get(stateRef);
        assertHistoryReservation(stateSnapshot.data(), execution?.runId);

        if (execution && stateSnapshot.data()?.connectionHistoryReservation === execution.runId) return true;
        const state = stateSnapshot.exists ? stateSnapshot.data() as SleepSyncState : null;
        const existingNextAllowedAtMs = Number(state?.nextBackfillAllowedAtMs);

        if (Number.isFinite(existingNextAllowedAtMs) && existingNextAllowedAtMs > (execution ? Date.now() : requestedAtMs)) {
            throw new HttpsError('resource-exhausted', `Sleep backfill is not allowed until ${new Date(existingNextAllowedAtMs).toISOString()}`);
        }

        transaction.set(stateRef, {
            provider,
            ...(execution ? { connectionHistoryReservation: execution.runId, connectionHistoryReservationExpiresAt: Date.now() + 35 * 86400000 } : { connectionHistoryReservation: FieldValue.delete(), connectionHistoryReservationExpiresAt: FieldValue.delete() }),
            status: SLEEP_SYNC_STATUSES.Ready,
            lastBackfillQueuedAtMs: requestedAtMs,
            lastBackfillStartMs: startMs,
            lastBackfillEndMs: endMs,
            lastBackfillQueueItems: 0,
            nextBackfillAllowedAtMs: nextAllowedAtMs,
            lastError: null,
            updatedAtMs: requestedAtMs,
        }, { merge: true });

        return true;
    });
}

function getConfiguredSleepBackfillWindowDays(provider: SleepProvider, providerLabel: string): number {
    const windowDays = getSleepBackfillWindowDays(provider);

    if (!windowDays) {
        throw new HttpsError('internal', `${providerLabel} sleep backfill window is not configured.`);
    }

    return windowDays;
}

function getConfiguredSleepBackfillCooldownMs(provider: SleepProvider, providerLabel: string): number {
    const cooldownMs = getSleepBackfillCooldownMs(provider);

    if (!cooldownMs) {
        throw new HttpsError('internal', `${providerLabel} sleep backfill cooldown is not configured.`);
    }

    return cooldownMs;
}

function ceilToGarminBackfillSecondMs(timestampMs: number): number {
    return Math.ceil(timestampMs / GARMIN_BACKFILL_SECOND_MS) * GARMIN_BACKFILL_SECOND_MS;
}

async function getStoredGarminProviderMinBackfillStartMs(userID: string, providerUserId: string): Promise<number | null> {
    const stateSnapshot = await sleepSyncStateRef(userID, SLEEP_PROVIDERS.GarminAPI).get();
    const state = stateSnapshot.exists ? stateSnapshot.data() as SleepSyncState : null;

    if (state?.providerMinBackfillStartProviderUserId !== providerUserId) {
        return null;
    }

    const providerMinBackfillStartMs = Number(state?.providerMinBackfillStartMs);

    return Number.isFinite(providerMinBackfillStartMs) && providerMinBackfillStartMs > 0
        ? ceilToGarminBackfillSecondMs(providerMinBackfillStartMs)
        : null;
}

async function rememberGarminProviderMinBackfillStartMs(
    userID: string,
    context: GarminSleepBackfillRequestContext,
    rawMinStartMs: number,
): Promise<number> {
    const providerMinStartMs = ceilToGarminBackfillSecondMs(rawMinStartMs);

    if (!Number.isFinite(providerMinStartMs) || providerMinStartMs <= 0) {
        return providerMinStartMs;
    }

    if (!context.providerMinStartMs || providerMinStartMs > context.providerMinStartMs) {
        context.providerMinStartMs = providerMinStartMs;
        await updateSleepSyncState(userID, SLEEP_PROVIDERS.GarminAPI, {
            providerMinBackfillStartMs: providerMinStartMs,
            providerMinBackfillStartProviderUserId: context.providerUserId,
        });
    }

    return context.providerMinStartMs;
}

function valueToEpochMs(value: unknown): number | null {
    if (typeof value === 'number' && Number.isFinite(value)) {
        return value > 10_000_000_000 ? Math.floor(value) : Math.floor(value * 1000);
    }

    if (typeof value !== 'string') {
        return null;
    }

    const trimmed = value.trim();

    if (!trimmed) {
        return null;
    }

    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
        const numericValue = Number(trimmed);

        return numericValue > 10_000_000_000 ? numericValue : numericValue * 1000;
    }

    const parsedMs = Date.parse(trimmed);

    return Number.isFinite(parsedMs) ? parsedMs : null;
}

function findNestedValue(
    record: unknown,
    fieldNames: readonly string[],
    visited = new Set<object>(),
    depth = 0,
): unknown {
    if (!record || typeof record !== 'object' || depth > 8) {
        return undefined;
    }

    if (visited.has(record)) {
        return undefined;
    }

    visited.add(record);

    const objectRecord = record as Record<string, unknown>;

    for (const fieldName of fieldNames) {
        if (objectRecord[fieldName] !== undefined) {
            return objectRecord[fieldName];
        }
    }

    for (const value of Object.values(objectRecord)) {
        const nestedValue = findNestedValue(value, fieldNames, visited, depth + 1);

        if (nestedValue !== undefined) {
            return nestedValue;
        }
    }

    return undefined;
}

function extractGarminMinStartTimeMs(error: unknown): number | null {
    const structuredValue = findNestedValue(error, [
        'minStartTimeInSeconds',
        'minimumStartTimeInSeconds',
        'earliestStartTimeInSeconds',
        'minStartTime',
        'minimumStartTime',
        'earliestStartTime',
    ]);

    const structuredMs = valueToEpochMs(structuredValue);

    if (structuredMs !== null) {
        return structuredMs;
    }

    const message = getGarminBackfillErrorText(error);
    const numericMatch = message.match(/(?:min(?:imum)? start time|earliest start time)[^\d]*(\d{10,13}(?:\.\d+)?)/i);
    const numericMs = valueToEpochMs(numericMatch?.[1]);

    if (numericMs !== null) {
        return numericMs;
    }

    const isoMatch = message.match(/(?:min(?:imum)? start time|earliest start time)\D*(\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[-+]\d{2}:?\d{2})?)?)/i);

    return valueToEpochMs(isoMatch?.[1]);
}

function getGarminBackfillErrorText(error: unknown): string {
    let serializedError = '';

    try {
        serializedError = JSON.stringify(error) || '';
    } catch {
        serializedError = '';
    }

    return [
        error instanceof Error ? error.message : '',
        `${(error as { error?: { error?: { errorMessage?: unknown } } } | null)?.error?.error?.errorMessage || ''}`,
        serializedError,
    ].filter(Boolean).join(' ');
}

function isGarminSleepBackfillMinStartError(error: unknown): boolean {
    if ((error as { statusCode?: unknown } | null)?.statusCode !== 400) {
        return false;
    }

    return /(?:before|earlier than)[^.!?]*(?:min(?:imum)?|earliest) start time/i.test(getGarminBackfillErrorText(error))
        || extractGarminMinStartTimeMs(error) !== null;
}

async function requestGarminSleepBackfillWindow(
    userID: string,
    token: GarminSleepBackfillToken,
    window: SleepBackfillWindow,
    context: GarminSleepBackfillRequestContext,
    execution?: HistoryExecution,
): Promise<GarminSleepBackfillRequestResult> {
    const requestStartMs = context.providerMinStartMs
        ? Math.max(window.startMs, context.providerMinStartMs)
        : window.startMs;

    if (requestStartMs >= window.endMs) {
        return 'unavailable';
    }

    return requestGarminSleepBackfillRangeWithRecoveries(userID, token, requestStartMs, window.endMs, context, execution);
}

async function requestGarminSleepBackfillRangeWithRecoveries(
    userID: string,
    token: GarminSleepBackfillToken,
    startMs: number,
    endMs: number,
    context: GarminSleepBackfillRequestContext,
    execution?: HistoryExecution,
): Promise<GarminSleepBackfillRequestResult> {
    let requestStartMs = startMs;

    for (let attempt = 0; attempt < GARMIN_SLEEP_BACKFILL_MAX_ATTEMPTS; attempt += 1) {
        try {
            await execution?.beforeRequest();

            return await requestGarminSleepBackfillRangeIfUserActive(userID, token, requestStartMs, endMs);
        } catch (error) {
            if (isGarminSleepBackfillAlreadyRequestedError(error)) {
                logger.warn(`[SleepBackfill] Garmin sleep backfill window was already requested: ${new Date(requestStartMs).toISOString()} - ${new Date(endMs).toISOString()}`);

                return execution ? 'already-requested' : 'skipped';
            }

            if (!isGarminSleepBackfillMinStartError(error)) {
                throw error;
            }

            const minStartMs = extractGarminMinStartTimeMs(error);

            const telemetry = {
                summaryType: 'sleeps',
                statusCode: 400,
                recoveryAttempt: attempt + 1,
                requestedStartMs: requestStartMs,
                requestedEndMs: endMs,
                providerMinimumStartMs: Number.isFinite(minStartMs) ? minStartMs : null,
            };

            if (minStartMs === null) {
                logger.warn('[SleepBackfill][Garmin] Provider minimum unavailable; skipping Sleep window.', telemetry);

                return 'unavailable';
            }

            if (await shouldAbortGarminSleepBackfillRequests(userID)) {
                return 'aborted';
            }

            const earliestRetryStartMs = ceilToGarminBackfillSecondMs(Math.max(minStartMs, requestStartMs + GARMIN_BACKFILL_SECOND_MS));
            // Garmin's cutoff can advance during provider I/O and state writes.
            // Leave headroom, but retain a valid whole-second window when it is short.
            const requestEndMs = floorToGarminBackfillSecond(endMs);
            const latestRetryStartMs = requestEndMs - GARMIN_BACKFILL_SECOND_MS;
            const retryHeadroomMs = Math.min(GARMIN_SLEEP_BACKFILL_RETRY_HEADROOM_MS, Math.max(0, latestRetryStartMs - earliestRetryStartMs));
            const providerMinStartMs = await rememberGarminProviderMinBackfillStartMs(userID, context, earliestRetryStartMs + retryHeadroomMs);

            if (!Number.isFinite(providerMinStartMs)) {
                logger.warn('[SleepBackfill][Garmin] Provider minimum unavailable; skipping Sleep window.', telemetry);

                return 'unavailable';
            }

            if (providerMinStartMs >= requestEndMs) {
                logger.info('[SleepBackfill][Garmin] Provider minimum adjusted.', {
                    ...telemetry, nextStartMs: null, outcome: 'window_skipped',
                });

                return 'unavailable';
            }

            requestStartMs = providerMinStartMs;

            if (attempt === GARMIN_SLEEP_BACKFILL_MAX_ATTEMPTS - 1) {
                logger.warn('[SleepBackfill][Garmin] Minimum-start recovery limit reached.', {
                    ...telemetry, nextStartMs: requestStartMs,
                });
                break;
            }

            logger.info('[SleepBackfill][Garmin] Provider minimum adjusted.', {
                ...telemetry, nextStartMs: requestStartMs, outcome: 'retry_inline',
            });
        }
    }

    throw new Error(`Could not find a valid Garmin sleep backfill start for ${new Date(startMs).toISOString()} - ${new Date(endMs).toISOString()}`);
}

async function requestGarminSleepBackfillRangeIfUserActive(
    userID: string,
    token: GarminSleepBackfillToken,
    startMs: number,
    endMs: number,
): Promise<GarminSleepBackfillRequestResult> {
    if (await shouldAbortGarminSleepBackfillRequests(userID)) {
        return 'aborted';
    }

    await requestGarminSleepBackfillRange(token, startMs, endMs);

    return 'requested';
}

async function requestGarminSleepBackfillRange(
    token: GarminSleepBackfillToken,
    startMs: number,
    endMs: number,
): Promise<void> {
    await requestPromise.get({
        timeout: 30_000,
        maxResponseBytes: 1024 * 1024,
        headers: {
            Authorization: `Bearer ${token.accessToken}`,
        },
        url: `${GARMIN_SLEEP_BACKFILL_URI}?summaryStartTimeInSeconds=${Math.floor(startMs / 1000)}&summaryEndTimeInSeconds=${Math.floor(endMs / 1000)}`,
    });
}

function isGarminSleepBackfillAlreadyRequestedError(error: unknown): boolean {
    return (error as { statusCode?: unknown } | null)?.statusCode === 409;
}

export const backfillSuuntoAppSleep = onCall({
    region: FUNCTIONS_MANIFEST.backfillSuuntoAppSleep.region,
    secrets: FUNCTION_SECRET_BINDINGS.backfillSuuntoAppSleep,
    cors: ALLOWED_CORS_ORIGINS,
    memory: '512MiB',
    timeoutSeconds: 540,
    maxInstances: 5,
}, async (request): Promise<SleepBackfillQueueResponse> => {
    enforceAppCheck(request);

    if (!request.auth) {
        throw new HttpsError('unauthenticated', 'User must be authenticated.');
    }

    const userID = request.auth.uid;

    return queueSuuntoSleepHealthHistory(userID, manualSleepHistoryOptions(SLEEP_PROVIDERS.SuuntoApp, request));
});

export async function queueSuuntoSleepHealthHistory(userID: string, options: SleepHistoryOptions = {}): Promise<SleepBackfillQueueResponse> {
    if (!(await hasProAccess(userID))) {
        logger.warn(`[SleepBackfill] Blocking Suunto sleep backfill for non-pro user ${userID}`);
        throw new HttpsError('permission-denied', PRO_REQUIRED_MESSAGE);
    }

    if (!isSleepProviderEnabled(SLEEP_PROVIDERS.SuuntoApp)) {
        throw new HttpsError('failed-precondition', 'Suunto sleep sync is disabled.');
    }

    if (!isSleepSyncUserAllowed(userID)) {
        throw new HttpsError('permission-denied', 'Sleep sync is not enabled for this user.');
    }

    const nowMs = options.endMs ?? Date.now();
    const requestedAtMs = options.execution ? nowMs : Date.now();
    await options.execution?.beforeRequest();
    await assertSleepBackfillCooldownAllows(userID, SLEEP_PROVIDERS.SuuntoApp, Date.now(), options.execution);

    const includeHealth = isSuuntoHealthSyncEnabled() && (!options.resources || options.resources.includes('health'));
    const includeSleep = !options.resources || options.resources.includes('sleep');

    const tokens = await getSuuntoSleepBackfillTokens(
        userID,
        includeHealth ? SUUNTO_HEALTH_BACKFILL_MAX_ACCOUNTS : undefined,
        options.execution,
    );

    const sleepToken = tokens[0];
    const startMs = options.startMs ?? getHealthBackfillStartMs(SLEEP_PROVIDERS.SuuntoApp, nowMs);
    const batchedResource = options.suuntoWindowBatchVersion === 1 ? options.resources?.[0] : undefined;

    if (options.suuntoWindowBatchVersion !== undefined && (!options.execution || options.suuntoWindowBatchVersion !== 1
        || options.resources?.length !== 1 || (batchedResource !== 'sleep' && batchedResource !== 'health'))) {
        throw new Error('Invalid Suunto history batch policy.');
    }

    const windowDays = batchedResource === 'sleep' || batchedResource === 'health'
        ? suuntoHistoryWindowDays(batchedResource)
        : getConfiguredSleepBackfillWindowDays(SLEEP_PROVIDERS.SuuntoApp, 'Suunto');

    // Keep existing coordinator plans/receipt identities intact. New manual
    // Health admissions fit one padded worker target; Sleep retains its policy.
    const healthWindowDays = options.execution ? windowDays : suuntoHistoryWindowDays('health');

    // Manual calendar dates end inclusively; Health target windows are half-open.
    const healthEndMs = !options.execution && options.manualCalendarRange === true
        ? Math.min(requestedAtMs, nowMs + 1) : nowMs;

    if (batchedResource && Math.ceil((nowMs - startMs) / (windowDays * 86_400_000)) > SUUNTO_HISTORY_WINDOWS_PER_BATCH) {
        throw new Error('Suunto history batch bound exceeded.');
    }

    if (Math.ceil((nowMs - startMs) / (windowDays * 86_400_000)) > SUUNTO_BACKFILL_MAX_WINDOWS
        || (includeHealth && Math.ceil((healthEndMs - startMs) / (healthWindowDays * 86_400_000)) > SUUNTO_BACKFILL_MAX_WINDOWS)) {
        throw new HttpsError('resource-exhausted', 'Suunto history exceeds the per-request window limit.');
    }

    const sleepWindows = includeSleep ? chunkSleepBackfillRange(startMs, nowMs, windowDays).reverse() : [];
    const healthWindows = includeHealth ? chunkSleepBackfillRange(startMs, healthEndMs, healthWindowDays).reverse() : [];

    const windows = options.execution
        ? Array.from({ length: Math.max(sleepWindows.length, healthWindows.length) }, (_, index) => ({
            sleep: sleepWindows[index], health: healthWindows[index],
        }))
        : [
            ...sleepWindows.map(sleep => ({ sleep, health: undefined })),
            ...healthWindows.map(health => ({ sleep: undefined, health })),
        ].sort((left, right) => (right.sleep ?? right.health)!.endMs - (left.sleep ?? left.health)!.endMs);

    const nextAllowedAtMs = (options.execution?.cooldownStartedAtMs ?? requestedAtMs) + getConfiguredSleepBackfillCooldownMs(SLEEP_PROVIDERS.SuuntoApp, 'Suunto');
    const cooldownClaimed = await claimSleepBackfillCooldown(userID, SLEEP_PROVIDERS.SuuntoApp, startMs, nowMs, nextAllowedAtMs, options.execution, requestedAtMs);

    if (!cooldownClaimed) {
        throw new HttpsError('failed-precondition', 'Sleep backfill is not available while account deletion is in progress.');
    }

    let queued = 0;
    let sleepQueued = 0;
    let healthQueued = 0;

    const healthTokens = includeHealth
        ? tokens.filter((healthToken) => {
            if (healthToken.providerUserId.length <= SUUNTO_HEALTH_MAX_PROVIDER_ACCOUNT_ID_LENGTH) {
                return true;
            }

            logger.warn('[SleepBackfill] Skipping Suunto Health for a token with an invalid provider account identifier.', {
                userID,
            });

            return false;
        })
        : [];

    try {
        let admissionFailed = false;

        const enqueueWindow = async (window: (typeof windows)[number]): Promise<void> => {
            try {
                if (window.sleep) {
                    await enqueueHistorySleepItem(options.execution, {
                        type: 'suunto_poll',
                        provider: SLEEP_PROVIDERS.SuuntoApp,
                        userID,
                        providerUserId: sleepToken.providerUserId,
                        rangeStartMs: window.sleep.startMs,
                        rangeEndMs: window.sleep.endMs,
                        dispatchImmediately: false,
                        dedupeKey: `sleep-backfill:${userID}:${window.sleep.startMs}:${window.sleep.endMs}`,
                    });
                    sleepQueued += 1;
                }

                if (window.health) {
                    for (const healthToken of healthTokens) {
                        if (admissionFailed) return;
                        await enqueueHistorySleepItem(options.execution, {
                            type: 'suunto_health_poll',
                            provider: SLEEP_PROVIDERS.SuuntoApp,
                            userID,
                            providerUserId: healthToken.providerUserId,
                            rangeStartMs: window.health.startMs,
                            rangeEndMs: window.health.endMs,
                            healthTrigger: 'backfill',
                            dispatchImmediately: false,
                            dedupeKey: `health-backfill:${userID}:${healthToken.providerUserId}:${window.health.startMs}:${window.health.endMs}`,
                        });
                        healthQueued += 1;
                    }
                }

                // Combined responses retain the Sleep-range count. The
                // independent per-account Health total is healthQueued.
                if (window.sleep || !includeSleep) queued += 1;
            } catch (error) {
                admissionFailed = true;
                throw error;
            }
        };

        if (options.execution) {
            // Retain the coordinator's existing bounded batch/receipt behavior.
            for (let offset = 0; offset < windows.length; offset += SUUNTO_BACKFILL_WINDOW_BATCH_SIZE) {
                const results = await Promise.allSettled(windows.slice(offset, offset + SUUNTO_BACKFILL_WINDOW_BATCH_SIZE).map(enqueueWindow));
                const failure = results.find(result => result.status === 'rejected');

                if (failure?.status === 'rejected') throw failure.reason;
            }
        } else {
            // Refill each of the four manual admission slots as it completes.
            // A slow multi-account Health window must not stall free slots.
            let nextWindow = 0;

            const results = await Promise.allSettled(Array.from({ length: Math.min(SUUNTO_BACKFILL_WINDOW_BATCH_SIZE, windows.length) }, async () => {
                while (!admissionFailed && nextWindow < windows.length) {
                    await enqueueWindow(windows[nextWindow++]);
                }
            }));

            // Drain all started writes before releasing cooldown on failure.
            const failure = results.find(result => result.status === 'rejected');

            if (failure?.status === 'rejected') throw failure.reason;
        }
    } catch (error) {
        // Let the coordinator retain the reservation and classify retry/auth details.
        if (options.execution) throw error;

        const message = includeHealth
            ? 'Could not queue Suunto Sleep and Health history.'
            : error instanceof Error ? error.message : `${error}`;

        if (includeHealth) {
            logger.error('[SleepBackfill] Failed to queue Suunto Sleep and Health history.', {
                userID,
                queued,
                sleepQueued,
                healthQueued,
                errorName: error instanceof Error ? error.name : 'UnknownError',
            });
        } else {
            logger.error(`[SleepBackfill] Failed after queueing ${queued} Suunto sleep windows for ${userID}`, error);
        }

        await updateHistorySleepState(options.execution, userID, SLEEP_PROVIDERS.SuuntoApp, {
            status: SLEEP_SYNC_STATUSES.Failed,
            lastBackfillQueuedAtMs: null,
            lastBackfillQueueItems: queued,
            nextBackfillAllowedAtMs: null,
            lastError: message,
        }, Date.now());
        throw new HttpsError('internal', 'Could not queue Suunto sleep backfill.');
    }

    await updateHistorySleepState(options.execution, userID, SLEEP_PROVIDERS.SuuntoApp, {
        status: SLEEP_SYNC_STATUSES.Ready,
        lastBackfillQueuedAtMs: requestedAtMs,
        lastBackfillStartMs: startMs,
        lastBackfillEndMs: nowMs,
        lastBackfillQueueItems: queued,
        nextBackfillAllowedAtMs: nextAllowedAtMs,
        lastError: null,
    }, requestedAtMs);

    logger.info(`[SleepBackfill] Queued ${queued} Suunto sleep windows for ${userID}`);

    return {
        queued,
        sleepQueued,
        healthQueued,
        startDate: new Date(startMs).toISOString(),
        endDate: new Date(nowMs).toISOString(),
        nextAllowedAtMs,
    };
}

export const backfillCorosAPISleep = onCall({
    region: FUNCTIONS_MANIFEST.backfillCorosAPISleep.region,
    secrets: FUNCTION_SECRET_BINDINGS.backfillCorosAPISleep,
    cors: ALLOWED_CORS_ORIGINS,
    memory: '512MiB',
    timeoutSeconds: 540,
    maxInstances: 5,
}, async (request): Promise<SleepBackfillQueueResponse> => {
    enforceAppCheck(request);

    if (!request.auth) {
        throw new HttpsError('unauthenticated', 'User must be authenticated.');
    }

    const userID = request.auth.uid;

    return queueCorosSleepHealthHistory(userID);
});

export async function queueCorosSleepHealthHistory(userID: string, options: SleepHistoryOptions = {}): Promise<SleepBackfillQueueResponse> {
    if (!(await hasProAccess(userID))) {
        logger.warn(`[SleepBackfill] Blocking COROS Sleep and Health backfill for non-pro user ${userID}`);
        throw new HttpsError('permission-denied', PRO_REQUIRED_MESSAGE);
    }

    if (!isSleepProviderEnabled(SLEEP_PROVIDERS.COROSAPI)) {
        throw new HttpsError('failed-precondition', 'COROS Sleep and Health sync is disabled.');
    }

    if (!isSleepSyncUserAllowed(userID)) {
        throw new HttpsError('permission-denied', 'Sleep sync is not enabled for this user.');
    }

    if (await isServiceUnavailableForSyncForUser(userID, ServiceNames.COROSAPI)) {
        throw new HttpsError('failed-precondition', 'COROS is unavailable for Sleep and Health sync. Reconnect COROS and try again.');
    }

    const nowMs = options.endMs ?? Date.now();
    await options.execution?.beforeRequest();
    await assertSleepBackfillCooldownAllows(userID, SLEEP_PROVIDERS.COROSAPI, Date.now(), options.execution);

    const token = await getCorosSleepBackfillToken(userID, options.execution);
    const startMs = options.startMs ?? getHealthBackfillStartMs(SLEEP_PROVIDERS.COROSAPI, nowMs);
    const windowDays = getConfiguredSleepBackfillWindowDays(SLEEP_PROVIDERS.COROSAPI, 'COROS');
    const windows = chunkCOROSInclusiveTimestampRange(startMs, nowMs, windowDays);
    const nextAllowedAtMs = (options.execution?.cooldownStartedAtMs ?? nowMs) + getConfiguredSleepBackfillCooldownMs(SLEEP_PROVIDERS.COROSAPI, 'COROS');
    const cooldownClaimed = await claimSleepBackfillCooldown(userID, SLEEP_PROVIDERS.COROSAPI, startMs, nowMs, nextAllowedAtMs, options.execution);

    if (!cooldownClaimed) {
        throw new HttpsError('failed-precondition', 'Sleep backfill is not available while account deletion is in progress.');
    }

    let queued = 0;

    try {
        for (const window of windows) {
            await enqueueHistorySleepItem(options.execution, {
                type: 'coros_poll',
                provider: SLEEP_PROVIDERS.COROSAPI,
                userID,
                providerUserId: token.providerUserId,
                rangeStartMs: window.startMs,
                rangeEndMs: window.endMs,
                dedupeKey: `sleep-backfill:${userID}:${window.startMs}:${window.endMs}`,
            });
            queued += 1;
        }
    } catch (error) {
        // Durable imports retain their reservation and provider retry/auth details.
        if (options.execution) throw error;
        const message = error instanceof Error ? error.message : `${error}`;
        logger.error(`[SleepBackfill] Failed after queueing ${queued} COROS Sleep and Health windows for ${userID}`, error);
        await updateHistorySleepState(options.execution, userID, SLEEP_PROVIDERS.COROSAPI, {
            status: SLEEP_SYNC_STATUSES.Failed,
            lastBackfillQueuedAtMs: null,
            lastBackfillQueueItems: queued,
            nextBackfillAllowedAtMs: null,
            lastError: message,
        }, Date.now());
        throw new HttpsError('internal', 'Could not queue COROS Sleep and Health backfill.');
    }

    await updateHistorySleepState(options.execution, userID, SLEEP_PROVIDERS.COROSAPI, {
        status: SLEEP_SYNC_STATUSES.Ready,
        lastBackfillQueuedAtMs: nowMs,
        lastBackfillStartMs: startMs,
        lastBackfillEndMs: nowMs,
        lastBackfillQueueItems: queued,
        nextBackfillAllowedAtMs: nextAllowedAtMs,
        lastError: null,
    }, nowMs);

    logger.info(`[SleepBackfill] Queued ${queued} COROS Sleep and Health windows for ${userID}`);

    return {
        queued,
        // A COROS daily poll is the shared provider request for both domains:
        // it persists Sleep and every available daily Health value together.
        // Report both scopes so clients do not mistake this single queue item
        // for a Sleep-only backfill.
        sleepQueued: queued,
        healthQueued: queued,
        startDate: new Date(startMs).toISOString(),
        endDate: new Date(nowMs).toISOString(),
        nextAllowedAtMs,
    };
}

export const backfillGarminAPIHealth = onCall({
    region: FUNCTIONS_MANIFEST.backfillGarminAPIHealth.region,
    secrets: FUNCTION_SECRET_BINDINGS.backfillGarminAPIHealth,
    cors: ALLOWED_CORS_ORIGINS,
    memory: '512MiB',
    timeoutSeconds: 540,
    maxInstances: 5,
}, async (request): Promise<SleepBackfillQueueResponse> => {
    enforceAppCheck(request);

    if (!request.auth) {
        throw new HttpsError('unauthenticated', 'User must be authenticated.');
    }

    const userID = request.auth.uid;

    return queueGarminSleepHealthHistory(userID, manualSleepHistoryOptions(SLEEP_PROVIDERS.GarminAPI, request));
});

export async function queueGarminSleepHealthHistory(userID: string, options: SleepHistoryOptions = {}): Promise<SleepBackfillQueueResponse> {
    if (!(await hasProAccess(userID))) {
        logger.warn(`[SleepBackfill] Blocking Garmin history backfill for non-pro user ${userID}`);
        throw new HttpsError('permission-denied', PRO_REQUIRED_MESSAGE);
    }

    if (!isSleepProviderEnabled(SLEEP_PROVIDERS.GarminAPI)) {
        throw new HttpsError('failed-precondition', 'Garmin sleep sync is disabled.');
    }

    if (!isSleepSyncUserAllowed(userID)) {
        throw new HttpsError('permission-denied', 'Sleep sync is not enabled for this user.');
    }

    const nowMs = options.endMs ?? Date.now();
    const requestedAtMs = options.execution ? nowMs : Date.now();
    await options.execution?.beforeRequest();
    await assertSleepBackfillCooldownAllows(userID, SLEEP_PROVIDERS.GarminAPI, Date.now(), options.execution);

    const token = await getGarminSleepBackfillToken(userID, options.execution);
    const policyStartMs = ceilToGarminBackfillSecondMs(options.startMs ?? getHealthBackfillStartMs(SLEEP_PROVIDERS.GarminAPI, nowMs));
    const storedProviderMinStartMs = await getStoredGarminProviderMinBackfillStartMs(userID, token.providerUserId);
    const startMs = Math.max(policyStartMs, storedProviderMinStartMs || policyStartMs);
    const windowDays = getConfiguredSleepBackfillWindowDays(SLEEP_PROVIDERS.GarminAPI, 'Garmin');
    const windows = !options.resources || options.resources.includes('sleep') ? chunkSleepBackfillRange(startMs, nowMs, windowDays) : [];
    const includeHealth = isGarminHealthSyncEnabled() && (!options.resources || options.resources.includes('health'));
    const healthRangeStartMs = policyStartMs;
    const selectedManualRange = !options.execution && options.manualCalendarRange === true;

    if (selectedManualRange && !includeHealth && startMs >= nowMs) {
        throw new HttpsError('failed-precondition', GARMIN_SLEEP_HISTORY_UNAVAILABLE);
    }

    const recordedStartMs = selectedManualRange && includeHealth ? healthRangeStartMs : startMs;
    const healthRangeEndMs = floorToGarminBackfillSecond(nowMs);

    const healthQueued = includeHealth
        ? countGarminHealthBackfillRequests(healthRangeStartMs, healthRangeEndMs)
        : 0;

    const nextAllowedAtMs = (options.execution?.cooldownStartedAtMs ?? requestedAtMs) + getConfiguredSleepBackfillCooldownMs(SLEEP_PROVIDERS.GarminAPI, 'Garmin');
    const cooldownClaimed = await claimSleepBackfillCooldown(userID, SLEEP_PROVIDERS.GarminAPI, recordedStartMs, nowMs, nextAllowedAtMs, options.execution, requestedAtMs);

    if (!cooldownClaimed) {
        throw new HttpsError('failed-precondition', 'Sleep backfill is not available while account deletion is in progress.');
    }

    let requested = 0;
    let unavailableWindows = 0;
    let abortedForDeletion = false;
    let completedStartMs = recordedStartMs;

    const requestContext: GarminSleepBackfillRequestContext = {
        providerUserId: token.providerUserId,
        providerMinStartMs: storedProviderMinStartMs,
    };

    try {
        for (const window of windows) {
            const requestResult = await requestGarminSleepBackfillWindow(userID, token, window, requestContext, options.execution);

            if (requestResult === 'aborted') {
                abortedForDeletion = true;
                break;
            }

            if (requestResult === 'requested' || requestResult === 'already-requested') {
                requested += 1;
            } else if (requestResult === 'unavailable') {
                unavailableWindows += 1;
            }
        }

        const unavailableManualRange = selectedManualRange && unavailableWindows === windows.length;
        const automaticSleepOnly = options.execution && options.resources?.includes('sleep');

        if (!includeHealth && requested === 0 && !abortedForDeletion && (unavailableManualRange || automaticSleepOnly)) {
            throw new HistoryUnavailableError(GARMIN_SLEEP_HISTORY_UNAVAILABLE, requestContext.providerMinStartMs ?? undefined);
        }

        if (!abortedForDeletion) {
            const availableStartMs = Math.max(startMs, requestContext.providerMinStartMs || startMs);
            completedStartMs = selectedManualRange && (includeHealth || availableStartMs >= nowMs)
                ? recordedStartMs
                : availableStartMs;

            const finalStateUpdate: Parameters<typeof updateSleepSyncState>[2] = {
                status: SLEEP_SYNC_STATUSES.Ready,
                lastBackfillQueuedAtMs: requestedAtMs,
                lastBackfillStartMs: completedStartMs,
                lastBackfillEndMs: nowMs,
                lastBackfillQueueItems: requested,
                nextBackfillAllowedAtMs: nextAllowedAtMs,
                ...(includeHealth ? {
                    healthBackfillStatus: 'queued' as const,
                    healthBackfillWindowsCompleted: 0,
                    healthBackfillWindowsTotal: healthQueued,
                    healthBackfillSummaryType: 'dailies',
                } : {}),
                lastError: null,
            };

            if (requestContext.providerMinStartMs) {
                finalStateUpdate.providerMinBackfillStartMs = requestContext.providerMinStartMs;
                finalStateUpdate.providerMinBackfillStartProviderUserId = requestContext.providerUserId;
            }

            // Publish the initial state before dispatch so a fast worker cannot
            // have its newer running/terminal state overwritten by this callable.
            await updateHistorySleepState(options.execution,
                userID,
                SLEEP_PROVIDERS.GarminAPI,
                finalStateUpdate,
                requestedAtMs,
            );
        }

        if (includeHealth && !abortedForDeletion) {
            await enqueueHistorySleepItem(options.execution, {
                type: 'garmin_health_backfill',
                provider: SLEEP_PROVIDERS.GarminAPI,
                userID,
                providerUserId: token.providerUserId,
                rangeStartMs: healthRangeStartMs,
                rangeEndMs: healthRangeEndMs,
                healthTrigger: 'backfill',
                garminHealthBackfillSummaryIndex: 0,
                garminHealthBackfillNextStartMs: healthRangeStartMs,
                garminHealthBackfillWindowsCompleted: 0,
                garminHealthBackfillWindowsTotal: healthQueued,
                dedupeKey: `health-backfill:${userID}:${token.providerUserId}:${healthRangeStartMs}:${healthRangeEndMs}`,
                dispatchImmediately: true,
            });
        }
    } catch (error) {
        // Durable imports retain their reservation and provider retry/auth details.
        if (options.execution) throw error;
        const message = error instanceof Error ? error.message : `${error}`;
        const unavailableRange = selectedManualRange && error instanceof HistoryUnavailableError;

        if (unavailableRange) {
            logger.info('[SleepBackfill][Garmin] Selected Sleep range unavailable.');
        } else {
            logger.error(`[SleepBackfill] Failed after requesting ${requested} Garmin sleep windows for ${userID}`, error);
        }

        await updateHistorySleepState(options.execution, userID, SLEEP_PROVIDERS.GarminAPI, {
            status: SLEEP_SYNC_STATUSES.Failed,
            lastBackfillQueuedAtMs: null,
            lastBackfillQueueItems: requested,
            nextBackfillAllowedAtMs: null,
            healthBackfillStatus: includeHealth ? 'failed' : undefined,
            healthBackfillWindowsCompleted: includeHealth ? 0 : undefined,
            healthBackfillWindowsTotal: includeHealth ? healthQueued : undefined,
            lastError: message,
        }, Date.now(), token.lifecycleGuards);

        if (unavailableRange) throw new HttpsError('failed-precondition', GARMIN_SLEEP_HISTORY_UNAVAILABLE);

        throw new HttpsError('internal', 'Could not request Garmin history backfill.');
    }

    if (abortedForDeletion) {
        return {
            queued: requested,
            sleepQueued: requested,
            healthQueued: 0,
            startDate: new Date(startMs).toISOString(),
            endDate: new Date(nowMs).toISOString(),
            nextAllowedAtMs,
        };
    }

    logger.info(`[SleepBackfill] Requested Garmin history for ${userID}`, {
        sleepQueued: requested,
        healthQueued,
    });

    return {
        queued: requested,
        sleepQueued: requested,
        healthQueued,
        startDate: new Date(completedStartMs).toISOString(),
        endDate: new Date(nowMs).toISOString(),
        nextAllowedAtMs,
    };
}

const manualSleepHistoryDateSchema = z.strictObject({
    startDate: z.string().optional(),
    endDate: z.string().optional(),
}).nullish();

function manualSleepHistoryOptions(provider: SleepProvider, request: CallableRequest): SleepHistoryOptions {
    const parsed = manualSleepHistoryDateSchema.safeParse(request.data);

    if (!parsed.success) throw new HttpsError('invalid-argument', 'Select a start and end date.');
    const range = parsed.data;

    if (!range || (range.startDate === undefined && range.endDate === undefined)) return {};

    if (range.startDate === undefined || range.endDate === undefined) {
        throw new HttpsError('invalid-argument', 'Select a start and end date.');
    }

    try {
        return { ...normalizeSleepBackfillDateRange(provider, { startDate: range.startDate, endDate: range.endDate }), manualCalendarRange: true };
    } catch (error) {
        throw new HttpsError('invalid-argument', error instanceof Error ? error.message : 'Invalid history dates.');
    }
}

export interface SleepHistoryOptions {
    /** Set only after validating the manual callable's inclusive calendar dates. */
    manualCalendarRange?: true;
    /** Server-owned coordinator snapshot; never accepted from the callable. */
    suuntoWindowBatchVersion?: 1;
    startMs?: number;
    endMs?: number;
    resources?: readonly HistoryResource[];
    execution?: HistoryExecution;
}

async function enqueueHistorySleepItem(execution: HistoryExecution | undefined, input: Parameters<typeof addSleepSyncQueueItem>[0]): Promise<void> {
    await execution?.beforeRequest();

    const ref = await addSleepSyncQueueItem({ ...input, ...(execution ? {
        dedupeKey: `connection-history:${execution.runId}:${input.type}:${input.rangeStartMs}:${input.rangeEndMs}`,
        // The coordinator already bounds admission and waits for this batch.
        // Manual bulk imports retain their scheduled dispatch behavior.
        dispatchImmediately: true,
        preserveExisting: true,
        connectionHistoryRunId: execution.runId,
        requiredDocumentFieldValues: execution.requiredDocumentFieldValues,
    } : {}) });

    execution?.onQueued(ref.path);
}

async function updateHistorySleepState(execution: HistoryExecution | undefined, ...args: Parameters<typeof updateSleepSyncState>): Promise<Awaited<ReturnType<typeof updateSleepSyncState>>> {
    await execution?.beforeRequest();

    if (execution) args[4] = { ...args[4], additionalRequiredDocumentFieldValues: [...(args[4]?.additionalRequiredDocumentFieldValues || []), ...execution.requiredDocumentFieldValues] };

    return updateSleepSyncState(...args);
}
