/* eslint-disable @typescript-eslint/no-explicit-any -- Firebase callable tests use intentionally partial mocks. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as requestHelper from '../request-helper';
import { backfillGarminAPIActivities, processGarminBackfill } from './backfill';
import * as utils from '../utils';
import * as logger from 'firebase-functions/logger';
import { startManualActivityHistory } from '../connection-history/manual-activity';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { HttpsError } from 'firebase-functions/v2/https';
import type { HistoryExecution } from '../connection-history/execution';
import { withHistoryExecution } from '../connection-history/context';

vi.mock('../connection-history/manual-activity', () => ({ startManualActivityHistory: vi.fn() }));

// Simple, robust mock setup
const getMock = vi.fn();
const setMock = vi.fn();
const limitMock = vi.fn();
const docMock = vi.fn();
const collectionMock = vi.fn();
const runTransactionMock = vi.fn();
const transactionGetMock = vi.fn();
const DELETE_FIELD = 'delete-field';
let metaState: Record<string, unknown> = {};

const runTransactionHandler = async (handler: any) => handler({
    get: transactionGetMock,
    set: (_ref: unknown, data: Record<string, unknown>, options: unknown) => {
        setMock(data, options);

        for (const [key, value] of Object.entries(data)) {
            if (value === DELETE_FIELD) delete metaState[key];
            else metaState[key] = value;
        }
    },
});

// Chainable query object
const queryObj = {
    limit: limitMock,
    get: getMock,
    where: vi.fn().mockReturnThis(),
};

// Document object
const docObj = {
    collection: collectionMock,
    get: getMock,
    set: setMock,
};

// Collection object
const collectionObj = {
    doc: docMock,
    limit: limitMock,
    where: vi.fn().mockReturnThis()
};

// Wiring
limitMock.mockReturnValue(queryObj); // limit() -> query

docMock.mockReturnValue(docObj); // doc() -> doc

collectionMock.mockReturnValue(collectionObj); // collection() -> collection

vi.mock('firebase-admin', () => ({
    firestore: () => ({
        collection: collectionMock,
        doc: docMock,
        collectionGroup: vi.fn(), // added collectionGroup if needed
        runTransaction: runTransactionMock,
    })
}));

vi.mock('firebase-admin/firestore', () => ({
    FieldValue: { delete: () => DELETE_FIELD },
}));

const deletionGuardMocks = vi.hoisted(() => {
    class MockUserDeletionGuardReadError extends Error {
        public readonly name = 'UserDeletionGuardReadError';

        constructor(
            public readonly uid: string,
            public readonly phase: string,
            public readonly originalError: unknown,
        ) {
            super(`Could not read deletion guard for user ${uid} during ${phase}.`);
        }
    }

    return {
        getUserDeletionGuardState: vi.fn(),
        getUserDeletionGuardStateInTransaction: vi.fn(),
        UserDeletionGuardReadError: MockUserDeletionGuardReadError,
    };
});

vi.mock('../shared/user-deletion-guard', () => deletionGuardMocks);

vi.mock('firebase-functions/v1', async () => {
    const actual = await vi.importActual('firebase-functions/v1');
    return {
        ...actual,
        region: () => ({
            runWith: () => ({
                https: {
                    onCall: (handler: any) => handler,
                    onRequest: (handler: any) => handler
                }
            })
        })
    };
});

vi.mock('../utils', () => ({
    getUserIDFromFirebaseToken: vi.fn(),
    hasProAccess: vi.fn(),
    isCorsAllowed: vi.fn().mockReturnValue(true),
    setAccessControlHeadersOnResponse: vi.fn(),
    PRO_REQUIRED_MESSAGE: 'Service sync is a Pro feature.'
}));

vi.mock('../request-helper', () => ({
    get: vi.fn()
}));

vi.mock('./auth/auth', () => ({
    GarminAPIAuth: vi.fn()
}));

// Mock getTokenData for auto-refresh
vi.mock('../tokens', () => ({
    getTokenData: vi.fn()
}));

import * as tokens from '../tokens';

describe('Garmin Backfill', () => {
    let context: any;

    const connectedToken = {
        id: 'tokenId',
        serviceName: ServiceNames.GarminAPI,
        accessToken: 'valid-access-token',
        refreshToken: 'valid-refresh-token',
        tokenType: 'bearer',
        expiresAt: Date.parse('2026-08-13'),
        scope: 'workout',
        dateCreated: Date.parse('2026-08-11'),
        dateRefreshed: Date.parse('2026-08-12'),
        userID: 'garmin-user-123',
        permissions: ['HISTORICAL_DATA_EXPORT', 'ACTIVITY_EXPORT'],
    };

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-08-12T12:00:00.000Z'));
        vi.clearAllMocks();
        vi.mocked(startManualActivityHistory).mockReset();
        metaState = {};
        deletionGuardMocks.getUserDeletionGuardState.mockReset().mockResolvedValue({ shouldSkip: false });
        deletionGuardMocks.getUserDeletionGuardStateInTransaction.mockReset().mockResolvedValue({ shouldSkip: false });
        transactionGetMock.mockImplementation(async () => ({
            exists: Object.keys(metaState).length > 0,
            data: () => ({ ...metaState }),
        }));
        runTransactionMock.mockImplementation(runTransactionHandler);

        // Default util mocks
        vi.mocked(utils.getUserIDFromFirebaseToken).mockResolvedValue('testUserID');
        vi.mocked(utils.hasProAccess).mockResolvedValue(true);

        // Mock getTokenData to return a valid token
        vi.mocked(tokens.getTokenData).mockResolvedValue(connectedToken);
        vi.mocked(requestHelper.get).mockReset().mockResolvedValue({ success: true });

        // Reset default mock returns
        limitMock.mockReturnValue(queryObj);
        docMock.mockReturnValue(docObj);
        collectionMock.mockReturnValue(collectionObj);

        // Specific Logic for Collection chaining
        collectionMock.mockImplementation((name: string) => {
            if (name === 'garminAPITokens') {
                return {
                    doc: vi.fn().mockReturnValue({ // .doc(uid)
                        collection: vi.fn().mockReturnValue({ // .collection(tokens)
                            limit: vi.fn().mockReturnValue({ // .limit(1)
                                get: vi.fn().mockResolvedValue({ // .get() -> tokens
                                    empty: false,
                                    docs: [{ data: () => ({ accessToken: 't', refreshToken: 'r', userID: 'u' }), id: 'tokenId', ref: { parent: { parent: { id: 'u' } } } }]
                                })
                            })
                        }),
                        get: getMock // Fallback if old code used it
                    })
                };
            }

            if (name === 'users') {
                return {
                    doc: vi.fn().mockReturnValue({ // .doc(uid)
                        collection: vi.fn().mockImplementation((subName) => { // .collection(meta)
                            if (subName === 'meta') {
                                return {
                                    doc: vi.fn().mockReturnValue({ // .doc(id)
                                        get: vi.fn().mockResolvedValue({ exists: false }), // Default: meta not found
                                        set: setMock
                                    })
                                };
                            }

                            return collectionObj;
                        })
                    })
                };
            }

            return collectionObj; // Fallback
        });

        context = {
            auth: { uid: 'testUserID' },
            app: { appId: 'testAppId' }
        };
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('accepts background history without requesting Garmin or updating legacy completion metadata', async () => {
        const data = { startDate: '2026-07-01T21:00:00.000Z', endDate: '2026-08-11T20:59:59.999Z', background: true };
        const historyImport = { runId: 'accepted-run', active: true } as Awaited<ReturnType<typeof startManualActivityHistory>>;
        vi.mocked(startManualActivityHistory).mockResolvedValue(historyImport);
        await expect((backfillGarminAPIActivities as any)(data, context)).resolves.toEqual({ result: 'History import accepted', historyImport });
        expect(startManualActivityHistory).toHaveBeenCalledWith('testUserID', ServiceNames.GarminAPI, new Date(data.startDate), new Date(data.endDate));
        expect(requestHelper.get).not.toHaveBeenCalled();
        expect(tokens.getTokenData).not.toHaveBeenCalled();
        expect(setMock).not.toHaveBeenCalled();
    });

    it.each([undefined, false])('preserves the legacy void response for older clients with background=%s', async background => {
        await expect((backfillGarminAPIActivities as any)({ startDate: '2026-08-01', endDate: '2026-08-11', background }, context)).resolves.toBeUndefined();
        expect(startManualActivityHistory).not.toHaveBeenCalled();
        expect(requestHelper.get).toHaveBeenCalledTimes(1);
    });

    it.each(['already-exists', 'permission-denied', 'failed-precondition'] as const)('preserves the %s admission refusal without falling back to provider work', async code => {
        const error = new HttpsError(code, 'Admission refused');
        vi.mocked(startManualActivityHistory).mockRejectedValue(error);
        await expect((backfillGarminAPIActivities as any)({ startDate: '2026-08-01', endDate: '2026-08-11', background: true }, context)).rejects.toBe(error);
        expect(requestHelper.get).not.toHaveBeenCalled();
        expect(setMock).not.toHaveBeenCalled();
    });

    it.each([
        { startDate: '2026-08-01', endDate: '2026-08-11', background: 'true' },
        { startDate: 'invalid', endDate: '2026-08-11', background: true },
        { startDate: '2026-08-11', endDate: '2026-08-01', background: true },
        { startDate: '2026-08-01', endDate: '2026-08-15', background: true },
        { startDate: '2020-01-01', endDate: '2026-08-11', background: true },
    ])('rejects invalid background inputs before admission: %j', async data => {
        await expect((backfillGarminAPIActivities as any)(data, context)).rejects.toMatchObject({ code: 'invalid-argument' });
        expect(startManualActivityHistory).not.toHaveBeenCalled();
        expect(requestHelper.get).not.toHaveBeenCalled();
    });

    it.each(['app-check', 'auth', 'pro'])('retains the %s gate before background admission', async gate => {
        if (gate === 'app-check') context.app = undefined;

        if (gate === 'auth') context.auth = undefined;

        if (gate === 'pro') vi.mocked(utils.hasProAccess).mockResolvedValue(false);
        await expect((backfillGarminAPIActivities as any)({ startDate: '2026-08-01', endDate: '2026-08-11', background: true }, context)).rejects.toThrow();
        expect(startManualActivityHistory).not.toHaveBeenCalled();
        expect(requestHelper.get).not.toHaveBeenCalled();
    });

    it('should trigger backfill and return void on success', async () => {
        const data = { startDate: '2023-01-01', endDate: '2023-01-10' };

        await (backfillGarminAPIActivities as any)(data, context);

        expect(requestHelper.get).toHaveBeenCalled();
        // onCall functions return data directly or void, status is handled by framework
        // We verify side effects (setMock for updating timestamp)
        expect(setMock).toHaveBeenCalledWith(expect.objectContaining({
            didLastHistoryImport: expect.any(Number),
            lastHistoryImportStartDate: expect.any(Number),
            lastHistoryImportEndDate: expect.any(Number),
        }), { merge: true });
    });

    it('should throw failed-precondition if app is undefined', async () => {
        context.app = undefined;
        const data = { startDate: '2023-01-01', endDate: '2023-01-10' };
        await expect((backfillGarminAPIActivities as any)(data, context)).rejects.toThrow('The function must be called from an App Check verified app.');
    });

    it('should throw unauthenticated if auth is undefined', async () => {
        context.auth = undefined;
        const data = { startDate: '2023-01-01', endDate: '2023-01-10' };
        await expect((backfillGarminAPIActivities as any)(data, context)).rejects.toThrow('The function must be called while authenticated.');
    });

    it('preserves an automatic token refresh retry hint for the coordinator', async () => {
        const error = Object.assign(new Error('refresh delayed'), { retryAt: Date.now() + 7200000 });
        vi.mocked(tokens.getTokenData).mockRejectedValueOnce(error);
        const execution = { runId: 'run', tokenPath: 'token', providerUserId: 'account', cooldownStartedAtMs: Date.now(), requiredDocumentFieldValues: [], beforeRequest: vi.fn(), inTransaction: vi.fn(), onQueued: vi.fn() };
        await expect(processGarminBackfill('testUserID', new Date('2026-08-01'), new Date('2026-08-12'), execution)).rejects.toBe(error);
        expect(requestHelper.get).not.toHaveBeenCalled();
    });

    it('saves the automatic-send cutoff before requesting legacy Garmin history', async () => {
        const startedAt = Date.now();
        vi.mocked(requestHelper.get).mockImplementationOnce(async () => {
            expect(metaState.activitySyncCutoffMs).toBe(startedAt);
            expect(metaState.activityNotificationHistoryEndMs).toBe(+new Date('2026-08-10'));

            return {};
        });
        await processGarminBackfill('testUserID', new Date('2026-08-01'), new Date('2026-08-10'));
        expect(requestHelper.get).toHaveBeenCalledOnce();
        expect(metaState.activitySyncCutoffMs).toBe(startedAt);
    });

    it.each(['manual', 'legacy', 'automatic'])('grants restoration only to an explicit %s history request before provider I/O', async kind => {
        const runId = '00000000-0000-4000-8000-000000000001';
        Object.assign(metaState, { connectionState: 'connected', providerUserId: 'garmin-user-123', connectionStateGeneration: 'connection' });
        transactionGetMock.mockResolvedValueOnce({ exists: true, data: () => ({ ...metaState }) });

        if (kind !== 'automatic') transactionGetMock.mockResolvedValueOnce({ exists: true, data: () => ({ activeOAuthCredentialGeneration: 'credential' }) });
        const execution = kind === 'legacy' ? undefined : { runId, reimportCompletedActivities: kind === 'manual', inTransaction: vi.fn(), beforeRequest: vi.fn() } as unknown as HistoryExecution;
        vi.mocked(requestHelper.get).mockImplementationOnce(async () => {
            if (kind === 'automatic') expect(metaState).not.toHaveProperty('activityHistoryRestoration');
            else expect(metaState.activityHistoryRestoration).toEqual({
                id: kind === 'manual' ? runId : expect.any(String), startMs: +new Date('2026-08-01'), endMs: +new Date('2026-08-10'),
                providerUserId: 'garmin-user-123', connectionGeneration: 'connection', credentialGeneration: 'credential',
                ...(kind === 'manual' ? { runId } : {}),
            });

            return {};
        });
        await processGarminBackfill('testUserID', new Date('2026-08-01'), new Date('2026-08-10'), execution);
        expect(requestHelper.get).toHaveBeenCalledOnce();
    });

    it('keeps one cutoff across coordinator windows and retries', async () => {
        const startedAt = Date.now() - 3600000;

        const execution: HistoryExecution = {
            userID: 'testUserID', serviceName: ServiceNames.GarminAPI, runId: 'run',
            tokenPath: 'token', providerUserId: 'account', cooldownStartedAtMs: startedAt,
            requiredDocumentFieldValues: [], beforeRequest: vi.fn(), inTransaction: vi.fn(), onQueued: vi.fn(),
        };

        metaState.connectionHistoryReservation = execution.runId;
        await withHistoryExecution(execution, () => processGarminBackfill('testUserID', new Date('2026-08-01'), new Date('2026-08-05'), execution));
        vi.setSystemTime(Date.now() + 600000);
        await withHistoryExecution(execution, () => processGarminBackfill('testUserID', new Date('2026-08-06'), new Date('2026-08-10'), execution));
        expect(requestHelper.get).toHaveBeenCalledTimes(2);
        expect(metaState.activitySyncCutoffMs).toBe(startedAt);
    });

    it.each([
        { permissions: ['ACTIVITY_EXPORT'], name: 'HistoryUnavailableError', guidance: 'enable Historical Data Export.' },
        { permissions: ['HISTORICAL_DATA_EXPORT'], name: 'HistoryUnavailableError', guidance: 'enable Activity Export.' },
        { permissions: ['HEALTH_EXPORT'], name: 'HistoryUnavailableError', guidance: 'enable Historical Data Export and Activity Export.' },
        { permissions: [], name: 'Error', guidance: 'Please reconnect your Garmin account' },
        { permissions: undefined, name: 'Error', guidance: 'Please reconnect your Garmin account' },
    ])('guides background imports using the reported Garmin grants $permissions', async ({ permissions, name, guidance }) => {
        const execution: HistoryExecution = {
            userID: 'testUserID', serviceName: ServiceNames.GarminAPI, runId: 'run',
            tokenPath: 'token', providerUserId: 'account', cooldownStartedAtMs: Date.now(),
            requiredDocumentFieldValues: [], beforeRequest: vi.fn(), inTransaction: vi.fn(), onQueued: vi.fn(),
        };

        vi.mocked(tokens.getTokenData).mockResolvedValueOnce({ ...connectedToken, permissions });

        const result = processGarminBackfill('testUserID', new Date('2026-08-01'), new Date('2026-08-05'), execution);

        await expect(result).rejects.toMatchObject({ name, message: expect.stringContaining(guidance) });
        expect(requestHelper.get).not.toHaveBeenCalled();
        expect(metaState).not.toHaveProperty('historyImportLeaseOwner');
        expect(metaState).not.toHaveProperty('didLastHistoryImport');
    });

    it('does not move a newer cutoff backwards when an older run resumes', async () => {
        const latestCutoff = Date.now();
        metaState.activitySyncCutoffMs = latestCutoff;
        metaState.activityNotificationHistoryEndMs = latestCutoff + 86400000;

        const execution: HistoryExecution = {
            userID: 'testUserID', serviceName: ServiceNames.GarminAPI, runId: 'run',
            tokenPath: 'token', providerUserId: 'account', cooldownStartedAtMs: latestCutoff - 3600000,
            requiredDocumentFieldValues: [], beforeRequest: vi.fn(), inTransaction: vi.fn(), onQueued: vi.fn(),
        };

        await withHistoryExecution(execution, () => processGarminBackfill('testUserID', new Date('2026-08-01'), new Date('2026-08-10'), execution));
        expect(metaState.activitySyncCutoffMs).toBe(latestCutoff);
        expect(metaState.activityNotificationHistoryEndMs).toBe(latestCutoff + 86400000);
    });

    it('should throw permission-denied if throttled', async () => {
        metaState.didLastHistoryImport = Date.now();

        const data = { startDate: '2023-01-01', endDate: '2023-01-10' };
        await expect((backfillGarminAPIActivities as any)(data, context)).rejects.toMatchObject({
            code: 'permission-denied',
        });
        expect(requestHelper.get).not.toHaveBeenCalled();
    });

    it('should reject a concurrent history import while its lease is active', async () => {
        metaState.historyImportLeaseOwner = 'another-import';
        metaState.historyImportLeaseExpiresAt = Date.now() + 60_000;

        await expect((backfillGarminAPIActivities as any)({
            startDate: '2023-01-01',
            endDate: '2023-01-10',
        }, context)).rejects.toMatchObject({
            code: 'already-exists',
        });

        expect(tokens.getTokenData).not.toHaveBeenCalled();
        expect(requestHelper.get).not.toHaveBeenCalled();
        expect(logger.info).toHaveBeenCalledWith('[GarminHistoryImport] History import is already running.');
        expect(logger.error).not.toHaveBeenCalled();
    });

    it('preserves an automatic-history reservation conflict as HTTP 409 before provider work', async () => {
        metaState.connectionHistoryReservation = 'automatic-run';
        metaState.connectionHistoryReservationExpiresAt = Date.now() + 60_000;
        const originalMeta = { ...metaState };

        await expect((backfillGarminAPIActivities as any)({
            startDate: '2023-01-01',
            endDate: '2023-01-10',
        }, context)).rejects.toMatchObject({
            code: 'already-exists',
            httpErrorCode: { status: 409 },
            message: 'A recent-history import is already running. Please wait for it to finish.',
        });

        expect(tokens.getTokenData).not.toHaveBeenCalled();
        expect(requestHelper.get).not.toHaveBeenCalled();
        expect(setMock).not.toHaveBeenCalled();
        expect(metaState).toEqual(originalMeta);
        expect(logger.info).toHaveBeenCalledWith('[GarminHistoryImport] History import is already running.');
        expect(logger.error).not.toHaveBeenCalled();
    });

    it('should reclaim an expired history import lease', async () => {
        metaState.historyImportLeaseOwner = 'expired-import';
        metaState.historyImportLeaseExpiresAt = Date.now() - 1;

        await (backfillGarminAPIActivities as any)({
            startDate: '2023-01-01',
            endDate: '2023-01-10',
        }, context);

        expect(requestHelper.get).toHaveBeenCalledTimes(1);
        expect(metaState.historyImportLeaseOwner).toBeUndefined();
        expect(metaState.historyImportLeaseExpiresAt).toBeUndefined();
        expect(metaState.didLastHistoryImport).toEqual(expect.any(Number));
    });

    it('should release its history import lease after a provider failure', async () => {
        vi.mocked(requestHelper.get).mockRejectedValue({ statusCode: 503 });

        await expect((backfillGarminAPIActivities as any)({
            startDate: '2023-01-01',
            endDate: '2023-01-10',
        }, context)).rejects.toMatchObject({
            code: 'internal',
        });

        expect(metaState.historyImportLeaseOwner).toBeUndefined();
        expect(metaState.historyImportLeaseExpiresAt).toBeUndefined();
        expect(metaState.didLastHistoryImport).toBeUndefined();
        expect(metaState.activityNotificationHistoryEndMs).toBe(+new Date('2023-01-10'));
        expect(logger.error).toHaveBeenCalledWith('Error backfilling Garmin:', expect.anything());
    });

    it('should expose deletion-guard read failures as retryable', async () => {
        deletionGuardMocks.getUserDeletionGuardState.mockRejectedValue(new Error('Firestore unavailable'));

        await expect((backfillGarminAPIActivities as any)({
            startDate: '2023-01-01',
            endDate: '2023-01-10',
        }, context)).rejects.toMatchObject({
            code: 'unavailable',
        });

        expect(requestHelper.get).not.toHaveBeenCalled();
        expect(metaState.historyImportLeaseOwner).toBeUndefined();
        expect(metaState.historyImportLeaseExpiresAt).toBeUndefined();
    });

    it('should batch requests if range > 90 days', async () => {
        const data = { startDate: '2023-01-01', endDate: '2023-04-10' };

        // We rely on the default mock implementation in beforeEach which has valid tokens/meta

        await (backfillGarminAPIActivities as any)(data, context);
        expect(requestHelper.get).toHaveBeenCalledTimes(2);
    });

    it('should treat a Garmin conflict as an already requested successful range', async () => {
        const error: any = new Error('Duplicate backfill detected');
        error.message = 'Duplicate backfill detected'; // Matches code check
        error.statusCode = 409;
        vi.mocked(requestHelper.get).mockRejectedValue(error);

        const data = { startDate: '2023-01-01', endDate: '2023-01-10' };

        await (backfillGarminAPIActivities as any)(data, context);

        expect(setMock).toHaveBeenCalledWith(expect.objectContaining({
            lastHistoryImportStartDate: new Date('2023-01-01T00:00:00.000Z').getTime(),
            lastHistoryImportEndDate: new Date('2023-01-10T00:00:00.000Z').getTime(),
        }), { merge: true });
    });

    it('should throw invalid-argument if start date is after end date', async () => {
        const data = { startDate: '2023-01-10', endDate: '2023-01-01' };
        await expect((backfillGarminAPIActivities as any)(data, context))
            .rejects.toThrow('Start date must be before the end date');
    });

    it('should reject a zero-length range before reading tokens or calling Garmin', async () => {
        await expect((backfillGarminAPIActivities as any)({
            startDate: '2026-08-12T12:00:00.000Z',
            endDate: '2026-08-12T12:00:00.000Z',
        }, context)).rejects.toMatchObject({
            code: 'invalid-argument',
        });

        expect(tokens.getTokenData).not.toHaveBeenCalled();
        expect(requestHelper.get).not.toHaveBeenCalled();
    });

    it('should reject history older than five years before reading tokens or calling Garmin', async () => {
        const startDate = new Date();
        startDate.setUTCFullYear(startDate.getUTCFullYear() - 6);
        const endDate = new Date(startDate.getTime() + (10 * 24 * 60 * 60 * 1000));

        await expect((backfillGarminAPIActivities as any)({
            startDate: startDate.toISOString(),
            endDate: endDate.toISOString(),
        }, context)).rejects.toMatchObject({
            code: 'invalid-argument',
        });

        expect(tokens.getTokenData).not.toHaveBeenCalled();
        expect(requestHelper.get).not.toHaveBeenCalled();
    });

    it('should reject malformed dates before reading tokens or calling Garmin', async () => {
        await expect((backfillGarminAPIActivities as any)({
            startDate: 'not-a-date',
            endDate: '2026-08-12',
        }, context)).rejects.toMatchObject({
            code: 'invalid-argument',
        });

        expect(tokens.getTokenData).not.toHaveBeenCalled();
        expect(requestHelper.get).not.toHaveBeenCalled();
    });

    it('should reject an unbounded future range before reading tokens or calling Garmin', async () => {
        await expect((backfillGarminAPIActivities as any)({
            startDate: '2026-08-12',
            endDate: '2036-08-12',
        }, context)).rejects.toMatchObject({
            code: 'invalid-argument',
        });

        expect(tokens.getTokenData).not.toHaveBeenCalled();
        expect(requestHelper.get).not.toHaveBeenCalled();
    });

    it('should retry a partially available batch at the provider minimum and record the complete accepted range', async () => {
        const data = { startDate: '2023-01-01', endDate: '2023-06-01' }; // > 90 days, at least 2 batches

        const garminError: any = {
            statusCode: 400,
            error: {
                errorMessage: 'Start date before min start time of 2023-02-01T00:00:00.500Z'
            }
        };

        vi.mocked(requestHelper.get)
            .mockRejectedValueOnce(garminError)
            .mockResolvedValueOnce({ success: true })
            .mockResolvedValueOnce({ success: true });

        await (backfillGarminAPIActivities as any)(data, context);

        expect(requestHelper.get).toHaveBeenCalledTimes(3);
        expect(requestHelper.get).toHaveBeenNthCalledWith(2, expect.objectContaining({
            url: expect.stringContaining(`summaryStartTimeInSeconds=${new Date('2023-02-01T00:00:01.000Z').getTime() / 1000}`),
        }));
        expect(setMock).toHaveBeenCalledWith(expect.objectContaining({
            lastHistoryImportStartDate: new Date('2023-02-01T00:00:01.000Z').getTime(),
            lastHistoryImportEndDate: new Date('2023-06-01T00:00:00.000Z').getTime(),
        }), { merge: true });
    });

    it('should retry at a numeric provider minimum without requiring the word of', async () => {
        const minimumStartMs = new Date('2023-02-01T00:00:00.000Z').getTime();
        vi.mocked(requestHelper.get)
            .mockRejectedValueOnce({
                statusCode: 400,
                error: {
                    errorMessage: `Requested start is before the minimum start time ${minimumStartMs / 1000}`,
                },
            })
            .mockResolvedValueOnce({ success: true });

        await (backfillGarminAPIActivities as any)({
            startDate: '2023-01-01',
            endDate: '2023-03-01',
        }, context);

        expect(requestHelper.get).toHaveBeenCalledTimes(2);
        expect(requestHelper.get).toHaveBeenNthCalledWith(2, expect.objectContaining({
            url: expect.stringContaining(`summaryStartTimeInSeconds=${minimumStartMs / 1000}`),
        }));
    });

    it('should retry when Garmin returns only a structured minimum start field', async () => {
        const minimumStartMs = new Date('2023-02-01T00:00:00.000Z').getTime();
        vi.mocked(requestHelper.get)
            .mockRejectedValueOnce({
                statusCode: 400,
                error: {
                    minimumStartTimeInSeconds: minimumStartMs / 1000,
                },
            })
            .mockResolvedValueOnce({ success: true });

        await (backfillGarminAPIActivities as any)({
            startDate: '2023-01-01',
            endDate: '2023-03-01',
        }, context);

        expect(requestHelper.get).toHaveBeenCalledTimes(2);
        expect(requestHelper.get).toHaveBeenNthCalledWith(2, expect.objectContaining({
            url: expect.stringContaining(`summaryStartTimeInSeconds=${minimumStartMs / 1000}`),
        }));
    });

    it('should bound repeated provider minimum adjustments', async () => {
        for (const minimumDate of ['2023-02-01', '2023-02-02', '2023-02-03']) {
            vi.mocked(requestHelper.get).mockRejectedValueOnce({
                statusCode: 400,
                error: {
                    errorMessage: `Requested start is before the minimum start time ${new Date(minimumDate).getTime() / 1000}`,
                },
            });
        }

        await expect((backfillGarminAPIActivities as any)({
            startDate: '2023-01-01',
            endDate: '2023-03-01',
        }, context)).rejects.toMatchObject({
            code: 'invalid-argument',
        });

        expect(requestHelper.get).toHaveBeenCalledTimes(3);
        expect(metaState.historyImportLeaseOwner).toBeUndefined();
        expect(metaState.didLastHistoryImport).toBeUndefined();
    });

    it('should advance one second when Garmin echoes the requested start as its minimum', async () => {
        const requestedStartMs = new Date('2023-01-01T00:00:00.000Z').getTime();
        vi.mocked(requestHelper.get)
            .mockRejectedValueOnce({
                statusCode: 400,
                error: {
                    minStartTimeInSeconds: requestedStartMs / 1000,
                },
            })
            .mockResolvedValueOnce({ success: true });

        await (backfillGarminAPIActivities as any)({
            startDate: '2023-01-01',
            endDate: '2023-03-01',
        }, context);

        expect(requestHelper.get).toHaveBeenCalledTimes(2);
        expect(requestHelper.get).toHaveBeenNthCalledWith(2, expect.objectContaining({
            url: expect.stringContaining(`summaryStartTimeInSeconds=${(requestedStartMs / 1000) + 1}`),
        }));
        expect(setMock).toHaveBeenCalledWith(expect.objectContaining({
            lastHistoryImportStartDate: requestedStartMs + 1000,
        }), { merge: true });
    });

    it('should reuse the provider minimum without sending another unavailable batch', async () => {
        const garminError = {
            statusCode: 400,
            error: {
                errorMessage: 'start date before min start time of 2023-04-15T00:00:00Z'
            }
        };

        vi.mocked(requestHelper.get)
            .mockRejectedValueOnce(garminError)
            .mockResolvedValueOnce({ success: true });

        await (backfillGarminAPIActivities as any)({
            startDate: '2023-01-01',
            endDate: '2023-06-01',
        }, context);

        expect(requestHelper.get).toHaveBeenCalledTimes(2);
        expect(requestHelper.get).toHaveBeenNthCalledWith(2, expect.objectContaining({
            url: expect.stringContaining(`summaryStartTimeInSeconds=${new Date('2023-04-15T00:00:00.000Z').getTime() / 1000}`),
        }));
        expect(setMock).toHaveBeenCalledWith(expect.objectContaining({
            lastHistoryImportStartDate: new Date('2023-04-15T00:00:00.000Z').getTime(),
            lastHistoryImportEndDate: new Date('2023-06-01T00:00:00.000Z').getTime(),
        }), { merge: true });
    });

    it('should reject a range when Garmin accepts no batches and preserve the cooldown', async () => {
        vi.mocked(requestHelper.get).mockRejectedValue({
            statusCode: 400,
            error: {
                error: {
                    errorMessage: 'start date before min start time of 2025-01-01T00:00:00Z'
                }
            }
        });

        await expect((backfillGarminAPIActivities as any)({
            startDate: '2023-01-01',
            endDate: '2023-06-01',
        }, context)).rejects.toMatchObject({
            code: 'invalid-argument',
        });

        expect(requestHelper.get).toHaveBeenCalledTimes(1);
        expect(setMock).not.toHaveBeenCalledWith(expect.objectContaining({
            didLastHistoryImport: expect.any(Number),
        }), { merge: true });
    });

    it('should continue after an already requested batch so a partial retry reaches later ranges', async () => {
        vi.mocked(requestHelper.get)
            .mockRejectedValueOnce({ statusCode: 409 })
            .mockResolvedValueOnce({ success: true });

        await (backfillGarminAPIActivities as any)({
            startDate: '2023-01-01',
            endDate: '2023-06-01',
        }, context);

        expect(requestHelper.get).toHaveBeenCalledTimes(2);
        expect(setMock).toHaveBeenCalledWith(expect.objectContaining({
            lastHistoryImportStartDate: new Date('2023-01-01T00:00:00.000Z').getTime(),
            lastHistoryImportEndDate: new Date('2023-06-01T00:00:00.000Z').getTime(),
        }), { merge: true });
    });

    it('should stop before calling Garmin when account deletion starts between batches', async () => {
        deletionGuardMocks.getUserDeletionGuardState
            .mockResolvedValueOnce({ shouldSkip: false })
            .mockResolvedValueOnce({ shouldSkip: true });
        vi.mocked(requestHelper.get).mockResolvedValue({ success: true });

        await expect((backfillGarminAPIActivities as any)({
            startDate: '2023-01-01',
            endDate: '2023-06-01',
        }, context)).rejects.toMatchObject({
            code: 'failed-precondition',
        });

        expect(requestHelper.get).toHaveBeenCalledTimes(1);
        expect(setMock).not.toHaveBeenCalledWith(expect.objectContaining({
            didLastHistoryImport: expect.any(Number),
        }), { merge: true });
    });

    it('should not recreate history metadata when account deletion starts after Garmin accepts the range', async () => {
        deletionGuardMocks.getUserDeletionGuardStateInTransaction
            .mockResolvedValueOnce({ shouldSkip: false })
            .mockResolvedValueOnce({ shouldSkip: true });

        await (backfillGarminAPIActivities as any)({
            startDate: '2023-01-01',
            endDate: '2023-01-10',
        }, context);

        expect(requestHelper.get).toHaveBeenCalledTimes(1);
        expect(setMock).not.toHaveBeenCalledWith(expect.objectContaining({
            didLastHistoryImport: expect.any(Number),
        }), { merge: true });
    });

    it('should report failure when accepted history cannot be durably recorded', async () => {
        runTransactionMock
            .mockImplementationOnce(runTransactionHandler)
            .mockRejectedValueOnce(new Error('Firestore unavailable'));

        await expect((backfillGarminAPIActivities as any)({
            startDate: '2023-01-01',
            endDate: '2023-01-10',
        }, context)).rejects.toMatchObject({
            code: 'internal',
        });

        expect(requestHelper.get).toHaveBeenCalledTimes(1);
    });
});
