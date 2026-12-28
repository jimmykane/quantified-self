import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, Subject } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Auth } from 'app/firebase/auth';
import { Firestore } from 'app/firebase/firestore';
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
  TestBed.configureTestingModule({ providers: [
    BenchmarkAnalysisService,
    { provide: Auth, useValue: auth }, { provide: Firestore, useValue: {} },
    { provide: AppEventService, useValue: { observeSavedBenchmarkAnalysis } }, { provide: AppBenchmarkService, useValue: {} },
    { provide: AppFunctionsService, useValue: {} },
  ] });

  function authenticate(uid: string | null) { users$.next(uid ? { uid } : null); }

  return { service: TestBed.inject(BenchmarkAnalysisService), state$, authenticate, observeSavedBenchmarkAnalysis };
}

afterEach(() => vi.clearAllMocks());

describe('BenchmarkAnalysisService saved status', () => {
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
