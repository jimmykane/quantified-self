import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, Subject, of } from 'rxjs';
import { createHash, webcrypto } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Auth } from 'app/firebase/auth';
import { Firestore } from 'app/firebase/firestore';
import { ActivityTypes, DataHeartRate, EventImporterJSON, Stream, XAxisTypes, type User } from '@sports-alliance/sports-lib';
import { benchmarkSourceManifest } from '@shared/benchmark-evidence-snapshot';
import { benchmarkSavedAnalysisSchema } from '@shared/benchmark-analysis';
import { AppBenchmarkService } from './app.benchmark.service';
import { AppEventService } from './app.event.service';
import { AppFunctionsService } from './app.functions.service';
import { BenchmarkAnalysisService } from './benchmark-analysis.service';

interface TestUser { uid: string }

function setup() {
  const users$ = new BehaviorSubject<TestUser | null>(null);

  const auth = {
    get currentUser() { return users$.value; },
    onAuthStateChanged(next: (user: TestUser | null) => void) {
      const subscription = users$.subscribe(next);

      return () => subscription.unsubscribe();
    },
  };

  const state$ = new Subject<boolean>();

  const observeSavedBenchmarkAnalysis = vi.fn(() => state$);
  const getEventActivitiesAndAllStreams = vi.fn();
  const call = vi.fn();
  TestBed.configureTestingModule({ providers: [
    BenchmarkAnalysisService,
    { provide: Auth, useValue: auth }, { provide: Firestore, useValue: {} },
    { provide: AppEventService, useValue: { observeSavedBenchmarkAnalysis, getEventActivitiesAndAllStreams } }, { provide: AppBenchmarkService, useValue: {} },
    { provide: AppFunctionsService, useValue: { call } },
  ] });

  function authenticate(uid: string | null) { users$.next(uid ? { uid } : null); }

  return { service: TestBed.inject(BenchmarkAnalysisService), state$, authenticate, observeSavedBenchmarkAnalysis, getEventActivitiesAndAllStreams, call };
}

afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); });

describe('BenchmarkAnalysisService saved status', () => {
  it('uses the owner backend freshness decision even when the source revision did not change', async () => {
    const { service, authenticate, call } = setup();
    authenticate('owner');
    // SAFETY: this service read path consumes only the synthetic user's uid.
    const user = { uid: 'owner' } as User;
    call.mockResolvedValueOnce({ data: { status: 'current', sourceRevision: 7, pending: false, result: null, savedReportCurrent: false } });
    call.mockResolvedValueOnce({ data: { status: 'historical', sourceRevision: 7, pending: false, result: null } });
    expect(await service.load(user, 'comparison')).toMatchObject({ status: 'current', sourceRevision: 7, savedReportCurrent: false });
    expect(await service.load(user, 'comparison')).toMatchObject({ status: 'historical', sourceRevision: 7 });
    expect(call).toHaveBeenCalledWith('prepareBenchmarkEvidence', { readinessFor: 'comparison' }, expect.objectContaining({ canExecute: expect.any(Function) }));
  });

  it('pins the hydrated source manifest for generation and rejects replacement recordings for a saved report at the same revision', async () => {
    const { service, authenticate, getEventActivitiesAndAllStreams } = setup();
    vi.stubGlobal('crypto', webcrypto);
    authenticate('owner');
    // SAFETY: this service read path consumes only the synthetic user's uid.
    const user = { uid: 'owner' } as User;
    const startDate = new Date('2026-01-01T10:00:00Z');
    const activityIds = ['first', 'second'];

    const activities = activityIds.map((id, device) => {
      const activity = EventImporterJSON.getActivityFromJSON({
        name: id, startDate: startDate.getTime(), endDate: startDate.getTime() + 120_000, type: ActivityTypes.Running,
        creator: { name: id, devices: [] }, powerMeter: false, trainer: false, stats: {}, laps: [], events: [], intensityZones: [],
        streams: [{ type: DataHeartRate.type, data: Array.from({ length: 121 }, (_, i) => 100 + i % 20 + device) }],
      });

      activity.setID(id);
      activity.addStream(new Stream(XAxisTypes.Time, Array.from({ length: 121 }, (_, i) => startDate.getTime() + i * 1000)));

      return activity;
    });

    const source = { originalFiles: [{ path: 'synthetic-source', generation: '1' }], benchmarkSourceRevision: 7, getActivities: () => activities };
    getEventActivitiesAndAllStreams.mockReturnValue(of(source));
    const expectedDigest = createHash('sha256').update(benchmarkSourceManifest(source)).digest('hex');

    const prepared = await service.prepare(user, { eventId: 'comparison', activityIds, requestId: '00000000-0000-4000-8000-000000000001',
      reference: null, autoAlignTime: false, language: 'en' });

    expect(prepared.request).toMatchObject({ sourceRevision: 7, sourceDigest: expectedDigest });
    expect(prepared.recordings).toHaveLength(2);
    expect(await service.recordings(user, 'comparison', activityIds, 7, expectedDigest)).toMatchObject({ sourceDigest: expectedDigest });

    const { eventId: _eventId, ...request } = prepared.request;

    const report = benchmarkSavedAnalysisSchema.parse({ ...request, version: 1, signature: 'a'.repeat(64), eventCreatedAt: startDate.getTime(), generatedAtMs: startDate.getTime(),
      interpretation: { summary: 'Synthetic agreement', metrics: request.evidence.metrics.map(metric => ({ type: metric.type,
        evidenceIds: [request.evidence.findings.find(finding => finding.type === metric.type)!.id], interpretation: 'Compare readings.' })),
        findings: request.evidence.findings.map(finding => ({ id: finding.id, interpretation: 'Inspect the evidence.' })) } });

    const load = vi.spyOn(service, 'load');
    const readiness = { status: 'current' as const, sourceRevision: 7, pending: false, result: report, savedReportCurrent: true };
    load.mockResolvedValueOnce(readiness);
    load.mockResolvedValueOnce({ ...readiness, result: { ...report, requestId: '00000000-0000-4000-8000-000000000002' } });
    load.mockResolvedValueOnce({ ...readiness, savedReportCurrent: false });

    expect(await service.isSavedReportCurrent(user, 'comparison', report)).toBe(true);
    expect(await service.isSavedReportCurrent(user, 'comparison', report)).toBe(false);
    expect(await service.isSavedReportCurrent(user, 'comparison', report)).toBe(false);
    source.originalFiles[0].generation = '2';
    await expect(service.recordings(user, 'comparison', activityIds, 7, expectedDigest)).rejects.toThrow('recordings changed');
  });

  it('only watches the requested owner and updates after a result is saved', () => {
    const { service, state$, authenticate, observeSavedBenchmarkAnalysis } = setup();
    const statuses: boolean[] = [];
    const sub = service.observeSavedAnalysis('owner', 'comparison').subscribe(saved => statuses.push(saved));
    authenticate('other');
    expect(observeSavedBenchmarkAnalysis).not.toHaveBeenCalled();
    authenticate('owner');
    expect(observeSavedBenchmarkAnalysis).toHaveBeenCalledExactlyOnceWith('owner', 'comparison');
    authenticate('owner');
    expect(observeSavedBenchmarkAnalysis).toHaveBeenCalledTimes(1);
    state$.next(false);
    state$.next(true);
    expect(statuses).toEqual([false, true]);
    authenticate('other');
    expect(state$.observed).toBe(false);
    expect(statuses).toEqual([false, true, false]);
    state$.next(true);
    expect(statuses.at(-1)).toBe(false);
    sub.unsubscribe();
  });

  it('falls back to the generic action if the private result cannot be read', () => {
    const { service, state$, authenticate } = setup();
    authenticate('owner');
    const statuses: boolean[] = [];
    const sub = service.observeSavedAnalysis('owner', 'comparison').subscribe(saved => statuses.push(saved));
    state$.error(new Error('permission denied'));
    expect(statuses).toEqual([false]);
    sub.unsubscribe();
  });
});
