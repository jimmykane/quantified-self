import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as admin from 'firebase-admin';
import * as history from './history';
import { HistoryLifecycleChangedError, HistoryWindowTooLargeError, type HistoryExecution } from './connection-history/execution';
import * as tokens from './tokens';
import * as requestHelper from './request-helper';
import * as oauth2 from './OAuth2';
import * as logger from 'firebase-functions/logger';
import { ProviderPendingDisconnectError } from './shared/provider-pending-disconnect-error';
import { COROSAPIAuth2ServiceTokenInterface, ServiceNames, type SuuntoAPIAuth2ServiceTokenInterface } from '@sports-alliance/sports-lib';

// Hoisted mocks (Vitest requirement)
const hoisted = vi.hoisted(() => {
    const batchSetMock = vi.fn();
    const batchCommitMock = vi.fn();

    const batchMock = vi.fn(() => ({
        set: batchSetMock,
        commit: batchCommitMock
    }));

    const getMock = vi.fn();
    const collectionMock = vi.fn();
    const runTransactionMock = vi.fn();
    const transactionGetAllMock = vi.fn();
    const getUserDeletionGuardState = vi.fn();
    const getUserDeletionGuardStateInTransaction = vi.fn();
    const assertActiveCOROSAccountInTransaction = vi.fn();

    const docMock = vi.fn(() => ({
        get: getMock,
        collection: collectionMock
    }));

    return {
        batchSetMock,
        batchCommitMock,
        batchMock,
        getMock,
        collectionMock,
        docMock,
        getActiveCOROSTokenSnapshot: vi.fn(),
        runTransactionMock,
        transactionGetAllMock,
        getUserDeletionGuardState,
        getUserDeletionGuardStateInTransaction,
        assertActiveCOROSAccountInTransaction,
        dispatchConnectionHistoryWorkoutBatch: vi.fn(),
    };
});

// Mock dependencies
vi.mock('firebase-admin', () => {
    return {
        firestore: Object.assign(() => ({
            collection: hoisted.collectionMock,
            doc: hoisted.docMock,
            batch: hoisted.batchMock,
            runTransaction: hoisted.runTransactionMock,
        }), {
            batch: hoisted.batchMock,
            Timestamp: {
                fromDate: vi.fn((date) => date)
            },
            __mocks: {
                batchSetMock: hoisted.batchSetMock,
                batchCommitMock: hoisted.batchCommitMock,
                batchMock: hoisted.batchMock,
                collectionMock: hoisted.collectionMock,
                docMock: hoisted.docMock,
                getMock: hoisted.getMock,
            },
        })
    };
});

vi.mock('./tokens', async importOriginal => ({
    ...await importOriginal<typeof import('./tokens')>(),
    getTokenData: vi.fn().mockResolvedValue({ accessToken: 'testToken', userName: 'testUser' })
}));

// We use the real request-helper but we need it to be unmocked if test-setup mocks it
vi.unmock('./request-helper');

vi.mock('./request-helper', () => ({
    get: vi.fn(),
    default: {
        get: vi.fn()
    }
}));

vi.mock('./utils', () => ({
    generateIDFromParts: vi.fn().mockReturnValue('mockID')
}));

vi.mock('./queue', () => ({
    dispatchConnectionHistoryWorkoutBatch: hoisted.dispatchConnectionHistoryWorkoutBatch,
}));

vi.mock('./OAuth2', () => ({
    getServiceConfig: vi.fn().mockReturnValue({ tokenCollectionName: 'tokens' })
}));

vi.mock('./config', () => ({
    config: {
        suuntoapp: { client_id: 'id', client_secret: 'secret', subscription_key: 'sub-key' },
        corosapi: { client_id: 'cid', client_secret: 'csecret' }
    }
}));

vi.mock('./coros/queue', () => ({
    convertCOROSWorkoutsToQueueItems: vi.fn(async (data: any[], openId: string) => data.map((d, i) => ({
        id: `coros-${openId}-${i}`,
        workoutID: d.workoutId ?? d.workoutID ?? `w-${i}`,
        queueRevision: `revision-${i}`,
        dateCreated: 1_777_000_000_000 + i,
        retryCount: 0,
        processed: false,
        dispatchedToCloudTask: null,
    })))
}));

vi.mock('./coros/account', () => ({
    getActiveCOROSTokenSnapshot: (...args: unknown[]) => hoisted.getActiveCOROSTokenSnapshot(...args),
    assertActiveCOROSAccountInTransaction: (...args: unknown[]) => hoisted.assertActiveCOROSAccountInTransaction(...args),
    normalizeCOROSOpenId: (value: unknown) => {
        if (typeof value !== 'string') return null;
        const normalized = value.trim();
        const hasControlCharacter = [...normalized].some(character => {
            const codePoint = character.codePointAt(0);
            return codePoint !== undefined && (codePoint <= 0x1f || codePoint === 0x7f);
        });
        return normalized && !normalized.includes('/') && !hasControlCharacter
            ? normalized
            : null;
    },
}));

vi.mock('./shared/user-deletion-guard', () => ({
    getUserDeletionGuardState: (...args: unknown[]) => hoisted.getUserDeletionGuardState(...args),
    getUserDeletionGuardStateInTransaction: (...args: unknown[]) => hoisted.getUserDeletionGuardStateInTransaction(...args),
    UserDeletionGuardReadError: class UserDeletionGuardReadError extends Error {
        readonly name = 'UserDeletionGuardReadError';
    },
}));

describe('history', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        hoisted.dispatchConnectionHistoryWorkoutBatch.mockReset().mockResolvedValue(undefined);
        vi.mocked(tokens.getTokenData).mockReset().mockResolvedValue({ accessToken: 'testToken', userName: 'testUser' } as any);
        hoisted.batchSetMock.mockReset();
        hoisted.batchCommitMock.mockReset();
        hoisted.batchCommitMock.mockResolvedValue({});
        hoisted.batchMock.mockClear();
        hoisted.collectionMock.mockReset();
        hoisted.getMock.mockReset();
        hoisted.docMock.mockReset();
        hoisted.getActiveCOROSTokenSnapshot.mockReset();
        hoisted.getActiveCOROSTokenSnapshot.mockResolvedValue({ id: 'active-coros-token' });
        hoisted.assertActiveCOROSAccountInTransaction.mockReset();
        hoisted.assertActiveCOROSAccountInTransaction.mockResolvedValue(undefined);
        hoisted.getUserDeletionGuardState.mockReset();
        hoisted.getUserDeletionGuardState.mockResolvedValue({
            userExists: true,
            deletionInProgress: false,
            shouldSkip: false,
        });
        hoisted.getUserDeletionGuardStateInTransaction.mockReset();
        hoisted.getUserDeletionGuardStateInTransaction.mockResolvedValue({
            userExists: true,
            deletionInProgress: false,
            shouldSkip: false,
        });
        hoisted.runTransactionMock.mockReset();
        hoisted.transactionGetAllMock.mockReset();
        hoisted.transactionGetAllMock.mockImplementation(async (...refs: unknown[]) => refs.map(() => ({
            exists: false,
            data: () => undefined,
        })));
        let historyLeaseMetadata: Record<string, unknown> | undefined;
        hoisted.batchSetMock.mockImplementation((_ref, payload: Record<string, unknown>) => {
            if (Object.prototype.hasOwnProperty.call(payload, 'historyImportLeaseOwner')) {
                historyLeaseMetadata = { ...historyLeaseMetadata, ...payload };
            }
        });
        hoisted.runTransactionMock.mockImplementation(async (runner: (transaction: {
            set: typeof hoisted.batchSetMock;
            get: ReturnType<typeof vi.fn>;
            getAll: typeof hoisted.transactionGetAllMock;
        }) => unknown) => runner({
            set: hoisted.batchSetMock,
            get: vi.fn().mockImplementation(async () => ({
                exists: true,
                data: () => historyLeaseMetadata,
            })),
            getAll: hoisted.transactionGetAllMock,
        }));

        // Default Firestore shape
        const defaultTokensGet = vi.fn().mockResolvedValue({
            size: 1,
            docs: [{ id: 'token1' }]
        });

        hoisted.collectionMock.mockReturnValue({
            doc: hoisted.docMock,
            get: defaultTokensGet
        });

        hoisted.docMock.mockReturnValue({
            id: 'doc-id',
            get: hoisted.getMock,
            collection: hoisted.collectionMock
        });
    });

    describe('getNextAllowedHistoryImportDate', () => {
        it('should return null if no meta document exists', async () => {
            const firestore = admin.firestore();
            vi.mocked(firestore.collection('').doc('').collection('').doc('').get, { partial: true }).mockResolvedValue({ exists: false });

            const result = await history.getNextAllowedHistoryImportDate('uid', ServiceNames.SuuntoApp);
            expect(result).toBeNull();
        });

        it('should return the correct date if throttled', async () => {
            const firestore = admin.firestore();
            const lastImportTime = Date.now() - (1 * 24 * 60 * 60 * 1000); // 1 day ago
            vi.mocked(firestore.collection('').doc('').collection('').doc('').get, { partial: true }).mockResolvedValue({
                exists: true,
                data: () => ({
                    didLastHistoryImport: lastImportTime,
                    processedActivitiesFromLastHistoryImportCount: 1000
                })
            });

            const result = await history.getNextAllowedHistoryImportDate('uid', ServiceNames.SuuntoApp);
            expect(result).toBeInstanceOf(Date);
            // 1000 items / 500 per day = 2 days cooldown.
            // lastImport + 2 days = lastImport + 172800000ms
            expect(result!.getTime()).toBe(lastImportTime + (2 * 24 * 60 * 60 * 1000));
        });

        it('should return null if processedActivitiesFromLastHistoryImportCount is 0', async () => {
            const firestore = admin.firestore();
            vi.mocked(firestore.collection('').doc('').collection('').doc('').get, { partial: true }).mockResolvedValue({
                exists: true,
                data: () => ({
                    didLastHistoryImport: Date.now(),
                    processedActivitiesFromLastHistoryImportCount: 0
                })
            });

            const result = await history.getNextAllowedHistoryImportDate('uid', ServiceNames.SuuntoApp);
            expect(result).toBeNull();
        });
    });

    describe('isAllowedToDoHistoryImport', () => {
        it('should return true if no nextAllowedDate', async () => {
            const firestore = admin.firestore();
            vi.mocked(firestore.collection('').doc('').collection('').doc('').get, { partial: true }).mockResolvedValue({ exists: false });

            const result = await history.isAllowedToDoHistoryImport('uid', ServiceNames.SuuntoApp);
            expect(result).toBe(true);
        });

        it('should return false if nextAllowedDate is in the future', async () => {
            const firestore = admin.firestore();
            vi.mocked(firestore.collection('').doc('').collection('').doc('').get, { partial: true }).mockResolvedValue({
                exists: true,
                data: () => ({
                    didLastHistoryImport: Date.now(), // just now
                    processedActivitiesFromLastHistoryImportCount: 500 // 1 day cooldown
                })
            });

            const result = await history.isAllowedToDoHistoryImport('uid', ServiceNames.SuuntoApp);
            expect(result).toBe(false);
        });

        it('should return false if nextAllowedDate is exactly now', async () => {
            const now = Date.now();
            vi.setSystemTime(now);

            const firestore = admin.firestore();
            vi.mocked(firestore.collection('').doc('').collection('').doc('').get, { partial: true }).mockResolvedValue({
                exists: true,
                data: () => ({
                    didLastHistoryImport: now - (1 * 24 * 60 * 60 * 1000), // 1 day ago
                    processedActivitiesFromLastHistoryImportCount: 500 // 1 day cooldown
                })
            });

            const result = await history.isAllowedToDoHistoryImport('uid', ServiceNames.SuuntoApp);
            // nextAllowedDate (now) > now is false, so !(false) is true
            expect(result).toBe(true);

            vi.useRealTimers();
        });

        it('should return true if nextAllowedDate is 1ms in the past', async () => {
            const now = Date.now();
            vi.setSystemTime(now);

            const firestore = admin.firestore();
            vi.mocked(firestore.collection('').doc('').collection('').doc('').get, { partial: true }).mockResolvedValue({
                exists: true,
                data: () => ({
                    didLastHistoryImport: now - (1 * 24 * 60 * 60 * 1000) - 1, // 1 day + 1ms ago
                    processedActivitiesFromLastHistoryImportCount: 500 // 1 day cooldown
                })
            });

            const result = await history.isAllowedToDoHistoryImport('uid', ServiceNames.SuuntoApp);
            expect(result).toBe(true);

            vi.useRealTimers();
        });

        it('should return true if nextAllowedDate is in the past', async () => {
            const firestore = admin.firestore();
            vi.mocked(firestore.collection('').doc('').collection('').doc('').get, { partial: true }).mockResolvedValue({
                exists: true,
                data: () => ({
                    didLastHistoryImport: Date.now() - (2 * 24 * 60 * 60 * 1000), // 2 days ago
                    processedActivitiesFromLastHistoryImportCount: 500 // 1 day cooldown
                })
            });

            const result = await history.isAllowedToDoHistoryImport('uid', ServiceNames.SuuntoApp);
            expect(result).toBe(true);
        });
    });

    it('keeps one manual reservation across windows even after the first starts its cooldown', async () => {
        const meta: Record<string, unknown> = {};
        hoisted.runTransactionMock.mockImplementation(async runner => runner({
            get: vi.fn(async () => ({ exists: true, data: () => ({ ...meta }) })),
            getAll: hoisted.transactionGetAllMock,
            set: vi.fn((_ref, data) => {
                if ('historyImportLeaseOwner' in data || 'didLastHistoryImport' in data) Object.assign(meta, data);
                hoisted.batchSetMock(_ref, data);
            }),
        }));
        vi.mocked(requestHelper.get).mockResolvedValue(JSON.stringify({ payload: [{ workoutKey: 'w1' }] }));
        const start = new Date('2026-09-01');
        await history.withActivityHistoryImportReservation('uid', ServiceNames.SuuntoApp, async importWindow => {
            await importWindow(start, start);
            expect(Number(meta.didLastHistoryImport)).toBeGreaterThan(0);
            expect(meta.processedActivitiesFromLastHistoryImportCount).toBe(1);
            await expect(history.addHistoryToQueue('uid', ServiceNames.SuuntoApp, start, start))
                .rejects.toMatchObject({ code: 'already-exists' });
            await importWindow(start, new Date('2026-09-02'), {
                cumulativeMetadata: { startDate: start, endDate: new Date('2026-09-02'), processedActivitiesCountOffset: 1 },
            });
        });
        expect(requestHelper.get).toHaveBeenCalledTimes(2);
        expect(meta.processedActivitiesFromLastHistoryImportCount).toBe(2);
        expect(hoisted.batchSetMock.mock.calls.filter(([, data]) => typeof data.historyImportLeaseOwner === 'string')).toHaveLength(1);
    });

    function expectOnlyHistoryLeaseWrites() {
        expect(hoisted.batchSetMock.mock.calls.map(([, payload]) => payload)).toEqual([
            expect.objectContaining({
                historyImportLeaseOwner: expect.any(String),
                historyImportLeaseExpiresAt: expect.any(Number),
            }),
            expect.objectContaining({ historyImportLeaseOwner: expect.anything() }),
        ]);
    }

    describe('manual history lease fencing', () => {
        function useMetadata(meta: Record<string, unknown>) {
            hoisted.runTransactionMock.mockImplementation(async runner => runner({
                get: vi.fn(async () => ({ exists: true, data: () => ({ ...meta }) })),
                getAll: hoisted.transactionGetAllMock,
                set: vi.fn((ref, data) => {
                    Object.assign(meta, data);
                    hoisted.batchSetMock(ref, data);
                }),
            }));
        }

        it.each([
            [ServiceNames.COROSAPI, false, 'deletion'],
            [ServiceNames.COROSAPI, false, 'disconnect'],
            [ServiceNames.SuuntoApp, false, 'deletion'],
            [ServiceNames.SuuntoApp, false, 'disconnect'],
            [ServiceNames.SuuntoApp, true, 'deletion'],
            [ServiceNames.SuuntoApp, true, 'disconnect'],
        ] as const)('keeps %s token lifecycle refusal callable-safe (forced refresh: %s, reason: %s)', async (service, forcedRefresh, reason) => {
            const error = reason === 'deletion'
                ? new tokens.TokenRefreshSkippedForDeletedUserError('uid', service, 'token1', 'before_refresh')
                : new tokens.TokenUseSkippedForPendingDisconnectError('uid', service, 'token1', 'before_refresh');

            if (forcedRefresh) {
                vi.mocked(tokens.getTokenData).mockResolvedValueOnce({ accessToken: 'testToken', userName: 'testUser' } as Awaited<ReturnType<typeof tokens.getTokenData>>);
                vi.mocked(requestHelper.get).mockReset().mockRejectedValueOnce({ statusCode: 403 });
            }

            vi.mocked(tokens.getTokenData).mockRejectedValueOnce(error);

            await expect(history.addHistoryToQueue('uid', service, new Date(), new Date()))
                .rejects.toBeInstanceOf(reason === 'deletion' ? history.HistoryImportSkippedForDeletedUserError : HistoryLifecycleChangedError);
            expect(requestHelper.get).toHaveBeenCalledTimes(forcedRefresh ? 1 : 0);
            expectOnlyHistoryLeaseWrites();
            expect(logger.error).not.toHaveBeenCalled();
        });

        it('keeps the active-account disconnect guard within the same manual lifecycle response', async () => {
            hoisted.getActiveCOROSTokenSnapshot.mockRejectedValueOnce(new ProviderPendingDisconnectError('uid', ServiceNames.COROSAPI, 'active_account_lookup'));
            await expect(history.addHistoryToQueue('uid', ServiceNames.COROSAPI, new Date(), new Date()))
                .rejects.toBeInstanceOf(HistoryLifecycleChangedError);
            expect(requestHelper.get).not.toHaveBeenCalled();
            expectOnlyHistoryLeaseWrites();
        });

        it('preserves the cooldown code and exact next-allowed date inside atomic admission', async () => {
            const lastImport = Date.now();
            useMetadata({ didLastHistoryImport: lastImport, processedActivitiesFromLastHistoryImportCount: 500 });
            const operation = vi.fn();
            await expect(history.withActivityHistoryImportReservation('uid', ServiceNames.COROSAPI, operation))
                .rejects.toMatchObject({ code: 'permission-denied', message: `History import is not allowed until ${new Date(lastImport + 86_400_000).toISOString()}` });
            expect(operation).not.toHaveBeenCalled();
            expect(hoisted.batchSetMock).not.toHaveBeenCalled();
        });

        it('rejects a missing COROS root at admission with the existing callable reconnect response', async () => {
            hoisted.runTransactionMock.mockImplementationOnce(async runner => runner({
                get: vi.fn(async () => ({ exists: false, data: () => undefined })),
                set: hoisted.batchSetMock,
            }));
            await expect(history.withActivityHistoryImportReservation('uid', ServiceNames.COROSAPI, vi.fn()))
                .rejects.toMatchObject({ code: 'unauthenticated', httpErrorCode: { status: 401 }, message: 'Reconnect COROS before importing history.' });
            expect(hoisted.batchSetMock).not.toHaveBeenCalled();
        });

        it('makes deletion admission errors callable-safe instead of relying on a plain Error code', async () => {
            hoisted.getUserDeletionGuardStateInTransaction.mockResolvedValueOnce({ shouldSkip: true });
            const operation = vi.fn();
            await expect(history.withActivityHistoryImportReservation('uid', ServiceNames.COROSAPI, operation))
                .rejects.toMatchObject({ code: 'failed-precondition', httpErrorCode: { status: 400 } });
            expect(operation).not.toHaveBeenCalled();
            expect(hoisted.batchSetMock).not.toHaveBeenCalled();
        });

        it('keeps generic already-exists queue errors observable as failed batches', async () => {
            vi.mocked(requestHelper.get).mockResolvedValueOnce(JSON.stringify({ payload: [{ workoutKey: 'w1' }] }));
            const error = Object.assign(new Error('Unexpected database failure'), { code: 'already-exists' });
            hoisted.transactionGetAllMock.mockRejectedValueOnce(error);
            await expect(history.addHistoryToQueue('uid', ServiceNames.SuuntoApp, new Date(), new Date()))
                .resolves.toMatchObject({ successCount: 0, failureCount: 1, failedBatches: 1 });
            expect(logger.error).toHaveBeenCalledWith(expect.any(String), error);
        });

        it.each(['owner', 'expiry', 'connection'] as const)('rejects a stale %s before queue or history writes', async change => {
            const meta: Record<string, unknown> = {};
            useMetadata(meta);
            vi.mocked(tokens.getTokenData).mockResolvedValue({ accessToken: 'test', openId: 'active-coros-token' } as COROSAPIAuth2ServiceTokenInterface);
            vi.mocked(requestHelper.get).mockImplementationOnce(async () => {
                if (change === 'owner') meta.historyImportLeaseOwner = 'replacement';

                if (change === 'expiry') meta.historyImportLeaseExpiresAt = Date.now() - 1;

                if (change === 'connection') meta.connectionStateGeneration = 'replacement-connection';

                return JSON.stringify({ result: '0000', data: [{ workoutId: '1' }] });
            });
            await expect(history.addHistoryToQueue('uid', ServiceNames.COROSAPI, new Date(), new Date()))
                .rejects.toBeInstanceOf(HistoryLifecycleChangedError);
            expect(hoisted.batchSetMock.mock.calls.filter(([, data]) => 'didLastHistoryImport' in data || 'fromHistory' in data)).toHaveLength(0);
        });
    });

    describe('addHistoryToQueue', () => {
        function automaticExecution(serviceName = ServiceNames.SuuntoApp): HistoryExecution {
            return {
                userID: 'uid', serviceName, runId: 'current-run', tokenPath: 'token', providerUserId: 'testUser',
                cooldownStartedAtMs: Date.now(), requiredDocumentFieldValues: [],
                beforeRequest: vi.fn(), inTransaction: vi.fn(), onQueued: vi.fn(),
            };
        }

        it.each([ServiceNames.SuuntoApp, ServiceNames.COROSAPI])('dispatches the bounded %s automatic batch only after durable admission and child registration', async serviceName => {
            const execution = automaticExecution(serviceName);
            hoisted.getMock.mockResolvedValue({ id: 'testUser' });
            vi.mocked(tokens.getTokenData).mockResolvedValue({ accessToken: 'test', userName: 'testUser', openId: 'testUser' } as Awaited<ReturnType<typeof tokens.getTokenData>>);
            vi.mocked(requestHelper.get).mockResolvedValue(JSON.stringify(serviceName === ServiceNames.SuuntoApp
                ? { payload: [{ workoutKey: 'w1' }] }
                : { result: '0000', data: [{ workoutId: 'w1' }] }));
            const commit = hoisted.runTransactionMock.getMockImplementation()!;
            let committed = false;
            hoisted.runTransactionMock.mockImplementation(async runner => {
                const result = await commit(runner);
                committed = true;

                return result;
            });
            let dispatchObservation: { committed: boolean; registeredChildren: number } | undefined;
            hoisted.dispatchConnectionHistoryWorkoutBatch.mockImplementation(async () => {
                dispatchObservation = { committed, registeredChildren: vi.mocked(execution.onQueued).mock.calls.length };
            });

            const result = await history.addHistoryToQueue('uid', serviceName, new Date('2026-09-01'), new Date('2026-09-02'), { execution, maxItems: 100 });

            expect(result.successCount).toBe(1);
            expect(hoisted.dispatchConnectionHistoryWorkoutBatch).toHaveBeenCalledExactlyOnceWith(execution, [expect.any(String)]);
            expect(dispatchObservation).toEqual({ committed: true, registeredChildren: 1 });
            expect(hoisted.batchSetMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
                connectionHistoryRunId: execution.runId, firebaseUserID: 'uid', processed: false,
            }));
        });

        it.each([ServiceNames.SuuntoApp, ServiceNames.COROSAPI])('does not readmit a retained %s failure from an overlapping history window', async serviceName => {
            const execution = automaticExecution(serviceName);
            const id = serviceName === ServiceNames.SuuntoApp ? 'mockID' : 'coros-testUser-0';
            const collection = serviceName === ServiceNames.SuuntoApp ? 'suuntoAppWorkoutQueue' : 'COROSAPIWorkoutQueue';
            execution.retainedFailedChildPaths = new Set([`${collection}/${id}`]);
            hoisted.getMock.mockResolvedValue({ id: 'testUser' });
            vi.mocked(tokens.getTokenData).mockResolvedValue({ accessToken: 'test', userName: 'testUser', openId: 'testUser' } as Awaited<ReturnType<typeof tokens.getTokenData>>);
            vi.mocked(requestHelper.get).mockResolvedValue(JSON.stringify(serviceName === ServiceNames.SuuntoApp
                ? { payload: [{ workoutKey: 'w1' }] }
                : { result: '0000', data: [{ workoutId: 'w1' }] }));
            const startDate = new Date('2026-09-01'), endDate = new Date('2026-09-02');

            const result = await history.addHistoryToQueue('uid', serviceName, startDate, endDate, {
                execution, maxItems: 100,
                cumulativeMetadata: { startDate, endDate, processedActivitiesCountOffset: 5 },
            });

            expect(result).toMatchObject({ successCount: 0, failureCount: 0 });
            expect(execution.onQueued).not.toHaveBeenCalled();
            expect(hoisted.dispatchConnectionHistoryWorkoutBatch).not.toHaveBeenCalled();
            expect(hoisted.batchSetMock.mock.calls.filter(([, data]) => data.fromHistory)).toHaveLength(0);
            expect(hoisted.batchSetMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ processedActivitiesFromLastHistoryImportCount: 5 }), { merge: true });
        });

        it('leaves failed automatic dispatch durably admitted for scheduled recovery', async () => {
            const execution = automaticExecution();
            hoisted.getMock.mockResolvedValue({ id: 'testUser' });
            vi.mocked(requestHelper.get).mockResolvedValue(JSON.stringify({ payload: [{ workoutKey: 'w1' }] }));
            hoisted.dispatchConnectionHistoryWorkoutBatch.mockRejectedValue(new Error('PRIVATE_ENQUEUE_FAILURE'));

            const result = await history.addHistoryToQueue('uid', ServiceNames.SuuntoApp, new Date(), new Date(), { execution, maxItems: 100 });

            expect(result).toMatchObject({ successCount: 1, failureCount: 0, processedBatches: 1 });
            expect(execution.onQueued).toHaveBeenCalledTimes(1);
            expect(hoisted.runTransactionMock).toHaveBeenCalledTimes(1);
        });

        it('propagates a changed connection before automatic dispatch', async () => {
            const execution = automaticExecution();
            hoisted.getMock.mockResolvedValue({ id: 'testUser' });
            vi.mocked(requestHelper.get).mockResolvedValue(JSON.stringify({ payload: [{ workoutKey: 'w1' }] }));
            hoisted.dispatchConnectionHistoryWorkoutBatch.mockRejectedValue(new HistoryLifecycleChangedError());

            await expect(history.addHistoryToQueue('uid', ServiceNames.SuuntoApp, new Date(), new Date(), { execution, maxItems: 100 }))
                .rejects.toBeInstanceOf(HistoryLifecycleChangedError);
        });

        it('does not turn durable admission into a retry when the fallback diagnostic throws', async () => {
            const execution = automaticExecution();
            hoisted.getMock.mockResolvedValue({ id: 'testUser' });
            vi.mocked(requestHelper.get).mockResolvedValue(JSON.stringify({ payload: [{ workoutKey: 'w1' }] }));
            hoisted.dispatchConnectionHistoryWorkoutBatch.mockRejectedValue(new Error('PRIVATE_ENQUEUE_FAILURE'));
            const warning = vi.mocked(logger.warn).mockImplementationOnce(() => { throw new Error('PRIVATE_LOG_FAILURE'); });

            try {
                await expect(history.addHistoryToQueue('uid', ServiceNames.SuuntoApp, new Date(), new Date(), { execution, maxItems: 100 }))
                    .resolves.toMatchObject({ successCount: 1, failureCount: 0 });
                expect(execution.onQueued).toHaveBeenCalledTimes(1);
            } finally { warning.mockReset(); }
        });

        it('does not dispatch after automatic admission fails', async () => {
            const execution = automaticExecution();
            hoisted.getMock.mockResolvedValue({ id: 'testUser' });
            vi.mocked(requestHelper.get).mockResolvedValue(JSON.stringify({ payload: [{ workoutKey: 'w1' }] }));
            hoisted.runTransactionMock.mockRejectedValueOnce(new Error('commit failed'));

            await expect(history.addHistoryToQueue('uid', ServiceNames.SuuntoApp, new Date(), new Date(), { execution, maxItems: 100 }))
                .rejects.toThrow('commit failed');
            expect(hoisted.dispatchConnectionHistoryWorkoutBatch).not.toHaveBeenCalled();
        });

        it.each([false, true])('does not dispatch empty history (automatic=%s)', async automatic => {
            hoisted.getMock.mockResolvedValue({ id: 'testUser' });
            vi.mocked(requestHelper.get).mockResolvedValue(JSON.stringify({ payload: [] }));
            await history.addHistoryToQueue('uid', ServiceNames.SuuntoApp, new Date(), new Date(), automatic ? { execution: automaticExecution(), maxItems: 100 } : {});
            expect(hoisted.dispatchConnectionHistoryWorkoutBatch).not.toHaveBeenCalled();
        });

        it.each([401, 403])('refreshes the same Suunto token once after history HTTP %s', async statusCode => {
            vi.mocked(tokens.getTokenData, { partial: true })
                .mockResolvedValueOnce({ accessToken: 'old-token', userName: 'testUser' })
                .mockResolvedValueOnce({ accessToken: 'refreshed-token', userName: 'testUser' });
            vi.mocked(requestHelper.get).mockReset()
                .mockRejectedValueOnce({ statusCode })
                .mockResolvedValueOnce(JSON.stringify({ payload: [{ workoutKey: 'w1' }] }));

            const result = await history.addHistoryToQueue('uid', ServiceNames.SuuntoApp, new Date(), new Date());

            expect(result.successCount).toBe(1);
            expect(hoisted.dispatchConnectionHistoryWorkoutBatch).not.toHaveBeenCalled();
            expect(tokens.getTokenData).toHaveBeenNthCalledWith(2,
                vi.mocked(tokens.getTokenData).mock.calls[0][0], ServiceNames.SuuntoApp, true);
            expect(requestHelper.get).toHaveBeenCalledTimes(2);
            expect(requestHelper.get).toHaveBeenLastCalledWith(expect.objectContaining({
                headers: expect.objectContaining({ Authorization: 'Bearer refreshed-token' }),
            }));
        });

        it('keeps automatic history response bounds after a same-account Suunto refresh', async () => {
            hoisted.getMock.mockResolvedValue({ id: 'token1' });
            vi.mocked(requestHelper.get).mockReset()
                .mockRejectedValueOnce({ statusCode: 403 })
                .mockResolvedValueOnce(JSON.stringify({ payload: [{ workoutKey: 'w1' }, { workoutKey: 'w2' }] }));

            const execution = {
                runId: 'current-run', tokenPath: 'token', providerUserId: 'testUser',
                cooldownStartedAtMs: Date.now(), requiredDocumentFieldValues: [],
                beforeRequest: vi.fn(), inTransaction: vi.fn(), onQueued: vi.fn(),
            } satisfies HistoryExecution;

            await expect(history.addHistoryToQueue('uid', ServiceNames.SuuntoApp,
                new Date('2026-09-01'), new Date('2026-09-02'), { execution, maxItems: 1 }))
                .rejects.toBeInstanceOf(HistoryWindowTooLargeError);

            expect(tokens.getTokenData).toHaveBeenNthCalledWith(2,
                expect.objectContaining({ id: 'token1' }), ServiceNames.SuuntoApp, true);
            expect(requestHelper.get).toHaveBeenCalledTimes(2);
            expect(hoisted.batchSetMock).not.toHaveBeenCalled();
            expect(execution.onQueued).not.toHaveBeenCalled();
        });

        it('rechecks automatic history ownership after Suunto refresh before another provider request', async () => {
            hoisted.getMock.mockResolvedValue({ id: 'token1' });
            let connectionChanged = false;
            vi.mocked(tokens.getTokenData)
                .mockResolvedValueOnce({ accessToken: 'old-token', userName: 'testUser' } as Awaited<ReturnType<typeof tokens.getTokenData>>)
                .mockImplementationOnce(async () => {
                    connectionChanged = true;

                    return { accessToken: 'refreshed-token', userName: 'testUser' } as Awaited<ReturnType<typeof tokens.getTokenData>>;
                });
            vi.mocked(requestHelper.get).mockReset().mockRejectedValueOnce({ statusCode: 403 });

            const execution = {
                runId: 'current-run', tokenPath: 'token', providerUserId: 'testUser',
                cooldownStartedAtMs: Date.now(), requiredDocumentFieldValues: [],
                beforeRequest: vi.fn(async () => {
                    if (connectionChanged) throw new HistoryLifecycleChangedError();
                }),
                inTransaction: vi.fn(), onQueued: vi.fn(),
            } satisfies HistoryExecution;

            await expect(history.addHistoryToQueue('uid', ServiceNames.SuuntoApp,
                new Date('2026-09-01'), new Date('2026-09-02'), { execution, maxItems: 1 }))
                .rejects.toBeInstanceOf(HistoryLifecycleChangedError);

            expect(tokens.getTokenData).toHaveBeenCalledTimes(2);
            expect(requestHelper.get).toHaveBeenCalledTimes(1);
            expect(hoisted.batchSetMock).not.toHaveBeenCalled();
            expect(execution.onQueued).not.toHaveBeenCalled();
        });

        it('does not loop or enqueue after a persistent Suunto history 403', async () => {
            vi.mocked(requestHelper.get).mockReset().mockRejectedValue({ statusCode: 403 });

            await expect(history.addHistoryToQueue('uid', ServiceNames.SuuntoApp, new Date(), new Date()))
                .rejects.toMatchObject({ statusCode: 403 });

            expect(tokens.getTokenData).toHaveBeenCalledTimes(2);
            expect(requestHelper.get).toHaveBeenCalledTimes(2);
            expectOnlyHistoryLeaseWrites();
        });

        it('never retries history with a different Suunto account', async () => {
            vi.mocked(requestHelper.get).mockReset().mockRejectedValueOnce({ statusCode: 403 });
            vi.mocked(tokens.getTokenData, { partial: true })
                .mockResolvedValueOnce({ accessToken: 'old-token', userName: 'testUser' })
                .mockResolvedValueOnce({ accessToken: 'new-token', userName: 'different-account' });

            await expect(history.addHistoryToQueue('uid', ServiceNames.SuuntoApp, new Date(), new Date()))
                .rejects.toThrow('Suunto history account changed during token refresh.');

            expect(requestHelper.get).toHaveBeenCalledTimes(1);
            expectOnlyHistoryLeaseWrites();
        });

        it('preserves an untrusted refresh failure named like a disconnect refusal without another provider read', async () => {
            const error = Object.assign(new Error('Synthetic token failure'), { name: 'TokenUseSkippedForPendingDisconnectError' });
            vi.mocked(requestHelper.get).mockReset().mockRejectedValueOnce({ statusCode: 403 });
            vi.mocked(tokens.getTokenData, { partial: true })
                .mockResolvedValueOnce({ accessToken: 'old-token', userName: 'testUser' })
                .mockRejectedValueOnce(error);

            await expect(history.addHistoryToQueue('uid', ServiceNames.SuuntoApp, new Date(), new Date())).rejects.toBe(error);

            expect(requestHelper.get).toHaveBeenCalledTimes(1);
            expectOnlyHistoryLeaseWrites();
        });

        it('checks deletion again before the refreshed Suunto history request', async () => {
            vi.mocked(requestHelper.get).mockReset().mockRejectedValueOnce({ statusCode: 403 });
            hoisted.getUserDeletionGuardState
                .mockResolvedValueOnce({ shouldSkip: false })
                .mockResolvedValueOnce({ shouldSkip: false })
                .mockResolvedValueOnce({ shouldSkip: true });

            await expect(history.addHistoryToQueue('uid', ServiceNames.SuuntoApp, new Date(), new Date()))
                .rejects.toMatchObject({ name: 'HistoryImportSkippedForDeletedUserError' });

            expect(requestHelper.get).toHaveBeenCalledTimes(1);
            expectOnlyHistoryLeaseWrites();
        });

        it.each([404, 429, 500])('does not refresh Suunto history for HTTP %s', async statusCode => {
            vi.mocked(requestHelper.get).mockReset().mockRejectedValueOnce({ statusCode });

            await expect(history.addHistoryToQueue('uid', ServiceNames.SuuntoApp, new Date(), new Date()))
                .rejects.toMatchObject({ statusCode });
            expect(tokens.getTokenData).toHaveBeenCalledTimes(1);
            expect(requestHelper.get).toHaveBeenCalledTimes(1);
        });

        it('should fetch workouts and commit in batches', async () => {
            const firestore = admin.firestore();
            vi.mocked(requestHelper.get).mockResolvedValue(JSON.stringify({
                payload: [
                    { workoutKey: 'w1' },
                    { workoutKey: 'w2' }
                ]
            }));

            const result = await history.addHistoryToQueue('uid', ServiceNames.SuuntoApp, new Date(), new Date());

            expect(tokens.getTokenData).toHaveBeenCalled();
            expect(requestHelper.get).toHaveBeenCalledWith(expect.objectContaining({
                url: expect.stringContaining('/v3/workouts'),
                headers: expect.objectContaining({
                    Authorization: 'Bearer testToken',
                }),
            }));
            expect(firestore.runTransaction).toHaveBeenCalled();
            expect(hoisted.batchSetMock).toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({
                    didLastHistoryImport: expect.any(Number),
                    lastHistoryImportStartDate: expect.any(Number),
                    lastHistoryImportEndDate: expect.any(Number),
                }),
                expect.anything()
            );
            // Assert return value
            expect(result).toEqual({
                successCount: 2,
                failureCount: 0,
                processedBatches: 1,
                failedBatches: 0
            });
        });

        it('releases its reservation after empty history without admitting queue items', async () => {
            vi.mocked(requestHelper.get).mockResolvedValue(JSON.stringify({ payload: [] }));

            const result = await history.addHistoryToQueue('uid', ServiceNames.SuuntoApp, new Date(), new Date());

            expectOnlyHistoryLeaseWrites();
            expect(result).toEqual({
                successCount: 0,
                failureCount: 0,
                processedBatches: 0,
                failedBatches: 0
            });
            // ensure meta doc not touched
            expect(hoisted.batchSetMock.mock.calls.some(call => call[1]?.fromHistory)).toBe(false);
        });

        it('should process multiple batches and count failures', async () => {
            const now = Date.now();
            vi.setSystemTime(now);

            const workouts = Array.from({ length: 451 }, (_, i) => ({ workoutKey: `w${i}` }));
            vi.mocked(requestHelper.get).mockResolvedValue(JSON.stringify({ payload: workouts }));

            // Bind failure to the one-item batch, independently of lease reads.
            hoisted.transactionGetAllMock.mockImplementation(async (...refs: unknown[]) => {
                if (refs.length === 1) throw new Error('commit failed');

                return refs.map(() => ({ exists: false, data: () => undefined }));
            });

            const result = await history.addHistoryToQueue('uid', ServiceNames.SuuntoApp, new Date(), new Date());

            // Two batches should have been created
            expect(hoisted.transactionGetAllMock.mock.calls.map(refs => refs.length)).toEqual([450, 1]);

            // First batch (450) succeeds, second (1) fails
            expect(result).toEqual({
                successCount: 450,
                failureCount: 1,
                processedBatches: 1,
                failedBatches: 1
            });

            vi.useRealTimers();
        });

        it('should propagate upstream errors when service history call fails', async () => {
            vi.mocked(requestHelper.get).mockRejectedValue(new Error('service down'));

            await expect(history.addHistoryToQueue('uid', ServiceNames.SuuntoApp, new Date(), new Date()))
                .rejects.toThrow('service down');
        });

        it('aborts queue persistence atomically when account deletion starts', async () => {
            vi.mocked(requestHelper.get).mockResolvedValue(JSON.stringify({
                payload: [{ workoutKey: 'w1' }],
            }));
            hoisted.getUserDeletionGuardStateInTransaction.mockResolvedValueOnce({
                userExists: true,
                deletionInProgress: true,
                shouldSkip: true,
            });

            await expect(history.addHistoryToQueue('uid', ServiceNames.SuuntoApp, new Date(), new Date()))
                .rejects.toBeInstanceOf(history.HistoryImportSkippedForDeletedUserError);
            expect(hoisted.batchSetMock).not.toHaveBeenCalled();
        });

        it('should request COROS history only for the single active account', async () => {
            vi.mocked(tokens.getTokenData).mockResolvedValue({
                accessToken: 't',
                openId: 'active-open-id',
            } as Awaited<ReturnType<typeof tokens.getTokenData>>);
            vi.mocked(requestHelper.get).mockResolvedValue(JSON.stringify({ result: '0000', message: 'OK', data: [] }));

            await history.addHistoryToQueue('uid', ServiceNames.COROSAPI, new Date('2026-08-01'), new Date('2026-08-02'));

            expect(hoisted.getActiveCOROSTokenSnapshot).toHaveBeenCalledWith('uid');
            expect(hoisted.getActiveCOROSTokenSnapshot).toHaveBeenCalledWith('uid', 'active-coros-token');
            expect(tokens.getTokenData).toHaveBeenCalledTimes(1);
            expect(tokens.getTokenData).toHaveBeenCalledWith(
                expect.objectContaining({ id: 'active-coros-token' }),
                ServiceNames.COROSAPI,
                false,
            );
        });

        it('persists a new COROS payload revision bound to the Firebase user', async () => {
            vi.mocked(tokens.getTokenData).mockResolvedValue({
                accessToken: 't',
                openId: 'active-open-id',
            } as Awaited<ReturnType<typeof tokens.getTokenData>>);
            vi.mocked(requestHelper.get).mockResolvedValue(JSON.stringify({
                result: '0000',
                message: 'OK',
                data: [{ workoutID: 'workout-1' }],
            }));

            await history.addHistoryToQueue(
                'uid',
                ServiceNames.COROSAPI,
                new Date('2026-08-01'),
                new Date('2026-08-02'),
            );

            expect(hoisted.batchSetMock).toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({
                    id: 'coros-active-open-id-0',
                    queueRevision: 'revision-0',
                    firebaseUserID: 'uid',
                    processed: false,
                    retryCount: 0,
                    dispatchedToCloudTask: null,
                    fromHistory: true,
                }),
            );
        });

        it.each([
            ['older-run', 'uid', false, true],
            ['older-run', 'uid', true, false],
            ['current-run', 'uid', false, false],
            [undefined, 'uid', false, false],
        ])('replaces only unfinished superseded history work (%s, %s, %s)', async (oldRun, owner, processed, replace) => {
            hoisted.transactionGetAllMock.mockResolvedValue([{ exists: true, data: () => ({ connectionHistoryRunId: oldRun, firebaseUserID: owner, processed }) }]);
            hoisted.getMock.mockResolvedValue({ id: 'token1' });
            vi.mocked(requestHelper.get).mockResolvedValue(JSON.stringify({ payload: [{ workoutKey: 'workout' }] }));
            const execution = { runId: 'current-run', tokenPath: 'token', providerUserId: 'account', cooldownStartedAtMs: Date.now(), requiredDocumentFieldValues: [], beforeRequest: vi.fn(), inTransaction: vi.fn(), onQueued: vi.fn() };
            await history.addHistoryToQueue('uid', ServiceNames.SuuntoApp, new Date('2026-09-01'), new Date('2026-09-02'), { execution });
            const writes = hoisted.batchSetMock.mock.calls.filter(([, data]) => data.connectionHistoryRunId);
            expect(writes).toHaveLength(replace ? 1 : 0);

            if (replace) expect(writes[0][1]).toMatchObject({ connectionHistoryRunId: 'current-run', firebaseUserID: 'uid', queueRevision: expect.any(String) });
        });

        it.each([ServiceNames.SuuntoApp, ServiceNames.COROSAPI].flatMap(serviceName =>
            ['success', 'cross_provider_duplicate'].map(outcome => ({ serviceName, outcome }))))('refetches completed $outcome recordings once per explicit manual run for $serviceName', async ({ serviceName, outcome }) => {
            const execution = { ...automaticExecution(serviceName), reimportCompletedActivities: true };

            const completed = { firebaseUserID: 'uid', processed: true, queueRevision: 'old-revision',
                ...(outcome === 'cross_provider_duplicate' ? { resultStatus: 'skipped', skippedReason: outcome, duplicateEventID: 'saved-event' }
                    : { connectionHistoryRunId: 'older-run' }) };

            hoisted.transactionGetAllMock.mockResolvedValue([{ exists: true, data: () => completed }]);
            hoisted.getMock.mockResolvedValue({ id: 'token1' });
            vi.mocked(tokens.getTokenData, { partial: true }).mockResolvedValue({ accessToken: 't', userName: 'account', openId: 'account' });
            vi.mocked(requestHelper.get).mockResolvedValue(serviceName === ServiceNames.SuuntoApp
                ? JSON.stringify({ payload: [{ workoutKey: 'workout' }] })
                : JSON.stringify({ result: '0000', message: 'OK', data: [{ workoutID: 'workout' }] }));
            const start = new Date('2026-09-01'), end = new Date('2026-09-02');
            await history.addHistoryToQueue('uid', serviceName, start, end, { execution, maxItems: 100 });
            const writes = hoisted.batchSetMock.mock.calls.filter(([, data]) => data.connectionHistoryRunId);
            expect(writes).toHaveLength(1);
            expect(writes[0][1]).toMatchObject({ connectionHistoryRunId: execution.runId, firebaseUserID: 'uid',
                processed: false, retryCount: 0, fromHistory: true, dispatchedToCloudTask: null });
            expect(writes[0][1].queueRevision).not.toBe('old-revision');
            expect(writes[0][1]).not.toHaveProperty('activityNotificationOrigin');

            for (const field of ['skippedReason', 'duplicateEventID', 'resultStatus']) expect(writes[0][1]).not.toHaveProperty(field);

            hoisted.transactionGetAllMock.mockResolvedValue([{ exists: true, data: () => ({ ...writes[0][1], processed: true }) }]);
            hoisted.batchSetMock.mockClear();
            await history.addHistoryToQueue('uid', serviceName, start, end, { execution, maxItems: 100 });
            expect(hoisted.batchSetMock.mock.calls.filter(([, data]) => data.connectionHistoryRunId)).toHaveLength(0);
        });

        it('retries a provider queue ownership transfer without overwriting the previous owner', async () => {
            hoisted.transactionGetAllMock.mockResolvedValue([{ exists: true, data: () => ({ connectionHistoryRunId: 'older-run', firebaseUserID: 'another-owner', processed: false }) }]);
            hoisted.getMock.mockResolvedValue({ id: 'token1' });
            vi.mocked(requestHelper.get).mockResolvedValue(JSON.stringify({ payload: [{ workoutKey: 'workout' }] }));
            const execution = { runId: 'current-run', tokenPath: 'token', providerUserId: 'account', cooldownStartedAtMs: Date.now(), requiredDocumentFieldValues: [], beforeRequest: vi.fn(), inTransaction: vi.fn(), onQueued: vi.fn() };
            await expect(history.addHistoryToQueue('uid', ServiceNames.SuuntoApp, new Date('2026-09-01'), new Date('2026-09-02'), { execution }))
                .rejects.toThrow('ownership is still changing');
            expect(hoisted.batchSetMock.mock.calls.filter(([, data]) => data.connectionHistoryRunId)).toHaveLength(0);
        });

        it('preserves an active event-write lease when history advances the COROS revision', async () => {
            const processingLeaseExpiresAt = Date.now() + 60_000;
            hoisted.transactionGetAllMock.mockResolvedValue([{
                exists: true,
                data: () => ({
                    queueRevision: 'older-revision',
                    processingOwner: 'r1-worker',
                    processingRevision: 'revision:older-revision',
                    processingLeaseExpiresAt,
                }),
            }]);
            vi.mocked(tokens.getTokenData).mockResolvedValue({
                accessToken: 't',
                openId: 'active-open-id',
            } as Awaited<ReturnType<typeof tokens.getTokenData>>);
            vi.mocked(requestHelper.get).mockResolvedValue(JSON.stringify({
                result: '0000',
                message: 'OK',
                data: [{ workoutID: 'workout-1' }],
            }));

            await history.addHistoryToQueue(
                'uid',
                ServiceNames.COROSAPI,
                new Date('2026-08-01'),
                new Date('2026-08-02'),
            );

            expect(hoisted.batchSetMock).toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({
                    queueRevision: 'revision-0',
                    processingOwner: 'r1-worker',
                    processingRevision: 'revision:older-revision',
                    processingLeaseExpiresAt,
                }),
            );
        });

        it('drops an expired event-write lease when history advances the COROS revision', async () => {
            hoisted.transactionGetAllMock.mockResolvedValue([{
                exists: true,
                data: () => ({
                    queueRevision: 'older-revision',
                    processingOwner: 'crashed-r1-worker',
                    processingRevision: 'revision:older-revision',
                    processingLeaseExpiresAt: Date.now() - 1,
                }),
            }]);
            vi.mocked(tokens.getTokenData).mockResolvedValue({
                accessToken: 't',
                openId: 'active-open-id',
            } as Awaited<ReturnType<typeof tokens.getTokenData>>);
            vi.mocked(requestHelper.get).mockResolvedValue(JSON.stringify({
                result: '0000',
                message: 'OK',
                data: [{ workoutID: 'workout-1' }],
            }));

            await history.addHistoryToQueue(
                'uid',
                ServiceNames.COROSAPI,
                new Date('2026-08-01'),
                new Date('2026-08-02'),
            );

            const queuePayload = hoisted.batchSetMock.mock.calls.find(([, data]) => (
                data as Record<string, unknown>
            ).id === 'coros-active-open-id-0')?.[1] as Record<string, unknown>;

            expect(queuePayload).not.toHaveProperty('processingOwner');
            expect(queuePayload).not.toHaveProperty('processingRevision');
            expect(queuePayload).not.toHaveProperty('processingLeaseExpiresAt');
        });

        it('requires the caller-pinned COROS account before and immediately before history retrieval', async () => {
            vi.mocked(tokens.getTokenData).mockResolvedValue({
                accessToken: 't',
                openId: 'active-open-id',
            } as Awaited<ReturnType<typeof tokens.getTokenData>>);
            vi.mocked(requestHelper.get).mockResolvedValue(JSON.stringify({ result: '0000', message: 'OK', data: [] }));

            await history.addHistoryToQueue(
                'uid',
                ServiceNames.COROSAPI,
                new Date('2026-08-01'),
                new Date('2026-08-02'),
                { expectedProviderUserId: 'active-coros-token' },
            );

            expect(hoisted.getActiveCOROSTokenSnapshot).toHaveBeenNthCalledWith(1, 'uid', 'active-coros-token');
            expect(hoisted.getActiveCOROSTokenSnapshot).toHaveBeenNthCalledWith(2, 'uid', 'active-coros-token');
            expect(requestHelper.get).toHaveBeenCalledTimes(1);
        });

        it('revalidates the active COROS account in the queue-write transaction', async () => {
            vi.mocked(tokens.getTokenData).mockResolvedValue({
                accessToken: 't',
                openId: 'active-coros-token',
            } as Awaited<ReturnType<typeof tokens.getTokenData>>);
            vi.mocked(requestHelper.get).mockResolvedValue(JSON.stringify({
                result: '0000',
                message: 'OK',
                data: [{ workoutId: 'c1' }],
            }));

            await history.addHistoryToQueue(
                'uid',
                ServiceNames.COROSAPI,
                new Date('2026-08-01'),
                new Date('2026-08-02'),
                { expectedProviderUserId: 'active-coros-token' },
            );

            expect(hoisted.assertActiveCOROSAccountInTransaction).toHaveBeenCalledWith(
                'uid',
                'active-coros-token',
                expect.anything(),
            );
        });

        it('persists cumulative metadata across provider date windows', async () => {
            vi.mocked(tokens.getTokenData).mockResolvedValue({
                accessToken: 't',
                openId: 'active-coros-token',
            } as Awaited<ReturnType<typeof tokens.getTokenData>>);
            vi.mocked(requestHelper.get).mockResolvedValue(JSON.stringify({
                result: '0000',
                message: 'OK',
                data: [{ workoutId: 'c1' }],
            }));
            const metadataStartDate = new Date('2026-06-01T00:00:00.000Z');
            const metadataEndDate = new Date('2026-07-30T00:00:00.000Z');

            await history.addHistoryToQueue(
                'uid',
                ServiceNames.COROSAPI,
                new Date('2026-07-01T00:00:00.000Z'),
                metadataEndDate,
                {
                    expectedProviderUserId: 'active-coros-token',
                    cumulativeMetadata: {
                        startDate: metadataStartDate,
                        endDate: metadataEndDate,
                        processedActivitiesCountOffset: 7,
                    },
                },
            );

            const metadataWrite = hoisted.batchSetMock.mock.calls.find(([, value]) =>
                Object.prototype.hasOwnProperty.call(value, 'didLastHistoryImport'));

            expect(metadataWrite?.[1]).toEqual(expect.objectContaining({
                lastHistoryImportStartDate: metadataStartDate.getTime(),
                lastHistoryImportEndDate: metadataEndDate.getTime(),
                processedActivitiesFromLastHistoryImportCount: 8,
            }));
        });

        it('advances cumulative metadata when a COROS date window is empty', async () => {
            vi.mocked(tokens.getTokenData).mockResolvedValue({
                accessToken: 't',
                openId: 'active-coros-token',
            } as Awaited<ReturnType<typeof tokens.getTokenData>>);
            vi.mocked(requestHelper.get).mockResolvedValue(JSON.stringify({
                result: '0000',
                message: 'OK',
                data: [],
            }));
            const metadataStartDate = new Date('2026-06-01T00:00:00.000Z');
            const metadataEndDate = new Date('2026-08-15T00:00:00.000Z');

            await history.addHistoryToQueue(
                'uid',
                ServiceNames.COROSAPI,
                new Date('2026-08-01T00:00:00.000Z'),
                metadataEndDate,
                {
                    expectedProviderUserId: 'active-coros-token',
                    cumulativeMetadata: {
                        startDate: metadataStartDate,
                        endDate: metadataEndDate,
                        processedActivitiesCountOffset: 7,
                    },
                },
            );

            expect(hoisted.assertActiveCOROSAccountInTransaction).toHaveBeenCalledWith(
                'uid',
                'active-coros-token',
                expect.anything(),
            );

            const metadataWrite = hoisted.batchSetMock.mock.calls.find(([, value]) =>
                Object.prototype.hasOwnProperty.call(value, 'didLastHistoryImport'));

            expect(metadataWrite?.[1]).toEqual(expect.objectContaining({
                lastHistoryImportStartDate: metadataStartDate.getTime(),
                lastHistoryImportEndDate: metadataEndDate.getTime(),
                processedActivitiesFromLastHistoryImportCount: 7,
            }));
        });
    });

    describe('getWorkoutQueueItems', () => {
        const suuntoToken: SuuntoAPIAuth2ServiceTokenInterface = {
            id: 'suunto-fixture',
            serviceName: ServiceNames.SuuntoApp,
            userName: 'user-1',
            accessToken: 'PRIVATE_TOKEN',
            refreshToken: 'PRIVATE_REFRESH',
            tokenType: 'bearer',
            expiresAt: 0,
            dateCreated: 0,
            dateRefreshed: 0,
            scope: 'workout',
        };

        it('should filter Suunto workouts without workoutKey and generate IDs', async () => {
            const generateIDFromParts = await import('./utils');
            vi.mocked(generateIDFromParts.generateIDFromParts).mockImplementation((parts: string[]) => parts.join('-'));

            vi.mocked(requestHelper.get).mockResolvedValue(JSON.stringify({
                payload: [
                    { workoutKey: 'keep-1' },
                    { workoutKey: null },
                    { workoutKey: 'keep-2' }
                ]
            }));

            const items = await history.getWorkoutQueueItems(
                ServiceNames.SuuntoApp,
                { accessToken: 't', userName: 'user-1', openId: 'oid' } as any,
                new Date(),
                new Date()
            );

            expect(items).toHaveLength(2);
            expect(items[0].id).toBe('user-1-keep-1');
            expect(items[1].id).toBe('user-1-keep-2');
        });

        it.each([
            ['missing payload', '{}', '[object Undefined]', true],
            ['null payload', '{"payload":null}', '[object Null]', true],
            ['object payload', '{"payload":{"private":"PRIVATE_PROVIDER_VALUE"}}', '[object Object]', true],
            ['invalid JSON', 'PRIVATE_PROVIDER_VALUE', '[object Undefined]', false],
        ])('retries a Suunto %s as an invalid response', async (_label, body, payloadType, parsedJson) => {
            const startDate = new Date('2026-07-11T00:00:00Z');
            const endDate = new Date('2026-07-11T23:59:59Z');
            vi.mocked(requestHelper.get).mockResolvedValue(body);

            const result = history.getWorkoutQueueItems(
                ServiceNames.SuuntoApp,
                suuntoToken,
                startDate,
                endDate,
                { maxItems: 100, suuntoResultLimit: 101 },
            );

            await expect(result).rejects.toThrow('Suunto workout history returned an invalid response.');
            await expect(result).rejects.not.toBeInstanceOf(HistoryWindowTooLargeError);
            expect(logger.warn).toHaveBeenCalledWith('[HistoryImport][Suunto] Workout-list response rejected.', {
                reason: 'invalid_payload',
                parsedJson,
                payloadType,
                responseItemCount: null,
                startMs: startDate.getTime(),
                endMs: endDate.getTime(),
                requestedLimit: 101,
                maxItems: 100,
            });
            expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain('PRIVATE_');
        });

        it('subdivides only a genuine oversized Suunto response', async () => {
            const startDate = new Date('2026-07-11T00:00:00Z');
            const endDate = new Date('2026-07-11T23:59:59Z');
            vi.mocked(requestHelper.get).mockResolvedValue(JSON.stringify({
                payload: [{ workoutKey: 'PRIVATE_FIRST' }, { workoutKey: 'PRIVATE_SECOND' }],
            }));

            await expect(history.getWorkoutQueueItems(
                ServiceNames.SuuntoApp,
                suuntoToken,
                startDate,
                endDate,
                { maxItems: 1, suuntoResultLimit: 2 },
            )).rejects.toBeInstanceOf(HistoryWindowTooLargeError);
            expect(logger.info).toHaveBeenCalledWith('[HistoryImport][Suunto] Workout-list response rejected.', {
                reason: 'item_limit_exceeded',
                parsedJson: true,
                payloadType: '[object Array]',
                responseItemCount: 2,
                startMs: startDate.getTime(),
                endMs: endDate.getTime(),
                requestedLimit: 2,
                maxItems: 1,
            });
            expect(JSON.stringify(vi.mocked(logger.info).mock.calls)).not.toContain('PRIVATE_');
        });

        it('accepts a valid empty Suunto response without splitting or retrying', async () => {
            vi.mocked(requestHelper.get).mockResolvedValue(JSON.stringify({ payload: [] }));

            await expect(history.getWorkoutQueueItems(
                ServiceNames.SuuntoApp,
                suuntoToken,
                new Date('2026-07-11T00:00:00Z'),
                new Date('2026-07-11T23:59:59Z'),
                { maxItems: 100, suuntoResultLimit: 101 },
            )).resolves.toEqual([]);
            expect(logger.warn).not.toHaveBeenCalled();
        });

        it('bounds Suunto workout history when a caller supplies a repair limit', async () => {
            vi.mocked(requestHelper.get).mockResolvedValue(JSON.stringify({ payload: [] }));

            await history.getWorkoutQueueItems(
                ServiceNames.SuuntoApp,
                { accessToken: 't', userName: 'user-1' } as any,
                new Date('2026-08-28T00:00:00.000Z'),
                new Date('2026-09-01T00:00:00.000Z'),
                { suuntoResultLimit: 1001 },
            );

            expect(requestHelper.get).toHaveBeenCalledWith(expect.objectContaining({
                url: expect.stringContaining('limit=1001'),
            }));
        });

        it('rejects invalid Suunto workout history limits before provider I/O', async () => {
            await expect(history.getWorkoutQueueItems(
                ServiceNames.SuuntoApp,
                { accessToken: 't', userName: 'user-1' } as any,
                new Date(),
                new Date(),
                { suuntoResultLimit: 1_000_001 },
            )).rejects.toThrow('between 1 and 1000000');

            expect(requestHelper.get).not.toHaveBeenCalled();
        });

        it('should throw when Suunto response contains error field', async () => {
            vi.mocked(requestHelper.get).mockResolvedValue(JSON.stringify({
                error: 'Rate limited'
            }));

            await expect(history.getWorkoutQueueItems(
                ServiceNames.SuuntoApp,
                { accessToken: 't', userName: 'user-1' } as any,
                new Date(),
                new Date()
            )).rejects.toThrow('Rate limited');
        });

        it('should throw when COROS message is not OK', async () => {
            vi.mocked(requestHelper.get).mockResolvedValue(JSON.stringify({
                message: 'ERROR',
                result: 500,
            }));

            await expect(history.getWorkoutQueueItems(
                ServiceNames.COROSAPI,
                { accessToken: 't', openId: 'open-1', userName: 'user-1' } as any,
                new Date(),
                new Date()
            )).rejects.toThrow(/COROS API Error/);
        });

        it('should throw when COROS returns a failure result code without an error message', async () => {
            vi.mocked(requestHelper.get).mockResolvedValue(JSON.stringify({
                result: '5006',
                data: [],
            }));

            await expect(history.getWorkoutQueueItems(
                ServiceNames.COROSAPI,
                { accessToken: 't', openId: 'open-1', userName: 'user-1' } as any,
                new Date(),
                new Date()
            )).rejects.toThrow(/COROS API Error with code 5006/);
        });

        it('should reject COROS history data without an explicit success result code', async () => {
            vi.mocked(requestHelper.get).mockResolvedValue(JSON.stringify({
                message: 'OK',
                data: [],
            }));

            await expect(history.getWorkoutQueueItems(
                ServiceNames.COROSAPI,
                { accessToken: 't', openId: 'open-1' } as COROSAPIAuth2ServiceTokenInterface,
                new Date(),
                new Date()
            )).rejects.toThrow(/COROS API Error/);
        });

        it('should accept an explicit COROS success result code', async () => {
            const { convertCOROSWorkoutsToQueueItems } = await import('./coros/queue');
            vi.mocked(requestHelper.get).mockResolvedValue(JSON.stringify({
                result: '0000',
                data: [{ workoutId: 'c1' }],
            }));

            await history.getWorkoutQueueItems(
                ServiceNames.COROSAPI,
                { accessToken: 't', openId: 'open-1', userName: 'user-1' } as any,
                new Date(),
                new Date()
            );

            expect(convertCOROSWorkoutsToQueueItems).toHaveBeenCalledWith(
                [{ workoutId: 'c1' }],
                'open-1'
            );
        });

        it('preserves unquoted 64-bit identifiers in COROS history responses', async () => {
            const { convertCOROSWorkoutsToQueueItems } = await import('./coros/queue');
            vi.mocked(requestHelper.get).mockResolvedValue(
                '{"result":"0000","data":[{"labelId":418173315956375553,"planWorkoutId":443847671331979261}]}'
            );

            await history.getWorkoutQueueItems(
                ServiceNames.COROSAPI,
                { accessToken: 't', openId: 'open-1', userName: 'user-1' } as unknown as COROSAPIAuth2ServiceTokenInterface,
                new Date('2026-01-01'),
                new Date('2026-01-02')
            );

            expect(convertCOROSWorkoutsToQueueItems).toHaveBeenCalledWith(
                [{
                    labelId: '418173315956375553',
                    planWorkoutId: '443847671331979261',
                }],
                'open-1'
            );
        });

        it('should convert COROS data via helper and include openId', async () => {
            const { convertCOROSWorkoutsToQueueItems } = await import('./coros/queue');
            vi.mocked(requestHelper.get).mockResolvedValue(JSON.stringify({
                result: '0000',
                message: 'OK',
                data: [{ workoutId: 'c1' }]
            }));

            const items = await history.getWorkoutQueueItems(
                ServiceNames.COROSAPI,
                { accessToken: 't', openId: 'open-1', userName: 'user-1' } as any,
                new Date('2026-01-01'),
                new Date('2026-01-02')
            );

            expect(convertCOROSWorkoutsToQueueItems).toHaveBeenCalledWith(
                [{ workoutId: 'c1' }],
                'open-1'
            );
            expect(requestHelper.get).toHaveBeenCalledWith(expect.objectContaining({
                url: expect.stringContaining('token=t&openId=open-1'),
                timeout: 30_000,
            }));
            expect(vi.mocked(requestHelper.get).mock.calls.at(-1)?.[0]).not.toHaveProperty('headers');
            expect(items).toEqual([
                expect.objectContaining({ id: 'coros-open-1-0', workoutID: 'c1' }),
            ]);
        });

        it('should throw for unimplemented service', async () => {
            await expect(history.getWorkoutQueueItems(
                ServiceNames.GarminAPI,
                {} as any,
                new Date(),
                new Date()
            )).rejects.toThrow('Not implemented');
        });
    });
});
