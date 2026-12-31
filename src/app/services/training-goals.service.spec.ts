import { effect, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { BehaviorSubject, Subject, firstValueFrom, filter } from 'rxjs';
import { Auth } from 'app/firebase/auth';
import { Firestore } from 'app/firebase/firestore';
import { TRAINING_GOAL_FIELDS, parseTrainingGoalFields, type TrainingGoalV1 } from '@shared/training-goals';
import { TrainingGoalsService } from './training-goals.service';
import { AppUserService } from './app.user.service';
import { AppFunctionsService } from './app.functions.service';
import { HistoryImportProgressService } from './history-import-progress.service';

const mocks = vi.hoisted(() => ({ data: vi.fn(), transaction: vi.fn(), authState: vi.fn() }));

vi.mock('app/firebase/auth', async importOriginal => ({ ...await importOriginal<typeof import('app/firebase/auth')>(), authState: mocks.authState }));

vi.mock('app/firebase/firestore', () => ({ Firestore: class {}, collection: (_db: unknown, ...path: string[]) => path.join('/'),
  doc: (_db: unknown, ...path: string[]) => path.join('/'), query: (value: unknown) => value, limit: (value: number) => value,
  collectionData: mocks.data, runTransaction: mocks.transaction }));

const goal: TrainingGoalV1 = { schemaVersion: 1, id: 'goal', name: 'Stay consistent', kind: 'ongoing', lifecycle: 'active', priority: 'normal',
  startLocalDate: '2026-11-01', targetLocalDate: null, sportScope: 'all', sport: null, objective: '', planId: null,
  weeklyTarget: { kind: 'days', value: 3 }, revision: 1, createdAtMs: 1, updatedAtMs: 1 };

function setup() {
  const user = signal<any>({ uid: 'owner' }), auth = { currentUser: { uid: 'owner' } }, dataImportActive = signal(false);
  const authEvents = new BehaviorSubject(auth.currentUser); mocks.authState.mockReturnValue(authEvents);
  const rows = new BehaviorSubject([{ ...goal, documentId: goal.id }]); mocks.data.mockReset().mockReturnValue(rows);
  const records = new Map<string, any>(), set = vi.fn((path: string, value: unknown) => records.set(path, value));
  mocks.transaction.mockImplementation(async (_db: unknown, fn: (tx: unknown) => unknown) => fn({
    get: async (path: string) => ({ exists: () => records.has(path), data: () => records.get(path) }), set }));
  const call = vi.fn(async () => ({ data: { goalsRevision: 1, progress: [], weekStartsOn: 1, complete: true } }));
  TestBed.configureTestingModule({ providers: [TrainingGoalsService, { provide: Firestore, useValue: {} }, { provide: Auth, useValue: auth },
    { provide: AppUserService, useValue: { user } }, { provide: AppFunctionsService, useValue: { call } },
    { provide: MatDialog, useValue: { open: vi.fn() } }, { provide: HistoryImportProgressService, useValue: { dataImportActive } }] });
  const service = TestBed.inject(TrainingGoalsService); TestBed.flushEffects();

  return { service, user, auth, authEvents, rows, records, set, call, dataImportActive };
}

afterEach(() => vi.useRealTimers());

describe('TrainingGoalsService', () => {
  it('joins an automatic retry in flight without restarting its listener', async () => {
    vi.useFakeTimers(); const { service, rows } = setup();
    const seen: any[] = [], a = service.watch('owner').subscribe(value => seen.push(value));
    rows.error(Object.assign(Error('offline'), { code: 'unavailable' }));
    const reconnecting = new Subject<any[]>(); mocks.data.mockReturnValue(reconnecting);
    await vi.advanceTimersByTimeAsync(1000); expect(mocks.data).toHaveBeenCalledTimes(2);
    const b = service.watch('owner').subscribe(); expect(mocks.data).toHaveBeenCalledTimes(2);
    reconnecting.next([{ ...goal, documentId: goal.id }]);
    expect(seen.at(-1)).toMatchObject({ status: 'ready', goals: [{ id: 'goal' }] });
    a.unsubscribe(); b.unsubscribe();
  });

  it('automatically reconnects all consumers after a transient failure and keeps live updates', async () => {
    vi.useFakeTimers(); const { service, rows } = setup();
    const seen: any[] = [], other: any[] = [];
    const a = service.watch('owner').subscribe(value => seen.push(value));
    const b = service.watch('owner').subscribe(value => other.push(value));
    rows.error(Object.assign(Error('offline'), { code: 'unavailable' }));
    expect(seen.at(-1).status).toBe('error');
    const recovered = new BehaviorSubject([{ ...goal, documentId: goal.id }]); mocks.data.mockReturnValue(recovered);
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.data).toHaveBeenCalledTimes(2);
    recovered.next([{ ...goal, revision: 2, documentId: goal.id }]);
    expect(seen.at(-1)).toMatchObject({ status: 'ready', goals: [{ revision: 2 }] });
    expect(other.at(-1)).toEqual(seen.at(-1));
    const c = service.watch('owner').subscribe(); expect(mocks.data).toHaveBeenCalledTimes(2);
    a.unsubscribe(); b.unsubscribe(); c.unsubscribe(); expect(recovered.observed).toBe(false);
  });
  it('bounds timeout recovery and cancels pending retries when the owner signs out', async () => {
    vi.useFakeTimers(); const { service, auth, authEvents, user } = setup();
    mocks.data.mockImplementation(() => new Subject());
    const seen: any[] = [], sub = service.watch('owner').subscribe(value => seen.push(value));
    await vi.advanceTimersByTimeAsync(15000); expect(seen.at(-1).status).toBe('error');
    await vi.advanceTimersByTimeAsync(33000); expect(mocks.data).toHaveBeenCalledTimes(3);
    expect(seen.at(-1).status).toBe('error');
    await vi.advanceTimersByTimeAsync(60000); expect(mocks.data).toHaveBeenCalledTimes(3);
    const b = service.watch('owner').subscribe();
    await vi.advanceTimersByTimeAsync(15000);
    auth.currentUser = null; authEvents.next(null); user.set(null); TestBed.flushEffects();
    await vi.advanceTimersByTimeAsync(3000); expect(mocks.data).toHaveBeenCalledTimes(4);
    expect(seen.at(-1)).toEqual({ status: 'ready', goals: [] });
    sub.unsubscribe(); b.unsubscribe();
  });
  it('does not automatically retry permission failures', async () => {
    vi.useFakeTimers(); const { service, rows } = setup();
    const sub = service.watch('owner').subscribe();
    rows.error(Object.assign(Error('denied'), { code: 'permission-denied' }));
    await vi.advanceTimersByTimeAsync(60000); expect(mocks.data).toHaveBeenCalledOnce(); sub.unsubscribe();
  });

  it('detaches on sign-out and shares a fresh goal listener after same-account reauthentication', () => {
    const { service, rows, user, auth, authEvents } = setup();
    const seen: unknown[] = [];
    const a = service.watch('owner').subscribe(value => seen.push(value)), b = service.watch('owner').subscribe();
    expect(rows.observed).toBe(true); expect(mocks.data).toHaveBeenCalledOnce();
    auth.currentUser = null; authEvents.next(null); user.set(null); TestBed.flushEffects();
    expect(rows.observed).toBe(false); expect(seen.at(-1)).toEqual({ status: 'ready', goals: [] });
    const freshRows = new BehaviorSubject([{ ...goal, revision: 2, documentId: goal.id }]); mocks.data.mockReturnValue(freshRows);
    auth.currentUser = { uid: 'owner' }; authEvents.next(auth.currentUser); user.set({ uid: 'owner' }); TestBed.flushEffects();
    expect(mocks.data).toHaveBeenCalledTimes(2); expect(seen.at(-1)).toMatchObject({ status: 'ready', goals: [{ revision: 2 }] });
    const c = service.watch('owner').subscribe(); expect(mocks.data).toHaveBeenCalledTimes(2);
    a.unsubscribe(); b.unsubscribe(); expect(freshRows.observed).toBe(true);
    c.unsubscribe(); expect(freshRows.observed).toBe(false);
  });
  it('shares one owner listener and reconnects after errors instead of caching failure', async () => {
    const { service, rows } = setup();
    const seen: unknown[] = [], otherSeen: unknown[] = [];
    const a = service.watch('owner').subscribe(value => seen.push(value));
    const b = service.watch('owner').subscribe(value => otherSeen.push(value));
    expect(mocks.data).toHaveBeenCalledOnce();
    expect(await firstValueFrom(service.watch('other'))).toEqual({ status: 'ready', goals: [] });
    rows.error(Error('unavailable'));
    expect(seen.at(-1)).toEqual({ status: 'error', goals: [] });
    mocks.data.mockReturnValue(new BehaviorSubject([]));
    expect(await firstValueFrom(service.watch('owner').pipe(filter(state => state.status === 'ready')))).toEqual({ status: 'ready', goals: [] });
    expect(mocks.data).toHaveBeenCalledTimes(2);
    expect(seen.at(-1)).toEqual({ status: 'ready', goals: [] });
    expect(otherSeen.at(-1)).toEqual({ status: 'ready', goals: [] });
    a.unsubscribe(); b.unsubscribe();
  });
  it('atomically saves goal and separate state, replays uncertain saves and rejects stale edits', async () => {
    const { service, records, set } = setup();
    const fields = parseTrainingGoalFields(Object.fromEntries(TRAINING_GOAL_FIELDS.map(key => [key, goal[key]])));
    const saved = await service.save('owner', 'new', fields, null);
    expect(saved.revision).toBe(1); expect(set).toHaveBeenCalledTimes(2);
    expect(records.get('users/owner/trainingGoalState/current')).toEqual({ schemaVersion: 1, revision: 1, goalCount: 1, lastGoalId: 'new' });
    expect(await service.save('owner', 'new', fields, null)).toEqual(saved); expect(set).toHaveBeenCalledTimes(2);
    await service.save('owner', 'new', { ...fields, name: 'Changed' }, saved);
    await expect(service.save('owner', 'new', { ...fields, name: 'Stale' }, saved)).rejects.toThrow('changed');
    await expect(service.save('other', 'new', fields, null)).rejects.toThrow();
    expect([...records.keys()].some(key => key.includes('trainingPlanState'))).toBe(false);
  });
  it('coalesces progress readers and calendar/import invalidations and isolates account changes', async () => {
    vi.useFakeTimers(); const { service, call, dataImportActive, auth, user } = setup();
    const a = service.watchProgress('owner', 'UTC', 1).subscribe(), b = service.watchProgress('owner', 'UTC', 1).subscribe();
    await vi.advanceTimersByTimeAsync(800); expect(call).toHaveBeenCalledOnce();
    service.invalidateProgress('owner'); service.invalidateProgress('owner');
    await vi.advanceTimersByTimeAsync(800); expect(call).toHaveBeenCalledTimes(2);
    dataImportActive.set(true); TestBed.flushEffects(); await vi.advanceTimersByTimeAsync(800); expect(call).toHaveBeenCalledTimes(3);
    const guard = call.mock.calls[2][2].canExecute; expect(guard()).toBe(true);
    auth.currentUser = { uid: 'other' }; user.set({ uid: 'other' }); TestBed.flushEffects(); expect(guard()).toBe(false);
    a.unsubscribe(); b.unsubscribe();
  });
  it('skips progress reads without weekly targets', async () => {
    vi.useFakeTimers(); const { service, rows, call } = setup(); rows.next([]);
    const sub = service.watchProgress('owner', 'UTC', 1).subscribe(); await vi.advanceTimersByTimeAsync(800);
    expect(call).not.toHaveBeenCalled(); sub.unsubscribe();
  });
  it('waits until the local goal start date before requesting progress', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-04T21:59:59Z'));
    const { service, rows, call } = setup();
    rows.next([{ ...goal, startLocalDate: '2026-11-05', documentId: goal.id }]);
    const sub = service.watchProgress('owner', 'Europe/Athens', 1).subscribe();
    await vi.advanceTimersByTimeAsync(800); expect(call).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60000); expect(call).toHaveBeenCalledOnce();
    expect(call.mock.calls[0][1]).toMatchObject({ localDate: '2026-11-05' });
    sub.unsubscribe();
  });
  it('preserves cached progress through unrelated profile updates while still reacting to activities', async () => {
    vi.useFakeTimers(); const { service, call, user, auth, authEvents } = setup();
    const activityRevision = signal(0);
    TestBed.runInInjectionContext(() => effect(() => {
      activityRevision(); service.invalidateProgress('owner');
    }));
    TestBed.flushEffects();
    const sub = service.watchProgress('owner', 'UTC', 1).subscribe();
    await vi.advanceTimersByTimeAsync(800); expect(call).toHaveBeenCalledOnce();
    user.set({ uid: 'owner', displayName: 'Updated name' }); TestBed.flushEffects();
    await vi.advanceTimersByTimeAsync(800); expect(call).toHaveBeenCalledOnce();
    activityRevision.set(1); TestBed.flushEffects();
    await vi.advanceTimersByTimeAsync(800); expect(call).toHaveBeenCalledTimes(2);
    auth.currentUser = { uid: 'owner' }; authEvents.next(auth.currentUser); user.set({ uid: 'owner' }); TestBed.flushEffects();
    await vi.advanceTimersByTimeAsync(800); expect(call).toHaveBeenCalledTimes(3);
    sub.unsubscribe();
  });
});
