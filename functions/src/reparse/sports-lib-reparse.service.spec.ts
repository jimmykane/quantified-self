import { ACTIVITY_IDENTITY_CONFLICT_MESSAGE } from '../shared/activity-identity-conflict';
import { describe, it, expect, vi, beforeEach } from 'vitest';

// EventWriter is stubbed in this orchestration suite. The real reservation guard is covered by
// training-load-source-write.spec.ts and the real-writer Firestore lifecycle regressions.
const sourceWriteGuard = vi.hoisted(() => ({ assertCurrent: vi.fn().mockResolvedValue(undefined) }));

vi.mock('../training-load/training-load-source-write', async importOriginal => ({
    ...await importOriginal<typeof import('../training-load/training-load-source-write')>(),
    TrainingLoadSourceWrite: class {
        assertCurrent = sourceWriteGuard.assertCurrent;
        constructor(_uid: string, readonly prepareTrainingLoad: (event: import('@sports-alliance/sports-lib').EventInterface) => Promise<unknown>) {}
    },
}));

import { createHash } from 'node:crypto';
import { FitEncoder, FitBaseType } from 'fit-file-parser/encoder';
import { DataDistance, DataDuration } from '@sports-alliance/sports-lib';
import { sourceReferenceFingerprint } from './non-activity-sources';
import { gzipSync } from 'node:zlib';
import {
    SPORTS_LIB_REPARSE_AUTO_TOO_HEAVY_DURATION_MS,
    SPORTS_LIB_REPARSE_MAX_RAW_SOURCE_BYTES,
    SPORTS_LIB_REPARSE_MAX_RAW_SOURCE_BYTES_LABEL,
    SPORTS_LIB_REPARSE_TARGET_VERSION,
} from './sports-lib-reparse.config';
import { SPORTS_LIB_VERSION } from '../shared/sports-lib-version.node';

const TARGET_SPORTS_LIB_VERSION = SPORTS_LIB_REPARSE_TARGET_VERSION;
const LOWER_SPORTS_LIB_VERSION = '0.0.0';
const HIGHER_SPORTS_LIB_VERSION = '9999.0.0';

const hoisted = vi.hoisted(() => {
    const mockGunzipSync = vi.fn();
    const mockGetUser = vi.fn();
    const mockCollection = vi.fn();
    const mockDoc = vi.fn();
    const mockBatchDelete = vi.fn();
    const mockBatchCommit = vi.fn().mockResolvedValue(undefined);

    const mockBatch = vi.fn(() => ({
        delete: mockBatchDelete,
        commit: mockBatchCommit,
    }));

    const mockTransactionSet = vi.fn(async (ref: any, payload: Record<string, unknown>, options?: Record<string, unknown>) => {
        if (typeof ref?.set === 'function') {
            await ref.set(payload, options);
        }
    });

    const mockTransactionDelete = vi.fn();

    const mockRunTransaction = vi.fn(async (callback: any) => callback({
        set: mockTransactionSet,
        delete: mockTransactionDelete,
        get: vi.fn(async (ref: any) => ref.get()),
        getAll: vi.fn(async (...refs: any[]) => Promise.all(refs.map(ref => ref.get()))),
    }));

    const mockGetUserDeletionGuardStateInTransaction = vi.fn().mockResolvedValue({
        userExists: true,
        deletionInProgress: false,
        shouldSkip: false,
    });

    const mockDownload = vi.fn();
    const mockGetMetadata = vi.fn();
    const mockFile = vi.fn(() => ({ download: mockDownload, getMetadata: mockGetMetadata }));

    const mockBucket = vi.fn((bucketName?: string) => ({
        name: bucketName || 'quantified-self-io',
        file: mockFile,
    }));

    const mockWriteAllEventData = vi.fn().mockResolvedValue(undefined);

    const eventWriterCtorArgs: Array<{
        adapter: any;
        logger: any;
    }> = [];

    const fitImporter = { getFromArrayBuffer: vi.fn() };
    const gpxImporter = { getFromString: vi.fn() };
    const tcxImporter = { getFromXML: vi.fn() };
    const suuntoJSONImporter = { getFromJSONString: vi.fn() };
    const suuntoSMLImporter = { getFromXML: vi.fn(), getFromJSONString: vi.fn() };
    const mergeEvents = vi.fn((events: any[]) => events[0]);
    const reGenerateStatsForEvent = vi.fn();
    const generateMissingStreamsAndStatsForActivity = vi.fn();
    const evaluateTrainingStressScore = vi.fn();
    const mockGenerateActivityIDFromSourceKey = vi.fn();
    const mockLoggerInfo = vi.fn();
    const mockLoggerWarn = vi.fn();
    const mockLoggerError = vi.fn();

    const serverTimestamp = vi.fn(() => 'SERVER_TIMESTAMP');
    const deleteField = vi.fn(() => 'DELETE_FIELD');

    return {
        mockGunzipSync,
        mockGetUser,
        mockCollection,
        mockDoc,
        mockBatch,
        mockBatchDelete,
        mockBatchCommit,
        mockTransactionSet,
        mockTransactionDelete,
        mockRunTransaction,
        mockGetUserDeletionGuardStateInTransaction,
        mockDownload,
        mockGetMetadata,
        mockFile,
        mockBucket,
        mockWriteAllEventData,
        eventWriterCtorArgs,
        fitImporter,
        gpxImporter,
        tcxImporter,
        suuntoJSONImporter,
        suuntoSMLImporter,
        mergeEvents,
        reGenerateStatsForEvent,
        generateMissingStreamsAndStatsForActivity,
        evaluateTrainingStressScore,
        mockGenerateActivityIDFromSourceKey,
        mockLoggerInfo,
        mockLoggerWarn,
        mockLoggerError,
        serverTimestamp,
        deleteField,
    };
});

vi.mock('node:zlib', async () => {
    const actual = await vi.importActual<typeof import('node:zlib')>('node:zlib');
    hoisted.mockGunzipSync.mockImplementation((...args: unknown[]) => (actual.gunzipSync as any)(...args));
    return {
        ...actual,
        gunzipSync: hoisted.mockGunzipSync,
    };
});

vi.mock('firebase-functions/logger', () => ({
    info: (...args: unknown[]) => hoisted.mockLoggerInfo(...args),
    warn: (...args: unknown[]) => hoisted.mockLoggerWarn(...args),
    error: (...args: unknown[]) => hoisted.mockLoggerError(...args),
}));

vi.mock('firebase-admin', () => {
    const firestoreFn = vi.fn(() => ({
        collection: hoisted.mockCollection,
        doc: hoisted.mockDoc,
        batch: hoisted.mockBatch,
        runTransaction: hoisted.mockRunTransaction,
    }));
    Object.assign(firestoreFn, {
        FieldValue: {
            serverTimestamp: hoisted.serverTimestamp,
            delete: hoisted.deleteField,
        },
        FieldPath: {
            documentId: () => '__name__',
        },
    });

    return {
        auth: vi.fn(() => ({
            getUser: hoisted.mockGetUser,
        })),
        firestore: firestoreFn,
        storage: vi.fn(() => ({
            bucket: hoisted.mockBucket,
        })),
    };
});

vi.mock('firebase-admin/firestore', () => ({
    FieldPath: { documentId: () => '__name__' },
    FieldValue: {
        serverTimestamp: hoisted.serverTimestamp,
        delete: hoisted.deleteField,
    },
}));

vi.mock('@sports-alliance/sports-lib', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@sports-alliance/sports-lib')>();
    return {
        // Shared policy helpers can resolve the same module as Functions when
        // validating a locally packed library. Keep its metric catalog intact.
        ...actual,
        ActivityTypes: actual.ActivityTypes,
        ActivityParsingOptions: class ActivityParsingOptions {
            constructor(public opts: unknown) { }
        },
        DataDistance: actual.DataDistance,
        DataLatitudeDegrees: actual.DataLatitudeDegrees,
        DataLongitudeDegrees: actual.DataLongitudeDegrees,
        GeoLibAdapter: actual.GeoLibAdapter,
        DataDuration: actual.DataDuration,
        DataElapsedTime: actual.DataElapsedTime,
        DataEnergy: actual.DataEnergy,
        DataFTP: actual.DataFTP,
        DataGender: actual.DataGender,
        DataMaxHRSetting: actual.DataMaxHRSetting,
        DataMovingTime: actual.DataMovingTime,
        DataPause: actual.DataPause,
        DataTimerTime: actual.DataTimerTime,
        DataWeight: actual.DataWeight,
        DataTrainingStressScore: actual.DataTrainingStressScore,
        DataTrainingStressScoreMethod: actual.DataTrainingStressScoreMethod,
        EventImporterFIT: hoisted.fitImporter,
        EventImporterGPX: hoisted.gpxImporter,
        EventImporterTCX: hoisted.tcxImporter,
        EventImporterSuuntoJSON: hoisted.suuntoJSONImporter,
        EventImporterSuuntoSML: hoisted.suuntoSMLImporter,
        ActivityUtilities: {
            generateMissingStreamsAndStatsForActivity: hoisted.generateMissingStreamsAndStatsForActivity,
            evaluateTrainingStressScore: hoisted.evaluateTrainingStressScore,
        },
        EventUtilities: {
            mergeEvents: hoisted.mergeEvents,
            reGenerateStatsForEvent: hoisted.reGenerateStatsForEvent,
        },
    };
});

vi.mock('../shared/event-writer', () => ({
    EventWriter: vi.fn((adapter: any, _storageAdapter: any, _bucketName: any, logger: any) => {
        hoisted.eventWriterCtorArgs.push({ adapter, logger });
        return {
            writeAllEventData: (...args: any[]) => hoisted.mockWriteAllEventData(...args),
        };
    }),
}));

vi.mock('../shared/user-deletion-guard', () => ({
    getUserDeletionGuardStateInTransaction: hoisted.mockGetUserDeletionGuardStateInTransaction,
    UserDeletionGuardReadError: class UserDeletionGuardReadError extends Error {
        readonly name = 'UserDeletionGuardReadError';
        constructor(uid: string, phase: string, originalError: unknown) {
            super(`Could not read deletion guard for user ${uid} during ${phase}.`);
            this.cause = originalError;
        }
    },
}));

vi.mock('../shared/id-generator', () => ({
    generateActivityIDFromSourceKey: (...args: unknown[]) => hoisted.mockGenerateActivityIDFromSourceKey(...args),
}));

import {
    hasPaidOrGraceAccess,
    SPORTS_LIB_REPARSE_RUNTIME_DEFAULTS,
    parseFromOriginalFilesStrict,
    applyPreservedFields,
    resolveActivityEditCarryover,
    assignReimportActivityIds,
    extractSourceFiles,
    persistReparsedEvent,
    parseUIDAllowlist,
    parseUidAndEventIdFromEventPath,
    resolveRuntimeSportsLibVersion,
    resolveTargetSportsLibVersion,
    resolveTargetSportsLibVersionCode,
    classifySportsLibReparseVersionDisposition,
    assertSportsLibRuntimeVersionMatchesTarget,
    sportsLibVersionToCode,
    shouldEventBeReparsed,
    writeReparseStatus,
    buildSportsLibReparseJobId,
    getSportsLibReparseFailureReason,
    isSportsLibReparseDurationHeavy,
    isSportsLibReparseTerminalFailureMessage,
    isSportsLibReparseTooHeavyForAutomaticReparse,
    resolveSportsLibReparseRoutingDecision,
    getEventAndActivitiesForReparse,
    reparseEventFromOriginalFiles,
    SPORTS_LIB_REPARSE_HEAVY_DURATION_THRESHOLD_MS,
    SPORTS_LIB_REPARSE_SKIP_REASON_NO_ORIGINAL_FILES,
    SPORTS_LIB_PRIMARY_BUCKET,
    applyAutoHealedSourceBucketMetadata,
} from './sports-lib-reparse.service';
import * as admin from 'firebase-admin';

function makeCollectionQuery(docs: any[] = []) {
    return {
        where: vi.fn().mockReturnThis(),
        orderBy: vi.fn().mockReturnThis(),
        limit: vi.fn().mockReturnThis(),
        startAfter: vi.fn().mockReturnThis(),
        get: vi.fn().mockResolvedValue({
            empty: docs.length === 0,
            docs,
        }),
    };
}

function makeEvent(overrides?: Partial<any>) {
    const activityA = {
        getID: vi.fn(() => 'a1'),
        setID: vi.fn(),
        creator: { name: 'A' },
    };

    const activityB = {
        getID: vi.fn(() => 'a2'),
        setID: vi.fn(),
        creator: { name: 'B' },
    };

    return {
        setID: vi.fn(),
        getActivities: vi.fn(() => [activityA, activityB]),
        ...overrides,
    };
}

describe('sports-lib-reparse.service', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        hoisted.eventWriterCtorArgs.length = 0;
        hoisted.mockGetUserDeletionGuardStateInTransaction.mockResolvedValue({
            userExists: true,
            deletionInProgress: false,
            shouldSkip: false,
        });
        hoisted.mockRunTransaction.mockImplementation(async (callback: any) => callback({
            set: hoisted.mockTransactionSet,
            delete: hoisted.mockTransactionDelete,
            get: vi.fn(async (ref: any) => ref.get()),
            getAll: vi.fn(async (...refs: any[]) => Promise.all(refs.map(ref => ref.get()))),
        }));
        hoisted.mockTransactionSet.mockImplementation(async (ref: any, payload: Record<string, unknown>, options?: Record<string, unknown>) => {
            if (typeof ref?.set === 'function') {
                await ref.set(payload, options);
            }
        });

        hoisted.mockDoc.mockImplementation((path: string) => ({
            path, id: path.split('/').at(-1),
            get: vi.fn().mockResolvedValue({ exists: true, data: () => ({}) }),
            set: vi.fn().mockResolvedValue(undefined),
        }));
        hoisted.mockCollection.mockImplementation((path: string) => {
            if (path.includes('/subscriptions')) {
                return makeCollectionQuery([]);
            }

            if (path.includes('/activities')) {
                return makeCollectionQuery([]);
            }

            return makeCollectionQuery([]);
        });
        hoisted.mockBucket.mockImplementation((bucketName?: string) => ({
            name: bucketName || SPORTS_LIB_PRIMARY_BUCKET,
            file: hoisted.mockFile,
        }));
        hoisted.mockDownload.mockResolvedValue([Buffer.from('fit-data')]);
        hoisted.mockWriteAllEventData.mockResolvedValue(undefined);
        hoisted.fitImporter.getFromArrayBuffer.mockResolvedValue(makeEvent());
        hoisted.gpxImporter.getFromString.mockResolvedValue(makeEvent());
        hoisted.tcxImporter.getFromXML.mockResolvedValue(makeEvent());
        hoisted.suuntoJSONImporter.getFromJSONString.mockResolvedValue(makeEvent());
        hoisted.suuntoSMLImporter.getFromXML.mockResolvedValue(makeEvent());
        hoisted.suuntoSMLImporter.getFromJSONString.mockResolvedValue(makeEvent());
        hoisted.generateMissingStreamsAndStatsForActivity.mockImplementation(() => { });
        hoisted.evaluateTrainingStressScore.mockReturnValue({ automatic: { score: null, method: null } });
        hoisted.mockGenerateActivityIDFromSourceKey.mockImplementation(
            async (eventID: string, sourceActivityKey: string) => `new-${eventID}-${sourceActivityKey}`,
        );
    });

    it('disables the event reparse scanner by default', () => {
        expect(SPORTS_LIB_REPARSE_RUNTIME_DEFAULTS.enabled).toBe(false);
        expect(SPORTS_LIB_REPARSE_RUNTIME_DEFAULTS.uidAllowlist).toEqual([]);
    });

    it('routes events at or above 24h to the heavy reparse worker', () => {
        expect(SPORTS_LIB_REPARSE_HEAVY_DURATION_THRESHOLD_MS).toBe(24 * 60 * 60 * 1000);
        expect(isSportsLibReparseDurationHeavy((24 * 60 * 60 * 1000) - 1)).toBe(false);
        expect(isSportsLibReparseDurationHeavy(24 * 60 * 60 * 1000)).toBe(true);

        const incidentDurationMs = 89625000;
        const startDate = new Date('2026-07-01T00:00:00.000Z');

        const routingDecision = resolveSportsLibReparseRoutingDecision({
            startDate,
            endDate: new Date(startDate.getTime() + incidentDurationMs),
        });

        expect(routingDecision).toEqual({
            processingTier: 'heavy',
            heavyReason: 'duration_gte_24h',
            eventDurationMs: incidentDurationMs,
        });
    });

    it('does not reparse from retired Basic claims or legacy active subscriptions', async () => {
        hoisted.mockGetUser.mockResolvedValue({ customClaims: { stripeRole: 'basic' } });
        hoisted.mockCollection.mockReturnValue(makeCollectionQuery([{ data: () => ({ role: 'basic' }) }]));
        await expect(hasPaidOrGraceAccess('u1')).resolves.toBe(false);
    });

    it('resolveTargetSportsLibVersion should return hardcoded target version', () => {
        expect(resolveTargetSportsLibVersion()).toBe(TARGET_SPORTS_LIB_VERSION);
    });

    it('resolveRuntimeSportsLibVersion should return the installed runtime version', () => {
        expect(resolveRuntimeSportsLibVersion()).toBe(SPORTS_LIB_VERSION);
    });

    it('resolveTargetSportsLibVersionCode should return encoded hardcoded target version', () => {
        expect(resolveTargetSportsLibVersionCode()).toBe(sportsLibVersionToCode(TARGET_SPORTS_LIB_VERSION));
    });

    it('assertSportsLibRuntimeVersionMatchesTarget should validate and compare versions', () => {
        expect(() => assertSportsLibRuntimeVersionMatchesTarget('11.0.2', '11.0.2')).not.toThrow();
        expect(() => assertSportsLibRuntimeVersionMatchesTarget('11.0.2', '11.1.0'))
            .toThrow('does not match runtime sports-lib version');
        expect(() => assertSportsLibRuntimeVersionMatchesTarget('not-semver', '11.0.2'))
            .toThrow('Invalid target sports-lib version');
        expect(() => assertSportsLibRuntimeVersionMatchesTarget('11.0.2', 'not-semver'))
            .toThrow('Invalid runtime sports-lib version');
    });

    it('classifies source identity review failures as terminal, without treating retryable source changes as terminal', () => {
        expect(isSportsLibReparseTerminalFailureMessage(ACTIVITY_IDENTITY_CONFLICT_MESSAGE)).toBe(true);
        expect(getSportsLibReparseFailureReason(ACTIVITY_IDENTITY_CONFLICT_MESSAGE)).toBe('ACTIVITY_IDENTITY_CONFLICT');
        expect(isSportsLibReparseTerminalFailureMessage('Recording source changed while reparsing; retry from the current original files.')).toBe(false);
    });

    it('isSportsLibReparseTerminalFailureMessage should treat size and runtime budget failures as terminal', () => {
        expect(isSportsLibReparseTerminalFailureMessage(
            `Strict original-file reparse failed. users/u1/events/e1/original.fit: Original file exceeds reparse size limit. Maximum raw source size is ${SPORTS_LIB_REPARSE_MAX_RAW_SOURCE_BYTES_LABEL}; users/u1/events/e1/original.fit is 31457281 bytes.`,
        )).toBe(true);
        expect(isSportsLibReparseTerminalFailureMessage(
            '[sports-lib-reparse] Reparse exceeded safe runtime budget before before_persist for user u1 event e1.',
        )).toBe(true);
        expect(isSportsLibReparseTerminalFailureMessage(
            'Strict original-file reparse failed. users/u1/events/e1/original.fit: [sports-lib-reparse] Reparse exceeded safe runtime budget before download_source_file:users/u1/events/e1/original.fit for user u1 event e1.',
        )).toBe(true);
        expect(isSportsLibReparseTerminalFailureMessage(
            '[sports-lib-reparse] Event duration 334800000ms is too heavy for automatic reparse; limit is 259200000ms.',
        )).toBe(true);
        expect(isSportsLibReparseTerminalFailureMessage(
            '[sports-lib-reparse] Previous heavy reparse attempt did not complete before retry for event duration 118800000ms; marking as too heavy for automatic reparse.',
        )).toBe(true);
        expect(getSportsLibReparseFailureReason(
            '[sports-lib-reparse] Reparse exceeded safe runtime budget before before_persist for user u1 event e1.',
        )).toBe('TOO_HEAVY_FOR_AUTO_REPARSE');
        expect(getSportsLibReparseFailureReason(
            '[sports-lib-reparse] Event duration 334800000ms is too heavy for automatic reparse; limit is 259200000ms.',
        )).toBe('TOO_HEAVY_FOR_AUTO_REPARSE');
        expect(getSportsLibReparseFailureReason(
            '[sports-lib-reparse] Previous heavy reparse attempt did not complete before retry for event duration 118800000ms; marking as too heavy for automatic reparse.',
        )).toBe('TOO_HEAVY_FOR_AUTO_REPARSE');
        expect(getSportsLibReparseFailureReason('Event e1 was not found for user u1')).toBe('REPARSE_FAILED');
    });

    it('isSportsLibReparseTooHeavyForAutomaticReparse should not reject by event duration when the cap is disabled', () => {
        expect(SPORTS_LIB_REPARSE_AUTO_TOO_HEAVY_DURATION_MS).toBeNull();
        expect(isSportsLibReparseTooHeavyForAutomaticReparse(72 * 60 * 60 * 1000)).toBe(false);
        expect(isSportsLibReparseTooHeavyForAutomaticReparse(7 * 24 * 60 * 60 * 1000)).toBe(false);
        expect(isSportsLibReparseTooHeavyForAutomaticReparse(Number.MAX_SAFE_INTEGER)).toBe(false);
        expect(isSportsLibReparseTooHeavyForAutomaticReparse(null)).toBe(false);
        expect(isSportsLibReparseTooHeavyForAutomaticReparse(undefined)).toBe(false);
        expect(isSportsLibReparseTooHeavyForAutomaticReparse(Number.NaN)).toBe(false);
    });

    it('classifySportsLibReparseVersionDisposition should distinguish rollout directions', () => {
        expect(classifySportsLibReparseVersionDisposition('17.1.2', '17.1.2')).toBe('match');
        expect(classifySportsLibReparseVersionDisposition('17.1.1', '17.1.2')).toBe('target_superseded');
        expect(classifySportsLibReparseVersionDisposition('17.1.3', '17.1.2')).toBe('runtime_behind');
        expect(() => classifySportsLibReparseVersionDisposition('not-semver', '17.1.2'))
            .toThrow('Invalid target sports-lib version');
        expect(() => classifySportsLibReparseVersionDisposition('17.1.2', 'not-semver'))
            .toThrow('Invalid runtime sports-lib version');
    });

    it('sportsLibVersionToCode should encode valid semver and reject invalid versions', () => {
        expect(sportsLibVersionToCode('9.1.4')).toBe(9001004);
        expect(() => sportsLibVersionToCode('not-a-version')).toThrow('Invalid sports-lib version');
    });

    it('parseUIDAllowlist should parse and sanitize comma-separated values', () => {
        expect(parseUIDAllowlist(undefined)).toBeNull();
        expect(parseUIDAllowlist('')).toBeNull();
        expect(parseUIDAllowlist('   ')).toBeNull();
        expect(Array.from(parseUIDAllowlist(' u1, u2 ,,u3 ') || [])).toEqual(['u1', 'u2', 'u3']);
        expect(Array.from(parseUIDAllowlist('u1,u1') || [])).toEqual(['u1']);
    });

    it('parseUidAndEventIdFromEventPath should parse valid paths and reject invalid ones', () => {
        expect(parseUidAndEventIdFromEventPath('users/u1/events/e1')).toEqual({ uid: 'u1', eventId: 'e1' });
        expect(parseUidAndEventIdFromEventPath('users/u1/activities/a1')).toBeNull();
        expect(parseUidAndEventIdFromEventPath('invalid')).toBeNull();
    });

    it('hasPaidOrGraceAccess should return true for active grace claim', async () => {
        hoisted.mockGetUser.mockResolvedValue({ customClaims: { stripeRole: 'free', gracePeriodUntil: Date.now() + 10_000 } });
        await expect(hasPaidOrGraceAccess('u1')).resolves.toBe(true);
    });

    it('hasPaidOrGraceAccess should fallback to active subscription role', async () => {
        hoisted.mockGetUser.mockResolvedValue({ customClaims: { stripeRole: 'free' } });
        hoisted.mockCollection.mockImplementation((path: string) => {
            if (path.includes('/subscriptions')) {
                return makeCollectionQuery([{ data: () => ({ role: 'pro' }) }]);
            }

            return makeCollectionQuery([]);
        });
        await expect(hasPaidOrGraceAccess('u1')).resolves.toBe(true);
    });

    it('hasPaidOrGraceAccess should return false for free without grace/subscription', async () => {
        hoisted.mockGetUser.mockResolvedValue({ customClaims: { stripeRole: 'free' } });
        await expect(hasPaidOrGraceAccess('u1')).resolves.toBe(false);
    });

    it('hasPaidOrGraceAccess should fallback to system grace when auth user is missing', async () => {
        hoisted.mockGetUser.mockRejectedValue({ code: 'auth/user-not-found' });
        hoisted.mockDoc.mockImplementation((path: string) => ({
            get: vi.fn().mockResolvedValue(path === 'users/u1/system/status'
                ? { exists: true, data: () => ({ gracePeriodUntil: { toMillis: () => Date.now() + 60_000 } }) }
                : { exists: true, data: () => ({}) }),
            set: vi.fn().mockResolvedValue(undefined),
        }));

        await expect(hasPaidOrGraceAccess('u1')).resolves.toBe(true);
    });

    it('hasPaidOrGraceAccess should return false on auth errors when no fallback grants access', async () => {
        hoisted.mockGetUser.mockRejectedValue({ code: 'auth/internal-error' });
        hoisted.mockDoc.mockImplementation(() => ({
            get: vi.fn().mockResolvedValue({ exists: true, data: () => ({}) }),
            set: vi.fn().mockResolvedValue(undefined),
        }));

        await expect(hasPaidOrGraceAccess('u1')).resolves.toBe(false);
    });

    it.each(['original.fit.gz', `sources/${'a'.repeat(64)}/original.fit.gz`])('parseFromOriginalFilesStrict parses gzip FIT at %s', async filename => {
        const gz = gzipSync(Buffer.from('fit-file-content'));
        hoisted.mockDownload.mockResolvedValue([gz]);

        const result = await parseFromOriginalFilesStrict([
            { path: `users/u1/events/e1/${filename}` }
        ]);

        expect(result.sourceFilesCount).toBe(1);
        expect(hoisted.mockGunzipSync).toHaveBeenCalledWith(gz, { maxOutputLength: 512 * 1024 * 1024 });
        expect(hoisted.fitImporter.getFromArrayBuffer).toHaveBeenCalledTimes(1);
    });

    it('parseFromOriginalFilesStrict should fail when gzip output exceeds the shared decompression limit', async () => {
        const error = new Error('too large') as Error & { code: string };
        error.code = 'ERR_BUFFER_TOO_LARGE';
        hoisted.mockGunzipSync.mockImplementationOnce(() => {
            throw error;
        });
        hoisted.mockDownload.mockResolvedValue([Buffer.from('compressed-source')]);

        await expect(parseFromOriginalFilesStrict([
            { path: 'users/u1/events/e1/original.fit.gz' },
        ])).rejects.toThrow('Original file is too large after decompression. Maximum decompressed size is 512MB.');
        expect(hoisted.fitImporter.getFromArrayBuffer).not.toHaveBeenCalled();
    });

    it('parseFromOriginalFilesStrict should fail before parsing raw source files above the upload limit', async () => {
        hoisted.mockDownload.mockResolvedValue([Buffer.alloc(SPORTS_LIB_REPARSE_MAX_RAW_SOURCE_BYTES + 1)]);

        await expect(parseFromOriginalFilesStrict([
            { path: 'users/u1/events/e1/original.fit' },
        ])).rejects.toThrow(`Original file exceeds reparse size limit. Maximum raw source size is ${SPORTS_LIB_REPARSE_MAX_RAW_SOURCE_BYTES_LABEL}`);

        expect(hoisted.fitImporter.getFromArrayBuffer).not.toHaveBeenCalled();
    });

    it('parseFromOriginalFilesStrict should fail before downloading when runtime budget is exhausted', async () => {
        await expect(parseFromOriginalFilesStrict([
            { path: 'users/u1/events/e1/original.fit' },
        ], {
            deadlineMs: Date.now() - 1,
            uid: 'u1',
            eventId: 'e1',
        })).rejects.toThrow('Reparse exceeded safe runtime budget');

        expect(hoisted.mockDownload).not.toHaveBeenCalled();
    });

    it('parseFromOriginalFilesStrict should fallback to default bucket when metadata bucket object is missing', async () => {
        hoisted.mockBucket.mockImplementation((bucketName?: string) => ({
            name: bucketName || 'quantified-self-io',
            file: vi.fn(() => ({
                download: vi.fn(async () => {
                    if (bucketName === 'metadata-bucket') {
                        throw new Error('No such object: metadata-bucket/users/u1/events/e1/original.fit');
                    }

                    return [Buffer.from('fit-data')];
                }),
            })),
        }));

        const result = await parseFromOriginalFilesStrict([
            { path: 'users/u1/events/e1/original.fit', bucket: 'metadata-bucket' },
        ]);

        expect(result.sourceFilesCount).toBe(1);
        expect(hoisted.fitImporter.getFromArrayBuffer).toHaveBeenCalledTimes(1);
    });

    it('parseFromOriginalFilesStrict should recover when default bucket lookup throws', async () => {
        hoisted.mockBucket.mockImplementation((bucketName?: string) => {
            if (bucketName === undefined) {
                throw new Error('default bucket lookup failed');
            }

            return {
                name: bucketName,
                file: vi.fn(() => ({
                    download: vi.fn(async () => [Buffer.from('fit-data')]),
                })),
            };
        });

        const result = await parseFromOriginalFilesStrict([
            { path: 'users/u1/events/e1/original.fit', bucket: 'metadata-bucket' },
        ]);

        expect(result.sourceFilesCount).toBe(1);
        expect(hoisted.fitImporter.getFromArrayBuffer).toHaveBeenCalledTimes(1);
    });

    it('parseFromOriginalFilesStrict should treat blank metadata bucket names as absent', async () => {
        const result = await parseFromOriginalFilesStrict([
            { path: 'users/u1/events/e1/original.fit', bucket: '   ' },
        ]);

        expect(result.sourceFilesCount).toBe(1);
        expect(result.resolvedSourceBuckets[0].resolvedBucket).toBe(SPORTS_LIB_PRIMARY_BUCKET);
    });

    it('parseFromOriginalFilesStrict should treat numeric 404 error codes as not-found and fallback', async () => {
        hoisted.mockBucket.mockImplementation((bucketName?: string) => ({
            name: bucketName || SPORTS_LIB_PRIMARY_BUCKET,
            file: vi.fn(() => ({
                download: vi.fn(async () => {
                    if (bucketName === 'metadata-bucket') {
                        const error: any = new Error('missing');
                        error.code = 404;
                        throw error;
                    }

                    return [Buffer.from('fit-data')];
                }),
            })),
        }));

        const result = await parseFromOriginalFilesStrict([
            { path: 'users/u1/events/e1/original.fit', bucket: 'metadata-bucket' },
        ]);

        expect(result.sourceFilesCount).toBe(1);
    });

    it('parseFromOriginalFilesStrict should treat string not-found error codes as not-found and fallback', async () => {
        hoisted.mockBucket.mockImplementation((bucketName?: string) => ({
            name: bucketName || SPORTS_LIB_PRIMARY_BUCKET,
            file: vi.fn(() => ({
                download: vi.fn(async () => {
                    if (bucketName === 'metadata-bucket') {
                        const error: any = new Error('missing');
                        error.code = 'storage/object-not-found';
                        throw error;
                    }

                    return [Buffer.from('fit-data')];
                }),
            })),
        }));

        const result = await parseFromOriginalFilesStrict([
            { path: 'users/u1/events/e1/original.fit', bucket: 'metadata-bucket' },
        ]);

        expect(result.sourceFilesCount).toBe(1);
    });

    it('parseFromOriginalFilesStrict should fail when storage throws non-not-found errors', async () => {
        hoisted.mockBucket.mockImplementation((_bucketName?: string) => ({
            name: SPORTS_LIB_PRIMARY_BUCKET,
            file: vi.fn(() => ({
                download: vi.fn(async () => {
                    const error: any = new Error('permission denied');
                    error.code = 'permission-denied';
                    throw error;
                }),
            })),
        }));

        await expect(parseFromOriginalFilesStrict([
            { path: 'users/u1/events/e1/original.fit', bucket: 'metadata-bucket' },
        ])).rejects.toThrow('permission denied');
    });

    it('parseFromOriginalFilesStrict should fail when all candidate buckets are missing the object', async () => {
        hoisted.mockBucket.mockImplementation((_bucketName?: string) => ({
            name: SPORTS_LIB_PRIMARY_BUCKET,
            file: vi.fn(() => ({
                download: vi.fn(async () => {
                    const error: any = new Error('missing');
                    error.code = 'not_found';
                    throw error;
                }),
            })),
        }));

        await expect(parseFromOriginalFilesStrict([
            { path: 'users/u1/events/e1/original.fit', bucket: 'metadata-bucket' },
        ])).rejects.toThrow('No such object in any candidate bucket');
    });

    it('parseFromOriginalFilesStrict should surface fallback last error text when not-found errors have no message', async () => {
        hoisted.mockBucket.mockImplementation((_bucketName?: string) => ({
            name: SPORTS_LIB_PRIMARY_BUCKET,
            file: vi.fn(() => ({
                download: vi.fn(async () => {
                    const error: any = {
                        code: 'not_found',
                        toString: () => '',
                    };

                    throw error;
                }),
            })),
        }));

        await expect(parseFromOriginalFilesStrict([
            { path: 'users/u1/events/e1/original.fit', bucket: 'metadata-bucket' },
        ])).rejects.toThrow('Last error: No such object');
    });

    it('parseFromOriginalFilesStrict should fail when any source file fails', async () => {
        hoisted.fitImporter.getFromArrayBuffer.mockRejectedValue(new Error('bad-fit'));
        await expect(parseFromOriginalFilesStrict([
            { path: 'users/u1/events/e1/original.fit' }
        ])).rejects.toThrow('bad-fit');
    });

    it('parseFromOriginalFilesStrict should use fallback error reason when thrown value has no message', async () => {
        hoisted.fitImporter.getFromArrayBuffer.mockRejectedValue({});
        await expect(parseFromOriginalFilesStrict([
            { path: 'users/u1/events/e1/original.fit' },
        ])).rejects.toThrow('Could not parse source file');
    });

    it('parseFromOriginalFilesStrict should return usedFallbackBucket=false when metadata bucket matches resolved bucket', async () => {
        const result = await parseFromOriginalFilesStrict([
            { path: 'users/u1/events/e1/original.fit', bucket: SPORTS_LIB_PRIMARY_BUCKET },
        ]);

        expect(result.sourceFilesCount).toBe(1);
        expect(result.resolvedSourceBuckets[0].usedFallbackBucket).toBe(false);
    });

    it('parseFromOriginalFilesStrict should parse all supported extensions and merge multiple events', async () => {
        const contents: Record<string, string> = {
            'a.fit': 'fit-data', 'a.gpx': '<gpx/>', 'a.tcx': '<TrainingCenterDatabase/>',
            'a.json': '{}', 'a.sml': '<sml/>',
        };

        const originalFile = hoisted.mockFile.getMockImplementation()!;
        hoisted.mockFile.mockImplementation((path?: string) => {
            if (!path || !Object.hasOwn(contents, path)) throw new Error('Unexpected synthetic source');

            return { download: vi.fn().mockResolvedValue([Buffer.from(contents[path])]), getMetadata: hoisted.mockGetMetadata };
        });

        try {
            await parseFromOriginalFilesStrict([
                { path: 'a.fit' },
                { path: 'a.gpx' },
                { path: 'a.tcx' },
                { path: 'a.json' },
                { path: 'a.sml' },
            ]);
        } finally {
            hoisted.mockFile.mockImplementation(originalFile);
        }

        expect(hoisted.fitImporter.getFromArrayBuffer).toHaveBeenCalledTimes(1);
        expect(hoisted.gpxImporter.getFromString).toHaveBeenCalledTimes(1);
        expect(hoisted.tcxImporter.getFromXML).toHaveBeenCalledTimes(1);
        expect(hoisted.suuntoJSONImporter.getFromJSONString).toHaveBeenCalledTimes(1);
        expect(hoisted.suuntoSMLImporter.getFromXML).toHaveBeenCalledTimes(1);
        expect(hoisted.mergeEvents).toHaveBeenCalledTimes(1);
    });

    it('parseFromOriginalFilesStrict should use the Suunto SML JSON fallback for samples-only JSON files', async () => {
        const fallbackParsedEvent = makeEvent();
        hoisted.suuntoJSONImporter.getFromJSONString.mockRejectedValueOnce(new Error('missing DeviceLog'));
        hoisted.suuntoSMLImporter.getFromJSONString.mockResolvedValueOnce(fallbackParsedEvent);

        const result = await parseFromOriginalFilesStrict([
            { path: 'users/u1/events/e1/original.json' },
        ]);

        expect(hoisted.suuntoJSONImporter.getFromJSONString).toHaveBeenCalledTimes(1);
        expect(hoisted.suuntoSMLImporter.getFromJSONString).toHaveBeenCalledTimes(1);
        expect(result.parsedEvents).toEqual([fallbackParsedEvent]);
    });

    it('parseFromOriginalFilesStrict should stamp source keys deterministically when parsed order changes', async () => {
        const buildActivity = (input: {
            creator: string;
            start: string;
            end: string;
            type: string;
            duration: number;
            distance: number;
        }) => ({
            setID: vi.fn(),
            getID: vi.fn(() => null),
            creator: { name: input.creator },
            startDate: new Date(input.start),
            endDate: new Date(input.end),
            type: input.type,
            getStat: vi.fn((statType: string) => {
                if (statType === 'duration') {
                    return { getValue: () => input.duration };
                }

                if (statType === 'Distance') {
                    return { getValue: () => input.distance };
                }

                return null;
            }),
        });

        const makeParsedEvent = (order: 'ab' | 'ba') => {
            const activityA = buildActivity({
                creator: 'alice',
                start: '2026-01-01T10:00:00.000Z',
                end: '2026-01-01T10:30:00.000Z',
                type: 'Run',
                duration: 1800,
                distance: 5000,
            });

            const activityB = buildActivity({
                creator: 'bob',
                start: '2026-01-01T12:00:00.000Z',
                end: '2026-01-01T13:00:00.000Z',
                type: 'Ride',
                duration: 3600,
                distance: 30000,
            });

            return {
                setID: vi.fn(),
                getActivities: vi.fn(() => (order === 'ab' ? [activityA, activityB] : [activityB, activityA])),
            };
        };

        hoisted.fitImporter.getFromArrayBuffer
            .mockResolvedValueOnce(makeParsedEvent('ab') as any)
            .mockResolvedValueOnce(makeParsedEvent('ba') as any);

        const firstParse = await parseFromOriginalFilesStrict([{ path: 'users/u1/events/e1/original.fit' }]);
        const secondParse = await parseFromOriginalFilesStrict([{ path: 'users/u1/events/e1/original.fit' }]);

        const keyBySignature = (activities: any[]) =>
            new Map(
                activities.map((activity) => [
                    `${activity.type}|${activity.startDate?.toISOString?.()}`,
                    activity.sourceActivityKey,
                ]),
            );

        const firstKeys = keyBySignature(firstParse.finalEvent.getActivities() as any[]);
        const secondKeys = keyBySignature(secondParse.finalEvent.getActivities() as any[]);

        expect(firstKeys.get('Run|2026-01-01T10:00:00.000Z')).toBe(secondKeys.get('Run|2026-01-01T10:00:00.000Z'));
        expect(firstKeys.get('Ride|2026-01-01T12:00:00.000Z')).toBe(secondKeys.get('Ride|2026-01-01T12:00:00.000Z'));
        expect(firstKeys.get('Run|2026-01-01T10:00:00.000Z')).toMatch(/^[a-f0-9]{64}:/);
        expect(firstKeys.get('Ride|2026-01-01T12:00:00.000Z')).toMatch(/^[a-f0-9]{64}:/);
    });

    it('disambiguates equal summaries from distinct files without depending on upload order', async () => {
        const makeActivity = (values: number[]) => ({
            getID: () => null, setID: vi.fn(), creator: { name: 'same-device' }, type: 'Cycling',
            startDate: new Date('2026-10-01T10:00:00Z'), endDate: new Date('2026-10-01T10:30:00Z'),
            getStat: (type: string) => type === DataDuration.type ? { getValue: () => 1800 }
                : type === DataDistance.type ? { getValue: () => 10000 } : null,
            getAllStreams: () => [{ type: 'HeartRate' }], getStreamData: () => values,
        });

        const parse = async (reverse: boolean) => {
            const a = makeActivity([100, 110, 120]);
            const b = makeActivity([110, 100, 120]);
            const activities = reverse ? [b, a] : [a, b];
            const bytes = reverse ? ['source-B', 'source-A'] : ['source-A', 'source-B'];

            for (let index = 0; index < activities.length; index++) {
                hoisted.mockDownload.mockResolvedValueOnce([Buffer.from(bytes[index])]);
                hoisted.fitImporter.getFromArrayBuffer.mockResolvedValueOnce(makeEvent({ getActivities: () => [activities[index]] }));
            }

            hoisted.mergeEvents.mockReturnValueOnce(makeEvent({ getActivities: () => activities }));
            const parsed = await parseFromOriginalFilesStrict([{ path: 'one.fit' }, { path: 'two.fit' }]);
            await assignReimportActivityIds(parsed.finalEvent, 'comparison', { combinedSourceContentHash: parsed.combinedSourceContentHash });

            return [a, b].map(activity => (activity as any).sourceActivityKey);
        };

        const forward = await parse(false);
        expect(forward).toEqual(await parse(true));
        expect(forward[0]).not.toBe(forward[1]);
        expect(forward[0].split(':')[0]).toBe(createHash('sha256').update('source-A').digest('hex'));
        expect(forward[1].split(':')[0]).toBe(createHash('sha256').update('source-B').digest('hex'));
    });

    it('preserves live comparison reports through the transactional event rewrite', async () => {
        const old = { startDate: new Date('2026-10-01T10:00:00Z'), endDate: new Date('2026-10-01T10:30:00Z'),
            type: 'Running', stats: { [DataDuration.type]: { _value: 1800 }, [DataDistance.type]: { _value: 5000 } } };

        const parsedActivity = { ...old, getID: () => 'new-ref',
            getStat: (type: string) => type === DataDuration.type ? { getValue: () => 1800 } : type === DataDistance.type ? { getValue: () => 5000 } : null };

        const parsed = makeEvent({ getActivities: () => [parsedActivity] });
        const liveReport = { referenceId: 'old-ref', testId: 'unknown-test', timestamp: new Date(0), metrics: { gnss: null, streamMetrics: {} } };
        const set = vi.fn().mockResolvedValue(undefined);

        const live = { comparisonTitle: 'Latest title', benchmarkResults: { original: liveReport }, hasBenchmark: true,
            benchmarkStatus: 'draft', toolSource: 'tools/compare', sourceFilesCount: 2, tags: ['review'] };

        hoisted.mockDoc.mockImplementation((path: string) => ({ path, id: path.split('/').at(-1),
            get: vi.fn().mockResolvedValue({ exists: true, data: () => live }), set }));
        await persistReparsedEvent('u1', 'e1', parsed, { comparisonTitle: 'Outdated title' }, [{ id: 'old-ref', data: () => old }] as any, TARGET_SPORTS_LIB_VERSION);
        const adapter = hoisted.eventWriterCtorArgs[0].adapter;
        await adapter.setDoc(['users', 'u1', 'events', 'e1'], { name: 'Parsed event', activities: [], nested: { streams: [] } });
        const payload = set.mock.calls.at(-1)![0];
        expect(payload.comparisonTitle).toBe('Latest title');
        expect(payload.tags).toEqual(['review']);
        expect(payload.benchmarkResults.original).toEqual({ ...liveReport, requiresRegeneration: true, activityLinksResolved: false });
        expect(payload).not.toHaveProperty('activities');
        expect(payload.nested).not.toHaveProperty('streams');
    });

    it('parseFromOriginalFilesStrict should leave keys unset for unresolved indistinguishable duplicates', async () => {
        const buildDuplicateActivity = () => ({
            setID: vi.fn(),
            getID: vi.fn(() => null),
            creator: { name: 'same-device' },
            startDate: new Date('2026-01-01T10:00:00.000Z'),
            endDate: new Date('2026-01-01T10:30:00.000Z'),
            type: 'Run',
            getStat: vi.fn((statType: string) => {
                if (statType === 'duration') {
                    return { getValue: () => 1800 };
                }

                if (statType === 'Distance') {
                    return { getValue: () => 5000 };
                }

                return null;
            }),
        });

        const parsedEvent = {
            setID: vi.fn(),
            getActivities: vi.fn(() => [buildDuplicateActivity(), buildDuplicateActivity()]),
        };

        hoisted.fitImporter.getFromArrayBuffer.mockResolvedValue(parsedEvent as any);

        const result = await parseFromOriginalFilesStrict([{ path: 'users/u1/events/e1/original.fit' }]);
        const activities = result.finalEvent.getActivities() as any[];

        expect(activities).toHaveLength(2);
        expect(activities[0].sourceActivityKey).toBeUndefined();
        expect(activities[1].sourceActivityKey).toBeUndefined();
    });

    it('parseFromOriginalFilesStrict should fail for unsupported extensions', async () => {
        await expect(parseFromOriginalFilesStrict([
            { path: 'unsupported.zip' }
        ])).rejects.toThrow('Unsupported original file extension');
    });

    it('parseFromOriginalFilesStrict should fail when no source files are provided', async () => {
        await expect(parseFromOriginalFilesStrict([])).rejects.toThrow('No source files produced a parsed event');
    });

    it('parseFromOriginalFilesStrict should fail for files without extension', async () => {
        await expect(parseFromOriginalFilesStrict([
            { path: 'users/u1/events/e1/original' }
        ])).rejects.toThrow('Unsupported original file extension');
    });

    it('parseFromOriginalFilesStrict should handle paths ending with a dot as empty extension', async () => {
        await expect(parseFromOriginalFilesStrict([
            { path: 'users/u1/events/e1/original.' }
        ])).rejects.toThrow('Unsupported original file extension');
    });

    it('extractSourceFiles should prefer originalFiles and normalize metadata', () => {
        const sourceFiles = extractSourceFiles({
            originalFiles: [
                { path: 'a.fit', bucket: 'b', originalFilename: 'x.fit', startDate: { toMillis: () => 1000 } }
            ],
            originalFile: { path: 'legacy.fit' },
        });

        expect(sourceFiles).toHaveLength(1);
        expect(sourceFiles[0].path).toBe('a.fit');
        expect(sourceFiles[0].bucket).toBe('b');
    });

    it('extractSourceFiles should normalize all supported startDate shapes', () => {
        const toDateValue = new Date('2026-01-01T00:00:00.000Z');

        const sourceFiles = extractSourceFiles({
            originalFiles: [
                { path: 'to-date.fit', startDate: { toDate: () => toDateValue } },
                { path: 'seconds.fit', startDate: { seconds: 10, nanoseconds: 500000000 } },
                { path: 'seconds-only.fit', startDate: { seconds: 10 } },
                { path: 'number.fit', startDate: 1000 },
                { path: 'string.fit', startDate: '2026-01-02T00:00:00.000Z' },
                { path: 'invalid.fit', startDate: 'not-a-date' },
                { path: 'unknown.fit', startDate: { foo: 'bar' } },
            ],
        });

        expect(sourceFiles[0].startDate?.toISOString()).toBe(toDateValue.toISOString());
        expect(sourceFiles[1].startDate?.getTime()).toBe(10500);
        expect(sourceFiles[2].startDate?.getTime()).toBe(10000);
        expect(sourceFiles[3].startDate?.getTime()).toBe(1000);
        expect(sourceFiles[4].startDate?.toISOString()).toBe('2026-01-02T00:00:00.000Z');
        expect(sourceFiles[5].startDate).toBeUndefined();
        expect(sourceFiles[6].startDate).toBeUndefined();
    });

    it('extractSourceFiles should filter invalid originalFiles entries', () => {
        const sourceFiles = extractSourceFiles({
            originalFiles: [{ bucket: 'missing-path' }],
            originalFile: { path: 'legacy.fit', bucket: 'legacy-bucket' },
        });

        expect(sourceFiles).toEqual([]);
    });

    it('extractSourceFiles should fall back to originalFile when originalFiles is absent', () => {
        const sourceFiles = extractSourceFiles({
            originalFile: { path: 'legacy.fit', bucket: 'legacy-bucket' },
        });

        expect(sourceFiles).toHaveLength(1);
        expect(sourceFiles[0]).toEqual(expect.objectContaining({
            path: 'legacy.fit',
            bucket: 'legacy-bucket',
        }));
    });

    it('applyPreservedFields should keep editable user fields', () => {
        const event: any = {};
        applyPreservedFields(event, {
            isMerge: false,
            mergeType: 'multi',
            description: 'desc',
            privacy: 'private',
            notes: 'notes',
            rpe: 7,
            feeling: 3,
            tags: [' Race ', 'race', '2026'],
            name: 'new-name',
        });
        expect(event.isMerge).toBe(false);
        expect(event.mergeType).toBe('multi');
        expect(event.description).toBe('desc');
        expect(event.privacy).toBe('private');
        expect(event.notes).toBe('notes');
        expect(event.rpe).toBe(7);
        expect(event.feeling).toBe(3);
        expect(event.tags).toEqual(['Race', '2026']);
        expect(event.name).toBe('new-name');
    });

    it('applyPreservedFields should not override isMerge when existing value is not boolean', () => {
        const event: any = { isMerge: true, mergeType: 'benchmark' };
        applyPreservedFields(event, {
            isMerge: 'nope',
            mergeType: 'invalid',
        } as any);

        expect(event.isMerge).toBe(true);
        expect(event.mergeType).toBe('benchmark');
    });

    it('resolveActivityEditCarryover should preserve creator names using deterministic matching when order changes', () => {
        const activityOne = {
            creator: { name: 'new1' },
            setID: vi.fn(),
            startDate: new Date('2026-01-01T10:00:00.000Z'),
            endDate: new Date('2026-01-01T10:30:00.000Z'),
            type: 'Run',
            getStat: vi.fn(() => null),
        };

        const activityTwo = {
            creator: { name: 'new2' },
            startDate: new Date('2026-01-01T12:00:00.000Z'),
            endDate: new Date('2026-01-01T12:30:00.000Z'),
            type: 'Ride',
            getStat: vi.fn(() => null),
        };

        const parsedEvent = {
            getActivities: () => [activityTwo, activityOne],
        } as any;

        const result = resolveActivityEditCarryover(parsedEvent, [
            {
                id: 'a1',
                data: () => ({
                    creator: { name: 'old1' },
                    startDate: new Date('2026-01-01T10:00:00.000Z'),
                    endDate: new Date('2026-01-01T10:30:00.000Z'),
                    type: 'Run',
                }),
            } as any,
            {
                id: 'a2',
                data: () => ({
                    creator: { name: 'old2' },
                    startDate: new Date('2026-01-01T12:00:00.000Z'),
                    endDate: new Date('2026-01-01T12:30:00.000Z'),
                    type: 'Ride',
                }),
            } as any,
        ]);

        expect(result.assignments.size).toBe(2);
        expect(activityOne.creator.name).toBe('old1');
        expect(activityOne.setID).not.toHaveBeenCalled(); // Edit carryover cannot claim a saved ID outside the reservation.
        expect(activityTwo.creator.name).toBe('old2');
    });

    it.each([true, false])('carries edits across renamed multisport legs only with matching source hashes (%s)', async (sameSource) => {
        const makeActivity = (type: string, startMs: number, name: string) => ({
            sourceActivityKey: undefined as string | undefined,
            creator: { name },
            startDate: new Date(startMs),
            endDate: new Date(startMs + 1_800_000),
            type,
            getStat: (statType: string) => statType === DataDuration.type
                ? { getValue: () => 1800 }
                : statType === DataDistance.type ? { getValue: () => 5000 } : null,
        });

        const startMs = Date.parse('2026-07-01T08:00:00.000Z');

        const oldActivities = [
            makeActivity('Hiking', startMs, 'saved-first'),
            makeActivity('Backcountry Skiing', startMs + 3_600_000, 'saved-second'),
        ];

        const parsedActivities = [
            makeActivity('Ski Touring', startMs + 3_600_000, 'parsed-second'),
            makeActivity('Trekking', startMs, 'parsed-first'),
        ];

        const parsedEvent = { getActivities: () => parsedActivities } as any;
        await assignReimportActivityIds({ getActivities: () => oldActivities } as any, 'event', {
            combinedSourceContentHash: 'a'.repeat(64),
        });
        await assignReimportActivityIds(parsedEvent, 'event', {
            combinedSourceContentHash: (sameSource ? 'a' : 'd').repeat(64),
        });
        expect(oldActivities[0].sourceActivityKey).not.toBe(parsedActivities[1].sourceActivityKey);
        expect(oldActivities[1].sourceActivityKey).not.toBe(parsedActivities[0].sourceActivityKey);
        const parsedKeys = parsedActivities.map(activity => activity.sourceActivityKey);

        const result = resolveActivityEditCarryover(parsedEvent, oldActivities.map((activity, index) => ({
            id: `old-${index}`,
            data: () => ({ ...activity, stats: { [DataDuration.type]: 1800, [DataDistance.type]: 5000 } }),
        })) as any);

        expect([...result.assignments].sort()).toEqual(sameSource ? [[0, 1], [1, 0]] : []);
        expect(parsedActivities.map(activity => activity.creator.name)).toEqual(sameSource
            ? ['saved-second', 'saved-first'] : ['parsed-second', 'parsed-first']);
        expect(parsedActivities.map(activity => activity.sourceActivityKey)).toEqual(parsedKeys);
    });

    it.each(['Unknown', 'Unknown Device', ' UNKNOWN   DEVICE '])(
        'resolveActivityEditCarryover should replace parser placeholder creator %j',
        (existingCreatorName) => {
            const parsedActivity = {
                creator: { name: 'Garmin Edge 1030 Plus' },
                startDate: new Date('2026-01-01T10:00:00.000Z'),
                endDate: new Date('2026-01-01T10:30:00.000Z'),
                type: 'Ride',
                getStat: vi.fn(() => null),
            };

            const parsedEvent = {
                getActivities: () => [parsedActivity],
            } as any;

            const result = resolveActivityEditCarryover(parsedEvent, [{
                id: 'a1',
                data: () => ({
                    creator: { name: existingCreatorName },
                    startDate: new Date('2026-01-01T10:00:00.000Z'),
                    endDate: new Date('2026-01-01T10:30:00.000Z'),
                    type: 'Ride',
                }),
            } as any]);

            expect(result.assignments.size).toBe(1);
            expect(parsedActivity.creator.name).toBe('Garmin Edge 1030 Plus');
        },
    );

    it.each(['Unknown', 'Unknown Device', ''])(
        'resolveActivityEditCarryover should retain a placeholder when the new creator is %j',
        (parsedCreatorName) => {
            const parsedActivity = {
                creator: { name: parsedCreatorName },
                startDate: new Date('2026-01-01T10:00:00.000Z'),
                endDate: new Date('2026-01-01T10:30:00.000Z'),
                type: 'Ride',
                getStat: vi.fn(() => null),
            };

            const parsedEvent = {
                getActivities: () => [parsedActivity],
            } as any;

            resolveActivityEditCarryover(parsedEvent, [{
                id: 'a1',
                data: () => ({
                    creator: { name: 'Unknown Device' },
                    startDate: new Date('2026-01-01T10:00:00.000Z'),
                    endDate: new Date('2026-01-01T10:30:00.000Z'),
                    type: 'Ride',
                }),
            } as any]);

            expect(parsedActivity.creator.name).toBe('Unknown Device');
        },
    );

    it('resolveActivityEditCarryover should leave creator unchanged on ambiguous matches', () => {
        const sharedStart = new Date('2026-01-01T10:00:00.000Z');
        const activityOne = { creator: { name: 'keep-me' }, startDate: sharedStart, type: 'Run', getStat: vi.fn(() => null) };
        const activityTwo = { creator: { name: 'keep-me-2' }, startDate: sharedStart, type: 'Run', getStat: vi.fn(() => null) };

        const parsedEvent = {
            getActivities: () => [activityOne, activityTwo],
        } as any;

        const result = resolveActivityEditCarryover(parsedEvent, [
            { id: 'a1', data: () => ({ creator: { name: 'old-1' }, startDate: sharedStart, type: 'Run' }) } as any,
            { id: 'a2', data: () => ({ creator: { name: 'old-2' }, startDate: sharedStart, type: 'Run' }) } as any,
        ]);

        expect(activityOne.creator.name).toBe('keep-me');
        expect(activityTwo.creator.name).toBe('keep-me-2');
        expect(result.assignments.size).toBe(0);
        expect(result.unmatchedParsedIndexes).toEqual([0, 1]);
        expect(result.unmatchedExistingIndexes).toEqual([0, 1]);
    });

    it('resolveActivityEditCarryover should decode legacy _value stats for strict matching', () => {
        const sharedStart = new Date('2026-01-01T10:00:00.000Z');
        const sharedEnd = new Date('2026-01-01T10:30:00.000Z');

        const parsedFirst = {
            creator: { name: 'new-first' },
            startDate: sharedStart,
            endDate: sharedEnd,
            type: 'Run',
            getStat: vi.fn((type: string) => {
                if (type === 'duration') {
                    return { getValue: () => 100 };
                }

                if (type === 'Distance') {
                    return { getValue: () => 1000 };
                }

                return null;
            }),
        };

        const parsedSecond = {
            creator: { name: 'new-second' },
            startDate: sharedStart,
            endDate: sharedEnd,
            type: 'Run',
            getStat: vi.fn((type: string) => {
                if (type === 'duration') {
                    return { getValue: () => 200 };
                }

                if (type === 'Distance') {
                    return { getValue: () => 2000 };
                }

                return null;
            }),
        };

        const parsedEvent = {
            getActivities: () => [parsedSecond, parsedFirst],
        } as any;

        const result = resolveActivityEditCarryover(parsedEvent, [
            {
                id: 'a-1',
                data: () => ({
                    creator: { name: 'old-first' },
                    startDate: sharedStart,
                    endDate: sharedEnd,
                    type: 'Run',
                    stats: {
                        duration: { _value: 100 },
                        Distance: { _value: 1000 },
                    },
                }),
            } as any,
            {
                id: 'a-2',
                data: () => ({
                    creator: { name: 'old-second' },
                    startDate: sharedStart,
                    endDate: sharedEnd,
                    type: 'Run',
                    stats: {
                        duration: { _value: 200 },
                        Distance: { _value: 2000 },
                    },
                }),
            } as any,
        ]);

        expect(result.assignments.size).toBe(2);
        expect(parsedFirst.creator.name).toBe('old-first');
        expect(parsedSecond.creator.name).toBe('old-second');
    });

    it('assignReimportActivityIds should always assign deterministic ids by sourceActivityKey', async () => {
        const combinedHash = 'a'.repeat(64);
        const sourceKeyOne = `${combinedHash}:${'1'.repeat(64)}:0`;
        const sourceKeyTwo = `${combinedHash}:${'2'.repeat(64)}:0`;

        const activityOne = {
            setID: vi.fn(),
            getID: vi.fn(() => 'old-id-1'),
            sourceActivityKey: sourceKeyOne,
        };

        const activityTwo = {
            setID: vi.fn(),
            getID: vi.fn(() => 'old-id-2'),
            sourceActivityKey: sourceKeyTwo,
        };

        const parsedEvent = {
            getActivities: () => [activityOne, activityTwo],
        } as any;

        await assignReimportActivityIds(parsedEvent, 'event-1', {
            combinedSourceContentHash: combinedHash,
        });

        expect(hoisted.mockGenerateActivityIDFromSourceKey).toHaveBeenNthCalledWith(1, 'event-1', sourceKeyOne);
        expect(hoisted.mockGenerateActivityIDFromSourceKey).toHaveBeenNthCalledWith(2, 'event-1', sourceKeyTwo);
        expect(activityOne.setID).toHaveBeenCalledWith(`new-event-1-${sourceKeyOne}`);
        expect(activityTwo.setID).toHaveBeenCalledWith(`new-event-1-${sourceKeyTwo}`);
    });

    it('leaves saved-ID reuse to guarded preparation instead of claiming it during source-key generation', async () => {
        const parsed = { startDate: new Date(1000), endDate: new Date(61000), type: 'Running',
            getStat: () => ({ getValue: () => 60 }), setID: vi.fn(), getID: () => 'provisional' };

        hoisted.mockGenerateActivityIDFromSourceKey.mockResolvedValueOnce('derived-id');
        await assignReimportActivityIds({ getActivities: () => [parsed] } as any, 'event', {
            combinedSourceContentHash: 'a'.repeat(64),
            existingActivities: [{ ...parsed, getID: () => 'saved-id' }],
        });
        expect(parsed.setID).toHaveBeenCalledExactlyOnceWith('derived-id');
    });

    it('assignReimportActivityIds should keep key-based ids stable even when parsed order changes', async () => {
        const combinedHash = 'c'.repeat(64);
        const sourceKeyA = `${combinedHash}:${'a'.repeat(64)}:0`;
        const sourceKeyB = `${combinedHash}:${'b'.repeat(64)}:0`;

        const firstOrder = [
            { setID: vi.fn(), sourceActivityKey: sourceKeyA },
            { setID: vi.fn(), sourceActivityKey: sourceKeyB },
        ];

        const secondOrder = [
            { setID: vi.fn(), sourceActivityKey: sourceKeyB },
            { setID: vi.fn(), sourceActivityKey: sourceKeyA },
        ];

        await assignReimportActivityIds({ getActivities: () => firstOrder } as any, 'event-2', {
            combinedSourceContentHash: combinedHash,
        });
        await assignReimportActivityIds({ getActivities: () => secondOrder } as any, 'event-2', {
            combinedSourceContentHash: combinedHash,
        });

        const idsByKeyFirst = new Map(firstOrder.map((activity: any) => [activity.sourceActivityKey, activity.setID.mock.calls[0][0]]));
        const idsByKeySecond = new Map(secondOrder.map((activity: any) => [activity.sourceActivityKey, activity.setID.mock.calls[0][0]]));

        expect(idsByKeyFirst.get(sourceKeyA)).toBe(idsByKeySecond.get(sourceKeyA));
        expect(idsByKeyFirst.get(sourceKeyB)).toBe(idsByKeySecond.get(sourceKeyB));
    });

    it('assignReimportActivityIds should restamp missing or non-SHA keys before assigning ids', async () => {
        const combinedHash = 'd'.repeat(64);

        const parsedActivities = [
            {
                setID: vi.fn(),
                startDate: new Date('2026-01-01T10:00:00.000Z'),
                endDate: new Date('2026-01-01T10:30:00.000Z'),
                type: 'Run',
                creator: { name: 'first' },
                getStat: vi.fn(() => null),
            },
            {
                setID: vi.fn(),
                sourceActivityKey: 'legacy-key',
                startDate: new Date('2026-01-01T12:00:00.000Z'),
                endDate: new Date('2026-01-01T12:30:00.000Z'),
                type: 'Ride',
                creator: { name: 'second' },
                getStat: vi.fn(() => null),
            },
        ];

        await assignReimportActivityIds({
            getActivities: () => parsedActivities,
        } as any, 'event-3', {
            combinedSourceContentHash: combinedHash,
        });

        expect(hoisted.mockGenerateActivityIDFromSourceKey).toHaveBeenCalledTimes(2);
        const firstKey = hoisted.mockGenerateActivityIDFromSourceKey.mock.calls[0]?.[1] as string;
        const secondKey = hoisted.mockGenerateActivityIDFromSourceKey.mock.calls[1]?.[1] as string;
        expect(firstKey).toMatch(/^[a-f0-9]{64}:[a-f0-9]{64}:[0-9]+$/);
        expect(secondKey).toMatch(/^[a-f0-9]{64}:[a-f0-9]{64}:[0-9]+$/);
        expect(firstKey.startsWith(`${combinedHash}:`)).toBe(true);
        expect(secondKey.startsWith(`${combinedHash}:`)).toBe(true);
    });

    it('assignReimportActivityIds should restamp malformed sha-prefix keys before assigning ids', async () => {
        const combinedHash = 'e'.repeat(64);
        const malformedKey = `${'a'.repeat(64)}:legacy-signature:0`;

        const parsedActivities = [
            {
                setID: vi.fn(),
                sourceActivityKey: malformedKey,
                startDate: new Date('2026-01-01T09:00:00.000Z'),
                endDate: new Date('2026-01-01T09:30:00.000Z'),
                type: 'Run',
                creator: { name: 'legacy' },
                getStat: vi.fn(() => null),
            },
        ];

        await assignReimportActivityIds({
            getActivities: () => parsedActivities,
        } as any, 'event-legacy', {
            combinedSourceContentHash: combinedHash,
        });

        expect(hoisted.mockGenerateActivityIDFromSourceKey).toHaveBeenCalledTimes(1);
        const assignedKey = hoisted.mockGenerateActivityIDFromSourceKey.mock.calls[0]?.[1] as string;
        expect(assignedKey).toMatch(/^[a-f0-9]{64}:[a-f0-9]{64}:[0-9]+$/);
        expect(assignedKey).not.toBe(malformedKey);
        expect(assignedKey.startsWith(`${combinedHash}:`)).toBe(true);
    });

    it('assignReimportActivityIds should fail when combinedSourceContentHash is missing or invalid', async () => {
        const missingHashEvent = {
            getActivities: () => [{ setID: vi.fn(), sourceActivityKey: `${'e'.repeat(64)}:${'1'.repeat(64)}:0` }],
        } as any;

        await expect(assignReimportActivityIds(missingHashEvent, 'event-3', {
            combinedSourceContentHash: '',
        }))
            .rejects
            .toThrow('Missing or invalid combinedSourceContentHash');

        const invalidHashEvent = {
            getActivities: () => [{ setID: vi.fn(), sourceActivityKey: `${'f'.repeat(64)}:${'2'.repeat(64)}:0` }],
        } as any;

        await expect(assignReimportActivityIds(invalidHashEvent, 'event-3', {
            combinedSourceContentHash: 'not-a-sha',
        }))
            .rejects
            .toThrow('Missing or invalid combinedSourceContentHash');
    });

    it.each([false, true])('terminalizes ambiguous source-key assignment before assigning IDs (duplicate keys: %s)', async duplicateKeys => {
        const combinedHash = 'f'.repeat(64);

        const ambiguousActivities = [
            {
                setID: vi.fn(),
                startDate: new Date('2026-01-01T10:00:00.000Z'),
                endDate: new Date('2026-01-01T10:30:00.000Z'),
                type: 'Run',
                creator: { name: 'same' },
                getStat: vi.fn(() => null),
            },
            {
                setID: vi.fn(),
                startDate: new Date('2026-01-01T10:00:00.000Z'),
                endDate: new Date('2026-01-01T10:30:00.000Z'),
                type: 'Run',
                creator: { name: 'same' },
                getStat: vi.fn(() => null),
            },
        ];

        if (duplicateKeys) for (const activity of ambiguousActivities)
            Object.assign(activity, { sourceActivityKey: `${combinedHash}:${'a'.repeat(64)}:0` });

        const error = await assignReimportActivityIds({
            getActivities: () => ambiguousActivities,
        } as any, 'event-3', {
            combinedSourceContentHash: combinedHash,
        }).then(() => null, (error: unknown) => error);

        expect(error).toMatchObject({ code: 'ACTIVITY_IDENTITY_CONFLICT', message: ACTIVITY_IDENTITY_CONFLICT_MESSAGE });
        expect(isSportsLibReparseTerminalFailureMessage((error as Error).message)).toBe(true);
        expect(getSportsLibReparseFailureReason((error as Error).message)).toBe('ACTIVITY_IDENTITY_CONFLICT');
        expect(hoisted.mockGenerateActivityIDFromSourceKey).not.toHaveBeenCalled();

        for (const activity of ambiguousActivities) expect(activity.setID).not.toHaveBeenCalled();
    });

    it('persistReparsedEvent should delete stale activities and write processing metadata', async () => {
        hoisted.mockCollection.mockReturnValue(makeCollectionQuery([
            { id: 'a1', ref: { path: 'users/u1/activities/a1' } },
            { id: 'a2', ref: { path: 'users/u1/activities/a2' } },
        ]));
        const setCalls: Array<{ path: string; payload?: Record<string, unknown>; options?: Record<string, unknown> }> = [];
        hoisted.mockDoc.mockImplementation((path: string) => ({
            path,
            set: vi.fn(async (payload: Record<string, unknown>, options?: Record<string, unknown>) => {
                setCalls.push({ path, payload, options });
            }),
            get: vi.fn().mockResolvedValue({ exists: true, data: () => ({}) }),
        }));

        const parsedEvent = {
            setID: vi.fn(),
            getActivities: vi.fn(() => [{ getID: () => 'a1' }]),
        } as any;

        const result = await persistReparsedEvent(
            'u1',
            'e1',
            parsedEvent,
            { originalFiles: [{ path: 'orig.fit' }], isMerge: false, mergeType: 'multi' },
            [
                { id: 'a1', data: () => ({}) } as any,
                { id: 'a2', data: () => ({}) } as any,
            ],
            '9.0.99',
        );

        expect(result.staleActivitiesDeleted).toBe(1);
        expect(hoisted.mockTransactionDelete).toHaveBeenCalledTimes(1);
        expect(hoisted.mockTransactionDelete).toHaveBeenCalledWith(expect.objectContaining({
            path: 'users/u1/activities/a2',
        }));
        const processingCall = setCalls.find(call => call.path.includes('/metaData/processing'));
        expect(processingCall).toBeTruthy();
        expect(processingCall?.payload).toEqual(expect.objectContaining({
            processingEntity: 'event',
            sportsLibVersion: '9.0.99',
            sportsLibVersionCode: sportsLibVersionToCode('9.0.99'),
            processedAt: 'SERVER_TIMESTAMP',
        }));
        const mergeMetadataCall = setCalls.find(call => call.path === 'users/u1/events/e1');
        expect(mergeMetadataCall?.payload).toEqual(expect.objectContaining({
            isMerge: false,
            mergeType: 'multi',
        }));
        expect(mergeMetadataCall?.options).toEqual({ merge: true });
        expect(hoisted.mockWriteAllEventData).toHaveBeenCalled();
    });

    it('refreshes cleanup membership in bounded pages even when the initial snapshot had no children', async () => {
        const firstPage = Array.from({ length: 400 }, (_, index) => {
            const id = `leg-${index.toString().padStart(3, '0')}`;

            return { id, ref: { path: `users/u1/activities/${id}` } };
        });

        const query = makeCollectionQuery([]);
        query.get.mockResolvedValueOnce({ empty: false, docs: firstPage }).mockResolvedValueOnce({ empty: false, docs: [
            { id: 'late-partial', ref: { path: 'users/u1/activities/late-partial' } },
            { id: 'last-current', ref: { path: 'users/u1/activities/last-current' } },
        ] });
        hoisted.mockCollection.mockReturnValue(query);

        const result = await persistReparsedEvent('u1', 'e1', {
            setID: vi.fn(), getActivities: () => [{ getID: () => 'leg-000' }, { getID: () => 'last-current' }],
        } as any, {}, [], TARGET_SPORTS_LIB_VERSION);

        expect(result.staleActivitiesDeleted).toBe(400);
        expect(query.where).toHaveBeenCalledWith('eventID', '==', 'e1');
        expect(query.limit).toHaveBeenCalledWith(400);
        expect(query.startAfter).toHaveBeenCalledWith('leg-399');
        expect(hoisted.mockTransactionDelete).toHaveBeenCalledTimes(400);
        expect(hoisted.mockTransactionDelete).not.toHaveBeenCalledWith(firstPage[0].ref);
        expect(hoisted.mockTransactionDelete).not.toHaveBeenCalledWith({ path: 'users/u1/activities/last-current' });
        expect(sourceWriteGuard.assertCurrent).toHaveBeenCalledTimes(3); // Both cleanup pages and atomic source completion.
    });

    it('does not delete a former child that no longer belongs to this event', async () => {
        const query = makeCollectionQuery([]); hoisted.mockCollection.mockReturnValue(query);

        const result = await persistReparsedEvent('u1', 'e1', {
            setID: vi.fn(), getActivities: () => [{ getID: () => 'current' }],
        } as any, {}, [{ id: 'moved', data: () => ({ eventID: 'e1' }) }], TARGET_SPORTS_LIB_VERSION);

        expect(result.staleActivitiesDeleted).toBe(0);
        expect(query.where).toHaveBeenCalledWith('eventID', '==', 'e1');
        expect(hoisted.mockTransactionDelete).not.toHaveBeenCalled();
    });

    it('persistReparsedEvent should log persistence phase checkpoints', async () => {
        hoisted.mockCollection.mockReturnValue(makeCollectionQuery([
            { id: 'a1', ref: { path: 'users/u1/activities/a1' } },
            { id: 'a2', ref: { path: 'users/u1/activities/a2' } },
        ]));

        const parsedEvent = {
            setID: vi.fn(),
            getActivities: vi.fn(() => [{ getID: () => 'a1' }]),
        } as any;

        await persistReparsedEvent(
            'u1',
            'e1',
            parsedEvent,
            { isMerge: true, mergeType: 'multi' },
            [
                { id: 'a1', data: () => ({}) } as any,
                { id: 'a2', data: () => ({}) } as any,
            ],
            TARGET_SPORTS_LIB_VERSION,
        );

        const startedPhases = hoisted.mockLoggerInfo.mock.calls
            .filter(([message]) => message === '[sports-lib-reparse] Persistence phase started.')
            .map(([, context]) => (context as Record<string, unknown>).phase);

        const completedCalls = hoisted.mockLoggerInfo.mock.calls
            .filter(([message]) => message === '[sports-lib-reparse] Persistence phase completed.');

        const completedPhases = completedCalls
            .map(([, context]) => (context as Record<string, unknown>).phase);

        expect(startedPhases).toEqual([
            'write_all_event_data',
            'merge_metadata',
            'delete_stale_activities',
            'processing_metadata',
        ]);
        expect(completedPhases).toEqual(startedPhases);
        expect(completedCalls.find(([, context]) => (context as Record<string, unknown>).phase === 'delete_stale_activities')?.[1])
            .toEqual(expect.objectContaining({
                staleActivitiesDeleted: 1,
                durationMs: expect.any(Number),
            }));
    });

    it('persistReparsedEvent should retry retryable stale activity delete transaction failures', async () => {
        hoisted.mockCollection.mockReturnValue(makeCollectionQuery([
            { id: 'a1', ref: { path: 'users/u1/activities/a1' } },
            { id: 'a2', ref: { path: 'users/u1/activities/a2' } },
        ]));

        const invalidTransactionError = Object.assign(new Error('3 INVALID_ARGUMENT: Invalid transaction.'), {
            code: 3,
            details: 'Invalid transaction.',
        });

        hoisted.mockRunTransaction
            .mockImplementationOnce(async () => {
                throw invalidTransactionError;
            })
            .mockImplementation(async (callback: any) => callback({
                set: hoisted.mockTransactionSet,
                delete: hoisted.mockTransactionDelete,
                get: vi.fn(async (ref: any) => ref.get()),
            }));
        hoisted.mockDoc.mockImplementation((path: string) => ({
            path,
            set: vi.fn().mockResolvedValue(undefined),
            get: vi.fn().mockResolvedValue({ exists: true, data: () => ({}) }),
        }));

        await persistReparsedEvent(
            'u1',
            'e1',
            {
                setID: vi.fn(),
                getActivities: vi.fn(() => [{ getID: () => 'a1' }]),
            } as any,
            {},
            [
                { id: 'a1', data: () => ({}) } as any,
                { id: 'a2', data: () => ({}) } as any,
            ],
            TARGET_SPORTS_LIB_VERSION,
        );

        expect(hoisted.mockRunTransaction).toHaveBeenCalledTimes(3);
        expect(hoisted.mockTransactionDelete).toHaveBeenCalledWith(expect.objectContaining({
            path: 'users/u1/activities/a2',
        }));
        expect(hoisted.mockLoggerWarn).toHaveBeenCalledWith(
            '[sports-lib-reparse] Retrying Firestore transaction after retryable failure.',
            expect.objectContaining({
                uid: 'u1',
                phase: 'sports_lib_reparse_delete_stale_activities',
                attempt: 1,
                maxAttempts: 3,
                code: 3,
                error: '3 INVALID_ARGUMENT: Invalid transaction.',
            }),
        );
    });

    it('persistReparsedEvent should not depend on admin.firestore.FieldValue', async () => {
        const firestoreFn = admin.firestore as typeof admin.firestore & { FieldValue?: unknown };
        const originalFieldValue = firestoreFn.FieldValue;
        firestoreFn.FieldValue = undefined;

        try {
            const setCalls: Array<{ path: string; payload?: Record<string, unknown> }> = [];
            hoisted.mockDoc.mockImplementation((path: string) => ({
                path,
                set: vi.fn(async (payload: Record<string, unknown>) => {
                    setCalls.push({ path, payload });
                }),
                get: vi.fn().mockResolvedValue({ exists: true, data: () => ({}) }),
            }));

            const parsedEvent = {
                setID: vi.fn(),
                getActivities: vi.fn(() => [{ getID: () => 'a1' }]),
            } as any;

            await persistReparsedEvent(
                'u1',
                'e1',
                parsedEvent,
                {},
                [{ id: 'a1', data: () => ({}) } as any],
                TARGET_SPORTS_LIB_VERSION,
            );

            const processingCall = setCalls.find(call => call.path.includes('/metaData/processing'));
            expect(processingCall?.payload).toEqual(expect.objectContaining({
                processingEntity: 'event',
                processedAt: 'SERVER_TIMESTAMP',
            }));
        } finally {
            firestoreFn.FieldValue = originalFieldValue;
        }
    });

    it('persistReparsedEvent should avoid batch delete when there are no stale activities', async () => {
        const parsedEvent = {
            setID: vi.fn(),
            getActivities: vi.fn(() => [{ getID: () => 'a1' }]),
        } as any;

        const result = await persistReparsedEvent(
            'u1',
            'e1',
            parsedEvent,
            {},
            [{ id: 'a1', data: () => ({}) } as any],
            TARGET_SPORTS_LIB_VERSION,
        );

        expect(result.staleActivitiesDeleted).toBe(0);
        expect(hoisted.mockBatchDelete).not.toHaveBeenCalled();
        expect(hoisted.mockBatchCommit).not.toHaveBeenCalled();
        expect(hoisted.mockTransactionDelete).not.toHaveBeenCalled();
    });

    it('persistReparsedEvent should wire working firestore/log adapters into EventWriter', async () => {
        hoisted.mockCollection.mockImplementation((path: string) => {
            if (path === 'tmp') {
                return {
                    doc: vi.fn(() => ({ id: 'generated-id' })),
                } as any;
            }

            if (path.includes('/subscriptions')) {
                return makeCollectionQuery([]);
            }

            if (path.includes('/activities')) {
                return makeCollectionQuery([]);
            }

            return makeCollectionQuery([]);
        });

        hoisted.mockDoc.mockImplementation((path: string) => ({
            path,
            set: vi.fn().mockResolvedValue(undefined),
            get: vi.fn().mockResolvedValue({ exists: true, data: () => ({}) }),
        }));

        hoisted.mockWriteAllEventData.mockImplementationOnce(async () => {
            const ctorArgs = hoisted.eventWriterCtorArgs.at(-1);
            expect(ctorArgs).toBeTruthy();

            await ctorArgs!.adapter.setDoc(['users', 'u1', 'events', 'e1'], { probe: true });
            const blob = ctorArgs!.adapter.createBlob(Uint8Array.from([1, 2, 3]));
            expect(Buffer.isBuffer(blob)).toBe(true);
            expect(ctorArgs!.adapter.generateID()).toBe('generated-id');

            ctorArgs!.logger.info('info-test');
            ctorArgs!.logger.warn('warn-test');
            ctorArgs!.logger.error('error-test');
        });

        const parsedEvent = {
            setID: vi.fn(),
            getActivities: vi.fn(() => [{ getID: () => 'a1' }]),
        } as any;

        await persistReparsedEvent(
            'u1',
            'e1',
            parsedEvent,
            {},
            [{ id: 'a1', data: () => ({}) } as any],
            TARGET_SPORTS_LIB_VERSION,
        );

        expect(hoisted.mockDoc).toHaveBeenCalledWith('users/u1/events/e1');
        expect(hoisted.mockGetUserDeletionGuardStateInTransaction).toHaveBeenCalled();
        expect(hoisted.mockTransactionSet).toHaveBeenCalledWith(
            expect.objectContaining({ path: 'users/u1/events/e1' }),
            { probe: true, benchmarkSourceRevision: 0, benchmarkSourceWritePending: true },
            undefined,
        );
    });

    it('persistReparsedEvent should preserve the latest user-edited event fields inside the write transaction', async () => {
        hoisted.mockRunTransaction.mockImplementation(async (callback: any) => callback({
            set: hoisted.mockTransactionSet,
            delete: hoisted.mockTransactionDelete,
            get: vi.fn(async (ref: any) => ref.path ? {
                exists: true,
                data: () => ({
                    name: 'Latest name',
                    description: 'Latest description',
                    privacy: 'private',
                    notes: 'Latest notes',
                    rpe: 8,
                    feeling: 3,
                    tags: ['Latest'],
                }),
            } : ref.get()),
        }));
        hoisted.mockDoc.mockImplementation((path: string) => ({
            path,
            set: vi.fn().mockResolvedValue(undefined),
            get: vi.fn().mockResolvedValue({ exists: true, data: () => ({}) }),
        }));
        hoisted.mockWriteAllEventData.mockImplementationOnce(async () => {
            const ctorArgs = hoisted.eventWriterCtorArgs.at(-1);
            await ctorArgs!.adapter.setDoc(['users', 'u1', 'events', 'e1'], {
                name: 'Parsed name',
                description: 'Parsed description',
                privacy: 'public',
                notes: 'Parsed notes',
                rpe: 1,
                feeling: 1,
                tags: ['Stale'],
                stats: { 'Recovery Time': 46_140 },
                activities: [{ streams: [{ type: 'Power' }] }],
                diagnostics: { keep: true, streams: [{ type: 'Pace' }] },
            });
        });

        await persistReparsedEvent(
            'u1',
            'e1',
            { setID: vi.fn(), getActivities: vi.fn(() => [{ getID: () => 'a1' }]) } as any,
            {},
            [{ id: 'a1', data: () => ({}) } as any],
            TARGET_SPORTS_LIB_VERSION,
        );

        expect(hoisted.mockTransactionSet).toHaveBeenCalledWith(
            expect.objectContaining({ path: 'users/u1/events/e1' }),
            {
                name: 'Latest name',
                description: 'Latest description',
                privacy: 'private',
                notes: 'Latest notes',
                rpe: 8,
                feeling: 3,
                tags: ['Latest'],
                stats: { 'Recovery Time': 46_140 },
                diagnostics: { keep: true },
                benchmarkSourceRevision: 0,
                benchmarkSourceWritePending: true,
            },
            undefined,
        );
    });

    it('persistReparsedEvent should skip adapter writes when account deletion starts inside persistence', async () => {
        hoisted.mockDoc.mockImplementation((path: string) => ({
            path,
            set: vi.fn().mockResolvedValue(undefined),
            get: vi.fn().mockResolvedValue({ exists: true, data: () => ({}) }),
        }));
        hoisted.mockGetUserDeletionGuardStateInTransaction.mockResolvedValueOnce({
            userExists: true,
            deletionInProgress: true,
            shouldSkip: true,
        });
        hoisted.mockWriteAllEventData.mockImplementationOnce(async () => {
            const ctorArgs = hoisted.eventWriterCtorArgs.at(-1);
            await ctorArgs!.adapter.setDoc(['users', 'u1', 'events', 'e1'], { probe: true });
        });

        await expect(persistReparsedEvent(
            'u1',
            'e1',
            {
                setID: vi.fn(),
                getActivities: vi.fn(() => [{ getID: () => 'a1' }]),
            } as any,
            {},
            [{ id: 'a1', data: () => ({}) } as any],
            TARGET_SPORTS_LIB_VERSION,
        )).rejects.toMatchObject({
            name: 'EventWriteSkippedForDeletedUserError',
        });

        expect(hoisted.mockTransactionSet).not.toHaveBeenCalled();
        expect(hoisted.mockTransactionDelete).not.toHaveBeenCalled();
    });

    it('persistReparsedEvent should skip stale activity deletes when account deletion starts before cleanup', async () => {
        hoisted.mockGetUserDeletionGuardStateInTransaction.mockResolvedValueOnce({
            userExists: false,
            deletionInProgress: false,
            shouldSkip: true,
        });

        await expect(persistReparsedEvent(
            'u1',
            'e1',
            {
                setID: vi.fn(),
                getActivities: vi.fn(() => [{ getID: () => 'a1' }]),
            } as any,
            {},
            [
                { id: 'a1', data: () => ({}) } as any,
                { id: 'a2', data: () => ({}) } as any,
            ],
            TARGET_SPORTS_LIB_VERSION,
        )).rejects.toMatchObject({
            name: 'EventWriteSkippedForDeletedUserError',
        });

        expect(hoisted.mockTransactionDelete).not.toHaveBeenCalled();
    });

    it('persistReparsedEvent should skip processing metadata when account deletion starts after activity cleanup', async () => {
        hoisted.mockGetUserDeletionGuardStateInTransaction.mockResolvedValueOnce({
            userExists: true,
            deletionInProgress: true,
            shouldSkip: true,
        });

        await expect(persistReparsedEvent(
            'u1',
            'e1',
            {
                setID: vi.fn(),
                getActivities: vi.fn(() => [{ getID: () => 'a1' }]),
            } as any,
            {},
            [{ id: 'a1', data: () => ({}) } as any],
            TARGET_SPORTS_LIB_VERSION,
        )).rejects.toMatchObject({
            name: 'EventWriteSkippedForDeletedUserError',
        });

        expect(hoisted.mockTransactionSet).not.toHaveBeenCalled();
    });

    it('shouldEventBeReparsed should apply semver-based candidate logic', async () => {
        const missingProcessingRef = {
            path: 'users/u1/events/e-missing-doc',
            collection: vi.fn(() => ({
                doc: vi.fn(() => ({
                    get: vi.fn().mockResolvedValue({ exists: false, data: () => ({}) }),
                })),
            })),
        } as any;

        const matchingRef = {
            path: 'users/u1/events/e-matching',
            collection: vi.fn(() => ({
                doc: vi.fn(() => ({
                    get: vi.fn().mockResolvedValue({ exists: true, data: () => ({ sportsLibVersion: TARGET_SPORTS_LIB_VERSION }) }),
                })),
            })),
        } as any;

        const lowerRef = {
            path: 'users/u1/events/e-lower',
            collection: vi.fn(() => ({
                doc: vi.fn(() => ({
                    get: vi.fn().mockResolvedValue({ exists: true, data: () => ({ sportsLibVersion: LOWER_SPORTS_LIB_VERSION }) }),
                })),
            })),
        } as any;

        const higherRef = {
            path: 'users/u1/events/e-higher',
            collection: vi.fn(() => ({
                doc: vi.fn(() => ({
                    get: vi.fn().mockResolvedValue({ exists: true, data: () => ({ sportsLibVersion: HIGHER_SPORTS_LIB_VERSION }) }),
                })),
            })),
        } as any;

        const missingVersionRef = {
            path: 'users/u1/events/e-missing-version',
            collection: vi.fn(() => ({
                doc: vi.fn(() => ({
                    get: vi.fn().mockResolvedValue({ exists: true, data: () => ({}) }),
                })),
            })),
        } as any;

        const malformedVersionRef = {
            path: 'users/u1/events/e-malformed',
            collection: vi.fn(() => ({
                doc: vi.fn(() => ({
                    get: vi.fn().mockResolvedValue({ exists: true, data: () => ({ sportsLibVersion: 'unknown' }) }),
                })),
            })),
        } as any;

        await expect(shouldEventBeReparsed(missingProcessingRef, TARGET_SPORTS_LIB_VERSION)).resolves.toBe(true);
        await expect(shouldEventBeReparsed(missingVersionRef, TARGET_SPORTS_LIB_VERSION)).resolves.toBe(true);
        await expect(shouldEventBeReparsed(matchingRef, TARGET_SPORTS_LIB_VERSION)).resolves.toBe(false);
        await expect(shouldEventBeReparsed(lowerRef, TARGET_SPORTS_LIB_VERSION)).resolves.toBe(true);
        await expect(shouldEventBeReparsed(higherRef, TARGET_SPORTS_LIB_VERSION)).resolves.toBe(false);
        await expect(shouldEventBeReparsed(malformedVersionRef, TARGET_SPORTS_LIB_VERSION))
            .rejects
            .toThrow('Invalid stored sports-lib version "unknown" at users/u1/events/e-malformed');
        await expect(shouldEventBeReparsed(matchingRef, 'not-semver'))
            .rejects
            .toThrow('Invalid target sports-lib version "not-semver"');
    });

    it('writeReparseStatus should write merged status payload to event metadata doc', async () => {
        const set = vi.fn().mockResolvedValue(undefined);
        hoisted.mockDoc.mockImplementation((path: string) => ({
            path,
            set,
            get: vi.fn().mockResolvedValue({ exists: true, data: () => ({}) }),
        }));

        await writeReparseStatus('u1', 'e1', {
            status: 'completed',
            targetSportsLibVersion: TARGET_SPORTS_LIB_VERSION,
            checkedAt: 'ts' as any,
        });

        expect(hoisted.mockDoc).toHaveBeenCalledWith('users/u1/events/e1/metaData/reparseStatus');
        expect(set).toHaveBeenCalledWith(expect.objectContaining({
            status: 'completed',
            targetSportsLibVersion: TARGET_SPORTS_LIB_VERSION,
        }), { merge: true });
    });

    it('writeReparseStatus should retry retryable Firestore transaction failures', async () => {
        const set = vi.fn().mockResolvedValue(undefined);

        const invalidTransactionError = Object.assign(new Error('3 INVALID_ARGUMENT: Invalid transaction.'), {
            code: 3,
            details: 'Invalid transaction.',
        });

        hoisted.mockDoc.mockImplementation((path: string) => ({
            path,
            set,
            get: vi.fn().mockResolvedValue({ exists: true, data: () => ({}) }),
        }));
        hoisted.mockRunTransaction
            .mockImplementationOnce(async () => {
                throw invalidTransactionError;
            })
            .mockImplementationOnce(async (callback: any) => callback({
                set: hoisted.mockTransactionSet,
                delete: hoisted.mockTransactionDelete,
                get: vi.fn(async (ref: any) => ref.get()),
            }));

        await writeReparseStatus('u1', 'e1', {
            status: 'completed',
            targetSportsLibVersion: TARGET_SPORTS_LIB_VERSION,
            checkedAt: 'ts' as any,
        });

        expect(hoisted.mockRunTransaction).toHaveBeenCalledTimes(2);
        expect(set).toHaveBeenCalledTimes(1);
        expect(hoisted.mockLoggerWarn).toHaveBeenCalledWith(
            '[sports-lib-reparse] Retrying Firestore transaction after retryable failure.',
            expect.objectContaining({
                uid: 'u1',
                phase: 'sports_lib_reparse_status',
                attempt: 1,
                maxAttempts: 3,
                code: 3,
                error: '3 INVALID_ARGUMENT: Invalid transaction.',
            }),
        );
    });

    it('writeReparseStatus should retry retryable transaction failures wrapped by the deletion guard read', async () => {
        const set = vi.fn().mockResolvedValue(undefined);

        const invalidTransactionError = Object.assign(new Error('3 INVALID_ARGUMENT: Invalid transaction.'), {
            code: 3,
            details: 'Invalid transaction.',
        });

        hoisted.mockDoc.mockImplementation((path: string) => ({
            path,
            set,
            get: vi.fn().mockResolvedValue({ exists: true, data: () => ({}) }),
        }));
        hoisted.mockGetUserDeletionGuardStateInTransaction
            .mockRejectedValueOnce(invalidTransactionError)
            .mockResolvedValue({
                userExists: true,
                deletionInProgress: false,
                shouldSkip: false,
            });

        await writeReparseStatus('u1', 'e1', {
            status: 'completed',
            targetSportsLibVersion: TARGET_SPORTS_LIB_VERSION,
            checkedAt: 'ts' as any,
        });

        expect(hoisted.mockRunTransaction).toHaveBeenCalledTimes(2);
        expect(set).toHaveBeenCalledTimes(1);
        expect(hoisted.mockLoggerWarn).toHaveBeenCalledWith(
            '[sports-lib-reparse] Retrying Firestore transaction after retryable failure.',
            expect.objectContaining({
                uid: 'u1',
                phase: 'sports_lib_reparse_status',
                attempt: 1,
                maxAttempts: 3,
                code: 3,
                details: 'Invalid transaction.',
            }),
        );
    });

    it('writeReparseStatus should not retry non-retryable Firestore transaction failures', async () => {
        const invalidDataError = Object.assign(new Error('3 INVALID_ARGUMENT: Bad document data.'), {
            code: 3,
            details: 'Bad document data.',
        });

        hoisted.mockRunTransaction.mockImplementationOnce(async () => {
            throw invalidDataError;
        });

        await expect(writeReparseStatus('u1', 'e1', {
            status: 'failed',
            targetSportsLibVersion: TARGET_SPORTS_LIB_VERSION,
            checkedAt: 'ts' as any,
        })).rejects.toThrow('Bad document data');

        expect(hoisted.mockRunTransaction).toHaveBeenCalledTimes(1);
        expect(hoisted.mockLoggerWarn).not.toHaveBeenCalledWith(
            '[sports-lib-reparse] Retrying Firestore transaction after retryable failure.',
            expect.anything(),
        );
    });

    it('buildSportsLibReparseJobId should be deterministic and version-sensitive', () => {
        const first = buildSportsLibReparseJobId('u1', 'e1', TARGET_SPORTS_LIB_VERSION);
        const second = buildSportsLibReparseJobId('u1', 'e1', TARGET_SPORTS_LIB_VERSION);
        const differentVersion = buildSportsLibReparseJobId('u1', 'e1', `${TARGET_SPORTS_LIB_VERSION}-different`);

        expect(first).toBe(second);
        expect(first).not.toBe(differentVersion);
    });

    it('isSportsLibReparseTerminalFailureMessage should classify scheduler-suppressed terminal failures', () => {
        expect(isSportsLibReparseTerminalFailureMessage(
            '[sports-lib-reparse] Reparse target sports-lib version "11.0.2" does not match runtime sports-lib version "11.0.3"',
        )).toBe(true);
        expect(isSportsLibReparseTerminalFailureMessage('Event e1 was not found for user u1')).toBe(true);
        expect(isSportsLibReparseTerminalFailureMessage(
            'Strict original-file reparse failed. users/u1/events/e1/original.gpx.gz: No activities found in GPX; use importRoutesFromGPX for routes',
        )).toBe(true);
        expect(isSportsLibReparseTerminalFailureMessage('parse failed')).toBe(false);
    });

    it.each([
        'Strict original-file reparse failed. users/u1/events/e1/original.fit: FIT file is not an activity file',
        'Strict original-file reparse failed. monitoring.fit: FIT file is not an activity file; other.fit: download failed',
        'Strict original-file reparse failed. other.fit: download failed; monitoring.fit: FIT file is not an activity file',
    ])('terminalizes an explicitly non-activity source without repeated automatic retries: %s', message => {
        expect(isSportsLibReparseTerminalFailureMessage(message)).toBe(true);
    });

    it('does not classify other FIT parsing failures as non-activity files', () => {
        expect(isSportsLibReparseTerminalFailureMessage(
            'Strict original-file reparse failed. original.fit: FIT file is not an activity file candidate',
        )).toBe(false);
    });

    it('leaves existing workout data intact when a monitoring original is rejected', async () => {
        hoisted.fitImporter.getFromArrayBuffer.mockRejectedValue(new Error('FIT file is not an activity file'));
        await expect(reparseEventFromOriginalFiles('u1', 'e1', {
            eventData: { originalFile: { path: 'users/u1/events/e1/original.fit' } },
            activityDocs: [{ id: 'existing-activity', data: () => ({ type: 'Unknown Sport' }) } as any],
            targetSportsLibVersion: TARGET_SPORTS_LIB_VERSION,
        })).rejects.toThrow('FIT file is not an activity file');
        expect(hoisted.mockWriteAllEventData).not.toHaveBeenCalled();
        expect(hoisted.reGenerateStatsForEvent).not.toHaveBeenCalled();
        expect(hoisted.mockBatchDelete).not.toHaveBeenCalled();
        expect(hoisted.mockTransactionDelete).not.toHaveBeenCalled();
    });

    it.each([false, true])('skips validated monitoring sources without persistence or error logs (gzip=%s)', async compressed => {
        const bytes = Buffer.from(new FitEncoder({ protocolVersion: 0x20 }).writeMessage(0,
            [{ number: 0, size: 1, baseType: FitBaseType.Enum, value: 32 }]).close());

        const raw = compressed ? gzipSync(bytes) : bytes;
        hoisted.mockDownload.mockResolvedValue([raw]);
        hoisted.mockGetMetadata.mockResolvedValue([{ generation: '1', md5Hash: createHash('md5').update(raw).digest('base64') }]);
        hoisted.fitImporter.getFromArrayBuffer.mockRejectedValue(new Error('FIT file is not an activity file'));

        const result = await reparseEventFromOriginalFiles('u1', 'e1', {
            eventData: { originalFile: { path: compressed ? 'original.fit.gz' : 'original.fit' } }, activityDocs: [],
        });

        expect(result).toMatchObject({ status: 'skipped', reason: 'MONITORING_SOURCE', staleActivitiesDeleted: 0,
            nonActivitySources: { sources: [{ kind: 'monitoring', generation: '1', sha256: createHash('sha256').update(raw).digest('hex') }] } });
        expect(hoisted.mockWriteAllEventData).not.toHaveBeenCalled();
        expect(hoisted.mockTransactionDelete).not.toHaveBeenCalled();
        expect(hoisted.mockLoggerError).not.toHaveBeenCalled();
    });

    it('retains the entire mixed event and reports review without partially writing activities', async () => {
        const raw = Buffer.from(new FitEncoder({ protocolVersion: 0x20 }).writeMessage(0,
            [{ number: 0, size: 1, baseType: FitBaseType.Enum, value: 32 }]).close());

        hoisted.mockDownload.mockResolvedValue([raw]);
        hoisted.mockGetMetadata.mockResolvedValue([{ generation: '1', md5Hash: createHash('md5').update(raw).digest('base64') }]);
        hoisted.fitImporter.getFromArrayBuffer.mockResolvedValueOnce(makeEvent())
            .mockRejectedValueOnce(new Error('FIT file is not an activity file'));

        const result = await reparseEventFromOriginalFiles('u1', 'e1', { eventData: {
            originalFiles: [{ path: 'activity.fit' }, { path: 'monitoring.fit' }],
        }, activityDocs: [] });

        expect(result).toMatchObject({ status: 'skipped', reason: 'MIXED_SOURCES_REQUIRING_REVIEW', sourceFilesCount: 2 });
        expect(hoisted.mockWriteAllEventData).not.toHaveBeenCalled();
        expect(hoisted.mockBatchDelete).not.toHaveBeenCalled();
        expect(hoisted.mockLoggerError).not.toHaveBeenCalled();
    });

    it('does not turn a mixed-source download failure into a permanent skip', async () => {
        const raw = Buffer.from(new FitEncoder({ protocolVersion: 0x20 }).writeMessage(0,
            [{ number: 0, size: 1, baseType: FitBaseType.Enum, value: 32 }]).close());

        hoisted.mockDownload.mockResolvedValueOnce([raw]).mockRejectedValueOnce(new Error('download interrupted'));
        hoisted.fitImporter.getFromArrayBuffer.mockRejectedValue(new Error('FIT file is not an activity file'));
        await expect(reparseEventFromOriginalFiles('u1', 'e1', { eventData: {
            originalFiles: [{ path: 'monitoring.fit' }, { path: 'unavailable.fit' }],
        }, activityDocs: [] })).rejects.toThrow('download interrupted');
        expect(hoisted.mockWriteAllEventData).not.toHaveBeenCalled();
        expect(hoisted.mockGetMetadata).not.toHaveBeenCalled();
    });

    it('retries classification if source bytes change during the metadata check', async () => {
        const raw = Buffer.from(new FitEncoder({ protocolVersion: 0x20 }).writeMessage(0,
            [{ number: 0, size: 1, baseType: FitBaseType.Enum, value: 32 }]).close());

        hoisted.mockDownload.mockResolvedValue([raw]);
        hoisted.mockGetMetadata.mockResolvedValue([{ generation: '2', md5Hash: 'different' }]);
        hoisted.fitImporter.getFromArrayBuffer.mockRejectedValue(new Error('FIT file is not an activity file'));
        await expect(reparseEventFromOriginalFiles('u1', 'e1', { eventData: {
            originalFiles: [{ path: 'monitoring.fit' }],
        }, activityDocs: [] })).rejects.toThrow('Original source changed');
        expect(hoisted.mockWriteAllEventData).not.toHaveBeenCalled();
    });

    it.each(['changed', 'deleted', 'user-deleted', 'unchanged'])('guards classification status against %s source lifecycle', async lifecycle => {
        const set = vi.fn();
        const sources = [{ path: 'original.fit' }];
        hoisted.mockDoc.mockImplementation((path: string) => ({ path, id: path.split('/').at(-1), set, get: vi.fn().mockResolvedValue({
            exists: lifecycle !== 'deleted', data: () => ({ originalFiles: lifecycle === 'changed' ? [{ path: 'new.fit' }] : sources }),
        }) }));

        if (lifecycle === 'user-deleted') hoisted.mockGetUserDeletionGuardStateInTransaction.mockResolvedValue({
            userExists: false, deletionInProgress: true, shouldSkip: true,
        });

        const write = writeReparseStatus('u1', 'e1', { status: 'skipped', reason: 'MONITORING_SOURCE',
            checkedAt: 'ts', targetSportsLibVersion: TARGET_SPORTS_LIB_VERSION,
            nonActivitySources: { schemaVersion: 1, sourceFingerprint: sourceReferenceFingerprint(sources), sources: [] },
        });

        if (lifecycle === 'unchanged') {
            await write;
            expect(set).toHaveBeenCalledTimes(1);
        } else {
            await expect(write).rejects.toThrow();
            expect(set).not.toHaveBeenCalled();
        }
    });

    it('applyAutoHealedSourceBucketMetadata should skip invalid resolved entries and only rewrite mapped paths', () => {
        const existingEventDoc = {
            originalFile: { path: 'matched.fit', bucket: 'legacy-bucket' },
            originalFiles: [
                null,
                'invalid-entry' as any,
                { path: 'matched.fit', bucket: 'legacy-bucket' },
                { path: 'same.fit', bucket: 'quantified-self-io' },
                { path: 'unmapped.fit', bucket: 'legacy-bucket' },
            ],
        } as any;

        const result = applyAutoHealedSourceBucketMetadata(existingEventDoc, [
            { path: '', metadataBucket: 'x', resolvedBucket: 'quantified-self-io', usedFallbackBucket: false } as any,
            { path: 'invalid.fit', metadataBucket: 'x', resolvedBucket: '' as any, usedFallbackBucket: false } as any,
            { path: 'matched.fit', metadataBucket: 'legacy-bucket', resolvedBucket: 'quantified-self-io', usedFallbackBucket: false } as any,
            { path: 'same.fit', metadataBucket: 'quantified-self-io', resolvedBucket: 'quantified-self-io', usedFallbackBucket: false } as any,
            { path: 'missing-meta.fit', resolvedBucket: 'quantified-self-io', usedFallbackBucket: false } as any,
        ]);

        expect(result.healedEntries).toBe(2);
        expect((result.eventData as any).originalFile.bucket).toBe('quantified-self-io');
        expect((result.eventData as any).originalFiles[0]).toBeNull();
        expect((result.eventData as any).originalFiles[1]).toBe('invalid-entry');
        expect((result.eventData as any).originalFiles[2].bucket).toBe('quantified-self-io');
        expect((result.eventData as any).originalFiles[3].bucket).toBe('quantified-self-io');
        expect((result.eventData as any).originalFiles[4].bucket).toBe('legacy-bucket');
    });

    it('applyAutoHealedSourceBucketMetadata should return input unchanged when nothing can be healed', () => {
        const originalEventDoc = {
            originalFile: { path: 'source.fit', bucket: 'quantified-self-io' },
            originalFiles: [{ path: 'source.fit', bucket: 'quantified-self-io' }],
        } as any;

        const result = applyAutoHealedSourceBucketMetadata(originalEventDoc, [
            {
                path: 'source.fit',
                metadataBucket: 'quantified-self-io',
                resolvedBucket: 'quantified-self-io',
                usedFallbackBucket: false,
            } as any,
        ]);

        expect(result.healedEntries).toBe(0);
        expect(result.eventData).toBe(originalEventDoc);
    });

    it('getEventAndActivitiesForReparse should throw when event is missing', async () => {
        hoisted.mockDoc.mockImplementation((path: string) => ({
            path,
            get: vi.fn().mockResolvedValue(path === 'users/u1/events/e404'
                ? { exists: false, data: () => ({}) }
                : { exists: true, data: () => ({}) }),
            set: vi.fn().mockResolvedValue(undefined),
        }));

        await expect(getEventAndActivitiesForReparse('u1', 'e404')).rejects.toThrow('Event e404 was not found for user u1');
    });

    it('getEventAndActivitiesForReparse should return event and activity docs', async () => {
        hoisted.mockDoc.mockImplementation((path: string) => ({
            path,
            get: vi.fn().mockResolvedValue(path === 'users/u1/events/e1'
                ? { exists: true, data: () => ({ id: 'event-data' }) }
                : { exists: true, data: () => ({}) }),
            set: vi.fn().mockResolvedValue(undefined),
        }));
        hoisted.mockCollection.mockImplementation((path: string) => {
            if (path === 'users/u1/activities') {
                const where = vi.fn().mockReturnValue({
                    get: vi.fn().mockResolvedValue({
                        docs: [
                            { id: 'a-no-date', data: () => ({}) },
                            { id: 'a-late', data: () => ({ startDate: new Date('2020-01-02T00:00:00Z') }) },
                            { id: 'a-early', data: () => ({ startDate: new Date('2020-01-01T00:00:00Z') }) },
                        ],
                    }),
                });

                return {
                    where,
                };
            }

            return makeCollectionQuery([]);
        });

        const result = await getEventAndActivitiesForReparse('u1', 'e1');
        expect(result.eventRef.path).toBe('users/u1/events/e1');
        expect(result.activityDocs.map(doc => doc.id)).toEqual(['a-early', 'a-late', 'a-no-date']);
    });

    it('getEventAndActivitiesForReparse should sort ties and missing start dates deterministically', async () => {
        hoisted.mockDoc.mockImplementation((path: string) => ({
            path,
            get: vi.fn().mockResolvedValue(path === 'users/u1/events/e1'
                ? { exists: true, data: () => ({ id: 'event-data' }) }
                : { exists: true, data: () => ({}) }),
            set: vi.fn().mockResolvedValue(undefined),
        }));
        hoisted.mockCollection.mockImplementation((path: string) => {
            if (path === 'users/u1/activities') {
                return {
                    where: vi.fn().mockReturnValue({
                        get: vi.fn().mockResolvedValue({
                            docs: [
                                { id: 'z-no', data: () => ({}) },
                                { id: 'b-start', data: () => ({ startDate: new Date('2020-01-01T00:00:00Z') }) },
                                { id: 'a-start', data: () => ({ startDate: new Date('2020-01-01T00:00:00Z') }) },
                                { id: 'a-no', data: () => ({}) },
                            ],
                        }),
                    }),
                };
            }

            return makeCollectionQuery([]);
        });

        const result = await getEventAndActivitiesForReparse('u1', 'e1');
        expect(result.activityDocs.map(doc => doc.id)).toEqual(['a-start', 'b-start', 'a-no', 'z-no']);
    });

    it('reparseEventFromOriginalFiles should skip when event has no source files', async () => {
        const result = await reparseEventFromOriginalFiles('u1', 'e1', {
            eventData: {},
            activityDocs: [],
            targetSportsLibVersion: TARGET_SPORTS_LIB_VERSION,
        });

        expect(result.status).toBe('skipped');
        expect(result.reason).toBe(SPORTS_LIB_REPARSE_SKIP_REASON_NO_ORIGINAL_FILES);
    });

    it('reparseEventFromOriginalFiles should throw when target sports-lib version mismatches runtime', async () => {
        await expect(reparseEventFromOriginalFiles('u1', 'e1', {
            eventData: {},
            activityDocs: [],
            targetSportsLibVersion: HIGHER_SPORTS_LIB_VERSION,
        })).rejects.toThrow('does not match runtime sports-lib version');
    });

    it('reparseEventFromOriginalFiles should parse, preserve fields, and persist', async () => {
        const parsedEvent = makeEvent({
            name: 'Parsed name',
            description: 'Parsed description',
        });

        hoisted.fitImporter.getFromArrayBuffer.mockResolvedValue(parsedEvent);
        hoisted.reGenerateStatsForEvent.mockImplementationOnce((event: Record<string, unknown>) => {
            event.name = 'Regenerated name';
            event.description = 'Regenerated description';
        });

        const result = await reparseEventFromOriginalFiles('u1', 'e1', {
            eventData: {
                originalFile: { path: 'users/u1/events/e1/original.fit' },
                name: 'keep-name',
                description: 'keep-desc',
                privacy: 'private',
                notes: 'keep-notes',
                rpe: 9,
                feeling: 2,
            },
            activityDocs: [
                { id: 'a-old-1', data: () => ({ creator: { name: 'creator-1' } }) } as any,
                { id: 'a-old-2', data: () => ({ creator: { name: 'creator-2' } }) } as any,
            ],
            targetSportsLibVersion: TARGET_SPORTS_LIB_VERSION,
        });

        expect(result.status).toBe('completed');
        expect(result.sourceFilesCount).toBe(1);
        expect(result.parsedActivitiesCount).toBe(2);
        expect(hoisted.reGenerateStatsForEvent).toHaveBeenCalledWith(parsedEvent);
        expect(hoisted.mockWriteAllEventData).toHaveBeenCalled();
        const parsedActivities = parsedEvent.getActivities();
        expect(parsedActivities[0].setID).toHaveBeenCalledTimes(1);
        expect(parsedActivities[1].setID).toHaveBeenCalledTimes(1);
        expect(hoisted.mockGenerateActivityIDFromSourceKey).toHaveBeenCalledTimes(2);
        const firstSourceKey = hoisted.mockGenerateActivityIDFromSourceKey.mock.calls[0]?.[1] as string;
        const secondSourceKey = hoisted.mockGenerateActivityIDFromSourceKey.mock.calls[1]?.[1] as string;
        expect(firstSourceKey).toMatch(/^[a-f0-9]{64}:/);
        expect(secondSourceKey).toMatch(/^[a-f0-9]{64}:/);
        expect(firstSourceKey).not.toBe(secondSourceKey);
        const persistedEvent = hoisted.mockWriteAllEventData.mock.calls[0]?.[1] as Record<string, unknown>;
        expect(persistedEvent.name).toBe('keep-name');
        expect(persistedEvent.description).toBe('keep-desc');
        expect(persistedEvent.privacy).toBe('private');
        expect(persistedEvent.notes).toBe('keep-notes');
        expect(persistedEvent.rpe).toBe(9);
        expect(persistedEvent.feeling).toBe(2);
    });

    it('reparseEventFromOriginalFiles should run beforePersist before event/activity writes', async () => {
        const parsedEvent = makeEvent();
        hoisted.fitImporter.getFromArrayBuffer.mockResolvedValue(parsedEvent);
        const beforePersist = vi.fn().mockRejectedValue(new Error('deletion started'));

        await expect(reparseEventFromOriginalFiles('u1', 'e1', {
            eventData: {
                originalFile: { path: 'users/u1/events/e1/original.fit' },
            },
            activityDocs: [
                { id: 'a-old-1', data: () => ({ creator: { name: 'creator-1' } }) } as any,
            ],
            targetSportsLibVersion: TARGET_SPORTS_LIB_VERSION,
            beforePersist,
        })).rejects.toThrow('deletion started');

        expect(beforePersist).toHaveBeenCalledTimes(1);
        expect(hoisted.mockWriteAllEventData).not.toHaveBeenCalled();
        expect(hoisted.mockBatchDelete).not.toHaveBeenCalled();
        expect(hoisted.mockBatchCommit).not.toHaveBeenCalled();
    });

    it('reparseEventFromOriginalFiles should skip creator carryover and warn when matches are ambiguous', async () => {
        const sharedStart = new Date('2026-01-01T10:00:00.000Z');

        const parsedActivityOne = {
            getID: vi.fn(() => 'parsed-1'),
            setID: vi.fn(),
            creator: { name: 'new-creator-1' },
            startDate: sharedStart,
            type: 'Run',
            getStat: vi.fn(() => null),
        };

        const parsedActivityTwo = {
            getID: vi.fn(() => 'parsed-2'),
            setID: vi.fn(),
            creator: { name: 'new-creator-2' },
            startDate: sharedStart,
            type: 'Run',
            getStat: vi.fn(() => null),
        };

        const parsedEvent = makeEvent({
            getActivities: vi.fn(() => [parsedActivityOne, parsedActivityTwo]),
        });

        hoisted.fitImporter.getFromArrayBuffer.mockResolvedValue(parsedEvent);

        const result = await reparseEventFromOriginalFiles('u1', 'e1', {
            eventData: {
                originalFile: { path: 'users/u1/events/e1/original.fit' },
            },
            activityDocs: [
                { id: 'a-old-1', data: () => ({ creator: { name: 'old-1' }, startDate: sharedStart, type: 'Run' }) } as any,
                { id: 'a-old-2', data: () => ({ creator: { name: 'old-2' }, startDate: sharedStart, type: 'Run' }) } as any,
            ],
            targetSportsLibVersion: TARGET_SPORTS_LIB_VERSION,
        });

        expect(result.status).toBe('completed');
        expect(parsedActivityOne.creator.name).toBe('new-creator-1');
        expect(parsedActivityTwo.creator.name).toBe('new-creator-2');
        expect(parsedActivityOne.setID).toHaveBeenCalledTimes(1);
        expect(parsedActivityTwo.setID).toHaveBeenCalledTimes(1);
        expect(hoisted.mockGenerateActivityIDFromSourceKey).toHaveBeenCalledTimes(2);
        expect(hoisted.mockLoggerWarn).toHaveBeenCalledWith(
            '[sports-lib-reparse] Activity edit carryover skipped for unmatched identities',
            expect.objectContaining({
                eventID: 'e1',
                assignedCount: 0,
                unmatchedParsed: expect.any(Array),
                unmatchedExisting: expect.any(Array),
            }),
        );
    });

    it('reparseEventFromOriginalFiles should fail fast when duplicate fingerprints remain ambiguous', async () => {
        const sharedStart = new Date('2026-01-01T10:00:00.000Z');
        const sharedEnd = new Date('2026-01-01T10:30:00.000Z');

        const buildDuplicateActivity = () => ({
            getID: vi.fn(() => null),
            setID: vi.fn(),
            creator: { name: 'same-device' },
            startDate: sharedStart,
            endDate: sharedEnd,
            type: 'Run',
            getStat: vi.fn((statType: string) => {
                if (statType === 'duration') {
                    return { getValue: () => 1800 };
                }

                if (statType === 'Distance') {
                    return { getValue: () => 5000 };
                }

                return null;
            }),
        });

        const parsedEvent = makeEvent({
            getActivities: vi.fn(() => [buildDuplicateActivity(), buildDuplicateActivity()]),
        });

        hoisted.fitImporter.getFromArrayBuffer.mockResolvedValue(parsedEvent);

        await expect(
            reparseEventFromOriginalFiles('u1', 'e1', {
                eventData: {
                    originalFile: { path: 'users/u1/events/e1/original.fit' },
                },
                activityDocs: [
                    {
                        id: 'old-a',
                        data: () => ({
                            sourceActivityKey: `${'a'.repeat(64)}:legacy-signature:0`,
                            creator: { name: 'same-device' },
                            startDate: sharedStart,
                            endDate: sharedEnd,
                            type: 'Run',
                            stats: {
                                duration: { _value: 1800 },
                                Distance: { _value: 5000 },
                            },
                        }),
                    } as any,
                    {
                        id: 'old-b',
                        data: () => ({
                            sourceActivityKey: `${'b'.repeat(64)}:legacy-signature:1`,
                            creator: { name: 'same-device' },
                            startDate: sharedStart,
                            endDate: sharedEnd,
                            type: 'Run',
                            stats: {
                                duration: { _value: 1800 },
                                Distance: { _value: 5000 },
                            },
                        }),
                    } as any,
                ],
                targetSportsLibVersion: TARGET_SPORTS_LIB_VERSION,
            }),
        ).rejects.toMatchObject({ code: 'ACTIVITY_IDENTITY_CONFLICT', message: ACTIVITY_IDENTITY_CONFLICT_MESSAGE });
        expect(hoisted.mockWriteAllEventData).not.toHaveBeenCalled();
        expect(hoisted.mockTransactionSet).not.toHaveBeenCalled();
    });

    it('reparseEventFromOriginalFiles should run activity-level sports-lib regeneration in regenerate mode', async () => {
        const preservedStat = { getType: () => 'preserved' };
        const generatedStat = { getType: () => 'generated' };
        let activityStats = new Map<string, unknown>([['preserved', preservedStat]]);

        const parsedActivity: any = {
            getID: vi.fn(() => 'a1'),
            setID: vi.fn(),
            creator: { name: 'A' },
            getStats: vi.fn(() => activityStats),
            removeStat: vi.fn((type: string) => activityStats.delete(type)),
            clearStats: vi.fn(() => {
                activityStats = new Map<string, unknown>();
            }),
            getStat: vi.fn((type: string) => activityStats.get(type)),
            addStat: vi.fn((stat: { getType?: () => string; type?: string }) => {
                const type = typeof stat?.getType === 'function' ? stat.getType() : stat?.type;

                if (type) {
                    activityStats.set(type, stat);
                }
            }),
        };

        const parsedEvent = makeEvent({
            getActivities: vi.fn(() => [parsedActivity]),
        });

        hoisted.fitImporter.getFromArrayBuffer.mockResolvedValue(parsedEvent);
        hoisted.generateMissingStreamsAndStatsForActivity.mockImplementationOnce((activity: any) => {
            activity.addStat(generatedStat);
        });

        const result = await reparseEventFromOriginalFiles('u1', 'e1', {
            mode: 'regenerate',
            eventData: {
                originalFile: { path: 'users/u1/events/e1/original.fit' },
            },
            activityDocs: [
                { id: 'a-old-1', data: () => ({ creator: { name: 'creator-1' } }) } as any,
            ],
            targetSportsLibVersion: TARGET_SPORTS_LIB_VERSION,
        });

        expect(result.status).toBe('completed');
        expect(parsedActivity.clearStats).toHaveBeenCalledTimes(1);
        expect(hoisted.generateMissingStreamsAndStatsForActivity).toHaveBeenCalledTimes(1);
        expect(parsedActivity.getStat).toHaveBeenCalledWith('preserved');
        expect(activityStats.get('preserved')).toBe(preservedStat);
        expect(activityStats.get('generated')).toBe(generatedStat);
    });

    it.each([
        { label: 'calorie MET', score: undefined, method: undefined, expected: 9, expectedMethod: 'MET', calories: true },
        { label: 'imported score', score: 42, method: 'IMPORTED', expected: 42, expectedMethod: 'IMPORTED', calories: true },
        { label: 'imported zero', score: 0, method: 'IMPORTED', expected: 0, expectedMethod: 'IMPORTED', calories: true },
        { label: 'methodless imported score', score: 42, method: undefined, expected: 42, expectedMethod: 'IMPORTED', calories: true },
        { label: 'methodless imported zero', score: 0, method: undefined, expected: 0, expectedMethod: 'IMPORTED', calories: true },
        { label: 'imported score over generated power', score: 42, method: 'IMPORTED', expected: 42, expectedMethod: 'IMPORTED', calories: true, power: true },
        { label: 'explicit recalculation of imported score', score: 42, method: 'IMPORTED', expected: 9, expectedMethod: 'MET', calories: true, preserveImportedTss: false },
        { label: 'explicit recalculation of methodless zero', score: 0, method: undefined, expected: 9, expectedMethod: 'MET', calories: true, preserveImportedTss: false },
        { label: 'walking rejects power and uses MET', score: 42, method: 'IMPORTED', expected: 9, expectedMethod: 'MET', calories: true, power: true, walking: true, preserveImportedTss: false },
        { label: 'walking power alone is unavailable', score: 42, method: 'IMPORTED', expected: null, expectedMethod: null, calories: false, power: true, walking: true, preserveImportedTss: false },
        { label: 'explicit recalculation without inputs', score: 42, method: 'IMPORTED', expected: null, expectedMethod: null, calories: false, preserveImportedTss: false },
        { label: 'explicit recalculation of unsupported sport', score: 42, method: 'IMPORTED', expected: null, expectedMethod: null, calories: true, preserveImportedTss: false, unsupported: true },
        { label: 'stale calculated score', score: 87.3, method: 'HR', expected: null, expectedMethod: null, calories: false },
    ])('regenerate keeps recorded and cached TSS consistent for $label', async ({ score, method, expected, expectedMethod, calories, power = false, walking = false, preserveImportedTss, unsupported = false }) => {
        const sports = await vi.importActual<typeof import('@sports-alliance/sports-lib')>('@sports-alliance/sports-lib');

        const parsedEvent = sports.EventImporterJSON.getEventFromJSON({
            name: 'Synthetic walk', startDate: 0, endDate: 3600000,
            activities: [{ startDate: 0, endDate: 3600000, type: unsupported ? sports.ActivityTypes.Driving : power && !walking ? sports.ActivityTypes.Cycling : sports.ActivityTypes.Walking,
                creator: { name: 'Test' }, laps: [], intensityZones: [], streams: [],
                stats: { ...(calories ? { Energy: 210, Weight: 70 } : {}),
                    ...(score === undefined ? {} : { 'Training Stress Score': score }),
                    ...(method === undefined ? {} : { 'Training Stress Score Method': method }) } }],
        } as any);

        const activity = parsedEvent.getFirstActivity();
        activity.parseOptions = new sports.ActivityParsingOptions({ tss: { preserveImportedTss } });

        if (power) {
            const stream = activity.createStream(sports.DataPower.type);
            stream.setData(Array.from({ length: 3601 }, () => 200));
            activity.addStream(stream);
        }

        if (expected !== null) sports.ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

        if (score !== undefined && method === undefined) activity.removeStat(sports.DataTrainingStressScoreMethod.type);
        hoisted.fitImporter.getFromArrayBuffer.mockResolvedValue(parsedEvent);
        hoisted.generateMissingStreamsAndStatsForActivity.mockImplementation(
            item => sports.ActivityUtilities.generateMissingStreamsAndStatsForActivity(item));
        hoisted.evaluateTrainingStressScore.mockImplementation(
            item => sports.ActivityUtilities.evaluateTrainingStressScore(item));

        await reparseEventFromOriginalFiles('u1', 'e1', { mode: 'regenerate',
            eventData: { originalFile: { path: 'users/u1/events/e1/original.fit' } },
            activityDocs: [], targetSportsLibVersion: TARGET_SPORTS_LIB_VERSION });

        expect(hoisted.mockWriteAllEventData.mock.calls[0][1]).toBe(parsedEvent);
        const evaluations = sports.ActivityUtilities.getTrainingStressScoreEvaluations(activity);

        for (const preference of ['automatic', 'hr', 'met'] as const) {
            expect(evaluations[preference]).toMatchObject({ score: expected, method: expectedMethod });
        }

        expect(activity.getStat(sports.DataTrainingStressScore.type)?.getValue() ?? null).toBe(expected);
        expect(activity.getStat(sports.DataTrainingStressScoreMethod.type)?.getValue() ?? null).toBe(expectedMethod);
    });

    it.each(['reimport', 'regenerate'] as const)('preserves fresh parent-only totals in %s, not stale stored stats', async mode => {
        const sports = await vi.importActual<typeof import('@sports-alliance/sports-lib')>('@sports-alliance/sports-lib');

        const makeSource = () => sports.EventImporterJSON.getEventFromJSON({
            name: 'Synthetic parent observation', startDate: 0, endDate: 10000,
            stats: { Distance: 54900, Energy: 200 },
            activities: [{ startDate: 0, endDate: 10000, type: sports.ActivityTypes.Running,
                creator: { name: 'Test' }, stats: { Distance: 0, Duration: 10 },
                laps: [], streams: [], intensityZones: [] }],
        } as any);

        hoisted.generateMissingStreamsAndStatsForActivity.mockImplementation(
            activity => sports.ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity));
        hoisted.evaluateTrainingStressScore.mockImplementation(activity => sports.ActivityUtilities.evaluateTrainingStressScore(activity));

        for (let pass = 0; pass < 2; pass++) {
            hoisted.reGenerateStatsForEvent.mockImplementationOnce(event => sports.EventUtilities.reGenerateStatsForEvent(event));
            const parsedEvent = makeSource();
            hoisted.fitImporter.getFromArrayBuffer.mockResolvedValue(parsedEvent);
            await reparseEventFromOriginalFiles('u1', 'e1', { mode,
                eventData: { originalFile: { path: 'users/u1/events/e1/synthetic.fit' }, stats: { Distance: 1, Energy: 1 } },
                activityDocs: [], targetSportsLibVersion: TARGET_SPORTS_LIB_VERSION });
            expect(hoisted.mockWriteAllEventData.mock.calls.at(-1)?.[1]).toBe(parsedEvent);
            expect(parsedEvent.getDistance()?.getValue()).toBe(54900);
            expect(parsedEvent.getStat(sports.DataEnergy.type)?.getValue()).toBe(200);
            expect(parsedEvent.getFirstActivity().getDistance()?.getValue()).toBe(0);
            expect(parsedEvent.getFirstActivity().getStat(sports.DataEnergy.type)).toBeUndefined();
        }
    });

    it.each([
        { preserveImportedTss: undefined, ftp: 250 },
        { preserveImportedTss: true, ftp: 250 },
        { preserveImportedTss: false, ftp: 250 },
        { preserveImportedTss: false, ftp: undefined },
        { preserveImportedTss: false, ftp: undefined, ftpOverride: 250 },
        { preserveImportedTss: true, ftp: undefined, ftpOverride: 250 },
    ])('regenerate preserves parsed inputs and library-owned load evaluation with %j', async ({ preserveImportedTss, ftp, ftpOverride }) => {
        const sports = await vi.importActual<typeof import('@sports-alliance/sports-lib')>('@sports-alliance/sports-lib');

        const inputs = {
            ...(ftp === undefined ? {} : { [sports.DataFTP.type]: ftp }),
            [sports.DataDuration.type]: 3300,
            [sports.DataTimerTime.type]: 3300,
            [sports.DataElapsedTime.type]: 3600,
            [sports.DataMovingTime.type]: 3150,
            [sports.DataPause.type]: 300,
            [sports.DataEnergy.type]: 210,
            [sports.DataWeight.type]: 70,
            [sports.DataGender.type]: 'female',
            [sports.DataMaxHRSetting.type]: 190,
        };

        const source = {
            name: 'Synthetic paused ride', startDate: 0, endDate: 3600000,
            activities: [{ startDate: 0, endDate: 3600000, type: sports.ActivityTypes.Cycling,
                creator: { name: 'Test' }, laps: [], intensityZones: [], streams: [],
                stats: { ...inputs,
                    [sports.DataPowerNormalized.type]: 180,
                    [sports.DataPowerIntensityFactor.type]: 0.72,
                    [sports.DataTrainingStressScore.type]: 42,
                    [sports.DataTrainingStressScoreMethod.type]: 'IMPORTED',
                } }],
        } as any;

        const makeParsedEvent = () => {
            const event = sports.EventImporterJSON.getEventFromJSON(source);
            const item = event.getFirstActivity();
            item.parseOptions = new sports.ActivityParsingOptions({ tss: { preserveImportedTss,
                overrides: ftpOverride === undefined ? undefined : { functionalThresholdPower: ftpOverride } } });
            const power = item.createStream(sports.DataPower.type);
            power.setData(Array.from({ length: 3601 }, () => 200));
            item.addStream(power);

            return event;
        };

        // The library owns FTP eligibility and the power formula. Compare QS regeneration
        // with a fresh library calculation, independently of the reparse implementation.
        // Bare JSON FTP deliberately has no source-file provenance; explicit overrides do.
        const reference = makeParsedEvent().getFirstActivity();
        reference.removeStat(sports.DataPowerNormalized.type);
        reference.removeStat(sports.DataPowerIntensityFactor.type);

        if (preserveImportedTss === false) {
            reference.removeStat(sports.DataTrainingStressScore.type);
            reference.removeStat(sports.DataTrainingStressScoreMethod.type);
        }

        sports.ActivityUtilities.generateMissingStreamsAndStatsForActivity(reference);
        const expectedEvaluations = sports.ActivityUtilities.getTrainingStressScoreEvaluations(reference);
        const parsedEvent = makeParsedEvent();
        const activity = parsedEvent.getFirstActivity();
        hoisted.fitImporter.getFromArrayBuffer.mockResolvedValue(parsedEvent);
        hoisted.generateMissingStreamsAndStatsForActivity.mockImplementation(
            item => sports.ActivityUtilities.generateMissingStreamsAndStatsForActivity(item));
        hoisted.evaluateTrainingStressScore.mockImplementation(
            item => sports.ActivityUtilities.evaluateTrainingStressScore(item));

        // A repeated regeneration must neither drift the inputs nor turn calculated TSS into an import.
        for (let pass = 0; pass < 2; pass++) {
            await reparseEventFromOriginalFiles('u1', 'e1', { mode: 'regenerate',
                eventData: { originalFile: { path: 'users/u1/events/e1/original.fit' } },
                activityDocs: [], targetSportsLibVersion: TARGET_SPORTS_LIB_VERSION });

            for (const [type, value] of Object.entries(inputs)) {
                expect(activity.getStat(type)?.getValue(), type).toBe(value);
            }

            expect(activity.getStat(sports.DataPowerNormalized.type)?.getValue()).toBeCloseTo(200);
            expect(activity.getStat(sports.DataFTP.type)?.getValue()).toBe(ftp ?? ftpOverride ?? 190);
            expect(activity.getStat(sports.DataPowerIntensityFactor.type)?.getValue()).toBe(
                reference.getStat(sports.DataPowerIntensityFactor.type)?.getValue()
                ?? source.activities[0].stats[sports.DataPowerIntensityFactor.type]);
            const evaluations = sports.ActivityUtilities.getTrainingStressScoreEvaluations(activity);
            expect(evaluations).toEqual(expectedEvaluations);
            const expected = expectedEvaluations.automatic;

            if (preserveImportedTss !== false) {
                expect(expected).toMatchObject({ score: 42, method: 'IMPORTED', provenance: 'imported' });
            } else if (ftpOverride !== undefined) {
                expect(expected).toMatchObject({ method: 'POWER', provenance: 'calculated', estimated: false });
            }

            expect(evaluations.met).toMatchObject(preserveImportedTss === false
                ? { score: 9.8, method: 'MET', provenance: 'calculated', estimated: true }
                : { score: 42, method: 'IMPORTED', provenance: 'imported' });
            expect(activity.getStat(sports.DataTrainingStressScore.type)?.getValue()).toBe(expected.score);
            expect(activity.getStat(sports.DataTrainingStressScoreMethod.type)?.getValue()).toBe(expected.method);
        }
    });

    it('retains independent FIT FTP calibration through repeated regeneration', async () => {
        const sports = await vi.importActual<typeof import('@sports-alliance/sports-lib')>('@sports-alliance/sports-lib');
        const { FitEncoder, FitBaseType } = await import('fit-file-parser/encoder');

        const field = (number: number, value: number, baseType = FitBaseType.Uint8) => ({
            number, value, baseType,
            size: baseType === FitBaseType.Uint32 ? 4 : baseType === FitBaseType.Uint16 ? 2 : 1,
        });

        const encoder = new FitEncoder();
        const start = FitEncoder.toFitTimestamp(new Date('2026-01-01T10:00:00Z'));
        encoder.writeMessage(0, [field(0, 4, FitBaseType.Enum), field(1, 1, FitBaseType.Uint16)]);

        for (let second = 0; second < 60; second++) {
            encoder.writeMessage(20, [field(253, start + second, FitBaseType.Uint32),
                field(7, 100, FitBaseType.Uint16)], 1);
        }

        encoder.writeMessage(18, [field(253, start + 60, FitBaseType.Uint32), field(2, start, FitBaseType.Uint32),
            field(5, 2, FitBaseType.Enum), field(7, 60000, FitBaseType.Uint32), field(8, 60000, FitBaseType.Uint32),
            field(45, 250, FitBaseType.Uint16)], 2);
        const bytes = encoder.close();

        const parsedEvent = await sports.EventImporterFIT.getFromArrayBuffer(
            bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
            new sports.ActivityParsingOptions({ generateUnitStreams: false }));

        const activity = parsedEvent.getFirstActivity();
        const expected = sports.ActivityUtilities.getTrainingStressScoreEvaluations(activity);
        expect(expected.automatic).toMatchObject({ method: 'POWER', provenance: 'calculated', estimated: false });
        expect(expected.automatic.score).toBeGreaterThan(0);
        hoisted.fitImporter.getFromArrayBuffer.mockResolvedValue(parsedEvent);
        hoisted.generateMissingStreamsAndStatsForActivity.mockImplementation(
            item => sports.ActivityUtilities.generateMissingStreamsAndStatsForActivity(item));
        hoisted.evaluateTrainingStressScore.mockImplementation(
            item => sports.ActivityUtilities.evaluateTrainingStressScore(item));

        for (let pass = 0; pass < 2; pass++) {
            await reparseEventFromOriginalFiles('u1', 'e1', { mode: 'regenerate',
                eventData: { originalFile: { path: 'users/u1/events/e1/original.fit' } },
                activityDocs: [], targetSportsLibVersion: TARGET_SPORTS_LIB_VERSION });
            expect(activity.getStat(sports.DataFTP.type)?.getValue()).toBe(250);
            expect(activity.getStat(sports.DataPowerNormalized.type)?.getValue()).toBe(100);
            expect(activity.getStat(sports.DataPowerIntensityFactor.type)?.getValue()).toBe(0.4);
            expect(sports.ActivityUtilities.getTrainingStressScoreEvaluations(activity)).toEqual(expected);
            expect(activity.getStat(sports.DataTrainingStressScore.type)?.getValue()).toBe(expected.automatic.score);
            expect(activity.getStat(sports.DataTrainingStressScoreMethod.type)?.getValue()).toBe('POWER');
        }
    });

    it.each([
        { recordDuringPause: true, imported: undefined },
        { recordDuringPause: false, imported: undefined },
        { recordDuringPause: true, imported: 0 },
    ])('keeps timer-aware HR TSS through repeated regeneration: %j', async ({ recordDuringPause, imported }) => {
        const sports = await vi.importActual<typeof import('@sports-alliance/sports-lib')>('@sports-alliance/sports-lib');
        const { FitEncoder, FitBaseType } = await import('fit-file-parser/encoder');

        const field = (number: number, value: number, baseType = FitBaseType.Uint8) => ({ number, value, baseType,
            size: baseType === FitBaseType.Uint32 ? 4 : baseType === FitBaseType.Uint16 ? 2 : 1 });

        const encoder = new FitEncoder();
        const start = FitEncoder.toFitTimestamp(new Date('2026-01-01T10:00:00Z'));
        encoder.writeMessage(0, [field(0, 4, FitBaseType.Enum), field(1, 1, FitBaseType.Uint16)]);

        // Synthetic hour: forty active minutes at threshold, twenty paused minutes.
        for (let second = 0; second <= 3600; second++) {
            const paused = second > 1200 && second < 2400;

            if (paused && !recordDuringPause) continue;
            encoder.writeMessage(20, [field(253, start + second, FitBaseType.Uint32), field(3, paused ? 190 : 165)], 1);
        }

        for (const [second, type] of [[0, 0], [1200, 4], [2400, 0], [3600, 4]]) {
            encoder.writeMessage(21, [field(253, start + second, FitBaseType.Uint32),
                field(0, 0, FitBaseType.Enum), field(1, type, FitBaseType.Enum)], 2);
        }

        encoder.writeMessage(18, [field(254, 0, FitBaseType.Uint16), field(253, start + 3600, FitBaseType.Uint32),
            field(2, start, FitBaseType.Uint32), field(5, 2, FitBaseType.Enum),
            field(7, 3600000, FitBaseType.Uint32), field(8, 2400000, FitBaseType.Uint32),
            ...(imported === undefined ? [] : [field(35, imported * 10, FitBaseType.Uint16)])], 3);
        encoder.writeMessage(216, [field(0, 18, FitBaseType.Uint16), field(1, 0, FitBaseType.Uint16),
            field(11, 190), field(12, 55), field(13, 165)], 4);
        const bytes = encoder.close();

        const parsedEvent = await sports.EventImporterFIT.getFromArrayBuffer(
            bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
            new sports.ActivityParsingOptions({ generateUnitStreams: false }));

        const activity = parsedEvent.getFirstActivity();
        const expected = sports.ActivityUtilities.getTrainingStressScoreEvaluations(activity);
        const score = imported ?? 66.7;
        const method = imported === undefined ? 'HR' : 'IMPORTED';
        expect(expected.automatic).toMatchObject({ method, score });
        hoisted.fitImporter.getFromArrayBuffer.mockResolvedValue(parsedEvent);
        hoisted.generateMissingStreamsAndStatsForActivity.mockImplementation(
            item => sports.ActivityUtilities.generateMissingStreamsAndStatsForActivity(item));
        hoisted.evaluateTrainingStressScore.mockImplementation(
            item => sports.ActivityUtilities.evaluateTrainingStressScore(item));

        for (let pass = 0; pass < 2; pass++) {
            await reparseEventFromOriginalFiles('u1', 'e1', { mode: 'regenerate',
                eventData: { originalFile: { path: 'users/u1/events/e1/original.fit' } },
                activityDocs: [], targetSportsLibVersion: TARGET_SPORTS_LIB_VERSION });
            expect(activity.getStat(sports.DataTimerTime.type)?.getValue()).toBe(2400);
            expect(activity.getStat(sports.DataTrainingStressScore.type)?.getValue()).toBe(score);
            expect(activity.getStat(sports.DataTrainingStressScoreMethod.type)?.getValue()).toBe(method);
            expect(sports.ActivityUtilities.getTrainingStressScoreEvaluations(activity)).toEqual(expected);
        }
    });

    it.each(['missing-power', 'missing-timer', 'stopped-zero-timer', 'missing-hr'] as const)(
        'retains file evidence for %s through repeated regeneration', async kind => {
            const sports = await vi.importActual<typeof import('@sports-alliance/sports-lib')>('@sports-alliance/sports-lib');
            const { FitEncoder, FitBaseType } = await import('fit-file-parser/encoder');

            const field = (number: number, value: number, baseType = FitBaseType.Uint8) => ({ number, value, baseType,
                size: baseType === FitBaseType.Uint32 ? 4 : baseType === FitBaseType.Uint16 ? 2 : 1 });

            const encoder = new FitEncoder();
            const start = FitEncoder.toFitTimestamp(new Date('2026-01-01T10:00:00Z'));
            encoder.writeMessage(0, [field(0, 4, FitBaseType.Enum), field(1, 1, FitBaseType.Uint16)]);

            if (kind === 'missing-hr') encoder.writeMessage(3, [field(4, 700, FitBaseType.Uint16)], 5);

            for (let second = 0; second <= 3600; second++) {
                encoder.writeMessage(20, [field(253, start + second, FitBaseType.Uint32), field(3, kind === 'missing-hr' && second !== 1800 ? 0 : 165),
                    ...(kind !== 'missing-hr' && (kind !== 'missing-power' || second === 0) ? [field(7, 250, FitBaseType.Uint16)] : [])], 1);
            }

            const timerEvents = kind === 'missing-timer' ? [[0, 0], [1200, 4], [2400, 0], [3600, 4]]
                : kind === 'stopped-zero-timer' ? [[0, 4]] : [[0, 0], [3600, 4]];

            for (const [second, type] of timerEvents) {
                encoder.writeMessage(21, [field(253, start + second, FitBaseType.Uint32),
                    field(0, 0, FitBaseType.Enum), field(1, type, FitBaseType.Enum)], 2);
            }

            encoder.writeMessage(18, [field(254, 0, FitBaseType.Uint16), field(253, start + 3600, FitBaseType.Uint32),
                field(2, start, FitBaseType.Uint32), field(5, 2, FitBaseType.Enum), field(7, 3600000, FitBaseType.Uint32),
                ...(kind === 'missing-timer' ? [] : [field(8, kind === 'stopped-zero-timer' ? 0 : 3600000, FitBaseType.Uint32)]),
                field(11, 210, FitBaseType.Uint16), field(45, 250, FitBaseType.Uint16)], 3);
            encoder.writeMessage(216, [field(0, 18, FitBaseType.Uint16), field(1, 0, FitBaseType.Uint16),
                field(11, 190), field(12, 55), field(13, 165)], 4);
            const bytes = encoder.close();

            const parsedEvent = await sports.EventImporterFIT.getFromArrayBuffer(
                bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
                new sports.ActivityParsingOptions({ generateUnitStreams: false }));

            const activity = parsedEvent.getFirstActivity();
            const expected = sports.ActivityUtilities.getTrainingStressScoreEvaluations(activity);
            const duration = kind === 'missing-timer' ? 2400 : kind === 'stopped-zero-timer' ? 0 : 3600;

            if (kind === 'missing-power') {
                // Dense HR records cannot turn the sole power reading into a complete power window.
                expect(expected.automatic).toMatchObject({ method: 'HR', score: 100, provenance: 'calculated' });
                expect(activity.getStat(sports.DataPowerNormalized.type)).toBeUndefined();
            } else if (kind === 'missing-hr') {
                // A lone HR reading cannot establish load; explicit invalid readings remain boundaries.
                expect(expected.automatic).toMatchObject({ method: 'MET', score: 9, provenance: 'calculated' });
            } else if (kind === 'missing-timer') {
                expect(expected.automatic).toMatchObject({ method: 'POWER', score: 66.7, provenance: 'calculated' });
            } else {
                // All-paused zero is evidence, not a missing duration that may fall back to elapsed time.
                expect(expected.automatic).toMatchObject({ score: null, method: null });
            }

            hoisted.fitImporter.getFromArrayBuffer.mockResolvedValue(parsedEvent);
            hoisted.generateMissingStreamsAndStatsForActivity.mockImplementation(
                item => sports.ActivityUtilities.generateMissingStreamsAndStatsForActivity(item));
            hoisted.evaluateTrainingStressScore.mockImplementation(item => sports.ActivityUtilities.evaluateTrainingStressScore(item));

            for (let pass = 0; pass < 2; pass++) {
                await reparseEventFromOriginalFiles('u1', 'e1', { mode: 'regenerate',
                    eventData: { originalFile: { path: 'users/u1/events/e1/synthetic.fit' } },
                    activityDocs: [], targetSportsLibVersion: TARGET_SPORTS_LIB_VERSION });
                expect(activity.getStat(sports.DataDuration.type)?.getValue()).toBe(duration);
                expect(activity.getStat(sports.DataTimerTime.type)?.getValue()).toBe(duration);
                expect(activity.getStat(sports.DataElapsedTime.type)?.getValue()).toBe(3600);
                expect(sports.ActivityUtilities.getTrainingStressScoreEvaluations(activity)).toEqual(expected);
                expect(activity.getStat(sports.DataTrainingStressScore.type)?.getValue() ?? null).toBe(expected.automatic.score);

                if (kind === 'missing-power') expect(activity.getStat(sports.DataPowerNormalized.type)).toBeUndefined();
            }
        });

    it.each([0, 60])('preserves fresh EnergySense endings and minima through repeat regeneration (%s)', async ending => {
        const sports = await vi.importActual<typeof import('@sports-alliance/sports-lib')>('@sports-alliance/sports-lib');
        const origin = Date.parse('2026-01-01T10:00:00Z');
        const iso = (second: number) => new Date(origin + second * 1000).toISOString();

        const source = JSON.stringify({ DeviceLog: {
            Device: { Name: 'Synthetic', Info: { HW: '1', SW: '1' } },
            Header: { DateTime: iso(0), Duration: 10, EnduranceValid: 0 },
            Windows: [{ Window: { Type: 'Activity', Duration: 10, Endurance: { Cur: ending, Min: 0 },
                EnduranceDistance: { Cur: ending * 100, Min: 0 } } }],
            Samples: [ { TimeISO8601: iso(0), Events: [{ Activity: { ActivityType: 3 } }], Endurance: 90, EnduranceDistance: 9000 },
                { TimeISO8601: iso(5), Endurance: 70, EnduranceDistance: 7000 },
                { TimeISO8601: iso(10), Events: [{ Lap: { Type: 'Stop' } }], Endurance: 80, EnduranceDistance: 8000 } ],
        } });

        hoisted.mockDownload.mockResolvedValue([Buffer.from(source)]);
        hoisted.generateMissingStreamsAndStatsForActivity.mockImplementation(
            item => sports.ActivityUtilities.generateMissingStreamsAndStatsForActivity(item));
        const ids: string[] = [];

        for (let pass = 0; pass < 2; pass++) {
            const parsedEvent = await sports.EventImporterSuuntoJSON.getFromJSONString(source,
                new sports.ActivityParsingOptions({ generateUnitStreams: false }));

            const activity = parsedEvent.getFirstActivity();
            hoisted.suuntoJSONImporter.getFromJSONString.mockResolvedValue(parsedEvent);
            await reparseEventFromOriginalFiles('u1', 'e1', { mode: 'regenerate',
                eventData: { originalFile: { path: 'users/u1/events/e1/synthetic.json' } },
                activityDocs: [], targetSportsLibVersion: TARGET_SPORTS_LIB_VERSION });
            expect(activity.getStat('Stamina')?.getValue()).toBe(ending);
            expect(activity.getStat('Minimum Stamina')?.getValue()).toBe(0);

            // The new distance is activated only after the coordinated Sports Lib release.
            if (activity.hasStreamData('Estimated Sustainable Distance')) {
                expect(activity.getStat('Estimated Sustainable Distance')?.getValue()).toBe(ending * 100);
                expect(activity.getStat('Minimum Estimated Sustainable Distance')?.getValue()).toBe(0);
                expect(activity.getStatsAsArray().filter(stat => stat.getType() === 'Estimated Sustainable Distance')).toHaveLength(1);
            }

            ids.push(activity.getID());
        }

        expect(ids[0]).toBe(ids[1]);
    });

    it.each(['recorded-pauses', 'nonfirst-activity', 'all-paused'] as const)(
        'retains Suunto %s evidence through repeated original-file regeneration', async kind => {
        const sports = await vi.importActual<typeof import('@sports-alliance/sports-lib')>('@sports-alliance/sports-lib');
        const origin = Date.parse('2026-01-01T10:00:00Z');
        const iso = (second: number) => new Date(origin + second * 1000).toISOString();
        const allPaused = kind === 'all-paused';
        const duration = allPaused ? 0 : 2400;
        const expectedScore = allPaused ? null : 66.7;

        const source = JSON.stringify({ DeviceLog: {
            Device: { Name: 'Synthetic', Info: { HW: '1', SW: '1' } },
            Samples: [{ TimeISO8601: iso(0), Events: [...(kind === 'nonfirst-activity' ? [{ Pause: { State: false } }] : []), { Activity: { ActivityType: 3 } }] },
                ...Array.from({ length: 3601 }, (_, second) => ({ TimeISO8601: iso(second),
                    Speed: !allPaused && second >= 1200 && second < 2400 ? 10 : 3,
                    ...(!allPaused && (second === 1200 || second === 2400) ? { Events: [{ Pause: { State: second === 1200 } }] } : {}) })),
                { TimeISO8601: iso(3600), Events: [{ Lap: { Type: 'Stop' } }] }],
            Windows: [{ Window: { Type: 'Activity', Duration: 3600, PauseDuration: allPaused ? 3600 : 1200 } }],
            Header: { DateTime: iso(0), Duration: 3600, PauseDuration: allPaused ? 3600 : 1200, SpeedZones: { Zone1Duration: 0, Zone2Duration: 0, Zone3Duration: 0, Zone4Duration: 0,
                Zone5Duration: duration, Zone1LowerLimit: 1, Zone2LowerLimit: 1.5, Zone3LowerLimit: 2,
                Zone4LowerLimit: 2.5, Zone5LowerLimit: 3 } },
        } });

        const parsedEvent = await sports.EventImporterSuuntoJSON.getFromJSONString(source,
            new sports.ActivityParsingOptions({ generateUnitStreams: false }));

        const activity = parsedEvent.getFirstActivity();
        const expected = sports.ActivityUtilities.getTrainingStressScoreEvaluations(activity);
        expect(expected.automatic).toMatchObject({ method: allPaused ? null : 'PACE', score: expectedScore });
        hoisted.suuntoJSONImporter.getFromJSONString.mockResolvedValue(parsedEvent);
        hoisted.mockDownload.mockResolvedValue([Buffer.from(source)]);
        hoisted.generateMissingStreamsAndStatsForActivity.mockImplementation(
            item => sports.ActivityUtilities.generateMissingStreamsAndStatsForActivity(item));
        hoisted.evaluateTrainingStressScore.mockImplementation(item => sports.ActivityUtilities.evaluateTrainingStressScore(item));

        for (let pass = 0; pass < 2; pass++) {
            await reparseEventFromOriginalFiles('u1', 'e1', { mode: 'regenerate',
                eventData: { originalFile: { path: 'users/u1/events/e1/synthetic.json' } },
                activityDocs: [], targetSportsLibVersion: TARGET_SPORTS_LIB_VERSION });
            expect(activity.getStat(sports.DataDuration.type)?.getValue()).toBe(duration);
            expect(activity.getStat(sports.DataTrainingStressScore.type)?.getValue() ?? null).toBe(expectedScore);
            expect(sports.ActivityUtilities.getTrainingStressScoreEvaluations(activity)).toEqual(expected);

            if (allPaused) expect(activity.getAllEvents()).toEqual([]);
            else expect(activity.getAllEvents()).toEqual(expect.arrayContaining([
                expect.objectContaining({ timestamp: 1200 }), expect.objectContaining({ timestamp: 2400 }),
            ]));
        }
    });

    it.each(['pool', 'multisport', 'pace-uphill', 'pace-gap', 'pace-zero'] as const)(
        'preserves corrected %s file inputs through QS regeneration', async kind => {
            const sports = await vi.importActual<typeof import('@sports-alliance/sports-lib')>('@sports-alliance/sports-lib');
            const origin = new Date('2026-01-01T10:00:00Z');
            let parsedEvent: Awaited<ReturnType<typeof sports.EventImporterFIT.getFromArrayBuffer>>;

            if (kind.startsWith('pace-')) {
                const iso = (second: number) => new Date(+origin + second * 1000).toISOString();
                const seconds = kind === 'pace-gap' ? [0, 3600] : Array.from({ length: 3601 }, (_, second) => second);
                parsedEvent = await sports.EventImporterSuuntoJSON.getFromJSONString(JSON.stringify({ DeviceLog: {
                    Device: { Name: 'Synthetic', Info: { HW: '1', SW: '1' } },
                    Samples: [{ TimeISO8601: iso(0), Events: [{ Activity: { ActivityType: 3 } }] },
                        ...seconds.map(second => ({ TimeISO8601: iso(second), Speed: kind === 'pace-zero' ? 0 : 3,
                            VerticalSpeed: kind === 'pace-uphill' ? 0.3 : 0 })),
                        { TimeISO8601: iso(3600), Events: [{ Lap: { Type: 'Stop' } }] }],
                    Windows: [{ Window: { Type: 'Activity', Duration: 3600 } }],
                    Header: { DateTime: iso(0), Duration: 3600, SpeedZones: { Zone1Duration: 0, Zone2Duration: 0,
                        Zone3Duration: 0, Zone4Duration: 0, Zone5Duration: 3600, Zone2LowerLimit: 1,
                        Zone3LowerLimit: 2, Zone4LowerLimit: 2.5, Zone5LowerLimit: 3 } },
                } }), new sports.ActivityParsingOptions({ generateUnitStreams: false }));
            } else {
                const { FitEncoder, FitBaseType } = await import('fit-file-parser/encoder');

                const field = (number: number, value: number, baseType = FitBaseType.Uint8) => ({ number, value, baseType,
                    size: baseType === FitBaseType.Uint32 ? 4 : baseType === FitBaseType.Uint16 ? 2 : 1 });

                const encoder = new FitEncoder(), start = FitEncoder.toFitTimestamp(origin);
                encoder.writeMessage(0, [field(0, 4, FitBaseType.Enum), field(1, 1, FitBaseType.Uint16)]);
                const seconds = kind === 'pool' ? [600, 1800, 3000] : Array.from({ length: 3601 }, (_, second) => second);

                for (const second of seconds) encoder.writeMessage(20, [field(253, start + second, FitBaseType.Uint32),
                    field(3, 165)], 1);

                if (kind === 'multisport') {
                    for (const [second, type] of [[0, 0], [1200, 4], [2400, 0], [3600, 4]]) {
                        encoder.writeMessage(21, [field(253, start + second, FitBaseType.Uint32),
                            field(0, 0, FitBaseType.Enum), field(1, type, FitBaseType.Enum)], 2);
                    }
                } else {
                    for (let lap = 0; lap < 2; lap++) {
                        const time = start + lap * 1800;
                        encoder.writeMessage(101, [field(254, lap, FitBaseType.Uint16), field(253, time + 1799, FitBaseType.Uint32),
                            field(2, time, FitBaseType.Uint32), field(3, 1800000, FitBaseType.Uint32),
                            field(4, 1800000, FitBaseType.Uint32), field(6, 1000, FitBaseType.Uint16), field(12, 1, FitBaseType.Enum)], 6);
                        encoder.writeMessage(19, [field(254, lap, FitBaseType.Uint16), field(253, time + 1800, FitBaseType.Uint32),
                            field(2, time, FitBaseType.Uint32), field(7, 1800000, FitBaseType.Uint32),
                            field(8, 1800000, FitBaseType.Uint32), field(9, 180000, FitBaseType.Uint32),
                            field(32, 1, FitBaseType.Uint16), field(35, lap, FitBaseType.Uint16), field(15, 100)], 3);
                    }
                }

                for (let leg = 0; leg < (kind === 'pool' ? 1 : 2); leg++) {
                    encoder.writeMessage(18, [field(254, leg, FitBaseType.Uint16),
                        field(253, start + (kind === 'pool' ? 3600 : (leg + 1) * 1800), FitBaseType.Uint32),
                        field(2, start + leg * 1800, FitBaseType.Uint32), field(5, kind === 'pool' ? 5 : 11, FitBaseType.Enum),
                        field(7, kind === 'pool' ? 3600000 : 1800000, FitBaseType.Uint32),
                        field(8, kind === 'pool' ? 3600000 : 1200000, FitBaseType.Uint32),
                        ...(kind === 'pool' ? [field(6, 17, FitBaseType.Enum), field(26, 2, FitBaseType.Uint16)] : [])], 4);
                    encoder.writeMessage(216, [field(0, 18, FitBaseType.Uint16), field(1, leg, FitBaseType.Uint16),
                        field(11, 190), field(12, 55), field(13, 165)], 5);
                }

                const bytes = encoder.close();
                parsedEvent = await sports.EventImporterFIT.getFromArrayBuffer(
                    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
                    new sports.ActivityParsingOptions({ generateUnitStreams: false }));
            }

            const activities = parsedEvent.getActivities();
            const expected = activities.map(item => sports.ActivityUtilities.getTrainingStressScoreEvaluations(item));

            // Pool HR covers 600..3000 seconds; do not extrapolate before its first observation.
            const score = kind === 'pool' ? 66.7 : kind === 'multisport' ? 33.3
                : kind === 'pace-uphill' ? 274.8 : kind === 'pace-zero' ? 0 : null;

            expect(expected.every(item => item.automatic.score === score)).toBe(true);
            hoisted.fitImporter.getFromArrayBuffer.mockResolvedValue(parsedEvent);
            hoisted.generateMissingStreamsAndStatsForActivity.mockImplementation(
                item => sports.ActivityUtilities.generateMissingStreamsAndStatsForActivity(item));
            hoisted.evaluateTrainingStressScore.mockImplementation(item => sports.ActivityUtilities.evaluateTrainingStressScore(item));

            for (let pass = 0; pass < 2; pass++) {
                await reparseEventFromOriginalFiles('u1', 'e1', { mode: 'regenerate',
                    eventData: { originalFile: { path: 'users/u1/events/e1/synthetic.fit' } },
                    activityDocs: [], targetSportsLibVersion: TARGET_SPORTS_LIB_VERSION });
                expect(activities.map(item => sports.ActivityUtilities.getTrainingStressScoreEvaluations(item))).toEqual(expected);

                for (const item of activities) expect(item.getStat(sports.DataTrainingStressScore.type)?.getValue() ?? null).toBe(score);

                if (kind === 'pool') {
                    expect(activities[0].getStream(sports.DataHeartRate.type).getData(true, true)).toEqual([165, 165, 165]);
                    expect(activities[0].getStreamData(sports.DataHeartRate.type)[1200]).toBeNull();
                }

                if (kind === 'multisport') expect(activities[1].getAllEvents()).toEqual(expect.arrayContaining([
                    expect.objectContaining({ timestamp: 0 }),
                ]));
            }
        });

    it.each(['summary-only', 'single-zero', 'sparse-counter', 'constant-counter', 'reset-counter', 'interior-reset', 'nonzero-resets', 'moving-counter', 'stalled-counter', 'larger-counter', 'moving-gps', 'recorded-zero', 'missing-summary', 'missing-summary-moving-counter', 'zero-summary-moving-counter', 'tcx-single-zero'] as const)(
        'regenerate preserves the freshly parsed total independently of stream coverage: %s', async kind => {
            const sports = await vi.importActual<typeof import('@sports-alliance/sports-lib')>('@sports-alliance/sports-lib');
            let parsedEvent: Awaited<ReturnType<typeof sports.EventImporterFIT.getFromArrayBuffer>>;
            let payload: Buffer;
            const extension = kind === 'tcx-single-zero' ? 'tcx' : 'fit';
            const origin = new Date('2026-01-01T10:00:00Z');

            if (kind === 'tcx-single-zero') {
                const { DOMParser } = await import('@xmldom/xmldom');

                // Only the first recorded point has distance. Later HR timestamps
                // must retain missing distance rather than suggest no travel.
                const xml = `<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2">
                    <Activities><Activity Sport="Other"><Id>${origin.toISOString()}</Id><Lap StartTime="${origin.toISOString()}">
                    <TotalTimeSeconds>60</TotalTimeSeconds><DistanceMeters>1000</DistanceMeters><Calories>7</Calories>
                    <Intensity>Active</Intensity><TriggerMethod>Manual</TriggerMethod><Track>${[0, 30, 60].map(second =>
                        `<Trackpoint><Time>${new Date(+origin + second * 1000).toISOString()}</Time>${second === 0 ? '<DistanceMeters>0</DistanceMeters>' : ''}
                        <HeartRateBpm><Value>90</Value></HeartRateBpm></Trackpoint>`).join('')}</Track></Lap></Activity></Activities>
                    </TrainingCenterDatabase>`;

                payload = Buffer.from(xml);
                parsedEvent = await sports.EventImporterTCX.getFromXML(new DOMParser().parseFromString(xml, 'application/xml'),
                    new sports.ActivityParsingOptions({ generateUnitStreams: false }));
                hoisted.tcxImporter.getFromXML.mockResolvedValue(parsedEvent);
            } else {
                const { FitEncoder, FitBaseType } = await import('fit-file-parser/encoder');
                const encoder = new FitEncoder();
                const start = FitEncoder.toFitTimestamp(origin);

                const field = (number: number, value: number, baseType = FitBaseType.Uint8) => ({
                    number, value, baseType,
                    size: baseType === FitBaseType.Uint32 || baseType === FitBaseType.Sint32 ? 4 : baseType === FitBaseType.Uint16 ? 2 : 1,
                });

                encoder.writeMessage(0, [field(0, 4, FitBaseType.Enum), field(1, 1, FitBaseType.Uint16)]);
                encoder.writeMessage(3, [field(4, 700, FitBaseType.Uint16)], 1);

                const counters = kind === 'interior-reset' ? [0, 400, 0, 600]
                    : kind === 'nonzero-resets' ? [10, 400, 50, 600, 100, 700] : undefined;

                const seconds = counters ? counters.map((_, index) => index * 60 / (counters.length - 1)) : [0, 30, 60];

                for (const [index, second] of seconds.entries()) {
                    const counter = counters ? counters[index] : kind === 'single-zero' ? second === 0 ? 0 : undefined
                        : kind === 'sparse-counter' ? [0, undefined, 1000][index]
                            : kind === 'constant-counter' ? 12 : kind === 'reset-counter' ? [0, 100, 0][index]
                            : kind === 'moving-counter' ? [10, 60, 110][index]
                                : kind === 'stalled-counter' ? [0, 90, 90][index]
                                    : kind === 'larger-counter' ? [0, 1000, 2000][index]
                                        : kind.endsWith('-moving-counter') ? [0, 50, 100][index] : undefined;

                    encoder.writeMessage(20, [field(253, start + second, FitBaseType.Uint32), field(3, 90),
                        ...(counter === undefined ? [] : [field(5, counter * 100, FitBaseType.Uint32)]),
                        ...(kind === 'moving-gps' ? [field(0, Math.round((60 + index * 0.001) * 2 ** 31 / 180), FitBaseType.Sint32),
                            field(1, Math.round(24 * 2 ** 31 / 180), FitBaseType.Sint32)] : [])], 2);
                }

                encoder.writeMessage(18, [field(254, 0, FitBaseType.Uint16), field(253, start + 60, FitBaseType.Uint32),
                    field(2, start, FitBaseType.Uint32), field(5, 11, FitBaseType.Enum),
                    field(7, 60000, FitBaseType.Uint32), field(8, 60000, FitBaseType.Uint32),
                    ...(kind === 'missing-summary' ? [] : [field(9, kind === 'recorded-zero' ? 0 : 100000, FitBaseType.Uint32)]),
                    field(11, 7, FitBaseType.Uint16), field(35, 0, FitBaseType.Uint16)], 3);
                const bytes = encoder.close();
                payload = Buffer.from(bytes);
                parsedEvent = await sports.EventImporterFIT.getFromArrayBuffer(
                    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
                    new sports.ActivityParsingOptions({ generateUnitStreams: false }));
                hoisted.fitImporter.getFromArrayBuffer.mockResolvedValue(parsedEvent);
            }

            hoisted.mockDownload.mockResolvedValue([payload]);
            const activity = parsedEvent.getFirstActivity();
            const expectedEvaluations = sports.ActivityUtilities.getTrainingStressScoreEvaluations(activity);

            const recordedCounter = activity.hasStreamData(sports.DataDistance.type)
                ? [...activity.getStreamData(sports.DataDistance.type)] : undefined;

            if (kind === 'sparse-counter' || kind === 'single-zero' || kind === 'tcx-single-zero') {
                expect(recordedCounter?.[0]).toBe(0);
                expect(recordedCounter?.[30]).toBeNull();
                expect(activity.getStreamData(sports.DataHeartRate.type)[30]).toBe(90);

                if (kind === 'sparse-counter') expect(recordedCounter?.[60]).toBe(1000);
            }

            const derivesDistance = kind.endsWith('-moving-counter');
            const expectedDistance = derivesDistance ? 100 : kind === 'recorded-zero' || kind === 'missing-summary' ? 0 : 1000;
            expect(activity.getStat(sports.DataDistance.type)?.getValue()).toBe(
                kind === 'recorded-zero' || kind === 'missing-summary' ? 0 : 1000);

            // Exercise the regeneration boundary even when a parser has no usable summary.
            if (kind === 'missing-summary-moving-counter') activity.removeStat(sports.DataDistance.type);

            if (kind === 'zero-summary-moving-counter') activity.addStat(new sports.DataDistance(0));
            hoisted.generateMissingStreamsAndStatsForActivity.mockImplementation(
                item => {
                    if (kind === 'interior-reset' || kind === 'nonzero-resets') {
                        expect(item.getStat(sports.DataDistance.type)?.getValue()).toBe(expectedDistance);
                    }

                    sports.ActivityUtilities.generateMissingStreamsAndStatsForActivity(item);
                });
            hoisted.evaluateTrainingStressScore.mockImplementation(item => sports.ActivityUtilities.evaluateTrainingStressScore(item));

            for (let pass = 0; pass < 2; pass++) {
                hoisted.reGenerateStatsForEvent.mockImplementationOnce(event => sports.EventUtilities.reGenerateStatsForEvent(event));

                const result = await reparseEventFromOriginalFiles('u1', 'e1', { mode: 'regenerate',
                    eventData: { originalFile: { path: `users/u1/events/e1/synthetic.${extension}` } },
                    activityDocs: [], targetSportsLibVersion: TARGET_SPORTS_LIB_VERSION });

                expect(result.status).toBe('completed');
                expect(activity.getStat(sports.DataDistance.type)?.getValue()).toBeCloseTo(expectedDistance, 1);
                // The source parent still reports 1000 in the synthetic child-missing cases.
                // Regeneration can fill the leg's distance without replacing that independent observation.
                expect(parsedEvent.getStat(sports.DataDistance.type)?.getValue()).toBeCloseTo(derivesDistance ? 1000 : expectedDistance, 1);

                if (recordedCounter) expect(activity.getStreamData(sports.DataDistance.type)).toEqual(recordedCounter);
                expect(sports.ActivityUtilities.getTrainingStressScoreEvaluations(activity)).toEqual(expectedEvaluations);
                expect(activity.getStat(sports.DataDuration.type)?.getValue()).toBe(60);

                if (extension === 'fit') {
                    expect(activity.getStat(sports.DataTrainingStressScore.type)?.getValue()).toBe(0);
                    expect(activity.getStat(sports.DataTrainingStressScoreMethod.type)?.getValue()).toBe('IMPORTED');
                }
            }
        });

    it.each(['truncated', 'late-first-length', 'complete', 'incomplete-lengths', 'contradictory-lap', 'overlapping-lengths'] as const)(
        'regenerate preserves parser-selected pool distance without reinterpreting source evidence: %s', async kind => {
            const sports = await vi.importActual<typeof import('@sports-alliance/sports-lib')>('@sports-alliance/sports-lib');
            const { FitEncoder, FitBaseType } = await import('fit-file-parser/encoder');
            const encoder = new FitEncoder();
            const start = FitEncoder.toFitTimestamp(new Date('2026-01-01T10:00:00Z'));

            const field = (number: number, value: number, baseType = FitBaseType.Uint8) => ({ number, value, baseType,
                size: baseType === FitBaseType.Uint32 ? 4 : baseType === FitBaseType.Uint16 ? 2 : 1 });

            const lengthCount = kind === 'incomplete-lengths' ? 9 : 10;
            const corroborated = kind !== 'incomplete-lengths' && kind !== 'contradictory-lap' && kind !== 'overlapping-lengths';
            const counterEnd = kind === 'truncated' || !corroborated ? 120 : 300;
            encoder.writeMessage(0, [field(0, 4, FitBaseType.Enum), field(1, 23, FitBaseType.Uint16)]);

            for (let index = 0; index < lengthCount; index++) encoder.writeMessage(101, [field(254, index, FitBaseType.Uint16),
                field(253, start + (kind === 'overlapping-lengths' && index === 1 ? 45 : (index + 1) * 30), FitBaseType.Uint32),
                field(2, start + (kind === 'overlapping-lengths' && index === 1 ? 15 : index * 30), FitBaseType.Uint32),
                field(3, 30000, FitBaseType.Uint32), field(4, 30000, FitBaseType.Uint32), field(12, 1, FitBaseType.Enum)], 1);

            for (let second = kind === 'late-first-length' ? 30 : 0; second <= counterEnd; second += 30)
                encoder.writeMessage(20, [field(253, start + second, FitBaseType.Uint32),
                    field(5, Math.round(second * 25000 / 300), FitBaseType.Uint32)], 2);
            encoder.writeMessage(19, [field(254, 0, FitBaseType.Uint16), field(253, start + 300, FitBaseType.Uint32),
                field(2, start, FitBaseType.Uint32), field(7, 300000, FitBaseType.Uint32), field(8, 300000, FitBaseType.Uint32),
                field(9, kind === 'contradictory-lap' ? 22500 : 25000, FitBaseType.Uint32),
                field(32, lengthCount, FitBaseType.Uint16), field(35, 0, FitBaseType.Uint16)], 3);
            const tss = kind === 'late-first-length' ? 0 : 18.7;
            encoder.writeMessage(18, [field(254, 0, FitBaseType.Uint16), field(253, start + 300, FitBaseType.Uint32),
                field(2, start, FitBaseType.Uint32), field(5, 5, FitBaseType.Enum), field(6, 17, FitBaseType.Enum),
                field(7, 300000, FitBaseType.Uint32), field(8, 300000, FitBaseType.Uint32), field(9, 25000, FitBaseType.Uint32),
                field(25, 0, FitBaseType.Uint16), field(26, 1, FitBaseType.Uint16), field(44, 2500, FitBaseType.Uint16),
                field(35, tss * 10, FitBaseType.Uint16)], 4);
            const bytes = encoder.close();

            const parsed = await sports.EventImporterFIT.getFromArrayBuffer(
                bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
                new sports.ActivityParsingOptions({ generateUnitStreams: false }));

            const activity = parsed.getFirstActivity();
            const counter = [...activity.getStreamData(sports.DataDistance.type)];
            const expectedEvaluations = sports.ActivityUtilities.getTrainingStressScoreEvaluations(activity);
            expect(activity.getStat(sports.DataDistance.type)?.getValue()).toBe(250);
            expect(activity.getSwimLengths()).toHaveLength(lengthCount);
            expect(activity.getSwimLengths().reduce((total, length) => total + length.distance!.getValue(), 0)).toBe(lengthCount * 25);
            const recorded = counter.filter((value): value is number => typeof value === 'number');
            expect(recorded.at(-1)! - recorded[0])
                .toBe(counterEnd === 120 ? 100 : kind === 'late-first-length' ? 225 : 250);
            hoisted.mockDownload.mockResolvedValue([Buffer.from(bytes)]);
            hoisted.fitImporter.getFromArrayBuffer.mockResolvedValue(parsed);
            hoisted.generateMissingStreamsAndStatsForActivity.mockImplementation(
                item => sports.ActivityUtilities.generateMissingStreamsAndStatsForActivity(item));
            hoisted.evaluateTrainingStressScore.mockImplementation(item => sports.ActivityUtilities.evaluateTrainingStressScore(item));

            for (let pass = 0; pass < 2; pass++) {
                hoisted.reGenerateStatsForEvent.mockImplementationOnce(event => sports.EventUtilities.reGenerateStatsForEvent(event));

                const result = await reparseEventFromOriginalFiles('u1', 'e1', { mode: 'regenerate',
                    eventData: { originalFile: { path: 'users/u1/events/e1/synthetic-pool.fit' } },
                    activityDocs: [], targetSportsLibVersion: TARGET_SPORTS_LIB_VERSION });

                expect(result.status).toBe('completed');
                expect(activity.getStat(sports.DataDistance.type)?.getValue()).toBe(250);
                expect(parsed.getStat(sports.DataDistance.type)?.getValue()).toBe(250);
                expect(activity.getStreamData(sports.DataDistance.type)).toEqual(counter);
                expect(activity.getStat(sports.DataDuration.type)?.getValue()).toBe(300);
                expect(activity.getStat(sports.DataTrainingStressScore.type)?.getValue()).toBe(tss);
                expect(sports.ActivityUtilities.getTrainingStressScoreEvaluations(activity)).toEqual(expectedEvaluations);
            }
        });

    it('reparseEventFromOriginalFiles should skip activity-level regeneration in reimport mode', async () => {
        const parsedEvent = makeEvent();
        hoisted.fitImporter.getFromArrayBuffer.mockResolvedValue(parsedEvent);

        const result = await reparseEventFromOriginalFiles('u1', 'e1', {
            mode: 'reimport',
            eventData: {
                originalFile: { path: 'users/u1/events/e1/original.fit' },
            },
            activityDocs: [],
            targetSportsLibVersion: TARGET_SPORTS_LIB_VERSION,
        });

        expect(result.status).toBe('completed');
        expect(hoisted.generateMissingStreamsAndStatsForActivity).not.toHaveBeenCalled();
    });

    it('reparseEventFromOriginalFiles should preserve isMerge=false for multi-file events', async () => {
        const mergedEvent = makeEvent({ isMerge: true });
        hoisted.mergeEvents.mockReturnValueOnce(mergedEvent);
        hoisted.fitImporter.getFromArrayBuffer
            .mockResolvedValueOnce(makeEvent({ isMerge: false }))
            .mockResolvedValueOnce(makeEvent({ isMerge: false }));

        const result = await reparseEventFromOriginalFiles('u1', 'e1', {
            eventData: {
                isMerge: false,
                originalFiles: [
                    { path: 'users/u1/events/e1/first.fit' },
                    { path: 'users/u1/events/e1/second.fit' },
                ],
            },
            activityDocs: [],
            targetSportsLibVersion: TARGET_SPORTS_LIB_VERSION,
        });

        expect(result.status).toBe('completed');
        expect(hoisted.mergeEvents).toHaveBeenCalledTimes(1);
        const persistedEvent = hoisted.mockWriteAllEventData.mock.calls[0]?.[1] as Record<string, unknown>;
        expect(persistedEvent.isMerge).toBe(false);
    });

    it('reparseEventFromOriginalFiles should auto-heal source bucket metadata after fallback read', async () => {
        const parsedEvent = makeEvent();
        hoisted.fitImporter.getFromArrayBuffer.mockResolvedValue(parsedEvent);
        hoisted.mockBucket.mockImplementation((bucketName?: string) => ({
            name: bucketName || SPORTS_LIB_PRIMARY_BUCKET,
            file: vi.fn(() => ({
                download: vi.fn(async () => {
                    if (bucketName === 'metadata-bucket') {
                        throw new Error('No such object: metadata-bucket/users/u1/events/e1/original.fit');
                    }

                    return [Buffer.from('fit-data')];
                }),
            })),
        }));

        const result = await reparseEventFromOriginalFiles('u1', 'e1', {
            eventData: {
                originalFile: {
                    path: 'users/u1/events/e1/original.fit',
                    bucket: 'metadata-bucket',
                },
                originalFiles: [
                    null as any,
                    {
                        path: 'users/u1/events/e1/unrelated.fit',
                        bucket: SPORTS_LIB_PRIMARY_BUCKET,
                    },
                    {
                        path: 'users/u1/events/e1/original.fit',
                        bucket: 'metadata-bucket',
                    },
                ],
            },
            activityDocs: [],
            targetSportsLibVersion: TARGET_SPORTS_LIB_VERSION,
        });

        expect(result.status).toBe('completed');
        const persistedEvent = hoisted.mockWriteAllEventData.mock.calls[0]?.[1] as Record<string, any>;
        expect(persistedEvent.originalFile.bucket).toBe(SPORTS_LIB_PRIMARY_BUCKET);
        expect(persistedEvent.originalFiles[0]).toBeNull();
        expect(persistedEvent.originalFiles[1].bucket).toBe(SPORTS_LIB_PRIMARY_BUCKET);
        expect(persistedEvent.originalFiles[2].bucket).toBe(SPORTS_LIB_PRIMARY_BUCKET);
    });

    it('reparseEventFromOriginalFiles should not rewrite bucket metadata when resolved bucket already matches', async () => {
        const parsedEvent = makeEvent();
        hoisted.fitImporter.getFromArrayBuffer.mockResolvedValue(parsedEvent);
        hoisted.mockBucket.mockImplementation((bucketName?: string) => ({
            name: bucketName || SPORTS_LIB_PRIMARY_BUCKET,
            file: vi.fn(() => ({
                download: vi.fn(async () => [Buffer.from('fit-data')]),
            })),
        }));

        const result = await reparseEventFromOriginalFiles('u1', 'e1', {
            eventData: {
                originalFile: {
                    path: 'users/u1/events/e1/original.fit',
                    bucket: SPORTS_LIB_PRIMARY_BUCKET,
                },
                originalFiles: [{
                    path: 'users/u1/events/e1/original.fit',
                    bucket: SPORTS_LIB_PRIMARY_BUCKET,
                }],
            },
            activityDocs: [],
            targetSportsLibVersion: TARGET_SPORTS_LIB_VERSION,
        });

        expect(result.status).toBe('completed');
        const persistedEvent = hoisted.mockWriteAllEventData.mock.calls[0]?.[1] as Record<string, any>;
        expect(persistedEvent.originalFile.bucket).toBe(SPORTS_LIB_PRIMARY_BUCKET);
        expect(persistedEvent.originalFiles[0].bucket).toBe(SPORTS_LIB_PRIMARY_BUCKET);
    });

    it('reparseEventFromOriginalFiles should fetch event and activities when options are omitted', async () => {
        const parsedEvent = makeEvent();
        hoisted.fitImporter.getFromArrayBuffer.mockResolvedValue(parsedEvent);
        hoisted.mockDoc.mockImplementation((path: string) => ({
            path,
            get: vi.fn().mockResolvedValue(path === 'users/u1/events/e1'
                ? {
                    exists: true,
                    data: () => ({
                        originalFile: { path: 'users/u1/events/e1/original.fit' },
                        description: 'desc',
                    }),
                }
                : { exists: true, data: () => ({}) }),
            set: vi.fn().mockResolvedValue(undefined),
        }));
        hoisted.mockCollection.mockImplementation((path: string) => {
            if (path === 'users/u1/activities') {
                return makeCollectionQuery([
                    { id: 'a-old-2', ref: { path: 'users/u1/activities/a-old-2' }, data: () => ({ creator: { name: 'creator-2' }, startDate: new Date('2020-01-02T00:00:00Z') }) },
                    { id: 'a-old-1', ref: { path: 'users/u1/activities/a-old-1' }, data: () => ({ creator: { name: 'creator-1' }, startDate: new Date('2020-01-01T00:00:00Z') }) },
                ]);
            }

            return makeCollectionQuery([]);
        });

        const result = await reparseEventFromOriginalFiles('u1', 'e1');
        expect(result.status).toBe('completed');
        expect(result.parsedActivitiesCount).toBe(2);
        expect(hoisted.mockWriteAllEventData).toHaveBeenCalled();
    });
});
