import { beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => {
    const parseUIDAllowlist = vi.fn((input?: string) => {
        if (!input) return null;
        const values = input.split(',').map(v => v.trim()).filter(Boolean);

        return values.length ? new Set(values) : null;
    });

    const parseUidAndEventIdFromEventPath = vi.fn((path: string) => {
        const parts = path.split('/');

        if (parts.length !== 4 || parts[0] !== 'users' || parts[2] !== 'events') {
            return null;
        }

        return { uid: parts[1], eventId: parts[3] };
    });

    const sportsLibVersionToCode = vi.fn((version: string) => {
        if (version === '0.0.0') return 0;

        if (version === '9.0.0') return 9_000_000;

        if (version === '9.1.4') return 9_001_004;
        throw new Error(`Invalid sports-lib version "${version}"`);
    });

    const runtimeDefaults = {
        enabled: false,
        scanLimit: 200,
        enqueueLimit: 100,
        uidAllowlist: null as string[] | null,
    };

    const userEventsByUID = new Map<string, any[]>();
    const globalEventDocs: any[] = [];
    const adminApps: any[] = [];

    const getUserDeletionGuardStateInTransaction = vi.fn(async () => ({
        userExists: true,
        deletionInProgress: false,
        shouldSkip: false,
    }));

    const resumeCheckpointPath = 'temp_collection/temp_doc_sportsLibProcessingBackfill';
    let resumeCheckpointData: Record<string, unknown> | undefined;

    const resumeCheckpointSet = vi.fn(async (payload: Record<string, unknown>) => {
        resumeCheckpointData = {
            ...(resumeCheckpointData || {}),
            ...payload,
        };
    });

    const collection = vi.fn((path: string) => {
        const match = path.match(/^users\/([^/]+)\/events$/);

        if (!match) {
            return {
                orderBy: vi.fn().mockReturnThis(),
                limit: vi.fn().mockReturnThis(),
                startAfter: vi.fn().mockReturnThis(),
                get: vi.fn().mockResolvedValue({ docs: [] }),
            };
        }

        const uid = match[1];
        let limitValue = 200;
        let startAfterId: string | null = null;

        const q = {
            orderBy: vi.fn().mockReturnThis(),
            limit: vi.fn((value: number) => {
                limitValue = value;

                return q;
            }),
            startAfter: vi.fn((value: string) => {
                startAfterId = value;

                return q;
            }),
            get: vi.fn(async () => {
                const docs = userEventsByUID.get(uid) || [];
                const startIndex = startAfterId ? docs.findIndex(doc => doc.id === startAfterId) + 1 : 0;

                return { docs: docs.slice(startIndex, startIndex + limitValue) };
            }),
        };

        return q;
    });

    let globalLimit = 200;
    let globalStartAfter: string | null = null;

    const resetGlobalQueryState = () => {
        globalLimit = 200;
        globalStartAfter = null;
    };

    const collectionGroup = vi.fn((path: string) => {
        if (path !== 'events') {
            throw new Error(`Unexpected collectionGroup path: ${path}`);
        }

        const q = {
            orderBy: vi.fn().mockReturnThis(),
            limit: vi.fn((value: number) => {
                globalLimit = value;

                return q;
            }),
            startAfter: vi.fn((value: { path?: string }) => {
                globalStartAfter = value?.path || null;

                return q;
            }),
            get: vi.fn(async () => ({
                docs: globalEventDocs
                    .filter(doc => !globalStartAfter || doc.ref.path > globalStartAfter)
                    .slice(0, globalLimit),
            })),
        };

        return q;
    });

    const firestoreDoc = vi.fn((path: string) => ({
        path,
        get: vi.fn(async () => {
            if (path === resumeCheckpointPath) {
                return {
                    data: () => resumeCheckpointData,
                };
            }

            return {
                exists: true,
                data: () => ({}),
            };
        }),
        set: path === resumeCheckpointPath ? resumeCheckpointSet : vi.fn(async () => undefined),
    }));

    const runTransaction = vi.fn(async (callback: (transaction: any) => Promise<unknown>) => {
        const transaction = {
            get: vi.fn(async (ref: { get?: () => Promise<unknown> }) => {
                if (typeof ref.get === 'function') {
                    return ref.get();
                }

                return { exists: true, data: () => ({}) };
            }),
            set: vi.fn((ref: { set?: (payload: unknown, options?: unknown) => Promise<unknown> }, payload: unknown, options?: unknown) => {
                if (typeof ref.set === 'function') {
                    return ref.set(payload, options);
                }

                return undefined;
            }),
        };

        return callback(transaction);
    });

    const initializeApp = vi.fn();
    const loggerInfo = vi.fn();
    const loggerWarn = vi.fn();
    const loggerError = vi.fn();

    const serverTimestamp = vi.fn(() => 'SERVER_TIMESTAMP');

    return {
        parseUIDAllowlist,
        parseUidAndEventIdFromEventPath,
        sportsLibVersionToCode,
        runtimeDefaults,
        userEventsByUID,
        globalEventDocs,
        adminApps,
        getUserDeletionGuardStateInTransaction,
        collection,
        collectionGroup,
        resetGlobalQueryState,
        firestoreDoc,
        runTransaction,
        initializeApp,
        loggerInfo,
        loggerWarn,
        loggerError,
        serverTimestamp,
        resumeCheckpointPath,
        getResumeCheckpointData: () => resumeCheckpointData,
        setResumeCheckpointData: (value: Record<string, unknown> | undefined) => {
            resumeCheckpointData = value;
        },
        resumeCheckpointSet,
    };
});

vi.mock('../reparse/sports-lib-reparse.service', () => ({
    SPORTS_LIB_REPARSE_RUNTIME_DEFAULTS: hoisted.runtimeDefaults,
    parseUIDAllowlist: hoisted.parseUIDAllowlist,
    parseUidAndEventIdFromEventPath: hoisted.parseUidAndEventIdFromEventPath,
    sportsLibVersionToCode: hoisted.sportsLibVersionToCode,
}));

vi.mock('../shared/user-deletion-guard', () => ({
    UserDeletionGuardReadError: class UserDeletionGuardReadError extends Error { },
    getUserDeletionGuardStateInTransaction: hoisted.getUserDeletionGuardStateInTransaction,
}));

vi.mock('firebase-admin', () => {
    const firestoreFn = vi.fn(() => ({
        collection: hoisted.collection,
        collectionGroup: hoisted.collectionGroup,
        doc: hoisted.firestoreDoc,
        runTransaction: hoisted.runTransaction,
    }));
    Object.assign(firestoreFn, {
        FieldValue: {
            serverTimestamp: hoisted.serverTimestamp,
        },
        FieldPath: {
            documentId: () => '__name__',
        },
    });

    return {
        apps: hoisted.adminApps,
        initializeApp: hoisted.initializeApp,
        firestore: firestoreFn,
    };
});

vi.mock('firebase-functions/logger', () => ({
    info: hoisted.loggerInfo,
    warn: hoisted.loggerWarn,
    error: hoisted.loggerError,
}));

import { parseBackfillOptions, runBackfillSportsLibProcessingCode } from './backfill-sports-lib-processing-code';

function makeEventDoc(
    uid: string,
    eventId: string,
    processingState: {
        exists: boolean;
        data?: Record<string, unknown>;
        eventExists?: boolean;
    },
): any {
    const processingSet = vi.fn().mockResolvedValue(undefined);

    const processingGet = vi.fn(async () => ({
        exists: processingState.exists,
        data: () => processingState.data || {},
    }));

    const eventGet = vi.fn(async () => ({
        exists: processingState.eventExists !== false,
        data: () => ({}),
    }));

    return {
        id: eventId,
        ref: {
            path: `users/${uid}/events/${eventId}`,
            get: eventGet,
            collection: vi.fn((name: string) => {
                if (name !== 'metaData') {
                    return { doc: vi.fn() };
                }

                return {
                    doc: vi.fn((docId: string) => {
                        if (docId !== 'processing') {
                            throw new Error(`Unexpected metadata doc id: ${docId}`);
                        }

                        return {
                            path: `users/${uid}/events/${eventId}/metaData/processing`,
                            get: processingGet,
                            set: processingSet,
                        };
                    }),
                };
            }),
        },
        processingSet,
        eventGet,
    };
}

describe('backfill-sports-lib-processing-code script', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        hoisted.userEventsByUID.clear();
        hoisted.globalEventDocs.length = 0;
        hoisted.adminApps.length = 0;
        hoisted.resetGlobalQueryState();
        hoisted.runtimeDefaults.scanLimit = 200;
        hoisted.runtimeDefaults.uidAllowlist = null;
        hoisted.getUserDeletionGuardStateInTransaction.mockResolvedValue({
            userExists: true,
            deletionInProgress: false,
            shouldSkip: false,
        });
        hoisted.setResumeCheckpointData(undefined);
    });

    it('parseBackfillOptions should default to dry-run', () => {
        const options = parseBackfillOptions([]);
        expect(options.execute).toBe(false);
        expect(options.limit).toBe(200);
        expect(options.concurrency).toBe(5);
        expect(options.resume).toBe(false);
    });

    it('parseBackfillOptions should apply precedence --uid > --uids > constant allowlist', () => {
        hoisted.runtimeDefaults.uidAllowlist = ['constant1', 'constant2'];

        const withUid = parseBackfillOptions(['--uid', 'single', '--uids', 'cli1,cli2']);
        expect(withUid.uid).toBe('single');
        expect(withUid.uids).toBeUndefined();

        const withUids = parseBackfillOptions(['--uids', 'cli1,cli2']);
        expect(withUids.uids).toEqual(['cli1', 'cli2']);

        const withConstant = parseBackfillOptions([]);
        expect(withConstant.uids).toEqual(['constant1', 'constant2']);
    });

    it('parseBackfillOptions should parse and clamp concurrency', () => {
        expect(parseBackfillOptions(['--concurrency', '7']).concurrency).toBe(7);
        expect(parseBackfillOptions(['--concurrency=0']).concurrency).toBe(5);
        expect(parseBackfillOptions(['--concurrency=999']).concurrency).toBe(50);
    });

    it('parseBackfillOptions should parse --resume flag', () => {
        expect(parseBackfillOptions(['--resume']).resume).toBe(true);
    });

    it('parseBackfillOptions should reject resume with multi-UID scope', () => {
        expect(() => parseBackfillOptions(['--resume', '--uids', 'u1,u2']))
            .toThrow('--resume with multi-UID scope');
        expect(() => parseBackfillOptions(['--resume', '--uids=u1,u2']))
            .toThrow('--resume with multi-UID scope');

        hoisted.runtimeDefaults.uidAllowlist = ['u1'];
        expect(() => parseBackfillOptions(['--resume']))
            .toThrow('--resume with multi-UID scope');
    });

    it('should create missing processing metadata with sentinel version in execute mode', async () => {
        const eventDoc = makeEventDoc('u1', 'e1', { exists: false });
        hoisted.userEventsByUID.set('u1', [eventDoc]);

        const summary = await runBackfillSportsLibProcessingCode(['--execute', '--uid', 'u1']);
        expect(summary.created).toBe(1);
        expect(summary.failed).toBe(0);
        expect(eventDoc.processingSet).toHaveBeenCalledWith(expect.objectContaining({
            processingEntity: 'event',
            sportsLibVersion: '0.0.0',
            sportsLibVersionCode: 0,
            processedAt: 'SERVER_TIMESTAMP',
        }), { merge: true });
        expect(hoisted.runTransaction).toHaveBeenCalledTimes(1);
        expect(hoisted.getUserDeletionGuardStateInTransaction).toHaveBeenCalledWith(
            expect.anything(),
            expect.anything(),
            'u1',
        );
    });

    it('should patch missing sportsLibVersionCode when processing version is valid', async () => {
        const eventDoc = makeEventDoc('u1', 'e1', {
            exists: true,
            data: { sportsLibVersion: '9.0.0' },
        });

        hoisted.userEventsByUID.set('u1', [eventDoc]);

        const summary = await runBackfillSportsLibProcessingCode(['--execute', '--uid', 'u1']);
        expect(summary.patched).toBe(1);
        expect(summary.skippedInvalid).toBe(0);
        expect(eventDoc.processingSet).toHaveBeenCalledWith({
            processingEntity: 'event',
            sportsLibVersionCode: 9_000_000,
        }, { merge: true });
    });

    it('should patch missing processing entity even when sportsLibVersionCode is current', async () => {
        const eventDoc = makeEventDoc('u1', 'e1', {
            exists: true,
            data: { sportsLibVersion: '9.0.0', sportsLibVersionCode: 9_000_000 },
        });

        hoisted.userEventsByUID.set('u1', [eventDoc]);

        const summary = await runBackfillSportsLibProcessingCode(['--execute', '--uid', 'u1']);
        expect(summary.patched).toBe(1);
        expect(summary.unchanged).toBe(0);
        expect(eventDoc.processingSet).toHaveBeenCalledWith({
            processingEntity: 'event',
            sportsLibVersionCode: 9_000_000,
        }, { merge: true });
    });

    it('should leave current event processing metadata unchanged', async () => {
        const eventDoc = makeEventDoc('u1', 'e1', {
            exists: true,
            data: {
                processingEntity: 'event',
                sportsLibVersion: '9.0.0',
                sportsLibVersionCode: 9_000_000,
            },
        });

        hoisted.userEventsByUID.set('u1', [eventDoc]);

        const summary = await runBackfillSportsLibProcessingCode(['--execute', '--uid', 'u1']);
        expect(summary.unchanged).toBe(1);
        expect(summary.patched).toBe(0);
        expect(eventDoc.processingSet).not.toHaveBeenCalled();
    });

    it('should skip invalid sportsLibVersion values without aborting run', async () => {
        const invalidDoc = makeEventDoc('u1', 'invalid', {
            exists: true,
            data: { sportsLibVersion: 'unknown' },
        });

        const validDoc = makeEventDoc('u1', 'valid', {
            exists: true,
            data: { sportsLibVersion: '9.0.0' },
        });

        hoisted.userEventsByUID.set('u1', [invalidDoc, validDoc]);

        const summary = await runBackfillSportsLibProcessingCode(['--execute', '--uid', 'u1']);
        expect(summary.skippedInvalid).toBe(1);
        expect(summary.patched).toBe(1);
        expect(hoisted.loggerWarn).toHaveBeenCalledWith(
            '[sports-lib-processing-backfill] Invalid processing metadata. Could not parse sportsLibVersion.',
            expect.objectContaining({
                processingDocPath: 'users/u1/events/invalid/metaData/processing',
            }),
        );
    });

    it('should not write documents in dry-run mode', async () => {
        const eventDoc = makeEventDoc('u1', 'e1', { exists: false });
        hoisted.userEventsByUID.set('u1', [eventDoc]);

        const summary = await runBackfillSportsLibProcessingCode(['--uid', 'u1']);
        expect(summary.dryRun).toBe(true);
        expect(summary.created).toBe(1);
        expect(eventDoc.processingSet).not.toHaveBeenCalled();
        expect(hoisted.serverTimestamp).not.toHaveBeenCalled();
    });

    it('should skip execute writes when user deletion guard is active', async () => {
        hoisted.getUserDeletionGuardStateInTransaction.mockResolvedValueOnce({
            userExists: true,
            deletionInProgress: true,
            shouldSkip: true,
        });
        const eventDoc = makeEventDoc('u1', 'e1', { exists: false });
        hoisted.userEventsByUID.set('u1', [eventDoc]);

        const summary = await runBackfillSportsLibProcessingCode(['--execute', '--uid', 'u1']);

        expect(summary).toMatchObject({
            created: 0,
            patched: 0,
            skippedUserDeletion: 1,
            failed: 0,
        });
        expect(eventDoc.eventGet).not.toHaveBeenCalled();
        expect(eventDoc.processingSet).not.toHaveBeenCalled();
    });

    it('should skip execute writes when the event disappeared before transaction write', async () => {
        const eventDoc = makeEventDoc('u1', 'e1', {
            eventExists: false,
            exists: false,
        });

        hoisted.userEventsByUID.set('u1', [eventDoc]);

        const summary = await runBackfillSportsLibProcessingCode(['--execute', '--uid', 'u1']);

        expect(summary).toMatchObject({
            created: 0,
            patched: 0,
            skippedEventMissing: 1,
            failed: 0,
        });
        expect(eventDoc.eventGet).toHaveBeenCalled();
        expect(eventDoc.processingSet).not.toHaveBeenCalled();
    });

    it('should log progress while processing events', async () => {
        const docOne = makeEventDoc('u1', 'e1', {
            exists: true,
            data: { sportsLibVersion: '9.0.0', sportsLibVersionCode: 9_000_000 },
        });

        const docTwo = makeEventDoc('u1', 'e2', {
            exists: true,
            data: { sportsLibVersion: '9.1.4', sportsLibVersionCode: 9_001_004 },
        });

        hoisted.userEventsByUID.set('u1', [docOne, docTwo]);

        await runBackfillSportsLibProcessingCode(['--uid', 'u1']);

        expect(hoisted.loggerInfo).toHaveBeenCalledWith(
            '[sports-lib-processing-backfill] Starting backfill run.',
            expect.objectContaining({ totalEvents: 2, progressLogEvery: 25 }),
        );

        const progressCalls = hoisted.loggerInfo.mock.calls.filter(
            (call: any[]) => call[0] === '[sports-lib-processing-backfill] Progress',
        );

        expect(progressCalls).toHaveLength(2);
        const progressPayloads = progressCalls.map((call: any[]) => call[1]);
        expect(progressPayloads).toEqual(expect.arrayContaining([
            expect.objectContaining({
                scanned: 2,
                total: 2,
                percentComplete: 100,
            }),
        ]));
    });

    it('should resume from checkpoint and update checkpoint when --resume execute is enabled', async () => {
        hoisted.setResumeCheckpointData({
            scopeKey: 'uid:u1',
            lastEventPath: 'users/u1/events/e1',
        });

        const docOne = makeEventDoc('u1', 'e1', {
            exists: true,
            data: { sportsLibVersion: '9.0.0', sportsLibVersionCode: 9_000_000 },
        });

        const docTwo = makeEventDoc('u1', 'e2', {
            exists: true,
            data: { sportsLibVersion: '9.0.0', sportsLibVersionCode: 9_000_000 },
        });

        hoisted.userEventsByUID.set('u1', [docOne, docTwo]);

        const summary = await runBackfillSportsLibProcessingCode(['--execute', '--uid', 'u1', '--resume']);
        expect(summary.scanned).toBe(1);
        expect(hoisted.resumeCheckpointSet).toHaveBeenCalledWith(expect.objectContaining({
            scopeKey: 'uid:u1',
            lastEventPath: 'users/u1/events/e2',
            updatedAt: 'SERVER_TIMESTAMP',
        }), { merge: true });
        expect(hoisted.loggerInfo).toHaveBeenCalledWith(
            '[sports-lib-processing-backfill] Resuming from checkpoint.',
            expect.objectContaining({
                checkpointPath: hoisted.resumeCheckpointPath,
                scopeKey: 'uid:u1',
                startAfter: 'users/u1/events/e1',
            }),
        );
    });

    it('should not advance checkpoint when --resume dry-run is enabled', async () => {
        hoisted.setResumeCheckpointData({
            scopeKey: 'uid:u1',
            lastEventPath: 'users/u1/events/e1',
        });

        const docOne = makeEventDoc('u1', 'e1', {
            exists: true,
            data: { sportsLibVersion: '9.0.0', sportsLibVersionCode: 9_000_000 },
        });

        const docTwo = makeEventDoc('u1', 'e2', {
            exists: true,
            data: { sportsLibVersion: '9.0.0', sportsLibVersionCode: 9_000_000 },
        });

        hoisted.userEventsByUID.set('u1', [docOne, docTwo]);

        const summary = await runBackfillSportsLibProcessingCode(['--uid', 'u1', '--resume']);

        expect(summary.scanned).toBe(1);
        expect(hoisted.resumeCheckpointSet).not.toHaveBeenCalled();
        expect(hoisted.getResumeCheckpointData()).toMatchObject({
            scopeKey: 'uid:u1',
            lastEventPath: 'users/u1/events/e1',
        });
    });

    it('should not advance checkpoint when a resume execute batch has failures', async () => {
        hoisted.getUserDeletionGuardStateInTransaction.mockRejectedValueOnce(new Error('guard unavailable'));
        hoisted.setResumeCheckpointData({
            scopeKey: 'uid:u1',
            lastEventPath: 'users/u1/events/e0',
        });

        const docOne = makeEventDoc('u1', 'e1', {
            exists: true,
            data: { sportsLibVersion: '9.0.0', sportsLibVersionCode: 9_000_000 },
        });

        const docTwo = makeEventDoc('u1', 'e2', {
            exists: true,
            data: { sportsLibVersion: '9.0.0', sportsLibVersionCode: 9_000_000 },
        });

        hoisted.userEventsByUID.set('u1', [docOne, docTwo]);

        const summary = await runBackfillSportsLibProcessingCode([
            '--execute',
            '--uid',
            'u1',
            '--resume',
            '--concurrency',
            '1',
        ]);

        expect(summary).toMatchObject({
            scanned: 2,
            patched: 1,
            failed: 1,
        });
        expect(hoisted.resumeCheckpointSet).not.toHaveBeenCalled();
        expect(hoisted.getResumeCheckpointData()).toMatchObject({
            scopeKey: 'uid:u1',
            lastEventPath: 'users/u1/events/e0',
        });
        expect(hoisted.loggerWarn).toHaveBeenCalledWith(
            '[sports-lib-processing-backfill] Resume checkpoint not advanced because the batch had failures.',
            expect.objectContaining({
                checkpointPath: hoisted.resumeCheckpointPath,
                scopeKey: 'uid:u1',
                lastEventPath: 'users/u1/events/e2',
                failed: 1,
            }),
        );
    });
});
