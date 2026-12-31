import { TestBed } from '@angular/core/testing';
import { AppEventService } from './app.event.service';
import { Firestore, doc, docData, collection, collectionData, deleteDoc, updateDoc, writeBatch, query, where, limit, getDocFromServer, getDocs, getDocsFromServer, getDocsFromCache, onSnapshot, FieldPath, runTransaction } from 'app/firebase/firestore';
import { Storage } from 'app/firebase/storage';
import { Auth } from 'app/firebase/auth';
import { AppAnalyticsService } from './app.analytics.service';
import { AppUserService } from './app.user.service';
import { LoggerService } from './logger.service';
import { AppFileService } from './app.file.service';
import { BrowserCompatibilityService } from './browser.compatibility.service';
import { AppEventUtilities } from '../utils/app.event.utilities';
import { vi, describe, it, expect, beforeEach, afterEach, Mock } from 'vitest';
import { of, firstValueFrom, Subject, throwError } from 'rxjs';
import { AppCacheService } from './app.cache.service';
import { getMetadata } from 'app/firebase/storage';
import { webcrypto } from 'node:crypto';
import { POWER_CURVE_STAT_TYPE } from '@shared/power-curve';
import { ActivityTypes, DataActivityTypes } from '@sports-alliance/sports-lib';
import type { EventInterface, User } from '@sports-alliance/sports-lib';
import type { AppEventInterface } from '@shared/app-event.interface';
import { sanitizeActivityFirestoreWritePayload } from '@shared/firestore-write-sanitizer';
import { PerformanceCurveDataService } from './performance-curve-data.service';

// Polyfill crypto for JSDOM environment
if (!globalThis.crypto || !globalThis.crypto.subtle) {
    Object.defineProperty(globalThis, 'crypto', {
        value: webcrypto,
        configurable: true,
        enumerable: true,
        writable: true
    });
}

// Hoist mocks
const mocks = vi.hoisted(() => {
    return {
        getEventFromJSON: vi.fn(),
        getActivityFromJSON: vi.fn(),
        sanitize: vi.fn(),
        getCountFromServer: vi.fn(),
        getBytes: vi.fn(),
        batchUpdate: vi.fn(),
        batchCommit: vi.fn(),
    };
});

function hasStreamsKey(value: unknown): boolean {
    if (value === null || value === undefined) {
        return false;
    }

    if (Array.isArray(value)) {
        return value.some(hasStreamsKey);
    }

    if (typeof value !== 'object') {
        return false;
    }

    const record = value as Record<string, unknown>;

    if (Object.prototype.hasOwnProperty.call(record, 'streams')) {
        return true;
    }

    return Object.values(record).some(hasStreamsKey);
}

function createQueryDoc(id: string, data: Record<string, unknown>) {
    return {
        id,
        data: () => data,
    };
}

function createQuerySnapshot(
    docs: Array<{ id: string; data: () => Record<string, unknown> }>,
    docChanges: Array<{ type: 'added' | 'modified' | 'removed'; doc: { id: string; data: () => Record<string, unknown> }; oldIndex: number; newIndex: number }>
) {
    return {
        docs,
        size: docs.length,
        metadata: {
            fromCache: false,
            hasPendingWrites: false,
        },
        docChanges: vi.fn(() => docChanges),
    };
}

function createMockEvent(json: Record<string, unknown>) {
    return {
        ...json,
        id: null as string | null,
        clearActivities: vi.fn(),
        addActivities: vi.fn(),
        setID(id: string) {
            this.id = id;

            return this;
        },
        getID() {
            return this.id;
        },
        getStat() {
            return undefined;
        },
        getActivities() {
            return [];
        },
        toJSON() {
            return { ...json, id: this.id };
        },
    };
}

// Mock app/firebase/firestore
vi.mock('app/firebase/firestore', async (importOriginal) => {
    const actual = await importOriginal<typeof import('app/firebase/firestore')>();
    return {
        ...actual,
        doc: vi.fn(),
        docData: vi.fn(),
        collection: vi.fn(),
        collectionData: vi.fn(),
        query: vi.fn(),
        where: vi.fn(),
        limit: vi.fn(),
        getDocs: vi.fn(),
        getDocFromServer: vi.fn(),
        getDocsFromServer: vi.fn(),
        getDocsFromCache: vi.fn(),
        onSnapshot: vi.fn(),
        deleteDoc: vi.fn(),
        updateDoc: vi.fn(),
        runTransaction: vi.fn(),
        writeBatch: vi.fn(() => ({
            update: mocks.batchUpdate,
            commit: mocks.batchCommit,
        })),
        getCountFromServer: mocks.getCountFromServer,
        runInInjectionContext: vi.fn((injector, fn) => fn()),
    };
});

// Mock app/firebase/storage
vi.mock('app/firebase/storage', async (importOriginal) => {
    const actual = await importOriginal<typeof import('app/firebase/storage')>();
    return {
        ...actual,
        ref: vi.fn((_storage: unknown, path: string) => ({ bucket: 'quantified-self-io', fullPath: path })),
        getBytes: mocks.getBytes,
        uploadBytes: vi.fn(),
        getMetadata: vi.fn(),
        runInInjectionContext: vi.fn((injector, fn) => fn()),
    };
});

// Mock @sports-alliance/sports-lib
vi.mock('@sports-alliance/sports-lib', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@sports-alliance/sports-lib')>();
    return {
        ...actual,
        EventImporterJSON: {
            getEventFromJSON: mocks.getEventFromJSON,
            getActivityFromJSON: mocks.getActivityFromJSON,
        },
    };
});

// Mock EventJSONSanitizer
vi.mock('../utils/event-json-sanitizer', () => ({
    EventJSONSanitizer: {
        sanitize: mocks.sanitize
    }
}));

describe('AppEventService', () => {
    let service: AppEventService;
    const mockFirestore = {};
    const mockStorage = { getBucketName: () => 'test-bucket' };
    const mockAuth = {};
    const mockAnalytics = { logEvent: vi.fn() };

    const mockUser = {
        isPro: vi.fn().mockResolvedValue(true),
        getSubscriptionRole: vi.fn().mockResolvedValue('pro'),
        uid: 'test-uid'
    };

    const mockLogger = { log: vi.fn(), info: vi.fn(), error: vi.fn(), warn: vi.fn(), captureMessage: vi.fn(), captureException: vi.fn() };

    const mockFileService = {
        toDate: vi.fn((rawDate: any) => {
            if (!rawDate) return null;

            if (rawDate instanceof Date) return rawDate;

            if (rawDate.toDate && typeof rawDate.toDate === 'function') return rawDate.toDate();

            if (typeof rawDate === 'number') return new Date(rawDate);

            if (typeof rawDate === 'string') return new Date(rawDate);

            return null;
        }),
        getExtensionFromPath: vi.fn((path: string, defaultExt = 'fit') => {
            const parts = path.split('.');

            if (parts.length <= 1) {
                return defaultExt;
            }

            let extension = parts.pop()?.toLowerCase();

            if (extension?.includes('/')) {
                return defaultExt;
            }

            if (extension === 'gz' && parts.length > 1) {
                extension = parts.pop()?.toLowerCase();
            }

            return extension || defaultExt;
        }),
        resolveOriginalSourceFileName: vi.fn((file: { originalFilename?: string; path?: string }, fallbackExtension = 'fit', fallbackName = 'download') => (
            file.originalFilename
                || file.path?.split('/').filter(Boolean).pop()
                || `${fallbackName}.${fallbackExtension}`
        )),
        generateDateBasedFilename: vi.fn((date: Date | null, extension: string, index?: number, totalFiles?: number, fallbackId?: string | null) => {
            const datePipe = new Intl.DateTimeFormat('sv-SE', {
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
                hour: '2-digit',
                minute: '2-digit',
                hour12: false,
                timeZone: 'UTC',
            });

            const dateParts = datePipe.formatToParts(date || new Date(0));
            const part = (type: string) => dateParts.find(item => item.type === type)?.value || '00';
            const dateStr = date ? `${part('year')}-${part('month')}-${part('day')}_${part('hour')}-${part('minute')}` : null;
            const baseStr = dateStr || fallbackId || 'activity';

            if (index !== undefined && totalFiles !== undefined && totalFiles > 1) {
                return `${baseStr}_${index}.${extension}`;
            }

            return `${baseStr}.${extension}`;
        }),
    };

    const mockCompatibility = { checkCompressionSupport: vi.fn().mockReturnValue(true) };

    const originalCompressionStream = globalThis.CompressionStream;
    const originalResponse = globalThis.Response;

    const mockCacheService = {
        getFile: vi.fn(),
        setFile: vi.fn()
    };

    beforeEach(() => {
        TestBed.configureTestingModule({
            providers: [
                AppEventService,
                { provide: Firestore, useValue: mockFirestore },
                { provide: Storage, useValue: mockStorage },
                { provide: Auth, useValue: mockAuth },
                { provide: AppAnalyticsService, useValue: mockAnalytics },
                { provide: AppUserService, useValue: mockUser },
                { provide: LoggerService, useValue: mockLogger },
                { provide: AppFileService, useValue: mockFileService },
                { provide: BrowserCompatibilityService, useValue: mockCompatibility },
                { provide: AppFileService, useValue: mockFileService },
                { provide: BrowserCompatibilityService, useValue: mockCompatibility },
                { provide: AppEventUtilities, useValue: { enrich: vi.fn() } },
                { provide: AppCacheService, useValue: mockCacheService }
            ]
        });
        service = TestBed.inject(AppEventService);
        vi.clearAllMocks();

        // Default mock implementations
        mocks.sanitize.mockImplementation((json: any) => ({ sanitizedJson: json, unknownTypes: [], issues: [] }));
        // Reset static dedupe sets between tests
        (AppEventService as any).reportedUnknownTypes = new Map<string, number>();
        (AppEventService as any).reportedSanitizerIssues = new Map<string, number>();
        (AppEventService as any).reportedSanitizerEvents = new Map<string, number>();
        mocks.getEventFromJSON.mockReturnValue({
            setID: vi.fn().mockReturnThis(),
            clearActivities: vi.fn(),
            addActivities: vi.fn(),
            getID: vi.fn().mockReturnValue('event1'),
            getStat: vi.fn().mockReturnValue(undefined),
            toJSON: vi.fn().mockReturnValue({}),
            getActivities: vi.fn().mockReturnValue([]),
            startDate: new Date()
        });
        mocks.getActivityFromJSON.mockImplementation(() => {
            let id: string | null = null;

            return {
                setID: vi.fn(function (value: string) { id = value;

                    return this; }),
                getID: () => id,
                toJSON: vi.fn().mockReturnValue({}),
            };
        });
        mocks.getCountFromServer.mockResolvedValue({ data: () => ({ count: 0 }) });
        mocks.batchCommit.mockResolvedValue(undefined);
        vi.mocked(limit).mockImplementation((count: number) => ({ type: 'limit', _limit: count }));

        // Polyfills
        // @ts-expect-error - JSDOM does not provide CompressionStream
        globalThis.CompressionStream = vi.fn().mockImplementation(() => ({
            writable: {}, readable: {}
        }));
        // @ts-expect-error - JSDOM does not provide Response in this shape
        globalThis.Response = vi.fn().mockImplementation((_data) => ({
            body: {
                pipeThrough: vi.fn().mockReturnValue({}),
            },
            arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(8))
        }));
    });

    afterEach(() => {
        // @ts-expect-error - JSDOM does not provide CompressionStream
        globalThis.CompressionStream = originalCompressionStream;
        // @ts-expect-error - JSDOM does not provide Response in this shape
        globalThis.Response = originalResponse;
        vi.restoreAllMocks();
    });

    it('should be created', () => {
        expect(service).toBeTruthy();
    });

    it('should expose raw event documents without sports-lib hydration', async () => {
        const user = { uid: 'calendar-user' } as any;
        const queryRef = { kind: 'calendar-query' };
        const documents = [{ id: 'event-1', startDate: 1710000000000 }];
        (collection as Mock).mockReturnValue('events-collection');
        (where as Mock).mockImplementation((fieldPath: unknown, opStr: unknown, value: unknown) => ({
            fieldPath,
            opStr,
            value,
        }));
        (query as Mock).mockReturnValue(queryRef);
        vi.mocked(collectionData).mockReturnValue(of(documents));

        const result = await firstValueFrom(service.watchEventDocumentsBy(user, [{
            fieldPath: 'startDate',
            opStr: '>=',
            value: 1710000000000,
        }], 'startDate', true, 0));

        expect(result).toBe(documents);
        expect(collectionData).toHaveBeenCalledWith(queryRef, { idField: 'id' });
        expect(mocks.getEventFromJSON).not.toHaveBeenCalled();
    });

    it('observes only the server-confirmed saved result in the private event metadata', () => {
        const metadata$ = new Subject<{ result?: { requestId: string } } | undefined>();
        vi.mocked(docData).mockReturnValueOnce(metadata$);
        const states: boolean[] = [];
        const subscription = service.observeSavedBenchmarkAnalysis('owner', 'comparison').subscribe(saved => states.push(saved));
        expect(doc).toHaveBeenCalledWith(mockFirestore, 'users', 'owner', 'events', 'comparison', 'metaData', 'benchmarkAnalysis');
        expect(docData).toHaveBeenCalledWith(vi.mocked(doc).mock.results.at(-1)?.value, { waitForServer: true });
        metadata$.next(undefined);
        metadata$.next({});
        metadata$.next({ result: { requestId: 'analysis' } });
        expect(states).toEqual([false, false, true]);
        subscription.unsubscribe();
        expect(metadata$.observed).toBe(false);
    });

    describe('watchHasAnyPowerCurveEventForActivityTypes', () => {
        beforeEach(() => {
            (collection as Mock).mockReturnValue('events-collection');
            (where as Mock).mockImplementation((fieldPath: unknown, opStr: unknown, value: unknown) => ({
                fieldPath,
                opStr,
                value,
            }));
            (limit as Mock).mockImplementation((count: number) => ({ limit: count }));
            (query as Mock).mockImplementation((collectionRef: unknown, ...constraints: unknown[]) => ({
                collectionRef,
                constraints,
            }));
        });

        it('should emit false without a user id or activity filters and skip Firestore', async () => {
            await expect(firstValueFrom(service.watchHasAnyPowerCurveEventForActivityTypes('', [ActivityTypes.Cycling]))).resolves.toBe(false);
            await expect(firstValueFrom(service.watchHasAnyPowerCurveEventForActivityTypes('user-1', []))).resolves.toBe(false);

            expect(collection).not.toHaveBeenCalled();
            expect(collectionData).not.toHaveBeenCalled();
        });

        it('should watch one scoped PowerCurve event for selected activity types', async () => {
            vi.mocked(collectionData).mockReturnValue(of([{ id: 'event-1' }]));

            await expect(firstValueFrom(service.watchHasAnyPowerCurveEventForActivityTypes(' user-1 ', [
                ActivityTypes.Cycling,
            ]))).resolves.toBe(true);

            expect(collection).toHaveBeenCalledWith(mockFirestore, 'users/user-1/events');
            expect(where).toHaveBeenCalledWith(`stats.${POWER_CURVE_STAT_TYPE}`, '!=', null);
            expect(where).toHaveBeenCalledWith(new FieldPath('stats', DataActivityTypes.type), 'array-contains-any', [ActivityTypes.Cycling]);
            expect(limit).toHaveBeenCalledWith(1);
            expect(query).toHaveBeenCalledWith(
                'events-collection',
                { fieldPath: `stats.${POWER_CURVE_STAT_TYPE}`, opStr: '!=', value: null },
                { fieldPath: new FieldPath('stats', DataActivityTypes.type), opStr: 'array-contains-any', value: [ActivityTypes.Cycling] },
                { limit: 1 },
            );
        });

        it('should chunk scoped activity filters by Firestore array-contains-any limits', async () => {
            const activityTypes = Array.from({ length: 11 }, (_value, index) => `activity-${index}` as ActivityTypes);
            (collectionData as Mock).mockImplementation((queryValue: { constraints: Array<{ value?: unknown }> }) => {
                const activityTypeConstraint = queryValue.constraints[1] as { value?: ActivityTypes[] };

                return of(activityTypeConstraint.value?.includes('activity-10' as ActivityTypes) ? [{ id: 'event-2' }] : []);
            });

            await expect(firstValueFrom(service.watchHasAnyPowerCurveEventForActivityTypes('user-1', activityTypes))).resolves.toBe(true);

            expect(collectionData).toHaveBeenCalledTimes(2);
            expect(query).toHaveBeenNthCalledWith(
                1,
                'events-collection',
                { fieldPath: `stats.${POWER_CURVE_STAT_TYPE}`, opStr: '!=', value: null },
                { fieldPath: new FieldPath('stats', DataActivityTypes.type), opStr: 'array-contains-any', value: activityTypes.slice(0, 10) },
                { limit: 1 },
            );
            expect(query).toHaveBeenNthCalledWith(
                2,
                'events-collection',
                { fieldPath: `stats.${POWER_CURVE_STAT_TYPE}`, opStr: '!=', value: null },
                { fieldPath: new FieldPath('stats', DataActivityTypes.type), opStr: 'array-contains-any', value: activityTypes.slice(10) },
                { limit: 1 },
            );
        });

        it('should fail closed when scoped PowerCurve eligibility watch errors', async () => {
            vi.mocked(collectionData).mockReturnValue(throwError(() => new Error('permission denied')));

            await expect(firstValueFrom(service.watchHasAnyPowerCurveEventForActivityTypes('user-1', [
                ActivityTypes.Running,
            ]))).resolves.toBe(false);

            expect(mockLogger.warn).toHaveBeenCalledWith(
                '[AppEventService] Failed to watch scoped Power Curve eligibility',
                expect.any(Error),
            );
        });
    });

    it('should preserve saved tool comparison metadata when deserializing event docs', () => {
        const importedEvent = createMockEvent({ name: 'Imported Event' });
        mocks.getEventFromJSON.mockReturnValueOnce(importedEvent);

        const eventDoc = createQueryDoc('comparison-event-1', {
            name: 'Stored Event',
            startDate: 1710000000000,
            mergeType: 'benchmark',
            toolSource: 'tools/compare',
            comparisonTitle: 'Device comparison',
            sourceFilesCount: 2,
            activitiesCount: 5,
            benchmarkReviewTags: ['firmware', 'gps'],
        });

        const event = (service as any).deserializeEventFromDoc(
            eventDoc,
            'Unknown Data Types in metadata test',
        ) as AppEventInterface;

        expect(event.getID()).toBe('comparison-event-1');
        expect(event.mergeType).toBe('benchmark');
        expect(event.toolSource).toBe('tools/compare');
        expect(event.comparisonTitle).toBe('Device comparison');
        expect(event.sourceFilesCount).toBe(2);
        expect(event.activitiesCount).toBe(5);
        expect(event.tags).toEqual(['firmware', 'gps']);
    });

    it('should preserve saved tool comparison metadata when cloning event details with activities', () => {
        const event = createMockEvent({ name: 'Imported Event' }) as unknown as AppEventInterface;
        event.mergeType = 'benchmark';
        event.toolSource = 'tools/compare';
        event.comparisonTitle = 'Device comparison';
        event.sourceFilesCount = 2;
        event.activitiesCount = 5;
        event.tags = ['firmware', 'gps'];
        event.hasBenchmark = false;
        event.benchmarkDevices = ['garmin forerunner 265'];
        event.benchmarkLatestAt = new Date('2026-01-01T00:00:00.000Z');
        const activity = { getID: () => 'activity-1' } as any;

        const clonedEvent = (service as any).cloneEventWithActivities(event, [activity]) as AppEventInterface;

        expect(clonedEvent).not.toBe(event);
        expect(clonedEvent.mergeType).toBe('benchmark');
        expect(clonedEvent.toolSource).toBe('tools/compare');
        expect(clonedEvent.comparisonTitle).toBe('Device comparison');
        expect(clonedEvent.sourceFilesCount).toBe(2);
        expect(clonedEvent.activitiesCount).toBe(5);
        expect(clonedEvent.tags).toEqual(['firmware', 'gps']);
        expect(clonedEvent.tags).not.toBe(event.tags);
        expect(clonedEvent.hasBenchmark).toBe(false);
        expect(clonedEvent.benchmarkDevices).toEqual(['garmin forerunner 265']);
        expect(clonedEvent.benchmarkDevices).not.toBe(event.benchmarkDevices);
        expect(clonedEvent.benchmarkLatestAt?.toISOString()).toBe(event.benchmarkLatestAt?.toISOString());
        expect(clonedEvent.benchmarkLatestAt).not.toBe(event.benchmarkLatestAt);
    });

    it('includes shared tags in the event-details live fingerprint', () => {
        const previous = createMockEvent({ name: 'Run' }) as unknown as AppEventInterface;
        previous.tags = ['Race'];
        const current = createMockEvent({ name: 'Run' }) as unknown as AppEventInterface;
        current.tags = ['Recovery'];

        expect((service as any).buildEventDetailsFingerprint(previous))
            .not.toBe((service as any).buildEventDetailsFingerprint(current));
    });

    it('seeds lazy summaries independently of complete events and preserves QS metadata', async () => {
        const user = { uid: 'summary-owner' } as any;

        const eventDoc = createQueryDoc('summary-id', { name: 'Run', startDate: 1710000000000,
            endDate: 1710001000000, stats: { Distance: 0, 'Activity Types': ['Running'], 'Vendor Metric': 42 },
            tags: ['Easy'], originalFiles: [{ path: 'source.fit' }], mergeType: 'multi', });

        (getDocs as Mock).mockResolvedValue({ docs: [eventDoc], size: 1, metadata: { fromCache: false } });
        (onSnapshot as Mock).mockImplementation((_query, _options, next) => {
            next(createQuerySnapshot([eventDoc], [{ type: 'added', doc: eventDoc, oldIndex: -1, newIndex: 0 }]));

            return vi.fn();
        });
        const once = await firstValueFrom(service.getEventSummariesOnceByWithMeta(user, [], 'startDate', false, 0, { seedLiveQuery: true }));
        const live = await firstValueFrom(service.getEventSummariesBy(user, [], 'startDate', false, 0));
        expect(live[0]).toBe(once.events[0]);
        expect(live[0].getID()).toBe('summary-id');
        expect(live[0].tags).toEqual(['Easy']);
        expect(live[0].originalFiles).toEqual([{ path: 'source.fit' }]);
        expect(live[0].getDistance()?.getValue()).toBe(0);
        expect(live[0].getSourceSnapshot?.().stats['Vendor Metric']).toBe(42);
        expect('toJSON' in live[0]).toBe(false);
        expect(mocks.getEventFromJSON).not.toHaveBeenCalled();
        const full = await firstValueFrom(service.getEventsBy(user, [], 'startDate', false, 0));
        expect(mocks.getEventFromJSON).toHaveBeenCalledTimes(1);
        expect(full[0]).not.toBe(live[0]);
    });

    it.each([[true, false, 'cache'], [false, true, 'cache'], [false, false, 'server']] as const)(
        'requires confirmed activity snapshots (fromCache=%s, pendingWrites=%s)', async (fromCache, hasPendingWrites, source) => {
            (getDocs as Mock).mockResolvedValue({ docs: [], size: 0, metadata: { fromCache, hasPendingWrites } });
            await expect(firstValueFrom(service.getEventSummariesOnceByWithMeta({ uid: 'owner' }, [], 'startDate', false, 0,
                { confirmFreshness: true }))).resolves.toEqual({ events: [], source });
        },
    );

    it.each(['file', 'provenance'])('includes source-only %s changes omitted by Sports Lib JSON in live fingerprints', change => {
        const sourceIdentity = { version: 1, activityId: 'stable', startMs: 0, endMs: 1000, importedType: 'Running' };

        const event = (updated: boolean) => ({
            getID: () => 'event', toJSON: () => ({ name: 'Same summary' }),
            originalFile: { path: 'original.fit', generation: updated && change === 'file' ? '2' : '1' },
            getActivities: () => [{ getID: () => 'stable', toJSON: () => ({ type: 'Walking' }),
                sourceIdentity: { ...sourceIdentity, importedType: updated && change === 'provenance' ? 'Cycling' : 'Running' } }],
        });

        expect((service as any).buildEventDetailsFingerprint(event(false)))
            .not.toBe((service as any).buildEventDetailsFingerprint(event(true)));
    });

    it('should reuse one-shot event parsing for an identical initial live snapshot', async () => {
        const user = { uid: 'user-seeded' } as any;

        const eventDoc = createQueryDoc('event-1', {
            name: 'Seeded Event',
            startDate: 1710000000000,
        });

        vi.mocked(collection, { partial: true }).mockReturnValue({});
        vi.mocked(query, { partial: true }).mockReturnValue({});
        (getDocs as Mock).mockResolvedValue({
            docs: [eventDoc],
            size: 1,
            metadata: {
                fromCache: false,
                hasPendingWrites: false,
            },
        });
        vi.mocked(onSnapshot).mockImplementation((_queryRef, _options, next) => {
            next(createQuerySnapshot(
                [eventDoc],
                [{ type: 'added', doc: eventDoc, oldIndex: -1, newIndex: 0 }]
            ) as any);

            return vi.fn();
        });
        mocks.getEventFromJSON.mockImplementation((json: Record<string, unknown>) => createMockEvent(json));

        const onceResult = await firstValueFrom(service.getEventsOnceByWithMeta(user, [], 'startDate', false, 0, {
            seedLiveQuery: true,
        }));

        const liveEvents = await firstValueFrom(service.getEventsBy(user, [], 'startDate', false, 0));

        expect(mocks.getEventFromJSON).toHaveBeenCalledTimes(1);
        expect(liveEvents[0]).toBe(onceResult.events[0]);
        expect(mockLogger.log).toHaveBeenCalledWith(
            '[perf] app_event_service_get_events_deserialize',
            expect.objectContaining({
                changedDocs: 0,
                reusedSeedDocs: 1,
                userID: user.uid,
            }),
        );
    });

    it('should deserialize only changed docs when a seeded live snapshot differs', async () => {
        const user = { uid: 'user-partial-seed' } as any;

        const firstDoc = createQueryDoc('event-1', {
            name: 'First Event',
            startDate: 1710000000000,
        });

        const secondDoc = createQueryDoc('event-2', {
            name: 'Second Event',
            startDate: 1710003600000,
        });

        const updatedSecondDoc = createQueryDoc('event-2', {
            name: 'Second Event Updated',
            startDate: 1710003600000,
        });

        vi.mocked(collection, { partial: true }).mockReturnValue({});
        vi.mocked(query, { partial: true }).mockReturnValue({});
        (getDocs as Mock).mockResolvedValue({
            docs: [firstDoc, secondDoc],
            size: 2,
            metadata: {
                fromCache: false,
                hasPendingWrites: false,
            },
        });
        vi.mocked(onSnapshot).mockImplementation((_queryRef, _options, next) => {
            next(createQuerySnapshot(
                [firstDoc, updatedSecondDoc],
                [
                    { type: 'added', doc: firstDoc, oldIndex: -1, newIndex: 0 },
                    { type: 'added', doc: updatedSecondDoc, oldIndex: -1, newIndex: 1 },
                ]
            ) as any);

            return vi.fn();
        });
        mocks.getEventFromJSON.mockImplementation((json: Record<string, unknown>) => createMockEvent(json));

        const onceResult = await firstValueFrom(service.getEventsOnceByWithMeta(user, [], 'startDate', false, 0, {
            seedLiveQuery: true,
        }));

        const liveEvents = await firstValueFrom(service.getEventsBy(user, [], 'startDate', false, 0));

        expect(mocks.getEventFromJSON).toHaveBeenCalledTimes(3);
        expect(liveEvents[0]).toBe(onceResult.events[0]);
        expect(liveEvents[1]).not.toBe(onceResult.events[1]);
        expect((liveEvents[1] as any).name).toBe('Second Event Updated');
        expect(mockLogger.log).toHaveBeenCalledWith(
            '[perf] app_event_service_get_events_deserialize',
            expect.objectContaining({
                changedDocs: 1,
                reusedSeedDocs: 1,
                userID: user.uid,
            }),
        );
    });

    it('should not seed a later live query unless explicitly requested', async () => {
        const user = { uid: 'user-unseeded' } as any;

        const eventDoc = createQueryDoc('event-1', {
            name: 'Unseeded Event',
            startDate: 1710000000000,
        });

        vi.mocked(collection, { partial: true }).mockReturnValue({});
        vi.mocked(query, { partial: true }).mockReturnValue({});
        (getDocs as Mock).mockResolvedValue({
            docs: [eventDoc],
            size: 1,
            metadata: {
                fromCache: false,
                hasPendingWrites: false,
            },
        });
        vi.mocked(onSnapshot).mockImplementation((_queryRef, _options, next) => {
            next(createQuerySnapshot(
                [eventDoc],
                [{ type: 'added', doc: eventDoc, oldIndex: -1, newIndex: 0 }]
            ) as any);

            return vi.fn();
        });
        mocks.getEventFromJSON.mockImplementation((json: Record<string, unknown>) => createMockEvent(json));

        const onceResult = await firstValueFrom(service.getEventsOnceByWithMeta(user, [], 'startDate', false, 0));
        const liveEvents = await firstValueFrom(service.getEventsBy(user, [], 'startDate', false, 0));

        expect(mocks.getEventFromJSON).toHaveBeenCalledTimes(2);
        expect(liveEvents[0]).not.toBe(onceResult.events[0]);
        expect(mockLogger.log).toHaveBeenCalledWith(
            '[perf] app_event_service_get_events_deserialize',
            expect.objectContaining({
                changedDocs: 1,
                reusedSeedDocs: 0,
                userID: user.uid,
            }),
        );
    });

    it('should expire unused live-query seeds automatically', async () => {
        vi.useFakeTimers();

        try {
            const user = { uid: 'user-expiring-seed' } as any;

            const eventDoc = createQueryDoc('event-1', {
                name: 'Expiring Event',
                startDate: 1710000000000,
            });

            vi.mocked(collection, { partial: true }).mockReturnValue({});
            vi.mocked(query, { partial: true }).mockReturnValue({});
            (getDocs as Mock).mockResolvedValue({
                docs: [eventDoc],
                size: 1,
                metadata: {
                    fromCache: false,
                    hasPendingWrites: false,
                },
            });
            mocks.getEventFromJSON.mockImplementation((json: Record<string, unknown>) => createMockEvent(json));

            await firstValueFrom(service.getEventsOnceByWithMeta(user, [], 'startDate', false, 0, {
                seedLiveQuery: true,
            }));

            expect((service as any).eventQuerySeeds.size).toBe(1);

            vi.advanceTimersByTime((AppEventService as any).EVENT_QUERY_SEED_TTL_MS);

            expect((service as any).eventQuerySeeds.size).toBe(0);
            expect((service as any).eventQuerySeedCleanupTimers.size).toBe(0);
        } finally {
            vi.useRealTimers();
        }
    });

    it('should apply sequential reorder docChanges into the final Firestore order', () => {
        const user = { uid: 'user-reordered-live' } as any;

        const firstDoc = createQueryDoc('event-a', {
            name: 'Event A',
            startDate: 1710000000000,
        });

        const secondDoc = createQueryDoc('event-b', {
            name: 'Event B',
            startDate: 1710003600000,
        });

        const thirdDoc = createQueryDoc('event-c', {
            name: 'Event C',
            startDate: 1710007200000,
        });

        const reorderedFirstDoc = createQueryDoc('event-a', {
            name: 'Event A moved',
            startDate: 1710005400000,
        });

        const reorderedSecondDoc = createQueryDoc('event-b', {
            name: 'Event B moved',
            startDate: 1710001800000,
        });

        vi.mocked(collection, { partial: true }).mockReturnValue({});
        vi.mocked(query, { partial: true }).mockReturnValue({});
        vi.mocked(onSnapshot).mockImplementation((_queryRef, _options, next) => {
            next(createQuerySnapshot(
                [firstDoc, secondDoc, thirdDoc],
                [
                    { type: 'added', doc: firstDoc, oldIndex: -1, newIndex: 0 },
                    { type: 'added', doc: secondDoc, oldIndex: -1, newIndex: 1 },
                    { type: 'added', doc: thirdDoc, oldIndex: -1, newIndex: 2 },
                ]
            ) as any);
            next(createQuerySnapshot(
                [reorderedSecondDoc, reorderedFirstDoc, thirdDoc],
                [
                    { type: 'modified', doc: reorderedFirstDoc, oldIndex: 0, newIndex: 1 },
                    { type: 'modified', doc: reorderedSecondDoc, oldIndex: 0, newIndex: 0 },
                ]
            ) as any);

            return vi.fn();
        });
        mocks.getEventFromJSON.mockImplementation((json: Record<string, unknown>) => createMockEvent(json));

        const emissions: any[][] = [];

        const subscription = service.getEventsBy(user, [], 'startDate', false, 0)
            .subscribe(events => emissions.push(events));

        expect(emissions).toHaveLength(2);
        expect(emissions[1].map(event => event.getID())).toEqual(['event-b', 'event-a', 'event-c']);
        expect((emissions[1][0] as any).name).toBe('Event B moved');
        expect((emissions[1][1] as any).name).toBe('Event A moved');

        subscription.unsubscribe();
    });

    it('waits for server event and child reads instead of taking an incomplete cached model', async () => {
        const cached = { name: 'Cached', startDate: new Date(1000) };
        vi.mocked(docData).mockReturnValue(of(cached));
        vi.mocked(collectionData).mockReturnValue(of([]));
        const eventRef = { kind: 'event' }, activitiesRef = { kind: 'activities' };
        (doc as Mock).mockReturnValueOnce(eventRef);
        (query as Mock).mockReturnValueOnce(activitiesRef);
        vi.mocked(getDocFromServer, { partial: true }).mockResolvedValue({ data: () => ({ ...cached, name: 'Server' }) });
        let finishChildren!: (snapshot: unknown) => void;
        vi.mocked(getDocsFromServer).mockReturnValue(new Promise(resolve => { finishChildren = resolve; }));
        mocks.getEventFromJSON.mockImplementation(json => {
            const event = createMockEvent(json);
            let activities: any[] = [];
            event.addActivities.mockImplementation(children => { activities = children; });
            event.getActivities = () => activities;

            return event;
        });
        mocks.getActivityFromJSON.mockImplementation(json => createMockEvent(json));
        let settled = false;

        const result = firstValueFrom(service.getEventAndActivitiesOnce({ uid: 'owner' } as any, 'event-id'))
            .then(event => { settled = true;

                return event; });

        await Promise.resolve();
        expect(settled).toBe(false);
        expect(doc).toHaveBeenCalledWith(expect.anything(), 'users', 'owner', 'events', 'event-id');
        expect(collection).toHaveBeenCalledWith(expect.anything(), 'users', 'owner', 'activities');
        expect(where).toHaveBeenCalledWith('eventID', '==', 'event-id');
        expect(getDocFromServer).toHaveBeenCalledExactlyOnceWith(eventRef);
        expect(getDocsFromServer).toHaveBeenCalledExactlyOnceWith(activitiesRef);
        finishChildren({ docs: [createQueryDoc('server-leg', {})] });
        const event = await result;
        expect(event?.name).toBe('Server');
        expect(event?.getActivities().map(activity => activity.getID())).toEqual(['server-leg']);
        expect(docData).not.toHaveBeenCalled();
        expect(collectionData).not.toHaveBeenCalled();
    });

    it.each(['event', 'activities'])('propagates a failed server %s read without using cached action data', async failedRead => {
        const error = new Error('Server unavailable');
        vi.mocked(getDocFromServer, { partial: true }).mockResolvedValue({ data: () => ({ name: 'Server' }) });
        vi.mocked(getDocsFromServer, { partial: true }).mockResolvedValue({ docs: [] });
        const failed = failedRead === 'event' ? getDocFromServer : getDocsFromServer;
        (failed as Mock).mockRejectedValueOnce(error);
        await expect(firstValueFrom(service.getEventAndActivitiesOnce({ uid: 'owner' } as any, 'event-id'))).rejects.toBe(error);
        expect(docData).not.toHaveBeenCalled();
        expect(collectionData).not.toHaveBeenCalled();
    });

    it('returns null when the server confirms that an action event was deleted', async () => {
        vi.mocked(getDocFromServer, { partial: true }).mockResolvedValue({ data: () => undefined });
        vi.mocked(getDocsFromServer, { partial: true }).mockResolvedValue({ docs: [] });
        expect(await firstValueFrom(service.getEventAndActivitiesOnce({ uid: 'owner' } as any, 'deleted'))).toBeNull();
    });

    it('does not emit a non-public Activity from a live share read, even for an authorized owner', async () => {
        const eventRef = { kind: 'event' };
        (doc as Mock).mockReturnValueOnce(eventRef);
        vi.mocked(docData).mockReturnValue(of({ name: 'Revoked Activity', privacy: 'private' }));
        vi.mocked(collectionData).mockReturnValue(of([]));
        const event = await firstValueFrom(service.getEventDetailsLive({ uid: 'owner' } as User, 'share', { requirePublic: true }));
        expect(event).toBeNull();
        expect(docData).toHaveBeenCalledExactlyOnceWith(eventRef, expect.objectContaining({ waitForServer: true }));
        expect(mocks.getEventFromJSON).not.toHaveBeenCalled();
    });

    it('does not hydrate a cached public Activity while the server is deciding access', async () => {
        const server = new Subject<unknown>();
        vi.mocked(docData).mockImplementation((_ref, options) => options?.waitForServer
            ? server : of({ name: 'Cached share', privacy: 'public' }));
        vi.mocked(collectionData).mockReturnValue(of([]));
        const hydrate = vi.spyOn(service, 'attachStreamsToEventWithActivities').mockReturnValue(throwError(() => new Error('Unexpected hydration')));
        const owner = { uid: 'owner' } as User;
        const result = firstValueFrom(service.getEventActivitiesAndSomeStreams(owner, 'public-event', [], { requirePublic: true }));

        expect(docData).toHaveBeenCalledOnce();
        expect(hydrate).not.toHaveBeenCalled();
        server.error({ code: 'permission-denied' });
        await expect(result).resolves.toBeNull();
        expect(hydrate).not.toHaveBeenCalled();
    });

    it('does not deliver source data if the active server watch sees revocation during hydration', async () => {
        const shared = { name: 'Public Activity', privacy: 'public' };
        const snapshots = new Subject<unknown>();
        vi.mocked(docData).mockReturnValue(snapshots);
        vi.mocked(collectionData).mockReturnValue(of([]));

        const source = new Subject<EventInterface>();
        const hydrate = vi.spyOn(service, 'attachStreamsToEventWithActivities').mockReturnValue(source);
        const result = firstValueFrom(service.getEventActivitiesAndSomeStreams({ uid: 'owner' } as User, 'share', [], { requirePublic: true }));
        snapshots.next(shared);
        await vi.waitFor(() => expect(hydrate).toHaveBeenCalledOnce());
        snapshots.next({ ...shared, privacy: 'private' });
        source.next(createMockEvent(shared) as unknown as EventInterface);
        expect(await result).toBeNull();
    });

    it.each(['public', 'private', undefined])('hydrates a share only if the server still marks it public (%s)', async privacy => {
        const data = { name: 'Event', startDate: new Date(1000), privacy };
        vi.mocked(docData).mockReturnValue(of(data));
        vi.mocked(collectionData).mockReturnValue(of([]));
        const event = createMockEvent(data) as unknown as EventInterface;
        const hydrate = vi.spyOn(service, 'attachStreamsToEventWithActivities').mockReturnValue(of(event));
        const result = await firstValueFrom(service.getEventActivitiesAndSomeStreams({ uid: 'owner' } as User, 'share', [], { requirePublic: true }));
        expect(result).toBe(privacy === 'public' ? event : null);
        expect(hydrate).toHaveBeenCalledTimes(privacy === 'public' ? 1 : 0);
    });

    it('should get event and activities correctly', async () => {
        const userId = 'user1';
        const eventId = 'event1';
        const user = { uid: userId } as any;

        const mockEventData = { id: eventId, name: 'Test Event' };
        const mockActivityData = { id: 'act1', type: 'Run' };

        vi.mocked(doc, { partial: true }).mockReturnValue({}); // eventDoc
        vi.mocked(docData).mockReturnValue(of(mockEventData));
        vi.mocked(collection, { partial: true }).mockReturnValue({}); // activitiesCollection
        vi.mocked(collectionData).mockReturnValue(of([mockActivityData]));

        const result = await service.getEventAndActivities(user, eventId).toPromise();

        expect(doc).toHaveBeenCalledWith(expect.anything(), 'users', userId, 'events', eventId);
        expect(docData).toHaveBeenCalled();
        expect(collection).toHaveBeenCalledWith(expect.anything(), 'users', userId, 'activities');
        expect(collectionData).toHaveBeenCalled();

        expect(mockLogger.error).not.toHaveBeenCalled();
        expect(result).toBeTruthy();
        expect(result!.getID()).toBe('event1');
    });

    it.each([
        { value: undefined, expected: 1000 },
        { value: null, expected: 1000 },
        { value: 'invalid-date', expected: 1000 },
        { value: 0, expected: 0 },
        { value: 2000, expected: 2000 },
        { value: '2026-10-23T00:00:00Z', expected: Date.parse('2026-10-23T00:00:00Z') },
        { value: { seconds: 3, nanoseconds: 500000000 }, expected: 3500 },
        { value: { seconds: 3 }, expected: 3000 },
        { value: { seconds: 3, nanoseconds: null }, expected: 3000 },
        { value: { toDate: () => new Date(4000) }, expected: 4000 },
    ])('loads full action models with legacy file date $value without mutating snapshots', async ({ value, expected }) => {
        const sourceFile = Object.freeze({ path: 'source.fit', startDate: value });
        const source = { name: 'Run', startDate: new Date(1000), originalFiles: [sourceFile] };
        mocks.getEventFromJSON.mockImplementation(json => createMockEvent(json));
        mockFileService.toDate.mockImplementation(AppFileService.prototype.toDate);
        vi.mocked(docData).mockReturnValue(of(source));
        vi.mocked(collectionData).mockReturnValue(of([]));

        const event = await firstValueFrom(service.getEventAndActivities({ uid: 'owner' } as any, 'event-id'));

        expect(event?.getID()).toBe('event-id');
        expect(event?.originalFiles?.[0].path).toBe('source.fit');
        expect(event?.originalFiles?.[0].startDate).toEqual(new Date(expected));
        expect(event?.originalFiles?.[0]).not.toBe(sourceFile);
        expect(sourceFile.startDate).toBe(value);
        expect(mockLogger.error).not.toHaveBeenCalled();
    });

    it('should emit live event details updates when event metadata changes', async () => {
        const userId = 'user1';
        const eventId = 'event1';
        const user = { uid: userId } as any;

        const firstSnapshot = { id: eventId, name: 'Initial Name' };
        const secondSnapshot = { id: eventId, name: 'Updated Name' };
        const mockActivityData = { id: 'act1', eventID: eventId, type: 'Run' };
        const eventSnapshots$ = new Subject<any>();
        const emissions: any[] = [];

        vi.mocked(doc, { partial: true }).mockReturnValue({});
        vi.mocked(collection, { partial: true }).mockReturnValue({});
        vi.mocked(docData).mockReturnValue(eventSnapshots$.asObservable());
        vi.mocked(collectionData).mockReturnValue(of([mockActivityData]));
        mocks.sanitize.mockImplementation((json: any) => ({ sanitizedJson: json, unknownTypes: [], issues: [] }));
        mocks.getEventFromJSON.mockImplementation((json: any) => {
            const event: any = {
                name: json.name,
                activities: [],
                setID: vi.fn().mockReturnThis(),
                clearActivities: vi.fn(() => {
                    event.activities = [];
                }),
                addActivities: vi.fn((activities: any[]) => {
                    event.activities = activities;
                }),
                getActivities: vi.fn(() => event.activities),
                getID: vi.fn(() => eventId),
                getStat: vi.fn().mockReturnValue(undefined),
            };

            return event;
        });

        const subscription = service.getEventDetailsLive(user, eventId).subscribe((event) => {
            emissions.push(event);
        });

        eventSnapshots$.next(firstSnapshot);
        eventSnapshots$.next(secondSnapshot);
        await Promise.resolve();
        subscription.unsubscribe();

        expect(emissions).toHaveLength(2);
        expect((emissions[0] as any).name).toBe('Initial Name');
        expect((emissions[1] as any).name).toBe('Updated Name');
    });

    it('should suppress duplicate live event-detail emissions for unchanged snapshots', async () => {
        const userId = 'user1';
        const eventId = 'event1';
        const user = { uid: userId } as any;

        const snapshot = { id: eventId, name: 'Same Name' };
        const mockActivityData = { id: 'act1', eventID: eventId, type: 'Run' };
        const eventSnapshots$ = new Subject<any>();
        const emissions: any[] = [];

        vi.mocked(doc, { partial: true }).mockReturnValue({});
        vi.mocked(collection, { partial: true }).mockReturnValue({});
        vi.mocked(docData).mockReturnValue(eventSnapshots$.asObservable());
        vi.mocked(collectionData).mockReturnValue(of([mockActivityData]));
        mocks.sanitize.mockImplementation((json: any) => ({ sanitizedJson: json, unknownTypes: [], issues: [] }));
        mocks.getEventFromJSON.mockImplementation((json: any) => {
            const event: any = {
                name: json.name,
                activities: [],
                setID: vi.fn().mockReturnThis(),
                clearActivities: vi.fn(() => {
                    event.activities = [];
                }),
                addActivities: vi.fn((activities: any[]) => {
                    event.activities = activities;
                }),
                getActivities: vi.fn(() => event.activities),
                getID: vi.fn(() => eventId),
                getStat: vi.fn().mockReturnValue(undefined),
            };

            return event;
        });

        const subscription = service.getEventDetailsLive(user, eventId).subscribe((event) => {
            emissions.push(event);
        });

        eventSnapshots$.next(snapshot);
        eventSnapshots$.next(snapshot);
        await Promise.resolve();
        subscription.unsubscribe();

        expect(emissions).toHaveLength(1);
        expect((emissions[0] as any).name).toBe('Same Name');
    });

    it('should warn and send to Sentry when sanitizer reports malformed activity issues', async () => {
        const userId = 'user1';
        const eventId = 'event1';
        const user = { uid: userId } as any;
        const activityId = 'activity-1';

        const mockActivityData = {
            id: activityId,
            eventID: eventId,
            stats: {},
            laps: [],
            streams: [],
            intensityZones: [],
            events: [{ type: 'Jump Event', data: null }]
        };

        const issues = [{
            kind: 'malformed_event_payload',
            location: 'events',
            path: 'events[0].Jump Event',
            type: 'Jump Event',
            reason: 'Removed event with malformed payload'
        }];

        vi.mocked(collection, { partial: true }).mockReturnValue({});
        vi.mocked(collectionData).mockReturnValue(of([mockActivityData]));
        mocks.sanitize.mockReturnValue({
            sanitizedJson: { ...mockActivityData, events: [] },
            unknownTypes: [],
            issues
        });

        const activities = await firstValueFrom(service.getActivities(user, eventId));

        expect(activities.length).toBe(1);
        expect(mockLogger.warn).toHaveBeenCalledWith(
            '[AppEventService] Sanitized malformed activity data',
            expect.objectContaining({
                eventID: eventId,
                activityID: activityId,
                issues
            })
        );
        expect(mockLogger.captureException).toHaveBeenCalledWith(
            expect.any(Error),
            expect.objectContaining({
                extra: expect.objectContaining({
                    eventID: eventId,
                    activityID: activityId,
                    issues
                })
            })
        );
    });

    it('should pass Firestore swim length rows through to the JSON importer', async () => {
        const userId = 'user1';
        const eventId = 'event1';
        const user = { uid: userId } as any;
        const activityId = 'activity-1';

        const rawSwimLength = {
            index: 1,
            lapIndex: 1,
            startDate: 1778945229000,
            endDate: 1778945254000,
            type: 'active',
            stroke: 'freestyle',
            strokes: 8,
            elapsedTime: 25,
            timerTime: 25,
            distance: 25,
            poolLength: 25,
            avgSpeed: 1,
            avgCadence: 20,
            avgHeartRate: 140,
            maxHeartRate: 150,
            swolf: 39,
            calories: 4,
        };

        const importedActivity = {
            setID: vi.fn().mockReturnThis(),
            toJSON: vi.fn().mockReturnValue({}),
        };

        const mockActivityData = {
            id: activityId,
            eventID: eventId,
            stats: {},
            laps: [],
            streams: [],
            intensityZones: [],
            events: [],
            swimLengths: [rawSwimLength],
        };

        vi.mocked(collection, { partial: true }).mockReturnValue({});
        vi.mocked(collectionData).mockReturnValue(of([mockActivityData]));
        mocks.getActivityFromJSON.mockReturnValue(importedActivity);

        const activities = await firstValueFrom(service.getActivities(user, eventId));

        expect(activities).toHaveLength(1);
        expect(mocks.getActivityFromJSON).toHaveBeenCalledWith(expect.objectContaining({
            swimLengths: [rawSwimLength],
        }));
    });

    it('should get activities once by event without subscribing to live updates', async () => {
        const userId = 'user1';
        const eventId = 'event-once-1';
        const user = { uid: userId } as any;
        const activityId = 'activity-once-1';

        const mockActivityData = {
            id: activityId,
            eventID: eventId,
            stats: {},
            laps: [],
            streams: [],
            intensityZones: [],
            events: []
        };

        vi.mocked(collection, { partial: true }).mockReturnValue({});
        vi.mocked(query, { partial: true }).mockReturnValue({});
        (getDocs as Mock).mockResolvedValue({
            docs: [
                {
                    id: activityId,
                    data: () => mockActivityData,
                }
            ],
            size: 1,
            metadata: {
                fromCache: false,
                hasPendingWrites: false,
            },
        });

        const activities = await firstValueFrom(service.getActivitiesOnceByEvent(user, eventId));

        expect(getDocs).toHaveBeenCalledTimes(1);
        expect(collectionData).not.toHaveBeenCalled();
        expect(activities.length).toBe(1);
        expect(mocks.getActivityFromJSON).toHaveBeenCalledTimes(1);
        expect(mockLogger.info).toHaveBeenCalledWith(
            '[perf] app_event_service_get_activities_once_get_docs',
            expect.objectContaining({
                snapshots: 1,
                userID: userId,
                eventID: eventId,
            }),
        );
    });

    it('should return cached one-shot activities when preferCache is enabled and cache has data', async () => {
        const userId = 'user1';
        const eventId = 'event-cached';
        const user = { uid: userId } as any;
        const activityId = 'activity-cache-1';
        const mockActivityData = { id: activityId, eventID: eventId, type: 'Run' };

        vi.mocked(collection, { partial: true }).mockReturnValue({});
        vi.mocked(query, { partial: true }).mockReturnValue({});
        (getDocsFromCache as Mock).mockResolvedValue({
            docs: [
                {
                    id: activityId,
                    data: () => mockActivityData,
                }
            ],
            size: 1,
            metadata: {
                fromCache: true,
                hasPendingWrites: false,
            },
        });

        const activities = await firstValueFrom(service.getActivitiesOnceByEventWithOptions(user, eventId, {
            preferCache: true,
            warmServer: false,
        }));

        expect(getDocsFromCache).toHaveBeenCalledTimes(1);
        expect(getDocs).not.toHaveBeenCalled();
        expect(activities.length).toBe(1);
        expect(mockLogger.info).toHaveBeenCalledWith(
            '[perf] app_event_service_get_activities_once_cache_first_hit',
            expect.objectContaining({
                snapshots: 1,
                fromCache: true,
                userID: userId,
                eventID: eventId,
            }),
        );
    });

    it('should fall back to server one-shot activities when preferCache is enabled but cache is empty', async () => {
        const userId = 'user1';
        const eventId = 'event-cache-fallback';
        const user = { uid: userId } as any;
        const activityId = 'activity-server-1';
        const mockActivityData = { id: activityId, eventID: eventId, type: 'Ride' };

        vi.mocked(collection, { partial: true }).mockReturnValue({});
        vi.mocked(query, { partial: true }).mockReturnValue({});
        (getDocsFromCache as Mock).mockResolvedValue({
            docs: [],
            size: 0,
            metadata: {
                fromCache: true,
                hasPendingWrites: false,
            },
        });
        (getDocs as Mock).mockResolvedValue({
            docs: [
                {
                    id: activityId,
                    data: () => mockActivityData,
                }
            ],
            size: 1,
            metadata: {
                fromCache: false,
                hasPendingWrites: false,
            },
        });

        const activities = await firstValueFrom(service.getActivitiesOnceByEventWithOptions(user, eventId, {
            preferCache: true,
            warmServer: false,
        }));

        expect(getDocsFromCache).toHaveBeenCalledTimes(1);
        expect(getDocs).toHaveBeenCalledTimes(1);
        expect(activities.length).toBe(1);
        expect(mockLogger.info).toHaveBeenCalledWith(
            '[perf] app_event_service_get_activities_once_cache_first_fallback',
            expect.objectContaining({
                reason: 'empty_cache',
                userID: userId,
                eventID: eventId,
            }),
        );
    });

    it('should batch one-shot activities by event ID and preserve empty event groups', async () => {
        const userId = 'user1';
        const user = { uid: userId } as any;
        const firstActivityData = { id: 'activity-1', eventID: 'event-1', type: 'Run' };
        const secondActivityData = { id: 'activity-2', eventID: 'event-2', type: 'Ride' };

        const makeParsedActivity = () => ({
            id: '',
            setID(id: string) {
                this.id = id;

                return this;
            },
            getID() {
                return this.id;
            },
        });

        const parsedActivitiesByType = new Map<string, any>([
            ['Run', makeParsedActivity()],
            ['Ride', makeParsedActivity()],
        ]);

        (collection as Mock).mockReturnValue('activities-ref');
        (where as Mock).mockImplementation((field: string, op: string, value: unknown) => ({ field, op, value }));
        (query as Mock).mockReturnValue('activities-query');
        (getDocs as Mock).mockResolvedValue({
            docs: [
                {
                    id: 'activity-1',
                    data: () => firstActivityData,
                },
                {
                    id: 'activity-2',
                    data: () => secondActivityData,
                },
            ],
            size: 2,
            metadata: {
                fromCache: false,
                hasPendingWrites: false,
            },
        });
        mocks.getActivityFromJSON.mockImplementation((json: Record<string, unknown>) =>
            parsedActivitiesByType.get(`${json.type}`) || { getID: () => `${json.id}` }
        );

        const activitiesByEvent = await firstValueFrom(service.getActivitiesOnceByEventsWithOptions(
            user,
            ['event-1', 'event-2', 'event-empty', 'event-1'],
            { preferCache: false },
        ));

        expect(query).toHaveBeenCalledWith(
            'activities-ref',
            { field: 'eventID', op: 'in', value: ['event-1', 'event-2', 'event-empty'] },
        );
        expect(getDocs).toHaveBeenCalledTimes(1);
        expect(activitiesByEvent.get('event-1')?.map(activity => activity.getID())).toEqual(['activity-1']);
        expect(activitiesByEvent.get('event-2')?.map(activity => activity.getID())).toEqual(['activity-2']);
        expect(activitiesByEvent.get('event-empty')).toEqual([]);
        expect(mockLogger.info).toHaveBeenCalledWith(
            '[perf] app_event_service_get_activities_once_by_events_get_docs',
            expect.objectContaining({
                snapshots: 2,
                queryChunks: 1,
                eventCount: 3,
                userID: userId,
            }),
        );
    });

    it('should chunk batched one-shot activities by Firestore in-query limits', async () => {
        const userId = 'user1';
        const user = { uid: userId } as any;
        const requestedEventIDs = Array.from({ length: 35 }, (_value, index) => `event-${index + 1}`);
        mocks.getActivityFromJSON.mockImplementation((json: Record<string, unknown>) => ({
            id: '',
            setID(id: string) {
                this.id = id;

                return this;
            },
            getID() {
                return this.id;
            },
            eventID: json.eventID,
        }));

        (collection as Mock).mockReturnValue('activities-ref');
        (where as Mock).mockImplementation((field: string, op: string, value: unknown) => ({
            field,
            op,
            value,
        }));
        (query as Mock).mockImplementation((collectionRef: unknown, whereConstraint: unknown) => ({
            collectionRef,
            whereConstraint,
        }));
        (getDocs as Mock).mockImplementation(async (queryRef: any) => {
            const eventIDsForChunk = (queryRef.whereConstraint?.value || []) as string[];

            return {
                docs: eventIDsForChunk.map((eventID) => ({
                    id: `activity-${eventID}`,
                    data: () => ({
                        id: `activity-${eventID}`,
                        eventID,
                        type: 'Run',
                    }),
                })),
                size: eventIDsForChunk.length,
                metadata: {
                    fromCache: false,
                    hasPendingWrites: false,
                },
            };
        });

        const activitiesByEvent = await firstValueFrom(service.getActivitiesOnceByEventsWithOptions(
            user,
            requestedEventIDs,
            { preferCache: false },
        ));

        expect(getDocs).toHaveBeenCalledTimes(2);
        expect(where).toHaveBeenNthCalledWith(1, 'eventID', 'in', requestedEventIDs.slice(0, 30));
        expect(where).toHaveBeenNthCalledWith(2, 'eventID', 'in', requestedEventIDs.slice(30));
        expect(activitiesByEvent.get('event-1')?.map(activity => activity.getID())).toEqual(['activity-event-1']);
        expect(activitiesByEvent.get('event-35')?.map(activity => activity.getID())).toEqual(['activity-event-35']);
    });

    it('should fall back to server batched activities when cache covers only some requested events', async () => {
        const userId = 'user1';
        const user = { uid: userId } as any;
        const cachedActivityData = { id: 'activity-cache-1', eventID: 'event-1', type: 'Run' };
        const serverActivityData = { id: 'activity-server-2', eventID: 'event-2', type: 'Ride' };
        mocks.getActivityFromJSON.mockImplementation((json: Record<string, unknown>) => ({
            id: '',
            setID(id: string) {
                this.id = id;

                return this;
            },
            getID() {
                return this.id;
            },
            type: json.type,
        }));

        (collection as Mock).mockReturnValue('activities-ref');
        (where as Mock).mockImplementation((field: string, op: string, value: unknown) => ({ field, op, value }));
        (query as Mock).mockReturnValue('activities-query');
        (getDocsFromCache as Mock).mockResolvedValue({
            docs: [
                {
                    id: 'activity-cache-1',
                    data: () => cachedActivityData,
                },
            ],
            size: 1,
            metadata: {
                fromCache: true,
                hasPendingWrites: false,
            },
        });
        (getDocs as Mock).mockResolvedValue({
            docs: [
                {
                    id: 'activity-cache-1',
                    data: () => cachedActivityData,
                },
                {
                    id: 'activity-server-2',
                    data: () => serverActivityData,
                },
            ],
            size: 2,
            metadata: {
                fromCache: false,
                hasPendingWrites: false,
            },
        });

        const activitiesByEvent = await firstValueFrom(service.getActivitiesOnceByEventsWithOptions(
            user,
            ['event-1', 'event-2'],
            { preferCache: true, warmServer: false },
        ));

        expect(getDocsFromCache).toHaveBeenCalledTimes(1);
        expect(getDocs).toHaveBeenCalledTimes(1);
        expect(activitiesByEvent.get('event-1')?.map(activity => activity.getID())).toEqual(['activity-cache-1']);
        expect(activitiesByEvent.get('event-2')?.map(activity => activity.getID())).toEqual(['activity-server-2']);
        expect(mockLogger.info).toHaveBeenCalledWith(
            '[perf] app_event_service_get_activities_once_by_events_cache_first_fallback',
            expect.objectContaining({
                reason: 'partial_cache',
                eventCount: 2,
                userID: userId,
            }),
        );
    });

    it('should keep unknown-type reporting via captureMessage without captureException', async () => {
        const userId = 'user1';
        const eventId = 'event1';
        const user = { uid: userId } as any;
        const activityId = 'activity-2';

        const mockActivityData = {
            id: activityId,
            eventID: eventId,
            stats: { UnknownType: 10 },
            laps: [],
            streams: [],
            intensityZones: [],
            events: []
        };

        vi.mocked(collection, { partial: true }).mockReturnValue({});
        vi.mocked(collectionData).mockReturnValue(of([mockActivityData]));
        mocks.sanitize.mockReturnValue({
            sanitizedJson: { ...mockActivityData, stats: {} },
            unknownTypes: ['UnknownType'],
            issues: [{
                kind: 'unknown_data_type',
                location: 'stats',
                path: 'stats.UnknownType',
                type: 'UnknownType',
                reason: 'Removed unknown stat data type'
            }]
        });

        const activities = await firstValueFrom(service.getActivities(user, eventId));

        expect(activities.length).toBe(1);
        expect(mockLogger.captureMessage).toHaveBeenCalledWith(
            'Unknown Data Types in getActivities',
            expect.objectContaining({
                extra: expect.objectContaining({
                    eventID: eventId,
                    activityID: activityId,
                    types: ['UnknownType']
                })
            })
        );
        expect(mockLogger.captureException).not.toHaveBeenCalled();
    });

    it('should cap issue payload size and include Sentry fingerprint', async () => {
        const eventId = 'event-issues-cap';
        const activityId = 'activity-cap';
        const user = { uid: 'user1' } as any;

        const mockActivityData = {
            id: activityId,
            eventID: eventId,
            stats: {},
            laps: [],
            streams: [],
            intensityZones: [],
            events: []
        };

        const manyIssues = Array.from({ length: 25 }, (_, i) => ({
            kind: 'malformed_event_payload',
            location: 'events',
            path: `events[${i}].Jump Event`,
            type: 'Jump Event',
            reason: 'Removed event with malformed payload'
        }));

        vi.mocked(collection, { partial: true }).mockReturnValue({});
        vi.mocked(collectionData).mockReturnValue(of([mockActivityData]));
        mocks.sanitize.mockReturnValue({
            sanitizedJson: mockActivityData,
            unknownTypes: [],
            issues: manyIssues
        });

        await firstValueFrom(service.getActivities(user, eventId));

        expect(mockLogger.captureException).toHaveBeenCalledTimes(1);
        expect(mockLogger.captureException).toHaveBeenCalledWith(
            expect.any(Error),
            expect.objectContaining({
                fingerprint: expect.arrayContaining(['activity-sanitizer', eventId, activityId, 'malformed_event_payload']),
                extra: expect.objectContaining({
                    issueCount: 25,
                    issuesTruncated: 5,
                    issues: expect.any(Array)
                })
            })
        );

        const captureArgs = vi.mocked(mockLogger.captureException).mock.calls[0][1];
        expect(captureArgs.extra.issues.length).toBe(20);
    });

    it('should rate-limit Sentry malformed-data reports with same summary signature', async () => {
        const eventId = 'event-rate-limit';
        const activityId = 'activity-rate-limit';
        const user = { uid: 'user1' } as any;

        const mockActivityData = {
            id: activityId,
            eventID: eventId,
            stats: {},
            laps: [],
            streams: [],
            intensityZones: [],
            events: []
        };

        vi.mocked(collection, { partial: true }).mockReturnValue({});
        vi.mocked(collectionData).mockReturnValue(of([mockActivityData]));
        mocks.sanitize
            .mockReturnValueOnce({
                sanitizedJson: mockActivityData,
                unknownTypes: [],
                issues: [{
                    kind: 'malformed_event_payload',
                    location: 'events',
                    path: 'events[0].Jump Event',
                    type: 'Jump Event',
                    reason: 'Removed event with malformed payload'
                }]
            })
            .mockReturnValueOnce({
                sanitizedJson: mockActivityData,
                unknownTypes: [],
                issues: [{
                    kind: 'malformed_event_payload',
                    location: 'events',
                    path: 'events[1].Jump Event',
                    type: 'Jump Event',
                    reason: 'Removed event with malformed payload'
                }]
            });

        await firstValueFrom(service.getActivities(user, eventId));
        await firstValueFrom(service.getActivities(user, eventId));

        // Warn happens for new issue keys, but Sentry exception is deduped by summary signature TTL cache.
        expect(mockLogger.warn).toHaveBeenCalledTimes(2);
        expect(mockLogger.captureException).toHaveBeenCalledTimes(1);
    });

    it('should delete all event data', async () => {
        const userId = 'user1';
        const eventId = 'event1';
        const user = { uid: userId } as any;

        vi.mocked(doc, { partial: true }).mockReturnValue({});
        vi.mocked(deleteDoc).mockResolvedValue(undefined);

        const result = await service.deleteAllEventData(user, eventId);

        expect(doc).toHaveBeenCalledWith(expect.anything(), 'users', userId, 'events', eventId);
        expect(deleteDoc).toHaveBeenCalled();
        expect(result).toBe(true);
    });

    it('emits live metadata-only benchmark updates even when Sports Lib JSON and activities stay the same', async () => {
        const actual = await vi.importActual<typeof import('@sports-alliance/sports-lib')>('@sports-alliance/sports-lib');
        mocks.getEventFromJSON.mockImplementation(json => actual.EventImporterJSON.getEventFromJSON(json));
        const snapshots$ = new Subject<Record<string, unknown>>();
        vi.mocked(docData).mockReturnValue(snapshots$.asObservable());
        vi.mocked(collectionData).mockReturnValue(of([]));

        const base = { name: 'Comparison', startDate: Date.UTC(2026, 0, 1), endDate: Date.UTC(2026, 0, 1) + 1000,
            srcFileType: actual.FileType.FIT, privacy: actual.Privacy.Private, stats: {}, activities: [] };

        const report = { referenceId: 'ref', testId: 'test', timestamp: new Date(0), metrics: { gnss: null, streamMetrics: {} } };
        const emissions: any[] = [];
        const subscription = service.getEventDetailsLive({ uid: 'u1' } as any, 'e1').subscribe(event => emissions.push(event));
        snapshots$.next({ ...base, benchmarkResults: { pair: report }, benchmarkSourceRevision: 0 });
        snapshots$.next({ ...base, benchmarkResults: { pair: report }, benchmarkSourceRevision: 0, benchmarkSourceWritePending: true });
        snapshots$.next({ ...base, benchmarkResults: { pair: { ...report, requiresRegeneration: true } }, benchmarkSourceRevision: 1 });
        snapshots$.next({ ...base, benchmarkResults: { pair: { ...report, requiresRegeneration: true } }, benchmarkSourceRevision: 2 });
        snapshots$.next({ ...base, benchmarkResults: { pair: { ...report, requiresRegeneration: true } }, benchmarkSourceRevision: 2 });
        expect(emissions.map(event => event?.benchmarkSourceRevision)).toEqual([0, 0, 1, 2]);
        expect(emissions[1].benchmarkSourceWritePending).toBe(true);
        expect(emissions[2].benchmarkResults.pair.requiresRegeneration).toBe(true);
        subscription.unsubscribe();
    });

    it('keeps the latest report date monotonic when another pair finishes saving later', async () => {
        const newer = { referenceId: 'other-ref', testId: 'other-test', timestamp: { toDate: () => new Date(4000) } };
        (runTransaction as Mock).mockImplementation(async (_db, callback) => callback({
            get: vi.fn().mockResolvedValue({ exists: () => true, data: () => ({ benchmarkResults: { other: newer } }) }), update: vi.fn(),
        }));

        const saved = await service.saveBenchmarkResult({ uid: 'u1' } as any, 'e1', {
            referenceId: 'ref', testId: 'test', timestamp: new Date(1000), metrics: { gnss: null, streamMetrics: {} },
        });

        expect(saved.benchmarkLatestAt).toEqual(new Date(4000));
    });

    it('normalizes timestamps on retained pairs before returning a saved report map to the UI', async () => {
        const timestamp = { toDate: () => new Date(2000) };

        const previous = { referenceId: 'other-ref', testId: 'other-test', timestamp,
            metrics: { gnss: null, streamMetrics: {} },
            qualityIssues: [{ type: 'dropout', streamType: 'HeartRate', severity: 'warning', timestamp }] };

        (runTransaction as Mock).mockImplementation(async (_db, callback) => callback({
            get: vi.fn().mockResolvedValue({ exists: () => true, data: () => ({ benchmarkResults: { other: previous } }) }), update: vi.fn(),
        }));

        const saved = await service.saveBenchmarkResult({ uid: 'u1' } as any, 'e1', {
            referenceId: 'ref', testId: 'test', timestamp: new Date(1000), metrics: { gnss: null, streamMetrics: {} },
        });

        expect(saved.benchmarkResults.other.timestamp).toEqual(new Date(2000));
        expect(saved.benchmarkResults.other.qualityIssues?.[0].timestamp).toEqual(new Date(2000));
        expect(previous.timestamp).toBe(timestamp);
    });

    it('saves benchmark results transactionally while retaining other pairs and stripping streams', async () => {
        const oldResult = { referenceId: 'other-ref', testId: 'other-test', timestamp: new Date(0) };

        const report = { referenceId: 'ref', testId: 'test', referenceName: ' Device A ', testName: 'Device B', timestamp: new Date(1),
            metrics: { gnss: null, streamMetrics: {} }, nested: { streams: [123] } } as any;

        const update = vi.fn();
        (runTransaction as Mock).mockImplementation(async (_db, callback) => callback({
            get: vi.fn().mockResolvedValue({ exists: () => true, data: () => ({ benchmarkSourceRevision: 2, benchmarkSourceWritePending: false, benchmarkResults: { other: oldResult } }) }), update,
        }));
        const result = await service.saveBenchmarkResult({ uid: 'u1' } as any, 'e1', report, 2);
        expect(result.benchmarkResults).toMatchObject({ other: oldResult, ref_test: { ...report, nested: {} } });
        expect(hasStreamsKey(result)).toBe(false);
        expect(result.benchmarkDevices).toEqual(['device a', 'device b']);
        expect(hasStreamsKey(update.mock.calls[0][1])).toBe(false);
        expect(update.mock.calls[0][1]).not.toHaveProperty('benchmarkSourceRevision');
        expect(update.mock.calls[0][1]).not.toHaveProperty('benchmarkSourceWritePending');
    });

    it('retains a legacy report when saving a different pair with no prior source revision', async () => {
        const legacy = { referenceId: 'old-ref', testId: 'old-test', timestamp: new Date(0) };
        const report = { referenceId: 'ref', testId: 'test', timestamp: new Date(1) } as any;
        (runTransaction as Mock).mockImplementation(async (_db, callback) => callback({
            get: vi.fn().mockResolvedValue({ exists: () => true, data: () => ({ benchmarkResults: {}, benchmarkResult: legacy }) }), update: vi.fn(),
        }));
        const saved = await service.saveBenchmarkResult({ uid: 'u1' } as any, 'e1', report);
        expect(saved.benchmarkResults).toEqual({ 'old-ref_old-test': legacy, ref_test: report });
    });

    it.each([undefined, 0, 3])('rejects benchmark saves during a source rewrite even at the matching revision (%s)', async revision => {
        const update = vi.fn();
        (runTransaction as Mock).mockImplementation(async (_db, callback) => callback({
            get: vi.fn().mockResolvedValue({ exists: () => true,
                data: () => ({ benchmarkSourceRevision: revision, benchmarkSourceWritePending: true }) }), update,
        }));
        await expect(service.saveBenchmarkResult({ uid: 'u1' } as any, 'e1', {} as any, revision ?? 0))
            .rejects.toThrow('recordings changed');
        expect(update).not.toHaveBeenCalled();
    });

    it.each([false, true])('rejects a benchmark save after the event changed or was deleted (%s)', async missing => {
        const update = vi.fn();
        (runTransaction as Mock).mockImplementation(async (_db, callback) => callback({
            get: vi.fn().mockResolvedValue({ exists: () => !missing, data: () => ({ benchmarkSourceRevision: 3 }) }), update,
        }));
        await expect(service.saveBenchmarkResult({ uid: 'u1' } as any, 'e1', {} as any, 2))
            .rejects.toThrow('recordings changed');
        expect(update).not.toHaveBeenCalled();
    });

    it('should sanitize updateEventProperties payload by stripping streams and top-level activities', async () => {
        const user = { uid: 'user1' } as any;

        const payload = {
            name: 'Updated event name',
            activities: [{ id: 'activity1' }],
            details: {
                streams: [{ type: 'Power', values: [100, 200] }],
                nested: [{ streams: [{ type: 'Pace', values: [1, 2, 3] }] }],
            },
        };

        vi.mocked(doc, { partial: true }).mockReturnValue({});
        vi.mocked(updateDoc).mockResolvedValue(undefined);

        await service.updateEventProperties(user, 'event1', payload);

        expect(updateDoc).toHaveBeenCalledTimes(1);
        const writtenPayload = (updateDoc as Mock).mock.calls[0][1];
        expect(writtenPayload.name).toBe('Updated event name');
        expect(writtenPayload.activities).toBeUndefined();
        expect(hasStreamsKey(writtenPayload)).toBe(false);
    });

    it('should strip server-owned event metadata in updateEventProperties', async () => {
        const user = { uid: 'user1' } as any;

        const payload = {
            name: 'Updated event name',
            originalFile: { path: 'users/u1/events/e1/original.fit' },
            originalFiles: [{ path: 'users/u1/events/e1/original.fit' }],
            isMerge: true,
            mergeType: 'benchmark',
            toolSource: 'tools/compare',
            sourceFilesCount: 2,
            activitiesCount: 4,
            comparisonTitle: 'Spoofed comparison',
            benchmarkReviewTags: ['review'],
            benchmarkStatus: 'complete',
            privacy: 'public',
        };

        vi.mocked(doc, { partial: true }).mockReturnValue({});
        vi.mocked(updateDoc).mockResolvedValue(undefined);

        await service.updateEventProperties(user, 'event1', payload);

        expect(updateDoc).toHaveBeenCalledTimes(1);
        const writtenPayload = (updateDoc as Mock).mock.calls[0][1];
        expect(writtenPayload.name).toBe('Updated event name');
        expect(writtenPayload.originalFile).toBeUndefined();
        expect(writtenPayload.originalFiles).toBeUndefined();
        expect(writtenPayload.isMerge).toBeUndefined();
        expect(writtenPayload.mergeType).toBeUndefined();
        expect(writtenPayload.toolSource).toBeUndefined();
        expect(writtenPayload.sourceFilesCount).toBeUndefined();
        expect(writtenPayload.activitiesCount).toBeUndefined();
        expect(writtenPayload.comparisonTitle).toBeUndefined();
        expect(writtenPayload.benchmarkReviewTags).toEqual(['review']);
        expect(writtenPayload.benchmarkStatus).toBeUndefined();
        expect(writtenPayload.privacy).toBeUndefined();
    });

    it('should keep primitive update payloads unchanged in updateEventProperties', async () => {
        const user = { uid: 'user1' } as any;
        vi.mocked(doc, { partial: true }).mockReturnValue({});
        vi.mocked(updateDoc).mockResolvedValue(undefined);

        await service.updateEventProperties(user, 'event1', 'deviceName');

        expect(updateDoc).toHaveBeenCalledTimes(1);
        expect(vi.mocked(updateDoc).mock.calls[0][1]).toBe('deviceName');
    });

    it('should keep array update payloads unchanged in updateEventProperties', async () => {
        const user = { uid: 'user1' } as any;
        const patch = ['invalid-array-patch'];
        vi.mocked(doc, { partial: true }).mockReturnValue({});
        vi.mocked(updateDoc).mockResolvedValue(undefined);

        await service.updateEventProperties(user, 'event1', patch as any);

        expect(updateDoc).toHaveBeenCalledTimes(1);
        expect(vi.mocked(updateDoc).mock.calls[0][1]).toEqual(patch);
    });

    it('should sanitize updateActivityProperties payload by stripping streams and immutable identity fields', async () => {
        const user = { uid: 'user1' } as any;

        const payload = {
            creator: { name: 'Renamed Device' },
            eventID: 'event-hijack',
            userID: 'other-user',
            eventStartDate: new Date('2026-01-01T00:00:00.000Z'),
            sourceActivityKey: 'sha256:signature:0',
            sourceIdentity: { version: 1, activityId: 'private-source-id' },
            details: {
                streams: [{ type: 'Power', values: [100, 200] }],
            },
        };

        vi.mocked(doc, { partial: true }).mockReturnValue({});
        vi.mocked(updateDoc).mockResolvedValue(undefined);

        await service.updateActivityProperties(user, 'activity1', payload);

        expect(updateDoc).toHaveBeenCalledTimes(1);
        const writtenPayload = (updateDoc as Mock).mock.calls[0][1];
        expect(writtenPayload.creator).toEqual({ name: 'Renamed Device' });
        expect(writtenPayload.eventID).toBeUndefined();
        expect(writtenPayload.userID).toBeUndefined();
        expect(writtenPayload.eventStartDate).toBeUndefined();
        expect(writtenPayload.sourceActivityKey).toBeUndefined();
        expect(writtenPayload.sourceIdentity).toBeUndefined();
        expect(hasStreamsKey(writtenPayload)).toBe(false);
    });

    it('should atomically patch activity and event using batch.update with sanitized payloads', async () => {
        const user = { uid: 'user1' } as any;

        const activityPatch = {
            creator: { name: 'Device B' },
            eventID: 'hijack',
            userID: 'other-user',
            eventStartDate: new Date('2026-01-01T00:00:00.000Z'),
            sourceActivityKey: 'sha256:signature:0',
            sourceIdentity: { version: 1, activityId: 'private-source-id' },
            nested: {
                streams: [{ type: 'Pace', values: [1, 2, 3] }],
            },
        };

        const eventPatch = {
            stats: { heartRateAvg: 140 },
            activities: [{ id: 'activity-1' }],
            originalFile: { path: 'users/u1/events/e1/original.fit' },
            originalFiles: [{ path: 'users/u1/events/e1/original.fit' }],
            isMerge: true,
            mergeType: 'benchmark',
            toolSource: 'tools/compare',
            sourceFilesCount: 2,
            activitiesCount: 4,
            comparisonTitle: 'Spoofed comparison',
            benchmarkStatus: 'complete',
            privacy: 'public',
        };

        vi.mocked(doc, { partial: true }).mockReturnValue({});
        mocks.batchCommit.mockResolvedValue(undefined);

        await service.updateActivityAndEventProperties(
            user,
            'event1',
            'activity1',
            activityPatch,
            eventPatch,
        );

        expect(writeBatch).toHaveBeenCalledTimes(1);
        expect(mocks.batchUpdate).toHaveBeenCalledTimes(2);

        const writtenActivityPatch = mocks.batchUpdate.mock.calls[0][1];
        expect(writtenActivityPatch.creator).toEqual({ name: 'Device B' });
        expect(writtenActivityPatch.eventID).toBeUndefined();
        expect(writtenActivityPatch.userID).toBeUndefined();
        expect(writtenActivityPatch.eventStartDate).toBeUndefined();
        expect(writtenActivityPatch.sourceActivityKey).toBeUndefined();
        expect(writtenActivityPatch.sourceIdentity).toBeUndefined();
        expect(hasStreamsKey(writtenActivityPatch)).toBe(false);

        const writtenEventPatch = mocks.batchUpdate.mock.calls[1][1];
        expect(writtenEventPatch.stats).toEqual({ heartRateAvg: 140 });
        expect(writtenEventPatch.activities).toBeUndefined();
        expect(writtenEventPatch.originalFile).toBeUndefined();
        expect(writtenEventPatch.originalFiles).toBeUndefined();
        expect(writtenEventPatch.isMerge).toBeUndefined();
        expect(writtenEventPatch.mergeType).toBeUndefined();
        expect(writtenEventPatch.toolSource).toBeUndefined();
        expect(writtenEventPatch.sourceFilesCount).toBeUndefined();
        expect(writtenEventPatch.activitiesCount).toBeUndefined();
        expect(writtenEventPatch.comparisonTitle).toBeUndefined();
        expect(writtenEventPatch.benchmarkStatus).toBeUndefined();
        expect(writtenEventPatch.privacy).toBeUndefined();
        expect(hasStreamsKey(writtenEventPatch)).toBe(false);
        expect(mocks.batchCommit).toHaveBeenCalledTimes(1);
    });

    it('should return event count from Firestore aggregate query', async () => {
        const user = { uid: 'user-count' } as any;
        mocks.getCountFromServer.mockResolvedValueOnce({ data: () => ({ count: 42 }) });

        const count = await service.getEventCount(user);

        expect(count).toBe(42);
    });

    it('should check whether any event exists using a single-document query', async () => {
        const user = { uid: 'user-any' } as any;
        (collection as Mock).mockReturnValue('events-ref');
        (query as Mock).mockReturnValue('events-existence-query');
        (getDocs as Mock).mockResolvedValueOnce({
            empty: false,
            size: 1,
            docs: [createQueryDoc('event-1', {})],
        });

        const result = await service.hasAnyEvent(user);

        expect(result).toBe(true);
        expect(collection).toHaveBeenCalledWith(expect.anything(), 'users/user-any/events');
        expect(query).toHaveBeenCalledWith('events-ref', expect.objectContaining({ type: 'limit', _limit: 1 }));
        expect(getDocs).toHaveBeenCalledWith('events-existence-query');
        expect(mocks.getCountFromServer).not.toHaveBeenCalled();
    });

    it('should return false when the single-document event existence query is empty', async () => {
        const user = { uid: 'user-empty' } as any;
        (collection as Mock).mockReturnValue('events-ref');
        (query as Mock).mockReturnValue('events-existence-query');
        vi.mocked(getDocs, { partial: true }).mockResolvedValueOnce({
            empty: true,
            size: 0,
            docs: [],
        });

        const result = await service.hasAnyEvent(user);

        expect(result).toBe(false);
    });

    it('should expose an activity existence alias for event-backed activities', async () => {
        const user = { uid: 'user-activity-alias' } as any;
        const hasAnyEventSpy = vi.spyOn(service, 'hasAnyEvent').mockResolvedValueOnce(true);

        const result = await service.hasAnyActivity(user);

        expect(result).toBe(true);
        expect(hasAnyEventSpy).toHaveBeenCalledWith(user);
    });

    it('should return cursor-backed event pages without exposing the lookahead doc', async () => {
        const user = { uid: 'user-page' } as any;
        const cursor = { id: 'cursor-doc' } as any;

        const docs = [
            createQueryDoc('event-1', { name: 'Event 1', startDate: 1710000000000 }),
            createQueryDoc('event-2', { name: 'Event 2', startDate: 1710003600000 }),
            createQueryDoc('event-3', { name: 'Event 3', startDate: 1710007200000 }),
        ];

        (collection as Mock).mockReturnValue('events-ref');
        (query as Mock).mockReturnValue('page-query');
        (getDocs as Mock).mockResolvedValue({
            docs,
            size: docs.length,
            metadata: {
                fromCache: false,
                hasPendingWrites: false,
            },
        });
        mocks.getEventFromJSON.mockImplementation((json: Record<string, unknown>) => createMockEvent(json));

        const result = await firstValueFrom(service.getEventsPageOnceByWithMeta(
            user,
            [{ fieldPath: 'mergeType', opStr: '==', value: 'benchmark' }],
            'startDate',
            false,
            2,
            { startAfterCursor: cursor },
        ));

        expect(getDocs).toHaveBeenCalledWith('page-query');
        expect(result.events.map(event => event.getID())).toEqual(['event-1', 'event-2']);
        expect(result.firstCursor).toBe(docs[0]);
        expect(result.lastCursor).toBe(docs[1]);
        expect(result.hasMore).toBe(true);
    });

    it('should build Firestore query with startDate precedence, filters, and cursors', () => {
        const user = { uid: 'user-query' } as any;
        const startCursor = { id: 'start' } as any;
        const endCursor = { id: 'end' } as any;

        const clauses = [
            { fieldPath: 'startDate', opStr: '>=', value: new Date('2026-01-01T00:00:00.000Z') },
            { fieldPath: 'privacy', opStr: '==', value: 'public' },
        ];

        (collection as Mock).mockReturnValue('events-ref');
        (where as Mock).mockImplementation((field: string, op: string, value: unknown) => `where:${field}:${op}:${String(value)}`);
        (query as Mock).mockReturnValue('query-result');

        const builtQuery = (service as any).getEventQueryForUser(user, clauses, 'name', true, 25, startCursor, endCursor);

        expect(builtQuery).toBe('query-result');
        expect(query).toHaveBeenCalledTimes(1);
        expect(vi.mocked(query).mock.calls[0][0]).toBe('events-ref');
        expect(vi.mocked(query).mock.calls[0]).toHaveLength(8);
        expect(where).toHaveBeenCalledWith('startDate', '>=', clauses[0].value);
        expect(where).toHaveBeenCalledWith('privacy', '==', 'public');
    });

    it('uses server-only reads for completeness-sensitive history pages without a cache fallback', async () => {
        const user = { uid: 'user-page' } as any;
        (query as Mock).mockReturnValue('page-query');
        (getDocsFromServer as Mock).mockResolvedValueOnce({ docs: [], size: 0, metadata: { fromCache: false } });
        const result = await firstValueFrom(service.getEventsPageOnceByWithMeta(user, [], 'startDate', false, 250, { requireServer: true }));
        expect(getDocsFromServer).toHaveBeenCalledWith('page-query');
        expect(getDocs).not.toHaveBeenCalled();
        expect(result.hasMore).toBe(false);
        vi.mocked(getDocsFromServer).mockRejectedValueOnce(new Error('offline'));
        await expect(firstValueFrom(service.getEventsPageOnceByWithMeta(user, [], 'startDate', false, 250, { requireServer: true }))).rejects.toThrow('offline');
        expect(getDocs).not.toHaveBeenCalled();
    });

    it('should build Firestore query without limit/cursors when disabled', () => {
        const user = { uid: 'user-query' } as any;

        (collection as Mock).mockReturnValue('events-ref');
        (query as Mock).mockReturnValue('query-without-limit');

        const builtQuery = (service as any).getEventQueryForUser(user, [], 'startDate', false, 0);

        expect(builtQuery).toBe('query-without-limit');
        expect(where).not.toHaveBeenCalled();
        expect(query).toHaveBeenCalledTimes(1);
        expect(vi.mocked(query).mock.calls[0][0]).toBe('events-ref');
        expect(vi.mocked(query).mock.calls[0]).toHaveLength(2);
    });

    it('should emit empty events array when _getEventsAndActivities receives no snapshots', async () => {
        vi.spyOn(service as any, 'getEventQueryForUser').mockReturnValue('events-query');
        vi.mocked(collectionData).mockReturnValue(of([]));

        const result = await firstValueFrom((service as any)._getEventsAndActivities({ uid: 'user-empty' } as any));

        expect(result).toEqual([]);
    });

    it('should hydrate events with activities in _getEventsAndActivities when snapshots exist', async () => {
        const importedEvent = {
            setID: vi.fn().mockReturnThis(),
            addActivities: vi.fn(),
            getID: vi.fn().mockReturnValue('event-hydrated'),
            getStat: vi.fn().mockReturnValue(undefined),
            clearActivities: vi.fn(),
        } as any;

        mocks.getEventFromJSON.mockReturnValueOnce(importedEvent);

        vi.spyOn(service as any, 'getEventQueryForUser').mockReturnValue('events-query');
        vi.mocked(collectionData).mockReturnValueOnce(of([
            {
                id: 'event-hydrated',
                startDate: new Date('2026-01-01T00:00:00.000Z'),
            },
        ]));
        const getActivitiesSpy = vi.spyOn(service, 'getActivities').mockReturnValueOnce(of([{ id: 'activity-1' } as any]));

        const result = await firstValueFrom((service as any)._getEventsAndActivities({ uid: 'user-hydrated' } as any));

        expect(getActivitiesSpy).toHaveBeenCalledWith({ uid: 'user-hydrated' }, 'event-hydrated');
        expect(importedEvent.addActivities).toHaveBeenCalledWith([{ id: 'activity-1' }]);
        expect(result).toEqual([importedEvent]);
    });

    describe('downloadFile', () => {
        const testPath = 'test/path/file.json';
        const testBuffer = new ArrayBuffer(8);
        const testGeneration = '12345';

        beforeEach(() => {
            // Default mocks
            vi.mocked(getMetadata).mockResolvedValue({ generation: testGeneration } as any);
            vi.mocked(mocks.getBytes).mockResolvedValue(testBuffer);
            // @ts-expect-error - mock private service method for test
            service.fileService.decompressIfNeeded = vi.fn().mockResolvedValue(testBuffer);
        });

        it('should return cached file if generation matches (Cache Hit)', async () => {
            mockCacheService.getFile.mockResolvedValue({ buffer: testBuffer, generation: testGeneration });

            const result = await service.downloadFile(testPath);

            expect(getMetadata).toHaveBeenCalled();
            expect(mockCacheService.getFile).toHaveBeenCalledWith(testPath);
            expect(mocks.getBytes).not.toHaveBeenCalled(); // Should NOT download
            expect(result).toBe(testBuffer);
        });

        it('should download and cache file if cache is empty (Cache Miss)', async () => {
            mockCacheService.getFile.mockResolvedValue(undefined);

            const result = await service.downloadFile(testPath);

            expect(getMetadata).toHaveBeenCalled();
            expect(mockCacheService.getFile).toHaveBeenCalledWith(testPath);
            expect(mocks.getBytes).toHaveBeenCalled(); // Should download
            expect(mockCacheService.setFile).toHaveBeenCalledWith(testPath, { buffer: testBuffer, generation: testGeneration });
            expect(result).toBe(testBuffer);
        });

        it('should download and cache file if generation does not match (Cache Stale)', async () => {
            const staleGeneration = '00000';
            mockCacheService.getFile.mockResolvedValue({ buffer: testBuffer, generation: staleGeneration });

            const result = await service.downloadFile(testPath);

            expect(getMetadata).toHaveBeenCalled();
            expect(mockCacheService.getFile).toHaveBeenCalledWith(testPath);
            expect(mocks.getBytes).toHaveBeenCalled(); // Should download
            expect(mockCacheService.setFile).toHaveBeenCalledWith(testPath, { buffer: testBuffer, generation: testGeneration });
            expect(result).toBe(testBuffer);
        });

        it('should fallback to download if metadata fetch fails', async () => {
            vi.mocked(getMetadata).mockRejectedValue(new Error('Metadata Error'));

            const result = await service.downloadFile(testPath);

            expect(getMetadata).toHaveBeenCalled();
            expect(mocks.getBytes).toHaveBeenCalled(); // Fallback download
            expect(mockCacheService.setFile).not.toHaveBeenCalled(); // Should skip caching on error
            expect(result).toBe(testBuffer);
        });

        it('should fallback to download if cache get fails', async () => {
            vi.mocked(getMetadata).mockResolvedValue({ generation: testGeneration } as any);
            mockCacheService.getFile.mockRejectedValue(new Error('Cache Error'));

            const result = await service.downloadFile(testPath);

            expect(mocks.getBytes).toHaveBeenCalled();
            expect(result).toBe(testBuffer);
        });
    });

    describe('activity ID transfer', () => {
        const identity = (index = 0) => ({ startDate: new Date(1000 + index * 60000),
            endDate: new Date(61000 + index * 60000), type: 'Cycling' });

        it('should transfer activity IDs from existing activities during client-side parsing (Single File)', async () => {
            const activityId = 'act1';

            // Mock activities from Firestore
            const mockActivity = { ...identity(),
                getID: vi.fn().mockReturnValue(activityId),
                setID: vi.fn().mockReturnThis(),
            } as any;

            const mockEvent = {
                getActivities: vi.fn().mockReturnValue([mockActivity]),
                originalFile: { path: 'path/to/file.fit' },
                getID: vi.fn().mockReturnValue('event1')
            } as any;

            // Mock re-parsed activity (without ID)
            const parsedActivity = { ...identity(),
                getID: vi.fn().mockReturnValue(null),
                setID: vi.fn().mockReturnThis(),
            } as any;

            const parsedEvent = {
                getActivities: vi.fn().mockReturnValue([parsedActivity]),
            } as any;

            // Mock fetchAndParseOneFile helper
            vi.spyOn(service as any, 'fetchAndParseOneFile').mockResolvedValue(parsedEvent);

            // Call calculateStreamsFromWithOrchestration
            const result = await (service as any).calculateStreamsFromWithOrchestration(mockEvent);

            expect(result).toBe(parsedEvent);
            expect(parsedActivity.setID).toHaveBeenCalledWith(activityId);
        });

        it('should preserve renamed creator name from existing activity during client-side parsing', async () => {
            const activityId = 'act1';

            const existingActivity = { ...identity(),
                getID: vi.fn().mockReturnValue(activityId),
                creator: { name: 'Renamed Device' },
            } as any;

            const mockEvent = {
                getActivities: vi.fn().mockReturnValue([existingActivity]),
                originalFile: { path: 'path/to/file.fit' },
                getID: vi.fn().mockReturnValue('event1')
            } as any;

            const parsedActivity = { ...identity(),
                getID: vi.fn().mockReturnValue(null),
                setID: vi.fn().mockReturnThis(),
                creator: { name: 'Original Parsed Name' },
            } as any;

            const parsedEvent = {
                getActivities: vi.fn().mockReturnValue([parsedActivity]),
            } as any;

            vi.spyOn(service as any, 'fetchAndParseOneFile').mockResolvedValue(parsedEvent);

            const result = await (service as any).calculateStreamsFromWithOrchestration(mockEvent);

            expect(result).toBe(parsedEvent);
            expect(parsedActivity.setID).toHaveBeenCalledWith(activityId);
            expect(parsedActivity.creator.name).toBe('Renamed Device');
        });

        it('should replace an existing Unknown creator during client-side parsing', async () => {
            const activityId = 'act1';

            const existingActivity = { ...identity(),
                getID: vi.fn().mockReturnValue(activityId),
                creator: { name: 'Unknown' },
            } as any;

            const mockEvent = {
                getActivities: vi.fn().mockReturnValue([existingActivity]),
                originalFile: { path: 'path/to/file.fit' },
                getID: vi.fn().mockReturnValue('event1')
            } as any;

            const parsedActivity = { ...identity(),
                getID: vi.fn().mockReturnValue(null),
                setID: vi.fn().mockReturnThis(),
                creator: { name: 'Garmin Edge 1030 Plus' },
            } as any;

            const parsedEvent = {
                getActivities: vi.fn().mockReturnValue([parsedActivity]),
            } as any;

            vi.spyOn(service as any, 'fetchAndParseOneFile').mockResolvedValue(parsedEvent);

            const result = await (service as any).calculateStreamsFromWithOrchestration(mockEvent);

            expect(result).toBe(parsedEvent);
            expect(parsedActivity.setID).toHaveBeenCalledWith(activityId);
            expect(parsedActivity.creator.name).toBe('Garmin Edge 1030 Plus');
        });

        it('should transfer activity IDs in merged events scenario (Multiple Files)', async () => {
            // Firestore activities
            const mockActivity1 = { ...identity(0), getID: () => 'act1' } as any;
            const mockActivity2 = { ...identity(1), getID: () => 'act2' } as any;

            const mockEvent = {
                getID: () => 'event1',
                getActivities: () => [mockActivity1, mockActivity2],
                originalFiles: [{ path: 'f1.fit' }, { path: 'f2.fit' }]
            } as any;

            // Mock re-parsed activities (without IDs)
            const parsedActivity1 = { ...identity(0),
                getID: vi.fn().mockReturnValue(null),
                setID: vi.fn().mockReturnThis(),
            } as any;

            const parsedActivity2 = { ...identity(1),
                getID: vi.fn().mockReturnValue(null),
                setID: vi.fn().mockReturnThis(),
            } as any;

            const parsedEvent1 = { getActivities: () => [parsedActivity1] } as any;
            const parsedEvent2 = { getActivities: () => [parsedActivity2] } as any;

            vi.spyOn(service as any, 'fetchAndParseOneFile')
                .mockResolvedValueOnce(parsedEvent1)
                .mockResolvedValueOnce(parsedEvent2);

            // Mock EventUtilities.mergeEvents
            const mergedEvent = {
                getActivities: () => [parsedActivity1, parsedActivity2]
            } as any;

            const { EventUtilities } = await import('@sports-alliance/sports-lib');
            vi.spyOn(EventUtilities, 'mergeEvents').mockReturnValue(mergedEvent);

            // Call calculateStreamsFromWithOrchestration
            const result = await (service as any).calculateStreamsFromWithOrchestration(mockEvent);

            expect(result).toBe(mergedEvent);
            expect(parsedActivity1.setID).toHaveBeenCalledWith('act1');
            expect(parsedActivity2.setID).toHaveBeenCalledWith('act2');
        });

        it('should handle mismatched activity counts gracefully (More parsed than Firestore)', async () => {
            const mockActivity1 = { ...identity(0), getID: () => 'act1' } as any;

            const mockEvent = {
                getActivities: () => [mockActivity1],
                originalFile: { path: 'path/to/file.fit' },
                getID: () => 'event1'
            } as any;

            const parsedActivity1 = { ...identity(0), getID: () => null, setID: vi.fn().mockReturnThis() } as any;
            const parsedActivity2 = { ...identity(1), getID: () => null, setID: vi.fn().mockReturnThis() } as any;

            const parsedEvent = {
                getActivities: () => [parsedActivity1, parsedActivity2],
            } as any;

            vi.spyOn(service as any, 'fetchAndParseOneFile').mockResolvedValue(parsedEvent);

            const result = await (service as any).calculateStreamsFromWithOrchestration(mockEvent);

            expect(result).toBe(parsedEvent);
            expect(parsedActivity1.setID).toHaveBeenCalledWith('act1');
            expect(parsedActivity2.setID).not.toHaveBeenCalled(); // No corresponding Firestore activity
        });

        it('should handle mismatched activity counts gracefully (Fewer parsed than Firestore)', async () => {
            const mockActivity1 = { ...identity(0), getID: () => 'act1' } as any;
            const mockActivity2 = { ...identity(1), getID: () => 'act2' } as any;

            const mockEvent = {
                getActivities: () => [mockActivity1, mockActivity2],
                originalFile: { path: 'path/to/file.fit' },
                getID: () => 'event1'
            } as any;

            const parsedActivity1 = { ...identity(0), getID: () => null, setID: vi.fn().mockReturnThis() } as any;

            const parsedEvent = {
                getActivities: () => [parsedActivity1],
            } as any;

            vi.spyOn(service as any, 'fetchAndParseOneFile').mockResolvedValue(parsedEvent);

            const result = await (service as any).calculateStreamsFromWithOrchestration(mockEvent);

            expect(result).toBe(parsedEvent);
            expect(parsedActivity1.setID).toHaveBeenCalledWith('act1');
        });

        it('does not borrow the only saved ID for a different source window', async () => {
            const saved = { ...identity(0), getID: () => 'saved-id' };
            const parsed = { ...identity(1), getID: () => null, setID: vi.fn() };
            vi.spyOn(service as any, 'fetchAndParseOneFile').mockResolvedValue({ getActivities: () => [parsed] });
            await (service as any).calculateStreamsFromWithOrchestration({ getID: () => 'event',
                originalFile: { path: 'synthetic.fit' }, getActivities: () => [saved] });
            expect(parsed.setID).not.toHaveBeenCalled();
        });

        it('should not crash if Firestore has no activities', async () => {
            const mockEvent = {
                getActivities: () => [],
                originalFile: { path: 'path/to/file.fit' },
                getID: () => 'event1'
            } as any;

            const parsedActivity1 = { ...identity(0), getID: () => null, setID: vi.fn().mockReturnThis() } as any;

            const parsedEvent = {
                getActivities: () => [parsedActivity1],
            } as any;

            vi.spyOn(service as any, 'fetchAndParseOneFile').mockResolvedValue(parsedEvent);

            const result = await (service as any).calculateStreamsFromWithOrchestration(mockEvent);

            expect(result).toBe(parsedEvent);
            expect(parsedActivity1.setID).not.toHaveBeenCalled();
        });
    });

    describe('delegation', () => {
        it('should throw when event has no original file metadata', async () => {
            const event = {
                getID: () => 'event-1',
                originalFile: undefined,
                originalFiles: [],
                getActivities: vi.fn().mockReturnValue([]),
            } as any;

            await expect(firstValueFrom(
                service.attachStreamsToEventWithActivities({ uid: 'u1' } as any, event),
            )).rejects.toThrow('No original source file metadata found for event hydration.');
        });

        it('should delegate downloadFile to AppOriginalFileHydrationService', async () => {
            const hydrationService = (service as any).originalFileHydrationService;
            const expectedBuffer = new ArrayBuffer(4);
            vi.spyOn(hydrationService, 'downloadFile').mockResolvedValue(expectedBuffer);

            const result = await service.downloadFile('users/u1/events/e1/original.fit');

            expect(hydrationService.downloadFile).toHaveBeenCalledWith('users/u1/events/e1/original.fit');
            expect(result).toBe(expectedBuffer);
        });

        it('should forward downloadFile options to AppOriginalFileHydrationService', async () => {
            const hydrationService = (service as any).originalFileHydrationService;
            const expectedBuffer = new ArrayBuffer(4);
            vi.spyOn(hydrationService, 'downloadFile').mockResolvedValue(expectedBuffer);

            const result = await service.downloadFile(
                'users/u1/events/e1/original.fit',
                { metadataCacheTtlMs: 120000 },
            );

            expect(hydrationService.downloadFile).toHaveBeenCalledWith(
                'users/u1/events/e1/original.fit',
                { metadataCacheTtlMs: 120000 },
            );
            expect(result).toBe(expectedBuffer);
        });

        it('should delegate raw original file downloads without decompression', async () => {
            const hydrationService = (service as any).originalFileHydrationService;
            const expectedBuffer = new ArrayBuffer(4);
            vi.spyOn(hydrationService, 'downloadFile').mockResolvedValue(expectedBuffer);

            const result = await service.downloadOriginalFile(
                'users/u1/events/e1/original.fit.gz',
                { metadataCacheTtlMs: 120000 },
            );

            expect(hydrationService.downloadFile).toHaveBeenCalledWith(
                'users/u1/events/e1/original.fit.gz',
                { metadataCacheTtlMs: 120000, decompress: false },
            );
            expect(result).toBe(expectedBuffer);
        });

        it('filters original event files down to non-empty source paths', () => {
            const originalFiles = service.getOriginalEventFiles({
                originalFiles: [
                    { path: 'users/u1/events/e1/one.fit', extension: 'fit' } as any,
                    { path: '   ', extension: 'fit' } as any,
                    { path: '', extension: 'fit' } as any,
                ],
                originalFile: { path: 'users/u1/events/e1/legacy.fit', extension: 'fit' } as any,
            } as any);

            expect(originalFiles).toHaveLength(1);
            expect(originalFiles[0].path).toBe('users/u1/events/e1/one.fit');

            const legacyOnly = service.getOriginalEventFiles({
                originalFiles: [],
                originalFile: { path: '  ', extension: 'fit' } as any,
            } as any);

            expect(legacyOnly).toEqual([]);
        });

        it('builds date-based download names when original filenames are missing', () => {
            const downloadSources = service.getOriginalEventDownloadSources({
                startDate: new Date('2024-12-15T08:30:00.000Z'),
                getID: () => 'event-1',
                originalFiles: [
                    { path: 'users/u1/events/e1/original.fit', extension: 'fit' } as any,
                    { path: 'users/u1/events/e1/original_1.fit', extension: 'fit', startDate: new Date('2024-12-16T09:45:00.000Z') } as any,
                ],
            } as any);

            expect(downloadSources).toHaveLength(2);
            expect(downloadSources[0].downloadFileName).toBe('2024-12-15_08-30_1.fit');
            expect(downloadSources[1].downloadFileName).toBe('2024-12-16_09-45_2.fit');
        });

        it('keeps the stored original filename when one exists', () => {
            const downloadSources = service.getOriginalEventDownloadSources({
                startDate: new Date('2024-12-15T08:30:00.000Z'),
                getID: () => 'event-1',
                originalFiles: [
                    { path: 'users/u1/events/e1/original.fit.gz', originalFilename: 'watch-record.fit.gz', extension: 'fit' } as any,
                ],
            } as any);

            expect(downloadSources).toHaveLength(1);
            expect(downloadSources[0].downloadFileName).toBe('watch-record.fit.gz');
        });

        it('should reject GPX export when hydrated event has no positional activity data', async () => {
            const hydratedEvent = {
                getActivities: vi.fn().mockReturnValue([
                    { hasPositionData: vi.fn().mockReturnValue(false) },
                    { hasPositionData: vi.fn().mockReturnValue(false) },
                ]),
            } as any;

            vi.spyOn(service, 'attachStreamsToEventWithActivities').mockReturnValue(of(hydratedEvent));

            await expect(service.getEventAsGPXBloB(
                { uid: 'u1' } as any,
                { getID: () => 'event-1' } as any,
            )).rejects.toThrow('No positional data found for GPX export.');
        });

        it.each(['missing', 'zero', 'timer-only', 'moving-only', 'duration-only'])(
            'preserves durability eligibility and recorded TSS through saved JSON and source hydration: %s',
            async (durationState) => {
                const actual = await vi.importActual<typeof import('@sports-alliance/sports-lib')>('@sports-alliance/sports-lib');
                const { EventJSONSanitizer } = await vi.importActual<typeof import('../utils/event-json-sanitizer')>('../utils/event-json-sanitizer');
                const start = new Date('2026-01-01T10:00:00Z');
                const end = new Date('2026-01-01T11:00:00Z');

                const parsed = actual.EventImporterJSON.getActivityFromJSON({
                    name: null, startDate: +start, endDate: +end, type: actual.ActivityTypes.Cycling,
                    creator: { name: 'Test watch' }, powerMeter: true, trainer: false,
                    stats: {}, streams: [], laps: [], intensityZones: [], events: [],
                });

                parsed.setID('leg-1');
                parsed.setDuration(new actual.DataDuration(3600));
                parsed.addStat(new actual.DataElapsedTime(3600));
                parsed.addStat(new actual.DataTrainingStressScore(50));
                parsed.addStat(new actual.DataTrainingStressScoreMethod(actual.TrainingStressScoreMethod.IMPORTED));
                parsed.addStreams([
                    new actual.Stream(actual.DataPower.type, Array(3600).fill(200)),
                    new actual.Stream(actual.DataHeartRate.type, Array(3600).fill(150)),
                ]);
                const cachedSummary = actual.analyzeActivityDurability(parsed).summary;
                expect(cachedSummary?.eligibility.eligible).toBe(true);

                if (!cachedSummary) {
                    throw new Error('Expected eligible synthetic durability evidence');
                }

                parsed.addStat(new actual.DataDurabilityEvidence(cachedSummary));

                if (durationState !== 'duration-only') {
                    parsed.removeStat(actual.DataDuration.type);
                }

                if (durationState === 'zero') {
                    parsed.setDuration(new actual.DataDuration(0));
                } else if (durationState === 'timer-only') {
                    parsed.addStat(new actual.DataTimerTime(3600));
                } else if (durationState === 'moving-only') {
                    parsed.addStat(new actual.DataMovingTime(3600));
                }

                const saved = sanitizeActivityFirestoreWritePayload(JSON.parse(JSON.stringify(parsed.toJSON())));
                expect(saved).not.toHaveProperty('streams');
                mocks.sanitize.mockImplementation(EventJSONSanitizer.sanitize.bind(EventJSONSanitizer));
                mocks.getActivityFromJSON.mockImplementation(actual.EventImporterJSON.getActivityFromJSON.bind(actual.EventImporterJSON));
                const [restored] = service['parseActivitiesFromSnapshots']('event-1', [{ ...saved, id: 'leg-1' }]);
                expect(restored.getAllStreams()).toEqual([]);
                const recordedStats = JSON.parse(JSON.stringify(restored.toJSON().stats));

                const eventJSON = {
                    name: 'Saved workout', startDate: +start, endDate: +end, srcFileType: actual.FileType.FIT,
                    privacy: actual.Privacy.Private, description: null, isMerge: false, stats: {}, activities: [],
                };

                const event = Object.assign(actual.EventImporterJSON.getEventFromJSON(eventJSON).setID('event-1'), {
                    originalFile: { path: 'users/u1/events/event-1/original.fit' },
                });

                event.addActivity(restored);
                const parsedEvent = actual.EventImporterJSON.getEventFromJSON(eventJSON);
                parsedEvent.addActivity(parsed);
                vi.spyOn(service['originalFileHydrationService'], 'parseEventFromOriginalFiles').mockResolvedValue({
                    finalEvent: parsedEvent, parsedEvents: [parsedEvent], sourceFilesCount: 1, failedFiles: [],
                });

                const hydrated = await firstValueFrom(service.attachStreamsToEventWithActivities(
                    { uid: 'u1' } as Parameters<AppEventService['attachStreamsToEventWithActivities']>[0],
                    event,
                ));

                const chart = new PerformanceCurveDataService();
                const result = chart.buildDurabilitySeriesWithMarkerSource(hydrated.getActivities());

                expect(hydrated.getFirstActivity()).toBe(restored);
                expect(restored.getAllStreams()).toHaveLength(2);
                expect(result.renderSeries).toHaveLength(durationState === 'duration-only' ? 1 : 0);
                expect(result.activitySummaries).toHaveLength(durationState === 'duration-only' ? 1 : 0);
                expect(chart.getAvailability(hydrated.getActivities()).hasDurability).toBe(durationState === 'duration-only');
                expect(restored.toJSON().stats).toEqual(recordedStats);
                expect(restored.getStat(actual.DataTrainingStressScore.type)?.getValue()).toBe(50);
                expect(restored.getStat(actual.DataDurabilityEvidence.type)?.getValue()).toEqual(cachedSummary);
            },
        );

        it('should delegate attachStreamsToEventWithActivities to parsing and attach source-hydrated activity data by default', async () => {
            const hydrationService = (service as any).originalFileHydrationService;
            const oldAscentStat = { getValue: () => 280.8 };
            const parsedStreams = [{ type: 'Speed' }, { type: 'Distance' }];

            const parsedDiveSourceRecords = {
                gases: [{ oxygenContent: 32, status: 'enabled' }],
                tankSummaries: [{ startPressure: 200, endPressure: 75, volumeUsed: 1250 }],
                tankUpdates: [{ pressure: 200 }],
            };

            const existingActivity = {
                creator: { name: 'User label' },
                getID: () => 'a-1',
                clearStreams: vi.fn(),
                addStreams: vi.fn(),
                setDiveSourceRecords: vi.fn(),
                getStat: vi.fn().mockImplementation((type: string) => type === 'Ascent' ? oldAscentStat : undefined),
            } as any;

            const parsedActivity = {
                creator: { manufacturer: 'Suunto', serialNumber: 'private-serial' },
                getID: () => 'a-1',
                getAllStreams: vi.fn().mockReturnValue(parsedStreams),
                getDiveSourceRecords: vi.fn().mockReturnValue(parsedDiveSourceRecords),
            } as any;

            const parsedEvent = {
                setID: vi.fn().mockReturnThis(),
                getActivities: vi.fn().mockReturnValue([parsedActivity]),
            } as any;

            vi.spyOn(hydrationService, 'parseEventFromOriginalFiles').mockResolvedValue({
                finalEvent: parsedEvent,
                parsedEvents: [parsedEvent],
                sourceFilesCount: 1,
                failedFiles: []
            });

            const event = {
                getID: () => 'event-1',
                originalFile: { path: 'users/u1/events/e1/original.fit' },
                getActivities: vi.fn().mockReturnValue([existingActivity]),
                clearActivities: vi.fn(),
                addActivities: vi.fn(),
            } as any;

            const originalAscentStat = existingActivity.getStat('Ascent');
            const result = await firstValueFrom(service.attachStreamsToEventWithActivities({ uid: 'u1' } as any, event));

            expect(hydrationService.parseEventFromOriginalFiles).toHaveBeenCalledWith(
                event,
                expect.objectContaining({
                    strictAllFilesRequired: true,
                    preserveActivityIdsFromEvent: true,
                    mergeMultipleFiles: true,
                }),
            );
            expect(existingActivity.creator).toEqual({ name: 'User label', manufacturer: 'Suunto' });
            expect(existingActivity.clearStreams).toHaveBeenCalledTimes(1);
            expect(existingActivity.addStreams).toHaveBeenCalledWith(parsedStreams);
            expect(existingActivity.setDiveSourceRecords).toHaveBeenCalledWith(parsedDiveSourceRecords);
            expect(existingActivity.getStat('Ascent')).toBe(originalAscentStat);
            expect(event.clearActivities).not.toHaveBeenCalled();
            expect(event.addActivities).not.toHaveBeenCalled();
            expect(result).toBe(event);
        });

        it('should pass metadata cache TTL to hydration parsing when provided', async () => {
            const hydrationService = (service as any).originalFileHydrationService;
            const parsedStreams = [{ type: 'Speed' }];

            const existingActivity = {
                getID: () => 'a-1',
                clearStreams: vi.fn(),
                addStreams: vi.fn(),
                setDiveSourceRecords: vi.fn(),
            } as any;

            const parsedActivity = {
                getID: () => 'a-1',
                getAllStreams: vi.fn().mockReturnValue(parsedStreams),
                getDiveSourceRecords: vi.fn().mockReturnValue({ gases: [], tankSummaries: [], tankUpdates: [] }),
            } as any;

            const parsedEvent = {
                setID: vi.fn().mockReturnThis(),
                getActivities: vi.fn().mockReturnValue([parsedActivity]),
            } as any;

            vi.spyOn(hydrationService, 'parseEventFromOriginalFiles').mockResolvedValue({
                finalEvent: parsedEvent,
                parsedEvents: [parsedEvent],
                sourceFilesCount: 1,
                failedFiles: [],
            });

            const event = {
                getID: () => 'event-1',
                originalFile: { path: 'users/u1/events/e1/original.fit' },
                getActivities: vi.fn().mockReturnValue([existingActivity]),
                clearActivities: vi.fn(),
                addActivities: vi.fn(),
            } as any;

            await firstValueFrom(
                service.attachStreamsToEventWithActivities(
                    { uid: 'u1' } as any,
                    event,
                    undefined,
                    true,
                    false,
                    'attach_source_data',
                    { metadataCacheTtlMs: 3600000 },
                ),
            );

            expect(hydrationService.parseEventFromOriginalFiles).toHaveBeenCalledWith(
                event,
                expect.objectContaining({
                    strictAllFilesRequired: true,
                    metadataCacheTtlMs: 3600000,
                }),
            );
        });

        it('should forward streamTypes to parseEventFromOriginalFiles and attach all returned streams', async () => {
            const hydrationService = (service as any).originalFileHydrationService;
            // The mock parser returns streams it has already filtered — in production the
            // real parser would only return Distance and Power when streamTypes is ['Distance','Power'].
            // Here we make the mock reflect that by returning only those two.
            const filteredParsedStreams = [{ type: 'Distance' }, { type: 'Power' }];

            const existingActivity = {
                getID: () => 'a-1',
                clearStreams: vi.fn(),
                addStreams: vi.fn(),
                setDiveSourceRecords: vi.fn(),
            } as any;

            const parsedActivity = {
                getID: () => 'a-1',
                getAllStreams: vi.fn().mockReturnValue(filteredParsedStreams),
                getDiveSourceRecords: vi.fn().mockReturnValue({ gases: [], tankSummaries: [], tankUpdates: [] }),
            } as any;

            const parsedEvent = {
                setID: vi.fn().mockReturnThis(),
                getActivities: vi.fn().mockReturnValue([parsedActivity]),
            } as any;

            vi.spyOn(hydrationService, 'parseEventFromOriginalFiles').mockResolvedValue({
                finalEvent: parsedEvent,
                parsedEvents: [parsedEvent],
                sourceFilesCount: 1,
                failedFiles: [],
            });

            const event = {
                getID: () => 'event-1',
                originalFile: { path: 'users/u1/events/e1/original.fit' },
                getActivities: vi.fn().mockReturnValue([existingActivity]),
                clearActivities: vi.fn(),
                addActivities: vi.fn(),
            } as any;

            await firstValueFrom(service.attachStreamsToEventWithActivities({ uid: 'u1' } as any, event, ['Distance', 'Power']));

            // Filtering is delegated to the parser — streamTypes must appear in the parse options.
            expect(hydrationService.parseEventFromOriginalFiles).toHaveBeenCalledWith(
                event,
                expect.objectContaining({ streamTypes: ['Distance', 'Power'] }),
            );
            // All streams the parser returned are attached as-is (no second client-side filter).
            expect(existingActivity.clearStreams).toHaveBeenCalledTimes(1);
            expect(existingActivity.addStreams).toHaveBeenCalledWith(filteredParsedStreams);
            expect(event.clearActivities).not.toHaveBeenCalled();
            expect(event.addActivities).not.toHaveBeenCalled();
        });


        it('should attach matched IDs only and warn on ID mismatch in source-hydration mode', async () => {
            const hydrationService = (service as any).originalFileHydrationService;

            const existingActivityA = {
                getID: () => 'a-1',
                clearStreams: vi.fn(),
                addStreams: vi.fn(),
                setDiveSourceRecords: vi.fn(),
            } as any;

            const existingActivityB = {
                getID: () => 'a-2',
                clearStreams: vi.fn(),
                addStreams: vi.fn(),
                setDiveSourceRecords: vi.fn(),
            } as any;

            const parsedActivityA = {
                getID: () => 'a-1',
                getAllStreams: vi.fn().mockReturnValue([{ type: 'Speed' }]),
                getDiveSourceRecords: vi.fn().mockReturnValue({ gases: [], tankSummaries: [], tankUpdates: [] }),
            } as any;

            const parsedActivityOther = {
                getID: () => 'b-9',
                getAllStreams: vi.fn().mockReturnValue([{ type: 'Power' }]),
                getDiveSourceRecords: vi.fn().mockReturnValue({ gases: [], tankSummaries: [], tankUpdates: [] }),
            } as any;

            const parsedEvent = {
                setID: vi.fn().mockReturnThis(),
                getActivities: vi.fn().mockReturnValue([parsedActivityA, parsedActivityOther]),
            } as any;

            vi.spyOn(hydrationService, 'parseEventFromOriginalFiles').mockResolvedValue({
                finalEvent: parsedEvent,
                parsedEvents: [parsedEvent],
                sourceFilesCount: 1,
                failedFiles: [],
            });

            const event = {
                getID: () => 'event-1',
                originalFile: { path: 'users/u1/events/e1/original.fit' },
                getActivities: vi.fn().mockReturnValue([existingActivityA, existingActivityB]),
                clearActivities: vi.fn(),
                addActivities: vi.fn(),
            } as any;

            await firstValueFrom(service.attachStreamsToEventWithActivities({ uid: 'u1' } as any, event));

            expect(existingActivityA.clearStreams).toHaveBeenCalledTimes(1);
            expect(existingActivityA.addStreams).toHaveBeenCalledWith([{ type: 'Speed' }]);
            expect(existingActivityB.clearStreams).not.toHaveBeenCalled();
            expect(existingActivityB.addStreams).not.toHaveBeenCalled();
            expect(mockLogger.warn).toHaveBeenCalledWith(
                '[AppEventService] Source hydration attached matched activity IDs only',
                expect.objectContaining({
                    eventID: 'event-1',
                    unmatchedExistingActivityIDs: ['a-2'],
                    unmatchedParsedActivityIDs: ['b-9'],
                }),
            );
        });

        it('should replace activities when hydrationMode is replace_activities', async () => {
            const hydrationService = (service as any).originalFileHydrationService;
            const parsedActivity = { getID: () => 'a-1' } as any;

            const parsedEvent = {
                setID: vi.fn().mockReturnThis(),
                getActivities: vi.fn().mockReturnValue([parsedActivity]),
            } as any;

            vi.spyOn(hydrationService, 'parseEventFromOriginalFiles').mockResolvedValue({
                finalEvent: parsedEvent,
                parsedEvents: [parsedEvent],
                sourceFilesCount: 1,
                failedFiles: [],
            });

            const event = {
                getID: () => 'event-1',
                originalFile: { path: 'users/u1/events/e1/original.fit' },
                getActivities: vi.fn().mockReturnValue([]),
                clearActivities: vi.fn(),
                addActivities: vi.fn(),
            } as any;

            const result = await firstValueFrom(
                service.attachStreamsToEventWithActivities(
                    { uid: 'u1' } as any,
                    event,
                    undefined,
                    true,
                    false,
                    'replace_activities',
                ),
            );

            expect(event.clearActivities).toHaveBeenCalledTimes(1);
            expect(event.addActivities).toHaveBeenCalledWith([parsedActivity]);
            expect(result).toBe(event);
            expect(hydrationService.parseEventFromOriginalFiles).toHaveBeenCalledWith(
                event,
                expect.objectContaining({
                    strictAllFilesRequired: true,
                }),
            );
        });

        it('should return parsed event directly when merge=false', async () => {
            const hydrationService = (service as any).originalFileHydrationService;

            const parsedEvent = {
                setID: vi.fn().mockReturnThis(),
                getActivities: vi.fn().mockReturnValue([{ getID: () => 'a-1' }]),
            } as any;

            vi.spyOn(hydrationService, 'parseEventFromOriginalFiles').mockResolvedValue({
                finalEvent: parsedEvent,
                parsedEvents: [parsedEvent],
                sourceFilesCount: 1,
                failedFiles: []
            });

            const event = {
                getID: () => 'event-1',
                originalFile: { path: 'users/u1/events/e1/original.fit' },
                clearActivities: vi.fn(),
                addActivities: vi.fn(),
            } as any;

            const result = await firstValueFrom(service.attachStreamsToEventWithActivities({ uid: 'u1' } as any, event, undefined, false));

            expect(parsedEvent.setID).toHaveBeenCalledWith('event-1');
            expect(result).toBe(parsedEvent);
            expect(event.clearActivities).not.toHaveBeenCalled();
            expect(hydrationService.parseEventFromOriginalFiles).toHaveBeenCalledWith(
                event,
                expect.objectContaining({
                    strictAllFilesRequired: true,
                }),
            );
        });

        it('should rethrow when parser throws in source-hydration mode', async () => {
            const hydrationService = (service as any).originalFileHydrationService;
            vi.spyOn(hydrationService, 'parseEventFromOriginalFiles').mockRejectedValue(new Error('parse blew up'));

            const event = {
                getID: () => 'event-1',
                originalFile: { path: 'users/u1/events/e1/original.fit' },
                clearActivities: vi.fn(),
                addActivities: vi.fn(),
                getActivities: vi.fn().mockReturnValue([]),
            } as any;

            await expect(firstValueFrom(
                service.attachStreamsToEventWithActivities({ uid: 'u1' } as any, event),
            )).rejects.toThrow('parse blew up');
        });

        it('should rethrow when parser throws in replace_activities mode', async () => {
            const hydrationService = (service as any).originalFileHydrationService;
            vi.spyOn(hydrationService, 'parseEventFromOriginalFiles').mockRejectedValue(new Error('parse blew up'));

            const event = {
                getID: () => 'event-1',
                originalFile: { path: 'users/u1/events/e1/original.fit' },
                clearActivities: vi.fn(),
                addActivities: vi.fn(),
                getActivities: vi.fn().mockReturnValue([]),
            } as any;

            await expect(firstValueFrom(
                service.attachStreamsToEventWithActivities(
                    { uid: 'u1' } as any,
                    event,
                    undefined,
                    true,
                    false,
                    'replace_activities',
                ),
            )).rejects.toThrow('parse blew up');
        });

        it('should rethrow when parser returns no finalEvent in source-hydration mode', async () => {
            const hydrationService = (service as any).originalFileHydrationService;
            vi.spyOn(hydrationService, 'parseEventFromOriginalFiles').mockResolvedValue({
                finalEvent: null,
                parsedEvents: [],
                sourceFilesCount: 1,
                failedFiles: [{ path: 'users/u1/events/e1/original.fit', reason: 'fail' }],
            });

            const event = {
                getID: () => 'event-1',
                originalFile: { path: 'users/u1/events/e1/original.fit' },
                clearActivities: vi.fn(),
                addActivities: vi.fn(),
                getActivities: vi.fn().mockReturnValue([]),
            } as any;

            await expect(firstValueFrom(
                service.attachStreamsToEventWithActivities({ uid: 'u1' } as any, event),
            )).rejects.toThrow('Could not build event from original source files');
        });

        it('should rethrow when parser returns no finalEvent in replace_activities mode', async () => {
            const hydrationService = (service as any).originalFileHydrationService;
            vi.spyOn(hydrationService, 'parseEventFromOriginalFiles').mockResolvedValue({
                finalEvent: null,
                parsedEvents: [],
                sourceFilesCount: 1,
                failedFiles: [{ path: 'users/u1/events/e1/original.fit', reason: 'fail' }],
            });

            const event = {
                getID: () => 'event-1',
                originalFile: { path: 'users/u1/events/e1/original.fit' },
                clearActivities: vi.fn(),
                addActivities: vi.fn(),
                getActivities: vi.fn().mockReturnValue([]),
            } as any;

            await expect(firstValueFrom(
                service.attachStreamsToEventWithActivities(
                    { uid: 'u1' } as any,
                    event,
                    undefined,
                    true,
                    false,
                    'replace_activities',
                ),
            )).rejects.toThrow('Could not build event from original source files');
        });
    });
});
