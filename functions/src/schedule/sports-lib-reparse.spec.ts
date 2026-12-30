import { sourceReferenceFingerprint } from '../reparse/non-activity-sources';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SPORTS_LIB_REPARSE_TARGET_VERSION } from '../reparse/sports-lib-reparse.config';
import { observeReparseQueue } from '../reparse/monitoring-probe';

// Processing tests keep discovery assertions separate from the independently
// emulator-tested, hourly read-only observation.
vi.mock('../reparse/monitoring-probe', async importOriginal => ({
    ...await importOriginal<typeof import('../reparse/monitoring-probe')>(), observeReparseQueue: vi.fn().mockResolvedValue(undefined),
}));

const TARGET_SPORTS_LIB_VERSION = SPORTS_LIB_REPARSE_TARGET_VERSION;
const TARGET_SPORTS_LIB_VERSION_CODE = 16_000_000;

vi.mock('firebase-functions/v2/scheduler', () => ({
    onSchedule: (_opts: unknown, handler: any) => handler,
}));

const hoisted = vi.hoisted(() => {
    const sourceMetadata = vi.fn();
    const shouldEventBeReparsed = vi.fn();
    const extractSourceFiles = vi.fn();
    const resolveSportsLibReparseRoutingDecision = vi.fn();
    const buildSportsLibReparseJobId = vi.fn();
    const writeReparseStatus = vi.fn();

    const isReparsePersistenceSkippedForUserDeletionError = vi.fn((error: unknown) =>
        error instanceof Error && ['EventWriteSkippedForDeletedUserError', 'EventWriteSkippedForDeletedEventError'].includes(error.name));

    const isSportsLibReparseTerminalFailureMessage = vi.fn((errorMessage: string) =>
        errorMessage.startsWith('[sports-lib-reparse] Reparse target sports-lib version ')
        || /^Event .* was not found for user .*$/.test(errorMessage));

    const resolveTargetSportsLibVersion = vi.fn();
    const resolveTargetSportsLibVersionCode = vi.fn();
    const sportsLibVersionToCode = vi.fn();

    const parseUidAndEventIdFromEventPath = vi.fn((path: string) => {
        const parts = path.split('/');

        if (parts.length !== 4 || parts[0] !== 'users' || parts[2] !== 'events') {
            return null;
        }

        return { uid: parts[1], eventId: parts[3] };
    });

    const runtimeDefaults = {
        enabled: false,
        scanLimit: 200,
        enqueueLimit: 100,
        uidAllowlist: null as string[] | null,
    };

    const resolveSportsLibReparseRuntimeSettings = vi.fn((checkpointData: Record<string, unknown> | undefined) => {
        if (checkpointData && Object.prototype.hasOwnProperty.call(checkpointData, 'runtimeSettings')) {
            const rawSettings = checkpointData.runtimeSettings;

            const storedSettings = rawSettings && typeof rawSettings === 'object' && !Array.isArray(rawSettings)
                ? rawSettings as Record<string, unknown>
                : null;

            const rawTargetUid = storedSettings?.targetUid;

            const targetUid = typeof rawTargetUid === 'string' && rawTargetUid.trim()
                ? rawTargetUid.trim()
                : null;

            const configurationValid = storedSettings !== null
                && typeof storedSettings.enabled === 'boolean'
                && Object.prototype.hasOwnProperty.call(storedSettings, 'targetUid')
                && (rawTargetUid === undefined || rawTargetUid === null || typeof rawTargetUid === 'string')
                && !targetUid?.includes('/');

            return {
                enabled: configurationValid && storedSettings?.enabled === true,
                scanLimit: runtimeDefaults.scanLimit,
                enqueueLimit: runtimeDefaults.enqueueLimit,
                targetUid,
                uidAllowlist: configurationValid && targetUid ? new Set([targetUid]) : null,
                source: 'firestore' as const,
                configurationValid,
                updatedAt: null,
                updatedBy: null,
            };
        }

        const uidAllowlist = runtimeDefaults.uidAllowlist?.length
            ? new Set(runtimeDefaults.uidAllowlist)
            : null;

        return {
            enabled: runtimeDefaults.enabled,
            scanLimit: runtimeDefaults.scanLimit,
            enqueueLimit: runtimeDefaults.enqueueLimit,
            targetUid: runtimeDefaults.uidAllowlist?.length === 1 ? runtimeDefaults.uidAllowlist[0] : null,
            uidAllowlist,
            source: 'defaults' as const,
            configurationValid: true,
            updatedAt: null,
            updatedBy: null,
        };
    });

    const enqueueSportsLibReparseTask = vi.fn();
    const enqueueSportsLibReparseHeavyTask = vi.fn();
    const getExpireAtTimestamp = vi.fn(() => 'EXPIRE_TS');

    const getUserDeletionGuardState = vi.fn().mockResolvedValue({
        userExists: true,
        deletionInProgress: false,
        shouldSkip: false,
    });

    const loggerInfo = vi.fn();
    const loggerWarn = vi.fn();
    const loggerError = vi.fn();

    const checkpointSet = vi.fn().mockResolvedValue(undefined);
    const checkpointGet = vi.fn();

    const existingJobsById = new Map<string, Record<string, unknown>>();
    const jobSet = vi.fn().mockResolvedValue(undefined);
    const recursiveDelete = vi.fn().mockResolvedValue(undefined);

    const processingDocs: any[] = [];
    const userEventsByUID = new Map<string, any[]>();
    const eventRefsByPath = new Map<string, any>();

    let processingLimitValue = 100;
    let processingCursorCode: number | null = null;
    let processingCursorDocPath: string | null = null;
    let processingEntityFilter: string | null = null;
    let processingTargetCode: number | null = null;

    const resetProcessingQueryState = () => {
        processingLimitValue = 100;
        processingCursorCode = null;
        processingCursorDocPath = null;
        processingEntityFilter = null;
        processingTargetCode = null;
    };

    const collectionGroup = vi.fn((path: string) => {
        if (path !== 'metaData') {
            throw new Error(`Unexpected collectionGroup path: ${path}`);
        }

        const q = {
            where: vi.fn((field: string, op: string, value: string | number) => {
                if (field === 'processingEntity' && op === '==') {
                    processingEntityFilter = `${value}`;

                    return q;
                }

                if (field === 'sportsLibVersionCode' && op === '<' && typeof value === 'number') {
                    processingTargetCode = value;

                    return q;
                }

                throw new Error(`Unexpected collectionGroup where: ${field} ${op} ${value}`);
            }),
            orderBy: vi.fn().mockReturnThis(),
            limit: vi.fn((value: number) => {
                processingLimitValue = value;

                return q;
            }),
            startAfter: vi.fn((code: number, docRef: { path?: string }) => {
                processingCursorCode = code;
                processingCursorDocPath = docRef?.path || null;

                return q;
            }),
            get: vi.fn(async () => {
                const docs = processingDocs
                    .filter((doc) => {
                        if (processingEntityFilter === null) {
                            return true;
                        }

                        return doc.data()?.processingEntity === processingEntityFilter;
                    })
                    .filter((doc) => {
                        if (processingTargetCode === null) {
                            return true;
                        }

                        const code = doc.data()?.sportsLibVersionCode;

                        return typeof code === 'number' && code < processingTargetCode;
                    })
                    .sort((a, b) => {
                        const codeA = a.data()?.sportsLibVersionCode ?? 0;
                        const codeB = b.data()?.sportsLibVersionCode ?? 0;

                        if (codeA !== codeB) {
                            return codeA - codeB;
                        }

                        return a.ref.path.localeCompare(b.ref.path);
                    })
                    .filter((doc) => {
                        if (processingCursorCode === null || !processingCursorDocPath) {
                            return true;
                        }

                        const code = doc.data()?.sportsLibVersionCode;

                        if (code > processingCursorCode) {
                            return true;
                        }

                        if (code < processingCursorCode) {
                            return false;
                        }

                        return doc.ref.path > processingCursorDocPath;
                    })
                    .slice(0, processingLimitValue);

                return {
                    empty: docs.length === 0,
                    size: docs.length,
                    docs,
                };
            }),
        };

        return q;
    });

    const collection = vi.fn((path: string) => {
        if (path === 'sportsLibReparseJobs') {
            return {
                doc: vi.fn((jobId: string) => ({
                    path: `${path}/${jobId}`,
                    get: vi.fn(async () => {
                        const existing = existingJobsById.get(jobId);

                        return {
                            exists: !!existing,
                            data: () => existing || {},
                        };
                    }),
                    set: vi.fn(async (payload: Record<string, unknown>, options: Record<string, unknown>) => {
                        jobSet(jobId, payload, options);
                    }),
                })),
            };
        }

        const userEventsMatch = path.match(/^users\/([^/]+)\/events$/);

        if (userEventsMatch) {
            const uid = userEventsMatch[1];
            let cursorId: string | null = null;
            let limitValue = 100;

            const q = {
                orderBy: vi.fn().mockReturnThis(),
                limit: vi.fn((value: number) => {
                    limitValue = value;

                    return q;
                }),
                startAfter: vi.fn((value: string) => {
                    cursorId = value;

                    return q;
                }),
                get: vi.fn(async () => {
                    const allDocs = userEventsByUID.get(uid) || [];
                    const cursorIndex = cursorId ? allDocs.findIndex(doc => doc.id === cursorId) + 1 : 0;
                    const docs = allDocs.slice(cursorIndex, cursorIndex + limitValue);

                    return {
                        empty: docs.length === 0,
                        size: docs.length,
                        docs,
                    };
                }),
            };

            return q;
        }

        throw new Error(`Unexpected collection path: ${path}`);
    });

    const firestoreDoc = vi.fn((path: string) => {
        if (path === 'systemJobs/sportsLibReparse') {
            return { get: checkpointGet, set: checkpointSet };
        }

        return eventRefsByPath.get(path) || { path };
    });

    const serverTimestamp = vi.fn(() => 'SERVER_TIMESTAMP');
    const deleteField = vi.fn(() => 'DELETE_FIELD');

    return {
        sourceMetadata,
        shouldEventBeReparsed,
        extractSourceFiles,
        resolveSportsLibReparseRoutingDecision,
        buildSportsLibReparseJobId,
        writeReparseStatus,
        isReparsePersistenceSkippedForUserDeletionError,
        isSportsLibReparseTerminalFailureMessage,
        resolveTargetSportsLibVersion,
        resolveTargetSportsLibVersionCode,
        sportsLibVersionToCode,
        parseUidAndEventIdFromEventPath,
        runtimeDefaults,
        resolveSportsLibReparseRuntimeSettings,
        enqueueSportsLibReparseTask,
        enqueueSportsLibReparseHeavyTask,
        getExpireAtTimestamp,
        getUserDeletionGuardState,
        loggerInfo,
        loggerWarn,
        loggerError,
        checkpointSet,
        checkpointGet,
        existingJobsById,
        jobSet,
        recursiveDelete,
        processingDocs,
        userEventsByUID,
        eventRefsByPath,
        collection,
        collectionGroup,
        resetProcessingQueryState,
        firestoreDoc,
        serverTimestamp,
        deleteField,
    };
});

vi.mock('../reparse/sports-lib-reparse.service', () => ({
    SPORTS_LIB_REPARSE_CHECKPOINT_PATH: 'systemJobs/sportsLibReparse',
    SPORTS_LIB_REPARSE_JOBS_COLLECTION: 'sportsLibReparseJobs',
    SPORTS_LIB_REPARSE_RUNTIME_DEFAULTS: hoisted.runtimeDefaults,
    resolveSportsLibReparseRuntimeSettings: hoisted.resolveSportsLibReparseRuntimeSettings,
    SPORTS_LIB_REPARSE_SKIP_REASON_NO_ORIGINAL_FILES: 'NO_ORIGINAL_FILES',
    SPORTS_LIB_REPARSE_STATUS_DOC_ID: 'reparseStatus',
    shouldEventBeReparsed: hoisted.shouldEventBeReparsed,
    extractSourceFiles: hoisted.extractSourceFiles,
    resolveSportsLibReparseRoutingDecision: hoisted.resolveSportsLibReparseRoutingDecision,
    buildSportsLibReparseJobId: hoisted.buildSportsLibReparseJobId,
    writeReparseStatus: hoisted.writeReparseStatus,
    isReparsePersistenceSkippedForUserDeletionError: hoisted.isReparsePersistenceSkippedForUserDeletionError,
    isSportsLibReparseTerminalFailureMessage: hoisted.isSportsLibReparseTerminalFailureMessage,
    resolveTargetSportsLibVersion: hoisted.resolveTargetSportsLibVersion,
    resolveTargetSportsLibVersionCode: hoisted.resolveTargetSportsLibVersionCode,
    sportsLibVersionToCode: hoisted.sportsLibVersionToCode,
    parseUidAndEventIdFromEventPath: hoisted.parseUidAndEventIdFromEventPath,
}));

vi.mock('../shared/cloud-tasks', () => ({
    enqueueSportsLibReparseTask: hoisted.enqueueSportsLibReparseTask,
    enqueueSportsLibReparseHeavyTask: hoisted.enqueueSportsLibReparseHeavyTask,
}));

vi.mock('../shared/ttl-config', () => ({
    TTL_CONFIG: { SPORTS_LIB_REPARSE_JOBS_IN_DAYS: 30 },
    getExpireAtTimestamp: hoisted.getExpireAtTimestamp,
}));

vi.mock('../shared/user-deletion-guard', () => ({
    getUserDeletionGuardState: hoisted.getUserDeletionGuardState,
    UserDeletionGuardReadError: class UserDeletionGuardReadError extends Error {
        readonly name = 'UserDeletionGuardReadError';
        constructor(uid: string, phase: string, originalError: unknown) {
            super(`Could not read deletion guard for user ${uid} during ${phase}.`);
            this.cause = originalError;
        }
    },
}));

vi.mock('firebase-functions/logger', () => ({
    info: hoisted.loggerInfo,
    warn: hoisted.loggerWarn,
    error: hoisted.loggerError,
}));

vi.mock('firebase-admin', () => {
    const firestoreFn = vi.fn(() => ({
        collectionGroup: hoisted.collectionGroup,
        collection: hoisted.collection,
        doc: hoisted.firestoreDoc,
        recursiveDelete: hoisted.recursiveDelete,
    }));

    return { firestore: firestoreFn, storage: () => ({ bucket: () => ({ file: () => ({ getMetadata: hoisted.sourceMetadata }) }) }) };
});

vi.mock('firebase-admin/firestore', () => ({
    FieldPath: {
        documentId: () => '__name__',
    },
    FieldValue: {
        serverTimestamp: hoisted.serverTimestamp,
        delete: hoisted.deleteField,
    },
}));

import { scheduleSportsLibReparseScan } from './sports-lib-reparse';

function createEventRef(
    uid: string,
    eventId: string,
    eventData: Record<string, unknown> = {},
    reparseStatusData?: Record<string, unknown>,
): any {
    const path = `users/${uid}/events/${eventId}`;

    const ref = {
        path,
        get: vi.fn(async () => ({
            exists: true,
            data: () => eventData,
        })),
        collection: vi.fn((collectionName: string) => {
            if (collectionName !== 'metaData') {
                return { doc: vi.fn(() => ({ get: vi.fn() })) };
            }

            return {
                doc: vi.fn((docId: string) => {
                    if (docId === 'reparseStatus') {
                        return {
                            get: vi.fn(async () => ({ data: () => reparseStatusData || {} })),
                        };
                    }

                    return {
                        get: vi.fn(async () => ({ exists: false, data: () => ({}) })),
                    };
                }),
            };
        }),
    };

    hoisted.eventRefsByPath.set(path, ref);

    return ref;
}

function createEventDoc(
    uid: string,
    eventId: string,
    eventData: Record<string, unknown> = {},
    reparseStatusData?: Record<string, unknown>,
): any {
    const ref = createEventRef(uid, eventId, eventData, reparseStatusData);

    return {
        id: eventId,
        ref,
        data: () => eventData,
    };
}

function createProcessingDoc(eventRef: any, data: Record<string, unknown>): any {
    return {
        ref: {
            path: `${eventRef.path}/metaData/processing`,
            parent: {
                parent: eventRef,
            },
        },
        data: () => ({
            processingEntity: 'event',
            ...data,
        }),
    };
}

describe('scheduleSportsLibReparseScan', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        hoisted.processingDocs.length = 0;
        hoisted.userEventsByUID.clear();
        hoisted.eventRefsByPath.clear();
        hoisted.existingJobsById.clear();
        hoisted.resetProcessingQueryState();

        hoisted.runtimeDefaults.enabled = true;
        hoisted.runtimeDefaults.scanLimit = 200;
        hoisted.runtimeDefaults.enqueueLimit = 100;
        hoisted.runtimeDefaults.uidAllowlist = null;

        hoisted.resolveTargetSportsLibVersion.mockReturnValue(TARGET_SPORTS_LIB_VERSION);
        hoisted.resolveTargetSportsLibVersionCode.mockReturnValue(TARGET_SPORTS_LIB_VERSION_CODE);
        hoisted.isSportsLibReparseTerminalFailureMessage.mockImplementation((errorMessage: string) =>
            errorMessage.startsWith('[sports-lib-reparse] Reparse target sports-lib version ')
            || /^Event .* was not found for user .*$/.test(errorMessage));
        hoisted.sportsLibVersionToCode.mockImplementation((version: string) => {
            if (version === '9.0.0') return 9_000_000;

            if (version === '9.0.1') return 9_000_001;

            if (version === TARGET_SPORTS_LIB_VERSION) return TARGET_SPORTS_LIB_VERSION_CODE;
            throw new Error(`Invalid sports-lib version "${version}"`);
        });
        hoisted.checkpointGet.mockResolvedValue({ data: () => ({ cursorProcessingDocPath: null, cursorProcessingVersionCode: null }) });
        hoisted.buildSportsLibReparseJobId.mockReturnValue('job-1');
        hoisted.shouldEventBeReparsed.mockResolvedValue(true);
        hoisted.extractSourceFiles.mockReturnValue([{ path: 'users/u1/events/e1/original.fit' }]);
        hoisted.resolveSportsLibReparseRoutingDecision.mockReturnValue({
            processingTier: 'normal',
            eventDurationMs: null,
        });
        hoisted.enqueueSportsLibReparseTask.mockResolvedValue(true);
        hoisted.enqueueSportsLibReparseHeavyTask.mockResolvedValue(true);
        hoisted.getUserDeletionGuardState.mockResolvedValue({
            userExists: true,
            deletionInProgress: false,
            shouldSkip: false,
        });
    });

    it('should short-circuit when runtime flag is disabled', async () => {
        hoisted.runtimeDefaults.enabled = false;
        await (scheduleSportsLibReparseScan as any)({});
        expect(hoisted.checkpointGet).toHaveBeenCalledTimes(1);
        expect(hoisted.collectionGroup).not.toHaveBeenCalled();
    });

    it('passes scheduled time through and observes hourly even with discovery disabled', async () => {
        hoisted.runtimeDefaults.enabled = false;
        const handler = scheduleSportsLibReparseScan as unknown as (event: { scheduleTime: string }) => Promise<void>;

        for (let minute = 0; minute < 60; minute += 10) {
            await handler({ scheduleTime: `2026-10-19T09:${String(minute).padStart(2, '0')}:00Z` });
        }

        expect(hoisted.checkpointGet).toHaveBeenCalledTimes(6);
        expect(hoisted.collectionGroup).not.toHaveBeenCalled();
        expect(observeReparseQueue).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.objectContaining({
            collection: 'sportsLibReparseJobs', target: TARGET_SPORTS_LIB_VERSION,
        }));
        expect(vi.mocked(observeReparseQueue).mock.invocationCallOrder[0])
            .toBeLessThan(hoisted.checkpointGet.mock.invocationCallOrder[0]);
    });

    it('does not scan when the runtime checkpoint cannot be read', async () => {
        hoisted.checkpointGet.mockRejectedValue(new Error('checkpoint unavailable'));

        await expect((scheduleSportsLibReparseScan as any)({}))
            .rejects.toThrow('checkpoint unavailable');

        expect(hoisted.collection).not.toHaveBeenCalled();
        expect(hoisted.collectionGroup).not.toHaveBeenCalled();
        expect(hoisted.checkpointSet).not.toHaveBeenCalled();
    });

    it('should let persisted settings enable a targeted scan when the compile-time default is disabled', async () => {
        hoisted.runtimeDefaults.enabled = false;
        hoisted.checkpointGet.mockResolvedValue({
            data: () => ({
                runtimeSettings: { enabled: true, targetUid: 'u1' },
            }),
        });
        hoisted.userEventsByUID.set('u1', [
            createEventDoc('u1', 'e1', { originalFile: { path: 'x.fit' } }),
        ]);

        await (scheduleSportsLibReparseScan as any)({});

        expect(hoisted.collection).toHaveBeenCalledWith('users/u1/events');
        expect(hoisted.collectionGroup).not.toHaveBeenCalled();
        expect(hoisted.enqueueSportsLibReparseTask).toHaveBeenCalledWith('job-1');
    });

    it('should let persisted settings disable scans when the compile-time default is enabled', async () => {
        hoisted.runtimeDefaults.enabled = true;
        hoisted.checkpointGet.mockResolvedValue({
            data: () => ({
                runtimeSettings: { enabled: false, targetUid: null },
            }),
        });

        await (scheduleSportsLibReparseScan as any)({});

        expect(hoisted.collection).not.toHaveBeenCalled();
        expect(hoisted.collectionGroup).not.toHaveBeenCalled();
        expect(hoisted.checkpointSet).not.toHaveBeenCalled();
    });

    it('should let persisted settings enable a global scan when the compile-time default is disabled', async () => {
        hoisted.runtimeDefaults.enabled = false;
        hoisted.checkpointGet.mockResolvedValue({
            data: () => ({
                runtimeSettings: { enabled: true, targetUid: null },
            }),
        });
        const eventRef = createEventRef('u1', 'e1', { originalFile: { path: 'x.fit' } });
        hoisted.processingDocs.push(createProcessingDoc(eventRef, {
            sportsLibVersion: '9.0.0',
            sportsLibVersionCode: 9_000_000,
        }));

        await (scheduleSportsLibReparseScan as any)({});

        expect(hoisted.collectionGroup).toHaveBeenCalledWith('metaData');
        expect(hoisted.enqueueSportsLibReparseTask).toHaveBeenCalledWith('job-1');
    });

    it('should fail closed when persisted settings are malformed', async () => {
        hoisted.checkpointGet.mockResolvedValue({
            data: () => ({
                runtimeSettings: { enabled: true },
            }),
        });

        await (scheduleSportsLibReparseScan as any)({});

        expect(hoisted.loggerWarn).toHaveBeenCalledWith(
            '[sports-lib-reparse] Invalid runtime settings; scheduler disabled.',
            { settingsSource: 'firestore' },
        );
        expect(hoisted.collection).not.toHaveBeenCalled();
        expect(hoisted.collectionGroup).not.toHaveBeenCalled();
        expect(hoisted.checkpointSet).not.toHaveBeenCalled();
    });

    it('should enqueue candidate jobs from processing metadata collectionGroup in global mode', async () => {
        const eventRef = createEventRef('u1', 'e1', { originalFile: { path: 'x.fit' } });
        hoisted.processingDocs.push(createProcessingDoc(eventRef, {
            sportsLibVersion: '9.0.0',
            sportsLibVersionCode: 9_000_000,
        }));

        await (scheduleSportsLibReparseScan as any)({});

        expect(hoisted.collectionGroup).toHaveBeenCalledWith('metaData');
        expect(hoisted.collectionGroup.mock.results[0].value.where).toHaveBeenCalledWith('processingEntity', '==', 'event');
        expect(hoisted.shouldEventBeReparsed).not.toHaveBeenCalled();
        expect(hoisted.enqueueSportsLibReparseTask).toHaveBeenCalledWith('job-1');
    });

    it('should route duration-heavy candidates to the heavy reparse queue', async () => {
        const eventRef = createEventRef('u1', 'e1', { originalFile: { path: 'x.fit' } });
        hoisted.resolveSportsLibReparseRoutingDecision.mockReturnValueOnce({
            processingTier: 'heavy',
            heavyReason: 'duration_gte_24h',
            eventDurationMs: 33 * 60 * 60 * 1000,
        });
        hoisted.processingDocs.push(createProcessingDoc(eventRef, {
            sportsLibVersion: '9.0.0',
            sportsLibVersionCode: 9_000_000,
        }));

        await (scheduleSportsLibReparseScan as any)({});

        expect(hoisted.enqueueSportsLibReparseTask).not.toHaveBeenCalled();
        expect(hoisted.enqueueSportsLibReparseHeavyTask).toHaveBeenCalledWith('job-1');
        const pendingWriteCall = hoisted.jobSet.mock.calls.find((call: any[]) => call[0] === 'job-1');
        expect(pendingWriteCall?.[1]).toEqual(expect.objectContaining({
            processingTier: 'heavy',
            heavyReason: 'duration_gte_24h',
            eventDurationMs: 33 * 60 * 60 * 1000,
        }));
    });

    it('should route missing duration candidates to the normal reparse queue', async () => {
        const eventRef = createEventRef('u1', 'e1', { originalFile: { path: 'x.fit' } });
        hoisted.resolveSportsLibReparseRoutingDecision.mockReturnValueOnce({
            processingTier: 'normal',
            eventDurationMs: null,
        });
        hoisted.processingDocs.push(createProcessingDoc(eventRef, {
            sportsLibVersion: '9.0.0',
            sportsLibVersionCode: 9_000_000,
        }));

        await (scheduleSportsLibReparseScan as any)({});

        expect(hoisted.enqueueSportsLibReparseTask).toHaveBeenCalledWith('job-1');
        expect(hoisted.enqueueSportsLibReparseHeavyTask).not.toHaveBeenCalled();
        const pendingWriteCall = hoisted.jobSet.mock.calls.find((call: any[]) => call[0] === 'job-1');
        expect(pendingWriteCall?.[1]).toEqual(expect.objectContaining({
            processingTier: 'normal',
            eventDurationMs: 'DELETE_FIELD',
        }));
    });

    it('should spread enqueue schedule delays across multiple sequential override enqueues', async () => {
        hoisted.runtimeDefaults.uidAllowlist = ['u1'];
        hoisted.runtimeDefaults.enqueueLimit = 2;
        hoisted.buildSportsLibReparseJobId
            .mockReturnValueOnce('job-e1')
            .mockReturnValueOnce('job-e2');
        hoisted.userEventsByUID.set('u1', [
            createEventDoc('u1', 'e1', { originalFile: { path: 'first.fit' } }),
            createEventDoc('u1', 'e2', { originalFile: { path: 'second.fit' } }),
        ]);

        await (scheduleSportsLibReparseScan as any)({});

        const firstCallArgs = hoisted.enqueueSportsLibReparseTask.mock.calls[0];
        const secondCallArgs = hoisted.enqueueSportsLibReparseTask.mock.calls[1];
        expect(firstCallArgs).toEqual(['job-e1']);
        expect(secondCallArgs[0]).toBe('job-e2');
        expect(secondCallArgs[1]).toBeGreaterThanOrEqual(2);
        expect(secondCallArgs[1]).toBeLessThanOrEqual(10);
    });

    it('should use the same bounded dynamic enqueue delay in global mode', async () => {
        hoisted.runtimeDefaults.uidAllowlist = null;
        hoisted.runtimeDefaults.enqueueLimit = 2;
        hoisted.buildSportsLibReparseJobId.mockImplementation((_uid: string, eventId: string) => `job-${eventId}`);

        const eventRefOne = createEventRef('u1', 'e1', { originalFile: { path: 'x.fit' } });
        const eventRefTwo = createEventRef('u1', 'e2', { originalFile: { path: 'y.fit' } });
        hoisted.processingDocs.push(
            createProcessingDoc(eventRefOne, {
                sportsLibVersion: '9.0.0',
                sportsLibVersionCode: 9_000_000,
            }),
            createProcessingDoc(eventRefTwo, {
                sportsLibVersion: '9.0.0',
                sportsLibVersionCode: 9_000_000,
            }),
        );

        await (scheduleSportsLibReparseScan as any)({});

        const firstCallArgs = hoisted.enqueueSportsLibReparseTask.mock.calls[0];
        const secondCallArgs = hoisted.enqueueSportsLibReparseTask.mock.calls[1];
        expect(firstCallArgs).toEqual(['job-e1']);
        expect(secondCallArgs[0]).toBe('job-e2');
        expect(secondCallArgs[1]).toBeGreaterThanOrEqual(2);
        expect(secondCallArgs[1]).toBeLessThanOrEqual(10);
    });

    it('should apply tuple cursor startAfter in global mode', async () => {
        hoisted.runtimeDefaults.scanLimit = 1;
        const eventRefOne = createEventRef('u1', 'e1', { originalFile: { path: 'x.fit' } });
        const eventRefTwo = createEventRef('u1', 'e2', { originalFile: { path: 'x.fit' } });
        hoisted.processingDocs.push(
            createProcessingDoc(eventRefOne, { sportsLibVersion: '9.0.0', sportsLibVersionCode: 9_000_000 }),
            createProcessingDoc(eventRefTwo, { sportsLibVersion: '9.0.0', sportsLibVersionCode: 9_000_000 }),
        );
        hoisted.checkpointGet.mockResolvedValue({
            data: () => ({
                cursorProcessingDocPath: `${eventRefOne.path}/metaData/processing`,
                cursorProcessingVersionCode: 9_000_000,
            }),
        });

        await (scheduleSportsLibReparseScan as any)({});

        const finalCheckpointPayload = hoisted.checkpointSet.mock.calls[hoisted.checkpointSet.mock.calls.length - 1][0];
        expect(finalCheckpointPayload.cursorProcessingDocPath).toBe(`${eventRefTwo.path}/metaData/processing`);
        expect(finalCheckpointPayload.cursorProcessingVersionCode).toBe(9_000_000);
    });

    it('restarts a global scan when its persisted cursor tuple is malformed', async () => {
        const eventRef = createEventRef('u1', 'e1', { originalFile: { path: 'x.fit' } });
        hoisted.processingDocs.push(createProcessingDoc(eventRef, {
            sportsLibVersion: '9.0.0',
            sportsLibVersionCode: 9_000_000,
        }));
        hoisted.checkpointGet.mockResolvedValue({
            data: () => ({
                cursorProcessingDocPath: 'not-an-event-processing-path',
                cursorProcessingVersionCode: 9_000_000,
            }),
        });

        await (scheduleSportsLibReparseScan as any)({});

        expect(hoisted.loggerWarn).toHaveBeenCalledWith(
            '[sports-lib-reparse] Invalid global checkpoint cursor; restarting from the beginning.',
        );
        expect(hoisted.enqueueSportsLibReparseTask).toHaveBeenCalledWith('job-1');
    });

    it('should mark pass complete when processing scan returns no docs', async () => {
        await (scheduleSportsLibReparseScan as any)({});

        const finalCheckpointPayload = hoisted.checkpointSet.mock.calls[hoisted.checkpointSet.mock.calls.length - 1][0];
        expect(finalCheckpointPayload.cursorProcessingDocPath).toBeNull();
        expect(finalCheckpointPayload.cursorProcessingVersionCode).toBeNull();
        expect(finalCheckpointPayload.lastPassCompletedAt).toBe('SERVER_TIMESTAMP');
        expect(finalCheckpointPayload.lastScanCount).toBe(0);
        expect(finalCheckpointPayload.lastEnqueuedCount).toBe(0);
    });

    it('should skip malformed processing metadata and continue scanning', async () => {
        const malformedRef = createEventRef('u1', 'bad', { originalFile: { path: 'x.fit' } });
        const validRef = createEventRef('u1', 'good', { originalFile: { path: 'y.fit' } });
        hoisted.processingDocs.push(
            createProcessingDoc(malformedRef, { sportsLibVersion: '9.0.0', sportsLibVersionCode: 123 }),
            createProcessingDoc(validRef, { sportsLibVersion: '9.0.1', sportsLibVersionCode: 9_000_001 }),
        );

        await (scheduleSportsLibReparseScan as any)({});

        expect(hoisted.enqueueSportsLibReparseTask).toHaveBeenCalledTimes(1);
        expect(hoisted.loggerWarn).toHaveBeenCalledWith(
            '[sports-lib-reparse] Mismatched processing metadata version/code; skipping doc.',
            expect.objectContaining({
                processingDocPath: `${malformedRef.path}/metaData/processing`,
            }),
        );
    });

    it('should process only allowlisted users in override mode', async () => {
        hoisted.runtimeDefaults.uidAllowlist = ['u1'];
        hoisted.userEventsByUID.set('u1', [createEventDoc('u1', 'e1', { originalFile: { path: 'x.fit' } })]);
        hoisted.userEventsByUID.set('u2', [createEventDoc('u2', 'e2', { originalFile: { path: 'x.fit' } })]);

        await (scheduleSportsLibReparseScan as any)({});

        expect(hoisted.collectionGroup).not.toHaveBeenCalled();
        expect(hoisted.shouldEventBeReparsed).toHaveBeenCalledTimes(1);
    });

    it('restarts a targeted user scan when its persisted cursor is malformed', async () => {
        hoisted.runtimeDefaults.uidAllowlist = ['u1'];
        hoisted.checkpointGet.mockResolvedValue({
            data: () => ({
                overrideCursorByUid: { u1: { malformed: true } },
            }),
        });
        hoisted.userEventsByUID.set('u1', [createEventDoc('u1', 'e1', { originalFile: { path: 'x.fit' } })]);

        await (scheduleSportsLibReparseScan as any)({});

        expect(hoisted.loggerWarn).toHaveBeenCalledWith(
            '[sports-lib-reparse] Invalid targeted checkpoint cursor; restarting user scan.',
            { uid: 'u1' },
        );
        expect(hoisted.enqueueSportsLibReparseTask).toHaveBeenCalledWith('job-1');
    });

    it('should skip override candidate when shouldEventBeReparsed returns false', async () => {
        hoisted.runtimeDefaults.uidAllowlist = ['u1'];
        hoisted.shouldEventBeReparsed.mockResolvedValueOnce(false);
        hoisted.userEventsByUID.set('u1', [createEventDoc('u1', 'e1', { originalFile: { path: 'x.fit' } })]);

        await (scheduleSportsLibReparseScan as any)({});

        expect(hoisted.enqueueSportsLibReparseTask).not.toHaveBeenCalled();
    });

    it('should skip override candidate when shouldEventBeReparsed throws non-Error value', async () => {
        hoisted.runtimeDefaults.uidAllowlist = ['u1'];
        hoisted.shouldEventBeReparsed.mockRejectedValueOnce('broken-metadata');
        hoisted.userEventsByUID.set('u1', [createEventDoc('u1', 'e1', { originalFile: { path: 'x.fit' } })]);

        await (scheduleSportsLibReparseScan as any)({});

        expect(hoisted.enqueueSportsLibReparseTask).not.toHaveBeenCalled();
        expect(hoisted.loggerWarn).toHaveBeenCalledWith(
            '[sports-lib-reparse] Invalid processing metadata; skipping event candidate.',
            expect.objectContaining({
                eventPath: 'users/u1/events/e1',
                error: 'broken-metadata',
            }),
        );
    });

    it('should skip override candidate when event path cannot be parsed', async () => {
        hoisted.runtimeDefaults.uidAllowlist = ['u1'];
        hoisted.userEventsByUID.set('u1', [{
            id: 'bad',
            ref: { path: 'bad/path', collection: vi.fn(() => ({ doc: vi.fn(() => ({ get: vi.fn() })) })) },
            data: () => ({ originalFile: { path: 'x.fit' } }),
        }]);

        await (scheduleSportsLibReparseScan as any)({});

        expect(hoisted.enqueueSportsLibReparseTask).not.toHaveBeenCalled();
    });

    it('should skip override candidate when reparseStatus already marked NO_ORIGINAL_FILES for current target', async () => {
        hoisted.runtimeDefaults.uidAllowlist = ['u1'];
        hoisted.userEventsByUID.set('u1', [createEventDoc(
            'u1',
            'e1',
            { originalFile: { path: 'x.fit' } },
            {
                status: 'skipped',
                reason: 'NO_ORIGINAL_FILES',
                targetSportsLibVersion: TARGET_SPORTS_LIB_VERSION,
            },
        )]);

        await (scheduleSportsLibReparseScan as any)({});

        expect(hoisted.enqueueSportsLibReparseTask).not.toHaveBeenCalled();
    });

    it.each([false, true])('checks non-activity sources across releases and retries replaced files (changed=%s)', async changed => {
        const sources = [{ path: 'users/u1/events/e1/original.fit' }];

        const assessment = { schemaVersion: 1, sourceFingerprint: sourceReferenceFingerprint(sources), sources: [
            { path: sources[0].path, bucket: 'quantified-self-io', generation: '1', md5: 'checksum', sha256: 'hash', kind: 'route' },
        ] };

        hoisted.sourceMetadata.mockResolvedValue([{ generation: changed ? '2' : '1', md5Hash: 'checksum' }]);
        hoisted.runtimeDefaults.uidAllowlist = ['u1'];
        hoisted.existingJobsById.set('job-1', { status: 'completed', skipReason: 'ROUTE_SOURCE', attemptCount: 1 });
        hoisted.userEventsByUID.set('u1', [createEventDoc('u1', 'e1', { originalFiles: sources }, {
            status: 'skipped', reason: 'ROUTE_SOURCE', targetSportsLibVersion: '0.0.1', nonActivitySources: assessment,
        })]);
        await (scheduleSportsLibReparseScan as any)({});
        expect(hoisted.sourceMetadata).toHaveBeenCalledTimes(1);

        if (changed) {
            expect(hoisted.enqueueSportsLibReparseTask).toHaveBeenCalledWith('job-1', { taskNameSuffix: 'source-1' });
            expect(hoisted.jobSet).toHaveBeenCalledWith('job-1', expect.objectContaining({ sourceRetryGeneration: 1 }), { merge: true });
        }
        else {
            expect(hoisted.enqueueSportsLibReparseTask).not.toHaveBeenCalled();
            expect(hoisted.jobSet).not.toHaveBeenCalled();
        }
    });

    it.each(['normal', 'heavy'])('preserves the replacement task generation after an enqueue failure (%s)', async tier => {
        hoisted.runtimeDefaults.uidAllowlist = ['u1'];
        hoisted.resolveSportsLibReparseRoutingDecision.mockReturnValue({ processingTier: tier, eventDurationMs: null });
        hoisted.existingJobsById.set('job-1', { status: 'failed', sourceRetryGeneration: 2, attemptCount: 1 });
        hoisted.userEventsByUID.set('u1', [createEventDoc('u1', 'e1', { originalFile: { path: 'replacement.fit' } })]);
        await (scheduleSportsLibReparseScan as any)({});
        expect(tier === 'heavy' ? hoisted.enqueueSportsLibReparseHeavyTask : hoisted.enqueueSportsLibReparseTask)
            .toHaveBeenCalledWith('job-1', { taskNameSuffix: 'source-2' });
        expect(hoisted.jobSet).toHaveBeenCalledWith('job-1', expect.objectContaining({ sourceRetryGeneration: 2 }), { merge: true });
    });

    it('advances the task generation for another replacement of a completed skip', async () => {
        hoisted.runtimeDefaults.uidAllowlist = ['u1'];
        hoisted.existingJobsById.set('job-1', { status: 'completed', skipReason: 'MONITORING_SOURCE', sourceRetryGeneration: 2, attemptCount: 3 });
        hoisted.userEventsByUID.set('u1', [createEventDoc('u1', 'e1', { originalFile: { path: 'replacement.fit' } })]);
        await (scheduleSportsLibReparseScan as any)({});
        expect(hoisted.enqueueSportsLibReparseTask).toHaveBeenCalledWith('job-1', { taskNameSuffix: 'source-3' });
    });

    it('should skip override candidate when reparseStatus has a terminal failure for current target', async () => {
        hoisted.runtimeDefaults.uidAllowlist = ['u1'];
        hoisted.userEventsByUID.set('u1', [createEventDoc(
            'u1',
            'e1',
            { originalFile: { path: 'x.fit' } },
            {
                status: 'failed',
                targetSportsLibVersion: TARGET_SPORTS_LIB_VERSION,
                lastError: 'Event e1 was not found for user u1',
            },
        )]);

        await (scheduleSportsLibReparseScan as any)({});

        expect(hoisted.isSportsLibReparseTerminalFailureMessage).toHaveBeenCalledWith('Event e1 was not found for user u1');
        expect(hoisted.jobSet).not.toHaveBeenCalled();
        expect(hoisted.enqueueSportsLibReparseTask).not.toHaveBeenCalled();
    });

    it('should requeue failed existing jobs and preserve createdAt from existing record', async () => {
        hoisted.runtimeDefaults.uidAllowlist = ['u1'];
        hoisted.existingJobsById.set('job-1', {
            status: 'failed',
            createdAt: 'EXISTING_CREATED_AT',
            attemptCount: 5,
        });
        hoisted.userEventsByUID.set('u1', [createEventDoc('u1', 'e1', { originalFile: { path: 'x.fit' } })]);

        await (scheduleSportsLibReparseScan as any)({});

        const pendingWriteCall = hoisted.jobSet.mock.calls.find((call: any[]) => call[0] === 'job-1');
        expect(pendingWriteCall?.[1]).toEqual(expect.objectContaining({
            createdAt: 'EXISTING_CREATED_AT',
            attemptCount: 5,
        }));
        expect(hoisted.enqueueSportsLibReparseTask).toHaveBeenCalledWith('job-1');
    });

    it('should not requeue terminal failed existing jobs', async () => {
        hoisted.runtimeDefaults.uidAllowlist = ['u1'];
        hoisted.existingJobsById.set('job-1', {
            status: 'failed',
            terminalFailure: true,
            lastError: 'Event e1 was not found for user u1',
        });
        hoisted.userEventsByUID.set('u1', [createEventDoc('u1', 'e1', { originalFile: { path: 'x.fit' } })]);

        await (scheduleSportsLibReparseScan as any)({});

        expect(hoisted.jobSet).not.toHaveBeenCalledWith(
            'job-1',
            expect.objectContaining({ status: 'pending' }),
            { merge: true },
        );
        expect(hoisted.enqueueSportsLibReparseTask).not.toHaveBeenCalled();
    });

    it('should not requeue pre-marker terminal failed jobs without the terminal marker', async () => {
        hoisted.runtimeDefaults.uidAllowlist = ['u1'];
        hoisted.existingJobsById.set('job-1', {
            status: 'failed',
            lastError: 'Event e1 was not found for user u1',
        });
        hoisted.userEventsByUID.set('u1', [createEventDoc('u1', 'e1', { originalFile: { path: 'x.fit' } })]);

        await (scheduleSportsLibReparseScan as any)({});

        expect(hoisted.isSportsLibReparseTerminalFailureMessage).toHaveBeenCalledWith('Event e1 was not found for user u1');
        expect(hoisted.enqueueSportsLibReparseTask).not.toHaveBeenCalled();
    });

    it('should keep previous override cursor when enqueue limit is already reached at UID loop start', async () => {
        hoisted.runtimeDefaults.uidAllowlist = ['u1'];
        hoisted.runtimeDefaults.enqueueLimit = 0;
        hoisted.checkpointGet.mockResolvedValue({
            data: () => ({
                overrideCursorByUid: {
                    u1: 'existing-cursor',
                },
            }),
        });

        await (scheduleSportsLibReparseScan as any)({});

        const finalCheckpointPayload = hoisted.checkpointSet.mock.calls[hoisted.checkpointSet.mock.calls.length - 1][0];
        expect(finalCheckpointPayload.overrideCursorByUid).toEqual({ u1: 'existing-cursor' });
    });

    it('should keep previous override cursor when no remaining scan budget is left', async () => {
        hoisted.runtimeDefaults.uidAllowlist = ['u1', 'u2'];
        hoisted.runtimeDefaults.scanLimit = 1;
        hoisted.checkpointGet.mockResolvedValue({
            data: () => ({
                overrideCursorByUid: {
                    u1: 'cursor-u1',
                    u2: 'cursor-u2',
                },
            }),
        });
        hoisted.userEventsByUID.set('u1', [createEventDoc('u1', 'e1', { originalFile: { path: 'x.fit' } })]);
        hoisted.userEventsByUID.set('u2', [createEventDoc('u2', 'e2', { originalFile: { path: 'x.fit' } })]);

        await (scheduleSportsLibReparseScan as any)({});

        const finalCheckpointPayload = hoisted.checkpointSet.mock.calls[hoisted.checkpointSet.mock.calls.length - 1][0];
        expect(finalCheckpointPayload.overrideCursorByUid).toEqual({
            u1: 'e1',
            u2: 'cursor-u2',
        });
    });

    it('should apply override per-UID startAfter cursor when present', async () => {
        hoisted.runtimeDefaults.uidAllowlist = ['u1'];
        hoisted.checkpointGet.mockResolvedValue({
            data: () => ({
                overrideCursorByUid: {
                    u1: 'e1',
                },
            }),
        });
        hoisted.userEventsByUID.set('u1', [
            createEventDoc('u1', 'e1', { originalFile: { path: 'first.fit' } }),
            createEventDoc('u1', 'e2', { originalFile: { path: 'second.fit' } }),
        ]);

        await (scheduleSportsLibReparseScan as any)({});

        expect(hoisted.shouldEventBeReparsed).toHaveBeenCalledTimes(1);
        expect(hoisted.enqueueSportsLibReparseTask).toHaveBeenCalledWith('job-1');
    });

    it('should set override cursor to null when user page is empty', async () => {
        hoisted.runtimeDefaults.uidAllowlist = ['u1'];

        await (scheduleSportsLibReparseScan as any)({});

        const finalCheckpointPayload = hoisted.checkpointSet.mock.calls[hoisted.checkpointSet.mock.calls.length - 1][0];
        expect(finalCheckpointPayload.overrideCursorByUid).toEqual({ u1: null });
    });

    it('should store last processed override cursor when page is full and enqueue limit is not reached', async () => {
        hoisted.runtimeDefaults.uidAllowlist = ['u1'];
        hoisted.runtimeDefaults.scanLimit = 2;
        hoisted.userEventsByUID.set('u1', [
            createEventDoc('u1', 'e1', { originalFile: { path: 'x.fit' } }),
            createEventDoc('u1', 'e2', { originalFile: { path: 'x.fit' } }),
        ]);

        await (scheduleSportsLibReparseScan as any)({});

        const finalCheckpointPayload = hoisted.checkpointSet.mock.calls[hoisted.checkpointSet.mock.calls.length - 1][0];
        expect(finalCheckpointPayload.overrideCursorByUid).toEqual({ u1: 'e2' });
    });

    it('should preserve previous override cursor when enqueue limit is hit before processing any event in a page', async () => {
        hoisted.runtimeDefaults.uidAllowlist = ['u1'];
        hoisted.runtimeDefaults.enqueueLimit = 0;
        hoisted.checkpointGet.mockResolvedValue({
            data: () => ({
                overrideCursorByUid: {
                    u1: 'cursor-before-page',
                },
            }),
        });
        hoisted.userEventsByUID.set('u1', [
            createEventDoc('u1', 'e1', { originalFile: { path: 'x.fit' } }),
        ]);

        await (scheduleSportsLibReparseScan as any)({});

        const finalCheckpointPayload = hoisted.checkpointSet.mock.calls[hoisted.checkpointSet.mock.calls.length - 1][0];
        expect(finalCheckpointPayload.overrideCursorByUid).toEqual({ u1: 'cursor-before-page' });
    });

    it('should mark missing-source events as skipped', async () => {
        const eventRef = createEventRef('u1', 'e1', {});
        hoisted.processingDocs.push(createProcessingDoc(eventRef, {
            sportsLibVersion: '9.0.0',
            sportsLibVersionCode: 9_000_000,
        }));
        hoisted.extractSourceFiles.mockReturnValue([]);

        await (scheduleSportsLibReparseScan as any)({});

        expect(hoisted.writeReparseStatus).toHaveBeenCalledWith('u1', 'e1', expect.objectContaining({
            status: 'skipped',
            reason: 'NO_ORIGINAL_FILES',
        }));
        expect(hoisted.enqueueSportsLibReparseTask).not.toHaveBeenCalled();
    });

    it('should skip missing-source status writes when guarded persistence detects account deletion', async () => {
        const deletionSkipError = new Error('Skipping event write for deleted user.');
        deletionSkipError.name = 'EventWriteSkippedForDeletedUserError';
        const eventRef = createEventRef('u1', 'e1', {});
        hoisted.processingDocs.push(createProcessingDoc(eventRef, {
            sportsLibVersion: '9.0.0',
            sportsLibVersionCode: 9_000_000,
        }));
        hoisted.extractSourceFiles.mockReturnValue([]);
        hoisted.writeReparseStatus.mockRejectedValueOnce(deletionSkipError);

        await (scheduleSportsLibReparseScan as any)({});

        expect(hoisted.writeReparseStatus).toHaveBeenCalledWith('u1', 'e1', expect.objectContaining({
            status: 'skipped',
            reason: 'NO_ORIGINAL_FILES',
        }));
        expect(hoisted.jobSet).not.toHaveBeenCalled();
        expect(hoisted.enqueueSportsLibReparseTask).not.toHaveBeenCalled();
    });

    it.each([false, true])('skips missing-source status during deletion or for sealed events (demo %s)', async syntheticDemo => {
        const eventRef = createEventRef('u1', 'e1', { syntheticDemo });
        hoisted.processingDocs.push(createProcessingDoc(eventRef, {
            sportsLibVersion: '9.0.0',
            sportsLibVersionCode: 9_000_000,
        }));
        hoisted.extractSourceFiles.mockReturnValue([]);
        hoisted.getUserDeletionGuardState.mockResolvedValue({
            userExists: true,
            deletionInProgress: !syntheticDemo,
            shouldSkip: !syntheticDemo,
        });

        await (scheduleSportsLibReparseScan as any)({});

        expect(hoisted.writeReparseStatus).not.toHaveBeenCalled();
        expect(hoisted.jobSet).not.toHaveBeenCalled();
        expect(hoisted.enqueueSportsLibReparseTask).not.toHaveBeenCalled();
    });

    it('should skip job writes and task enqueue when account deletion is active before job creation', async () => {
        const eventRef = createEventRef('u1', 'e1', { originalFile: { path: 'x.fit' } });
        hoisted.processingDocs.push(createProcessingDoc(eventRef, {
            sportsLibVersion: '9.0.0',
            sportsLibVersionCode: 9_000_000,
        }));
        hoisted.getUserDeletionGuardState.mockResolvedValueOnce({
            userExists: false,
            deletionInProgress: false,
            shouldSkip: true,
        });

        await (scheduleSportsLibReparseScan as any)({});

        expect(hoisted.writeReparseStatus).not.toHaveBeenCalled();
        expect(hoisted.jobSet).not.toHaveBeenCalled();
        expect(hoisted.enqueueSportsLibReparseTask).not.toHaveBeenCalled();
    });

    it('should skip task enqueue when account deletion starts after the job write', async () => {
        const eventRef = createEventRef('u1', 'e1', { originalFile: { path: 'x.fit' } });
        hoisted.processingDocs.push(createProcessingDoc(eventRef, {
            sportsLibVersion: '9.0.0',
            sportsLibVersionCode: 9_000_000,
        }));
        hoisted.getUserDeletionGuardState
            .mockResolvedValueOnce({
                userExists: true,
                deletionInProgress: false,
                shouldSkip: false,
            })
            .mockResolvedValueOnce({
                userExists: true,
                deletionInProgress: true,
                shouldSkip: true,
            });

        await (scheduleSportsLibReparseScan as any)({});

        expect(hoisted.jobSet).toHaveBeenCalledWith(
            'job-1',
            expect.objectContaining({ status: 'pending' }),
            { merge: true },
        );
        expect(hoisted.recursiveDelete).toHaveBeenCalledWith(expect.objectContaining({
            path: 'sportsLibReparseJobs/job-1',
        }));
        expect(hoisted.enqueueSportsLibReparseTask).not.toHaveBeenCalled();
    });

    it('should skip enqueue when existing job is pending', async () => {
        const eventRef = createEventRef('u1', 'e1', { originalFile: { path: 'x.fit' } });
        hoisted.processingDocs.push(createProcessingDoc(eventRef, {
            sportsLibVersion: '9.0.0',
            sportsLibVersionCode: 9_000_000,
        }));
        hoisted.existingJobsById.set('job-1', { status: 'pending' });

        await (scheduleSportsLibReparseScan as any)({});

        expect(hoisted.enqueueSportsLibReparseTask).not.toHaveBeenCalled();
    });

    it('should treat a superseded existing job as settled', async () => {
        const eventRef = createEventRef('u1', 'e1', { originalFile: { path: 'x.fit' } });
        hoisted.processingDocs.push(createProcessingDoc(eventRef, {
            sportsLibVersion: '9.0.0',
            sportsLibVersionCode: 9_000_000,
        }));
        hoisted.existingJobsById.set('job-1', { status: 'superseded' });

        await (scheduleSportsLibReparseScan as any)({});

        expect(hoisted.jobSet).not.toHaveBeenCalled();
        expect(hoisted.enqueueSportsLibReparseTask).not.toHaveBeenCalled();
        expect(hoisted.enqueueSportsLibReparseHeavyTask).not.toHaveBeenCalled();
    });

    it('should enqueue candidates without entitlement filtering', async () => {
        const eventRef = createEventRef('u1', 'e1', { originalFile: { path: 'x.fit' } });
        hoisted.processingDocs.push(createProcessingDoc(eventRef, {
            sportsLibVersion: '9.0.0',
            sportsLibVersionCode: 9_000_000,
        }));

        await (scheduleSportsLibReparseScan as any)({});

        expect(hoisted.enqueueSportsLibReparseTask).toHaveBeenCalledWith('job-1');
    });

    it('should skip defensively when returned processing doc has version code at-or-above target', async () => {
        const eventRef = createEventRef('u1', 'e1', { originalFile: { path: 'x.fit' } });

        const processingDoc = createProcessingDoc(eventRef, {
            sportsLibVersion: TARGET_SPORTS_LIB_VERSION,
            sportsLibVersionCode: TARGET_SPORTS_LIB_VERSION_CODE,
        });

        hoisted.collectionGroup.mockImplementationOnce((path: string) => {
            if (path !== 'metaData') {
                throw new Error(`Unexpected collectionGroup path: ${path}`);
            }

            const q: any = {
                where: vi.fn().mockReturnThis(),
                orderBy: vi.fn().mockReturnThis(),
                limit: vi.fn().mockReturnThis(),
                startAfter: vi.fn().mockReturnThis(),
                get: vi.fn(async () => ({
                    empty: false,
                    size: 1,
                    docs: [processingDoc],
                })),
            };

            return q;
        });

        await (scheduleSportsLibReparseScan as any)({});

        expect(hoisted.enqueueSportsLibReparseTask).not.toHaveBeenCalled();
        const finalCheckpointPayload = hoisted.checkpointSet.mock.calls[hoisted.checkpointSet.mock.calls.length - 1][0];
        expect(finalCheckpointPayload.lastScanCount).toBe(1);
        expect(finalCheckpointPayload.lastEnqueuedCount).toBe(0);
    });

    it('should skip non-processing metadata docs from global candidate query', async () => {
        const eventRef = createEventRef('u1', 'e1', { originalFile: { path: 'x.fit' } });
        hoisted.processingDocs.push({
            ref: {
                path: `${eventRef.path}/metaData/customMetadataDoc`,
                parent: {
                    parent: eventRef,
                },
            },
            data: () => ({
                processingEntity: 'event',
                sportsLibVersion: '9.0.0',
                sportsLibVersionCode: 9_000_000,
            }),
        });

        await (scheduleSportsLibReparseScan as any)({});

        expect(hoisted.enqueueSportsLibReparseTask).not.toHaveBeenCalled();
        expect(hoisted.loggerWarn).toHaveBeenCalledWith(
            '[sports-lib-reparse] Skipping metadata doc outside event processing path.',
            expect.objectContaining({
                processingDocPath: `${eventRef.path}/metaData/customMetadataDoc`,
            }),
        );
    });

    it('should skip route processing metadata docs from global event candidate query', async () => {
        hoisted.processingDocs.push({
            ref: {
                path: 'users/u1/routes/r1/metaData/processing',
                parent: {
                    parent: {
                        path: 'users/u1/routes/r1',
                        get: vi.fn(async () => ({ exists: true, data: () => ({ originalFile: { path: 'route.gpx' } }) })),
                    },
                },
            },
            data: () => ({
                processingEntity: 'route',
                sportsLibVersion: '9.0.0',
                sportsLibVersionCode: 9_000_000,
            }),
        });

        await (scheduleSportsLibReparseScan as any)({});

        expect(hoisted.enqueueSportsLibReparseTask).not.toHaveBeenCalled();
        expect(hoisted.loggerWarn).not.toHaveBeenCalledWith(
            '[sports-lib-reparse] Skipping metadata doc outside event processing path.',
            expect.objectContaining({ processingDocPath: 'users/u1/routes/r1/metaData/processing' }),
        );
    });

    it('should skip global processing docs when semver conversion throws', async () => {
        const eventRef = createEventRef('u1', 'e1', { originalFile: { path: 'x.fit' } });
        hoisted.processingDocs.push(createProcessingDoc(eventRef, {
            sportsLibVersion: 'bad-version',
            sportsLibVersionCode: 9_000_000,
        }));
        hoisted.sportsLibVersionToCode.mockImplementationOnce(() => {
            throw new Error('bad semver');
        });

        await (scheduleSportsLibReparseScan as any)({});

        expect(hoisted.enqueueSportsLibReparseTask).not.toHaveBeenCalled();
        expect(hoisted.loggerWarn).toHaveBeenCalledWith(
            '[sports-lib-reparse] Invalid processing metadata; skipping doc.',
            expect.objectContaining({
                sportsLibVersion: 'bad-version',
                error: 'bad semver',
            }),
        );
    });

    it('should skip global processing docs when parent event reference is missing', async () => {
        hoisted.processingDocs.push({
            ref: {
                path: 'users/u1/events/e1/metaData/processing',
                parent: {
                    parent: null,
                },
            },
            data: () => ({
                processingEntity: 'event',
                sportsLibVersion: '9.0.0',
                sportsLibVersionCode: 9_000_000,
            }),
        });

        await (scheduleSportsLibReparseScan as any)({});

        expect(hoisted.enqueueSportsLibReparseTask).not.toHaveBeenCalled();
        expect(hoisted.loggerWarn).toHaveBeenCalledWith(
            '[sports-lib-reparse] Could not resolve parent event from processing metadata path.',
            expect.objectContaining({
                processingDocPath: 'users/u1/events/e1/metaData/processing',
            }),
        );
    });

    it('should skip stale processing docs whose parent event no longer exists', async () => {
        const staleEventRef = createEventRef('u1', 'deleted', { originalFile: { path: 'x.fit' } });
        staleEventRef.get = vi.fn(async () => ({ exists: false, data: () => ({}) }));
        hoisted.processingDocs.push(createProcessingDoc(staleEventRef, {
            sportsLibVersion: '9.0.0',
            sportsLibVersionCode: 9_000_000,
        }));

        await (scheduleSportsLibReparseScan as any)({});

        expect(hoisted.enqueueSportsLibReparseTask).not.toHaveBeenCalled();
        expect(hoisted.loggerWarn).toHaveBeenCalledWith(
            '[sports-lib-reparse] Skipping stale processing metadata because parent event is missing.',
            expect.objectContaining({
                processingDocPath: `${staleEventRef.path}/metaData/processing`,
                eventPath: staleEventRef.path,
            }),
        );
    });

    it('should log and rethrow processing metadata candidate failures', async () => {
        hoisted.buildSportsLibReparseJobId.mockImplementation((_uid: string, eventId: string) => `job-${eventId}`);

        const successEventRef = createEventRef('u1', 'e1', { originalFile: { path: 'success.fit' } });
        const failingEventRef = createEventRef('u1', 'e2', { originalFile: { path: 'broken.fit' } });
        failingEventRef.get = vi.fn(async () => {
            throw new Error('candidate-failed');
        });

        hoisted.processingDocs.push(
            createProcessingDoc(successEventRef, {
                sportsLibVersion: '9.0.0',
                sportsLibVersionCode: 9_000_000,
            }),
            createProcessingDoc(failingEventRef, {
                sportsLibVersion: '9.0.0',
                sportsLibVersionCode: 9_000_000,
            }),
        );

        await expect((scheduleSportsLibReparseScan as any)({})).rejects.toThrow('candidate-failed');
        expect(hoisted.loggerError).toHaveBeenCalledWith(
            '[sports-lib-reparse] Failed to process candidate from processing metadata scan.',
            expect.objectContaining({
                processingDocPath: `${failingEventRef.path}/metaData/processing`,
                eventPath: failingEventRef.path,
                error: 'candidate-failed',
            }),
        );
    });

    it('should mark job as failed when task enqueue fails', async () => {
        const eventRef = createEventRef('u1', 'e1', { originalFile: { path: 'x.fit' } });
        hoisted.processingDocs.push(createProcessingDoc(eventRef, {
            sportsLibVersion: '9.0.0',
            sportsLibVersionCode: 9_000_000,
        }));
        hoisted.enqueueSportsLibReparseTask.mockRejectedValueOnce(new Error('enqueue-failed'));

        await expect((scheduleSportsLibReparseScan as any)({})).rejects.toThrow('enqueue-failed');
        expect(hoisted.jobSet).toHaveBeenCalledWith(
            'job-1',
            expect.objectContaining({
                status: 'failed',
                lastError: 'enqueue-failed',
            }),
            { merge: true },
        );
    });

    it('should mark job as failed when task creation returns false', async () => {
        const eventRef = createEventRef('u1', 'e1', { originalFile: { path: 'x.fit' } });
        hoisted.processingDocs.push(createProcessingDoc(eventRef, {
            sportsLibVersion: '9.0.0',
            sportsLibVersionCode: 9_000_000,
        }));
        hoisted.enqueueSportsLibReparseTask.mockResolvedValueOnce(false);

        await (scheduleSportsLibReparseScan as any)({});

        expect(hoisted.jobSet).toHaveBeenNthCalledWith(
            1,
            'job-1',
            expect.objectContaining({ status: 'pending' }),
            { merge: true },
        );
        expect(hoisted.jobSet).toHaveBeenNthCalledWith(
            2,
            'job-1',
            expect.objectContaining({
                status: 'failed',
                lastError: 'Cloud Task was not created because a task name already exists for job job-1.',
                enqueuedAt: 'DELETE_FIELD',
            }),
            { merge: true },
        );
    });

    it('should delete pending job when deletion starts after task creation returns false', async () => {
        const eventRef = createEventRef('u1', 'e1', { originalFile: { path: 'x.fit' } });
        hoisted.processingDocs.push(createProcessingDoc(eventRef, {
            sportsLibVersion: '9.0.0',
            sportsLibVersionCode: 9_000_000,
        }));
        hoisted.enqueueSportsLibReparseTask.mockResolvedValueOnce(false);
        hoisted.getUserDeletionGuardState
            .mockResolvedValueOnce({
                userExists: true,
                deletionInProgress: false,
                shouldSkip: false,
            })
            .mockResolvedValueOnce({
                userExists: true,
                deletionInProgress: false,
                shouldSkip: false,
            })
            .mockResolvedValueOnce({
                userExists: true,
                deletionInProgress: true,
                shouldSkip: true,
            });

        await (scheduleSportsLibReparseScan as any)({});

        expect(hoisted.jobSet).toHaveBeenCalledTimes(1);
        expect(hoisted.jobSet).toHaveBeenCalledWith(
            'job-1',
            expect.objectContaining({ status: 'pending' }),
            { merge: true },
        );
        expect(hoisted.recursiveDelete).toHaveBeenCalledWith(expect.objectContaining({
            path: 'sportsLibReparseJobs/job-1',
        }));
    });

    it('should delete pending job when deletion starts after enqueue failure', async () => {
        const eventRef = createEventRef('u1', 'e1', { originalFile: { path: 'x.fit' } });
        hoisted.processingDocs.push(createProcessingDoc(eventRef, {
            sportsLibVersion: '9.0.0',
            sportsLibVersionCode: 9_000_000,
        }));
        hoisted.enqueueSportsLibReparseTask.mockRejectedValueOnce(new Error('enqueue-failed'));
        hoisted.getUserDeletionGuardState
            .mockResolvedValueOnce({
                userExists: true,
                deletionInProgress: false,
                shouldSkip: false,
            })
            .mockResolvedValueOnce({
                userExists: true,
                deletionInProgress: false,
                shouldSkip: false,
            })
            .mockResolvedValueOnce({
                userExists: true,
                deletionInProgress: true,
                shouldSkip: true,
            });

        await (scheduleSportsLibReparseScan as any)({});

        expect(hoisted.jobSet).toHaveBeenCalledTimes(1);
        expect(hoisted.jobSet).toHaveBeenCalledWith(
            'job-1',
            expect.objectContaining({ status: 'pending' }),
            { merge: true },
        );
        expect(hoisted.recursiveDelete).toHaveBeenCalledWith(expect.objectContaining({
            path: 'sportsLibReparseJobs/job-1',
        }));
    });

    it('should not advance processing cursor past docs skipped due enqueue limit cap', async () => {
        hoisted.runtimeDefaults.scanLimit = 2;
        hoisted.runtimeDefaults.enqueueLimit = 1;
        hoisted.buildSportsLibReparseJobId.mockImplementation((_uid: string, eventId: string) => `job-${eventId}`);

        const firstEventRef = createEventRef('u1', 'e1', { originalFile: { path: 'first.fit' } });
        const secondEventRef = createEventRef('u1', 'e2', { originalFile: { path: 'second.fit' } });
        hoisted.processingDocs.push(
            createProcessingDoc(firstEventRef, {
                sportsLibVersion: '9.0.0',
                sportsLibVersionCode: 9_000_000,
            }),
            createProcessingDoc(secondEventRef, {
                sportsLibVersion: '9.0.0',
                sportsLibVersionCode: 9_000_000,
            }),
        );

        await (scheduleSportsLibReparseScan as any)({});

        const finalCheckpointPayload = hoisted.checkpointSet.mock.calls[hoisted.checkpointSet.mock.calls.length - 1][0];
        expect(hoisted.enqueueSportsLibReparseTask).toHaveBeenCalledTimes(1);
        expect(finalCheckpointPayload.cursorProcessingDocPath).toBe(`${firstEventRef.path}/metaData/processing`);
        expect(finalCheckpointPayload.lastScanCount).toBe(1);
        expect(finalCheckpointPayload.lastEnqueuedCount).toBe(1);
    });

    it('should not count already-existing Cloud Tasks against enqueue limit', async () => {
        hoisted.runtimeDefaults.scanLimit = 2;
        hoisted.runtimeDefaults.enqueueLimit = 1;
        hoisted.buildSportsLibReparseJobId.mockImplementation((_uid: string, eventId: string) => `job-${eventId}`);
        hoisted.enqueueSportsLibReparseTask
            .mockResolvedValueOnce(false)
            .mockResolvedValueOnce(true);

        const firstEventRef = createEventRef('u1', 'e1', { originalFile: { path: 'first.fit' } });
        const secondEventRef = createEventRef('u1', 'e2', { originalFile: { path: 'second.fit' } });
        hoisted.processingDocs.push(
            createProcessingDoc(firstEventRef, {
                sportsLibVersion: '9.0.0',
                sportsLibVersionCode: 9_000_000,
            }),
            createProcessingDoc(secondEventRef, {
                sportsLibVersion: '9.0.0',
                sportsLibVersionCode: 9_000_000,
            }),
        );

        await (scheduleSportsLibReparseScan as any)({});

        const finalCheckpointPayload = hoisted.checkpointSet.mock.calls[hoisted.checkpointSet.mock.calls.length - 1][0];
        expect(hoisted.enqueueSportsLibReparseTask).toHaveBeenCalledTimes(2);
        expect(finalCheckpointPayload.cursorProcessingDocPath).toBe(`${secondEventRef.path}/metaData/processing`);
        expect(finalCheckpointPayload.lastScanCount).toBe(2);
        expect(finalCheckpointPayload.lastEnqueuedCount).toBe(1);
    });

    it('should persist resumable cursor tuple when full malformed processing page is scanned', async () => {
        hoisted.runtimeDefaults.scanLimit = 2;
        hoisted.runtimeDefaults.enqueueLimit = 100;

        const malformedOneRef = createEventRef('u1', 'bad1', { originalFile: { path: 'bad1.fit' } });
        const malformedTwoRef = createEventRef('u1', 'bad2', { originalFile: { path: 'bad2.fit' } });
        const validLaterRef = createEventRef('u1', 'good3', { originalFile: { path: 'good3.fit' } });
        hoisted.processingDocs.push(
            createProcessingDoc(malformedOneRef, {
                sportsLibVersionCode: 9_000_000,
            }),
            createProcessingDoc(malformedTwoRef, {
                sportsLibVersionCode: 9_000_001,
            }),
            createProcessingDoc(validLaterRef, {
                sportsLibVersion: '9.0.2',
                sportsLibVersionCode: 9_000_002,
            }),
        );

        await (scheduleSportsLibReparseScan as any)({});

        const finalCheckpointPayload = hoisted.checkpointSet.mock.calls[hoisted.checkpointSet.mock.calls.length - 1][0];
        expect(finalCheckpointPayload.cursorProcessingDocPath).toBe(`${malformedTwoRef.path}/metaData/processing`);
        expect(finalCheckpointPayload.cursorProcessingVersionCode).toBe(9_000_001);
        expect(finalCheckpointPayload.lastPassCompletedAt).toBeUndefined();
        expect(hoisted.enqueueSportsLibReparseTask).not.toHaveBeenCalled();
    });

    it('should release reserved enqueue slot when global candidate parent event path is invalid', async () => {
        hoisted.runtimeDefaults.scanLimit = 2;
        hoisted.runtimeDefaults.enqueueLimit = 1;
        hoisted.buildSportsLibReparseJobId.mockImplementation((_uid: string, eventId: string) => `job-${eventId}`);

        const invalidEventRef = {
            path: 'invalid/root',
            get: vi.fn(async () => ({
                exists: true,
                data: () => ({ originalFile: { path: 'invalid.fit' } }),
            })),
        };

        const validEventRef = createEventRef('u1', 'e1', { originalFile: { path: 'valid.fit' } });

        hoisted.processingDocs.push(
            createProcessingDoc(invalidEventRef, {
                sportsLibVersion: '9.0.0',
                sportsLibVersionCode: 9_000_000,
            }),
            createProcessingDoc(validEventRef, {
                sportsLibVersion: '9.0.0',
                sportsLibVersionCode: 9_000_000,
            }),
        );

        await (scheduleSportsLibReparseScan as any)({});

        expect(hoisted.enqueueSportsLibReparseTask).toHaveBeenCalledWith('job-e1');
        const finalCheckpointPayload = hoisted.checkpointSet.mock.calls[hoisted.checkpointSet.mock.calls.length - 1][0];
        expect(finalCheckpointPayload.lastEnqueuedCount).toBe(1);
    });

    it('should reuse released reservation for subsequent valid global candidates after invalid path', async () => {
        hoisted.runtimeDefaults.scanLimit = 3;
        hoisted.runtimeDefaults.enqueueLimit = 2;
        hoisted.buildSportsLibReparseJobId.mockImplementation((_uid: string, eventId: string) => `job-${eventId}`);

        const invalidEventRef = {
            path: 'invalid/root',
            get: vi.fn(async () => ({
                exists: true,
                data: () => ({ originalFile: { path: 'invalid.fit' } }),
            })),
        };

        const validEventRefOne = createEventRef('u1', 'e1', { originalFile: { path: 'valid-1.fit' } });
        const validEventRefTwo = createEventRef('u1', 'e2', { originalFile: { path: 'valid-2.fit' } });

        hoisted.processingDocs.push(
            createProcessingDoc(invalidEventRef, {
                sportsLibVersion: '9.0.0',
                sportsLibVersionCode: 9_000_000,
            }),
            createProcessingDoc(validEventRefOne, {
                sportsLibVersion: '9.0.0',
                sportsLibVersionCode: 9_000_000,
            }),
            createProcessingDoc(validEventRefTwo, {
                sportsLibVersion: '9.0.0',
                sportsLibVersionCode: 9_000_000,
            }),
        );

        await (scheduleSportsLibReparseScan as any)({});

        expect(hoisted.enqueueSportsLibReparseTask).toHaveBeenNthCalledWith(1, 'job-e1');
        expect(hoisted.enqueueSportsLibReparseTask).toHaveBeenNthCalledWith(2, 'job-e2', expect.any(Number));
        const finalCheckpointPayload = hoisted.checkpointSet.mock.calls[hoisted.checkpointSet.mock.calls.length - 1][0];
        expect(finalCheckpointPayload.lastEnqueuedCount).toBe(2);
    });
});
