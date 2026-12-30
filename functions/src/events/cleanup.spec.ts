import functionsTest from 'firebase-functions-test';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';


// Use vi.hoisted to ensure mocks are initialized before vi.mock
const {
    adminFirestoreMock,
    adminStorageMock,
    deleteFilesMock,
    docGetMock,
    fileDeleteMock,
    fileGetMetadataMock,
    fileMock,
    getFilesMock,
    loggerErrorMock,
    loggerWarnMock,
    recursiveDeleteMock,
    runTransactionMock,
    transactionDeleteMock,
    transactionGetMock,
    transactionSetMock,
} = vi.hoisted(() => {
    const onDeleteMock = vi.fn((handler) => handler);
    const documentMock = vi.fn(() => ({ onDelete: onDeleteMock }));

    const recursiveDeleteMock = vi.fn().mockResolvedValue(undefined); // Keep for potential other use or safety

    const collectionMock = vi.fn((path) => ({
        path: path || 'mock/path',
        limit: vi.fn((maximum: number) => ({ path, maximum })),
        doc: vi.fn((id: string) => ({ path: `${path}/${id}` })),
        where: vi.fn((field: string, operator: string, value: unknown) => ({
            path: path || 'mock/path',
            filters: [{ field, operator, value }],
        })),
    }));

    const docGetMock = vi.fn().mockResolvedValue({ exists: false });

    const docMock = vi.fn((path) => ({
        path: path || 'mock/doc',
        get: docGetMock,
    }));

    const transactionGetMock = vi.fn();
    const transactionDeleteMock = vi.fn();
    const transactionSetMock = vi.fn();

    const runTransactionMock = vi.fn(async (handler: unknown) => (
        handler as (transaction: unknown) => Promise<unknown>
    )({
        get: transactionGetMock,
        delete: transactionDeleteMock,
        set: transactionSetMock,
    }));

    const firestoreMock = {
        collection: collectionMock,
        doc: docMock,
        recursiveDelete: recursiveDeleteMock,
        runTransaction: runTransactionMock,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any;

    const deleteFilesMock = vi.fn().mockResolvedValue(undefined);
    const fileDeleteMock = vi.fn().mockResolvedValue(undefined);

    const fileGetMetadataMock = vi.fn().mockResolvedValue([{
        generation: 'resolved-generation',
        timeCreated: '2025-01-01T00:00:00.000Z',
    }]);

    const fileMock = vi.fn().mockReturnValue({
        delete: fileDeleteMock,
        getMetadata: fileGetMetadataMock,
    });

    const getFilesMock = vi.fn().mockResolvedValue([[]]);

    const storageMock = {
        bucket: vi.fn((name?: string) => ({
            name: name || 'quantified-self-io',
            file: fileMock,
            getFiles: getFilesMock,
            deleteFiles: deleteFilesMock,
        })),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any;

    const loggerErrorMock = vi.fn();
    const loggerWarnMock = vi.fn();

    return {
        firestoreBuilderMock: { document: documentMock },
        adminFirestoreMock: firestoreMock,
        adminStorageMock: storageMock,
        recursiveDeleteMock,
        deleteFilesMock,
        docGetMock,
        fileDeleteMock,
        fileGetMetadataMock,
        fileMock,
        getFilesMock,
        loggerErrorMock,
        loggerWarnMock,
        runTransactionMock,
        transactionDeleteMock,
        transactionGetMock,
        transactionSetMock,
    };
});

// Mock firebase-functions v2
vi.mock('firebase-functions/v2/firestore', () => ({
    onDocumentDeleted: (_opts: unknown, handler: unknown) => handler,
}));

vi.mock('firebase-admin', () => ({
    firestore: () => adminFirestoreMock,
    storage: () => adminStorageMock,
    initializeApp: vi.fn(),
    credential: {
        cert: vi.fn(),
    },
}));

vi.mock('firebase-functions/logger', () => ({
    info: vi.fn(),
    warn: loggerWarnMock,
    error: loggerErrorMock,
}));

// Import the function AFTER mocking
import { cleanupEventFile } from './cleanup';

const testEnv = functionsTest();

// Mock console methods
global.console = { ...global.console, log: vi.fn(), error: vi.fn() };

describe('cleanupEventFile', () => {
    // helpers to access mocks in tests
    const mocks = {
        firestore: adminFirestoreMock,
        storage: adminStorageMock,
        recursiveDelete: recursiveDeleteMock,
        deleteFiles: deleteFilesMock,
        fileDelete: fileDeleteMock,
        fileGetMetadata: fileGetMetadataMock,
        file: fileMock,
        getFiles: getFilesMock,
        docGet: docGetMock,
        loggerError: loggerErrorMock,
        loggerWarn: loggerWarnMock,
        runTransaction: runTransactionMock,
        transactionDelete: transactionDeleteMock,
        transactionGet: transactionGetMock,
        transactionSet: transactionSetMock,
    };

    it('deletes private reflection leaves under the event-existence transaction fence', async () => {
        mocks.transactionGet.mockImplementation(async (ref: { path: string }) => {
            if (ref.path.endsWith('/workoutReflections')) return { docs: [{ ref: { path: ref.path + '/recording' } }] };

            if (ref.path.endsWith('/activities')) return { empty: true, size: 0, docs: [] };

            return { exists: false, docs: [] };
        });
        await (cleanupEventFile as unknown as (value: unknown) => Promise<void>)({
            params: { userId: 'testUser', eventId: 'testEvent' },
            data: { data: () => ({}) },
        });
        expect(mocks.transactionDelete).toHaveBeenCalledWith({ path: 'users/testUser/events/testEvent/workoutReflections/recording' });
    });

    it('bounds reflection deletion pages and stops if the recording is recreated between pages', async () => {
        let page = 0;
        mocks.transactionGet.mockImplementation(async (ref: { path: string; maximum?: number }) => {
            if (ref.path === 'users/testUser/events/testEvent') return { exists: page === 1 };

            if (ref.path.endsWith('/workoutReflections')) {
                expect(ref.maximum).toBe(200); page++;

                return { docs: Array.from({ length: 200 }, (_, index) => ({ ref: { path: `${ref.path}/activity_${index}` } })) };
            }

            if (ref.path.endsWith('/activities')) return { empty: true, size: 0, docs: [] };

            return { exists: false, docs: [] };
        });
        await (cleanupEventFile as unknown as (value: unknown) => Promise<void>)({
            params: { userId: 'testUser', eventId: 'testEvent' }, data: { data: () => ({}) },
        });
        expect(page).toBe(1);
        expect(mocks.transactionDelete.mock.calls.filter(([ref]) => ref.path.includes('/workoutReflections/'))).toHaveLength(200);
        expect(mocks.docGet).not.toHaveBeenCalled();
    });

    beforeEach(() => {
        // Reset mocks if needed, but since they are hoisted consts, verify they are cleared
        vi.clearAllMocks();
        mocks.docGet.mockReset();
        mocks.transactionGet.mockReset();
        mocks.runTransaction.mockReset();
        mocks.fileDelete.mockReset();
        mocks.fileGetMetadata.mockReset();
        mocks.getFiles.mockReset();
        mocks.docGet.mockResolvedValue({ exists: false });
        mocks.fileDelete.mockResolvedValue(undefined);
        mocks.fileGetMetadata.mockResolvedValue([{
            generation: 'resolved-generation',
            timeCreated: '2025-01-01T00:00:00.000Z',
        }]);
        mocks.getFiles.mockResolvedValue([[]]);
        mocks.transactionGet.mockImplementation(async (refOrQuery: { path?: string }) => {
            if (refOrQuery.path === 'users/testUser/events/testEvent') {
                return { exists: false };
            }

            if (refOrQuery.path === 'users/testUser/activities') {
                return { empty: true, size: 0, docs: [] };
            }

            if (refOrQuery.path === 'users/testUser/events/testEvent/metaData') {
                return { empty: true, size: 0, docs: [] };
            }

            return { exists: false };
        });
        mocks.runTransaction.mockImplementation(async (handler: unknown) => (
            handler as (transaction: unknown) => Promise<unknown>
        )({
            get: mocks.transactionGet,
            delete: mocks.transactionDelete,
            set: mocks.transactionSet,
        }));
    });

    afterEach(() => {
        vi.clearAllMocks();
        testEnv.cleanup();
    });

    it('should delete activities and generation-pinned source files', async () => {
        // Since we mocked the builder to just return the handler, cleanupEventFile IS the handler
        const wrapped = cleanupEventFile as unknown as (event: unknown) => Promise<void>;

        const snap = testEnv.firestore.makeDocumentSnapshot({
            originalFile: {
                path: 'users/testUser/events/testEvent/original.fit',
                bucket: 'quantified-self-io',
                generation: '12345',
            }
        }, 'users/testUser/events/testEvent');

        const event = {
            data: snap,
            params: {
                userId: 'testUser',
                eventId: 'testEvent',
            },
        };

        // Mock snapshot for flat activities
        const mockDocs = [{ ref: 'docRef1' }, { ref: 'docRef2' }];
        mocks.transactionGet.mockImplementation(async (refOrQuery: { path?: string }) => {
            if (refOrQuery.path === 'users/testUser/events/testEvent') {
                return { exists: false };
            }

            if (refOrQuery.path === 'users/testUser/activities') {
                return {
                    empty: false,
                    size: 2,
                    docs: mockDocs.map(doc => ({ ref: doc.ref, updateTime: { toMillis: () => 0 } })) // Ensure docs have a ref property
                };
            }

            if (refOrQuery.path === 'users/testUser/events/testEvent/metaData') {
                return { empty: true, size: 0, docs: [] };
            }

            return { exists: false };
        });

        await wrapped(event);

        // Check flat activity delete
        expect(mocks.firestore.collection).toHaveBeenCalledWith('users/testUser/activities');
        expect(mocks.runTransaction).toHaveBeenCalledTimes(3);
        expect(mocks.transactionGet.mock.calls[0][0]).toMatchObject({
            path: 'users/testUser/events/testEvent',
        });
        expect(mocks.transactionGet.mock.calls[1][0]).toMatchObject({
            path: 'users/testUser/activities',
            filters: [{ field: 'eventID', operator: '==', value: 'testEvent' }],
        });

        // Two activities and the FIT/Suunto/COROS/Wahoo fixed private evidence leaves.
        expect(mocks.transactionDelete).toHaveBeenCalledTimes(6);
        expect(mocks.transactionDelete).toHaveBeenCalledWith('docRef1');
        expect(mocks.transactionDelete).toHaveBeenCalledWith('docRef2');

        expect(mocks.recursiveDelete).not.toHaveBeenCalled();
        expect(mocks.deleteFiles).not.toHaveBeenCalled();
        expect(mocks.fileGetMetadata).not.toHaveBeenCalled();
        expect(mocks.file).toHaveBeenCalledWith('users/testUser/events/testEvent/original.fit');
        expect(mocks.fileDelete).toHaveBeenCalledWith({
            ignoreNotFound: true,
            ifGenerationMatch: '12345',
        });
    });

    it.each(['users/testUser/events/testEvent/original.fit', 'users/testUser/private-workouts/testEvent/sources/digest/original.tcx'])(
      'should prefer the stored generation over duplicate legacy metadata for %s', async path => {
        const wrapped = cleanupEventFile as unknown as (event: unknown) => Promise<void>;

        const snap = testEnv.firestore.makeDocumentSnapshot({
            originalFiles: [{
                path,
                bucket: 'quantified-self-io',
                generation: '12345',
            }],
            originalFile: {
                path,
                bucket: 'quantified-self-io',
            },
        }, 'users/testUser/events/testEvent');

        const event = {
            data: snap,
            params: {
                userId: 'testUser',
                eventId: 'testEvent',
            },
        };

        await wrapped(event);

        expect(mocks.fileGetMetadata).not.toHaveBeenCalled();
        expect(mocks.fileDelete).toHaveBeenCalledTimes(1);
        expect(mocks.fileDelete).toHaveBeenCalledWith({
            ignoreNotFound: true,
            ifGenerationMatch: '12345',
        });
    });

    it('should delete stale unreferenced source files listed under the deleted event prefix', async () => {
        const wrapped = cleanupEventFile as unknown as (event: unknown) => Promise<void>;

        const snap = testEnv.firestore.makeDocumentSnapshot({
            originalFiles: [{
                path: 'users/testUser/events/testEvent/original.fit.gz',
                bucket: 'quantified-self-io',
                generation: 'current-generation',
            }],
        }, 'users/testUser/events/testEvent');

        const event = {
            data: snap,
            time: '2025-01-02T00:00:00.000Z',
            params: {
                userId: 'testUser',
                eventId: 'testEvent',
            },
        };

        mocks.getFiles.mockResolvedValueOnce([[
            {
                name: `users/testUser/events/testEvent/sources/${'a'.repeat(64)}/original.fit`,
                metadata: {
                    generation: 'stale-generation',
                    timeCreated: '2025-01-01T00:00:00.000Z',
                },
            },
            {
                name: 'users/testUser/events/testEvent/original.fit.gz',
                metadata: {
                    generation: 'current-generation',
                    timeCreated: '2025-01-01T00:00:00.000Z',
                },
            },
        ]]);

        await wrapped(event);

        expect(mocks.deleteFiles).not.toHaveBeenCalled();
        expect(mocks.getFiles).toHaveBeenCalledWith({
            prefix: 'users/testUser/events/testEvent/',
        });
        expect(mocks.file).toHaveBeenCalledWith('users/testUser/events/testEvent/original.fit.gz');
        expect(mocks.file).toHaveBeenCalledWith(`users/testUser/events/testEvent/sources/${'a'.repeat(64)}/original.fit`);
        expect(mocks.fileDelete).toHaveBeenCalledWith({
            ignoreNotFound: true,
            ifGenerationMatch: 'current-generation',
        });
        expect(mocks.fileDelete).toHaveBeenCalledWith({
            ignoreNotFound: true,
            ifGenerationMatch: 'stale-generation',
        });
        expect(mocks.fileGetMetadata).not.toHaveBeenCalled();
    });

    it('should skip unreferenced source files listed under the event prefix when they were created after deletion', async () => {
        const wrapped = cleanupEventFile as unknown as (event: unknown) => Promise<void>;

        const snap = testEnv.firestore.makeDocumentSnapshot({}, 'users/testUser/events/testEvent');

        const event = {
            data: snap,
            time: '2025-01-02T00:00:00.000Z',
            params: {
                userId: 'testUser',
                eventId: 'testEvent',
            },
        };

        mocks.getFiles.mockResolvedValueOnce([[
            {
                name: 'users/testUser/events/testEvent/original.fit',
                metadata: {
                    generation: 'new-generation',
                    timeCreated: '2025-01-03T00:00:00.000Z',
                },
            },
        ]]);

        await wrapped(event);

        expect(mocks.file).toHaveBeenCalledWith('users/testUser/events/testEvent/original.fit');
        expect(mocks.fileDelete).not.toHaveBeenCalled();
        expect(mocks.fileGetMetadata).not.toHaveBeenCalled();
        expect(mocks.loggerWarn).toHaveBeenCalledWith(
            expect.stringContaining('current object was created at or after the deleted event boundary'),
            expect.objectContaining({
                userId: 'testUser',
                eventId: 'testEvent',
                path: 'users/testUser/events/testEvent/original.fit',
            }),
        );
    });

    it('should skip source file cleanup when originalFile metadata is missing', async () => {
        const wrapped = cleanupEventFile as unknown as (event: unknown) => Promise<void>;

        // NO data in snapshot
        const snap = testEnv.firestore.makeDocumentSnapshot({}, 'users/testUser/events/testEvent');

        const event = {
            data: snap,
            params: {
                userId: 'testUser',
                eventId: 'testEvent',
            },
        };

        await wrapped(event);

        // Check flat activity delete query called
        expect(mocks.firestore.collection).toHaveBeenCalledWith('users/testUser/activities');
        expect(mocks.transactionDelete).toHaveBeenCalledWith(expect.objectContaining({ path: 'users/testUser/events/testEvent/trainingCompletionEvidence/fit' }));
        expect(mocks.transactionDelete).toHaveBeenCalledWith(expect.objectContaining({ path: 'users/testUser/events/testEvent/trainingCompletionEvidence/suunto' }));
        expect(mocks.transactionDelete).toHaveBeenCalledWith(expect.objectContaining({ path: 'users/testUser/events/testEvent/trainingCompletionEvidence/coros' }));
        expect(mocks.transactionDelete).toHaveBeenCalledWith(expect.objectContaining({ path: 'users/testUser/events/testEvent/trainingCompletionEvidence/wahoo' }));
        expect(mocks.deleteFiles).not.toHaveBeenCalled();
        expect(mocks.fileDelete).not.toHaveBeenCalled();
    });

    it('should delete metaData leaf documents inside an event-absence transaction', async () => {
        const wrapped = cleanupEventFile as unknown as (event: unknown) => Promise<void>;
        const snap = testEnv.firestore.makeDocumentSnapshot({}, 'users/testUser/events/testEvent');

        const event = {
            time: '2026-01-01T10:00:00.000Z',
            data: snap,
            params: { userId: 'testUser', eventId: 'testEvent' },
        };

        mocks.transactionGet.mockImplementation(async (refOrQuery: { path?: string }) => {
            if (refOrQuery.path === 'users/testUser/events/testEvent') {
                return { exists: false };
            }

            if (refOrQuery.path === 'users/testUser/activities') {
                return { empty: true, size: 0, docs: [] };
            }

            if (refOrQuery.path === 'users/testUser/events/testEvent/metaData') {
                return {
                    empty: false,
                    size: 2,
                    docs: [{ ref: 'metadataRef1', updateTime: { toMillis: () => 0 } },
                        { ref: 'metadataRef2', updateTime: { toMillis: () => 0 } }],
                };
            }

            return { exists: false };
        });

        await wrapped(event);

        expect(mocks.recursiveDelete).not.toHaveBeenCalled();
        expect(mocks.transactionDelete).toHaveBeenCalledTimes(6);
        expect(mocks.transactionDelete).toHaveBeenCalledWith('metadataRef1');
        expect(mocks.transactionDelete).toHaveBeenCalledWith('metadataRef2');
    });

    it.each(['activities', 'metaData'])('preserves a new import’s %s while its parent is still missing', async phase => {
        const deletedAt = Date.parse('2026-01-01T10:00:00.000Z');
        const old = { ref: { path: `users/testUser/${phase}/old` }, updateTime: { toMillis: () => deletedAt - 1000 } };

        const fresh = { ref: { path: `users/testUser/${phase}/new` }, updateTime: { toMillis: () => deletedAt + 1 },
            data: () => ({ sourceWritePending: true, sourceWriteId: 'new-import' }) };

        const records = new Map([[old.ref.path, old], [fresh.ref.path, fresh]]);
        mocks.transactionDelete.mockImplementation((ref: { path: string }) => records.delete(ref.path));
        mocks.transactionGet.mockImplementation(async (ref: { path: string }) => {
            if (ref.path.endsWith('/' + phase)) return { empty: false, size: 2, docs: [old, fresh] };

            return { exists: false, empty: true, size: 0, docs: [] };
        });

        await (cleanupEventFile as unknown as (value: unknown) => Promise<void>)({
            time: '2026-01-01T10:00:00.000Z',
            params: { userId: 'testUser', eventId: 'testEvent' },
            data: { data: () => ({ originalFile: { path: 'users/testUser/events/testEvent/original.fit',
                bucket: 'test', generation: 'old-generation' } }) },
        });

        expect(records.size).toBe(2);
        expect(mocks.transactionDelete).not.toHaveBeenCalled();
        expect(mocks.fileDelete).not.toHaveBeenCalled();
        expect(mocks.loggerWarn).toHaveBeenCalledWith(expect.stringContaining('stale_delete_trigger_skipped'),
            expect.objectContaining({ phase: phase === 'activities' ? 'activity_transaction' : 'metadata_transaction' }));
    });

    it('still cleans an old pending import using deletion time rather than the parent’s last write', async () => {
        const deletedAt = Date.parse('2026-01-01T10:00:00.000Z');
        mocks.transactionGet.mockImplementation(async (ref: { path: string }) => {
            if (ref.path.endsWith('/metaData')) return { size: 1, docs: [{ ref: 'old-pending-load',
                updateTime: { toMillis: () => deletedAt - 1 },
                data: () => ({ sourceWritePending: true, sourceWriteId: 'abandoned-import' }) }] };

            return { exists: false, empty: true, size: 0, docs: [] };
        });
        await (cleanupEventFile as unknown as (value: unknown) => Promise<void>)({
            time: '2026-01-01T10:00:00.000Z',
            params: { userId: 'testUser', eventId: 'testEvent' },
            data: { data: () => ({}), updateTime: { toMillis: () => deletedAt - 1000 } },
        });
        expect(mocks.transactionDelete).toHaveBeenCalledWith('old-pending-load');
        expect(mocks.loggerWarn).not.toHaveBeenCalled();
    });

    it.each([
        { updatedAt: 1000, deletedAt: 1000 },
        { updatedAt: null, deletedAt: 1000 },
        { updatedAt: 1000, deletedAt: null },
    ])('preserves ambiguous child versions: %j', async ({ updatedAt, deletedAt }) => {
        mocks.transactionGet.mockImplementation(async (ref: { path: string }) => {
            if (ref.path.endsWith('/metaData')) return { size: 1, docs: [{ ref: 'trainingLoad',
                ...(updatedAt === null ? {} : { updateTime: { toMillis: () => updatedAt } }) }] };

            return { exists: false, empty: true, size: 0, docs: [] };
        });
        await (cleanupEventFile as unknown as (value: unknown) => Promise<void>)({
            ...(deletedAt === null ? {} : { time: new Date(deletedAt).toISOString() }),
            params: { userId: 'testUser', eventId: 'testEvent' }, data: { data: () => ({}) },
        });
        expect(mocks.transactionDelete).not.toHaveBeenCalled();
        expect(mocks.fileDelete).not.toHaveBeenCalled();
    });

    it.each([
        { provider: 'suunto', retiredOnly: false, status: 'completed', nextStatus: 'pending', attempt: null },
        { provider: 'suunto', retiredOnly: true, status: 'completed', nextStatus: 'pending', attempt: null },
        { provider: 'coros', retiredOnly: false, status: 'needs_attention', nextStatus: 'needs_attention', attempt: { id: 'blocked' } },
    ])('cleans up $provider completion links while retaining delivery state $nextStatus', async ({ provider, retiredOnly, status, nextStatus, attempt }) => {
        const wrapped = cleanupEventFile as unknown as (event: unknown) => Promise<void>;
        const snap = testEnv.firestore.makeDocumentSnapshot({}, 'users/testUser/events/testEvent');
        const event = { data: snap, params: { userId: 'testUser', eventId: 'testEvent' } };
        mocks.transactionGet.mockImplementation(async (refOrQuery: { path?: string }) => {
            if (refOrQuery.path === 'users/testUser/events/testEvent') return { exists: false };

            if (refOrQuery.path === 'users/testUser/activities') return { empty: true, size: 0, docs: [] };

            if (refOrQuery.path === 'users/testUser/events/testEvent/metaData') return { empty: true, size: 0, docs: [] };

            if (refOrQuery.path === 'users/testUser/trainingWorkoutCompletions') {
                return { empty: false, size: 1, docs: [{ ref: 'completionRef' }] };
            }

            if (refOrQuery.path === 'users/testUser/trainingActivityCompletionLinks') {
                return { empty: false, size: 1, docs: [{ id: 'reverse-link', ref: 'reverseLinkRef', data: () => ({
                    schemaVersion: 1, deliveryId: 'delivery', eventId: 'testEvent', workoutId: 'workout',
                }) }] };
            }

            if (refOrQuery.path === 'users/testUser/trainingDeliveryLedger/delivery') {
                return { exists: true, ref: { path: refOrQuery.path }, data: () => ({
                    schemaVersion: 1, id: 'delivery', workoutId: 'workout', planId: 'plan', provider,
                    destinationKey: 'destination', desiredGeneration: 1, connectionEpoch: 0, settingsRevision: 1,
                    desiredDigest: 'digest', desired: 'preserve', status, timeZone: 'Europe/Helsinki',
                    issues: [], approvalDigest: null, actual: retiredOnly ? null : {
                        ids: provider === 'suunto' ? { externalId: 'guide' } : { workout: 'copy' }, localDate: '2026-09-17', completed: true,
                    },
                    ...(retiredOnly ? { suuntoRetiredGuides: [{ ids: { externalId: 'old-guide' }, localDate: '2026-09-17', completed: false }] } : {}),
                    acceptedDigest: 'digest', contentDigest: 'content', acceptedContentDigest: 'content', attempt,
                    lease: null, retries: 0, retryAtMs: 0, blockedConnectionGeneration: null, lastAttemptAtMs: null,
                    lastAcceptedAtMs: 1, updatedAtMs: 1, completionLinkId: 'reverse-link',
                }) };
            }

            return { empty: true, size: 0, docs: [] };
        });

        await wrapped(event);

        expect(mocks.transactionDelete).toHaveBeenCalledWith('completionRef');
        expect(mocks.transactionDelete).toHaveBeenCalledWith('reverseLinkRef');
        expect(mocks.transactionSet).toHaveBeenCalledWith(
            expect.objectContaining({ path: 'users/testUser/trainingDeliveryLedger/delivery' }),
            expect.objectContaining({ status: nextStatus, desired: 'preserve', desiredGeneration: 2, attempt, completionLinkId: null,
                actual: retiredOnly ? null : expect.objectContaining({ completed: false }) }),
        );
        expect(mocks.transactionSet).toHaveBeenCalledWith(
            expect.objectContaining({ path: expect.stringMatching(/^trainingDeliveryQueue\/reconcile_/) }),
            expect.objectContaining({ uid: 'testUser', kind: 'reconcile', dueAtMs: 0 }),
            { merge: true },
        );
    });

    it('should not recreate delivery work while account deletion owns cleanup', async () => {
        const wrapped = cleanupEventFile as unknown as (event: unknown) => Promise<void>;
        const snap = testEnv.firestore.makeDocumentSnapshot({}, 'users/testUser/events/testEvent');
        const event = { data: snap, params: { userId: 'testUser', eventId: 'testEvent' } };
        mocks.transactionGet.mockImplementation(async (refOrQuery: { path?: string }) => {
            if (refOrQuery.path === 'users/testUser/events/testEvent') return { exists: false };

            if (refOrQuery.path === 'users/testUser/activities') return { empty: true, size: 0, docs: [] };

            if (refOrQuery.path === 'users/testUser/events/testEvent/metaData') return { empty: true, size: 0, docs: [] };

            if (refOrQuery.path === 'userDeletionTombstones/testUser') return { exists: true };

            if (refOrQuery.path === 'users/testUser/trainingWorkoutCompletions') {
                return { empty: false, size: 1, docs: [{ ref: 'completionRef' }] };
            }

            if (refOrQuery.path === 'users/testUser/trainingActivityCompletionLinks') {
                return { empty: false, size: 1, docs: [{ id: 'reverse-link', ref: 'reverseLinkRef', data: () => ({
                    schemaVersion: 1, deliveryId: 'delivery', eventId: 'testEvent', workoutId: 'workout',
                }) }] };
            }

            if (refOrQuery.path === 'users/testUser/trainingDeliveryLedger/delivery') {
                return { exists: true, ref: { path: refOrQuery.path }, data: () => ({
                    schemaVersion: 1, id: 'delivery', provider: 'suunto', workoutId: 'workout', completionLinkId: 'reverse-link',
                    desiredGeneration: 1, actual: { ids: {}, localDate: '2026-09-17', completed: true },
                }) };
            }

            return { empty: true, size: 0, docs: [] };
        });

        await wrapped(event);

        expect(mocks.transactionDelete).toHaveBeenCalledWith('completionRef');
        expect(mocks.transactionSet).not.toHaveBeenCalledWith(
            expect.objectContaining({ path: expect.stringMatching(/^trainingDeliveryQueue\//) }),
            expect.anything(),
            expect.anything(),
        );
    });

    it('should skip destructive cleanup when a deleted event has been recreated inside the activity transaction', async () => {
        const wrapped = cleanupEventFile as unknown as (event: unknown) => Promise<void>;
        const snap = testEnv.firestore.makeDocumentSnapshot({}, 'users/testUser/events/testEvent');

        const event = {
            data: snap,
            params: { userId: 'testUser', eventId: 'testEvent' },
        };

        mocks.transactionGet.mockImplementation(async (refOrQuery: { path?: string }) => {
            if (refOrQuery.path === 'users/testUser/events/testEvent') {
                return { exists: true };
            }

            return { empty: true, size: 0, docs: [] };
        });

        await wrapped(event);

        expect(mocks.firestore.doc).toHaveBeenCalledWith('users/testUser/events/testEvent');
        expect(mocks.transactionGet).toHaveBeenCalledTimes(1);
        expect(mocks.transactionDelete).not.toHaveBeenCalled();
        expect(mocks.recursiveDelete).not.toHaveBeenCalled();
        expect(mocks.deleteFiles).not.toHaveBeenCalled();
        expect(mocks.fileDelete).not.toHaveBeenCalled();
        expect(mocks.loggerWarn).toHaveBeenCalledWith(
            expect.stringContaining('stale_delete_trigger_skipped'),
            expect.objectContaining({
                userId: 'testUser',
                eventId: 'testEvent',
                phase: 'activity_transaction',
            }),
        );
    });

    it('should skip metadata and storage cleanup when an event is recreated inside the metadata transaction', async () => {
        const wrapped = cleanupEventFile as unknown as (event: unknown) => Promise<void>;

        const snap = testEnv.firestore.makeDocumentSnapshot({
            originalFile: {
                path: 'users/testUser/events/testEvent/original.fit',
                generation: '12345',
            },
        }, 'users/testUser/events/testEvent');

        const event = {
            data: snap,
            params: { userId: 'testUser', eventId: 'testEvent' },
        };

        mocks.transactionGet
            .mockResolvedValueOnce({ exists: false })
            .mockResolvedValueOnce({ empty: true, size: 0, docs: [] })
            .mockResolvedValueOnce({ exists: true });

        await wrapped(event);

        expect(mocks.transactionDelete).not.toHaveBeenCalled();
        expect(mocks.recursiveDelete).not.toHaveBeenCalled();
        expect(mocks.deleteFiles).not.toHaveBeenCalled();
        expect(mocks.fileDelete).not.toHaveBeenCalled();
        expect(mocks.loggerWarn).toHaveBeenCalledWith(
            expect.stringContaining('stale_delete_trigger_skipped'),
            expect.objectContaining({
                userId: 'testUser',
                eventId: 'testEvent',
                phase: 'metadata_transaction',
            }),
        );
    });

    it('should skip storage cleanup when a deleted event is recreated after metadata cleanup', async () => {
        const wrapped = cleanupEventFile as unknown as (event: unknown) => Promise<void>;
        const snap = testEnv.firestore.makeDocumentSnapshot({}, 'users/testUser/events/testEvent');

        const event = {
            data: snap,
            params: { userId: 'testUser', eventId: 'testEvent' },
        };

        mocks.docGet.mockResolvedValueOnce({ exists: true });

        await wrapped(event);

        expect(mocks.transactionDelete).toHaveBeenCalledWith(expect.objectContaining({ path: 'users/testUser/events/testEvent/trainingCompletionEvidence/fit' }));
        expect(mocks.transactionDelete).toHaveBeenCalledWith(expect.objectContaining({ path: 'users/testUser/events/testEvent/trainingCompletionEvidence/suunto' }));
        expect(mocks.transactionDelete).toHaveBeenCalledWith(expect.objectContaining({ path: 'users/testUser/events/testEvent/trainingCompletionEvidence/coros' }));
        expect(mocks.transactionDelete).toHaveBeenCalledWith(expect.objectContaining({ path: 'users/testUser/events/testEvent/trainingCompletionEvidence/wahoo' }));
        expect(mocks.recursiveDelete).not.toHaveBeenCalled();
        expect(mocks.deleteFiles).not.toHaveBeenCalled();
        expect(mocks.fileDelete).not.toHaveBeenCalled();
        expect(mocks.loggerWarn).toHaveBeenCalledWith(
            expect.stringContaining('stale_delete_trigger_skipped'),
            expect.objectContaining({
                userId: 'testUser',
                eventId: 'testEvent',
                phase: 'before_storage_cleanup',
            }),
        );
    });

    it('should fail the invocation when the storage cleanup guard cannot verify event absence', async () => {
        const wrapped = cleanupEventFile as unknown as (event: unknown) => Promise<void>;

        const snap = testEnv.firestore.makeDocumentSnapshot({
            originalFile: {
                path: 'users/testUser/events/testEvent/original.fit',
                bucket: 'quantified-self-io',
                generation: '12345',
            },
        }, 'users/testUser/events/testEvent');

        const event = {
            data: snap,
            params: { userId: 'testUser', eventId: 'testEvent' },
        };

        const guardError = new Error('firestore unavailable before storage cleanup');
        mocks.docGet.mockRejectedValueOnce(guardError);

        await expect(wrapped(event)).rejects.toThrow('Event cleanup failed for testEvent: storage_guard.');

        expect(mocks.fileDelete).not.toHaveBeenCalled();
        expect(mocks.loggerError).toHaveBeenCalledWith(
            expect.stringContaining('stale_delete_guard_failed'),
            expect.objectContaining({
                userId: 'testUser',
                eventId: 'testEvent',
                phase: 'before_storage_cleanup',
                error: guardError,
            }),
        );
    });

    it('should fail the invocation when the activity cleanup transaction cannot verify event absence', async () => {
        const wrapped = cleanupEventFile as unknown as (event: unknown) => Promise<void>;
        const snap = testEnv.firestore.makeDocumentSnapshot({}, 'users/testUser/events/testEvent');

        const event = {
            data: snap,
            params: { userId: 'testUser', eventId: 'testEvent' },
        };

        const readError = new Error('firestore unavailable');
        mocks.transactionGet.mockRejectedValue(readError);

        await expect(wrapped(event)).rejects.toThrow('Event cleanup failed for testEvent: activities, metadata.');

        expect(mocks.runTransaction).toHaveBeenCalledTimes(2);
        expect(mocks.transactionDelete).not.toHaveBeenCalled();
        expect(mocks.recursiveDelete).not.toHaveBeenCalled();
        expect(mocks.deleteFiles).not.toHaveBeenCalled();
        expect(mocks.fileDelete).not.toHaveBeenCalled();
        expect(mocks.loggerError).toHaveBeenCalledWith(
            expect.stringContaining('Failed to delete linked activities'),
            readError,
        );
    });

    it('should continue source file cleanup and fail the invocation when activity cleanup fails', async () => {
        const wrapped = cleanupEventFile as unknown as (event: unknown) => Promise<void>;

        const snap = testEnv.firestore.makeDocumentSnapshot({
            originalFile: {
                path: 'users/testUser/events/testEvent/original.fit',
                bucket: 'quantified-self-io',
                generation: '12345',
            },
        }, 'users/testUser/events/testEvent');

        const event = {
            data: snap,
            params: { userId: 'testUser', eventId: 'testEvent' },
        };

        const activityCleanupError = new Error('activity query unavailable');
        mocks.transactionGet.mockImplementation(async (refOrQuery: { path?: string }) => {
            if (refOrQuery.path === 'users/testUser/events/testEvent') {
                return { exists: false };
            }

            if (refOrQuery.path === 'users/testUser/activities') {
                throw activityCleanupError;
            }

            if (refOrQuery.path === 'users/testUser/events/testEvent/metaData') {
                return { empty: true, size: 0, docs: [] };
            }

            return { exists: false };
        });

        await expect(wrapped(event)).rejects.toThrow('Event cleanup failed for testEvent: activities.');

        expect(mocks.runTransaction).toHaveBeenCalledTimes(3);
        expect(mocks.fileDelete).toHaveBeenCalledWith({
            ignoreNotFound: true,
            ifGenerationMatch: '12345',
        });
        expect(mocks.loggerError).toHaveBeenCalledWith(
            expect.stringContaining('Failed to delete linked activities'),
            activityCleanupError,
        );
    });

    it('should delete legacy source files by resolving the current storage generation', async () => {
        const wrapped = cleanupEventFile as unknown as (event: unknown) => Promise<void>;

        const snap = testEnv.firestore.makeDocumentSnapshot({
            originalFile: {
                path: 'users/testUser/events/testEvent/original.fit',
                bucket: 'quantified-self-io',
            },
        }, 'users/testUser/events/testEvent');

        Object.defineProperty(snap, 'updateTime', {
            value: { toMillis: () => Date.parse('2025-01-02T00:00:00.000Z') },
            configurable: true,
        });

        const event = {
            data: snap,
            params: { userId: 'testUser', eventId: 'testEvent' },
        };

        await wrapped(event);

        expect(mocks.deleteFiles).not.toHaveBeenCalled();
        expect(mocks.fileGetMetadata).toHaveBeenCalledTimes(1);
        expect(mocks.fileDelete).toHaveBeenCalledWith({
            ignoreNotFound: true,
            ifGenerationMatch: 'resolved-generation',
        });
        expect(mocks.docGet).toHaveBeenCalledTimes(2);
    });

    it('should use the delete event timestamp when resolving legacy source file generation', async () => {
        const wrapped = cleanupEventFile as unknown as (event: unknown) => Promise<void>;

        const snap = testEnv.firestore.makeDocumentSnapshot({
            originalFile: {
                path: 'users/testUser/events/testEvent/original.fit',
                bucket: 'quantified-self-io',
            },
        }, 'users/testUser/events/testEvent');

        const event = {
            data: snap,
            time: '2025-01-02T00:00:00.000Z',
            params: { userId: 'testUser', eventId: 'testEvent' },
        };

        await wrapped(event);

        expect(mocks.fileGetMetadata).toHaveBeenCalledTimes(1);
        expect(mocks.fileDelete).toHaveBeenCalledWith({
            ignoreNotFound: true,
            ifGenerationMatch: 'resolved-generation',
        });
    });

    it('should skip legacy source file delete when the event is recreated after generation resolution', async () => {
        const wrapped = cleanupEventFile as unknown as (event: unknown) => Promise<void>;

        const snap = testEnv.firestore.makeDocumentSnapshot({
            originalFile: {
                path: 'users/testUser/events/testEvent/original.fit',
                bucket: 'quantified-self-io',
            },
        }, 'users/testUser/events/testEvent');

        Object.defineProperty(snap, 'updateTime', {
            value: { toMillis: () => Date.parse('2025-01-02T00:00:00.000Z') },
            configurable: true,
        });

        const event = {
            data: snap,
            params: { userId: 'testUser', eventId: 'testEvent' },
        };

        mocks.docGet
            .mockResolvedValueOnce({ exists: false })
            .mockResolvedValueOnce({ exists: true });

        await wrapped(event);

        expect(mocks.fileGetMetadata).toHaveBeenCalledTimes(1);
        expect(mocks.fileDelete).not.toHaveBeenCalled();
        expect(mocks.loggerWarn).toHaveBeenCalledWith(
            expect.stringContaining('stale_delete_trigger_skipped'),
            expect.objectContaining({
                userId: 'testUser',
                eventId: 'testEvent',
                phase: 'before_unpinned_storage_delete',
            }),
        );
    });

    it('should skip legacy source files when the current object was created after the delete boundary', async () => {
        const wrapped = cleanupEventFile as unknown as (event: unknown) => Promise<void>;

        const snap = testEnv.firestore.makeDocumentSnapshot({
            originalFile: {
                path: 'users/testUser/events/testEvent/original.fit',
                bucket: 'quantified-self-io',
            },
        }, 'users/testUser/events/testEvent');

        Object.defineProperty(snap, 'updateTime', {
            value: { toMillis: () => Date.parse('2025-01-02T00:00:00.000Z') },
            configurable: true,
        });

        const event = {
            data: snap,
            params: { userId: 'testUser', eventId: 'testEvent' },
        };

        mocks.fileGetMetadata.mockResolvedValueOnce([{
            generation: 'new-generation',
            timeCreated: '2025-01-03T00:00:00.000Z',
        }]);

        await wrapped(event);

        expect(mocks.fileGetMetadata).toHaveBeenCalledTimes(1);
        expect(mocks.fileDelete).not.toHaveBeenCalled();
        expect(mocks.loggerWarn).toHaveBeenCalledWith(
            expect.stringContaining('current object was created at or after the deleted event boundary'),
            expect.objectContaining({
                userId: 'testUser',
                eventId: 'testEvent',
                path: 'users/testUser/events/testEvent/original.fit',
            }),
        );
    });

    it('should skip legacy source files when current storage metadata has no creation time', async () => {
        const wrapped = cleanupEventFile as unknown as (event: unknown) => Promise<void>;

        const snap = testEnv.firestore.makeDocumentSnapshot({
            originalFile: {
                path: 'users/testUser/events/testEvent/original.fit',
                bucket: 'quantified-self-io',
            },
        }, 'users/testUser/events/testEvent');

        Object.defineProperty(snap, 'updateTime', {
            value: { toMillis: () => Date.parse('2025-01-02T00:00:00.000Z') },
            configurable: true,
        });

        const event = {
            data: snap,
            params: { userId: 'testUser', eventId: 'testEvent' },
        };

        mocks.fileGetMetadata.mockResolvedValueOnce([{ generation: 'resolved-generation' }]);

        await wrapped(event);

        expect(mocks.fileGetMetadata).toHaveBeenCalledTimes(1);
        expect(mocks.fileDelete).not.toHaveBeenCalled();
        expect(mocks.loggerWarn).toHaveBeenCalledWith(
            expect.stringContaining('current storage metadata has no creation time'),
            expect.objectContaining({
                userId: 'testUser',
                eventId: 'testEvent',
                path: 'users/testUser/events/testEvent/original.fit',
            }),
        );
    });

    it('should not fail cleanup when a source file generation precondition no longer matches', async () => {
        const wrapped = cleanupEventFile as unknown as (event: unknown) => Promise<void>;

        const snap = testEnv.firestore.makeDocumentSnapshot({
            originalFile: {
                path: 'users/testUser/events/testEvent/original.fit',
                bucket: 'quantified-self-io',
                generation: '12345',
            },
        }, 'users/testUser/events/testEvent');

        const event = {
            data: snap,
            params: { userId: 'testUser', eventId: 'testEvent' },
        };

        mocks.fileDelete.mockRejectedValueOnce(Object.assign(new Error('precondition failed'), { code: 412 }));

        await wrapped(event);

        expect(mocks.fileDelete).toHaveBeenCalledWith({
            ignoreNotFound: true,
            ifGenerationMatch: '12345',
        });
        expect(mocks.loggerWarn).toHaveBeenCalledWith(
            expect.stringContaining('Source file generation no longer matches'),
            expect.objectContaining({
                userId: 'testUser',
                eventId: 'testEvent',
                path: 'users/testUser/events/testEvent/original.fit',
                generation: '12345',
            }),
        );
    });
});
