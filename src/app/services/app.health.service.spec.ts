import { TestBed } from '@angular/core/testing';
import { firstValueFrom, of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    HEALTH_COVERAGE_STATUSES,
    HEALTH_METRIC_CATALOG,
    HEALTH_METRIC_IDS,
    HEALTH_NORMALIZATION_STATUSES,
    HEALTH_PROVIDERS,
    HEALTH_QUALITY_STATUSES,
    HEALTH_RECORDING_METHODS,
    HEALTH_SOURCE_RECORD_KINDS,
    HEALTH_SOURCE_RECORDS_COLLECTION_ID,
    HEALTH_SCHEMA_VERSION,
    HEALTH_UNITS,
    HEALTH_VALUE_ORIGINS,
    HEALTH_VALUE_TYPES,
    HealthSourceRecord,
    HealthSampleChunk,
} from '@shared/health';
import {
    Firestore,
    collection,
    collectionData,
    documentId,
    getCountFromServer,
    getDocs,
    getDocsFromServer,
    limit,
    orderBy,
    query,
    startAfter,
    where,
} from 'app/firebase/firestore';
import { AppFunctionsService } from './app.functions.service';
import { AppHealthService } from './app.health.service';
import { selectLatestHealthReading } from '../helpers/health-latest-reading.helper';

vi.mock('app/firebase/firestore', () => {
    class MockFirestore { }
    return {
        Firestore: MockFirestore,
        collection: vi.fn((_firestore, ...path: string[]) => ({ path })),
        collectionData: vi.fn(() => of([])),
        documentId: vi.fn(() => '__name__'),
        getCountFromServer: vi.fn(),
        getDocs: vi.fn(),
        getDocsFromServer: vi.fn(),
        limit: vi.fn((value: number) => ({ type: 'limit', value })),
        orderBy: vi.fn((field: string, direction: string) => ({ type: 'orderBy', field, direction })),
        query: vi.fn((collectionRef: unknown, ...constraints: unknown[]) => ({ collectionRef, constraints })),
        startAfter: vi.fn((...values: unknown[]) => ({ type: 'startAfter', values })),
        where: vi.fn((field: string, operator: string, value: unknown) => ({ type: 'where', field, operator, value })),
    };
});

function healthSourceRecord(): HealthSourceRecord {
    const startTimeMs = Date.parse('2026-01-01T00:00:00.000Z');

    return {
        schemaVersion: HEALTH_SCHEMA_VERSION,
        id: 'record-1',
        userID: 'user-1',
        kind: HEALTH_SOURCE_RECORD_KINDS.DailySummary,
        source: {
            provider: HEALTH_PROVIDERS.GarminAPI,
            accountKey: 'opaque-account',
            sourceRecordType: 'daily',
            sourceRecordKey: '2026-01-01',
            revision: { order: 1, token: 'one', digest: 'digest' },
            receivedAtMs: startTimeMs + 1000,
        },
        calendarDate: '2026-01-01',
        startTimeMs,
        endTimeMs: startTimeMs + 86_399_999,
        metrics: [{
            kind: 'value',
            metricId: HEALTH_METRIC_IDS.Steps,
            valueType: HEALTH_VALUE_TYPES.Number,
            aggregation: 'total',
            semanticVariant: 'provider_daily_summary',
            origin: HEALTH_VALUE_ORIGINS.ProviderSummary,
            recordingMethod: HEALTH_RECORDING_METHODS.ProviderCalculated,
            quality: { status: HEALTH_QUALITY_STATUSES.Valid },
            normalizationStatus: HEALTH_NORMALIZATION_STATUSES.Canonical,
            native: { metric: 'steps', value: 100 },
            canonical: { value: 100, unit: HEALTH_UNITS.Count },
        }],
        metricIds: [HEALTH_METRIC_IDS.Steps],
        coverage: { status: HEALTH_COVERAGE_STATUSES.Complete },
        sampleChunkIds: [],
        createdAtMs: startTimeMs,
        updatedAtMs: startTimeMs,
    };
}

function healthSampleChunk(id: string, pointCount: number): HealthSampleChunk {
    const startTimeMs = Date.parse('2026-01-01T00:00:00.000Z');
    const offsetMs = Array.from({ length: pointCount }, (_, index) => index * 1_000);

    return {
        schemaVersion: HEALTH_SCHEMA_VERSION,
        id,
        userID: 'user-1',
        parentSourceRecordId: 'record-1',
        provider: HEALTH_PROVIDERS.GarminAPI,
        accountKey: 'opaque-account',
        metricId: HEALTH_METRIC_IDS.HeartRate,
        valueType: HEALTH_VALUE_TYPES.Number,
        aggregation: 'sample',
        semanticVariant: 'device_sample',
        origin: HEALTH_VALUE_ORIGINS.Recorded,
        recordingMethod: HEALTH_RECORDING_METHODS.Device,
        normalizationStatus: HEALTH_NORMALIZATION_STATUSES.Canonical,
        nativeMetric: 'heartRate',
        nativeUnit: 'bpm',
        canonicalUnit: HEALTH_UNITS.BeatsPerMinute,
        calendarDate: '2026-01-01',
        startTimeMs,
        endTimeMs: startTimeMs + (offsetMs.at(-1) || 0),
        receivedAtMs: startTimeMs + 1000,
        seriesKey: 'heart-rate',
        chunkIndex: Number(id.replace(/\D/g, '')) || 0,
        offsetMs,
        nativeValues: offsetMs.map(() => 60),
        canonicalValues: offsetMs.map(() => 60),
        coverage: { status: HEALTH_COVERAGE_STATUSES.Complete, sampleCount: pointCount },
        revision: { order: 1, token: 'one', digest: 'digest' },
        createdAtMs: startTimeMs,
        updatedAtMs: startTimeMs,
    };
}

function mockPagedReads(
    sourceRecords: readonly HealthSourceRecord[],
    chunks: readonly HealthSampleChunk[] = [],
): void {
    vi.mocked(getDocsFromServer).mockImplementation(async (target: unknown) => {
        const queryTarget = target as {
            collectionRef?: { path?: string[] };
            constraints?: Array<{ type?: string; value?: unknown; values?: unknown[]; field?: string; operator?: string }>;
        };

        const collectionID = queryTarget.collectionRef?.path?.at(-1);
        const startDate = queryTarget.constraints?.find(c => c.type === 'where' && c.field === 'calendarDate' && c.operator === '>=')?.value;
        const endDate = queryTarget.constraints?.find(c => c.type === 'where' && c.field === 'calendarDate' && c.operator === '<=')?.value;

        const values = (collectionID === 'healthSampleChunks' ? chunks : sourceRecords)
            .filter(value => (!startDate || value.calendarDate >= String(startDate)) && (!endDate || value.calendarDate <= String(endDate)));

        const limitValue = Number(queryTarget.constraints?.find(constraint => constraint.type === 'limit')?.value || values.length);
        const cursor = queryTarget.constraints?.find(constraint => constraint.type === 'startAfter')?.values;
        const cursorDate = `${cursor?.[0] || ''}`;
        const cursorID = `${cursor?.[1] || ''}`;

        const startIndex = cursor?.length
            ? values.findIndex(value => value.calendarDate > cursorDate
                || (value.calendarDate === cursorDate && value.id > cursorID))
            : 0;

        const page = startIndex < 0 ? [] : values.slice(startIndex, startIndex + limitValue);

        return {
            docs: page.map(value => ({
                id: value.id,
                data: () => value,
            })),
        } as never;
    });
}

describe('AppHealthService', () => {
    let service: AppHealthService;
    let functions: { call: ReturnType<typeof vi.fn> };

    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(getDocsFromServer).mockReset();
        vi.mocked(getDocs).mockResolvedValue({ docs: [] } as never);
        vi.mocked(collectionData).mockReturnValue(of([]));
        vi.mocked(getCountFromServer).mockResolvedValue({ data: () => ({ count: 0 }) } as never);
        vi.mocked(getDocsFromServer).mockResolvedValue({ docs: [] } as never);
        functions = { call: vi.fn() };
        TestBed.configureTestingModule({
            providers: [
                AppHealthService,
                { provide: Firestore, useValue: {} },
                { provide: AppFunctionsService, useValue: functions },
            ],
        });
        service = TestBed.inject(AppHealthService);
    });

    function weighIn(date: string, account = 'scale', value = 70): HealthSourceRecord {
        const record = healthSourceRecord();
        const timestamp = Date.parse(date + 'T08:00:00Z');

        return { ...record, id: date + account, calendarDate: date, kind: HEALTH_SOURCE_RECORD_KINDS.PointMeasurement,
            startTimeMs: timestamp, endTimeMs: timestamp,
            source: { ...record.source, accountKey: account, sourceRecordType: 'weigh-in', sourceRecordKey: date },
            metrics: [{ ...record.metrics[0], metricId: HEALTH_METRIC_IDS.BodyWeight, aggregation: 'measurement',
                semanticVariant: 'recorded', canonical: { value, unit: HEALTH_UNITS.Kilogram } }],
            metricIds: [HEALTH_METRIC_IDS.BodyWeight] } as HealthSourceRecord;
    }

    function measurementPage(records: HealthSourceRecord[]) {
        return { size: records.length, docs: records.map(record => ({ id: record.id, data: () => record })) } as never;
    }

    it('loads actual weigh-ins without a recent date cutoff, using the existing newest-first index', async () => {
        vi.mocked(getDocsFromServer).mockResolvedValue(measurementPage([weighIn('2024-01-01')]));
        const result = await service.loadLatestMeasurement('user-1', null, () => true);
        expect(result.complete).toBe(true);
        expect(selectLatestHealthReading(result.results)?.point.value).toBe(70);
        expect(where).toHaveBeenCalledWith('kind', '==', HEALTH_SOURCE_RECORD_KINDS.PointMeasurement);
        expect(where).toHaveBeenCalledWith('metricIds', 'array-contains', HEALTH_METRIC_IDS.BodyWeight);
        expect(vi.mocked(where).mock.calls.some(call => call[1] === '>=' )).toBe(false);
        expect(orderBy).toHaveBeenCalledWith('endTimeMs', 'desc');
        expect(orderBy).toHaveBeenCalledWith('__name__', 'desc');
    });
    it('continues paging for an exact pinned measurement source and does not replace it', async () => {
        const pinned = weighIn('2024-01-01', 'old-scale', 68);
        vi.mocked(getDocsFromServer).mockResolvedValueOnce(measurementPage([pinned]));
        const key = selectLatestHealthReading((await service.loadLatestMeasurement('user-1', null, () => true)).results)!.series.id;
        vi.mocked(getDocsFromServer).mockClear();
        const newer = Array.from({ length: 33 }, (_, index) => ({ ...weighIn('2026-01-01'), id: 'recent-' + index }));
        vi.mocked(getDocsFromServer).mockResolvedValueOnce(measurementPage(newer)).mockResolvedValueOnce(measurementPage([pinned]));
        const result = await service.loadLatestMeasurement('user-1', key, () => true);
        expect(getDocsFromServer).toHaveBeenCalledTimes(2);
        expect(startAfter).toHaveBeenCalled();
        expect(selectLatestHealthReading(result.results, key)?.point.value).toBe(68);
        expect(selectLatestHealthReading(result.results, 'missing-pin')).toBeNull();
    });
    it('stops a latest measurement read after cancellation without accepting its result', async () => {
        let current = true;
        vi.mocked(getDocsFromServer).mockImplementationOnce(async () => { current = false;

            return measurementPage([weighIn('2026-01-01')]); });
        await expect(service.loadLatestMeasurement('user-1', null, () => current)).rejects.toThrow('cancelled');
        expect(getDocsFromServer).toHaveBeenCalledTimes(1);
    });

    it('returns the typed empty projection without creating listeners when the user is absent', async () => {
        const result = await firstValueFrom(service.watchRange('', {
            startDate: '2026-01-01',
            endDate: '2026-01-02',
        }));

        expect(result.observations).toEqual([]);
        expect(result.query.sourceRecordLimit).toBe(32);
        expect(collection).not.toHaveBeenCalled();
    });

    it('routes manual Health mutations through typed callable boundaries', async () => {
        functions.call
            .mockResolvedValueOnce({ data: { sourceRecordId: 'a'.repeat(64), revisionOrder: 1 } })
            .mockResolvedValueOnce({ data: { deleted: true } });

        const createRequest = {
            mode: 'create' as const,
            clientMutationId: '123e4567-e89b-42d3-a456-426614174000',
            metricId: HEALTH_METRIC_IDS.BodyWeight,
            canonicalValue: 72.4,
            observedAtMs: Date.UTC(2026, 0, 2, 8),
            timezoneOffsetSeconds: 7_200,
        };

        await expect(service.saveManualMeasurement(createRequest, 'owner')).resolves.toEqual({
            sourceRecordId: 'a'.repeat(64), revisionOrder: 1,
        });
        await expect(service.deleteManualMeasurement({
            sourceRecordId: 'a'.repeat(64), expectedRevisionOrder: 1,
        }, 'owner')).resolves.toEqual({ deleted: true });
        expect(functions.call).toHaveBeenNthCalledWith(1, 'saveManualHealthMeasurement', {
            ...createRequest, expectedUserID: 'owner',
        });
        expect(functions.call).toHaveBeenNthCalledWith(2, 'deleteManualHealthMeasurement', {
            sourceRecordId: 'a'.repeat(64), expectedRevisionOrder: 1,
            expectedUserID: 'owner',
        });
    });

    it('uses the shared provider-first plan for the default direct Firestore read', async () => {
        vi.mocked(collectionData).mockImplementation((target: unknown) => {
            const path = (target as { collectionRef?: { path?: string[] } }).collectionRef?.path || [];

            return of(path.at(-1) === 'healthSourceRecords' ? [healthSourceRecord()] : []) as never;
        });

        const result = await firstValueFrom(service.watchRange('user-1', {
            startDate: '2026-01-01',
            endDate: '2026-01-07',
            providers: [HEALTH_PROVIDERS.GarminAPI],
            metricIds: [HEALTH_METRIC_IDS.Steps],
            includeSamples: true,
            sourceRecordLimit: 10,
            chunkLimit: 8,
            sourceRecordCursor: { calendarDate: '2025-12-31', id: 'previous-record' },
        }));

        expect(result.observations).toHaveLength(1);
        expect(collection).toHaveBeenCalledWith(expect.anything(), 'users', 'user-1', 'healthSourceRecords');
        expect(collection).toHaveBeenCalledWith(expect.anything(), 'users', 'user-1', 'healthSampleChunks');
        expect(where).toHaveBeenCalledWith('source.provider', '==', HEALTH_PROVIDERS.GarminAPI);
        expect(where).toHaveBeenCalledWith('provider', '==', HEALTH_PROVIDERS.GarminAPI);
        expect(where).not.toHaveBeenCalledWith('metricIds', 'array-contains', HEALTH_METRIC_IDS.Steps);
        expect(documentId).toHaveBeenCalled();
        expect(startAfter).toHaveBeenCalledWith('2025-12-31', 'previous-record');
        expect(limit).toHaveBeenCalledWith(11);
        expect(limit).toHaveBeenCalledWith(9);
    });

    it('reads all paired values from one owner-scoped server document under the displayed revision', async () => {
        const record = healthSourceRecord();
        record.id = 'a'.repeat(64);
        record.kind = HEALTH_SOURCE_RECORD_KINDS.PointMeasurement;
        record.source.provider = HEALTH_PROVIDERS.QuantifiedSelf;
        record.source.sourceRecordType = 'manual_measurement';
        record.metrics = [HEALTH_METRIC_IDS.BloodPressureSystolic, HEALTH_METRIC_IDS.BloodPressureDiastolic, HEALTH_METRIC_IDS.PulseRate].map((metricId, i) => ({
            ...record.metrics[0], metricId, aggregation: 'measurement', origin: 'recorded', recordingMethod: 'manual',
            canonical: { value: [120, 80, 65][i], unit: HEALTH_METRIC_CATALOG[metricId].canonicalUnit },
        }));
        record.metricIds = record.metrics.map(metric => metric.metricId);
        vi.mocked(getDocsFromServer).mockResolvedValue({ docs: [{ data: () => record }] } as never);
        await expect(service.loadManualBloodPressure('user-1', record.id, 1)).resolves.toMatchObject({
            metricId: HEALTH_METRIC_IDS.BloodPressureSystolic, canonicalValue: 120, diastolicValue: 80, pulseValue: 65,
        });
        expect(getDocsFromServer).toHaveBeenCalledWith({
            collectionRef: { path: ['users', 'user-1', HEALTH_SOURCE_RECORDS_COLLECTION_ID] },
            constraints: [{ type: 'where', field: '__name__', operator: '==', value: record.id }, { type: 'limit', value: 1 }],
        });
        await expect(service.loadManualBloodPressure('user-1', record.id, 2)).rejects.toThrow('changed');
        await expect(service.loadManualBloodPressure('other-owner', record.id, 1)).rejects.toThrow('changed');
        record.metrics = record.metrics.slice(0, 1);
        await expect(service.loadManualBloodPressure('user-1', record.id, 1)).rejects.toThrow('paired');
    });

    it('rejects missing or malformed grouped edit identities without a broad query', async () => {
        await expect(service.loadManualBloodPressure('', 'a'.repeat(64), 1)).rejects.toThrow();
        await expect(service.loadManualBloodPressure('user-1', '../other', 1)).rejects.toThrow();
        expect(getDocsFromServer).not.toHaveBeenCalled();
        vi.mocked(getDocsFromServer).mockResolvedValue({ docs: [] } as never);
        await expect(service.loadManualBloodPressure('user-1', 'a'.repeat(64), 1)).rejects.toThrow('no longer available');
    });

    it('uses the metric index when no provider is requested', async () => {
        await firstValueFrom(service.watchRange('user-1', {
            startDate: '2026-01-01',
            endDate: '2026-01-07',
            metricIds: [HEALTH_METRIC_IDS.HeartRate],
        }));

        expect(where).toHaveBeenCalledWith('metricIds', 'array-contains', HEALTH_METRIC_IDS.HeartRate);
        expect(collectionData).toHaveBeenCalledOnce();
        expect(getDocsFromServer).not.toHaveBeenCalled();
    });

    it('waits for server-confirmed source and sample pages in a one-shot enrichment read', async () => {
        const record = { ...healthSourceRecord(), metrics: [], metricIds: [HEALTH_METRIC_IDS.HeartRate], sampleChunkIds: ['chunk-0'] };
        const chunk = healthSampleChunk('chunk-0', 3);
        let finishSamples!: () => void;
        vi.mocked(getDocsFromServer).mockResolvedValueOnce({ docs: [{ id: record.id, data: () => record }] } as never)
            .mockImplementationOnce(() => new Promise(resolve => {
                finishSamples = () => resolve({ docs: [{ id: chunk.id, data: () => chunk }] } as never);
            }));
        const resolved = vi.fn();

        const read = firstValueFrom(service.watchRange('user-1', {
            startDate: '2026-01-01', endDate: '2026-01-01', metricIds: [HEALTH_METRIC_IDS.HeartRate], includeSamples: true,
        }, { serverRead: true })).then(value => { resolved();

            return value; });

        await Promise.resolve();
        expect(resolved).not.toHaveBeenCalled();
        expect(getDocsFromServer).toHaveBeenCalledTimes(2);
        expect(collectionData).not.toHaveBeenCalled();
        finishSamples();
        const loaded = await read;
        expect(loaded.sampleChunks.map(value => value.id)).toEqual(['chunk-0']);
        expect(loaded.pageInfo.sampleAggregateComplete).toBe(true);
        expect(getDocs).not.toHaveBeenCalled();
    });

    it.each(['source', 'samples'])('waits for the other server range read when the %s page fails', async failedPage => {
        const failure = new Error('offline');
        let settlePending!: () => void;

        const pending = new Promise<never>(resolve => {
            settlePending = () => {
                // SAFETY: the mocked Firestore query needs only the empty docs array consumed by watchCollection.
                resolve({ docs: [] } as never);
            };
        });

        if (failedPage === 'source') {
            vi.mocked(getDocsFromServer).mockRejectedValueOnce(failure).mockReturnValueOnce(pending);
        } else {
            vi.mocked(getDocsFromServer).mockReturnValueOnce(pending).mockRejectedValueOnce(failure);
        }

        const failed = vi.fn();

        const read = firstValueFrom(service.watchRange('user-1', {
            startDate: '2026-01-01', endDate: '2026-01-01', metricIds: [HEALTH_METRIC_IDS.HeartRate], includeSamples: true,
        }, { serverRead: true })).catch(failed);

        await new Promise(resolve => setTimeout(resolve, 0));
        expect(getDocsFromServer).toHaveBeenCalledTimes(2);
        expect(failed).not.toHaveBeenCalled();
        settlePending();
        await read;
        expect(failed).toHaveBeenCalledExactlyOnceWith(failure);
        expect(collectionData).not.toHaveBeenCalled();
    });

    it.each(['source', 'samples'])('rejects a failed %s page instead of caching offline data as complete', async failedPage => {
        if (failedPage === 'samples') {
            const record = { ...healthSourceRecord(), metrics: [], metricIds: [HEALTH_METRIC_IDS.HeartRate], sampleChunkIds: ['chunk-0'] };
            vi.mocked(getDocsFromServer).mockResolvedValueOnce({ docs: [{ id: record.id, data: () => record }] } as never);
        }

        vi.mocked(getDocsFromServer).mockRejectedValueOnce(new Error('offline'));
        await expect(service.loadMetricRange('user-1', {
            startDate: '2026-01-01', endDate: '2026-01-01', metricId: HEALTH_METRIC_IDS.HeartRate, includeSamples: true,
        })).rejects.toThrow('offline');
        expect(getDocs).not.toHaveBeenCalled();
        expect(getDocsFromServer).toHaveBeenCalledTimes(failedPage === 'source' ? 1 : 2);
    });

    it('strictly rehydrates new-format Health scalars before projection', async () => {
        const sourceRecord = healthSourceRecord();
        sourceRecord.metrics = [{
            ...sourceRecord.metrics[0],
            canonical: undefined,
            sportsLibData: {
                schemaVersion: 1,
                metrics: { value: { Steps: 100 } },
            },
        }];
        vi.mocked(collectionData).mockImplementation((target: unknown) => {
            const path = (target as { collectionRef?: { path?: string[] } }).collectionRef?.path || [];

            return of(path.at(-1) === 'healthSourceRecords' ? [sourceRecord] : []) as never;
        });

        const result = await firstValueFrom(service.watchRange('user-1', {
            startDate: '2026-01-01',
            endDate: '2026-01-01',
            metricIds: [HEALTH_METRIC_IDS.Steps],
        }));

        expect(result.observations[0].entry).toMatchObject({
            canonical: { value: 100, unit: HEALTH_UNITS.Count },
        });
        expect(JSON.stringify(result)).not.toContain('sportsLibData');
        expect(JSON.stringify(result)).not.toContain('Steps');
    });

    it('offers the authenticated callable as an explicit server-read alternative', async () => {
        const expected = { observations: [] };
        functions.call.mockResolvedValue({ data: expected });
        const queryValue = { startDate: '2026-01-01', endDate: '2026-01-02' };

        await expect(service.queryRangeViaServer(queryValue)).resolves.toBe(expected);
        expect(functions.call).toHaveBeenCalledWith('queryHealthRange', queryValue);
    });

    it('keeps sync-state listeners owner-scoped and bounded', async () => {
        await firstValueFrom(service.watchSyncStates('user-1'));

        expect(collection).toHaveBeenCalledWith(expect.anything(), 'users', 'user-1', 'healthSyncState');
        expect(limit).toHaveBeenCalledWith(6);
        expect(query).toHaveBeenCalled();
    });

    it('does not create a sync-state listener without a user', async () => {
        await expect(firstValueFrom(service.watchSyncStates(null))).resolves.toEqual([]);
        expect(collection).not.toHaveBeenCalled();
        expect(orderBy).not.toHaveBeenCalled();
    });

    it('discovers metrics across all stored history with one bounded indexed count per metric', async () => {
        vi.mocked(getCountFromServer).mockImplementation(async target => {
            const constraints = (target as {
                constraints?: Array<{ type?: string; value?: unknown }>;
            }).constraints || [];

            const metricId = constraints.find(constraint => constraint.type === 'where')?.value;

            const count = metricId === HEALTH_METRIC_IDS.HeartRate
                || metricId === HEALTH_METRIC_IDS.Steps
                ? 1
                : 0;

            return { data: () => ({ count }) } as never;
        });

        await expect(service.loadAvailableMetricIds('user-1')).resolves.toEqual([
            HEALTH_METRIC_IDS.Steps,
            HEALTH_METRIC_IDS.HeartRate,
        ]);

        expect(getCountFromServer).toHaveBeenCalledTimes(Object.keys(HEALTH_METRIC_CATALOG).length);
        expect(collection).toHaveBeenCalledWith(expect.anything(), 'users', 'user-1', 'healthSourceRecords');
        expect(where).toHaveBeenCalledWith('metricIds', 'array-contains', HEALTH_METRIC_IDS.HeartRate);
        expect(orderBy).toHaveBeenCalledWith('calendarDate', 'asc');
        expect(orderBy).toHaveBeenCalledWith('__name__', 'asc');
        expect(limit).toHaveBeenCalledWith(1);
    });

    it('does not query metric availability without an owner', async () => {
        await expect(service.loadAvailableMetricIds(null)).resolves.toEqual([]);

        expect(getCountFromServer).not.toHaveBeenCalled();
        expect(collection).not.toHaveBeenCalled();
    });

    it('loads the selected metric across pages before projecting conflicts and coverage', async () => {
        const records = Array.from({ length: 34 }, (_, index) => {
            const record = healthSourceRecord();
            const provider = index === 33 ? HEALTH_PROVIDERS.COROSAPI : HEALTH_PROVIDERS.GarminAPI;
            const value = index === 33 ? 120 : 100;

            return {
                ...record,
                id: `record-${index.toString().padStart(2, '0')}`,
                source: {
                    ...record.source,
                    provider,
                    accountKey: `account-${provider}`,
                    sourceRecordKey: `record-${index}`,
                    revision: { order: 1, token: 'one', digest: `digest-${index}` },
                },
                metrics: [{
                    ...record.metrics[0],
                    native: { metric: 'steps', value },
                    canonical: { value, unit: HEALTH_UNITS.Count },
                }],
            } as HealthSourceRecord;
        });

        mockPagedReads(records);

        const loaded = await service.loadMetricRange('user-1', {
            startDate: '2026-01-01',
            endDate: '2026-01-01',
            metricId: HEALTH_METRIC_IDS.Steps,
            includeSamples: false,
        });

        expect(loaded.sourceRecordCount).toBe(34);
        expect(loaded.limitReached).toBeNull();
        expect(loaded.result.pageInfo.sourceRecordAggregateComplete).toBe(true);
        expect(loaded.result.conflicts).toHaveLength(1);
        expect(loaded.providers).toEqual([HEALTH_PROVIDERS.COROSAPI, HEALTH_PROVIDERS.GarminAPI]);
        expect(loaded.sampleBackedProviders).toEqual([]);
        expect(getDocsFromServer).toHaveBeenCalledTimes(2);
        expect(where).toHaveBeenCalledWith('metricIds', 'array-contains', HEALTH_METRIC_IDS.Steps);
        expect(where).not.toHaveBeenCalledWith('source.provider', '==', expect.anything());
    });

    it('stops at the source-record cap and exposes an explicit incomplete result', async () => {
        const record = healthSourceRecord();

        const records = Array.from({ length: 2_049 }, (_, index) => ({
            ...record,
            id: `record-${index.toString().padStart(4, '0')}`,
            source: {
                ...record.source,
                sourceRecordKey: `record-${index}`,
                revision: { order: index, token: `token-${index}`, digest: `digest-${index}` },
            },
            metrics: [],
            metricIds: [HEALTH_METRIC_IDS.Steps],
        } as HealthSourceRecord));

        mockPagedReads(records);

        const loaded = await service.loadMetricRange('user-1', {
            startDate: '2026-01-01',
            endDate: '2026-01-01',
            metricId: HEALTH_METRIC_IDS.Steps,
            includeSamples: false,
        });

        expect(loaded).toMatchObject({
            sourceRecordCount: 2_048,
            limitReached: 'source_records',
        });
        expect(loaded.result.pageInfo).toMatchObject({
            sourceRecordsTruncated: true,
            sourceRecordAggregateComplete: false,
        });
    });

    it('summarizes existing long-range HR samples without returning an intraday trace or writing data', async () => {
        const record = healthSourceRecord();
        record.metrics = [];
        record.metricIds = [HEALTH_METRIC_IDS.HeartRate];
        record.sampleChunkIds = ['chunk-0'];

        const chunk = { ...healthSampleChunk('chunk-0', 3), aggregation: 'average',
            semanticVariant: 'activity_interval_average', canonicalValues: [60, 90, 120] };

        mockPagedReads([record], [chunk]);

        const loaded = await service.loadMetricRange('user-1', {
            startDate: '2026-01-01', endDate: '2026-12-31', metricId: HEALTH_METRIC_IDS.HeartRate, includeSamples: false,
        });

        expect(loaded.result.observations.map(o => o.entry.kind === 'value' && o.entry.canonical?.value)).toEqual([90, 60, 120]);
        expect(loaded.result.observations.every(o => o.entry.origin === 'quantified_self_derived')).toBe(true);
        expect(loaded.result.sampleChunks).toEqual([]);
        expect(loaded.result.query.includeSamples).toBe(false);
        expect(loaded.samplePointCount).toBe(3);
        expect(loaded.limitReached).toBeNull();
        expect(functions.call).not.toHaveBeenCalled();
        expect(record.metrics).toEqual([]);
    });

    it('does not derive long-range HR from stale sample revisions', async () => {
        const record = healthSourceRecord();
        record.metrics = [];
        record.metricIds = [HEALTH_METRIC_IDS.HeartRate];
        record.sampleChunkIds = ['chunk-0'];

        const chunk = { ...healthSampleChunk('chunk-0', 3), aggregation: 'average',
            semanticVariant: 'activity_interval_average', revision: { order: 0, token: 'old', digest: 'old' } };

        mockPagedReads([record], [chunk]);

        const loaded = await service.loadMetricRange('user-1', {
            startDate: '2026-01-01', endDate: '2026-12-31', metricId: HEALTH_METRIC_IDS.HeartRate, includeSamples: false,
        });

        expect(loaded.result.observations).toEqual([]);
        expect(loaded.result.pageInfo.sampleRevisionMismatchCount).toBe(1);
        expect(loaded.result.pageInfo.sampleAggregateComplete).toBe(false);
    });

    it.each([40, 257])('keeps one cumulative chunk budget across %i days and only summarizes complete days', async days => {
        const chunks = Array.from({ length: days }, (_, i) => {
            const start = Date.UTC(2026, 0, 1 + i);
            const id = `day-${String(i).padStart(3, '0')}`;

            return { ...healthSampleChunk(id, 1), parentSourceRecordId: id, chunkIndex: 0,
                aggregation: 'average', semanticVariant: 'activity_interval_average',
                calendarDate: new Date(start).toISOString().slice(0, 10), startTimeMs: start, endTimeMs: start };
        });

        const records = chunks.map(chunk => ({ ...healthSourceRecord(), id: chunk.id, metrics: [],
            metricIds: [HEALTH_METRIC_IDS.HeartRate], sampleChunkIds: [chunk.id],
            calendarDate: chunk.calendarDate, startTimeMs: chunk.startTimeMs, endTimeMs: chunk.startTimeMs + 86_399_999 }));

        mockPagedReads(records, chunks);

        const loaded = await service.loadMetricRange('user-1', {
            startDate: '2026-01-01', endDate: '2026-12-31', metricId: HEALTH_METRIC_IDS.HeartRate, includeSamples: false,
        });

        expect(loaded.sampleChunkCount).toBe(Math.min(days, 256));
        expect(loaded.limitReached).toBe(days > 256 ? 'sample_chunks' : null);
        expect(new Set(loaded.result.observations.map(o => o.calendarDate)).size).toBe(days > 256 ? 255 : days);
        expect(loaded.result.observations).toHaveLength((days > 256 ? 255 : days) * 3);

        const calls = vi.mocked(getDocsFromServer).mock.calls.map(([target]) => target as unknown as {
            collectionRef: { path: string[] }; constraints: Array<{ type: string; field?: string; operator?: string; value: unknown }>;
        }).filter(target => target.collectionRef.path.at(-1) === 'healthSampleChunks');

        for (const call of calls) {
            const start = call.constraints.find(c => c.field === 'calendarDate' && c.operator === '>=')!.value;
            const end = call.constraints.find(c => c.field === 'calendarDate' && c.operator === '<=')!.value;
            expect(Date.parse(String(end)) - Date.parse(String(start))).toBeLessThanOrEqual(30 * 86_400_000);
            expect(call.constraints.find(c => c.type === 'limit')!.value).toBe(9);
        }
    });

    it('omits the whole unfinished day when long-range samples reach the point budget', async () => {
        const chunks = Array.from({ length: 70 }, (_, index) => ({
            ...healthSampleChunk(`chunk-${index.toString().padStart(3, '0')}`, 1440),
            aggregation: 'average', semanticVariant: 'activity_interval_average',
        }));

        const record = { ...healthSourceRecord(), metrics: [], metricIds: [HEALTH_METRIC_IDS.HeartRate],
            sampleChunkIds: chunks.map(chunk => chunk.id) };

        mockPagedReads([record], chunks);

        const loaded = await service.loadMetricRange('user-1', {
            startDate: '2026-01-01', endDate: '2026-12-31', metricId: HEALTH_METRIC_IDS.HeartRate, includeSamples: false,
        });

        expect(loaded.limitReached).toBe('sample_points');
        expect(loaded.result.pageInfo.sampleAggregateComplete).toBe(false);
        expect(loaded.result.observations).toEqual([]);
    });

    it('does not change short-range summary-only requests used outside the explorer', async () => {
        const record = { ...healthSourceRecord(), metrics: [], metricIds: [HEALTH_METRIC_IDS.HeartRate] };
        mockPagedReads([record], [healthSampleChunk('chunk-0', 3)]);

        const loaded = await service.loadMetricRange('user-1', {
            startDate: '2026-01-01', endDate: '2026-01-14', metricId: HEALTH_METRIC_IDS.HeartRate, includeSamples: false,
        });

        expect(loaded.sampleChunkCount).toBe(0);
        expect(getDocsFromServer).toHaveBeenCalledTimes(1);
    });

    it('loads a 90-day app sample window through shared 31-day Firestore pages', async () => {
        const record = healthSourceRecord();
        record.metrics = [];
        record.metricIds = [HEALTH_METRIC_IDS.StressState];
        record.sampleChunkIds = ['chunk-0'];

        const chunk = {
            ...healthSampleChunk('chunk-0', 3),
            metricId: HEALTH_METRIC_IDS.StressState,
            valueType: HEALTH_VALUE_TYPES.Category,
            canonicalUnit: HEALTH_UNITS.Category,
            nativeUnit: HEALTH_UNITS.Category,
            nativeValues: ['relaxing', 'active', 'stressful'],
            canonicalValues: ['relaxing', 'active', 'stressful'],
        } as HealthSampleChunk;

        mockPagedReads([record], [chunk]);

        const loaded = await service.loadMetricRange('user-1', {
            startDate: '2026-01-01', endDate: '2026-03-31',
            metricId: HEALTH_METRIC_IDS.StressState, includeSamples: true,
        });

        expect(loaded.result.query).toMatchObject({
            startDate: '2026-01-01', endDate: '2026-03-31', includeSamples: true,
        });
        expect(loaded.result.sampleChunks).toHaveLength(1);

        const chunkCalls = vi.mocked(getDocsFromServer).mock.calls.map(([target]) => target as unknown as {
            collectionRef: { path: string[] };
            constraints: Array<{ field?: string; operator?: string; value: unknown }>;
        }).filter(target => target.collectionRef.path.at(-1) === 'healthSampleChunks');

        expect(chunkCalls).toHaveLength(3);

        for (const call of chunkCalls) {
            const start = call.constraints.find(c => c.field === 'calendarDate' && c.operator === '>=')!.value;
            const end = call.constraints.find(c => c.field === 'calendarDate' && c.operator === '<=')!.value;
            expect(Date.parse(String(end)) - Date.parse(String(start))).toBeLessThanOrEqual(30 * 86_400_000);
        }
    });

    it('keeps sample chunks whole at the aggregate point cap', async () => {
        const record = {
            ...healthSourceRecord(),
            metrics: [],
            metricIds: [HEALTH_METRIC_IDS.HeartRate],
            sampleChunkIds: ['sample-series'],
        } as HealthSourceRecord;

        const chunks = Array.from({ length: 70 }, (_, index) =>
            healthSampleChunk(`chunk-${index.toString().padStart(3, '0')}`, 1_440));

        mockPagedReads([record], chunks);

        const loaded = await service.loadMetricRange('user-1', {
            startDate: '2026-01-01',
            endDate: '2026-01-01',
            metricId: HEALTH_METRIC_IDS.HeartRate,
            includeSamples: true,
        });

        expect(loaded.limitReached).toBe('sample_points');
        expect(loaded.sampleChunkCount).toBe(69);
        expect(loaded.samplePointCount).toBe(99_360);
        expect(loaded.providers).toEqual([HEALTH_PROVIDERS.GarminAPI]);
        expect(loaded.sampleBackedProviders).toEqual([HEALTH_PROVIDERS.GarminAPI]);
        expect(loaded.result.pageInfo).toMatchObject({
            samplesTruncated: true,
            sampleAggregateComplete: false,
        });
    });

    it('stops at the sample-chunk cap before accepting a partial next chunk', async () => {
        const record = {
            ...healthSourceRecord(),
            metrics: [],
            metricIds: [HEALTH_METRIC_IDS.HeartRate],
            sampleChunkIds: ['sample-series'],
        } as HealthSourceRecord;

        const chunks = Array.from({ length: 257 }, (_, index) =>
            healthSampleChunk(`chunk-${index.toString().padStart(3, '0')}`, 1));

        mockPagedReads([record], chunks);

        const loaded = await service.loadMetricRange('user-1', {
            startDate: '2026-01-01',
            endDate: '2026-01-01',
            metricId: HEALTH_METRIC_IDS.HeartRate,
            includeSamples: true,
        });

        expect(loaded).toMatchObject({
            limitReached: 'sample_chunks',
            sampleChunkCount: 256,
            samplePointCount: 256,
        });
        expect(loaded.result.pageInfo).toMatchObject({
            samplesTruncated: true,
            sampleAggregateComplete: false,
        });
    });

    it('stops before the cumulative serialized-data budget is exceeded', async () => {
        const record = healthSourceRecord();
        const payload = 'x'.repeat(1_000_000);

        const records = Array.from({ length: 18 }, (_, index) => ({
            ...record,
            id: `record-${index.toString().padStart(2, '0')}`,
            source: {
                ...record.source,
                sourceRecordType: payload,
                sourceRecordKey: `record-${index}`,
                revision: { order: index, token: `token-${index}`, digest: `digest-${index}` },
            },
        } as HealthSourceRecord));

        mockPagedReads(records);

        const loaded = await service.loadMetricRange('user-1', {
            startDate: '2026-01-01',
            endDate: '2026-01-01',
            metricId: HEALTH_METRIC_IDS.Steps,
            includeSamples: false,
        });

        expect(loaded.limitReached).toBe('serialized_bytes');
        expect(loaded.sourceRecordCount).toBeLessThan(records.length);
        expect(loaded.serializedBytes).toBeLessThanOrEqual(16 * 1024 * 1024);
        expect(loaded.result.pageInfo.sourceRecordAggregateComplete).toBe(false);
    });

    it('drops stale sample revisions after all source and chunk pages are loaded', async () => {
        const record = {
            ...healthSourceRecord(),
            metrics: [],
            metricIds: [HEALTH_METRIC_IDS.HeartRate],
            sampleChunkIds: ['sample-series'],
        } as HealthSourceRecord;

        const current = healthSampleChunk('chunk-1', 4);
        const stale = healthSampleChunk('chunk-2', 4);
        stale.revision = { order: 0, token: 'stale', digest: 'stale' };
        mockPagedReads([record], [current, stale]);

        const loaded = await service.loadMetricRange('user-1', {
            startDate: '2026-01-01',
            endDate: '2026-01-01',
            metricId: HEALTH_METRIC_IDS.HeartRate,
            includeSamples: true,
        });

        expect(loaded.result.sampleChunks.map(chunk => chunk.id)).toEqual(['chunk-1']);
        expect(loaded.result.pageInfo).toMatchObject({
            sampleRevisionMismatchCount: 1,
            sampleAggregateComplete: false,
        });
    });

    it('returns an ownerless empty aggregate without Firestore reads', async () => {
        const loaded = await service.loadMetricRange(null, {
            startDate: '2026-01-01',
            endDate: '2026-01-01',
            metricId: HEALTH_METRIC_IDS.RestingHeartRate,
            includeSamples: false,
        });

        expect(loaded.result.observations).toEqual([]);
        expect(getDocsFromServer).not.toHaveBeenCalled();
    });
});
