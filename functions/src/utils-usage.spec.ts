import { describe, it, expect, vi, beforeEach } from 'vitest';
// EventWriter is stubbed in this orchestration suite. The real reservation guard is covered by
// training-load-source-write.spec.ts and the real-writer Firestore lifecycle regressions.
const sourceWriteGuard = vi.hoisted(() => ({ assertCurrent: vi.fn().mockResolvedValue(undefined) }));
const prepareImportWrite = vi.hoisted(() => vi.fn());
vi.mock('./shared/import-preservation', async importOriginal => ({
    ...await importOriginal<typeof import('./shared/import-preservation')>(),
    prepareImportedEventWrite: prepareImportWrite,
}));
vi.mock('./training-load/training-load-source-write', async importOriginal => ({
  ...await importOriginal<typeof import('./training-load/training-load-source-write')>(),
    TrainingLoadSourceWrite: class {
        assertCurrent = sourceWriteGuard.assertCurrent;
        constructor(_uid: string, readonly prepareTrainingLoad: (event: import('@sports-alliance/sports-lib').EventInterface) => Promise<unknown>) {}
    },
}));
import * as logger from 'firebase-functions/logger';
import { UsageLimitExceededError, checkEventUsageLimit, hasBasicAccess, hasProAccess, getUserRoleAndGracePeriod, setEvent, setEventDocumentIfUserActive, determineRedirectURI, isCorsAllowed, setAccessControlHeadersOnResponse, EventWriteSkippedForDeletedUserError } from './utils';
import { SPORTS_LIB_VERSION } from './shared/sports-lib-version.node';
import { USAGE_LIMITS } from '../../shared/limits';
import { preserveEventTagsOnRewrite } from '../../shared/event-tags';
import { getContentAddressedOriginalPath } from './shared/storage-file-save';
import { withHistoryExecution } from './connection-history/context';
import * as trainingLoadMetadata from './training-load/training-load-metadata';
import type { HistoryExecution } from './connection-history/execution';
import type { firestore } from 'firebase-admin';

type SetEventParameters = Parameters<typeof setEvent>;

// Hoisted shared/id-generator mock
vi.mock('./shared/id-generator', () => ({
    generateIDFromParts: vi.fn(async () => 'gen-part-id'),
    generateEventID: vi.fn(async () => 'event-id'),
}));

// Mock firebase-functions/logger to no-op
vi.mock('firebase-functions/logger', () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
}));

// Mock EventWriter to avoid heavy behavior
const mockSavedOriginalFiles = [
    { path: 'users/user-1/events/event-1/original.fit' },
];
const writeAllEventDataMock = vi.fn().mockResolvedValue(mockSavedOriginalFiles);
const eventWriterConstructorMock = vi.fn();
vi.mock('./shared/event-writer', () => ({
    EventWriter: vi.fn().mockImplementation((...constructorArgs: unknown[]) => {
        eventWriterConstructorMock(...constructorArgs);
        return { writeAllEventData: writeAllEventDataMock };
    }),
    FirestoreAdapter: class { },
    StorageAdapter: class { },
    LogAdapter: class { },
}));

// firebase-functions/v2/https mock (provide HttpsError already imported)
vi.mock('firebase-functions/v2/https', () => ({
    HttpsError: class extends Error {
        code: string;
        constructor(code: string, message: string) {
            super(message);
            this.code = code;
        }
    }
}));

// Hoisted firebase-admin mock
const hoisted = vi.hoisted(() => {
    let countValue = 0;
    const setCount = (v: number) => { countValue = v; };
    const serverTimestamp = vi.fn().mockReturnValue('SERVER_TIMESTAMP');
    const getUserDeletionGuardState = vi.fn();
    const getUserDeletionGuardStateInTransaction = vi.fn();
    const transactionSet = vi.fn();
    const transactionCreate = vi.fn();
    const transactionGet = vi.fn();
    const runTransaction = vi.fn(async (callback: any) => callback({
        get: transactionGet,
        set: transactionSet,
        create: transactionCreate,
    }));

    const makeCollection = (name: string) => ({
        _name: name,
        doc: (id: string) => makeDoc(`${name}/${id}`),
        count: () => ({
            get: async () => ({ data: () => ({ count: countValue }) })
        }),
    });

    const makeDoc = (path: string) => ({
        path,
        _path: path,
        collection: (name: string) => makeCollection(`${path}/${name}`),
        get: async () => ({ data: () => undefined }),
        set: vi.fn(),
        update: vi.fn(),
    });

    const firestore = () => ({
        collection: (name: string) => makeCollection(name),
        doc: (id: string) => makeDoc(id),
        batch: vi.fn(),
        runTransaction,
    });
    const bucketSave = vi.fn();
    const bucketCopy = vi.fn();
    const bucketDelete = vi.fn();
    const bucketGetMetadata = vi.fn().mockResolvedValue([{ generation: '1' }]);
    const bucketFile = vi.fn((path: string) => ({
        path,
        save: (data: unknown, options: unknown) => bucketSave(path, data, options),
        copy: (destination: unknown) => bucketCopy(path, destination),
        delete: (options: unknown) => bucketDelete(path, options),
        getMetadata: bucketGetMetadata,
    }));
    const storage = () => ({
        bucket: () => ({
            name: 'mock-bucket',
            file: bucketFile,
        }),
    });

    const getUser = vi.fn();
    const createCustomToken = vi.fn(async () => 'custom-token');
    const auth = () => ({
        getUser,
        updateUser: vi.fn(),
        createUser: vi.fn(),
        createCustomToken,
    });

    return {
        firestore,
        storage,
        auth,
        getUser,
        setCount,
        bucketSave,
        bucketCopy,
        bucketDelete,
        bucketFile,
        serverTimestamp,
        getUserDeletionGuardState,
        getUserDeletionGuardStateInTransaction,
        transactionSet,
        transactionCreate,
        transactionGet,
        runTransaction,
    };
});

vi.mock('firebase-admin', () => ({
    default: {
        firestore: hoisted.firestore,
        storage: hoisted.storage,
        auth: hoisted.auth,
    },
    firestore: hoisted.firestore,
    storage: hoisted.storage,
    auth: hoisted.auth,
}));

vi.mock('firebase-admin/firestore', () => ({
    FieldValue: {
        serverTimestamp: hoisted.serverTimestamp,
    },
}));

vi.mock('./shared/user-deletion-guard', () => ({
    getUserDeletionGuardState: hoisted.getUserDeletionGuardState,
    getUserDeletionGuardStateInTransaction: hoisted.getUserDeletionGuardStateInTransaction,
    UserDeletionGuardReadError: class UserDeletionGuardReadError extends Error {
        readonly name = 'UserDeletionGuardReadError';
        readonly code = 'unavailable';
        readonly statusCode = 503;

        constructor(
            public readonly uid: string,
            public readonly phase: string,
            public readonly originalError: unknown,
        ) {
            super(`Could not read deletion guard for user ${uid} during ${phase}.`);
        }
    },
}));

describe('utils higher-level helpers', () => {
    beforeEach(() => {
        prepareImportWrite.mockImplementation((uid, event, authorize) => trainingLoadMetadata.prepareTrainingLoadMetadata(uid, event, authorize));
        vi.clearAllMocks();
        hoisted.setCount(0);
        hoisted.getUserDeletionGuardState.mockResolvedValue({
            userExists: true,
            deletionInProgress: false,
            shouldSkip: false,
        });
        hoisted.getUserDeletionGuardStateInTransaction.mockResolvedValue({
            userExists: true,
            deletionInProgress: false,
            shouldSkip: false,
        });
        hoisted.transactionSet.mockClear();
        hoisted.transactionCreate.mockClear();
        hoisted.transactionGet.mockClear();
        hoisted.transactionGet.mockResolvedValue({ exists: false, data: () => undefined });
        hoisted.runTransaction.mockClear();
        eventWriterConstructorMock.mockClear();
    });

    describe('checkEventUsageLimit', () => {
        it('bypasses limit for pro users', async () => {
            hoisted.getUser.mockResolvedValue({ customClaims: { stripeRole: 'pro' } });
            await expect(checkEventUsageLimit('u1')).resolves.toBeUndefined();
            expect(hoisted.getUser).toHaveBeenCalled();
        });

        it('bypasses limit during grace period', async () => {
            hoisted.getUser.mockResolvedValue({ customClaims: { stripeRole: 'free', gracePeriodUntil: Date.now() + 10000 } });
            await expect(checkEventUsageLimit('u1')).resolves.toBeUndefined();
        });

        it('throws UsageLimitExceededError when over limit including pending writes', async () => {
            hoisted.getUser.mockResolvedValue({ customClaims: { stripeRole: 'free' } });
            hoisted.setCount(USAGE_LIMITS.free - 1);
            const pending = new Map<string, number>([['u1', 2]]); // total exceeds free-tier limit

            await expect(checkEventUsageLimit('u1', undefined, pending)).rejects.toBeInstanceOf(UsageLimitExceededError);
        });

        it('retries role verification without caching a free-tier limit or reserving writes after an Auth outage', async () => {
            hoisted.getUser.mockRejectedValueOnce(Object.assign(new Error('Auth network failure'), {
                code: 'app/network-error',
            })).mockResolvedValueOnce({ customClaims: { stripeRole: 'pro' } });
            hoisted.setCount(1167);
            const cache = new Map();
            const pending = new Map<string, number>([['u1', 2]]);

            await expect(checkEventUsageLimit('u1', cache, pending)).rejects.toMatchObject({ code: 'unavailable' });
            expect(cache.size).toBe(0);
            expect(pending.get('u1')).toBe(2);

            await expect(checkEventUsageLimit('u1', cache, pending)).resolves.toBeUndefined();
            expect(hoisted.getUser).toHaveBeenCalledTimes(2);
            expect(cache.size).toBe(0);
            expect(pending.get('u1')).toBe(2);
        });

        it('uses cache to avoid duplicate Firestore count calls', async () => {
            hoisted.getUser.mockResolvedValue({ customClaims: { stripeRole: 'free' } });
            hoisted.setCount(1);
            const cache = new Map();

            await checkEventUsageLimit('u1', cache);
            await checkEventUsageLimit('u1', cache); // should use cached promise

            // count() should have been invoked once (via first call)
            expect(cache.size).toBe(1);
        });

        it('throws for unsupported roles instead of silently using the free-tier limit', async () => {
            hoisted.getUser.mockResolvedValue({ customClaims: { stripeRole: 'enterprise' } });

            await expect(checkEventUsageLimit('u1')).rejects.toThrow("Unsupported subscription role 'enterprise'");
        });
    });

    describe('hasProAccess', () => {
        it('returns true for pro role', async () => {
            hoisted.getUser.mockResolvedValue({ customClaims: { stripeRole: 'pro' } });
            await expect(hasProAccess('u1')).resolves.toBe(true);
        });

        it('returns true for active grace period', async () => {
            hoisted.getUser.mockResolvedValue({ customClaims: { stripeRole: 'free', gracePeriodUntil: Date.now() + 5000 } });
            await expect(hasProAccess('u1')).resolves.toBe(true);
        });
    });

    describe('hasBasicAccess', () => {
        it('returns true for basic role', async () => {
            hoisted.getUser.mockResolvedValue({ customClaims: { stripeRole: 'basic' } });
            await expect(hasBasicAccess('u1')).resolves.toBe(true);
        });

        it('returns true for active grace period', async () => {
            hoisted.getUser.mockResolvedValue({ customClaims: { stripeRole: 'free', gracePeriodUntil: Date.now() + 5000 } });
            await expect(hasBasicAccess('u1')).resolves.toBe(true);
        });

        it('returns false for free users without grace', async () => {
            hoisted.getUser.mockResolvedValue({ customClaims: { stripeRole: 'free' } });
            await expect(hasBasicAccess('u1')).resolves.toBe(false);
        });
    });

    describe('getUserRoleAndGracePeriod', () => {
        it('uses free only when a successful Auth lookup has no subscription claim', async () => {
            hoisted.getUser.mockResolvedValue({});

            await expect(getUserRoleAndGracePeriod('u1')).resolves.toEqual({ role: 'free' });
        });

        it('preserves the verified subscription role and grace period', async () => {
            hoisted.getUser.mockResolvedValue({ customClaims: { stripeRole: 'pro', gracePeriodUntil: 12345 } });

            await expect(getUserRoleAndGracePeriod('u1')).resolves.toEqual({ role: 'pro', gracePeriodUntil: 12345 });
        });

        it('throws UserNotFoundError for missing user', async () => {
            const err: any = new Error('not found');
            err.code = 'auth/user-not-found';
            hoisted.getUser.mockRejectedValue(err);

            await expect(getUserRoleAndGracePeriod('missing')).rejects.toThrow('User missing not found in Auth');
        });

        it.each(['app/network-error', 'auth/internal-error'])('returns unavailable without exposing identifiers or raw errors for %s', async (code) => {
            const err = Object.assign(new Error('private-user-id internal auth failure'), { code });
            hoisted.getUser.mockRejectedValue(err);

            await expect(getUserRoleAndGracePeriod('private-user-id')).rejects.toMatchObject({
                code: 'unavailable',
                message: 'Could not verify subscription access. Please try again.',
            });

            expect(logger.error).toHaveBeenCalledWith(
                '[getUserRoleAndGracePeriod] Could not resolve role context.',
                { errorName: 'Error', errorCode: code },
            );
            expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain('private-user-id');
        });
    });

    it.each([hasBasicAccess, hasProAccess])('does not classify unreadable subscription access as denied', async (checkAccess) => {
        hoisted.getUser.mockRejectedValue(Object.assign(new Error('Auth network failure'), { code: 'app/network-error' }));

        await expect(checkAccess('u1')).rejects.toMatchObject({ code: 'unavailable' });
        expect(logger.warn).not.toHaveBeenCalled();
    });

    describe('setEventDocumentIfUserActive', () => {
        it.each([true, false])('reports canonical creation only when the existing parent is absent (%s)', async exists => {
            hoisted.transactionGet.mockResolvedValueOnce({ exists, data: () => exists ? { name: 'Saved' } : undefined });
            const created = await setEventDocumentIfUserActive('user-1', 'event',
                hoisted.firestore().doc('users/user-1/events/event-1') as any, { name: 'Imported' },
                undefined, incoming => incoming);
            expect(created).toBe(!exists);
            expect(hoisted.transactionSet).toHaveBeenCalledOnce();
        });
        it('passes merge options through deletion-guarded document writes', async () => {
            const docRef = hoisted.firestore().doc('users/user-1/events/event-1');
            const payload = { comparison: { status: 'ready' } };

            await setEventDocumentIfUserActive('user-1', 'comparison_metadata', docRef as any, payload, { merge: true });

            expect(hoisted.transactionSet).toHaveBeenCalledWith(docRef, payload, { merge: true });
        });

        it('does not set guarded documents when account deletion is active', async () => {
            hoisted.getUserDeletionGuardStateInTransaction.mockResolvedValueOnce({
                userExists: true,
                deletionInProgress: true,
                shouldSkip: true,
            });
            const docRef = hoisted.firestore().doc('users/user-1/events/event-1');

            await expect(setEventDocumentIfUserActive('user-1', 'comparison_metadata', docRef as any, { ready: true }))
                .rejects.toBeInstanceOf(EventWriteSkippedForDeletedUserError);

            expect(hoisted.transactionSet).not.toHaveBeenCalled();
        });

        it('can preserve existing event tags inside the guarded write transaction', async () => {
            const docRef = hoisted.firestore().doc('users/user-1/events/event-1');
            hoisted.transactionGet.mockResolvedValueOnce({
                exists: true,
                data: () => ({ tags: [' Race ', '2026'] }),
            });

            await setEventDocumentIfUserActive(
                'user-1',
                'event_rewrite',
                docRef as any,
                { name: 'Reparsed event', tags: ['Stale'] },
                undefined,
                preserveEventTagsOnRewrite,
            );

            expect(hoisted.transactionSet).toHaveBeenCalledWith(docRef, {
                name: 'Reparsed event',
                tags: ['Race', '2026'],
            });
            expect(hoisted.transactionCreate).not.toHaveBeenCalled();
        });

        it('creates catalog entries only for newly assigned server event tags', async () => {
            const docRef = hoisted.firestore().doc('users/user-1/events/event-1');
            hoisted.transactionGet.mockResolvedValueOnce({
                exists: true,
                data: () => ({ tags: ['Race'] }),
            }).mockResolvedValueOnce({ exists: false });

            await setEventDocumentIfUserActive('user-1', 'event_tag_change', docRef as any,
                { tags: ['race', 'Trail'] });

            expect(hoisted.transactionCreate).toHaveBeenCalledWith(
                expect.objectContaining({ path: expect.stringMatching(/^users\/user-1\/eventTagCatalog\/[a-f0-9]{64}$/) }),
                { name: 'Trail' },
            );
            expect(hoisted.transactionSet).toHaveBeenCalledWith(docRef, { tags: ['race', 'Trail'] });
        });

        it('creates catalog entries for tagged imports while leaving untagged imports alone', async () => {
            const docRef = hoisted.firestore().doc('users/user-1/events/event-1');
            hoisted.transactionGet.mockResolvedValue({ exists: false, data: () => undefined });

            await setEventDocumentIfUserActive('user-1', 'untagged_import', docRef as any,
                { name: 'Untagged' });
            expect(hoisted.transactionCreate).not.toHaveBeenCalled();
            expect(hoisted.transactionGet).not.toHaveBeenCalled();

            await setEventDocumentIfUserActive('user-1', 'tagged_import', docRef as any,
                { name: 'Tagged', tags: ['Trail'] }, undefined, preserveEventTagsOnRewrite);
            expect(hoisted.transactionCreate).toHaveBeenCalledWith(
                expect.anything(), { name: 'Trail' });
        });
    });

    describe('setEvent', () => {
        it('uses atomic import preparation and preserves live edits in its guarded adapter', async () => {
            hoisted.getUser.mockResolvedValue({ customClaims: { stripeRole: 'pro' } });
            const event = { getID: () => 'event-1', setID: vi.fn(), getActivities: () => [] };
            const finish = Object.assign(vi.fn(), { sourceWriteId: 'attempt' });
            const prepare = vi.spyOn(trainingLoadMetadata, 'prepareTrainingLoadMetadata').mockResolvedValueOnce(finish);
            const saved = { name: 'Edited title', description: 'Edited description', notes: 'Notes', tags: ['Race'], rpe: 7, feeling: 4, privacy: 'private' };
            const providerMetadata = { serviceName: 'GARMINAPI', serviceUserID: 'synthetic-account',
                serviceActivityFileID: 'synthetic-file', serviceActivityFileType: 'FIT' };
            try {
                writeAllEventDataMock.mockImplementationOnce(async () => {
                    const [adapter] = eventWriterConstructorMock.mock.calls.at(-1)!;
                    expect(await adapter.prepareTrainingLoad(event)).toBe(finish);
                    expect(prepareImportWrite).toHaveBeenCalledWith('user-1', event, expect.any(Function), providerMetadata, undefined);
                    hoisted.transactionGet.mockResolvedValueOnce({ exists: true, data: () => saved });
                    await adapter.setDoc(['users', 'user-1', 'events', 'event-1'], { name: 'File title', description: 'File description' });
                    expect(hoisted.transactionSet).toHaveBeenCalledWith(expect.anything(), saved);
                    hoisted.transactionGet.mockResolvedValueOnce({ exists: true, data: () => ({ creator: { name: 'Latest watch name' }, sourceActivityKey: 'saved-key' }) });
                    await adapter.setDoc(['users', 'user-1', 'activities', 'saved-id'], { creator: { name: 'Parsed name' } });
                    expect(hoisted.transactionSet).toHaveBeenCalledWith(expect.anything(), { creator: { name: 'Latest watch name' }, sourceActivityKey: 'saved-key' });
                    return mockSavedOriginalFiles;
                });
                await setEvent('user-1', 'event-1', event as unknown as SetEventParameters[2],
                    { serviceName: providerMetadata.serviceName, toJSON: () => providerMetadata });
            } finally { prepare.mockRestore(); }
        });

        it.each(['prepare', 'finalize'] as const)('blocks Training metadata %s when history-import authority changes', async phase => {
            hoisted.getUser.mockResolvedValue({ customClaims: { stripeRole: 'pro' } });
            const event = { getID: () => 'event-1', setID: vi.fn(), getActivities: () => [] };
            const metaData = { serviceName: 'GARMINAPI', toJSON: () => ({}) };
            const failure = new Error('History import was superseded');
            const inTransaction = vi.fn().mockResolvedValue(undefined);
            const additionalAuthorization = vi.fn().mockResolvedValue(undefined);
            const db = hoisted.firestore() as unknown as firestore.Firestore;
            const prepareTransaction = {} as firestore.Transaction;
            const finalizeTransaction = {} as firestore.Transaction;
            const committedMetadata = vi.fn();
            const execution: HistoryExecution = {
                runId: 'history-run', cooldownStartedAtMs: 0, requiredDocumentFieldValues: [],
                tokenPath: 'tokens/test', providerUserId: 'provider-test',
                beforeRequest: async () => undefined, onQueued: () => undefined, inTransaction,
            };
            const prepare = vi.spyOn(trainingLoadMetadata, 'prepareTrainingLoadMetadata')
                .mockImplementationOnce(async (_uid, _event, authorize) => {
                    if (phase === 'prepare') inTransaction.mockRejectedValueOnce(failure);
                    await authorize?.(db, prepareTransaction);
                    return async () => {
                        if (phase === 'finalize') inTransaction.mockRejectedValueOnce(failure);
                        await authorize?.(db, finalizeTransaction);
                        committedMetadata();
                    };
                });
            writeAllEventDataMock.mockImplementationOnce(async () => {
                const [adapter] = eventWriterConstructorMock.mock.calls.at(-1)!;
                const finalize = await adapter.prepareTrainingLoad(event);
                await finalize();
                return mockSavedOriginalFiles;
            });
            try {
                await expect(withHistoryExecution(execution, () => setEvent(
                    'user-1', 'event-1', event as unknown as SetEventParameters[2], metaData,
                    undefined, undefined, undefined, undefined,
                    { assertWriteAuthorizationInTransaction: additionalAuthorization },
                ))).rejects.toBe(failure);
                expect(inTransaction.mock.calls.at(-1)?.[0]).toBe(phase === 'prepare' ? prepareTransaction : finalizeTransaction);
                expect(committedMetadata).not.toHaveBeenCalled();
                expect(hoisted.transactionSet).not.toHaveBeenCalled();
                if (phase === 'finalize') {
                    expect(additionalAuthorization.mock.calls.some(([database, transaction]) => database === db && transaction === prepareTransaction)).toBe(true);
                    expect(additionalAuthorization.mock.calls.some(([, transaction]) => transaction === finalizeTransaction)).toBe(false);
                }
            } finally {
                prepare.mockRestore();
            }
        });

        it('does not write event data or original files when subscription verification is unavailable', async () => {
            hoisted.getUser.mockRejectedValue(Object.assign(new Error('Auth network failure'), { code: 'app/network-error' }));
            const event = { setID: vi.fn(), getActivities: () => [] };
            const metaData = { serviceName: 'GARMINAPI', toJSON: () => ({}) };
            const originalFile = { data: Buffer.from('file'), extension: 'fit', startDate: new Date() };

            await expect(setEvent('user-1', 'event-1', event as unknown as SetEventParameters[2], metaData, originalFile))
                .rejects.toMatchObject({ code: 'unavailable' });

            expect(event.setID).not.toHaveBeenCalled();
            expect(eventWriterConstructorMock).not.toHaveBeenCalled();
            expect(writeAllEventDataMock).not.toHaveBeenCalled();
            expect(hoisted.transactionSet).not.toHaveBeenCalled();
            expect(hoisted.bucketSave).not.toHaveBeenCalled();
        });

        it.each([undefined, false, true])('writes activities and metadata through guarded transactions with canonical creation status (existing=%s)', async exists => {
            hoisted.getUser.mockResolvedValue({ customClaims: { stripeRole: 'pro' } });
            const bulkWriter = { set: vi.fn() };
            let assignedEventID: string | null = null;
            const event = {
                getID: () => assignedEventID,
                setID: vi.fn((id: string) => {
                    assignedEventID = id;
                }),
                getActivities: () => [{
                    getID: () => null,
                    setID: vi.fn(),
                    toJSON: () => ({ id: 'act' }),
                    getAllExportableStreams: () => [],
                }],
            };
            const metaData = {
                serviceName: 'GARMINAPI',
                toJSON: () => ({ meta: true }),
            } as any;
            const originalFile = {
                data: Buffer.from('file'),
                extension: 'fit',
                startDate: new Date(),
            };

            if (exists !== undefined) {
                hoisted.transactionGet.mockResolvedValue({ exists, data: () => exists ? { name: 'Saved' } : undefined });
                writeAllEventDataMock.mockImplementationOnce(async () => {
                    const [adapter] = eventWriterConstructorMock.mock.calls.at(-1)!;
                    await adapter.setDoc(['users', 'user-1', 'events', 'event-1'], { name: 'Imported' });
                    return mockSavedOriginalFiles;
                });
            }
            const result = await setEvent('user-1', 'event-1', event as any, metaData, originalFile as any, bulkWriter as any);

            expect(writeAllEventDataMock).toHaveBeenCalled();
            expect(bulkWriter.set).not.toHaveBeenCalled();

            const processingCall = hoisted.transactionSet.mock.calls.find((call: any[]) => call[1]?.sportsLibVersion);
            expect(processingCall).toBeTruthy();
            expect(processingCall[1]).toEqual(expect.objectContaining({
                processingEntity: 'event',
                sportsLibVersion: SPORTS_LIB_VERSION,
                sportsLibVersionCode: expect.any(Number),
                processedAt: 'SERVER_TIMESTAMP',
            }));
            expect(result).toEqual({
                eventID: 'event-1',
                savedOriginalFiles: mockSavedOriginalFiles,
                created: exists === false, // No parent write or an existing parent cannot announce a new workout.
            });
        });

        it('does not write event data when account deletion is active', async () => {
            hoisted.getUserDeletionGuardStateInTransaction.mockResolvedValueOnce({
                userExists: true,
                deletionInProgress: true,
                shouldSkip: true,
            });
            hoisted.getUser.mockResolvedValue({ customClaims: { stripeRole: 'pro' } });
            const bulkWriter = { set: vi.fn() };
            const event = {
                getID: () => 'event-1',
                setID: vi.fn(),
                getActivities: () => [],
            };
            const metaData = {
                serviceName: 'GARMINAPI',
                toJSON: () => ({ meta: true }),
            } as any;

            await expect(setEvent('user-1', 'event-1', event as any, metaData, undefined, bulkWriter as any))
                .rejects.toBeInstanceOf(EventWriteSkippedForDeletedUserError);

            expect(writeAllEventDataMock).not.toHaveBeenCalled();
            expect(bulkWriter.set).not.toHaveBeenCalled();
        });

        it('checksums a direct original-file upload and preserves its generation', async () => {
            hoisted.getUser.mockResolvedValue({ customClaims: { stripeRole: 'pro' } });
            const event = {
                getID: () => 'event-1',
                setID: vi.fn(),
                getActivities: () => [],
            };
            const metaData = {
                serviceName: 'WAHOOAPI',
                toJSON: () => ({ meta: true }),
            } as unknown as SetEventParameters[3];
            const originalFile = {
                data: Buffer.from('123456789'),
                extension: 'fit',
                startDate: new Date(),
            };
            const path = 'users/user-1/events/event-1/original.fit';
            const retainedPath = getContentAddressedOriginalPath(path, originalFile.data);
            writeAllEventDataMock.mockImplementationOnce(async () => {
                const [, storageAdapter] = eventWriterConstructorMock.mock.calls.at(-1);
                await expect(storageAdapter.uploadFile(path, originalFile.data))
                    .resolves.toEqual({ path: retainedPath, generation: '1' });
                return mockSavedOriginalFiles;
            });

            await setEvent('user-1', 'event-1', event as unknown as SetEventParameters[2], metaData, originalFile);

            expect(hoisted.bucketSave).toHaveBeenCalledWith(retainedPath, originalFile.data, {
                validation: 'crc32c',
                metadata: { crc32c: '4waSgw==' },
            });
            expect(hoisted.bucketCopy).not.toHaveBeenCalled();
        });

        it.each([false, true])('keeps the newer original readable when an older upload finishes last (staged: %s)', async staged => {
            hoisted.getUser.mockResolvedValue({ customClaims: { stripeRole: 'pro' } });
            const event = { getID: () => 'event-1', setID: vi.fn(), getActivities: () => [] };
            const metaData = { serviceName: 'WAHOOAPI', toJSON: () => ({ meta: true }) };
            const objects = new Map<string, Buffer>();
            let releaseOlder!: () => void;
            let olderStarted!: () => void;
            const started = new Promise<void>(resolve => { olderStarted = resolve; });
            const blocked = new Promise<void>(resolve => { releaseOlder = resolve; });
            const finishUpload = async (path: string, bytes: Buffer) => {
                if (bytes.toString() === 'older source') { olderStarted(); await blocked; }
                objects.set(path, bytes);
            };
            hoisted.bucketSave.mockImplementation(async (path: string, bytes: Buffer) => {
                if (staged) objects.set(path, bytes);
                else await finishUpload(path, bytes);
            });
            hoisted.bucketCopy.mockImplementation(async (source: string, target: { path: string }) => {
                await finishUpload(target.path, objects.get(source)!);
            });
            const path = 'users/user-1/events/event-1/original.fit';
            writeAllEventDataMock.mockImplementation(async (_user, _event, original) => {
                const [, storage] = eventWriterConstructorMock.mock.calls.at(-1)!;
                const result = await storage.uploadFile(path, original.data);
                return [{ path: result.path ?? path }];
            });
            const upload = (source: string) => setEvent('user-1', 'event-1', event as unknown as SetEventParameters[2], metaData,
                { data: Buffer.from(source), extension: 'fit', startDate: new Date() }, undefined, undefined, undefined,
                { stageOriginalFilesUntilEventWrite: staged });
            const older = upload('older source');
            await started;
            try {
                const newer = await upload('newer source');
                releaseOlder();
                await older;
                expect(objects.get(newer.savedOriginalFiles[0].path)?.toString()).toBe('newer source');
            } finally {
                releaseOlder();
                await older;
                hoisted.bucketSave.mockReset();
                hoisted.bucketCopy.mockReset();
                writeAllEventDataMock.mockResolvedValue(mockSavedOriginalFiles);
            }
        });

        it('promotes a staged original file only after all guarded writes succeed', async () => {
            hoisted.getUser.mockResolvedValue({ customClaims: { stripeRole: 'pro' } });
            hoisted.transactionGet.mockResolvedValue({ exists: false, data: () => undefined });
            const event = {
                getID: () => 'event-1',
                setID: vi.fn(),
                getActivities: () => [],
            };
            const metaData = {
                serviceName: 'WAHOOAPI',
                toJSON: () => ({ meta: true }),
            } as unknown as SetEventParameters[3];
            const originalFile = {
                data: Buffer.from('file'),
                extension: 'fit',
                startDate: new Date(),
            };

            writeAllEventDataMock.mockImplementationOnce(async () => {
                const [adapter, storageAdapter] = eventWriterConstructorMock.mock.calls.at(-1);
                await storageAdapter.uploadFile('users/user-1/events/event-1/original.fit', originalFile.data);
                await adapter.setDoc(['users', 'user-1', 'events', 'event-1'], { id: 'event-1' });
                return mockSavedOriginalFiles;
            });

            await setEvent(
                'user-1',
                'event-1',
                event as unknown as SetEventParameters[2],
                metaData,
                originalFile,
                undefined,
                undefined,
                undefined,
                { stageOriginalFilesUntilEventWrite: true },
            );

            const stagingPath = hoisted.bucketFile.mock.calls
                .map(([path]: [string]) => path)
                .find((path: string) => path.startsWith('event-write-staging/'));
            expect(stagingPath).toBeDefined();
            expect(hoisted.bucketSave).toHaveBeenCalledWith(stagingPath, originalFile.data, {
                validation: 'crc32c',
                metadata: { crc32c: expect.any(String) },
            });
            expect(hoisted.bucketCopy).toHaveBeenCalledWith(
                stagingPath,
                expect.objectContaining({ path: getContentAddressedOriginalPath('users/user-1/events/event-1/original.fit', originalFile.data) }),
            );
            expect(hoisted.bucketDelete).toHaveBeenCalledWith(stagingPath, { ignoreNotFound: true });
        });

        it('removes the staged original file when account deletion starts before promotion', async () => {
            hoisted.getUser.mockResolvedValue({ customClaims: { stripeRole: 'pro' } });
            hoisted.transactionGet.mockResolvedValue({ exists: false, data: () => undefined });
            const activeDeletionGuard = {
                userExists: true,
                deletionInProgress: false,
                shouldSkip: false,
            };
            hoisted.getUserDeletionGuardStateInTransaction
                .mockResolvedValueOnce(activeDeletionGuard)
                .mockResolvedValueOnce(activeDeletionGuard)
                .mockResolvedValueOnce(activeDeletionGuard)
                .mockResolvedValueOnce({
                    userExists: true,
                    deletionInProgress: true,
                    shouldSkip: true,
                });
            const event = {
                getID: () => 'event-1',
                setID: vi.fn(),
                getActivities: () => [],
            };
            const metaData = {
                serviceName: 'WAHOOAPI',
                toJSON: () => ({ meta: true }),
            } as unknown as SetEventParameters[3];
            const originalFile = {
                data: Buffer.from('file'),
                extension: 'fit',
                startDate: new Date(),
            };

            writeAllEventDataMock.mockImplementationOnce(async () => {
                const [adapter, storageAdapter] = eventWriterConstructorMock.mock.calls.at(-1);
                await storageAdapter.uploadFile('users/user-1/events/event-1/original.fit', originalFile.data);
                await adapter.setDoc(['users', 'user-1', 'events', 'event-1'], { id: 'event-1' });
                return mockSavedOriginalFiles;
            });

            await expect(setEvent(
                'user-1',
                'event-1',
                event as unknown as SetEventParameters[2],
                metaData,
                originalFile,
                undefined,
                undefined,
                undefined,
                { stageOriginalFilesUntilEventWrite: true },
            )).rejects.toBeInstanceOf(EventWriteSkippedForDeletedUserError);

            const stagingPath = hoisted.bucketFile.mock.calls
                .map(([path]: [string]) => path)
                .find((path: string) => path.startsWith('event-write-staging/'));
            expect(stagingPath).toBeDefined();
            expect(hoisted.bucketCopy).not.toHaveBeenCalled();
            expect(hoisted.bucketDelete).toHaveBeenCalledWith(stagingPath, { ignoreNotFound: true });
        });

        it.each(['storage unavailable', 'CRC32C mismatch'])('removes a staging object on upload failure: %s', async message => {
            hoisted.getUser.mockResolvedValue({ customClaims: { stripeRole: 'pro' } });
            hoisted.bucketSave.mockRejectedValueOnce(new Error(message));
            const event = {
                getID: () => 'event-1',
                setID: vi.fn(),
                getActivities: () => [],
            };
            const metaData = {
                serviceName: 'WAHOOAPI',
                toJSON: () => ({ meta: true }),
            } as unknown as SetEventParameters[3];
            const originalFile = {
                data: Buffer.from('file'),
                extension: 'fit',
                startDate: new Date(),
            };

            writeAllEventDataMock.mockImplementationOnce(async () => {
                const [, storageAdapter] = eventWriterConstructorMock.mock.calls.at(-1);
                await storageAdapter.uploadFile('users/user-1/events/event-1/original.fit', originalFile.data);
                return mockSavedOriginalFiles;
            });

            await expect(setEvent(
                'user-1',
                'event-1',
                event as unknown as SetEventParameters[2],
                metaData,
                originalFile,
                undefined,
                undefined,
                undefined,
                { stageOriginalFilesUntilEventWrite: true },
            )).rejects.toThrow(message);

            const stagingPath = hoisted.bucketFile.mock.calls
                .map(([path]: [string]) => path)
                .find((path: string) => path.startsWith('event-write-staging/'));
            expect(stagingPath).toBeDefined();
            expect(hoisted.bucketCopy).not.toHaveBeenCalled();
            expect(hoisted.bucketDelete).toHaveBeenCalledWith(stagingPath, { ignoreNotFound: true });
        });
    });

    describe('determineRedirectURI and headers', () => {
        it.each([
            ['https://localhost', true],
            ['http://localhost:4200', true],
            ['https://localhost.example.com', false],
        ])('checks CORS admission for %s', (origin, allowed) => {
            const req = { get: vi.fn().mockReturnValue(origin) } as Parameters<typeof isCorsAllowed>[0];
            expect(isCorsAllowed(req)).toBe(allowed);
        });

        it('returns empty string for disallowed redirect', () => {
            const req = { body: { redirectUri: 'https://evil.com' } } as any;
            expect(determineRedirectURI(req)).toBe('');
        });

        it('sets access control headers from origin', () => {
            const res = { set: vi.fn(), get: vi.fn() } as any;
            const req = { get: vi.fn().mockReturnValue('http://localhost:4200') } as any;
            setAccessControlHeadersOnResponse(req, res);
            expect(res.set).toHaveBeenCalledWith('Access-Control-Allow-Origin', 'http://localhost:4200');
        });
    });
});
