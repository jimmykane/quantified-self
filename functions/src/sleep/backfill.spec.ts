import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    SLEEP_BACKFILL_COOLDOWN_MS,
    getHealthBackfillStartMs,
    getCorosSleepBackfillStartMs,
    getSleepBackfillCooldownMs,
    getSleepBackfillWindowDays,
} from '../../../shared/sleep-backfill';
import { SLEEP_PROVIDERS } from '../../../shared/sleep';
import { chunkCOROSInclusiveTimestampRange } from '../coros/date-range';
import { countGarminHealthBackfillRequests } from '../garmin/health-backfill-range';
import { createTestCallableRequest } from '../test-support/callable-request';

const hoisted = vi.hoisted(() => ({
    tokenDocs: [] as Array<{
        id: string;
        exists: boolean;
        data: () => Record<string, unknown>;
        ref: { get: ReturnType<typeof vi.fn> };
    }>,
    stateData: null as Record<string, unknown> | null,
    transactionStateData: undefined as Record<string, unknown> | null | undefined,
    userExists: true,
    transactionUserExists: undefined,
    tombstoneData: null as Record<string, unknown> | null,
    transactionTombstoneData: undefined as Record<string, unknown> | null | undefined,
    transactionSet: vi.fn(),
    hasProAccess: vi.fn(),
    getTokenData: vi.fn(),
    isSleepProviderEnabled: vi.fn(),
    isSleepSyncUserAllowed: vi.fn(),
    isServiceUnavailableForSyncForUser: vi.fn(),
    addSleepSyncQueueItem: vi.fn(),
    updateSleepSyncState: vi.fn(),
    requestGet: vi.fn(),
    getActiveCOROSTokenSnapshot: vi.fn(),
    isSuuntoHealthSyncEnabled: vi.fn(),
    isGarminHealthSyncEnabled: vi.fn(),
    captureGarminHealthLifecycleGuards: vi.fn(),
    garminTokenMatchesLifecycleGuard: vi.fn(),
    suuntoTokenLimit: vi.fn(),
}));

interface MockDocumentReference {
    path: string;
    id: string | undefined;
    get: ReturnType<typeof vi.fn>;
    collection: (collectionName: string) => {
        doc: (docId: string) => MockDocumentReference;
    };
}

vi.mock('firebase-functions/logger', () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
}));

vi.mock('firebase-functions/v2/https', () => ({
    onCall: (_options: unknown, handler: unknown) => handler,
    HttpsError: class HttpsError extends Error {
        code: string;

        constructor(code: string, message: string) {
            super(message);
            this.code = code;
            this.name = 'HttpsError';
        }
    },
}));

vi.mock('firebase-admin', () => ({
    firestore: () => {
        const snapshotForPath = (path: string, inTransaction = false) => {
            if (path.startsWith('users/') && !path.includes('/sleepSyncState/')) {
                const userExists = inTransaction && hoisted.transactionUserExists !== undefined
                    ? hoisted.transactionUserExists
                    : hoisted.userExists;
                return {
                    exists: userExists,
                    data: () => userExists ? { uid: path.split('/')[1] } : null,
                };
            }
            if (path.startsWith('userDeletionTombstones/')) {
                const tombstoneData = inTransaction && hoisted.transactionTombstoneData !== undefined
                    ? hoisted.transactionTombstoneData
                    : hoisted.tombstoneData;
                return {
                    exists: tombstoneData !== null,
                    data: () => tombstoneData,
                };
            }
            return {
                exists: hoisted.transactionStateData !== undefined
                    ? hoisted.transactionStateData !== null
                    : hoisted.stateData !== null,
                data: () => hoisted.transactionStateData !== undefined
                    ? hoisted.transactionStateData
                    : hoisted.stateData,
            };
        };

        return {
            doc: (path: string) => ({ path, get: async () => hoisted.tokenDocs.find(doc => path.endsWith('/' + doc.id)) }),
            getAll: vi.fn(async (...refs: Array<{ path?: string }>) => refs.map(ref => snapshotForPath(ref?.path || ''))),
            runTransaction: vi.fn(async (handler: (transaction: unknown) => Promise<unknown>) => {
                return handler({
                    get: vi.fn(async (ref: { path?: string }) => snapshotForPath(ref?.path || '', true)),
                    set: hoisted.transactionSet,
                });
            }),
            collection: (name: string) => {
                const createDocRef = (path: string): MockDocumentReference => ({
                    path,
                    id: path.split('/').pop(),
                    get: vi.fn().mockResolvedValue({
                        exists: path.includes('/sleepSyncState/') ? hoisted.stateData !== null : hoisted.userExists,
                        data: () => path.includes('/sleepSyncState/') ? hoisted.stateData : { uid: path.split('/')[1] },
                    }),
                    collection: (collectionName: string) => ({
                        doc: (docId: string) => createDocRef(`${path}/${collectionName}/${docId}`),
                    }),
                });

            if (name === 'suuntoAppAccessTokens') {
                const get = vi.fn().mockImplementation(async () => ({
                    docs: hoisted.tokenDocs,
                }));
                const tokenQuery = {
                    get,
                    limit: hoisted.suuntoTokenLimit,
                };
                hoisted.suuntoTokenLimit.mockImplementation((limit: number) => ({
                    get: vi.fn().mockImplementation(async () => ({
                        docs: hoisted.tokenDocs.slice(0, limit),
                    })),
                }));
                return {
                    doc: () => ({
                        collection: () => tokenQuery,
                    }),
                };
            }

            if (name === 'garminAPITokens') {
                return {
                    doc: () => ({
                        collection: () => {
                            const get = vi.fn().mockResolvedValue({
                                empty: hoisted.tokenDocs.length === 0,
                                docs: hoisted.tokenDocs,
                            });
                            return {
                                get,
                                limit: () => ({
                                    get: vi.fn().mockResolvedValue({
                                        empty: hoisted.tokenDocs.length === 0,
                                        docs: hoisted.tokenDocs,
                                    }),
                                }),
                            };
                        },
                    }),
                };
            }

            if (name === 'COROSAPIAccessTokens') {
                return {
                    doc: () => ({
                        collection: () => ({
                            get: vi.fn().mockResolvedValue({
                                docs: hoisted.tokenDocs,
                            }),
                        }),
                    }),
                };
            }

            if (name === 'users') {
                return {
                    doc: (docId: string) => createDocRef(`users/${docId}`),
                };
            }

            if (name === 'userDeletionTombstones') {
                return {
                    doc: (docId: string) => createDocRef(`userDeletionTombstones/${docId}`),
                };
            }

            return {
                doc: vi.fn(),
            };
        },
        };
    },
}));

vi.mock('../utils', () => ({
    ALLOWED_CORS_ORIGINS: ['https://quantified-self.io'],
    PRO_REQUIRED_MESSAGE: 'Service sync is a Pro feature.',
    enforceAppCheck: vi.fn((request: { app?: unknown }) => {
        if (!request.app) {
            const error = new Error('App Check verification failed.') as Error & { code: string };
            error.code = 'failed-precondition';
            throw error;
        }
    }),
    hasProAccess: hoisted.hasProAccess,
}));

vi.mock('../tokens', () => ({
    getTokenData: hoisted.getTokenData,
}));

vi.mock('../coros/account', () => ({
    getActiveCOROSTokenSnapshot: (...args: unknown[]) => hoisted.getActiveCOROSTokenSnapshot(...args),
}));

vi.mock('./provider-flags', () => ({
    isSleepProviderEnabled: hoisted.isSleepProviderEnabled,
    isSleepSyncUserAllowed: hoisted.isSleepSyncUserAllowed,
}));

vi.mock('../suunto/health-flags', () => ({
    isSuuntoHealthSyncEnabled: hoisted.isSuuntoHealthSyncEnabled,
}));

vi.mock('../garmin/health-flags', () => ({
    isGarminHealthSyncEnabled: hoisted.isGarminHealthSyncEnabled,
}));

vi.mock('../garmin/health-lifecycle', () => ({
    captureActiveGarminHealthWriteLifecycleGuards: hoisted.captureGarminHealthLifecycleGuards,
    doesGarminHealthTokenDataMatchGuard: hoisted.garminTokenMatchesLifecycleGuard,
}));

vi.mock('../service-connection-meta', () => ({
    isServiceUnavailableForSyncForUser: hoisted.isServiceUnavailableForSyncForUser,
}));

vi.mock('./queue', () => ({
    addSleepSyncQueueItem: hoisted.addSleepSyncQueueItem,
}));

vi.mock('./writer', () => ({
    updateSleepSyncState: hoisted.updateSleepSyncState,
}));

vi.mock('../request-helper', () => ({
    get: hoisted.requestGet,
}));

import {
    backfillCorosAPISleep,
    backfillGarminAPIHealth,
    queueGarminSleepHealthHistory,
    queueSuuntoSleepHealthHistory,
    queueCorosSleepHealthHistory,
    backfillSuuntoAppSleep,
    chunkSleepBackfillRange,
} from './backfill';
import * as logger from 'firebase-functions/logger';

type BackfillRequest = Parameters<typeof backfillSuuntoAppSleep>[0];

function createRequest(overrides: Partial<{
    app: { appId: string } | null;
    auth: { uid: string } | null;
    data: Record<string, string | number>;
}> = {}): BackfillRequest {
    return createTestCallableRequest({
        app: overrides.app === undefined ? { appId: 'test-app' } : overrides.app ?? undefined,
        auth: overrides.auth === undefined ? { uid: 'user-1' } : overrides.auth ?? undefined,
        data: overrides.data ?? {},
    });
}

function seedSuuntoToken(serviceName: string | undefined = undefined) {
    const tokenDoc = {
        id: 'suunto-token-1',
        exists: true,
        data: () => serviceName ? { serviceName } : {},
        ref: { get: vi.fn() },
    };

    tokenDoc.ref.get.mockResolvedValue(tokenDoc);
    hoisted.tokenDocs.push(tokenDoc);
}

function seedGarminToken(id = 'garmin-user-1') {
    const tokenDoc = {
        id,
        exists: true,
        data: () => ({
            serviceName: 'GarminAPI',
            userID: id,
            accessToken: 'garmin-access-token',
        }),
        ref: { get: vi.fn() },
    };

    tokenDoc.ref.get.mockResolvedValue(tokenDoc);
    hoisted.tokenDocs.push(tokenDoc);
}

function garminLifecycleGuards() {
    return {
        requiredExistingDocumentRef: { path: 'garminAPITokens/user-1/tokens/garmin-user-1' },
        requiredExistingTokenCredential: {
            accessToken: 'garmin-access-token',
            credentialGeneration: 'token-generation-1',
        },
        providerUserId: 'garmin-user-1',
        providerIdentityPinned: true,
        tokenCredentialGeneration: 'token-generation-1',
        rootOAuthCredentialGeneration: 'root-generation-1',
        connectionStateGeneration: 'connection-generation-1',
    };
}

function seedCorosToken() {
    const tokenDoc = {
        id: 'coros-token-1',
        exists: true,
        data: () => ({ serviceName: 'COROS API' }),
        ref: { get: vi.fn() },
    };

    tokenDoc.ref.get.mockResolvedValue(tokenDoc);
    hoisted.tokenDocs.push(tokenDoc);
}

describe('backfillSuuntoAppSleep', () => {
    const nowMs = Date.parse('2026-04-30T12:00:00.000Z');
    const startMs = Date.parse('2000-01-01T00:00:00.000Z');
    const windowDays = getSleepBackfillWindowDays(SLEEP_PROVIDERS.SuuntoApp) || 0;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(nowMs);
        vi.clearAllMocks();
        hoisted.tokenDocs.length = 0;
        hoisted.stateData = null;
        hoisted.transactionStateData = undefined;
        hoisted.userExists = true;
        hoisted.transactionUserExists = undefined;
        hoisted.tombstoneData = null;
        hoisted.transactionTombstoneData = undefined;
        hoisted.hasProAccess.mockResolvedValue(true);
        hoisted.getTokenData.mockResolvedValue({ userName: 'suunto-user-1' });
        hoisted.isSleepProviderEnabled.mockReturnValue(true);
        hoisted.isSleepSyncUserAllowed.mockReturnValue(true);
        hoisted.isSuuntoHealthSyncEnabled.mockReturnValue(true);
        hoisted.isServiceUnavailableForSyncForUser.mockResolvedValue(false);
        hoisted.addSleepSyncQueueItem.mockResolvedValue({ id: 'queue-item' });
        hoisted.updateSleepSyncState.mockResolvedValue(undefined);
        hoisted.requestGet.mockResolvedValue(undefined);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('queues only the selected historic Suunto dates and starts cooldown at admission', async () => {
        seedSuuntoToken();
        const start = Date.parse('2026-03-01T00:00:00.000Z');
        const end = Date.parse('2026-03-03T23:59:59.999Z');
        hoisted.stateData = { nextBackfillAllowedAtMs: nowMs - 86_400_000 };
        const result = await backfillSuuntoAppSleep(createRequest({ data: { startDate: '2026-03-01', endDate: '2026-03-03' } }));

        expect(result).toMatchObject({ queued: 1, sleepQueued: 1, healthQueued: 1,
            startDate: new Date(start).toISOString(), endDate: new Date(end).toISOString(),
            nextAllowedAtMs: nowMs + SLEEP_BACKFILL_COOLDOWN_MS });
        expect(hoisted.addSleepSyncQueueItem).toHaveBeenCalledTimes(2);
        expect(hoisted.addSleepSyncQueueItem.mock.calls.map(([job]) => [job.type, job.rangeStartMs, job.rangeEndMs]))
            .toEqual(expect.arrayContaining([['suunto_poll', start, end], ['suunto_health_poll', start, end + 1]]));
        expect(hoisted.transactionSet).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
            lastBackfillQueuedAtMs: nowMs, lastBackfillStartMs: start, lastBackfillEndMs: end,
            nextBackfillAllowedAtMs: nowMs + SLEEP_BACKFILL_COOLDOWN_MS,
        }), { merge: true });
    });

    it.each([
        { startDate: '2026-03-01' },
        { startDate: 123, endDate: '2026-03-01' },
        { startDate: '1999-12-31', endDate: '2026-03-01' },
        { startDate: '2026-03-02', endDate: '2026-03-01' },
        { startDate: '2026-02-30', endDate: '2026-03-01' },
        { startDate: '2026-03-01', endDate: '2026-05-01' },
    ])('rejects invalid selected Suunto dates before admission: %j', async data => {
        await expect(backfillSuuntoAppSleep(createRequest({ data }))).rejects.toMatchObject({ code: 'invalid-argument' });
        expect(hoisted.transactionSet).not.toHaveBeenCalled();
        expect(hoisted.addSleepSyncQueueItem).not.toHaveBeenCalled();
    });

    it('aligns manual Health targets independently while preserving 28-day Sleep coverage', async () => {
        seedSuuntoToken();
        const dayMs = 86_400_000;
        const selectedStartMs = nowMs - 56 * dayMs;

        const result = await queueSuuntoSleepHealthHistory('user-1', { startMs: selectedStartMs, endMs: nowMs });
        const jobs = hoisted.addSleepSyncQueueItem.mock.calls.map(([job]) => job);
        const sleep = jobs.filter(job => job.type === 'suunto_poll');
        const health = jobs.filter(job => job.type === 'suunto_health_poll');

        expect(result).toMatchObject({ queued: 2, sleepQueued: 2, healthQueued: 3 });
        expect(sleep.map(job => [job.rangeStartMs, job.rangeEndMs])).toEqual([
            [selectedStartMs + 28 * dayMs, nowMs],
            [selectedStartMs, selectedStartMs + 28 * dayMs],
        ]);
        expect(health.map(job => [job.rangeStartMs, job.rangeEndMs])).toEqual([
            [selectedStartMs + 52 * dayMs, nowMs],
            [selectedStartMs + 26 * dayMs, selectedStartMs + 52 * dayMs],
            [selectedStartMs, selectedStartMs + 26 * dayMs],
        ]);
        expect(jobs.every(job => job.dispatchImmediately === false)).toBe(true);
        expect(health.every(job => job.healthTrigger === 'backfill')).toBe(true);
        expect(jobs.every((job, index) => index === 0 || job.rangeEndMs <= jobs[index - 1].rangeEndMs)).toBe(true);
    });

    it.each([
        1, 26 * 86_400_000 - 1, 26 * 86_400_000, 26 * 86_400_000 + 1,
        28 * 86_400_000, 28 * 86_400_000 + 1, 52 * 86_400_000 - 1,
        52 * 86_400_000, 52 * 86_400_000 + 1, 56 * 86_400_000, 91 * 86_400_000 + 123,
    ])('covers every millisecond of a manual Health-only range lasting %i ms', async durationMs => {
        seedSuuntoToken();
        const selectedStartMs = nowMs - durationMs;

        const result = await queueSuuntoSleepHealthHistory('user-1', {
            startMs: selectedStartMs, endMs: nowMs, resources: ['health'],
        });

        const jobs = hoisted.addSleepSyncQueueItem.mock.calls.map(([job]) => job);
        expect(result).toMatchObject({
            queued: Math.ceil(durationMs / (26 * 86_400_000)),
            sleepQueued: 0, healthQueued: jobs.length,
        });
        expect(jobs.every(job => job.type === 'suunto_health_poll' && job.healthTrigger === 'backfill')).toBe(true);
        expect(jobs.every((job, index) => index === 0 || job.rangeEndMs <= jobs[index - 1].rangeStartMs)).toBe(true);
        let cursor = selectedStartMs;

        for (const job of [...jobs].reverse()) {
            expect(job.rangeStartMs).toBe(cursor);
            expect(job.rangeEndMs).toBeGreaterThan(cursor);
            expect(job.rangeEndMs - job.rangeStartMs).toBeLessThanOrEqual(26 * 86_400_000);
            expect(job.dedupeKey).toBe(`health-backfill:user-1:suunto-user-1:${job.rangeStartMs}:${job.rangeEndMs}`);
            cursor = job.rangeEndMs;
        }

        expect(cursor).toBe(nowMs);
    });

    it('preserves the original 28-day Health admission plan for an existing unversioned coordinator run', async () => {
        seedSuuntoToken();
        const dayMs = 86_400_000;
        const selectedStartMs = nowMs - 56 * dayMs;
        hoisted.addSleepSyncQueueItem.mockResolvedValue({ path: 'sleepSyncQueue/legacy-child' });

        const execution = {
            runId: 'legacy-run', tokenPath: 'suuntoAppAccessTokens/user-1/tokens/suunto-token-1',
            providerUserId: 'suunto-user-1', cooldownStartedAtMs: nowMs,
            requiredDocumentFieldValues: [], beforeRequest: vi.fn(), inTransaction: vi.fn(), onQueued: vi.fn(),
        };

        const result = await queueSuuntoSleepHealthHistory('user-1', {
            execution, startMs: selectedStartMs, endMs: nowMs, resources: ['health'],
        });

        const jobs = hoisted.addSleepSyncQueueItem.mock.calls.map(([job]) => job);
        expect(result).toMatchObject({ queued: 2, sleepQueued: 0, healthQueued: 2 });
        expect(jobs.map(job => [job.rangeStartMs, job.rangeEndMs])).toEqual([
            [selectedStartMs + 28 * dayMs, nowMs], [selectedStartMs, selectedStartMs + 28 * dayMs],
        ]);

        for (const job of jobs) expect(job).toMatchObject({
            preserveExisting: true, dispatchImmediately: true, connectionHistoryRunId: 'legacy-run',
            dedupeKey: `connection-history:legacy-run:suunto_health_poll:${job.rangeStartMs}:${job.rangeEndMs}`,
        });
        expect(execution.onQueued).toHaveBeenCalledTimes(2);
    });

    it.each(['Suunto', 'COROS'])('dispatches new automatic %s history batches without waiting for the scheduled scan', async provider => {
        if (provider === 'Suunto') seedSuuntoToken(); else seedCorosToken();

        if (provider === 'COROS') {
            hoisted.getTokenData.mockResolvedValue({ openId: 'coros-token-1' });
            hoisted.getActiveCOROSTokenSnapshot.mockResolvedValue(hoisted.tokenDocs[0]);
        }

        const childPath = 'sleepSyncQueue/history-child';
        hoisted.addSleepSyncQueueItem.mockResolvedValue({ id: 'history-child', path: childPath });
        const guards = [{ documentRef: { path: 'users/user-1/meta/service' }, expectedFields: { connectionState: 'connected' } }];

        const execution = {
            runId: 'run', tokenPath: provider === 'Suunto'
                ? 'suuntoAppAccessTokens/user-1/tokens/suunto-token-1'
                : 'corosAPIAccessTokens/user-1/tokens/coros-token-1',
            providerUserId: provider === 'Suunto' ? 'suunto-user-1' : 'coros-token-1',
            cooldownStartedAtMs: nowMs, requiredDocumentFieldValues: guards,
            beforeRequest: vi.fn(), inTransaction: vi.fn(), onQueued: vi.fn(),
        };

        const operation = provider === 'Suunto' ? queueSuuntoSleepHealthHistory : queueCorosSleepHealthHistory;
        await operation('user-1', { execution, startMs: nowMs - 86400000, endMs: nowMs });
        const inputs = hoisted.addSleepSyncQueueItem.mock.calls.map(([input]) => input);
        expect(inputs).toHaveLength(provider === 'Suunto' ? 2 : 1);

        for (const input of inputs) {
            expect(input).toEqual(expect.objectContaining({
                dispatchImmediately: true, preserveExisting: true, connectionHistoryRunId: 'run',
                requiredDocumentFieldValues: guards,
                dedupeKey: `connection-history:run:${input.type}:${input.rangeStartMs}:${input.rangeEndMs}`,
            }));
        }

        expect(execution.onQueued).toHaveBeenCalledWith(childPath);
        expect(execution.beforeRequest.mock.invocationCallOrder[0])
            .toBeLessThan(hoisted.addSleepSyncQueueItem.mock.invocationCallOrder[0]);
    });

    it.each([
        { resource: 'sleep' as const, failedIndex: 0 }, { resource: 'sleep' as const, failedIndex: 3 },
        { resource: 'health' as const, failedIndex: 0 }, { resource: 'health' as const, failedIndex: 3 },
    ])('admits four bounded $resource targets after child $failedIndex fails without resetting retained children', async ({ resource, failedIndex }) => {
        seedSuuntoToken();
        const width = (resource === 'health' ? 26 : 28) * 86400000;

        const execution = { runId: 'run', tokenPath: 'suuntoAppAccessTokens/user-1/tokens/suunto-token-1', providerUserId: 'suunto-user-1',
            cooldownStartedAtMs: nowMs, requiredDocumentFieldValues: [], beforeRequest: vi.fn(), inTransaction: vi.fn(), onQueued: vi.fn() };

        const options = { execution, startMs: nowMs - 4 * width, endMs: nowMs, resources: [resource], suuntoWindowBatchVersion: 1 as const };
        const retained = new Map<string, unknown>();
        let fail = true;
        hoisted.addSleepSyncQueueItem.mockImplementation(async input => {
            // Fail by range identity, independent of concurrent admission order.
            const index = (input.rangeStartMs - options.startMs) / width;

            for (let delay = index; delay > 0; delay--) await Promise.resolve();

            if (fail && index === failedIndex) throw new Error('Interrupted queue write');

            if (!retained.has(input.dedupeKey)) retained.set(input.dedupeKey, { revision: 'original', processed: true });

            return { path: input.dedupeKey };
        });
        await expect(queueSuuntoSleepHealthHistory('user-1', options)).rejects.toThrow('Interrupted queue write');
        const previous = new Map(retained);
        expect(previous.size).toBe(3); // All other started writes drained, even when the first child failed.
        expect(hoisted.updateSleepSyncState).not.toHaveBeenCalled();
        fail = false;
        const result = await queueSuuntoSleepHealthHistory('user-1', options);
        expect(result).toMatchObject({ queued: 4, sleepQueued: resource === 'sleep' ? 4 : 0, healthQueued: resource === 'health' ? 4 : 0 });
        expect(retained.size).toBe(4);

        for (const [key, value] of previous) expect(retained.get(key)).toBe(value);
        const inputs = hoisted.addSleepSyncQueueItem.mock.calls.map(([input]) => input);

        for (const input of inputs) {
            expect(input.rangeEndMs - input.rangeStartMs).toBe(width);
            expect(input).toMatchObject({ preserveExisting: true, dispatchImmediately: true, connectionHistoryRunId: 'run',
                providerUserId: 'suunto-user-1', requiredDocumentFieldValues: [] });
        }

        expect(execution.onQueued).toHaveBeenCalledTimes(inputs.length - 1);
        await expect(queueSuuntoSleepHealthHistory('user-1', { ...options, endMs: nowMs + 1 })).rejects.toThrow('batch bound');
    });

    it.each(['Suunto', 'COROS'])('preserves automatic %s token-read failures for the coordinator to classify', async provider => {
        if (provider === 'Suunto') seedSuuntoToken(); else seedCorosToken();
        const error = Object.assign(new Error('Temporary credential read failure'), { retryAt: nowMs + 120000 });
        hoisted.getTokenData.mockRejectedValueOnce(error);

        const tokenPath = provider === 'Suunto'
            ? 'suuntoAppAccessTokens/user-1/tokens/suunto-token-1'
            : 'corosAPIAccessTokens/user-1/tokens/coros-token-1';

        const execution = {
            runId: 'run', tokenPath, providerUserId: provider === 'Suunto' ? 'suunto-user-1' : 'coros-token-1',
            cooldownStartedAtMs: nowMs, requiredDocumentFieldValues: [], beforeRequest: vi.fn(), inTransaction: vi.fn(), onQueued: vi.fn(),
        };

        const operation = provider === 'Suunto' ? queueSuuntoSleepHealthHistory : queueCorosSleepHealthHistory;
        await expect(operation('user-1', { execution, startMs: nowMs - 86400000, endMs: nowMs })).rejects.toBe(error);
        expect(hoisted.addSleepSyncQueueItem).not.toHaveBeenCalled();
        expect(hoisted.updateSleepSyncState).not.toHaveBeenCalled();
    });

    it.each([401, 429])('preserves automatic Suunto queue failure %s and its claimed cooldown', async statusCode => {
        seedSuuntoToken();
        const error = Object.assign(new Error('Queue admission unavailable'), { statusCode, retryAt: nowMs + 120000 });
        hoisted.addSleepSyncQueueItem.mockRejectedValueOnce(error);

        const execution = {
            runId: 'run', tokenPath: 'suuntoAppAccessTokens/user-1/tokens/suunto-token-1', providerUserId: 'suunto-user-1',
            cooldownStartedAtMs: nowMs, requiredDocumentFieldValues: [], beforeRequest: vi.fn(), inTransaction: vi.fn(), onQueued: vi.fn(),
        };

        await expect(queueSuuntoSleepHealthHistory('user-1', {
            execution, startMs: nowMs - 86400000, endMs: nowMs, resources: ['sleep'],
        })).rejects.toBe(error);
        expect(hoisted.transactionSet).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
            connectionHistoryReservation: 'run', nextBackfillAllowedAtMs: nowMs + SLEEP_BACKFILL_COOLDOWN_MS,
        }), { merge: true });
        expect(hoisted.updateSleepSyncState).not.toHaveBeenCalled();
    });

    it('queues Suunto Sleep and Health windows from 2000 to now, recent windows first', async () => {
        seedSuuntoToken();
        const expectedWindows = chunkSleepBackfillRange(startMs, nowMs, windowDays).reverse();
        const expectedHealthWindows = chunkSleepBackfillRange(startMs, nowMs, 26).reverse();

        const result = await backfillSuuntoAppSleep(createRequest());

        expect(result).toEqual({
            queued: expectedWindows.length,
            sleepQueued: expectedWindows.length,
            healthQueued: expectedHealthWindows.length,
            startDate: new Date(startMs).toISOString(),
            endDate: new Date(nowMs).toISOString(),
            nextAllowedAtMs: nowMs + SLEEP_BACKFILL_COOLDOWN_MS,
        });
        expect(hoisted.addSleepSyncQueueItem).toHaveBeenCalledTimes(expectedWindows.length + expectedHealthWindows.length);
        expect(hoisted.transactionSet).toHaveBeenCalledWith(expect.anything(), {
            connectionHistoryReservation: expect.anything(),
            connectionHistoryReservationExpiresAt: expect.anything(),
            provider: SLEEP_PROVIDERS.SuuntoApp,
            status: 'ready',
            lastBackfillQueuedAtMs: nowMs,
            lastBackfillStartMs: startMs,
            lastBackfillEndMs: nowMs,
            lastBackfillQueueItems: 0,
            nextBackfillAllowedAtMs: nowMs + SLEEP_BACKFILL_COOLDOWN_MS,
            lastError: null,
            updatedAtMs: nowMs,
        }, { merge: true });
        expect(hoisted.transactionSet.mock.invocationCallOrder[0])
            .toBeLessThan(hoisted.addSleepSyncQueueItem.mock.invocationCallOrder[0]);
        expect(hoisted.addSleepSyncQueueItem).toHaveBeenNthCalledWith(1, {
            type: 'suunto_poll',
            provider: SLEEP_PROVIDERS.SuuntoApp,
            userID: 'user-1',
            providerUserId: 'suunto-user-1',
            rangeStartMs: expectedWindows[0].startMs,
            rangeEndMs: expectedWindows[0].endMs,
            dispatchImmediately: false,
            dedupeKey: `sleep-backfill:user-1:${expectedWindows[0].startMs}:${expectedWindows[0].endMs}`,
        });
        expect(hoisted.addSleepSyncQueueItem).toHaveBeenCalledWith(expect.objectContaining({
            type: 'suunto_health_poll',
            userID: 'user-1',
            providerUserId: 'suunto-user-1',
            healthTrigger: 'backfill',
        }));
        expect(hoisted.updateSleepSyncState).toHaveBeenCalledWith('user-1', SLEEP_PROVIDERS.SuuntoApp, {
            status: 'ready',
            lastBackfillQueuedAtMs: nowMs,
            lastBackfillStartMs: startMs,
            lastBackfillEndMs: nowMs,
            lastBackfillQueueItems: expectedWindows.length,
            nextBackfillAllowedAtMs: nowMs + SLEEP_BACKFILL_COOLDOWN_MS,
            lastError: null,
        }, nowMs);
    });

    it('preserves Sleep-only backfill without a Health account cap when Health is disabled', async () => {
        seedSuuntoToken();
        hoisted.isSuuntoHealthSyncEnabled.mockReturnValue(false);
        const expectedWindows = chunkSleepBackfillRange(startMs, nowMs, windowDays).reverse();

        const result = await backfillSuuntoAppSleep(createRequest());

        expect(result).toMatchObject({
            queued: expectedWindows.length,
            sleepQueued: expectedWindows.length,
            healthQueued: 0,
        });
        expect(hoisted.suuntoTokenLimit).not.toHaveBeenCalled();
        expect(hoisted.addSleepSyncQueueItem).toHaveBeenCalledTimes(expectedWindows.length);
        expect(hoisted.addSleepSyncQueueItem.mock.calls.every(([item]) => item.type === 'suunto_poll')).toBe(true);
    });

    it('bounds full-history queue admission to four concurrent writes and provider-sized windows', async () => {
        seedSuuntoToken();
        let active = 0;
        let peak = 0;
        hoisted.addSleepSyncQueueItem.mockImplementation(async () => {
            active++;
            peak = Math.max(peak, active);
            await Promise.resolve();
            await Promise.resolve();
            active--;

            return { id: 'queue-item' };
        });
        const result = await backfillSuuntoAppSleep(createRequest());
        expect(peak).toBe(4);
        expect(active).toBe(0);
        expect(result.sleepQueued).toBeGreaterThan(300);
        const sleepJobs = hoisted.addSleepSyncQueueItem.mock.calls.map(([job]) => job).filter(job => job.type === 'suunto_poll');
        expect(sleepJobs[0].rangeEndMs).toBe(nowMs);
        expect(sleepJobs.at(-1).rangeStartMs).toBe(startMs);
        expect(sleepJobs.every(job => job.rangeEndMs - job.rangeStartMs <= 28 * 86_400_000)).toBe(true);
        expect(sleepJobs.every((job, index) => index === 0 || job.rangeEndMs === sleepJobs[index - 1].rangeStartMs)).toBe(true);
        const healthJobs = hoisted.addSleepSyncQueueItem.mock.calls.map(([job]) => job).filter(job => job.type === 'suunto_health_poll');
        expect(healthJobs).toHaveLength(result.healthQueued!);
        expect(healthJobs[0].rangeEndMs).toBe(nowMs);
        expect(healthJobs.at(-1).rangeStartMs).toBe(startMs);
        expect(healthJobs.every(job => job.rangeEndMs - job.rangeStartMs <= 26 * 86_400_000)).toBe(true);
        expect(healthJobs.every((job, index) => index === 0 || job.rangeEndMs === healthJobs[index - 1].rangeStartMs)).toBe(true);
        expect(hoisted.addSleepSyncQueueItem.mock.calls.every(([job]) => job.dispatchImmediately === false)).toBe(true);
    });

    it('refills completed manual admission slots while multi-account Health writes are pending', async () => {
        seedSuuntoToken();
        hoisted.tokenDocs.push({ id: 'suunto-token-2', data: () => ({}) });
        hoisted.getTokenData.mockImplementation(async (tokenDoc: { id: string }) => ({
            userName: tokenDoc.id === 'suunto-token-2' ? 'suunto-user-2' : 'suunto-user-1',
        }));
        const selectedStartMs = nowMs - 56 * 86_400_000;
        let release: () => void = () => {};
        const pending = new Promise<void>(resolve => { release = resolve; });
        hoisted.addSleepSyncQueueItem.mockImplementation(async input => {
            if (input.type === 'suunto_health_poll' && input.rangeStartMs > selectedStartMs) await pending;

            return { id: 'queue-item' };
        });
        const result = queueSuuntoSleepHealthHistory('user-1', { startMs: selectedStartMs, endMs: nowMs });

        try {
            await vi.waitFor(() => expect(hoisted.addSleepSyncQueueItem.mock.calls.some(([job]) =>
                job.type === 'suunto_health_poll' && job.rangeStartMs === selectedStartMs)).toBe(true));
        } finally {
            release();
            await result;
        }
    });

    it('retains the coordinator batch barrier while a child admission remains pending', async () => {
        seedSuuntoToken();
        const width = 28 * 86_400_000;
        const selectedStartMs = nowMs - 5 * width;
        let release: () => void = () => {};
        const pending = new Promise<void>(resolve => { release = resolve; });
        hoisted.addSleepSyncQueueItem.mockImplementation(async input => {
            if (input.rangeEndMs === nowMs) await pending;

            return { path: 'sleepSyncQueue/legacy-child' };
        });

        const execution = {
            runId: 'legacy-run', tokenPath: 'suuntoAppAccessTokens/user-1/tokens/suunto-token-1',
            providerUserId: 'suunto-user-1', cooldownStartedAtMs: nowMs,
            requiredDocumentFieldValues: [], beforeRequest: vi.fn(), inTransaction: vi.fn(), onQueued: vi.fn(),
        };

        const result = queueSuuntoSleepHealthHistory('user-1', {
            execution, startMs: selectedStartMs, endMs: nowMs, resources: ['health'],
        });

        try {
            await vi.waitFor(() => expect(hoisted.addSleepSyncQueueItem).toHaveBeenCalledTimes(4));
            await vi.advanceTimersByTimeAsync(0);
            expect(execution.onQueued).toHaveBeenCalledTimes(3);
            expect(hoisted.addSleepSyncQueueItem).toHaveBeenCalledTimes(4);
            expect(hoisted.updateSleepSyncState).not.toHaveBeenCalled();
        } finally {
            release();
            await result;
        }

        expect(await result).toMatchObject({ queued: 5, sleepQueued: 0, healthQueued: 5 });
        expect(hoisted.addSleepSyncQueueItem).toHaveBeenCalledTimes(5);
        expect(execution.onQueued).toHaveBeenCalledTimes(5);
    });

    it.each([1, 2, 8])('keeps manual admission bounded and responsive with %i Health accounts', async accounts => {
        seedSuuntoToken();

        for (let index = 2; index <= accounts; index++) {
            hoisted.tokenDocs.push({ id: `suunto-token-${index}`, data: () => ({}) });
        }

        hoisted.getTokenData.mockImplementation(async (tokenDoc: { id: string }) => ({
            userName: tokenDoc.id.replace('token', 'user'),
        }));
        let active = 0;
        let peak = 0;
        hoisted.addSleepSyncQueueItem.mockImplementation(async () => {
            active++;
            peak = Math.max(peak, active);
            await new Promise(resolve => setTimeout(resolve, 100));
            active--;

            return { id: 'queue-item' };
        });

        const result = queueSuuntoSleepHealthHistory('user-1', {
            startMs: nowMs - 56 * 86_400_000, endMs: nowMs,
        });

        await vi.advanceTimersByTimeAsync(0);
        await vi.runAllTimersAsync();
        expect(await result).toMatchObject({ queued: 2, sleepQueued: 2, healthQueued: 3 * accounts });
        expect(hoisted.addSleepSyncQueueItem).toHaveBeenCalledTimes(2 + 3 * accounts);
        expect(peak).toBeLessThanOrEqual(4);
        expect(active).toBe(0);
        // Controlled 100-ms writes: a slow Health window must not add another
        // full account-serial phase after the other slots have completed.
        expect(Date.now() - nowMs).toBeLessThanOrEqual(100 * (accounts + 1));
    });

    it('rejects a range above the admission cap before claiming cooldown or writing jobs', async () => {
        seedSuuntoToken();
        vi.setSystemTime(Date.parse('2100-01-01'));
        await expect(backfillSuuntoAppSleep(createRequest())).rejects.toMatchObject({ code: 'resource-exhausted' });
        expect(hoisted.transactionSet).not.toHaveBeenCalled();
        expect(hoisted.addSleepSyncQueueItem).not.toHaveBeenCalled();
    });

    it('applies the 512-window admission cap to the narrower manual Health targets before claiming cooldown', async () => {
        seedSuuntoToken();
        vi.setSystemTime(startMs + 512 * 26 * 86_400_000 + 1);
        await expect(backfillSuuntoAppSleep(createRequest())).rejects.toMatchObject({ code: 'resource-exhausted' });
        expect(hoisted.transactionSet).not.toHaveBeenCalled();
        expect(hoisted.addSleepSyncQueueItem).not.toHaveBeenCalled();
    });

    it('reports the admitted Sleep count when an extra Health-only tail fails after all Sleep windows', async () => {
        seedSuuntoToken();
        const selectedStartMs = nowMs - 56 * 86_400_000;
        hoisted.addSleepSyncQueueItem.mockImplementation(async input => {
            if (input.type === 'suunto_health_poll' && input.rangeStartMs === selectedStartMs) {
                throw new Error('health queue unavailable');
            }

            return { id: 'queue-item' };
        });
        await expect(queueSuuntoSleepHealthHistory('user-1', {
            startMs: selectedStartMs, endMs: nowMs,
        })).rejects.toMatchObject({ code: 'internal' });
        expect(hoisted.addSleepSyncQueueItem).toHaveBeenCalledTimes(5);
        expect(hoisted.updateSleepSyncState).toHaveBeenCalledWith('user-1', SLEEP_PROVIDERS.SuuntoApp,
            expect.objectContaining({ status: 'failed', lastBackfillQueueItems: 2, nextBackfillAllowedAtMs: null }), nowMs);
    });

    it('drains started writes on failure before clearing cooldown and starts no further batch', async () => {
        seedSuuntoToken();
        let release: () => void = () => {};
        const blocked = new Promise<void>(resolve => { release = resolve; });
        hoisted.addSleepSyncQueueItem.mockRejectedValueOnce(new Error('queue unavailable'))
            .mockImplementation(async () => {
                await blocked;

                return { id: 'queue-item' };
            });
        const result = backfillSuuntoAppSleep(createRequest());
        const rejection = expect(result).rejects.toMatchObject({ code: 'internal' });
        await vi.waitFor(() => expect(hoisted.addSleepSyncQueueItem).toHaveBeenCalledTimes(4));
        expect(hoisted.updateSleepSyncState).not.toHaveBeenCalled();
        release();
        await rejection;
        expect(hoisted.addSleepSyncQueueItem).toHaveBeenCalledTimes(4);
        expect(hoisted.updateSleepSyncState).toHaveBeenCalledWith('user-1', SLEEP_PROVIDERS.SuuntoApp,
            expect.objectContaining({ status: 'failed', nextBackfillAllowedAtMs: null }), expect.any(Number));
    });

    it.each([1, 2])('drains an in-flight Health account %i after another window fails, without admitting more work', async pendingAccount => {
        seedSuuntoToken();
        hoisted.tokenDocs.push({ id: 'suunto-token-2', data: () => ({}) });
        hoisted.getTokenData.mockImplementation(async (tokenDoc: { id: string }) => ({
            userName: tokenDoc.id === 'suunto-token-2' ? 'suunto-user-2' : 'suunto-user-1',
        }));
        const dayMs = 86_400_000;
        const selectedStartMs = nowMs - 140 * dayMs;
        let rejectRecent: (error: Error) => void = () => {};
        let releasePending: () => void = () => {};
        const recentFailure = new Promise<void>((_resolve, reject) => { rejectRecent = reject; });
        const pending = new Promise<void>(resolve => { releasePending = resolve; });
        hoisted.addSleepSyncQueueItem.mockImplementation(async input => {
            if (input.type === 'suunto_health_poll') {
                if (input.rangeEndMs === nowMs) await recentFailure;

                if (input.rangeStartMs === selectedStartMs + 104 * dayMs
                    && input.providerUserId === `suunto-user-${pendingAccount}`) await pending;
            }

            // Let completed Sleep slots refill, then keep those writes pending
            // while a newer Health window fails. Older windows remain unstarted.
            if (input.rangeEndMs <= selectedStartMs + 104 * dayMs) await pending;

            return { id: 'queue-item' };
        });
        const result = queueSuuntoSleepHealthHistory('user-1', { startMs: selectedStartMs, endMs: nowMs });
        const rejection = expect(result).rejects.toMatchObject({ code: 'internal' });
        const expectedWrites = pendingAccount === 1 ? 6 : 7;
        await vi.waitFor(() => expect(hoisted.addSleepSyncQueueItem).toHaveBeenCalledTimes(expectedWrites));
        rejectRecent(new Error('queue unavailable'));
        // Drain rejection handlers while the other account write is still pending.
        await vi.advanceTimersByTimeAsync(0);
        expect(hoisted.updateSleepSyncState).not.toHaveBeenCalled();
        releasePending();
        await rejection;
        expect(hoisted.addSleepSyncQueueItem).toHaveBeenCalledTimes(expectedWrites);
        expect(hoisted.updateSleepSyncState).toHaveBeenCalledWith('user-1', SLEEP_PROVIDERS.SuuntoApp,
            expect.objectContaining({ status: 'failed', lastBackfillQueueItems: 3, nextBackfillAllowedAtMs: null }), Date.now());
    });

    it('queues separately sized Sleep and Health windows for every eligible Suunto account', async () => {
        seedSuuntoToken();
        const userID = 'suunto-health-user';
        const expectedWindows = chunkSleepBackfillRange(startMs, nowMs, windowDays).reverse();
        const expectedHealthWindows = chunkSleepBackfillRange(startMs, nowMs, 26).reverse();

        const result = await backfillSuuntoAppSleep(createRequest({ auth: { uid: userID } }));

        expect(result).toMatchObject({
            queued: expectedWindows.length,
            sleepQueued: expectedWindows.length,
            healthQueued: expectedHealthWindows.length,
        });
        expect(hoisted.addSleepSyncQueueItem).toHaveBeenCalledTimes(expectedWindows.length + expectedHealthWindows.length);
        expect(hoisted.addSleepSyncQueueItem).toHaveBeenNthCalledWith(1, expect.objectContaining({
            type: 'suunto_poll',
            userID,
            rangeStartMs: expectedWindows[0].startMs,
            rangeEndMs: expectedWindows[0].endMs,
        }));
        expect(hoisted.addSleepSyncQueueItem).toHaveBeenCalledWith({
            type: 'suunto_health_poll',
            provider: SLEEP_PROVIDERS.SuuntoApp,
            userID,
            providerUserId: 'suunto-user-1',
            rangeStartMs: expectedHealthWindows[0].startMs,
            rangeEndMs: expectedHealthWindows[0].endMs,
            healthTrigger: 'backfill',
            dispatchImmediately: false,
            dedupeKey: `health-backfill:${userID}:suunto-user-1:${expectedHealthWindows[0].startMs}:${expectedHealthWindows[0].endMs}`,
        });
    });

    it('queues Health history for every connected Suunto account', async () => {
        seedSuuntoToken();
        hoisted.tokenDocs.push({
            id: 'suunto-token-2',
            data: () => ({}),
        });
        hoisted.getTokenData.mockImplementation(async (tokenDoc: { id: string }) => ({
            userName: tokenDoc.id === 'suunto-token-2' ? 'suunto-user-2' : 'suunto-user-1',
        }));
        const userID = 'suunto-health-user';
        const expectedWindows = chunkSleepBackfillRange(startMs, nowMs, windowDays).reverse();
        const expectedHealthWindows = chunkSleepBackfillRange(startMs, nowMs, 26).reverse();

        const result = await backfillSuuntoAppSleep(createRequest({ auth: { uid: userID } }));

        expect(result).toMatchObject({
            queued: expectedWindows.length,
            sleepQueued: expectedWindows.length,
            healthQueued: expectedHealthWindows.length * 2,
        });
        expect(hoisted.addSleepSyncQueueItem).toHaveBeenCalledTimes(expectedWindows.length + expectedHealthWindows.length * 2);
        expect(hoisted.addSleepSyncQueueItem).toHaveBeenCalledWith(expect.objectContaining({
            type: 'suunto_health_poll',
            providerUserId: 'suunto-user-2',
            rangeStartMs: expectedHealthWindows[0].startMs,
            rangeEndMs: expectedHealthWindows[0].endMs,
        }));

        for (const account of ['suunto-user-1', 'suunto-user-2']) {
            const accountJobs = hoisted.addSleepSyncQueueItem.mock.calls.map(([job]) => job)
                .filter(job => job.type === 'suunto_health_poll' && job.providerUserId === account);

            expect(accountJobs.map(job => [job.rangeStartMs, job.rangeEndMs]))
                .toEqual(expectedHealthWindows.map(window => [window.startMs, window.endMs]));
        }
    });

    it('keeps Sleep backfill while excluding an invalid account identifier from Health', async () => {
        seedSuuntoToken();
        hoisted.tokenDocs.push({ id: 'suunto-token-2', data: () => ({}) });
        hoisted.getTokenData.mockImplementation(async (tokenDoc: { id: string }) => ({
            userName: tokenDoc.id === 'suunto-token-2' ? 'a'.repeat(513) : 'suunto-user-1',
        }));
        const userID = 'suunto-health-user';
        const expectedWindows = chunkSleepBackfillRange(startMs, nowMs, windowDays).reverse();
        const expectedHealthWindows = chunkSleepBackfillRange(startMs, nowMs, 26).reverse();

        const result = await backfillSuuntoAppSleep(createRequest({ auth: { uid: userID } }));

        expect(result).toMatchObject({
            sleepQueued: expectedWindows.length,
            healthQueued: expectedHealthWindows.length,
        });
        expect(logger.warn).toHaveBeenCalledWith(
            '[SleepBackfill] Skipping Suunto Health for a token with an invalid provider account identifier.',
            { userID },
        );
        expect(logger.warn).toHaveBeenCalledTimes(1);
    });

    it('rejects an unbounded multi-account Health history fan-out before token reads', async () => {
        hoisted.tokenDocs.push(...Array.from({ length: 9 }, (_, index) => ({
            id: `suunto-token-${index}`,
            data: () => ({ serviceName: 'SuuntoApp' }),
        })));

        await expect(backfillSuuntoAppSleep(createRequest()))
            .rejects.toMatchObject({ code: 'resource-exhausted' });

        expect(hoisted.suuntoTokenLimit).toHaveBeenCalledWith(9);
        expect(hoisted.getTokenData).not.toHaveBeenCalled();
        expect(hoisted.addSleepSyncQueueItem).not.toHaveBeenCalled();
    });

    it('does not attach raw Suunto token identifiers or exception details to warning logs', async () => {
        hoisted.tokenDocs.push(
            { id: 'raw-provider-account-id', data: () => ({}) },
            { id: 'usable-token', data: () => ({}) },
        );
        hoisted.getTokenData
            .mockRejectedValueOnce(new Error('sensitive token read detail'))
            .mockResolvedValueOnce({ userName: 'suunto-user-1' });

        await backfillSuuntoAppSleep(createRequest());

        expect(logger.warn).toHaveBeenCalledWith(
            '[SleepBackfill] Could not use a connected Suunto token.',
            { userID: 'user-1', errorName: 'Error' },
        );
        expect(JSON.stringify(vi.mocked(logger.warn).mock.calls))
            .not.toContain('raw-provider-account-id');
        expect(JSON.stringify(vi.mocked(logger.warn).mock.calls))
            .not.toContain('sensitive token read detail');
    });

    it('rejects requests without App Check', async () => {
        seedSuuntoToken();

        await expect(backfillSuuntoAppSleep(createRequest({ app: null })))
            .rejects.toMatchObject({ code: 'failed-precondition' });

        expect(hoisted.addSleepSyncQueueItem).not.toHaveBeenCalled();
    });

    it('rejects unauthenticated requests', async () => {
        seedSuuntoToken();

        await expect(backfillSuuntoAppSleep(createRequest({ auth: null })))
            .rejects.toMatchObject({ code: 'unauthenticated' });

        expect(hoisted.addSleepSyncQueueItem).not.toHaveBeenCalled();
    });

    it('rejects non-Pro users', async () => {
        seedSuuntoToken();
        hoisted.hasProAccess.mockResolvedValue(false);

        await expect(backfillSuuntoAppSleep(createRequest()))
            .rejects.toMatchObject({ code: 'permission-denied' });

        expect(hoisted.addSleepSyncQueueItem).not.toHaveBeenCalled();
    });

    it('rejects when Suunto sleep sync is disabled', async () => {
        seedSuuntoToken();
        hoisted.isSleepProviderEnabled.mockReturnValue(false);

        await expect(backfillSuuntoAppSleep(createRequest()))
            .rejects.toMatchObject({ code: 'failed-precondition' });

        expect(hoisted.addSleepSyncQueueItem).not.toHaveBeenCalled();
    });

    it('rejects users outside the sleep allowlist', async () => {
        seedSuuntoToken();
        hoisted.isSleepSyncUserAllowed.mockReturnValue(false);

        await expect(backfillSuuntoAppSleep(createRequest()))
            .rejects.toMatchObject({ code: 'permission-denied' });

        expect(hoisted.addSleepSyncQueueItem).not.toHaveBeenCalled();
    });

    it('rejects users without a connected Suunto token', async () => {
        await expect(backfillSuuntoAppSleep(createRequest()))
            .rejects.toMatchObject({ code: 'failed-precondition' });

        expect(hoisted.addSleepSyncQueueItem).not.toHaveBeenCalled();
    });

    it('rejects while the shared sleep backfill cooldown is active', async () => {
        seedSuuntoToken();
        hoisted.stateData = {
            nextBackfillAllowedAtMs: nowMs + 60_000,
        };

        await expect(backfillSuuntoAppSleep(createRequest()))
            .rejects.toMatchObject({ code: 'resource-exhausted' });

        expect(hoisted.getTokenData).not.toHaveBeenCalled();
        expect(hoisted.addSleepSyncQueueItem).not.toHaveBeenCalled();
    });

    it('clears the claimed cooldown when queueing sleep backfill windows fails', async () => {
        seedSuuntoToken();
        hoisted.addSleepSyncQueueItem.mockRejectedValue(new Error('queue write failed'));

        await expect(backfillSuuntoAppSleep(createRequest()))
            .rejects.toMatchObject({ code: 'internal' });

        expect(hoisted.transactionSet).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
            nextBackfillAllowedAtMs: nowMs + SLEEP_BACKFILL_COOLDOWN_MS,
        }), { merge: true });
        expect(hoisted.addSleepSyncQueueItem).toHaveBeenCalledTimes(4);
        expect(hoisted.updateSleepSyncState).toHaveBeenCalledWith('user-1', SLEEP_PROVIDERS.SuuntoApp, {
            status: 'failed',
            lastBackfillQueuedAtMs: null,
            lastBackfillQueueItems: 0,
            nextBackfillAllowedAtMs: null,
            lastError: 'Could not queue Suunto Sleep and Health history.',
        }, nowMs);
    });

    it('rejects a concurrent caller when the transaction observes a freshly claimed cooldown', async () => {
        seedSuuntoToken();
        hoisted.stateData = null;
        hoisted.transactionStateData = {
            nextBackfillAllowedAtMs: nowMs + 60_000,
        };

        await expect(backfillSuuntoAppSleep(createRequest()))
            .rejects.toMatchObject({ code: 'resource-exhausted' });

        expect(hoisted.getTokenData).toHaveBeenCalled();
        expect(hoisted.transactionSet).not.toHaveBeenCalled();
        expect(hoisted.addSleepSyncQueueItem).not.toHaveBeenCalled();
    });

    it('does not claim cooldown or enqueue Suunto windows when account deletion starts before the transaction', async () => {
        seedSuuntoToken();
        hoisted.transactionTombstoneData = {};

        await expect(backfillSuuntoAppSleep(createRequest()))
            .rejects.toMatchObject({ code: 'failed-precondition' });

        expect(hoisted.transactionSet).not.toHaveBeenCalled();
        expect(hoisted.addSleepSyncQueueItem).not.toHaveBeenCalled();
    });
});

describe('backfillCorosAPISleep', () => {
    const nowMs = Date.parse('2026-04-30T12:00:00.000Z');
    const startMs = getCorosSleepBackfillStartMs(nowMs);
    const windowDays = getSleepBackfillWindowDays(SLEEP_PROVIDERS.COROSAPI) || 0;
    const cooldownMs = getSleepBackfillCooldownMs(SLEEP_PROVIDERS.COROSAPI) || 0;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(nowMs);
        vi.clearAllMocks();
        hoisted.tokenDocs.length = 0;
        hoisted.stateData = null;
        hoisted.transactionStateData = undefined;
        hoisted.userExists = true;
        hoisted.transactionUserExists = undefined;
        hoisted.tombstoneData = null;
        hoisted.transactionTombstoneData = undefined;
        hoisted.hasProAccess.mockResolvedValue(true);
        hoisted.getTokenData.mockResolvedValue({ openId: 'coros-user-1' });
        hoisted.getActiveCOROSTokenSnapshot.mockImplementation(async () => {
            const token = hoisted.tokenDocs[0];

            if (!token) {
                throw new Error('No COROS token');
            }

            return { ...token, id: 'coros-user-1' };
        });
        hoisted.isSleepProviderEnabled.mockReturnValue(true);
        hoisted.isSleepSyncUserAllowed.mockReturnValue(true);
        hoisted.isServiceUnavailableForSyncForUser.mockResolvedValue(false);
        hoisted.addSleepSyncQueueItem.mockResolvedValue({ id: 'queue-item' });
        hoisted.updateSleepSyncState.mockResolvedValue(undefined);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('queues COROS sleep poll windows for the documented three-month provider lookback', async () => {
        seedCorosToken();
        const expectedWindows = chunkCOROSInclusiveTimestampRange(startMs, nowMs, windowDays);

        const result = await backfillCorosAPISleep(createRequest());

        expect(result).toEqual({
            queued: expectedWindows.length,
            sleepQueued: expectedWindows.length,
            healthQueued: expectedWindows.length,
            startDate: new Date(startMs).toISOString(),
            endDate: new Date(nowMs).toISOString(),
            nextAllowedAtMs: nowMs + cooldownMs,
        });
        expect(hoisted.addSleepSyncQueueItem).toHaveBeenCalledTimes(expectedWindows.length);
        expect(hoisted.transactionSet).toHaveBeenCalledWith(expect.anything(), {
            connectionHistoryReservation: expect.anything(),
            connectionHistoryReservationExpiresAt: expect.anything(),
            provider: SLEEP_PROVIDERS.COROSAPI,
            status: 'ready',
            lastBackfillQueuedAtMs: nowMs,
            lastBackfillStartMs: startMs,
            lastBackfillEndMs: nowMs,
            lastBackfillQueueItems: 0,
            nextBackfillAllowedAtMs: nowMs + cooldownMs,
            lastError: null,
            updatedAtMs: nowMs,
        }, { merge: true });
        expect(hoisted.transactionSet.mock.invocationCallOrder[0])
            .toBeLessThan(hoisted.addSleepSyncQueueItem.mock.invocationCallOrder[0]);
        expect(hoisted.addSleepSyncQueueItem).toHaveBeenNthCalledWith(1, {
            type: 'coros_poll',
            provider: SLEEP_PROVIDERS.COROSAPI,
            userID: 'user-1',
            providerUserId: 'coros-user-1',
            rangeStartMs: expectedWindows[0].startMs,
            rangeEndMs: expectedWindows[0].endMs,
            dedupeKey: `sleep-backfill:user-1:${expectedWindows[0].startMs}:${expectedWindows[0].endMs}`,
        });
        expect(hoisted.updateSleepSyncState).toHaveBeenCalledWith('user-1', SLEEP_PROVIDERS.COROSAPI, {
            status: 'ready',
            lastBackfillQueuedAtMs: nowMs,
            lastBackfillStartMs: startMs,
            lastBackfillEndMs: nowMs,
            lastBackfillQueueItems: expectedWindows.length,
            nextBackfillAllowedAtMs: nowMs + cooldownMs,
            lastError: null,
        }, nowMs);
    });

    it('requires App Check and an authenticated Pro user before accessing COROS tokens', async () => {
        seedCorosToken();

        await expect(backfillCorosAPISleep(createRequest({ app: null })))
            .rejects.toMatchObject({ code: 'failed-precondition' });
        await expect(backfillCorosAPISleep(createRequest({ auth: null })))
            .rejects.toMatchObject({ code: 'unauthenticated' });
        hoisted.hasProAccess.mockResolvedValue(false);
        await expect(backfillCorosAPISleep(createRequest()))
            .rejects.toMatchObject({ code: 'permission-denied' });

        expect(hoisted.getTokenData).not.toHaveBeenCalled();
        expect(hoisted.addSleepSyncQueueItem).not.toHaveBeenCalled();
    });

    it('rejects disabled, rollout-blocked, unavailable, unconnected, and cooling-down COROS accounts', async () => {
        seedCorosToken();
        hoisted.isSleepProviderEnabled.mockReturnValue(false);
        await expect(backfillCorosAPISleep(createRequest()))
            .rejects.toMatchObject({ code: 'failed-precondition' });

        hoisted.isSleepProviderEnabled.mockReturnValue(true);
        hoisted.isSleepSyncUserAllowed.mockReturnValue(false);
        await expect(backfillCorosAPISleep(createRequest()))
            .rejects.toMatchObject({ code: 'permission-denied' });

        hoisted.isSleepSyncUserAllowed.mockReturnValue(true);
        hoisted.isServiceUnavailableForSyncForUser.mockResolvedValue(true);
        await expect(backfillCorosAPISleep(createRequest()))
            .rejects.toMatchObject({ code: 'failed-precondition' });

        hoisted.isServiceUnavailableForSyncForUser.mockResolvedValue(false);
        hoisted.tokenDocs.length = 0;
        await expect(backfillCorosAPISleep(createRequest()))
            .rejects.toMatchObject({ code: 'failed-precondition' });

        seedCorosToken();
        hoisted.stateData = { nextBackfillAllowedAtMs: nowMs + 60_000 };
        await expect(backfillCorosAPISleep(createRequest()))
            .rejects.toMatchObject({ code: 'resource-exhausted' });

        expect(hoisted.addSleepSyncQueueItem).not.toHaveBeenCalled();
        expect(hoisted.getTokenData).not.toHaveBeenCalled();
    });
});

describe('backfillGarminAPIHealth', () => {
    const nowMs = Date.parse('2026-04-30T12:00:00.000Z');
    const startMs = Date.parse('2021-04-30T12:00:00.000Z');
    const windowDays = getSleepBackfillWindowDays(SLEEP_PROVIDERS.GarminAPI) || 0;
    const cooldownMs = getSleepBackfillCooldownMs(SLEEP_PROVIDERS.GarminAPI) || 0;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(nowMs);
        vi.clearAllMocks();
        hoisted.tokenDocs.length = 0;
        hoisted.stateData = null;
        hoisted.transactionStateData = undefined;
        hoisted.userExists = true;
        hoisted.transactionUserExists = undefined;
        hoisted.tombstoneData = null;
        hoisted.transactionTombstoneData = undefined;
        hoisted.hasProAccess.mockResolvedValue(true);
        hoisted.getTokenData.mockResolvedValue({
            accessToken: 'garmin-access-token',
            userID: 'garmin-user-1',
            permissions: ['HISTORICAL_DATA_EXPORT', 'HEALTH_EXPORT'],
        });
        hoisted.isSleepProviderEnabled.mockReturnValue(true);
        hoisted.isSleepSyncUserAllowed.mockReturnValue(true);
        hoisted.isGarminHealthSyncEnabled.mockReturnValue(true);
        hoisted.captureGarminHealthLifecycleGuards.mockResolvedValue(garminLifecycleGuards());
        hoisted.garminTokenMatchesLifecycleGuard.mockReturnValue(true);
        hoisted.addSleepSyncQueueItem.mockResolvedValue({ id: 'queue-item' });
        hoisted.updateSleepSyncState.mockResolvedValue(undefined);
        hoisted.requestGet.mockResolvedValue(undefined);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('requests the selected Garmin day for both datasets and applies cooldown at admission', async () => {
        seedGarminToken();
        const start = Date.parse('2026-03-01T00:00:00.000Z');
        const end = Date.parse('2026-03-01T23:59:59.999Z');
        const result = await backfillGarminAPIHealth(createRequest({ data: { startDate: '2026-03-01', endDate: '2026-03-01' } }));

        expect(result).toMatchObject({ sleepQueued: 1, startDate: new Date(start).toISOString(),
            endDate: new Date(end).toISOString(), nextAllowedAtMs: nowMs + cooldownMs });
        expect(hoisted.requestGet).toHaveBeenCalledTimes(1);
        expect(hoisted.requestGet).toHaveBeenCalledWith(expect.objectContaining({
            url: `https://apis.garmin.com/wellness-api/rest/backfill/sleeps?summaryStartTimeInSeconds=${start / 1000}&summaryEndTimeInSeconds=${Math.floor(end / 1000)}`,
        }));
        expect(hoisted.addSleepSyncQueueItem).toHaveBeenCalledWith(expect.objectContaining({
            type: 'garmin_health_backfill', rangeStartMs: start, rangeEndMs: Math.floor(end / 1000) * 1000,
        }));
        expect(hoisted.transactionSet).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
            lastBackfillQueuedAtMs: nowMs, lastBackfillStartMs: start, lastBackfillEndMs: end,
            nextBackfillAllowedAtMs: nowMs + cooldownMs,
        }), { merge: true });
    });

    it('keeps selected Garmin Health dates even if the account Sleep minimum is later', async () => {
        seedGarminToken();
        hoisted.stateData = {
            providerMinBackfillStartMs: Date.parse('2026-04-01T00:00:00.000Z'),
            providerMinBackfillStartProviderUserId: 'garmin-user-1',
        };
        const start = Date.parse('2026-03-01T00:00:00.000Z');
        const end = Date.parse('2026-03-02T23:59:59.999Z');
        const result = await backfillGarminAPIHealth(createRequest({ data: { startDate: '2026-03-01', endDate: '2026-03-02' } }));

        expect(result).toMatchObject({ sleepQueued: 0, startDate: new Date(start).toISOString(), endDate: new Date(end).toISOString() });
        expect(hoisted.requestGet).not.toHaveBeenCalled();
        expect(hoisted.addSleepSyncQueueItem).toHaveBeenCalledWith(expect.objectContaining({
            type: 'garmin_health_backfill', rangeStartMs: start, rangeEndMs: Math.floor(end / 1000) * 1000,
        }));
    });

    it('rejects a selected Sleep-only Garmin range before its known account minimum', async () => {
        seedGarminToken();
        hoisted.isGarminHealthSyncEnabled.mockReturnValue(false);
        hoisted.stateData = {
            providerMinBackfillStartMs: Date.parse('2026-04-01T00:00:00.000Z'),
            providerMinBackfillStartProviderUserId: 'garmin-user-1',
        };
        await expect(backfillGarminAPIHealth(createRequest({ data: { startDate: '2026-03-01', endDate: '2026-03-02' } })))
            .rejects.toMatchObject({ code: 'failed-precondition' });
        expect(hoisted.transactionSet).not.toHaveBeenCalled();
        expect(hoisted.requestGet).not.toHaveBeenCalled();
    });

    it.each([
        'start date before min start time 2026-04-01T00:00:00.000Z',
        'start date before min start time',
    ])('releases the cooldown when every selected Sleep-only window is outside the Garmin minimum: %s', async errorMessage => {
        seedGarminToken();
        hoisted.isGarminHealthSyncEnabled.mockReturnValue(false);
        hoisted.requestGet.mockRejectedValueOnce({ statusCode: 400, error: { error: { errorMessage } } });

        await expect(backfillGarminAPIHealth(createRequest({ data: { startDate: '2026-03-01', endDate: '2026-03-02' } })))
            .rejects.toMatchObject({ code: 'failed-precondition', message: 'Garmin does not provide Sleep history for this date range.' });
        expect(hoisted.requestGet).toHaveBeenCalledOnce();
        expect(hoisted.addSleepSyncQueueItem).not.toHaveBeenCalled();
        expect(hoisted.updateSleepSyncState).toHaveBeenCalledWith('user-1', SLEEP_PROVIDERS.GarminAPI, expect.objectContaining({
            status: 'failed', lastBackfillQueuedAtMs: null, nextBackfillAllowedAtMs: null,
            lastBackfillQueueItems: 0, lastError: 'Garmin does not provide Sleep history for this date range.',
        }), nowMs, garminLifecycleGuards());
        expect(hoisted.updateSleepSyncState).not.toHaveBeenCalledWith('user-1', SLEEP_PROVIDERS.GarminAPI, expect.objectContaining({
            status: 'ready', lastBackfillQueueItems: 0, nextBackfillAllowedAtMs: nowMs + cooldownMs,
        }), expect.anything());
        expect(logger.error).not.toHaveBeenCalled();
    });

    it('still imports the selected Health range when Garmin discovers that all Sleep dates are unavailable', async () => {
        seedGarminToken();
        const minimumMs = Date.parse('2026-04-01T00:00:00.000Z');
        const start = Date.parse('2026-03-01T00:00:00.000Z');
        const end = Date.parse('2026-03-02T23:59:59.999Z');
        hoisted.requestGet.mockRejectedValueOnce({ statusCode: 400, error: { error: {
            errorMessage: `start date before min start time ${new Date(minimumMs).toISOString()}`,
        } } });

        const result = await backfillGarminAPIHealth(createRequest({ data: { startDate: '2026-03-01', endDate: '2026-03-02' } }));

        expect(result).toMatchObject({ sleepQueued: 0, healthQueued: expect.any(Number), startDate: new Date(start).toISOString(),
            endDate: new Date(end).toISOString(), nextAllowedAtMs: nowMs + cooldownMs });
        expect(result.healthQueued).toBeGreaterThan(0);
        expect(hoisted.addSleepSyncQueueItem).toHaveBeenCalledWith(expect.objectContaining({ type: 'garmin_health_backfill',
            rangeStartMs: start, rangeEndMs: Math.floor(end / 1000) * 1000 }));
        expect(hoisted.updateSleepSyncState).toHaveBeenCalledWith('user-1', SLEEP_PROVIDERS.GarminAPI, expect.objectContaining({
            status: 'ready', providerMinBackfillStartMs: minimumMs, nextBackfillAllowedAtMs: nowMs + cooldownMs,
        }), nowMs);
    });

    it('retains the cooldown when a later selected Sleep-only window is accepted after an unavailable window', async () => {
        seedGarminToken();
        hoisted.isGarminHealthSyncEnabled.mockReturnValue(false);
        const minimumMs = Date.parse('2026-04-04T00:00:00.000Z');
        hoisted.requestGet.mockRejectedValueOnce({ statusCode: 400, error: { error: {
            errorMessage: `start date before min start time ${new Date(minimumMs).toISOString()}`,
        } } });

        const result = await backfillGarminAPIHealth(createRequest({ data: { startDate: '2026-01-01', endDate: '2026-04-20' } }));

        expect(result).toMatchObject({ sleepQueued: 1, healthQueued: 0, startDate: new Date(minimumMs).toISOString(),
            endDate: '2026-04-20T23:59:59.999Z', nextAllowedAtMs: nowMs + cooldownMs });
        expect(hoisted.requestGet).toHaveBeenCalledTimes(2);
        expect(hoisted.updateSleepSyncState).toHaveBeenCalledWith('user-1', SLEEP_PROVIDERS.GarminAPI, expect.objectContaining({
            lastBackfillQueueItems: 1, status: 'ready', nextBackfillAllowedAtMs: nowMs + cooldownMs,
        }), nowMs);
    });

    it('rejects a selected Garmin date outside the rolling five-year limit', async () => {
        await expect(backfillGarminAPIHealth(createRequest({ data: { startDate: '2021-04-29', endDate: '2026-03-01' } })))
            .rejects.toMatchObject({ code: 'invalid-argument' });
        expect(hoisted.transactionSet).not.toHaveBeenCalled();
        expect(hoisted.requestGet).not.toHaveBeenCalled();
    });

    it('keeps Garmin Sleep history available when the Health rollback switch is disabled', async () => {
        seedGarminToken();
        hoisted.isGarminHealthSyncEnabled.mockReturnValue(false);
        const expectedWindows = chunkSleepBackfillRange(startMs, nowMs, windowDays);

        const result = await backfillGarminAPIHealth(createRequest());

        expect(result).toEqual({
            queued: expectedWindows.length,
            sleepQueued: expectedWindows.length,
            healthQueued: 0,
            startDate: new Date(startMs).toISOString(),
            endDate: new Date(nowMs).toISOString(),
            nextAllowedAtMs: nowMs + cooldownMs,
        });
        expect(hoisted.addSleepSyncQueueItem).not.toHaveBeenCalled();
        expect(hoisted.requestGet).toHaveBeenCalledTimes(expectedWindows.length);
        expect(hoisted.transactionSet).toHaveBeenCalledWith(expect.anything(), {
            connectionHistoryReservation: expect.anything(),
            connectionHistoryReservationExpiresAt: expect.anything(),
            provider: SLEEP_PROVIDERS.GarminAPI,
            status: 'ready',
            lastBackfillQueuedAtMs: nowMs,
            lastBackfillStartMs: startMs,
            lastBackfillEndMs: nowMs,
            lastBackfillQueueItems: 0,
            nextBackfillAllowedAtMs: nowMs + cooldownMs,
            lastError: null,
            updatedAtMs: nowMs,
        }, { merge: true });
        expect(hoisted.transactionSet.mock.invocationCallOrder[0])
            .toBeLessThan(hoisted.requestGet.mock.invocationCallOrder[0]);
        expect(hoisted.requestGet).toHaveBeenNthCalledWith(1, {
            timeout: 30_000,
            maxResponseBytes: 1024 * 1024,
            headers: {
                Authorization: 'Bearer garmin-access-token',
            },
            url: `https://apis.garmin.com/wellness-api/rest/backfill/sleeps?summaryStartTimeInSeconds=${Math.floor(expectedWindows[0].startMs / 1000)}&summaryEndTimeInSeconds=${Math.floor(expectedWindows[0].endMs / 1000)}`,
        });
        expect(hoisted.updateSleepSyncState).toHaveBeenCalledWith('user-1', SLEEP_PROVIDERS.GarminAPI, {
            status: 'ready',
            lastBackfillQueuedAtMs: nowMs,
            lastBackfillStartMs: startMs,
            lastBackfillEndMs: nowMs,
            lastBackfillQueueItems: expectedWindows.length,
            nextBackfillAllowedAtMs: nowMs + cooldownMs,
            lastError: null,
        }, nowMs);
    });

    it('queues one durable Health cursor alongside the existing Sleep requests', async () => {
        seedGarminToken();
        const expectedSleepWindows = chunkSleepBackfillRange(startMs, nowMs, windowDays);
        const expectedHealthWindows = countGarminHealthBackfillRequests(startMs, nowMs);

        const result = await backfillGarminAPIHealth(createRequest());

        expect(result).toEqual({
            queued: expectedSleepWindows.length,
            sleepQueued: expectedSleepWindows.length,
            healthQueued: expectedHealthWindows,
            startDate: new Date(startMs).toISOString(),
            endDate: new Date(nowMs).toISOString(),
            nextAllowedAtMs: nowMs + cooldownMs,
        });
        expect(hoisted.addSleepSyncQueueItem).toHaveBeenCalledOnce();
        expect(hoisted.addSleepSyncQueueItem).toHaveBeenCalledWith({
            type: 'garmin_health_backfill',
            provider: SLEEP_PROVIDERS.GarminAPI,
            userID: 'user-1',
            providerUserId: 'garmin-user-1',
            rangeStartMs: startMs,
            rangeEndMs: nowMs,
            healthTrigger: 'backfill',
            garminHealthBackfillSummaryIndex: 0,
            garminHealthBackfillNextStartMs: startMs,
            garminHealthBackfillWindowsCompleted: 0,
            garminHealthBackfillWindowsTotal: expectedHealthWindows,
            dedupeKey: `health-backfill:user-1:garmin-user-1:${startMs}:${nowMs}`,
            dispatchImmediately: true,
        });
        expect(hoisted.updateSleepSyncState).toHaveBeenCalledWith(
            'user-1',
            SLEEP_PROVIDERS.GarminAPI,
            expect.objectContaining({
                healthBackfillStatus: 'queued',
                healthBackfillWindowsCompleted: 0,
                healthBackfillWindowsTotal: expectedHealthWindows,
                healthBackfillSummaryType: 'dailies',
            }),
            nowMs,
        );
        expect(hoisted.updateSleepSyncState.mock.invocationCallOrder[0])
            .toBeLessThan(hoisted.addSleepSyncQueueItem.mock.invocationCallOrder[0]);
        expect(logger.info).toHaveBeenCalledWith(
            '[SleepBackfill] Requested Garmin history for user-1',
            {
                sleepQueued: expectedSleepWindows.length,
                healthQueued: expectedHealthWindows,
            },
        );
        expect(JSON.stringify(vi.mocked(logger.info).mock.calls)).not.toContain('garmin-user-1');
    });

    it('rounds the rolling Garmin policy forward to whole seconds for both Sleep and Health', async () => {
        seedGarminToken();
        vi.setSystemTime(nowMs + 789);
        const result = await backfillGarminAPIHealth(createRequest());
        const expectedStartMs = Math.ceil(getHealthBackfillStartMs(SLEEP_PROVIDERS.GarminAPI, nowMs + 789) / 1000) * 1000;
        expect(result.startDate).toBe(new Date(expectedStartMs).toISOString());
        expect(hoisted.requestGet.mock.calls[0][0].url).toContain(`summaryStartTimeInSeconds=${expectedStartMs / 1000}&`);
        expect(hoisted.addSleepSyncQueueItem).toHaveBeenCalledWith(expect.objectContaining({
            rangeStartMs: expectedStartMs, rangeEndMs: nowMs, garminHealthBackfillNextStartMs: expectedStartMs,
        }));
    });

    it('uses a later Garmin token when the first token is missing sleep backfill permissions', async () => {
        seedGarminToken('stale-garmin-user');
        seedGarminToken('fresh-garmin-user');
        const expectedWindows = chunkSleepBackfillRange(startMs, nowMs, windowDays);
        hoisted.getTokenData.mockImplementation(async (tokenDoc: { id: string }) => {
            if (tokenDoc.id === 'stale-garmin-user') {
                return {
                    accessToken: 'stale-access-token',
                    userID: 'stale-garmin-user',
                    permissions: ['HISTORICAL_DATA_EXPORT'],
                };
            }

            return {
                accessToken: 'fresh-access-token',
                userID: 'fresh-garmin-user',
                permissions: ['HISTORICAL_DATA_EXPORT', 'HEALTH_EXPORT'],
            };
        });

        const result = await backfillGarminAPIHealth(createRequest());

        expect(result.queued).toBe(expectedWindows.length);
        expect(hoisted.getTokenData).toHaveBeenCalledTimes(2);
        expect(hoisted.requestGet).toHaveBeenNthCalledWith(1, {
            timeout: 30_000,
            maxResponseBytes: 1024 * 1024,
            headers: {
                Authorization: 'Bearer fresh-access-token',
            },
            url: `https://apis.garmin.com/wellness-api/rest/backfill/sleeps?summaryStartTimeInSeconds=${Math.floor(expectedWindows[0].startMs / 1000)}&summaryEndTimeInSeconds=${Math.floor(expectedWindows[0].endMs / 1000)}`,
        });
        expect(hoisted.updateSleepSyncState).not.toHaveBeenCalledWith('user-1', SLEEP_PROVIDERS.GarminAPI, expect.objectContaining({
            status: 'permission_missing',
        }));
    });

    it('reports a token read failure instead of treating unreadable Garmin tokens as disconnected', async () => {
        seedGarminToken();
        hoisted.getTokenData.mockRejectedValue(new Error('refresh unavailable'));

        await expect(backfillGarminAPIHealth(createRequest()))
            .rejects.toMatchObject({
                code: 'internal',
                message: 'Could not read connected Garmin token for sleep backfill.',
            });

        expect(hoisted.transactionSet).not.toHaveBeenCalled();
        expect(hoisted.updateSleepSyncState).not.toHaveBeenCalled();
        expect(hoisted.requestGet).not.toHaveBeenCalled();
    });

    it('does not mark permissions missing when another Garmin token cannot be read', async () => {
        seedGarminToken('missing-permission-token');
        seedGarminToken('unreadable-token');
        hoisted.getTokenData.mockImplementation(async (tokenDoc: { id: string }) => {
            if (tokenDoc.id === 'missing-permission-token') {
                return {
                    accessToken: 'missing-permission-access-token',
                    userID: 'missing-permission-garmin-user',
                    permissions: ['HISTORICAL_DATA_EXPORT'],
                };
            }

            throw new Error('refresh unavailable');
        });

        await expect(backfillGarminAPIHealth(createRequest()))
            .rejects.toMatchObject({
                code: 'internal',
                message: 'Could not read connected Garmin token for sleep backfill.',
            });

        expect(hoisted.updateSleepSyncState).not.toHaveBeenCalledWith('user-1', SLEEP_PROVIDERS.GarminAPI, expect.objectContaining({
            status: 'permission_missing',
        }));
        expect(hoisted.transactionSet).not.toHaveBeenCalled();
        expect(hoisted.requestGet).not.toHaveBeenCalled();
    });

    it('rejects Garmin requests without App Check', async () => {
        seedGarminToken();

        await expect(backfillGarminAPIHealth(createRequest({ app: null })))
            .rejects.toMatchObject({ code: 'failed-precondition' });

        expect(hoisted.requestGet).not.toHaveBeenCalled();
    });

    it('rejects unauthenticated Garmin requests', async () => {
        seedGarminToken();

        await expect(backfillGarminAPIHealth(createRequest({ auth: null })))
            .rejects.toMatchObject({ code: 'unauthenticated' });

        expect(hoisted.requestGet).not.toHaveBeenCalled();
    });

    it('rejects non-Pro Garmin users', async () => {
        seedGarminToken();
        hoisted.hasProAccess.mockResolvedValue(false);

        await expect(backfillGarminAPIHealth(createRequest()))
            .rejects.toMatchObject({ code: 'permission-denied' });

        expect(hoisted.requestGet).not.toHaveBeenCalled();
    });

    it('rejects when Garmin sleep sync is disabled', async () => {
        seedGarminToken();
        hoisted.isSleepProviderEnabled.mockReturnValue(false);

        await expect(backfillGarminAPIHealth(createRequest()))
            .rejects.toMatchObject({ code: 'failed-precondition' });

        expect(hoisted.requestGet).not.toHaveBeenCalled();
    });

    it('rejects Garmin users outside the sleep allowlist', async () => {
        seedGarminToken();
        hoisted.isSleepSyncUserAllowed.mockReturnValue(false);

        await expect(backfillGarminAPIHealth(createRequest()))
            .rejects.toMatchObject({ code: 'permission-denied' });

        expect(hoisted.requestGet).not.toHaveBeenCalled();
    });

    it('rejects Garmin users without a connected token', async () => {
        await expect(backfillGarminAPIHealth(createRequest()))
            .rejects.toMatchObject({ code: 'failed-precondition' });

        expect(hoisted.requestGet).not.toHaveBeenCalled();
    });

    it('rejects Garmin users missing health backfill permissions and updates sync state', async () => {
        seedGarminToken();
        hoisted.getTokenData.mockResolvedValue({
            accessToken: 'garmin-access-token',
            userID: 'garmin-user-1',
            permissions: ['HISTORICAL_DATA_EXPORT'],
        });

        await expect(backfillGarminAPIHealth(createRequest()))
            .rejects.toMatchObject({ code: 'failed-precondition' });

        expect(hoisted.updateSleepSyncState).toHaveBeenCalledWith('user-1', SLEEP_PROVIDERS.GarminAPI, {
            status: 'permission_missing',
            lastError: 'Missing required Garmin permissions: HEALTH_EXPORT',
        });
        expect(hoisted.requestGet).not.toHaveBeenCalled();
    });

    it('still rejects with the permission error when marking missing permissions fails', async () => {
        seedGarminToken();
        hoisted.getTokenData.mockResolvedValue({
            accessToken: 'garmin-access-token',
            userID: 'garmin-user-1',
            permissions: ['HISTORICAL_DATA_EXPORT'],
        });
        hoisted.updateSleepSyncState.mockRejectedValueOnce(new Error('state write failed'));

        await expect(backfillGarminAPIHealth(createRequest()))
            .rejects.toMatchObject({
                code: 'failed-precondition',
                message: 'Missing required Garmin permissions (Historical Data Export, Health Export). Please reconnect Garmin and grant health permissions.',
            });

        expect(hoisted.requestGet).not.toHaveBeenCalled();
    });

    it('rejects Garmin users while the provider sleep backfill cooldown is active', async () => {
        seedGarminToken();
        hoisted.stateData = {
            nextBackfillAllowedAtMs: nowMs + 60_000,
        };

        await expect(backfillGarminAPIHealth(createRequest()))
            .rejects.toMatchObject({ code: 'resource-exhausted' });

        expect(hoisted.getTokenData).not.toHaveBeenCalled();
        expect(hoisted.requestGet).not.toHaveBeenCalled();
    });

    it('clears the claimed cooldown when Garmin request submission fails', async () => {
        seedGarminToken();
        hoisted.requestGet
            .mockResolvedValueOnce(undefined)
            .mockRejectedValueOnce(new Error('garmin unavailable'));

        await expect(backfillGarminAPIHealth(createRequest()))
            .rejects.toMatchObject({ code: 'internal' });

        expect(hoisted.transactionSet).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
            nextBackfillAllowedAtMs: nowMs + cooldownMs,
        }), { merge: true });
        expect(hoisted.requestGet).toHaveBeenCalledTimes(2);
        expect(hoisted.updateSleepSyncState).toHaveBeenCalledWith('user-1', SLEEP_PROVIDERS.GarminAPI, {
            status: 'failed',
            lastBackfillQueuedAtMs: null,
            lastBackfillQueueItems: 1,
            nextBackfillAllowedAtMs: null,
            healthBackfillStatus: 'failed',
            healthBackfillWindowsCompleted: 0,
            healthBackfillWindowsTotal: countGarminHealthBackfillRequests(startMs, nowMs),
            lastError: 'garmin unavailable',
        }, nowMs, garminLifecycleGuards());
    });

    it.each([409, 400])('distinguishes already requested automatic Sleep history from an unavailable range (%s)', async statusCode => {
        seedGarminToken();
        hoisted.requestGet.mockRejectedValueOnce({ statusCode, error: 'Requested range is before minimum start time' });

        const execution = {
            runId: 'run', tokenPath: 'garminAPITokens/user-1/tokens/garmin-user-1', providerUserId: 'garmin-user-1',
            cooldownStartedAtMs: nowMs, requiredDocumentFieldValues: [], beforeRequest: vi.fn(), inTransaction: vi.fn(), onQueued: vi.fn(),
        };

        const result = queueGarminSleepHealthHistory('user-1', { execution, startMs: nowMs - 86400000, endMs: nowMs, resources: ['sleep'] });

        if (statusCode === 409) await expect(result).resolves.toMatchObject({ sleepQueued: 1 });
        else await expect(result).rejects.toMatchObject({ name: 'HistoryUnavailableError' });
    });

    it.each([429, 401])('preserves automatic Garmin provider failure %s without releasing its cooldown', async statusCode => {
        seedGarminToken();
        const error = Object.assign(new Error('provider busy'), { statusCode, response: { headers: { 'retry-after': '7200' } } });
        hoisted.requestGet.mockRejectedValueOnce(error);

        const execution = {
            runId: 'run', tokenPath: 'garminAPITokens/user-1/tokens/garmin-user-1', providerUserId: 'garmin-user-1',
            cooldownStartedAtMs: nowMs, requiredDocumentFieldValues: [], beforeRequest: vi.fn(), inTransaction: vi.fn(), onQueued: vi.fn(),
        };

        await expect(queueGarminSleepHealthHistory('user-1', {
            execution, startMs: nowMs - 86400000, endMs: nowMs, resources: ['sleep'],
        })).rejects.toBe(error);
        expect(hoisted.requestGet).toHaveBeenCalledWith(expect.objectContaining({ timeout: 30000, maxResponseBytes: 1024 * 1024 }));
        expect(hoisted.updateSleepSyncState).not.toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({ nextBackfillAllowedAtMs: null }), expect.anything(), expect.anything());
    });

    it('fences a failed Health queue admission to the initiating Garmin lifecycle', async () => {
        seedGarminToken();
        hoisted.addSleepSyncQueueItem.mockRejectedValueOnce(new Error('lifecycle changed'));

        await expect(backfillGarminAPIHealth(createRequest()))
            .rejects.toMatchObject({ code: 'internal' });

        expect(hoisted.updateSleepSyncState).toHaveBeenLastCalledWith(
            'user-1',
            SLEEP_PROVIDERS.GarminAPI,
            expect.objectContaining({
                status: 'failed',
                healthBackfillStatus: 'failed',
                lastError: 'lifecycle changed',
            }),
            nowMs,
            garminLifecycleGuards(),
        );
    });

    it('clears the dashboard prompt suppression marker when Garmin request submission fails', async () => {
        seedGarminToken();
        hoisted.requestGet.mockRejectedValueOnce(new Error('garmin unavailable'));

        await expect(backfillGarminAPIHealth(createRequest()))
            .rejects.toMatchObject({ code: 'internal' });

        expect(hoisted.updateSleepSyncState).toHaveBeenCalledWith('user-1', SLEEP_PROVIDERS.GarminAPI, expect.objectContaining({
            status: 'failed',
            lastBackfillQueuedAtMs: null,
            nextBackfillAllowedAtMs: null,
        }), nowMs, garminLifecycleGuards());
    });

    it('does not claim cooldown or request Garmin windows when account deletion starts before the transaction', async () => {
        seedGarminToken();
        hoisted.transactionTombstoneData = {};

        await expect(backfillGarminAPIHealth(createRequest()))
            .rejects.toMatchObject({ code: 'failed-precondition' });

        expect(hoisted.transactionSet).not.toHaveBeenCalled();
        expect(hoisted.requestGet).not.toHaveBeenCalled();
    });

    it('aborts Garmin provider requests when account deletion starts between windows', async () => {
        seedGarminToken();
        hoisted.requestGet.mockImplementation(async () => {
            hoisted.tombstoneData = {};

            return undefined;
        });

        const result = await backfillGarminAPIHealth(createRequest());

        expect(result.queued).toBe(1);
        expect(hoisted.requestGet).toHaveBeenCalledTimes(1);
        expect(hoisted.updateSleepSyncState).not.toHaveBeenCalled();
    });

    it('aborts a clipped Garmin retry when account deletion starts after the rejected request', async () => {
        seedGarminToken();
        const expectedWindows = chunkSleepBackfillRange(startMs, nowMs, windowDays);
        const clippedStartMs = expectedWindows[0].startMs + (10 * 24 * 60 * 60 * 1000);
        hoisted.requestGet.mockImplementationOnce(async () => {
            hoisted.tombstoneData = {};
            throw {
                statusCode: 400,
                error: {
                    error: {
                        errorMessage: `start date before min start time ${Math.floor(clippedStartMs / 1000)}`,
                    },
                },
            };
        });

        const result = await backfillGarminAPIHealth(createRequest());

        expect(result.queued).toBe(0);
        expect(hoisted.requestGet).toHaveBeenCalledTimes(1);
        expect(hoisted.updateSleepSyncState).not.toHaveBeenCalled();
    });

    it.each([false, true])('recovers from a moving Garmin cutoff with a remembered cutoff: %s', async (remembered) => {
        seedGarminToken();
        const initialMinStartMs = nowMs - (30 * 24 * 60 * 60 * 1000);

        if (remembered) {
            hoisted.stateData = {
                providerMinBackfillStartMs: initialMinStartMs,
                providerMinBackfillStartProviderUserId: 'garmin-user-1',
            };
        }

        hoisted.updateSleepSyncState.mockImplementation(async (_userID, _provider, state) => {
            if (state.providerMinBackfillStartMs) {
                vi.setSystemTime(Date.now() + 3000);
            }
        });
        let acceptedMinStartMs = 0;
        hoisted.requestGet.mockImplementation(async ({ url }: { url: string }) => {
            // Both provider latency and state writes advance the rolling cutoff.
            vi.setSystemTime(Date.now() + 4000);
            const providerMinStartMs = initialMinStartMs + (Date.now() - nowMs);
            const requestStartMs = Number(new URL(url).searchParams.get('summaryStartTimeInSeconds')) * 1000;

            if (requestStartMs < providerMinStartMs) {
                throw {
                    statusCode: 400,
                    error: { errorMessage: `start before min start time of ${new Date(providerMinStartMs).toISOString()}` },
                };
            }

            acceptedMinStartMs = providerMinStartMs;
        });

        const result = await backfillGarminAPIHealth(createRequest());

        expect(result.sleepQueued).toBe(1);
        expect(result.healthQueued).toBe(countGarminHealthBackfillRequests(startMs, nowMs));
        expect(hoisted.addSleepSyncQueueItem).toHaveBeenCalledOnce();
        expect(hoisted.addSleepSyncQueueItem).toHaveBeenCalledWith(expect.objectContaining({
            rangeStartMs: startMs, rangeEndMs: nowMs,
        }));
        expect(hoisted.requestGet).toHaveBeenCalledTimes(remembered ? 2 : 3);
        expect(Date.parse(result.startDate)).toBeGreaterThan(acceptedMinStartMs);
        expect(Date.parse(result.startDate) - acceptedMinStartMs).toBeLessThanOrEqual(30_000);
        expect(logger.warn).not.toHaveBeenCalled();
        expect(logger.error).not.toHaveBeenCalled();
        expect(hoisted.updateSleepSyncState).toHaveBeenCalledWith('user-1', SLEEP_PROVIDERS.GarminAPI, expect.objectContaining({
            providerMinBackfillStartMs: Date.parse(result.startDate),
            lastError: null,
        }), nowMs);
    });

    it('keeps Garmin min-start recovery bounded without logging a nonexistent final retry', async () => {
        seedGarminToken();
        hoisted.stateData = {
            providerMinBackfillStartMs: nowMs - (30 * 24 * 60 * 60 * 1000),
            providerMinBackfillStartProviderUserId: 'garmin-user-1',
        };
        hoisted.requestGet.mockImplementation(async ({ url }: { url: string }) => {
            const requestStartMs = Number(new URL(url).searchParams.get('summaryStartTimeInSeconds')) * 1000;
            throw {
                statusCode: 400,
                error: { minStartTimeInSeconds: (requestStartMs / 1000) + 1 },
            };
        });

        await expect(backfillGarminAPIHealth(createRequest())).rejects.toMatchObject({ code: 'internal' });

        expect(hoisted.requestGet).toHaveBeenCalledTimes(3);
        expect(vi.mocked(logger.info).mock.calls.filter(([message, fields]) =>
            message === '[SleepBackfill][Garmin] Provider minimum adjusted.'
            && (fields as { outcome?: string }).outcome === 'retry_inline')).toHaveLength(2);
        expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
            '[SleepBackfill][Garmin] Minimum-start recovery limit reached.',
            expect.objectContaining({ summaryType: 'sleeps', statusCode: 400, recoveryAttempt: 3 }),
        );
        expect(logger.error).toHaveBeenCalled();
        expect(hoisted.addSleepSyncQueueItem).not.toHaveBeenCalled();
        expect(hoisted.updateSleepSyncState).toHaveBeenCalledWith('user-1', SLEEP_PROVIDERS.GarminAPI, expect.objectContaining({
            status: 'failed',
            lastBackfillQueuedAtMs: null,
            nextBackfillAllowedAtMs: null,
        }), expect.any(Number), garminLifecycleGuards());
    });

    it('caps Garmin retry headroom to preserve a short valid request window', async () => {
        seedGarminToken();
        hoisted.stateData = {
            providerMinBackfillStartMs: nowMs - 10_000,
            providerMinBackfillStartProviderUserId: 'garmin-user-1',
        };
        hoisted.requestGet.mockRejectedValueOnce({
            statusCode: 400,
            error: { minStartTimeInSeconds: (nowMs - 2500) / 1000 },
        });

        const result = await backfillGarminAPIHealth(createRequest());

        expect(result.sleepQueued).toBe(1);
        expect(hoisted.requestGet).toHaveBeenCalledTimes(2);
        const retryUrl = new URL(hoisted.requestGet.mock.calls[1][0].url);
        expect(Number(retryUrl.searchParams.get('summaryStartTimeInSeconds'))).toBe((nowMs / 1000) - 1);
        expect(Number(retryUrl.searchParams.get('summaryEndTimeInSeconds'))).toBe(nowMs / 1000);
    });

    it.each([0, 500])('does not retry at the encoded Garmin window end with %i fractional milliseconds', async (fractionalMs) => {
        seedGarminToken();
        vi.setSystemTime(nowMs + fractionalMs);
        hoisted.stateData = {
            providerMinBackfillStartMs: nowMs - 10_000,
            providerMinBackfillStartProviderUserId: 'garmin-user-1',
        };
        hoisted.requestGet.mockRejectedValueOnce({
            statusCode: 400,
            error: { minStartTimeInSeconds: nowMs / 1000 },
        });

        const result = await backfillGarminAPIHealth(createRequest());

        expect(result.sleepQueued).toBe(0);
        expect(hoisted.requestGet).toHaveBeenCalledOnce();
        expect(logger.info).toHaveBeenCalledWith('[SleepBackfill][Garmin] Provider minimum adjusted.', {
            summaryType: 'sleeps', statusCode: 400, recoveryAttempt: 1,
            requestedStartMs: nowMs - 10_000, requestedEndMs: nowMs + fractionalMs,
            providerMinimumStartMs: nowMs, nextStartMs: null, outcome: 'window_skipped',
        });
        expect(logger.warn).not.toHaveBeenCalled();
    });

    it('retries a Garmin window clipped to the provider min start time when Garmin returns one', async () => {
        seedGarminToken();
        const expectedWindows = chunkSleepBackfillRange(startMs, nowMs, windowDays);
        const clippedStartMs = expectedWindows[0].startMs + (10 * 24 * 60 * 60 * 1000);
        hoisted.requestGet
            .mockRejectedValueOnce({
                statusCode: 400,
                error: {
                    error: {
                        errorMessage: `start date before min start time ${Math.floor(clippedStartMs / 1000)}`,
                        privateBody: 'private-provider-body',
                    },
                },
                request: { headers: { Authorization: 'Bearer private-access-token' },
                    url: 'https://apis.garmin.com/private?token=private-pull-token' },
                providerUserId: 'private-provider-account',
            })
            .mockResolvedValue(undefined);

        const result = await backfillGarminAPIHealth(createRequest());

        expect(result.queued).toBe(expectedWindows.length);
        expect(logger.info).toHaveBeenCalledWith('[SleepBackfill][Garmin] Provider minimum adjusted.', {
            summaryType: 'sleeps', statusCode: 400, recoveryAttempt: 1,
            requestedStartMs: expectedWindows[0].startMs, requestedEndMs: expectedWindows[0].endMs,
            providerMinimumStartMs: clippedStartMs, nextStartMs: clippedStartMs + 30_000, outcome: 'retry_inline',
        });
        expect(logger.warn).not.toHaveBeenCalled();
        expect(JSON.stringify([vi.mocked(logger.info).mock.calls, vi.mocked(logger.warn).mock.calls,
            vi.mocked(logger.error).mock.calls])).not.toMatch(/private-provider-body|private-access-token|private-pull-token|private-provider-account|Authorization/);
        expect(hoisted.requestGet).toHaveBeenNthCalledWith(2, {
            timeout: 30_000,
            maxResponseBytes: 1024 * 1024,
            headers: {
                Authorization: 'Bearer garmin-access-token',
            },
            url: `https://apis.garmin.com/wellness-api/rest/backfill/sleeps?summaryStartTimeInSeconds=${Math.floor((clippedStartMs + 30_000) / 1000)}&summaryEndTimeInSeconds=${Math.floor(expectedWindows[0].endMs / 1000)}`,
        });
        expect(hoisted.updateSleepSyncState).toHaveBeenCalledWith('user-1', SLEEP_PROVIDERS.GarminAPI, expect.objectContaining({
            status: 'ready',
            lastBackfillQueueItems: expectedWindows.length,
            nextBackfillAllowedAtMs: nowMs + cooldownMs,
        }), nowMs);
    });

    it('retries a Garmin window clipped to an ISO provider min start time', async () => {
        seedGarminToken();
        const expectedWindows = chunkSleepBackfillRange(startMs, nowMs, windowDays);
        const clippedStartMs = expectedWindows[0].startMs + (10 * 24 * 60 * 60 * 1000);
        hoisted.requestGet
            .mockRejectedValueOnce({
                statusCode: 400,
                error: {
                    error: {
                        errorMessage: `start date before min start time ${new Date(clippedStartMs).toISOString()}`,
                    },
                },
            })
            .mockResolvedValue(undefined);

        const result = await backfillGarminAPIHealth(createRequest());

        expect(result.queued).toBe(expectedWindows.length);
        expect(hoisted.requestGet).toHaveBeenNthCalledWith(2, {
            timeout: 30_000,
            maxResponseBytes: 1024 * 1024,
            headers: {
                Authorization: 'Bearer garmin-access-token',
            },
            url: `https://apis.garmin.com/wellness-api/rest/backfill/sleeps?summaryStartTimeInSeconds=${Math.floor((clippedStartMs + 30_000) / 1000)}&summaryEndTimeInSeconds=${Math.floor(expectedWindows[0].endMs / 1000)}`,
        });
    });

    it('rounds fractional Garmin provider min start times up before adding retry headroom', async () => {
        seedGarminToken();
        const expectedWindows = chunkSleepBackfillRange(startMs, nowMs, windowDays);
        const minStartWholeSecondMs = expectedWindows[0].startMs + (10 * 24 * 60 * 60 * 1000);
        const minStartIso = new Date(minStartWholeSecondMs).toISOString().replace('.000Z', '.663777863Z');
        const ceiledStartMs = minStartWholeSecondMs + 1000 + 30_000;
        hoisted.requestGet
            .mockRejectedValueOnce({
                statusCode: 400,
                error: {
                    errorMessage: `[garmin-request-id]start ${new Date(expectedWindows[0].startMs).toISOString()} before min start time of ${minStartIso}`,
                },
            })
            .mockResolvedValue(undefined);

        const result = await backfillGarminAPIHealth(createRequest());

        expect(result.queued).toBe(expectedWindows.length);
        expect(hoisted.requestGet).toHaveBeenNthCalledWith(2, {
            timeout: 30_000,
            maxResponseBytes: 1024 * 1024,
            headers: {
                Authorization: 'Bearer garmin-access-token',
            },
            url: `https://apis.garmin.com/wellness-api/rest/backfill/sleeps?summaryStartTimeInSeconds=${Math.floor(ceiledStartMs / 1000)}&summaryEndTimeInSeconds=${Math.floor(expectedWindows[0].endMs / 1000)}`,
        });
        expect(hoisted.updateSleepSyncState).toHaveBeenCalledWith('user-1', SLEEP_PROVIDERS.GarminAPI, expect.objectContaining({
            providerMinBackfillStartMs: ceiledStartMs,
        }));
    });

    it('uses a remembered Garmin provider min start to avoid requesting older windows', async () => {
        seedGarminToken();
        hoisted.isGarminHealthSyncEnabled.mockReturnValue(false);
        const rememberedStartMs = Date.parse('2026-03-15T08:30:01.000Z');
        hoisted.stateData = {
            providerMinBackfillStartMs: rememberedStartMs,
            providerMinBackfillStartProviderUserId: 'garmin-user-1',
        };
        const expectedWindows = chunkSleepBackfillRange(rememberedStartMs, nowMs, windowDays);

        const result = await backfillGarminAPIHealth(createRequest());

        expect(result).toEqual({
            queued: expectedWindows.length,
            sleepQueued: expectedWindows.length,
            healthQueued: 0,
            startDate: new Date(rememberedStartMs).toISOString(),
            endDate: new Date(nowMs).toISOString(),
            nextAllowedAtMs: nowMs + cooldownMs,
        });
        expect(hoisted.requestGet).toHaveBeenCalledTimes(expectedWindows.length);
        expect(hoisted.requestGet).toHaveBeenNthCalledWith(1, {
            timeout: 30_000,
            maxResponseBytes: 1024 * 1024,
            headers: {
                Authorization: 'Bearer garmin-access-token',
            },
            url: `https://apis.garmin.com/wellness-api/rest/backfill/sleeps?summaryStartTimeInSeconds=${Math.floor(rememberedStartMs / 1000)}&summaryEndTimeInSeconds=${Math.floor(expectedWindows[0].endMs / 1000)}`,
        });
        expect(hoisted.transactionSet).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
            lastBackfillStartMs: rememberedStartMs,
            nextBackfillAllowedAtMs: nowMs + cooldownMs,
        }), { merge: true });
        expect(hoisted.updateSleepSyncState).toHaveBeenCalledWith('user-1', SLEEP_PROVIDERS.GarminAPI, expect.objectContaining({
            lastBackfillStartMs: rememberedStartMs,
            providerMinBackfillStartMs: rememberedStartMs,
            providerMinBackfillStartProviderUserId: 'garmin-user-1',
        }), nowMs);
    });

    it('ignores a remembered Garmin provider min start from a different provider user', async () => {
        seedGarminToken();
        hoisted.isGarminHealthSyncEnabled.mockReturnValue(false);
        const rememberedStartMs = Date.parse('2026-03-15T08:30:01.000Z');
        hoisted.stateData = {
            providerMinBackfillStartMs: rememberedStartMs,
            providerMinBackfillStartProviderUserId: 'previous-garmin-user',
        };
        const expectedWindows = chunkSleepBackfillRange(startMs, nowMs, windowDays);

        const result = await backfillGarminAPIHealth(createRequest());

        expect(result).toEqual({
            queued: expectedWindows.length,
            sleepQueued: expectedWindows.length,
            healthQueued: 0,
            startDate: new Date(startMs).toISOString(),
            endDate: new Date(nowMs).toISOString(),
            nextAllowedAtMs: nowMs + cooldownMs,
        });
        expect(hoisted.requestGet).toHaveBeenNthCalledWith(1, {
            timeout: 30_000,
            maxResponseBytes: 1024 * 1024,
            headers: {
                Authorization: 'Bearer garmin-access-token',
            },
            url: `https://apis.garmin.com/wellness-api/rest/backfill/sleeps?summaryStartTimeInSeconds=${Math.floor(expectedWindows[0].startMs / 1000)}&summaryEndTimeInSeconds=${Math.floor(expectedWindows[0].endMs / 1000)}`,
        });
        expect(hoisted.updateSleepSyncState).toHaveBeenCalledWith('user-1', SLEEP_PROVIDERS.GarminAPI, expect.not.objectContaining({
            providerMinBackfillStartMs: rememberedStartMs,
        }), nowMs);
    });

    it('learns Garmin provider min start once and skips older generated windows without provider calls', async () => {
        seedGarminToken();
        const ceiledStartMs = Date.parse('2026-04-15T08:30:02.000Z');
        const expectedWindows = chunkSleepBackfillRange(startMs, nowMs, windowDays);
        const overlappingWindow = expectedWindows.find(window => window.startMs < ceiledStartMs && window.endMs > ceiledStartMs);
        expect(overlappingWindow).toBeTruthy();
        hoisted.requestGet
            .mockRejectedValueOnce({
                statusCode: 400,
                error: {
                    errorMessage: `start ${new Date(startMs).toISOString()} before min start time of 2026-04-15T08:30:01.250000000Z`,
                },
            })
            .mockResolvedValue(undefined);

        const result = await backfillGarminAPIHealth(createRequest());

        expect(result.queued).toBe(1);
        expect(hoisted.requestGet).toHaveBeenCalledTimes(2);
        expect(hoisted.requestGet).toHaveBeenNthCalledWith(2, {
            timeout: 30_000,
            maxResponseBytes: 1024 * 1024,
            headers: {
                Authorization: 'Bearer garmin-access-token',
            },
            url: `https://apis.garmin.com/wellness-api/rest/backfill/sleeps?summaryStartTimeInSeconds=${Math.floor(ceiledStartMs / 1000)}&summaryEndTimeInSeconds=${Math.floor((overlappingWindow as { endMs: number }).endMs / 1000)}`,
        });
        expect(hoisted.updateSleepSyncState).toHaveBeenCalledWith('user-1', SLEEP_PROVIDERS.GarminAPI, expect.objectContaining({
            providerMinBackfillStartMs: ceiledStartMs,
        }));
    });

    it('retries a Garmin window when the provider uses minimum start time wording', async () => {
        seedGarminToken();
        const expectedWindows = chunkSleepBackfillRange(startMs, nowMs, windowDays);
        const clippedStartMs = expectedWindows[0].startMs + (10 * 24 * 60 * 60 * 1000);
        hoisted.requestGet
            .mockRejectedValueOnce({
                statusCode: 400,
                error: {
                    error: {
                        errorMessage: `requested start is before the minimum start time ${new Date(clippedStartMs).toISOString()}`,
                    },
                },
            })
            .mockResolvedValue(undefined);

        const result = await backfillGarminAPIHealth(createRequest());

        expect(result.queued).toBe(expectedWindows.length);
        expect(hoisted.requestGet).toHaveBeenNthCalledWith(2, {
            timeout: 30_000,
            maxResponseBytes: 1024 * 1024,
            headers: {
                Authorization: 'Bearer garmin-access-token',
            },
            url: `https://apis.garmin.com/wellness-api/rest/backfill/sleeps?summaryStartTimeInSeconds=${Math.floor((clippedStartMs + 30_000) / 1000)}&summaryEndTimeInSeconds=${Math.floor(expectedWindows[0].endMs / 1000)}`,
        });
    });

    it('retries a Garmin window when min start time is only present as a structured field', async () => {
        seedGarminToken();
        const expectedWindows = chunkSleepBackfillRange(startMs, nowMs, windowDays);
        const clippedStartMs = expectedWindows[0].startMs + (10 * 24 * 60 * 60 * 1000);
        hoisted.requestGet
            .mockRejectedValueOnce({
                statusCode: 400,
                error: {
                    minStartTimeInSeconds: Math.floor(clippedStartMs / 1000),
                },
            })
            .mockResolvedValue(undefined);

        const result = await backfillGarminAPIHealth(createRequest());

        expect(result.queued).toBe(expectedWindows.length);
        expect(hoisted.requestGet).toHaveBeenNthCalledWith(2, {
            timeout: 30_000,
            maxResponseBytes: 1024 * 1024,
            headers: {
                Authorization: 'Bearer garmin-access-token',
            },
            url: `https://apis.garmin.com/wellness-api/rest/backfill/sleeps?summaryStartTimeInSeconds=${Math.floor((clippedStartMs + 30_000) / 1000)}&summaryEndTimeInSeconds=${Math.floor(expectedWindows[0].endMs / 1000)}`,
        });
    });

    it('rounds decimal structured Garmin min start seconds up before adding retry headroom', async () => {
        seedGarminToken();
        const expectedWindows = chunkSleepBackfillRange(startMs, nowMs, windowDays);
        const clippedStartMs = expectedWindows[0].startMs + (10 * 24 * 60 * 60 * 1000);
        const ceiledStartMs = clippedStartMs + 1000 + 30_000;
        hoisted.requestGet
            .mockRejectedValueOnce({
                statusCode: 400,
                error: {
                    minStartTimeInSeconds: `${Math.floor(clippedStartMs / 1000)}.663`,
                },
            })
            .mockResolvedValue(undefined);

        const result = await backfillGarminAPIHealth(createRequest());

        expect(result.queued).toBe(expectedWindows.length);
        expect(hoisted.requestGet).toHaveBeenNthCalledWith(2, {
            timeout: 30_000,
            maxResponseBytes: 1024 * 1024,
            headers: {
                Authorization: 'Bearer garmin-access-token',
            },
            url: `https://apis.garmin.com/wellness-api/rest/backfill/sleeps?summaryStartTimeInSeconds=${Math.floor(ceiledStartMs / 1000)}&summaryEndTimeInSeconds=${Math.floor(expectedWindows[0].endMs / 1000)}`,
        });
        expect(hoisted.updateSleepSyncState).toHaveBeenCalledWith('user-1', SLEEP_PROVIDERS.GarminAPI, expect.objectContaining({
            providerMinBackfillStartMs: ceiledStartMs,
        }));
    });

    it('advances by one request second plus headroom when Garmin returns the same start second', async () => {
        seedGarminToken();
        const expectedWindows = chunkSleepBackfillRange(startMs, nowMs, windowDays);
        const bumpedStartMs = expectedWindows[0].startMs + 1000 + 30_000;
        hoisted.requestGet
            .mockRejectedValueOnce({
                statusCode: 400,
                error: {
                    error: {
                        errorMessage: `start date before min start time ${Math.floor(expectedWindows[0].startMs / 1000)}`,
                    },
                },
            })
            .mockResolvedValue(undefined);

        const result = await backfillGarminAPIHealth(createRequest());

        expect(result.queued).toBe(expectedWindows.length);
        expect(hoisted.requestGet).toHaveBeenNthCalledWith(2, {
            timeout: 30_000,
            maxResponseBytes: 1024 * 1024,
            headers: {
                Authorization: 'Bearer garmin-access-token',
            },
            url: `https://apis.garmin.com/wellness-api/rest/backfill/sleeps?summaryStartTimeInSeconds=${Math.floor(bumpedStartMs / 1000)}&summaryEndTimeInSeconds=${Math.floor(expectedWindows[0].endMs / 1000)}`,
        });
        expect(hoisted.updateSleepSyncState).toHaveBeenCalledWith('user-1', SLEEP_PROVIDERS.GarminAPI, expect.objectContaining({
            providerMinBackfillStartMs: bumpedStartMs,
        }));
    });

    it('skips a clipped Garmin min-start retry when that clipped window was already requested', async () => {
        seedGarminToken();
        const expectedWindows = chunkSleepBackfillRange(startMs, nowMs, windowDays);
        const clippedStartMs = expectedWindows[0].startMs + (10 * 24 * 60 * 60 * 1000);
        hoisted.requestGet
            .mockRejectedValueOnce({
                statusCode: 400,
                error: {
                    error: {
                        errorMessage: `start date before min start time ${Math.floor(clippedStartMs / 1000)}`,
                    },
                },
            })
            .mockRejectedValueOnce({ statusCode: 409 })
            .mockResolvedValue(undefined);

        const result = await backfillGarminAPIHealth(createRequest());

        expect(result.queued).toBe(expectedWindows.length - 1);
        expect(hoisted.requestGet).toHaveBeenNthCalledWith(2, {
            timeout: 30_000,
            maxResponseBytes: 1024 * 1024,
            headers: {
                Authorization: 'Bearer garmin-access-token',
            },
            url: `https://apis.garmin.com/wellness-api/rest/backfill/sleeps?summaryStartTimeInSeconds=${Math.floor((clippedStartMs + 30_000) / 1000)}&summaryEndTimeInSeconds=${Math.floor(expectedWindows[0].endMs / 1000)}`,
        });
        expect(hoisted.updateSleepSyncState).toHaveBeenCalledWith('user-1', SLEEP_PROVIDERS.GarminAPI, expect.objectContaining({
            status: 'ready',
            lastBackfillQueueItems: expectedWindows.length - 1,
            nextBackfillAllowedAtMs: nowMs + cooldownMs,
        }), nowMs);
    });

    it('keeps a non-finite Garmin cutoff at WARNING without logging an invalid timestamp', async () => {
        seedGarminToken();
        hoisted.requestGet.mockRejectedValueOnce({
            statusCode: 400,
            error: { minStartTimeInSeconds: '9'.repeat(400) },
        });

        const result = await backfillGarminAPIHealth(createRequest());

        expect(result.sleepQueued).toBe(chunkSleepBackfillRange(startMs, nowMs, windowDays).length - 1);
        expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
            '[SleepBackfill][Garmin] Provider minimum unavailable; skipping Sleep window.',
            { summaryType: 'sleeps', statusCode: 400, recoveryAttempt: 1, requestedStartMs: startMs,
                requestedEndMs: chunkSleepBackfillRange(startMs, nowMs, windowDays)[0].endMs, providerMinimumStartMs: null },
        );
        expect(logger.info).not.toHaveBeenCalledWith('[SleepBackfill][Garmin] Provider minimum adjusted.', expect.anything());
    });

    it('skips Garmin windows before the provider min start time when Garmin does not return a usable min start', async () => {
        seedGarminToken();
        hoisted.requestGet
            .mockRejectedValueOnce({
                statusCode: 400,
                error: {
                    error: {
                        errorMessage: 'start date before min start time: private-provider-body',
                    },
                },
            })
            .mockResolvedValue(undefined);

        const result = await backfillGarminAPIHealth(createRequest());

        expect(result.queued).toBe(chunkSleepBackfillRange(startMs, nowMs, windowDays).length - 1);
        expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
            '[SleepBackfill][Garmin] Provider minimum unavailable; skipping Sleep window.',
            { summaryType: 'sleeps', statusCode: 400, recoveryAttempt: 1, requestedStartMs: startMs,
                requestedEndMs: chunkSleepBackfillRange(startMs, nowMs, windowDays)[0].endMs, providerMinimumStartMs: null },
        );
        expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain('private-provider-body');
        expect(hoisted.updateSleepSyncState).toHaveBeenCalledWith('user-1', SLEEP_PROVIDERS.GarminAPI, expect.objectContaining({
            status: 'ready',
            lastBackfillQueueItems: result.queued,
            nextBackfillAllowedAtMs: nowMs + cooldownMs,
        }), nowMs);
    });
});
