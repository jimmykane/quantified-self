import { BrowserCompatibilityService } from './browser.compatibility.service';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom, from, of, BehaviorSubject, Subject, throwError } from 'rxjs';
import { nightlyHealthAccountKey } from '@shared/nightly-hrv';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Firestore,
  collection,
  collectionData,
  doc,
  docData,
  limit,
  orderBy,
  query,
  where,
  getDocsFromServer,
  startAfter,
} from 'app/firebase/firestore';
import { AppSleepService } from './app.sleep.service';
import { HrvHistoryService } from './hrv-history.service';
import { AppHealthService } from './app.health.service';
import { projectHealthRange } from '@shared/health-query';
import type { HealthSyncState } from '@shared/health';
import { buildDashboardSleepTrendContext } from '../helpers/dashboard-sleep-chart.helper';
import { buildDashboardReadinessSignalsContext } from '../helpers/dashboard-training-insights.helper';

vi.mock('app/firebase/firestore', () => {
  class MockFirestore { }
  return {
    Firestore: MockFirestore,
    documentId: vi.fn(() => "__name__"),
    startAfter: vi.fn((...values) => ({type: "startAfter", values})),
    collection: vi.fn((_firestore, ...path: string[]) => ({ path })),
    collectionData: vi.fn(() => of([])),
    doc: vi.fn((_firestore, ...path: string[]) => ({ path })),
    docData: vi.fn(() => of(undefined)),
    limit: vi.fn((value: number) => ({ type: 'limit', value })),
    orderBy: vi.fn((field: string, direction: string) => ({ type: 'orderBy', field, direction })),
    query: vi.fn((collectionRef: unknown, ...constraints: unknown[]) => ({ collectionRef, constraints })),
    where: vi.fn((field: string, operator: string, value: unknown) => ({ type: 'where', field, operator, value })),
    getDocsFromServer: vi.fn(),
  };
});

describe('AppSleepService', () => {
  let service: AppSleepService;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getDocsFromServer).mockReset();
    vi.mocked(collectionData).mockReturnValue(of([]));
    vi.mocked(docData).mockReturnValue(of(undefined));
    TestBed.configureTestingModule({
      providers: [
        AppSleepService,
        { provide: Firestore, useValue: {} },
        { provide: BrowserCompatibilityService, useValue: { checkWebCryptoSupport: () => true } },
        { provide: AppHealthService, useValue: { watchRange: vi.fn((_uid, q) => of(projectHealthRange([], [], q))), watchSyncStates: vi.fn(() => of([])) } },
      ],
    });
    service = TestBed.inject(AppSleepService);
  });

  it('uses the completed COROS night without opening historical Garmin heart-rate reads', async () => {
    const now = Date.parse('2026-05-17T04:40:00Z');
    const dateNow = vi.spyOn(Date, 'now').mockReturnValue(now);
    const originalOptions = Intl.DateTimeFormat.prototype.resolvedOptions;

    const zone = vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(function (this: Intl.DateTimeFormat) {
      return { ...originalOptions.call(this), timeZone: 'Africa/Johannesburg' };
    });

    try {
      const garmin = Array.from({ length: 60 }, (_, i) => {
        const endTimeMs = Date.parse('2026-05-16T05:00:00Z') - i * 86400000;

        return { id: `garmin-${i}`, userID: 'user-1', source: { provider: 'GarminAPI', providerUserId: 'old-account' },
          sleepDate: new Date(endTimeMs).toISOString().slice(0, 10), startTimeMs: endTimeMs - 28800000,
          endTimeMs, durationSeconds: 28800, isNap: false, score: { value: 80 } };
      });

      const coros = { id: 'coros', userID: 'user-1', source: { provider: 'COROSAPI', providerUserId: 'new-account',
        sourceSessionKey: '20260517:2026-05-16 22:30:00:2026-05-17 05:45:00', receivedAtMs: Date.parse('2026-05-17T04:10:00Z') },
        sleepDate: '2026-05-17', startTimeMs: Date.parse('2026-05-16T22:30:00Z'), endTimeMs: Date.parse('2026-05-17T05:45:00Z'),
        durationSeconds: 26100, timezoneOffsetSeconds: null, isNap: false, vitals: { overnightHrvMs: 42, averageHeartRateBpm: 56 } };

      vi.spyOn(TestBed.inject(HrvHistoryService), 'watch').mockReturnValue(of([]));
      vi.mocked(collectionData).mockReturnValue(of([...garmin, coros]));
      const result = await firstValueFrom(service.watchForDashboard('user-1', now - 60 * 86400000, Number.MAX_SAFE_INTEGER, { heartRateScope: 'readiness' }));
      expect(TestBed.inject(AppHealthService).watchRange).not.toHaveBeenCalled();
      const trend = buildDashboardSleepTrendContext(result);
      const readiness = buildDashboardReadinessSignalsContext({ sleepTrend: trend, nowMs: now });
      expect(readiness).toMatchObject({ latestSleepAtMs: Date.parse('2026-05-17T03:45:00Z'), sleepDurationSeconds: 26100,
        averageHeartRateBpm: 56 });
      expect(trend.latestPoint?.provider).toBe('COROSAPI');
      expect(coros.endTimeMs).toBeGreaterThan(now);

      const native = vi.fn();

      const healthOverview = await firstValueFrom(service.watchForDashboard('user-1', now - 73 * 86400000, Number.MAX_SAFE_INTEGER,
        { heartRateScope: 'latest-source', onNativeSessions: native }));

      expect(native).toHaveBeenCalledOnce();
      expect(native.mock.calls[0][0]).toHaveLength(61);
      expect(healthOverview).toHaveLength(61);
      expect(TestBed.inject(AppHealthService).watchRange).toHaveBeenCalledTimes(4);
    } finally {
      dateNow.mockRestore(); zone.mockRestore();
    }
  });

  it('shares bounded live baseline reads and refreshes them on a committed Garmin sync', async () => {
    const now = Date.parse('2026-05-17T08:00:00Z');
    const dateNow = vi.spyOn(Date, 'now').mockReturnValue(now);

    const nights = Array.from({ length: 60 }, (_, i) => {
      const endTimeMs = Date.parse('2026-05-17T05:00:00Z') - i * 86400000;

      return { id: `garmin-${i}`, userID: 'user-1', source: { provider: 'GarminAPI', providerUserId: 'account' },
        sleepDate: new Date(endTimeMs).toISOString().slice(0, 10), startTimeMs: endTimeMs - 28800000,
        endTimeMs, durationSeconds: 28800, isNap: false, score: { value: 80 }, vitals: { averageHrvMs: 44 } };
    });

    const health = TestBed.inject(AppHealthService);
    const states = new BehaviorSubject<HealthSyncState[]>([{ provider: 'GarminAPI', lastSyncedAtMs: 1, updatedAtMs: 1, status: 'ready' }]);
    vi.mocked(health.watchSyncStates).mockReturnValue(states);
    const empty = projectHealthRange([], [], { startDate: '2026-05-16', endDate: '2026-05-17', includeSamples: true });
    const replies: Array<() => void> = [];
    let inFlight = 0;
    let peakInFlight = 0;
    vi.mocked(health.watchRange).mockImplementation(() => from(new Promise<typeof empty>(resolve => {
      inFlight++;
      peakInFlight = Math.max(peakInFlight, inFlight);
      replies.push(() => { inFlight--; resolve(empty); });
    })));
    vi.mocked(collectionData).mockReturnValue(of(nights));
    const values: unknown[] = [];

    const subscriptions = [0, 1].map(() => service.watchForDashboard('user-1', now - 60 * 86400000,
      Number.MAX_SAFE_INTEGER, { heartRateScope: 'readiness' }).subscribe(sessions => values.push(sessions.length)));

    try {
      await vi.waitFor(() => expect(replies).toHaveLength(4));
      expect(health.watchSyncStates).toHaveBeenCalledOnce();
      expect(health.watchRange).toHaveBeenCalledWith('user-1', expect.anything(), { serverRead: true, confirmFreshness: undefined });

      // Server reads cannot be cancelled by unsubscribing. Coalesce newer sync states while they settle.
      states.next([{ provider: 'GarminAPI', lastSyncedAtMs: 2, updatedAtMs: 2, status: 'ready' }]);
      states.next([{ provider: 'GarminAPI', lastSyncedAtMs: 3, updatedAtMs: 3, status: 'ready' }]);
      expect(replies).toHaveLength(4);

      for (let index = 0; index < 18; index++) {
        await vi.waitFor(() => expect(replies.length).toBeGreaterThan(index));
        expect(replies.length).toBeLessThanOrEqual(18);
        replies[index]();
      }

      await vi.waitFor(() => expect(values).toEqual([60, 60]));
      await vi.waitFor(() => expect(replies).toHaveLength(22));

      for (let index = 18; index < 36; index++) {
        await vi.waitFor(() => expect(replies.length).toBeGreaterThan(index));
        replies[index]();
      }

      await vi.waitFor(() => expect(values).toEqual([60, 60, 60, 60]));
      expect(replies).toHaveLength(36);
      expect(peakInFlight).toBe(4);
      expect(inFlight).toBe(0);
    } finally {
      subscriptions.forEach(sub => sub.unsubscribe()); dateNow.mockRestore();
    }

    expect(states.observed).toBe(false);
  });

  it.each([false, true])('bounds pending ranges when a replacement Sleep snapshot changes the date range: %s', async dateRangeChanged => {
    const start = Date.parse('2026-09-01T22:00:00Z');

    const nights = Array.from({ length: 10 }, (_, index) => ({ id: `night-${index}`, userID: 'user-1',
      source: { provider: 'GarminAPI', providerUserId: 'account' }, sleepDate: `2026-09-${String(index + 2).padStart(2, '0')}`,
      startTimeMs: start + index * 86_400_000, endTimeMs: start + index * 86_400_000 + 28_800_000,
      durationSeconds: 28_800, isNap: false, score: { value: 80 }, vitals: { averageHrvMs: 44 } }));

    const sleep$ = new BehaviorSubject(nights);
    vi.mocked(collectionData).mockReturnValue(sleep$);
    vi.spyOn(TestBed.inject(HrvHistoryService), 'watch').mockReturnValue(of([]));
    const health = TestBed.inject(AppHealthService);
    const empty = projectHealthRange([], [], { startDate: '2026-09-01', endDate: '2026-09-01', includeSamples: true });
    const replies: Array<() => void> = [];
    let inFlight = 0;
    let peakInFlight = 0;
    vi.mocked(health.watchRange).mockImplementation(() => from(new Promise<typeof empty>(resolve => {
      inFlight++;
      peakInFlight = Math.max(peakInFlight, inFlight);
      replies.push(() => { inFlight--; resolve(empty); });
    })));
    const scores: Array<number | undefined> = [];

    const subscription = service.watchForDashboard('user-1', start - 30 * 86_400_000, nights.at(-1)!.endTimeMs)
      .subscribe(sessions => scores.push(sessions[0].score?.value));

    try {
      await vi.waitFor(() => expect(replies).toHaveLength(4));
      const shift = dateRangeChanged ? 30 * 86_400_000 : 0;
      sleep$.next(nights.map(night => ({ ...night, score: { value: 91 }, startTimeMs: night.startTimeMs - shift,
        endTimeMs: night.endTimeMs - shift, sleepDate: new Date(night.endTimeMs - shift).toISOString().slice(0, 10) })));
      expect(replies).toHaveLength(4);
      const expectedReads = dateRangeChanged ? 17 : 13;

      for (let index = 0; index < expectedReads; index++) {
        await vi.waitFor(() => expect(replies.length).toBeGreaterThan(index));
        replies[index]();
      }

      await vi.waitFor(() => expect(scores).toEqual([91]));
      expect(health.watchRange).toHaveBeenCalledTimes(expectedReads);
      expect(peakInFlight).toBe(4);
      expect(inFlight).toBe(0);
    } finally {
      subscription.unsubscribe();
    }
  });

  it('updates calculated overnight HR when stored Garmin samples arrive, and clears it if coverage disappears', async () => {
    const start = Date.parse('2026-10-14T22:00:00Z'), end = start + 28_800_000;
    const accountKey = await nightlyHealthAccountKey('user-1', 'GarminAPI', 'provider-account');
    vi.mocked(collectionData).mockReturnValue(of([{ userID: 'user-1', source: { provider: 'GarminAPI', providerUserId: 'provider-account' },
      sleepDate: '2026-10-15', startTimeMs: start, endTimeMs: end, durationSeconds: 28800, isNap: false, vitals: { averageHrvMs: 44 } }]));
    const empty = projectHealthRange([], [], { startDate: '2026-10-14', endDate: '2026-10-15', includeSamples: true });
    const health$ = new BehaviorSubject(empty);
    vi.mocked(TestBed.inject(AppHealthService).watchRange).mockReturnValue(health$);
    const values: Array<{ hr: number | undefined; hrv: number | null | undefined; calculated: boolean }> = [];

    const sub = service.watchForDashboard('user-1', start, end).subscribe(sessions => values.push({
      hr: sessions[0].vitals?.averageHeartRateBpm, hrv: sessions[0].vitals?.averageHrvMs, calculated: !!sessions[0].qsCalculatedHeartRate,
    }));

    await vi.waitFor(() => expect(values.at(-1)).toEqual({ hr: undefined, hrv: 44, calculated: false }));
    health$.next({ ...empty, sampleChunks: [{ userID: 'user-1', schemaVersion: 1, provider: 'GarminAPI', accountKey, metricId: 'heart_rate',
      valueType: 'number', aggregation: 'representative_sample', semanticVariant: 'daily_15_second', seriesKey: 'heart_rate_15_second_representative',
      origin: 'recorded', recordingMethod: 'device', normalizationStatus: 'canonical', canonicalUnit: 'bpm', startTimeMs: start + 15_000, endTimeMs: end,
      offsetMs: Array.from({ length: 1920 }, (_, i) => i * 15_000), canonicalValues: Array(1920).fill(60) } as never] });
    await vi.waitFor(() => expect(values.at(-1)).toEqual({ hr: 60, hrv: 44, calculated: true }));
    health$.next(empty);
    await vi.waitFor(() => expect(values.at(-1)).toEqual({ hr: undefined, hrv: 44, calculated: false }));
    sub.unsubscribe(); expect(health$.observed).toBe(false);
  });

  it.each([false, true])('updates HRV without restarting HR listeners (HR read fails: %s)', async hrReadFails => {
    const start = Date.parse('2026-09-10T22:00:00Z'), end = start + 28800000;

    if (hrReadFails) vi.mocked(TestBed.inject(AppHealthService).watchRange).mockImplementation(() => throwError(() => new Error('offline')));
    const health$ = new BehaviorSubject<unknown[]>([]);
    const accountKey = await nightlyHealthAccountKey('user-1', 'GarminAPI', 'provider-account');
    vi.mocked(collectionData).mockImplementation(q => {
      const path = (q as unknown as {collectionRef: {path: string[]}}).collectionRef.path;

      return path.at(-1) === 'healthSourceRecords' ? health$ : of([{id: 'sleep', userID: 'user-1', source: {provider: 'GarminAPI', providerUserId: 'provider-account'},
        sleepDate: '2026-09-11', startTimeMs: start, endTimeMs: end, durationSeconds: 28800, isNap: false}]);
    });
    const values: unknown[] = [];
    const sub = service.watchForDashboard('user-1', start, end).subscribe(sessions => values.push(sessions[0].vitals?.overnightHrvMs));
    await vi.waitFor(() => expect(values).toEqual([undefined]));
    expect(TestBed.inject(AppHealthService).watchRange).toHaveBeenCalledTimes(4);
    health$.next([{id: 'hrv', userID: 'user-1', schemaVersion: 1, kind: 'interval_summary', source: {provider: 'GarminAPI', accountKey},
      calendarDate: '2026-09-11', startTimeMs: start, endTimeMs: end, metrics: [{kind: 'value', metricId: 'heart_rate_variability', valueType: 'number',
        aggregation: 'average', semanticVariant: 'overnight_rmssd', origin: 'provider_summary', recordingMethod: 'provider_calculated', normalizationStatus: 'canonical', canonical: {value: 44, unit: 'ms'}}]}]);
    await vi.waitFor(() => expect(values).toEqual([undefined, 44]));
    expect(TestBed.inject(AppHealthService).watchRange).toHaveBeenCalledTimes(4);
    health$.next([]);
    await vi.waitFor(() => expect(values).toEqual([undefined, 44, undefined]));
    expect(TestBed.inject(AppHealthService).watchRange).toHaveBeenCalledTimes(4);
    sub.unsubscribe();
  });

  it('pages bounded native summaries without starting optional HRV enrichment', async () => {
    const start = Date.parse('2026-09-01T00:00:00Z'), end = Date.parse('2026-10-15T00:00:00Z');

    const docs = Array.from({ length: 33 }, (_, i) => ({ id: `night-${i}`, data: () => ({
      startTimeMs: start + i * 1000, endTimeMs: start + i * 1000 + 800, source: { provider: 'GarminAPI' },
    }) }));

    vi.mocked(getDocsFromServer).mockResolvedValueOnce({ docs, size: 33 } as never)
      .mockResolvedValueOnce({ docs: docs.slice(32), size: 1 } as never);
    const loaded = await service.loadSummaryRange('owner', start, end, () => true);
    expect(loaded.complete).toBe(true); expect(loaded.sessions).toHaveLength(33);
    expect(limit).toHaveBeenCalledWith(33); expect(startAfter).toHaveBeenCalledWith(docs[31]);
    expect(collectionData).not.toHaveBeenCalled();
  });
  it('returns incomplete native summaries at the record budget, not an apparently complete result', async () => {
    const docs = Array.from({ length: 33 }, (_, i) => ({ id: `night-${i}`, data: () => ({ startTimeMs: 10, endTimeMs: 20 }) }));
    vi.mocked(getDocsFromServer).mockResolvedValue({ docs, size: 33 } as never);
    const loaded = await service.loadSummaryRange('owner', 1, 100, () => true);
    expect(loaded).toMatchObject({ complete: false, limitReached: 'records' });
    expect(loaded.sessions).toHaveLength(512); expect(getDocsFromServer).toHaveBeenCalledTimes(16);
  });
  it('fences paging and propagates failures rather than silently falling back', async () => {
    let current = true;
    vi.mocked(getDocsFromServer).mockImplementationOnce(async () => { current = false; return { docs: [], size: 0 } as never; });
    await expect(service.loadSummaryRange('owner', 1, 100, () => current)).rejects.toThrow('cancelled');
    vi.mocked(getDocsFromServer).mockRejectedValueOnce(new Error('offline'));
    await expect(service.loadSummaryRange('owner', 1, 100, () => true)).rejects.toThrow('offline');
    await expect(service.loadSummaryRange('owner', 1, 100 * 86_400_000, () => true)).rejects.toThrow('Invalid');
  });
  it('reports a byte-limited read without using partial evidence as complete', async () => {
    const docs = [{ id: 'large', data: () => ({ startTimeMs: 10, endTimeMs: 20, providerFields: { value: 'é'.repeat(4_200_000) } }) }];
    vi.mocked(getDocsFromServer).mockResolvedValueOnce({ docs, size: 1 } as never);
    expect(await service.loadSummaryRange('owner', 1, 100, () => true)).toMatchObject({ sessions: [], complete: false, limitReached: 'bytes' });
  });

  it('listens beyond the first Health page and disposes every page', async () => {
    const start = Date.parse('2026-09-10T22:00:00Z'), end = start + 28800000;
    const accountKey = await nightlyHealthAccountKey('user-1', 'GarminAPI', 'provider-account');

    const hrv = {id: 'z-matching', userID: 'user-1', schemaVersion: 1, kind: 'interval_summary',
      source: {provider: 'GarminAPI', accountKey}, calendarDate: '2026-09-11', startTimeMs: start, endTimeMs: end,
      metrics: [{kind: 'value', metricId: 'heart_rate_variability', valueType: 'number', aggregation: 'average',
        semanticVariant: 'overnight_rmssd', origin: 'provider_summary', recordingMethod: 'provider_calculated',
        normalizationStatus: 'canonical', canonical: {value: 44, unit: 'ms'}}]};

    const first$ = new BehaviorSubject([...Array.from({length: 32}, (_, i) => ({...hrv, id: `a-${i}`, source: {...hrv.source, accountKey: 'other-account'}})), hrv]);
    const second$ = new BehaviorSubject([hrv]);
    vi.mocked(collectionData).mockImplementation(rawQuery => {
      const q = rawQuery as unknown as {collectionRef: {path: string[]}; constraints: Array<{type: string}>};

      if (q.collectionRef.path.at(-1) !== 'healthSourceRecords') return of([{id: 'sleep', source: {provider: 'GarminAPI', providerUserId: 'provider-account'},
        sleepDate: '2026-09-11', startTimeMs: start, endTimeMs: end, durationSeconds: 28800, isNap: false}]);

      return q.constraints.some(c => c.type === 'startAfter') ? second$ : first$;
    });
    const values: unknown[] = [];
    const sub = service.watchForDashboard('user-1', start, end).subscribe(sessions => values.push(sessions[0].vitals?.overnightHrvMs));
    await vi.waitFor(() => expect(values).toEqual([44]));
    expect(limit).toHaveBeenCalledWith(33);
    expect(second$.observed).toBe(true);
    second$.next([]);
    await vi.waitFor(() => expect(values).toEqual([44, undefined]));
    sub.unsubscribe();
    expect(first$.observed).toBe(false);
    expect(second$.observed).toBe(false);
  });

  it('keeps native Sleep evidence if the optional Health read fails', async () => {
    const start = Date.parse('2026-09-10T22:00:00Z'), end = start + 28800000;
    vi.mocked(collectionData).mockImplementation(rawQuery => {
      const q = rawQuery as unknown as {collectionRef: {path: string[]}};

      return q.collectionRef.path.at(-1) === 'healthSourceRecords' ? throwError(() => new Error('offline'))
        : of([{id: 'sleep', source: {provider: 'GarminAPI', providerUserId: 'provider-account'}, sleepDate: '2026-09-11',
          startTimeMs: start, endTimeMs: end, durationSeconds: 28800, isNap: false, vitals: {averageHeartRateBpm: 50}}]);
    });
    const result = await firstValueFrom(service.watchForDashboard('user-1', start, end));
    expect(result[0].durationSeconds).toBe(28800);
    expect(result[0].vitals).toEqual({averageHeartRateBpm: 50});
  });

  it('waits for every HRV page and heart-rate enrichment before completing a server Sleep range', async () => {
    const start = Date.parse('2026-09-10T22:00:00Z'), end = start + 28_800_000;
    const accountKey = await nightlyHealthAccountKey('user-1', 'GarminAPI', 'provider-account');

    const session = { id: 'sleep', userID: 'user-1', source: { provider: 'GarminAPI', providerUserId: 'provider-account' },
      sleepDate: '2026-09-11', startTimeMs: start, endTimeMs: end, durationSeconds: 28_800, isNap: false };

    const hrv = { id: 'z-matching', userID: 'user-1', schemaVersion: 1, kind: 'interval_summary',
      source: { provider: 'GarminAPI', accountKey }, calendarDate: '2026-09-11', startTimeMs: start, endTimeMs: end,
      metrics: [{ kind: 'value', metricId: 'heart_rate_variability', valueType: 'number', aggregation: 'average',
        semanticVariant: 'overnight_rmssd', origin: 'provider_summary', recordingMethod: 'provider_calculated',
        normalizationStatus: 'canonical', canonical: { value: 44, unit: 'ms' } }] };

    const page = [...Array.from({ length: 32 }, (_, index) => ({ ...hrv, id: `a-${index}`, source: { ...hrv.source, accountKey: 'other' } })), hrv];
    let finishHrv!: () => void;
    vi.mocked(getDocsFromServer).mockImplementation(rawQuery => {
      const q = rawQuery as unknown as { collectionRef: { path: string[] }; constraints: Array<{ type: string }> };

      if (q.collectionRef.path.at(-1) === 'sleepSessions') return Promise.resolve({ docs: [{ id: 'sleep', data: () => session }] } as never);

      if (!q.constraints.some(c => c.type === 'startAfter')) return Promise.resolve({ docs: page.map(record => ({ id: record.id, data: () => record })) } as never);

      return new Promise(resolve => { finishHrv = () => resolve({ docs: [{ id: hrv.id, data: () => hrv }] } as never); });
    });
    const empty = projectHealthRange([], [], { startDate: '2026-09-10', endDate: '2026-09-11', includeSamples: true });
    const heartRateServer$ = new Subject<typeof empty>();
    vi.mocked(TestBed.inject(AppHealthService).watchRange).mockImplementation((_uid, _query, options) =>
      options?.serverRead ? heartRateServer$ : of(empty));
    const resolved = vi.fn();

    const result = firstValueFrom(service.watchForDashboard('user-1', start, end, { serverRead: true }))
      .then(value => { resolved();

        return value; });

    await vi.waitFor(() => expect(getDocsFromServer).toHaveBeenCalledTimes(3));
    expect(resolved).not.toHaveBeenCalled();
    finishHrv();
    await vi.waitFor(() => expect(startAfter).toHaveBeenCalledWith('2026-09-11', 'a-31'));
    expect(resolved).not.toHaveBeenCalled();
    heartRateServer$.next({ ...empty, sampleChunks: [{ userID: 'user-1', schemaVersion: 1, provider: 'GarminAPI', accountKey,
      metricId: 'heart_rate', valueType: 'number', aggregation: 'representative_sample', semanticVariant: 'daily_15_second',
      seriesKey: 'heart_rate_15_second_representative', origin: 'recorded', recordingMethod: 'device', normalizationStatus: 'canonical',
      canonicalUnit: 'bpm', startTimeMs: start + 15_000, endTimeMs: end, offsetMs: Array.from({ length: 1920 }, (_, i) => i * 15_000),
      canonicalValues: Array(1920).fill(60) } as never] });
    heartRateServer$.complete();
    expect((await result)[0].vitals).toMatchObject({ overnightHrvMs: 44, averageHeartRateBpm: 60, minimumHeartRateBpm: 60 });
    expect(TestBed.inject(AppHealthService).watchRange).toHaveBeenCalledTimes(4);
    expect(collectionData).not.toHaveBeenCalled();
    expect(heartRateServer$.observed).toBe(false);
  });

  it('does not reuse a cache-first live HRV stream for a shared server read', async () => {
    const history = TestBed.inject(HrvHistoryService);
    const cached$ = new BehaviorSubject([]);
    vi.mocked(collectionData).mockReturnValue(cached$);
    const live = history.watch('owner', '2026-09-01', '2026-09-11').subscribe();
    const record = { id: 'older-night', calendarDate: '2026-09-01' };
    vi.mocked(getDocsFromServer).mockResolvedValueOnce({ docs: [{ id: record.id, data: () => record }] } as never);
    const reads = [0, 1].map(() => firstValueFrom(history.watch('owner', '2026-09-01', '2026-09-11', { serverRead: true })));
    expect(await Promise.all(reads)).toEqual([[record], [record]]);
    expect(getDocsFromServer).toHaveBeenCalledOnce();
    expect(collectionData).toHaveBeenCalledOnce();
    expect(cached$.observed).toBe(true);
    live.unsubscribe();
    expect(cached$.observed).toBe(false);
  });

  it.each([false, true])('bounds one-shot overnight HR reads and releases pending work (read fails: %s)', async readFails => {
    const start = Date.parse('2026-09-01T22:00:00Z');

    const nights = Array.from({ length: 10 }, (_, index) => ({ id: `night-${index}`, userID: 'user-1',
      source: { provider: 'GarminAPI', providerUserId: 'account' }, sleepDate: `2026-09-${String(index + 2).padStart(2, '0')}`,
      startTimeMs: start + index * 86_400_000, endTimeMs: start + index * 86_400_000 + 28_800_000,
      durationSeconds: 28_800, isNap: false, vitals: { averageHrvMs: 44 } }));

    vi.mocked(getDocsFromServer).mockResolvedValueOnce({ docs: nights.map(night => ({ id: night.id, data: () => night })) } as never);
    const empty = projectHealthRange([], [], { startDate: '2026-09-01', endDate: '2026-09-01', includeSamples: true });
    const replies: Subject<typeof empty>[] = [];
    const health = TestBed.inject(AppHealthService);
    vi.mocked(health.watchRange).mockImplementation(() => {
      const reply = new Subject<typeof empty>(); replies.push(reply);

      return reply;
    });
    const resolved = vi.fn();

    const result = firstValueFrom(service.watchForDashboard('user-1', start, nights.at(-1)!.endTimeMs, { serverRead: true }))
      .then(value => { resolved();

        return value; });

    await vi.waitFor(() => expect(health.watchRange).toHaveBeenCalled());
    expect(health.watchRange).toHaveBeenCalledTimes(4);
    expect(resolved).not.toHaveBeenCalled();

    if (readFails) {
      replies[0].error(new Error('offline'));
      expect(await result).toHaveLength(10);
      expect(health.watchRange).toHaveBeenCalledTimes(4);
      // Started requests keep their slots until they settle; unstarted requests are cancelled.
      expect(replies.slice(1).every(reply => reply.observed)).toBe(true);
      replies.slice(1).forEach(reply => { reply.next(empty); reply.complete(); });
      expect(health.watchRange).toHaveBeenCalledTimes(4);
      expect(replies.every(reply => !reply.observed)).toBe(true);

      return;
    }

    for (let index = 0; index < replies.length; index++) {
      expect(replies.filter(reply => reply.observed).length).toBeLessThanOrEqual(4);
      replies[index].next(empty); replies[index].complete();
    }

    expect(await result).toHaveLength(10);
    expect(health.watchRange).toHaveBeenCalledTimes(13);
    const dates = vi.mocked(health.watchRange).mock.calls.map(([, query]) => query.startDate);
    expect(new Set(dates).size).toBe(13);
    expect(dates[0]).toBe('2026-08-31');
    expect(dates.at(-1)).toBe('2026-09-12');
    expect(replies.every(reply => !reply.observed)).toBe(true);
    expect(collectionData).not.toHaveBeenCalled();
  });

  it('matches native Sleep to its Health account for highlights without an extra Health read', async () => {
    const start = Date.parse('2026-09-10T22:00:00Z'), end = start + 28800000;

    const session = { id: 'sleep', userID: 'user-1', source: { provider: 'GarminAPI', providerUserId: 'provider-account' },
      sleepDate: '2026-09-11', startTimeMs: start, endTimeMs: end, durationSeconds: 28800, isNap: false,
      vitals: { overnightHrvMs: 33 } };

    vi.mocked(collectionData).mockReturnValue(of([session]));
    const result = await firstValueFrom(service.watchForDashboard('user-1', start, end));
    expect(result[0]).toMatchObject({
      healthAccountKey: await nightlyHealthAccountKey('user-1', 'GarminAPI', 'provider-account'),
      vitals: { overnightHrvMs: 33 },
    });
    expect(session).not.toHaveProperty('healthAccountKey');
    expect(collectionData).toHaveBeenCalledOnce();
  });

  it('returns an empty stream without a user id', async () => {
    await expect(firstValueFrom(service.watchForDashboard('', null, null))).resolves.toEqual([]);
    expect(collection).not.toHaveBeenCalled();
  });

  it('shares exact HRV history listeners, isolates owners and drops them after the last subscriber', () => {
    const records$ = new BehaviorSubject([]);
    vi.mocked(collectionData).mockReturnValue(records$);
    const history = TestBed.inject(HrvHistoryService);
    const first = history.watch('owner', '2026-07-01', '2026-09-11').subscribe();
    const second = history.watch('owner', '2026-07-01', '2026-09-11').subscribe();
    expect(collectionData).toHaveBeenCalledOnce();
    const other = history.watch('other', '2026-07-01', '2026-09-11').subscribe();
    expect(collectionData).toHaveBeenCalledTimes(2);
    first.unsubscribe(); second.unsubscribe(); other.unsubscribe();
    expect(records$.observed).toBe(false);
    const fresh = history.watch('owner', '2026-07-01', '2026-09-11').subscribe();
    expect(collectionData).toHaveBeenCalledTimes(3);
    fresh.unsubscribe();
  });

  it('rejects an overfull HRV page instead of projecting partial data', async () => {
    vi.mocked(collectionData).mockReturnValue(of(Array.from({ length: 34 }, () => ({}))));
    await expect(firstValueFrom(TestBed.inject(HrvHistoryService).watch('owner', '2026-07-01', '2026-09-11')))
      .rejects.toThrow('read limit');
  });

  it('returns false for sleep availability without a user id', async () => {
    await expect(firstValueFrom(service.watchHasAnySleepSession(''))).resolves.toBe(false);
    expect(collection).not.toHaveBeenCalled();
  });

  it('checks sleep availability with a one-document query', async () => {
    vi.mocked(collectionData).mockReturnValue(of([
      { id: 'sleep-1', startTimeMs: 1, endTimeMs: 2 },
    ] as any));

    await expect(firstValueFrom(service.watchHasAnySleepSession('user-1'))).resolves.toBe(true);

    expect(collection).toHaveBeenCalledWith(expect.anything(), 'users', 'user-1', 'sleepSessions');
    expect(limit).toHaveBeenCalledWith(1);
    expect(query).toHaveBeenCalled();
    expect(where).not.toHaveBeenCalled();
    expect(orderBy).not.toHaveBeenCalled();
  });

  it('queries with an overnight buffer and filters sessions by overlap', async () => {
    const start = Date.UTC(2026, 0, 5);
    const end = Date.UTC(2026, 0, 6);
    vi.mocked(collectionData).mockReturnValue(of([
      { id: 'kept-day', startTimeMs: start + 1000, endTimeMs: start + 2000, source: { provider: 'GarminAPI' } },
      { id: 'kept-overnight', startTimeMs: start - (2 * 60 * 60 * 1000), endTimeMs: start + 1, source: { provider: 'SuuntoApp' } },
      { id: 'filtered-before', startTimeMs: start - (20 * 60 * 60 * 1000), endTimeMs: start - 1, source: { provider: 'COROSAPI' } },
    ] as any));

    const sessions = await firstValueFrom(service.watchForDashboard('user-1', start, end));

    expect(collection).toHaveBeenCalledWith(expect.anything(), 'users', 'user-1', 'sleepSessions');
    expect(where).toHaveBeenCalledWith('startTimeMs', '>=', start - (18 * 60 * 60 * 1000));
    expect(where).toHaveBeenCalledWith('startTimeMs', '<=', end);
    expect(orderBy).toHaveBeenCalledWith('startTimeMs', 'desc');
    expect(limit).not.toHaveBeenCalled();
    expect(query).toHaveBeenCalled();
    expect(sessions.map(session => session.id)).toEqual(['kept-overnight', 'kept-day']);
  });

  it('strictly rehydrates new-format sleep aggregates for dashboard consumers', async () => {
    const start = Date.UTC(2026, 0, 5);
    const end = start + (8 * 60 * 60 * 1000);
    vi.mocked(collectionData).mockReturnValue(of([{
      id: 'new-format',
      startTimeMs: start,
      endTimeMs: end,
      stageDurationsSeconds: {},
      source: { provider: 'GarminAPI' },
      sportsLibData: {
        schemaVersion: 1,
        metrics: {
          duration: { 'Sleep Duration': 28_800 },
          deepDuration: { 'Deep Sleep Duration': 3_600 },
          score: { 'Sleep Score': 90 },
          averageHrv: { 'Average Sleep HRV': 62 },
        },
      },
    }] as any));

    const sessions = await firstValueFrom(service.watchForDashboard('user-1', start, end));

    expect(sessions[0]).toMatchObject({
      durationSeconds: 28_800,
      stageDurationsSeconds: { deep: 3_600 },
      score: { value: 90 },
      vitals: { averageHrvMs: 62 },
    });
    expect(sessions[0]).not.toHaveProperty('sportsLibData');
  });

  it('does not cap explicit 90-day windows before client-side sorting and filtering', async () => {
    const end = Date.UTC(2026, 3, 30);
    const start = end - (90 * 24 * 60 * 60 * 1000);

    await firstValueFrom(service.watchForDashboard('user-1', start, end));

    expect(where).toHaveBeenCalledWith('startTimeMs', '>=', start - (18 * 60 * 60 * 1000));
    expect(where).toHaveBeenCalledWith('startTimeMs', '<=', end);
    expect(orderBy).toHaveBeenCalledWith('startTimeMs', 'desc');
    expect(limit).not.toHaveBeenCalled();
    expect(collectionData).toHaveBeenCalledOnce();
    expect(getDocsFromServer).not.toHaveBeenCalled();
  });

  it('loads a complete long range with one server query instead of accepting a short cached history', async () => {
    const start = Date.parse('2025-11-02T00:00:00Z'), end = Date.parse('2026-11-02T00:00:00Z');

    const nights = Array.from({ length: 344 }, (_, index) => ({ id: `night-${index}`,
      userID: 'user-1', source: { provider: 'SuuntoApp', providerUserId: 'account', sourceSessionKey: `night-${index}` },
      sleepDate: new Date(start + index * 86_400_000).toISOString().slice(0, 10),
      startTimeMs: start + index * 86_400_000, endTimeMs: start + index * 86_400_000 + 28_800_000,
      durationSeconds: 28_800, isNap: false, stages: [], stageDurationsSeconds: {},
      vitals: { averageHrvMs: 45 }, createdAtMs: 0, updatedAtMs: 0 }));

    vi.mocked(collectionData).mockReturnValue(of(nights.slice(-66)));
    let finish!: () => void;
    vi.mocked(getDocsFromServer).mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ docs: nights.map(night => ({ id: night.id, data: () => night })) } as never);
    }));
    const resolved = vi.fn();
    const result = firstValueFrom(service.watchForDashboard('user-1', start, end, { serverRead: true }));
    void result.then(resolved);
    await Promise.resolve(); await Promise.resolve();
    expect(resolved).not.toHaveBeenCalled();
    expect(collectionData).not.toHaveBeenCalled();
    expect(getDocsFromServer).toHaveBeenCalledOnce();
    finish();
    const loaded = await result;
    expect(loaded).toHaveLength(344);
    expect(loaded[0].sleepDate).toBe('2025-11-02');
    expect(loaded.at(-1)?.id).toBe('night-343');
    expect(loaded.every(night => night.vitals?.averageHrvMs === 45)).toBe(true);
    expect(limit).not.toHaveBeenCalled();
    expect(where).toHaveBeenCalledWith('startTimeMs', '>=', start - 18 * 3_600_000);
    expect(where).toHaveBeenCalledWith('startTimeMs', '<=', end);
    expect(TestBed.inject(AppHealthService).watchRange).not.toHaveBeenCalled();
  });

  it('propagates a failed server Sleep read without replacing it with cached data', async () => {
    vi.mocked(collectionData).mockReturnValue(of([]));
    vi.mocked(getDocsFromServer).mockRejectedValueOnce(new Error('offline'));
    await expect(firstValueFrom(service.watchForDashboard('user-1', 1, 2, { serverRead: true })))
      .rejects.toThrow('offline');
    expect(collectionData).not.toHaveBeenCalled();
    expect(getDocsFromServer).toHaveBeenCalledOnce();
  });

  it('queries all sleep sessions without applying the fallback limit when start is zero', async () => {
    const end = Date.UTC(2026, 3, 30);
    vi.mocked(collectionData).mockReturnValue(of([
      { id: 'later', startTimeMs: Date.UTC(2026, 0, 2), endTimeMs: Date.UTC(2026, 0, 2, 7), source: { provider: 'SuuntoApp' } },
      { id: 'earlier', startTimeMs: Date.UTC(2026, 0, 1), endTimeMs: Date.UTC(2026, 0, 1, 7), source: { provider: 'SuuntoApp' } },
    ] as any));

    const sessions = await firstValueFrom(service.watchForDashboard('user-1', 0, end));

    expect(where).toHaveBeenCalledWith('startTimeMs', '>=', 0);
    expect(where).toHaveBeenCalledWith('startTimeMs', '<=', end);
    expect(orderBy).toHaveBeenCalledWith('startTimeMs', 'desc');
    expect(limit).not.toHaveBeenCalled();
    expect(sessions.map(session => session.id)).toEqual(['earlier', 'later']);
  });

  it('keeps the fallback query bounded when no explicit start is provided', async () => {
    const end = Date.UTC(2026, 3, 30);

    await firstValueFrom(service.watchForDashboard('user-1', null, end));

    expect(where).toHaveBeenCalledWith('startTimeMs', '>=', end - (90 * 24 * 60 * 60 * 1000) - (18 * 60 * 60 * 1000));
    expect(where).toHaveBeenCalledWith('startTimeMs', '<=', end);
    expect(orderBy).toHaveBeenCalledWith('startTimeMs', 'desc');
    expect(limit).toHaveBeenCalledWith(250);
  });

  it('watches a provider sleep sync state document', async () => {
    vi.mocked(docData).mockReturnValue(of({
      provider: 'SuuntoApp',
      status: 'ready',
      nextBackfillAllowedAtMs: 1_800_000_000_000,
      updatedAtMs: 1_700_000_000_000,
    } as any));

    const state = await firstValueFrom(service.watchSyncState('user-1', 'SuuntoApp'));

    expect(doc).toHaveBeenCalledWith(expect.anything(), 'users', 'user-1', 'sleepSyncState', 'SuuntoApp');
    expect(docData).toHaveBeenCalledWith(expect.anything());
    expect(state?.nextBackfillAllowedAtMs).toBe(1_800_000_000_000);
  });

  it('uses server-confirmed snapshots when sync state controls import admission', async () => {
    await expect(firstValueFrom(service.watchSyncState('user-1', 'SuuntoApp', { waitForServer: true }))).resolves.toBeNull();
    expect(docData).toHaveBeenCalledWith(expect.anything(), { waitForServer: true });
  });
});
