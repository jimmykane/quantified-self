import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HealthMetricQueryService } from './health-metric-query.service';
import { AppHealthService, HealthWorkspaceRangeLoad } from './app.health.service';
import { AppSleepService } from './app.sleep.service';
import { AppUserService } from './app.user.service';
import { HealthActivityQueryService } from '../components/health/health-activity-query.service';
import { of } from 'rxjs';
import type { SleepSession } from '@shared/sleep';
import { nightlyHealthAccountKey } from '@shared/nightly-hrv';

describe('shared Health request queue', () => {
  const user = signal<{uid:string}|null>({uid:'owner'});
  const health = { loadMetricRange: vi.fn(), loadLatestMeasurement: vi.fn() };
  const sleep = { watchForDashboard: vi.fn(), loadSummaryRange: vi.fn() };
  const pending: Array<() => void> = [];
  const request = (day:number) => ({metricId:'steps' as const,startDate:`2026-09-${String(day).padStart(2,'0')}`,endDate:'2026-09-30',includeSamples:false});
  const flush = async () => { for(let i=0;i<12;i++) await Promise.resolve(); };

  beforeEach(() => {
    vi.clearAllMocks(); pending.length=0; user.set({uid:'owner'});
    health.loadMetricRange.mockImplementation(() => new Promise(resolve => pending.push(() => resolve({} as HealthWorkspaceRangeLoad))));
    TestBed.configureTestingModule({providers:[
      {provide:AppUserService,useValue:{user}}, {provide:AppHealthService,useValue:health},
      {provide:AppSleepService,useValue:sleep}, {provide:HealthActivityQueryService,useValue:{}},
    ]});
  });
  it('matches Sleep accounts to Health reference identities without extra reads or mutating sessions', async () => {
    const session: SleepSession = { id: 'night', userID: 'owner',
      source: { provider: 'COROSAPI', providerUserId: 'account', sourceSessionKey: 'night' },
      sleepDate: '2026-09-01', startTimeMs: 1, endTimeMs: 2, durationSeconds: 1,
      isNap: false, stages: [], stageDurationsSeconds: {}, createdAtMs: 1, updatedAtMs: 2 };

    sleep.watchForDashboard.mockReturnValue(of([session, { ...session, id: 'second-night' }]));
    const service = TestBed.inject(HealthMetricQueryService);
    const first = service.loadSleepRange('owner', 1, 2);
    expect(service.loadSleepRange('owner', 1, 2)).toBe(first);
    const loaded = await first;
    expect(loaded.map(item => item.healthAccountKey)).toEqual([
      await nightlyHealthAccountKey('owner', 'COROSAPI', 'account'),
      await nightlyHealthAccountKey('owner', 'COROSAPI', 'account'),
    ]);
    expect(session).not.toHaveProperty('healthAccountKey');
    expect(sleep.watchForDashboard).toHaveBeenCalledTimes(1);
    expect(sleep.watchForDashboard).toHaveBeenCalledWith('owner', 1, 2, { serverRead: true });
    expect(service.loadSleepRange('owner', 1, 2)).toBe(first);
    expect(sleep.watchForDashboard).toHaveBeenCalledTimes(1);
    expect(health.loadMetricRange).not.toHaveBeenCalled();
  });
  it('bypasses earlier Health cache entries but shares reads in the same Dashboard refresh', async () => {
    health.loadLatestMeasurement.mockResolvedValue({ results: [], complete: true });
    const service = TestBed.inject(HealthMetricQueryService);
    const cached = service.loadLatestMeasurement('owner', null);
    await cached;
    const signal = new AbortController().signal;
    const fresh = service.loadLatestMeasurement('owner', null, signal, true);
    expect(fresh).not.toBe(cached);
    expect(service.loadLatestMeasurement('owner', null, signal, true)).toBe(fresh);
    await fresh;
    expect(health.loadLatestMeasurement).toHaveBeenLastCalledWith('owner', null, expect.any(Function), true);
    expect(health.loadLatestMeasurement).toHaveBeenCalledTimes(2);
  });

  it('shares latest measurement reads while keeping exact source pins separate', async () => {
    health.loadLatestMeasurement.mockResolvedValue({ results: [], complete: true });
    const service = TestBed.inject(HealthMetricQueryService);
    const first = service.loadLatestMeasurement('owner', 'scale-a');
    expect(service.loadLatestMeasurement('owner', 'scale-a')).toBe(first);
    await first;
    await service.loadLatestMeasurement('owner', 'scale-b');
    expect(health.loadLatestMeasurement).toHaveBeenCalledTimes(2);
    expect(health.loadLatestMeasurement.mock.calls.map(call => call[1])).toEqual(['scale-a', 'scale-b']);
  });
  it('coalesces reads, limits concurrency to three, and promotes a selected preview', async () => {
    const service=TestBed.inject(HealthMetricQueryService);
    const reads=[1,2,3,4,5].map(day=>service.loadMetricRange('owner',request(day),0));
    expect(service.loadMetricRange('owner',request(5),100)).toBe(reads[4]);
    TestBed.flushEffects(); await flush();
    expect(health.loadMetricRange).toHaveBeenCalledTimes(3);
    pending[0](); await flush();
    expect(health.loadMetricRange.mock.calls[3][1]).toEqual(request(5));
    pending[1](); pending[2](); await flush(); pending[3](); pending[4](); await Promise.all(reads);
    await service.loadMetricRange('owner',request(5));
    expect(health.loadMetricRange).toHaveBeenCalledTimes(5);
  });
  it('shares bounded native Sleep reads without calling the enriching Dashboard path', async () => {
    sleep.loadSummaryRange.mockResolvedValue({ sessions: [], complete: false, limitReached: 'records' });
    const service = TestBed.inject(HealthMetricQueryService);
    const first = service.loadSleepSummaryRange('owner', 1, 2);
    expect(service.loadSleepSummaryRange('owner', 1, 2)).toBe(first);
    expect(await first).toEqual({ sessions: [], complete: false, limitReached: 'records' });
    expect(sleep.loadSummaryRange).toHaveBeenCalledOnce(); expect(sleep.watchForDashboard).not.toHaveBeenCalled();
  });
  it('does not let one closed consumer cancel an active native Sleep read shared by another', async () => {
    let finish: () => void;
    sleep.loadSummaryRange.mockImplementation((_uid, _start, _end, current) => new Promise(resolve => {
      finish = () => { expect(current()).toBe(true); resolve({ sessions: [], complete: true, limitReached: null }); };
    }));
    const service = TestBed.inject(HealthMetricQueryService), a = new AbortController(), b = new AbortController();
    const first = service.loadSleepSummaryRange('owner', 1, 2, 10, a.signal);
    expect(service.loadSleepSummaryRange('owner', 1, 2, 10, b.signal)).toBe(first);
    await flush(); a.abort(); finish!(); expect((await first).complete).toBe(true);
  });
  it('stops native Sleep paging after its last consumer leaves and does not reuse that cancelled read', async () => {
    let current!: () => boolean, finish!: () => void;
    sleep.loadSummaryRange.mockImplementationOnce((_uid, _start, _end, isCurrent) => new Promise((_resolve, reject) => {
      current = isCurrent; finish = () => reject(new Error('Sleep summary read cancelled.'));
    }));
    const service = TestBed.inject(HealthMetricQueryService), a = new AbortController(), b = new AbortController();
    const first = service.loadSleepSummaryRange('owner', 1, 2, 10, a.signal);
    const cancelled = expect(first).rejects.toThrow('cancelled');
    expect(service.loadSleepSummaryRange('owner', 1, 2, 10, b.signal)).toBe(first);
    await flush(); a.abort(); expect(current()).toBe(true);
    b.abort(); expect(current()).toBe(false);
    sleep.loadSummaryRange.mockResolvedValueOnce({ sessions: [], complete: true, limitReached: null });
    const fresh = service.loadSleepSummaryRange('owner', 1, 2);
    expect(fresh).not.toBe(first);
    finish(); await cancelled; expect((await fresh).complete).toBe(true);
  });
  it('rejects public reads and results belonging to a previous account', async () => {
    const service=TestBed.inject(HealthMetricQueryService);
    await expect(service.loadMetricRange('other',request(1))).rejects.toThrow('owner');
    expect(health.loadMetricRange).not.toHaveBeenCalled();
    const result=service.loadMetricRange('owner',request(1));
    const rejected=expect(result).rejects.toThrow('account changed');
    await flush(); user.set({uid:'other'}); TestBed.flushEffects(); pending[0](); await rejected;
  });
  it('retries errors and invalidated measurements without poisoning the queue', async () => {
    const service=TestBed.inject(HealthMetricQueryService);
    health.loadMetricRange.mockImplementationOnce(() => { throw Error('offline'); });
    await expect(service.loadMetricRange('owner',request(1))).rejects.toThrow('offline');
    const second=service.loadMetricRange('owner',request(1)); await flush(); pending[0](); await second;
    service.invalidate('owner');
    const third=service.loadMetricRange('owner',request(1)); await flush(); pending[1](); await third;
    expect(health.loadMetricRange).toHaveBeenCalledTimes(3);
  });
  it('cancels queued work only when its last preview closes', async () => {
    const service=TestBed.inject(HealthMetricQueryService);
    const active=[1,2,3].map(day=>service.loadMetricRange('owner',request(day)));
    const a=new AbortController(), b=new AbortController();
    const queued=service.loadMetricRange('owner',request(4),0,a.signal);
    expect(service.loadMetricRange('owner',request(4),100,b.signal)).toBe(queued);
    const cancelled=expect(queued).rejects.toThrow('cancelled');
    a.abort(); await flush();expect(health.loadMetricRange).toHaveBeenCalledTimes(3);
    b.abort();await cancelled;
    pending.forEach(resolve=>resolve());await Promise.all(active);await flush();
    expect(health.loadMetricRange).toHaveBeenCalledTimes(3);
  });

});
