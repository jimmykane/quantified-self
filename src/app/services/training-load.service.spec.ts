import { AppEventSummary } from '@shared/event-summary';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BehaviorSubject, filter, firstValueFrom, of } from 'rxjs';
import { createHash, webcrypto } from 'node:crypto';
import { defaultAppliedTrainingLoadPolicy, type TrainingLoadMetadata } from '@shared/training-load-policy';
import { serializeTrainingLoadSource } from '@shared/training-load-source';
import { collectionData, Firestore, getDoc, runTransaction } from 'app/firebase/firestore';
import { DERIVED_METRIC_SCHEMA_VERSION } from '@shared/derived-metrics';
import { AppUserService } from './app.user.service';
import { TrainingLoadService } from './training-load.service';
import { ActivityCalendarService } from './activity-calendar.service';
import { AppEventService } from './app.event.service';
import type { User } from '@sports-alliance/sports-lib';

vi.mock('app/firebase/firestore', async importOriginal => ({ ...await importOriginal<any>(),
  doc: vi.fn((...parts: any[]) => ({ path: parts.slice(1).join('/') })),
  serverTimestamp: vi.fn(() => 'SERVER_TIME'), runTransaction: vi.fn(), collectionData: vi.fn(), getDoc: vi.fn(),
  collection: vi.fn((...parts: unknown[]) => parts.slice(1).join('/')), query: vi.fn((...parts: unknown[]) => parts),
  where: vi.fn((...parts: unknown[]) => parts), limit: vi.fn(value => value),
}));

describe('TrainingLoadService', () => {
  let service: TrainingLoadService;
  let records: Record<string, any>;
  const update = vi.fn(); const set = vi.fn(); const watchEventDocumentsBy = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('crypto', webcrypto);
    records = { 'users/u/events/e': {}, 'users/u/events/e/metaData/trainingLoad': {
      version: 1, revision: 4, excluded: false, controls: { leg: { override: 22 }, other: { included: false } },
    } };
    vi.mocked(runTransaction).mockImplementation(async (_db, callback: any) => callback({
      get: async (ref: any) => ({ exists: () => !!records[ref.path], data: () => records[ref.path] }), update, set,
    }));
    TestBed.configureTestingModule({ providers: [TrainingLoadService, { provide: Firestore, useValue: {} },
      { provide: AppUserService, useValue: { user$: of({ uid: 'u' }) } },
      ActivityCalendarService, { provide: AppEventService, useValue: { watchEventDocumentsBy } }] });
    service = TestBed.inject(TrainingLoadService);
  });
  afterEach(() => vi.unstubAllGlobals());

  function capacitySnapshot() {
    const now = Date.now();

    return { status: 'ready', schemaVersion: DERIVED_METRIC_SCHEMA_VERSION, metricKind: 'training_capacity',
      payload: { dayBoundary: 'UTC', excludesMergedEvents: true, asOfDayMs: Math.floor(now / 86400000) * 86400000,
        disciplines: ['running', 'cycling'].map(discipline => ({ discipline, importedVo2Max: null, referenceVo2Max: null,
          ftpSetting: discipline === 'running' ? null : { kind: 'ftp-setting', value: 222,
            provenance: 'imported-activity-stat', firstSeenAtMs: now - 86400000, lastSeenAtMs: now - 86400000,
            observationCount: 3, sourceKey: 'garmin', previousValue: null, previousAtMs: null,
            previousSourceKey: null, changePct: null } })) } };
  }

  it('reads one existing capacity snapshot for FTP suggestions, with no activity queries, writes or rebuilds', async () => {
    const data = capacitySnapshot(), before = JSON.stringify(data);
    vi.mocked(getDoc, { partial: true }).mockResolvedValue({ data: () => data });
    expect(await service.readFtpSuggestions('u')).toMatchObject({ cycling: { value: 222, displayText: '222 watt' } });
    expect(getDoc).toHaveBeenCalledExactlyOnceWith({ path: 'users/u/derivedMetrics/training_capacity' });
    expect(collectionData).not.toHaveBeenCalled(); expect(runTransaction).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled(); expect(update).not.toHaveBeenCalled();
    expect(JSON.stringify(data)).toBe(before);
  });
  it.each(['missing', 'stale', 'yesterday', 'queued', 'building', 'failed', 'schema', 'kind', 'payload', 'calculated-ftp'])('omits suggestions for a %s snapshot', async kind => {
    const data = capacitySnapshot();

    if (kind === 'schema') data.schemaVersion--;
    else if (kind === 'kind') data.metricKind = 'power_curve';
    else if (kind === 'payload') data.payload.disciplines = [];
    else if (kind === 'yesterday') data.payload.asOfDayMs -= 86400000;
    else if (kind === 'calculated-ftp') data.payload.disciplines[1].ftpSetting!.provenance = 'calculated';
    else data.status = kind;
    vi.mocked(getDoc, { partial: true }).mockResolvedValue({ data: () => kind === 'missing' ? undefined : data });
    expect(await service.readFtpSuggestions('u')).toEqual({});
    expect(getDoc).toHaveBeenCalledOnce(); expect(runTransaction).not.toHaveBeenCalled();
  });
  it('does not read another owner and treats failed optional reads as no suggestion', async () => {
    expect(await service.readFtpSuggestions('someone-else')).toEqual({});
    expect(getDoc).not.toHaveBeenCalled();
    vi.mocked(getDoc).mockRejectedValueOnce(new Error('Offline'));
    expect(await service.readFtpSuggestions('u')).toEqual({});
    expect(runTransaction).not.toHaveBeenCalled();
  });
  it('does not repeat the read for profile updates or return the previous account’s pending suggestion', async () => {
    const users = TestBed.inject(AppUserService) as unknown as { user$: BehaviorSubject<{ uid: string }> };
    users.user$ = new BehaviorSubject({ uid: 'u' });
    let finish!: (snapshot: Awaited<ReturnType<typeof getDoc>>) => void;
    vi.mocked(getDoc).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = service.readFtpSuggestions('u');
    users.user$.next({ uid: 'u' }); expect(getDoc).toHaveBeenCalledOnce();
    users.user$.next({ uid: 'other' });
    expect(await pending).toEqual({});
    finish({ data: () => capacitySnapshot() } as never); await Promise.resolve();
    expect(users.user$.observed).toBe(false); expect(getDoc).toHaveBeenCalledOnce();
  });
  it('releases private policy listeners and clears values when the account changes', () => {
    const users = TestBed.inject(AppUserService) as unknown as { user$: BehaviorSubject<{ uid: string } | null> };
    users.user$ = new BehaviorSubject<{ uid: string } | null>({ uid: 'u' });
    const policies = new BehaviorSubject([{ id: 'cycling', revision: 1, functionalThresholdPower: 220 }]);
    vi.mocked(collectionData).mockReturnValue(policies);
    const values: unknown[] = [];
    const subscription = service.watchPolicies('u').subscribe(value => values.push(value));
    expect(values.at(-1)).toEqual(policies.value);
    expect(policies.observed).toBe(true);
    users.user$.next({ uid: 'other' });
    expect(values.at(-1)).toEqual([]); expect(policies.observed).toBe(false);
    users.user$.next(null);
    expect(values.at(-1)).toEqual([]);
    expect(collectionData).toHaveBeenCalledTimes(1);
    subscription.unsubscribe();
  });
  it('uses the backend source fingerprint in the browser and preserves explicit exclusion while sources update', async () => {
    const data = { startDate: new Date(1000), endDate: new Date(3601000), stats: { 'Training Stress Score': 9 } };

    const metadata = { version: 1 as const, revision: 1, excluded: false, controls: {},
      parentFingerprint: createHash('sha256').update(serializeTrainingLoadSource(data)).digest('hex') };

    vi.spyOn(service, 'watch').mockReturnValue(of(metadata));
    const event = { getID: () => 'e', getActivities: () => [], stats: data.stats, toJSON: () => data } as never;
    expect((await firstValueFrom(service.watchEffective('u', [event]))).get('e')).toMatchObject({ score: 9 });
    data.stats['Training Stress Score'] = 87.3;
    expect((await firstValueFrom(service.watchEffective('u', [event]))).get('e')).toMatchObject({ score: null, reasons: ['source-updating'] });
    metadata.excluded = true;
    expect((await firstValueFrom(service.watchEffective('u', [event]))).get('e')).toMatchObject({ score: 0, status: 'excluded' });
  });
  const parent = { startDate: 1000, endDate: 3601000, stats: { 'Training Stress Score': 9 } };
  const child = { ...parent, id: 'leg', eventID: 'e', type: 'Walking' };
  const fingerprint = (data: typeof parent) => createHash('sha256').update(serializeTrainingLoadSource(data)).digest('hex');

  const parsedMetadata = (): TrainingLoadMetadata => ({ version: 1, revision: 1, excluded: false, controls: {},
    parentFingerprint: fingerprint(parent), legs: { saved: { activityId: 'leg', sourceFingerprint: fingerprint(child),
      identity: { startMs: 1000, endMs: 3601000, type: 'Walking', duration: 3600, distance: null },
      evaluations: null, recordedTss: 9, policy: defaultAppliedTrainingLoadPolicy('Walking') } } });

  it.each(['select', 'unexclude', 'include', 'clear-override'])('waits for MET after %s, ignores the old snapshot and releases its listener', async action => {
    const saved = parsedMetadata(); saved.revision = 4;

    const hr = { preference: 'AUTOMATIC' as const, score: 40, method: 'HR' as const,
      estimated: true, provenance: 'calculated' as const, reasons: [] };

    saved.legs!.saved.calibration = { version: 2, weight: { status: 'deferred' } };
    saved.legs!.saved.evaluations = { version: 1, automatic: hr, hr: { ...hr, preference: 'HR' },
      met: { ...hr, preference: 'MET', reasons: ['missing-met-inputs'] } };

    if (action !== 'select') saved.controls.saved = { method: 'MET',
      ...(action === 'include' ? { included: false } : {}), ...(action === 'clear-override' ? { override: 0 } : {}) };
    saved.excluded = action === 'unexclude';
    records['users/u/events/e/metaData/trainingLoad'] = saved;
    const metadata$ = new BehaviorSubject(saved); vi.spyOn(service, 'watch').mockReturnValue(metadata$);
    let done = false;

    const saving = service.save('u', 'e', 4, action === 'unexclude' ? { excluded: false }
      : { key: 'saved', control: { method: 'MET' } }).then(() => { done = true; });

    await vi.waitFor(() => expect(metadata$.observed).toBe(true));
    expect(done).toBe(false);
    const pending = { ...saved, excluded: false, revision: 5, controls: { saved: { method: 'MET' as const } } };
    metadata$.next(pending); await Promise.resolve(); expect(done).toBe(false);
    metadata$.next({ ...pending, revision: 6, legs: { saved: { ...saved.legs!.saved,
      calibration: { version: 2, weight: { status: 'unavailable', reason: 'missing' } } } } });
    await saving;
    expect(metadata$.observed).toBe(false);
    expect(update).toHaveBeenCalledWith(expect.anything(), expect.not.objectContaining({ legs: expect.anything() }));
  });
  const summaryEvent = { getID: () => 'e', getActivities: () => [], toJSON: () => parent, stats: parent.stats } as never;

  it('validates lazy summary sources after optional derived reads without loading unrelated models', async () => {
    const source = { ...parent, stats: { ...parent.stats, 'Average Speed': 4, 'Activity Types': ['Walking'] } };
    const event = new AppEventSummary({ ...source, id: 'e', name: 'Walk' } as any);
    event.getStat('Average Pace');
    vi.spyOn(service, 'watch').mockReturnValue(of({ version: 1, revision: 1, excluded: false, controls: {},
      parentFingerprint: createHash('sha256').update(serializeTrainingLoadSource(source)).digest('hex') }));
    expect((await firstValueFrom(service.watchEffective('u', [event]))).get('e')?.score).toBe(9);
    expect(collectionData).not.toHaveBeenCalled();
  });

  it('resolves real Calendar summaries for legacy and parsed workouts without changing recorded stats', async () => {
    watchEventDocumentsBy.mockReturnValue(of([{ ...parent, id: 'e', name: 'Recovery walk' }]));

    const [event] = await firstValueFrom(TestBed.inject(ActivityCalendarService).watchEvents(
      { uid: 'u' } as User, { startMs: 1, endExclusiveMs: 4000000 }));

    const watch = vi.spyOn(service, 'watch').mockReturnValue(of(null));
    expect((await firstValueFrom(service.watchEffective('u', [event]))).get('e')?.score).toBe(9);
    const metadata = parsedMetadata(); metadata.controls.saved = { override: 0 };
    watch.mockReturnValue(of(metadata)); vi.mocked(collectionData).mockReturnValue(of([child]));
    const result = await firstValueFrom(service.watchEffective('u', [event]).pipe(filter(values => values.get('e')?.status === 'available')));
    expect(result.get('e')).toMatchObject({ score: 0, status: 'available', method: 'OVERRIDE' });
    expect(event.getStat('Training Stress Score')?.getValue()).toBe(9);
  });

  it('fails when a selected workout exceeds the bounded child query', async () => {
    vi.spyOn(service, 'watch').mockReturnValue(of(parsedMetadata()));
    vi.mocked(collectionData).mockReturnValue(of(Array.from({ length: 101 }, (_, i) => ({ ...child, id: `leg-${i}` }))));
    await expect(firstValueFrom(service.watchEffective('u', [summaryEvent]))).rejects.toThrow('Too many workout legs');
  });

  it('observes legacy override siblings without querying untouched legacy history', async () => {
    vi.spyOn(service, 'watch').mockReturnValue(of({ version: 1, revision: 1, excluded: false,
      controls: { leg: { override: 0 } } }));
    const children$ = new BehaviorSubject([child, { ...child, id: 'other' }]);
    vi.mocked(collectionData).mockReturnValue(children$);
    const scores: Array<number | null | undefined> = [];
    const subscription = service.watchEffective('u', [summaryEvent]).subscribe(values => scores.push(values.get('e')?.score));
    await vi.waitFor(() => expect(scores.at(-1)).toBe(9));
    children$.next([child, { ...child, id: 'other', stats: { 'Training Stress Score': 20 } }]);
    await vi.waitFor(() => expect(scores.at(-1)).toBe(20));
    subscription.unsubscribe(); expect(children$.observed).toBe(false);
  });

  it('checks loaded leg sources without reading them again', async () => {
    const metadata = parsedMetadata(); vi.spyOn(service, 'watch').mockReturnValue(of(metadata));
    const source = { ...child, stats: { Duration: 3000 } };

    const event = { getID: () => 'e', stats: parent.stats, toJSON: () => parent,
      getActivities: () => [{ getID: () => 'leg', type: 'Walking', getStat: () => undefined, toJSON: () => source }] } as never;

    expect((await firstValueFrom(service.watchEffective('u', [event]))).get('e')).toMatchObject({ score: null, reasons: ['source-updating'] });
    expect(collectionData).not.toHaveBeenCalled();
    metadata.excluded = true;
    expect((await firstValueFrom(service.watchEffective('u', [event]))).get('e')).toMatchObject({ score: 0, status: 'excluded' });
  });

  it('watches bounded selected-workout legs for summary events and releases the listener', async () => {
    const metadata$ = new BehaviorSubject(parsedMetadata()); vi.spyOn(service, 'watch').mockReturnValue(metadata$);
    const children$ = new BehaviorSubject([child]); vi.mocked(collectionData).mockReturnValue(children$);
    const loads: unknown[] = [];
    const subscription = service.watchEffective('u', [summaryEvent]).subscribe(values => loads.push(values.get('e')));
    await vi.waitFor(() => expect(loads.at(-1)).toMatchObject({ score: 9 }));
    expect(collectionData).toHaveBeenCalledWith(['users/u/activities', ['eventID', '==', 'e'], 101], { idField: 'id' });
    children$.next([{ ...child, stats: { 'Training Stress Score': 20 } }]);
    await vi.waitFor(() => expect(loads.at(-1)).toMatchObject({ score: null, reasons: ['source-updating'] }));
    const beforeDelete = loads.length;
    children$.next([]);
    await vi.waitFor(() => {
      expect(loads.length).toBeGreaterThan(beforeDelete);
      expect(loads.at(-1)).toMatchObject({ score: null, reasons: ['source-updating'] });
    });
    children$.next([child]);
    await vi.waitFor(() => expect(loads.at(-1)).toMatchObject({ score: 9 }));
    metadata$.next({ ...parsedMetadata(), excluded: true });
    await vi.waitFor(() => expect(loads.at(-1)).toMatchObject({ score: 0, status: 'excluded' }));
    expect(children$.observed).toBe(false);
    subscription.unsubscribe(); expect(metadata$.observed).toBe(false);
  });

  it.each([null, { ...parsedMetadata(), sourceWritePending: true }, { ...parsedMetadata(), excluded: true }])(
    'skips source reads for untouched legacy, pending and excluded workouts', async metadata => {
      vi.spyOn(service, 'watch').mockReturnValue(of(metadata));
      await firstValueFrom(service.watchEffective('u', [summaryEvent]));
      expect(collectionData).not.toHaveBeenCalled();
    });

  it('replaces the controls map so a single reset removes its old override without changing siblings', async () => {
    await service.save('u', 'e', 4, { key: 'leg', control: null });
    expect(update).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      revision: 5, controls: { other: { included: false } }, updatedAt: 'SERVER_TIME' }));
    expect(set).not.toHaveBeenCalled();
  });
  it.each([
    { key: 'leg', control: { override: 0 } },
    { key: 'leg', control: null },
    { excluded: true },
    { reset: true as const },
  ])('saves workout controls without UUID support: %j', async edit => {
    vi.stubGlobal('crypto', { subtle: webcrypto.subtle });
    await service.save('u', 'e', 4, edit);
    expect(update).toHaveBeenCalledTimes(1);
    expect(set).not.toHaveBeenCalled();
  });
  it.each(['missing', 'throws'])('fails future defaults before any write when UUID generation %s', async failure => {
    vi.stubGlobal('crypto', failure === 'missing' ? { subtle: webcrypto.subtle }
      : { randomUUID: () => { throw new Error('Browser API failure'); } });
    await expect(service.save('u', 'e', 4, { key: 'leg', control: { override: 0 } },
      { family: 'walking-hiking', expectedRevision: 0, policy: { method: 'HR', included: true } }))
      .rejects.toThrow('Your browser cannot save sport preferences');
    await expect(service.savePolicy('u', 'walking-hiking', 0, { method: 'MET', included: true }))
      .rejects.toThrow('Your browser cannot save sport preferences');
    expect(runTransaction).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
  });
  it('does not advance the load timestamp for a semantic no-op', async () => {
    await service.save('u', 'e', 4, { excluded: false });
    expect(update).not.toHaveBeenCalled(); expect(set).not.toHaveBeenCalled();
  });
  it.each([false, true])('ignores control field order when saving unchanged preferences (copy future=%s)', async future => {
    records['users/u/events/e/metaData/trainingLoad'].controls.leg = {
      included: true, method: 'HR', override: 0,
    };
    await service.save('u', 'e', 4, { key: 'leg', control: { method: 'HR', included: true, override: 0 } },
      future ? { family: 'walking-hiking', expectedRevision: 0, policy: { method: 'HR', included: true } } : undefined);
    // A timestamp-only load write would leave impact waiting for a rebuild that
    // correctly ignores identical controls. Future policy saves are independent.
    expect(update).not.toHaveBeenCalled();
    expect(set).toHaveBeenCalledTimes(future ? 2 : 0);

    for (const [, policy] of set.mock.calls) {
      expect(policy).toMatchObject({ revision: 1, method: 'HR', included: true, effectiveAt: 'SERVER_TIME' });
      expect(policy).not.toHaveProperty('override');
    }
  });
  it('refuses stale revisions and deleted workouts', async () => {
    await expect(service.save('u', 'e', 3, { excluded: true })).rejects.toThrow('changed elsewhere');
    delete records['users/u/events/e'];
    await expect(service.save('u', 'e', 4, { excluded: true })).rejects.toThrow('no longer exists');
    expect(update).not.toHaveBeenCalled();
  });
  it('copies method/inclusion without replacing the current CSS or copying a workout override', async () => {
    records['users/u/trainingLoadPolicies/swimming'] = { revision: 3, swimThresholdSpeed: 0.91 };
    await service.save('u', 'e', 4, { key: 'leg', control: { override: 0 } },
      { family: 'swimming', expectedRevision: 3, policy: { method: 'SWIM_PACE', included: true, swimThresholdSpeed: 0.5 } });

    for (const [, policy] of set.mock.calls) {
      expect(policy).toMatchObject({ method: 'SWIM_PACE', included: true, swimThresholdSpeed: 0.91, revision: 4 });
      expect(policy).not.toHaveProperty('override');
    }

    await expect(service.savePolicy('u', 'cycling', 0, { method: 'SWIM_PACE', included: true })).rejects.toThrow();
    await expect(service.savePolicy('u', 'cycling', 0, { method: 'HR', included: true, swimThresholdSpeed: 1 })).rejects.toThrow();
    await expect(service.savePolicy('u', 'swimming', 0, { method: 'SWIM_PACE', included: true, swimThresholdSpeed: Infinity })).rejects.toThrow();
  });
  it('accepts a zero override, rejects out-of-range scores, and copies only the supplied future preferences', async () => {
    await service.save('u', 'e', 4, { key: 'leg', control: { override: 0, method: 'HR', included: true } },
      { family: 'walking-hiking', expectedRevision: 0, policy: { method: 'HR', included: true } });
    expect(update.mock.calls[0][1].controls.leg.override).toBe(0);
    expect(set).toHaveBeenCalledTimes(2);

    for (const [, policy] of set.mock.calls) {
      expect(policy).toMatchObject({ revision: 1, method: 'HR', included: true, effectiveAt: 'SERVER_TIME' });
      expect(policy).not.toHaveProperty('override');
    }

    await expect(service.save('u', 'e', 4, { key: 'leg', control: { override: -1 } })).rejects.toThrow('between 0 and 9999');
  });
  it('copies running method/inclusion while preserving the current threshold and excluding the numeric override', async () => {
    records['users/u/trainingLoadPolicies/running'] = { revision: 3, runningThresholdSpeed: 1000 / 270, functionalThresholdPower: 250,
      lactateThresholdHR: 165, restingHeartRate: 55, maxHeartRate: 190, hrAlgorithm: 'BANISTER' };
    await service.save('u', 'e', 4, { key: 'leg', control: { method: 'RUNNING_PACE', override: 0 } },
      { family: 'running', expectedRevision: 3, policy: { method: 'RUNNING_PACE', included: true, runningThresholdSpeed: 5 } });

    for (const [, policy] of set.mock.calls) {
      expect(policy).toMatchObject({ revision: 4, method: 'RUNNING_PACE', included: true, runningThresholdSpeed: 1000 / 270, functionalThresholdPower: 250,
        lactateThresholdHR: 165, restingHeartRate: 55, maxHeartRate: 190, hrAlgorithm: 'BANISTER' });
      expect(policy).not.toHaveProperty('override');
    }

    await expect(service.savePolicy('u', 'walking-hiking', 0, { method: 'RUNNING_PACE', included: true })).rejects.toThrow();
  });
});
