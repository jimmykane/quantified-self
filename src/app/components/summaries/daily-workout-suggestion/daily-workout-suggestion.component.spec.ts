import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MAT_ICON_DEFAULT_OPTIONS } from '@angular/material/icon';
import { dayWorkoutLocalDate, defaultDayWorkoutControls } from '@shared/day-workout';
import type { DailyWorkoutSuggestionStatus } from '@shared/daily-workout-suggestion';
import { DailyWorkoutSuggestionComponent } from './daily-workout-suggestion.component';
import { HistoryImportProgressService } from '../../../services/history-import-progress.service';
import { DailyWorkoutSuggestionService } from '../../../services/daily-workout-suggestion.service';
import { DayWorkoutService } from '../../../services/day-workout.service';
import { AppHapticsService } from '../../../services/app.haptics.service';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { AppUserService } from '../../../services/app.user.service';
import { Auth } from 'app/firebase/auth';
import { AppFunctionsService } from '../../../services/app.functions.service';
import { AppAnalyticsService } from '../../../services/app.analytics.service';
import { AppWindowService } from '../../../services/app.window.service';
import { TrainingPlansService, type CurrentTrainingScheduleV1 } from '../../../services/training-plans.service';
import { BehaviorSubject, map, of, Subject } from 'rxjs';
import { ActivityTypes, DistanceUnits } from '@sports-alliance/sports-lib';
import { projectStrengthWorkoutToV1 } from '@shared/strength-workout';
import { provideRouter } from '@angular/router';
import { TrainingDeliveryService, type TrainingDeliveryView } from '../../../services/training-delivery.service';
import { TrainingDeliveryButtonComponent } from '../../plans/training-delivery-button.component';
import { By, DomSanitizer } from '@angular/platform-browser';
import { MatDialog } from '@angular/material/dialog';
import { MatIconRegistry } from '@angular/material/icon';
import { AppEventService } from '../../../services/app.event.service';
import { createHash, webcrypto } from 'node:crypto';
import type { ScheduledWorkoutV1 } from '@shared/training-plans';

function importProvider(active = signal(false)) {
  return { provide: HistoryImportProgressService, useValue: { owner: () => ({ uid: 'owner' }), dataImportActive: active } };
}

function deliveryProvider() {
  const empty: TrainingDeliveryView = { settings: [], statuses: [], verifications: [] };

  return { provide: TrainingDeliveryService, useValue: {
    watchPresence: vi.fn(() => of(false)), watchSummaryScope: vi.fn(() => of(empty)),
    anyReady: () => true, isVisible: (provider: string) => provider !== 'coros', isReady: () => true, isSetupAvailable: () => true,
  } };
}


function exportQa(element: HTMLElement, name: string) {
  const dir = process.env.DAILY_WORKOUT_SUGGESTION_QA_DIR;

  if (!dir) return;
  const sass = createRequire(createRequire(resolve('package.json')).resolve('@angular/build/package.json'))('sass');

  const css = ['summaries/daily-workout-suggestion/daily-workout-suggestion', 'shared/compact-row/compact-row', 'plans/training-delivery-button'].map(path => {
    const tag = path.split('/').at(-1);

    return sass.compileString(`app-${tag} {` + readFileSync(`src/app/components/${path}.component.scss`, 'utf8')
      .replace(/:host\(([^)]+)\)/g, '&$1').replace(/:host/g, '&') + '}').css;
  }).join('');

  for (const dark of [false, true]) writeFileSync(join(dir, `${name}${dark ? '-dark' : ''}.html`),
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<link rel="stylesheet" href="styles.css">' + [...document.head.querySelectorAll('style')].map(style => style.outerHTML).join('')
    + '<style>' + css + '</style></head><body class="app-hydrated' + (dark ? ' dark-theme' : '')
    + '"><main class="qs-workspace-page"><h2>Today</h2><p>Friday, 30 October 2026</p>'
    + '<p>Good morning — training state is Fresh, readiness is Mixed.</p><p>Training state · Fresh &nbsp; Readiness · Mixed</p>'
    + '<app-daily-workout-suggestion>' + element.outerHTML + '</app-daily-workout-suggestion></main></body></html>');
}

let restoreVisibility = () => {};

function savedWorkout(patch: Partial<ScheduledWorkoutV1> = {}): ScheduledWorkoutV1 {
  return { schemaVersion: 1, id: 'saved-workout', planId: null, localDate: '2026-10-30', lifecycle: 'planned',
    title: 'Saved easy run', revision: 1, createdAtMs: 1, updatedAtMs: 1,
    structure: { version: 1, sport: defaultDayWorkoutControls('2026-10-30', 'Europe/Helsinki').sport,
      nodes: [{ kind: 'step', id: 'easy', purpose: 'work', ending: { kind: 'time', seconds: 1800 }, targets: [] }] }, ...patch };
}

function savedSchedule(workouts: ScheduledWorkoutV1[] = []): CurrentTrainingScheduleV1 {
  return { state: { schemaVersion: 1, activePlanId: null, revision: 1, currentWorkoutCount: workouts.length, updatedAtMs: 1 },
    plans: [], workouts, workoutsComplete: true };
}

function setup(enabled = true, cachedStatus: DailyWorkoutSuggestionStatus | null = null) {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] }); vi.setSystemTime(new Date('2026-10-30T07:00Z'));
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  restoreVisibility = () => visibility.mockRestore();
  const preferences = signal({ enabled, followRoutine: true, controls: defaultDayWorkoutControls('2026-10-30', 'Europe/Helsinki') });
  const owner = signal('owner'), pro = signal(true), saving = signal(false), importActive = signal(false);

  const result = { requestId: 'daily-suggestion:2026-10-30', observedAt: '2026-10-30T07:00Z', kind: 'rest', rationale: 'An easy day.', draft: null,
    usedContext: [], missingContext: [], previousLoads: [] };

  const request = vi.fn(async (_uid, action) => action === 'status' ? { localDate: '2026-10-30', state: 'waiting' }
    : { localDate: '2026-10-30', state: action === 'dismiss' ? 'dismissed' : 'ready', controls: preferences().controls, result });

  const cacheRevision = signal(0), cached = vi.fn(() => cachedStatus ? { status: cachedStatus, sleepKey: 'night-a' } : null);
  const observeSleep = vi.fn(), observeTraining = vi.fn(), remember = vi.fn();
  const event = vi.fn(), save = vi.fn(async (_uid, value) => { preferences.set(value); });
  const open = vi.fn().mockResolvedValue(undefined), openEventGuidance = vi.fn().mockResolvedValue(undefined);
  const haptics = { success: vi.fn(), error: vi.fn(), selection: vi.fn() };
  const workouts = new BehaviorSubject<ScheduledWorkoutV1[]>([]);
  const watchCalendarSchedule = vi.fn(() => workouts.pipe(map(items => savedSchedule(items))));
  const user = signal({ uid: 'owner', settings: { unitSettings: { distanceUnits: DistanceUnits.Kilometers } } });
  const delivery = deliveryProvider(), deliveryOpen = vi.fn();
  TestBed.overrideComponent(TrainingDeliveryButtonComponent, { add: { providers: [{ provide: MatDialog, useValue: { open: deliveryOpen } }] } });
  TestBed.configureTestingModule({ imports: [DailyWorkoutSuggestionComponent], providers: [importProvider(importActive),
    provideRouter([]), delivery, { provide: AppEventService, useValue: {} },
    { provide: MAT_ICON_DEFAULT_OPTIONS, useValue: { fontSet: 'material-symbols-rounded' } },
    { provide: DailyWorkoutSuggestionService, useValue: { preferences, saving, eligible: (uid: string) => uid === owner() && pro(), isOwner: (uid: string) => uid === owner(), request, event, save, cacheRevision, cached, observeSleep, observeTraining, remember } },
    { provide: DayWorkoutService, useValue: { open, openEventGuidance } }, { provide: AppHapticsService, useValue: haptics },
    { provide: AppUserService, useValue: { user, user$: of(user()) } },
    { provide: TrainingPlansService, useValue: { watchCalendarSchedule } },
  ] });
  const fixture = TestBed.createComponent(DailyWorkoutSuggestionComponent);
  fixture.componentRef.setInput('ownerUid', 'owner'); fixture.componentRef.setInput('localDate', '2026-10-30');
  fixture.componentRef.setInput('dataReady', true); fixture.detectChanges();

  const setVisible = (visible: boolean) => {
    visibility.mockReturnValue(visible ? 'visible' : 'hidden');
    document.dispatchEvent(new Event('visibilitychange')); fixture.detectChanges();
  };

  return { fixture, preferences, owner, pro, saving, importActive, request, event, save, open, haptics, setVisible, remember, workouts, watchCalendarSchedule, user,
    delivery: delivery.useValue, deliveryOpen, cached, cacheRevision, openEventGuidance };
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); restoreVisibility(); });

describe('compact daily workout in Today', () => {
  it('shows the Training wait and resumes from a ready snapshot once, without refocus regeneration', async () => {
    const { fixture, request, setVisible } = setup(true);
    request.mockResolvedValueOnce({ localDate: '2026-10-30', state: 'waiting-training' });
    await vi.advanceTimersByTimeAsync(1500); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Refreshing your Training summary');
    expect(fixture.nativeElement.textContent).toContain('Continues automatically when ready');
    expect(fixture.nativeElement.textContent).toContain('Check again');
    expect(fixture.nativeElement.textContent).not.toContain('Use available data');
    expect(fixture.nativeElement.querySelector('mat-progress-bar')?.getAttribute('aria-label')).toBe('Refreshing Training summary');
    exportQa(fixture.nativeElement, 'training-refresh');
    setVisible(false); setVisible(true); await vi.advanceTimersByTimeAsync(3000); expect(request).toHaveBeenCalledOnce();
    fixture.componentRef.setInput('trainingKey', 'ready-a'); fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(1500); fixture.detectChanges(); expect(request).toHaveBeenCalledTimes(2);
    expect(fixture.nativeElement.querySelector('mat-progress-bar')).toBeNull();
    fixture.componentRef.setInput('trainingKey', 'ready-b'); fixture.detectChanges();
    setVisible(false); setVisible(true); await vi.advanceTimersByTimeAsync(3000); expect(request).toHaveBeenCalledTimes(2);
  });
  it('keeps the deliberate available-data fallback in the Training refresh menu', async () => {
    const { fixture, request } = setup(true, { localDate: '2026-10-30', state: 'waiting-training' });
    fixture.nativeElement.querySelector('[aria-label="Daily workout options"]').click();
    fixture.detectChanges(); await vi.advanceTimersByTimeAsync(0);

    const fallback = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find(button => button.textContent?.includes('Use available data'))!;

    expect(fallback).toBeTruthy(); fallback.click();
    await vi.advanceTimersByTimeAsync(0); fixture.detectChanges();
    expect(request).toHaveBeenCalledWith('owner', 'use-available-data', expect.any(Function), '2026-10-30');
  });
  it('shows ongoing preparation even when another request owns the job', () => {
    const { fixture, request } = setup(true, { localDate: '2026-10-30', state: 'preparing' });
    expect(fixture.nativeElement.querySelector('mat-progress-bar')?.getAttribute('aria-label')).toBe('Preparing daily suggestion');
    expect(fixture.nativeElement.textContent).toContain('Your suggestion is being prepared');
    expect(fixture.nativeElement.textContent).toContain('Check again');
    expect(request).not.toHaveBeenCalled();
    exportQa(fixture.nativeElement, 'suggestion-preparing');
  });
  it('resumes if Training becomes ready during a context read', async () => {
    const { fixture, request } = setup(true);
    let finish!: (value: any) => void;
    request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await vi.advanceTimersByTimeAsync(1500); fixture.detectChanges();
    fixture.componentRef.setInput('trainingKey', 'ready-a'); fixture.detectChanges();
    finish({ localDate: '2026-10-30', state: 'waiting-training' });
    await vi.advanceTimersByTimeAsync(0); fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(1500); fixture.detectChanges(); expect(request).toHaveBeenCalledTimes(2);
  });

  it('offers Regenerate for one saved workout and opens an explicit replacement review without generating immediately', async () => {
    const { fixture, request, open, workouts } = setup(true, { localDate: '2026-10-30', state: 'planned' });
    workouts.next([savedWorkout()]); fixture.detectChanges(); await vi.advanceTimersByTimeAsync(0); fixture.detectChanges();
    request.mockResolvedValue({ localDate: '2026-10-30', state: 'planned' });
    expect(fixture.nativeElement.textContent).toContain('Regenerate');
    expect(fixture.nativeElement.querySelector('app-compact-row').classList.contains('compact-row-host--mobile-action-full')).toBe(true);
    await fixture.componentInstance.review(true);
    expect(open).toHaveBeenCalledWith('owner', '2026-10-30', ActivityTypes.Running, expect.objectContaining({
      replacement: { id: 'saved-workout', revision: 1, title: 'Saved easy run' },
      initialControls: expect.objectContaining({ destinationPlanId: null, sport: ActivityTypes.Running }) }));
    expect(request.mock.calls.every(([, action]) => action === 'status')).toBe(true);
    workouts.next([savedWorkout(), savedWorkout({ id: 'second' })]); fixture.detectChanges();
    expect(fixture.componentInstance.canRegenerate()).toBe(false);
  });
  it('opens regeneration options from a ready suggestion and stops if fresh coverage now blocks it', async () => {
    const ready: DailyWorkoutSuggestionStatus = { localDate: '2026-10-30', state: 'ready',
      controls: defaultDayWorkoutControls('2026-10-30', 'Europe/Helsinki'), result: { requestId: 'daily-suggestion:2026-10-30',
        kind: 'rest', observedAt: new Date().toISOString(), rationale: 'Rest.', draft: null, usedContext: [], missingContext: [], previousLoads: [] } };

    const { fixture, request, open } = setup(true, ready); request.mockResolvedValue(ready);
    await fixture.componentInstance.review(true);
    expect(open.mock.calls[0][3]).toMatchObject({ initialControls: ready.controls, regenerateSuggestion: expect.any(Function) });
    expect(open.mock.calls[0][3]).not.toHaveProperty('initialResult');
    fixture.componentInstance.status.set({ ...ready, result: { ...ready.result!, requestId: 'day-workout:replacement' } }); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Regenerated'); expect(fixture.nativeElement.textContent).not.toContain('Included with Pro');
    open.mockClear(); request.mockResolvedValue({ localDate: '2026-10-30', state: 'completed' });
    await fixture.componentInstance.review(true); expect(open).not.toHaveBeenCalled();
  });
  it.each(['view', 'disabled', 'day', 'zone'] as const)('retires a ready review when its %s changes, but keeps same-day cache updates valid', async change => {
    const ready: DailyWorkoutSuggestionStatus = { localDate: '2026-10-30', state: 'ready',
      controls: defaultDayWorkoutControls('2026-10-30', 'Europe/Helsinki'), result: { requestId: 'daily-suggestion:2026-10-30',
        kind: 'rest', observedAt: '2026-10-30T07:00Z', rationale: 'Rest.', draft: null, usedContext: [], missingContext: [], previousLoads: [] } };

    const { fixture, request, open, preferences, cached, cacheRevision } = setup(true, ready);
    request.mockResolvedValue(ready);
    await fixture.componentInstance.review(true);
    const canExecute = open.mock.calls[0][3].canExecute;
    expect(canExecute).toBeTypeOf('function'); expect(canExecute()).toBe(true);
    // Regeneration publishes a new cache revision before an Edit workout handoff can close the review.
    cached.mockReturnValue({ status: { ...ready, result: { ...ready.result!, requestId: 'regenerated-result' } }, sleepKey: 'night-a' });
    cacheRevision.update(value => value + 1); fixture.detectChanges();
    expect(canExecute()).toBe(true);

    if (change === 'view') fixture.destroy();
    else {
      preferences.update(value => ({ ...value, enabled: change !== 'disabled', controls: { ...value.controls,
        ...(change === 'day' ? { localDate: '2026-10-31' } : {}), ...(change === 'zone' ? { timeZone: 'UTC' } : {}) } }));
      fixture.detectChanges();
    }

    expect(canExecute()).toBe(false);
    expect(request).toHaveBeenCalledOnce();
  });
  it('shows import deferral and resumes once from shared import completion without refreshing a ready result', async () => {
    const { fixture, importActive, request, setVisible } = setup(true, { localDate: '2026-10-30', state: 'waiting-import' });
    importActive.set(true); fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(1600); fixture.detectChanges();
    expect(request).not.toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).toContain('Waiting for history import');
    expect(fixture.nativeElement.textContent).toContain('Use available data');
    importActive.set(false); fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(1600); fixture.detectChanges();
    expect(request.mock.calls.map(call => call[1])).toEqual(['prepare']);
    const calls = request.mock.calls.length;
    setVisible(false); fixture.detectChanges(); setVisible(true); fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(1600);
    expect(request).toHaveBeenCalledTimes(calls);
  });
  it('rechecks once when import completion arrives during a deferred request', async () => {
    const { fixture, importActive, request } = setup();
    importActive.set(true); fixture.detectChanges();
    let finish!: (status: DailyWorkoutSuggestionStatus) => void;
    const original = request.getMockImplementation()!;
    request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = fixture.componentInstance.load();
    fixture.detectChanges(); importActive.set(false); fixture.detectChanges();
    request.mockImplementation(original);
    finish({ localDate: '2026-10-30', state: 'waiting-import' }); await pending;
    await vi.advanceTimersByTimeAsync(1600); fixture.detectChanges();
    expect(fixture.componentInstance.status()?.state).toBe('ready');
    const calls = request.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10_000); fixture.detectChanges();
    expect(request).toHaveBeenCalledTimes(calls);
  });
  it('opens the saved workout and shows live shared delivery status without new AI calls or focus reads', async () => {
    vi.stubGlobal('crypto', webcrypto);
    const { fixture, workouts, request, delivery, deliveryOpen } = setup(true, { localDate: '2026-10-30', state: 'planned' });
    const registry = TestBed.inject(MatIconRegistry), sanitizer = TestBed.inject(DomSanitizer);
    registry.addSvgIconLiteral('suunto', sanitizer.bypassSecurityTrustHtml(readFileSync('src/assets/logos/suunto.svg', 'utf8')));
    const workout = savedWorkout();

    const setting = { schemaVersion: 1 as const, scope: 'workout' as const, scopeId: workout.id, provider: 'suunto' as const,
      revision: 1, enabled: true, suppressed: false, timeZone: 'Europe/Helsinki', destinationKey: 'safe', connectionEpoch: 0,
      scopeGeneration: 0, associationPlanId: null, approvedDigest: null, updatedAtMs: 1 };

    const pending = { schemaVersion: 1 as const, id: createHash('sha256').update(JSON.stringify(['owner', 'suunto', 'safe', workout.id])).digest('hex'),
      workoutId: workout.id, planId: null, provider: 'suunto' as const, status: 'pending' as const, hasRemoteCopy: false,
      differsFromQS: false, timeZone: 'Europe/Helsinki', approvalDigest: null, issues: [], lastAcceptedAtMs: null,
      lastAttemptAtMs: null, retryCount: 0, nextRetryAtMs: null, updatedAtMs: 1 };

    const view = new BehaviorSubject<TrainingDeliveryView>({ settings: [setting], statuses: [pending] });
    delivery.watchSummaryScope.mockReturnValue(view);
    workouts.next([workout]); fixture.detectChanges();
    await vi.waitFor(() => { fixture.detectChanges(); expect(fixture.nativeElement.textContent).toContain('Waiting to send'); });
    expect(fixture.nativeElement.querySelector('a[aria-label="Open Saved easy run"]').getAttribute('href')).toBe('/training/plans/workout/saved-workout');
    const button = fixture.debugElement.query(By.directive(TrainingDeliveryButtonComponent)).componentInstance as TrainingDeliveryButtonComponent;
    button.open();
    expect(deliveryOpen).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ data: { scope: 'workout', id: workout.id, title: workout.title } }));
    exportQa(fixture.nativeElement, 'planned-waiting-send');
    view.next({ settings: [setting], statuses: [{ ...pending, status: 'delivered', hasRemoteCopy: true, lastAcceptedAtMs: Date.now() }] });
    await vi.waitFor(() => { fixture.detectChanges(); expect(fixture.nativeElement.textContent).toContain('Sent to Suunto'); });
    exportQa(fixture.nativeElement, 'planned-sent');
    view.next({ settings: [setting], statuses: [{ ...pending, status: 'failed', issues: ['Delivery failed'] }] });
    await vi.waitFor(() => { fixture.detectChanges(); expect(fixture.nativeElement.textContent).toMatch(/failed|attention/i); });
    exportQa(fixture.nativeElement, 'planned-send-failed');
    fixture.componentInstance.visible.set(false); fixture.detectChanges();
    fixture.componentInstance.visible.set(true); fixture.detectChanges();
    expect(delivery.watchSummaryScope).toHaveBeenCalledOnce();
    expect(request).not.toHaveBeenCalled();
    workouts.next([]); fixture.detectChanges(); expect(view.observed).toBe(false);
    expect(fixture.debugElement.query(By.directive(TrainingDeliveryButtonComponent))).toBeNull();
  });

  it('shares the real service cache across Today rows and refreshes the saved-zone day on foreground return', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(new Date('2026-10-30T07:00Z'));
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    restoreVisibility = () => visibility.mockRestore();
    const controls = defaultDayWorkoutControls('2026-10-30', 'Europe/Helsinki');

    const user = signal({ uid: 'owner', settings: { unitSettings: {}, appSettings: { dailyWorkoutSuggestion: {
      enabled: true, followRoutine: true, controls } } } });

    const ready: DailyWorkoutSuggestionStatus = { localDate: '2026-10-30', state: 'ready', controls, result: {
      requestId: 'daily-suggestion:2026-10-30', observedAt: new Date().toISOString(), kind: 'rest', rationale: 'Easy day.',
      draft: null, usedContext: [], missingContext: [], previousLoads: [] } };

    let finish!: (value: { data: DailyWorkoutSuggestionStatus }) => void;

    const call = vi.fn(async (_name: string, request: { action: string }) => request.action === 'prepare'
      ? new Promise<{ data: DailyWorkoutSuggestionStatus }>(resolve => { finish = resolve; })
      : { data: { localDate: dayWorkoutLocalDate(new Date(), controls.timeZone), state: 'waiting-sleep' } as DailyWorkoutSuggestionStatus });

    const values = new Map<string, string>();
    TestBed.configureTestingModule({ imports: [DailyWorkoutSuggestionComponent], providers: [importProvider(), DailyWorkoutSuggestionService,
      provideRouter([]), deliveryProvider(),
      { provide: MAT_ICON_DEFAULT_OPTIONS, useValue: { fontSet: 'material-symbols-rounded' } },
      { provide: Auth, useValue: { currentUser: { uid: 'owner' } } },
      { provide: AppUserService, useValue: { user, user$: of(user()), isProSignal: () => true } },
      { provide: AppFunctionsService, useValue: { call } },
      { provide: AppAnalyticsService, useValue: { logEvent: vi.fn() } },
      { provide: AppWindowService, useValue: { windowRef: { sessionStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key),
      } } } },
      { provide: TrainingPlansService, useValue: { calendarRestDayChanges$: new Subject(), watchCalendarRestDay: () => of(null), lastCalendarRestDayRevision: () => 0, stateRevisionChanges$: new Subject(), lastVerifiedStateRevision: () => undefined, watchCalendarSchedule: () => of(savedSchedule()) } },
      { provide: DayWorkoutService, useValue: { open: vi.fn() } },
      { provide: AppHapticsService, useValue: { selection: vi.fn(), success: vi.fn(), error: vi.fn() } },
    ] });

    const mount = () => {
      const fixture = TestBed.createComponent(DailyWorkoutSuggestionComponent);
      fixture.componentRef.setInput('ownerUid', 'owner'); fixture.componentRef.setInput('localDate', '2026-10-30');
      fixture.componentRef.setInput('sleepKey', 'night-a'); fixture.componentRef.setInput('dataReady', true);
      fixture.detectChanges();

      return fixture;
    };

    const first = mount(); await vi.advanceTimersByTimeAsync(1600); first.detectChanges();
    expect(call.mock.calls.map(args => args[1].action)).toEqual(['prepare']);
    first.componentInstance.visible.set(false); first.detectChanges(); first.destroy();
    const second = mount(); await vi.advanceTimersByTimeAsync(1600); second.detectChanges();
    expect(call).toHaveBeenCalledTimes(1);
    finish({ data: ready }); await vi.advanceTimersByTimeAsync(0); second.detectChanges();
    expect(second.componentInstance.status()).toEqual(ready); second.destroy();
    const third = mount(); expect(third.nativeElement.textContent).toContain('Rest day suggested');
    expect(third.componentInstance.busy()).toBe(false);
    await vi.advanceTimersByTimeAsync(1600); expect(call).toHaveBeenCalledTimes(1);
    // Helsinki rolls over while the parent's browser-local day can still be Oct 30.
    third.componentInstance.visible.set(false); third.detectChanges();
    vi.setSystemTime(new Date('2026-10-30T22:01Z'));
    third.componentInstance.visible.set(true); third.detectChanges();
    expect(third.componentInstance.localDate()).toBe('2026-10-30');
    expect(third.componentInstance.preferences().controls.localDate).toBe('2026-10-31');
    expect(third.componentInstance.status()).toBeNull();
    await vi.advanceTimersByTimeAsync(1600); third.detectChanges();
    expect(call.mock.calls.map(args => args[1].action)).toEqual(['prepare', 'prepare']);

    const nextReady: DailyWorkoutSuggestionStatus = { ...ready, localDate: '2026-10-31',
      controls: { ...controls, localDate: '2026-10-31' },
      result: { ...ready.result!, requestId: 'daily-suggestion:2026-10-31', observedAt: new Date().toISOString() } };

    finish({ data: nextReady }); await vi.advanceTimersByTimeAsync(0); third.detectChanges();
    expect(third.componentInstance.status()).toEqual(nextReady);
    third.componentInstance.visible.set(false); third.detectChanges();
    third.componentInstance.visible.set(true); third.detectChanges();
    await vi.advanceTimersByTimeAsync(1600); expect(call).toHaveBeenCalledTimes(2);
  });
  it('restores a cached covered day immediately without a loading flash or API read', async () => {
    const { fixture, request } = setup(true, { localDate: '2026-10-30', state: 'planned' });
    expect(fixture.nativeElement.querySelector('.compact-row__title')?.textContent).toContain('Today’s workout');
    expect(fixture.nativeElement.textContent).toContain('Your workout is planned for today.');
    expect(fixture.nativeElement.textContent).not.toContain('Today’s suggestion');
    expect([...fixture.nativeElement.querySelectorAll('button')].some((button: HTMLButtonElement) => button.textContent?.trim() === 'Review')).toBe(false);
    expect(fixture.componentInstance.busy()).toBe(false);
    await vi.advanceTimersByTimeAsync(1600); expect(request).not.toHaveBeenCalled();
  });
  it.each([true, false])('shows the rep-based session estimate or unknown total, never its timed subtotal (estimate: %s)', async estimated => {
    const { fixture, request } = setup();
    await vi.advanceTimersByTimeAsync(1600); fixture.detectChanges();

    const strength = { version: 1 as const, exercises: [{ id: 'squat', name: 'Squat', sets: [
      { id: 'first', ending: { kind: 'repetitions' as const, repetitions: 8 }, restAfterSeconds: 90 },
    ] }] };

    fixture.componentInstance.status.update(value => ({ ...value!, result: { ...value!.result!, kind: 'workout', draft: {
      title: 'Full-body strength', strength, structure: projectStrengthWorkoutToV1({ ...strength, workoutId: 'draft', revision: 1 }, ActivityTypes.StrengthTraining),
      ...(estimated ? { estimatedMinutes: { minimum: 20, maximum: 30 } } : {}),
    } } }));
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain(estimated
      ? 'Full-body strength · AI planning estimate: 20m 00s–30m 00s' : 'Full-body strength · Total session duration unknown');
    expect(fixture.nativeElement.textContent).not.toContain('01m 30s');
    expect(request.mock.calls.map(call => call[1])).toEqual(['prepare']);
  });
  it('shows live saved details after acceptance, using the existing prescription summary', async () => {
    const { fixture, workouts, watchCalendarSchedule, request, open, haptics } = setup();
    await vi.advanceTimersByTimeAsync(1600); fixture.detectChanges();
    expect(watchCalendarSchedule).not.toHaveBeenCalled();
    fixture.componentInstance.status.update(value => ({ ...value!, result: { ...value!.result!, kind: 'workout',
      draft: { title: 'Original suggestion', structure: savedWorkout().structure } } }));
    request.mockResolvedValueOnce(fixture.componentInstance.status()!);
    await fixture.componentInstance.review();
    workouts.next([savedWorkout()]);
    open.mock.calls[0][3].onAdded(); fixture.detectChanges();
    expect(watchCalendarSchedule).toHaveBeenCalledExactlyOnceWith('owner', '2026-10-30', '2026-10-30');
    expect(fixture.nativeElement.textContent).toContain('Saved easy run · 30m 00s');
    expect(fixture.nativeElement.textContent).toContain('Planned for today');
    const calls = request.mock.calls.length;
    workouts.next([savedWorkout({ title: 'Edited saved run', structure: { ...savedWorkout().structure,
      nodes: [{ kind: 'step', id: 'easy', purpose: 'work', ending: { kind: 'time', seconds: 600 }, targets: [] }] } })]);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Edited saved run · 10m 00s');
    expect(fixture.nativeElement.textContent).not.toContain('Saved easy run');
    expect(request).toHaveBeenCalledTimes(calls);
    expect(haptics.selection).not.toHaveBeenCalled();
  });
  it('shows only today’s planned workouts, counts additional ones, and respects display units', () => {
    const { fixture, workouts, user, watchCalendarSchedule } = setup(true, { localDate: '2026-10-30', state: 'planned' });

    const distance = savedWorkout({ title: 'Distance run', structure: { ...savedWorkout().structure,
      nodes: [{ kind: 'step', id: 'distance', purpose: 'work', ending: { kind: 'distance', meters: 5000 }, targets: [] }] } });

    workouts.next([savedWorkout({ localDate: '2026-10-29', title: 'Yesterday' }), savedWorkout({ lifecycle: 'skipped', title: 'Skipped' }),
      savedWorkout({ planId: 'inactive-plan', title: 'Inactive plan' }),
      distance, savedWorkout({ id: 'second', title: 'Second workout' }), savedWorkout({ localDate: '2026-10-31', title: 'Tomorrow' })]);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Distance run · Duration unknown');
    expect(fixture.nativeElement.textContent).toContain('5.00 Km');
    expect(fixture.nativeElement.textContent).toContain('+1 more');
    expect(fixture.nativeElement.querySelector('.compact-row__title')?.textContent).toContain('Today’s workouts');
    expect(fixture.componentInstance.plannedWorkouts()).toHaveLength(2);
    user.set({ uid: 'owner', settings: { unitSettings: { distanceUnits: DistanceUnits.Miles } } }); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('3.11 mi');
    expect(watchCalendarSchedule).toHaveBeenCalledOnce();
  });
  it.each(['owner', 'day'] as const)('clears private details across a %s change and releases the listener when no longer planned', change => {
    const { fixture, workouts, owner, preferences, watchCalendarSchedule } = setup(true, { localDate: '2026-10-30', state: 'planned' });
    workouts.next([savedWorkout()]); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Saved easy run');
    const other = new BehaviorSubject<ScheduledWorkoutV1[]>([]);

    if (change === 'day') preferences.update(value => ({ ...value, controls: { ...value.controls, localDate: '2026-10-31' } }));
    else {
      watchCalendarSchedule.mockReturnValue(other.pipe(map(items => savedSchedule(items))));
      owner.set('other'); fixture.componentRef.setInput('ownerUid', 'other');
    }

    expect(fixture.componentInstance.plannedWorkouts()).toEqual([]);
    fixture.detectChanges();
    expect(workouts.observed).toBe(false);
    expect(fixture.nativeElement.textContent).not.toContain('Saved easy run');
    fixture.componentInstance.status.set({ localDate: preferences().controls.localDate, state: 'completed' }); fixture.detectChanges();
    expect(fixture.componentInstance.plannedWorkouts()).toEqual([]);
    expect(other.observed).toBe(false);
  });
  it.each(['disabled', 'not-pro', 'destroyed'] as const)('releases the shared planned-workout consumer when %s', change => {
    const { fixture, workouts, pro, preferences } = setup(true, { localDate: '2026-10-30', state: 'planned' });
    workouts.next([savedWorkout()]); fixture.detectChanges();
    expect(workouts.observed).toBe(true);

    if (change === 'disabled') preferences.update(value => ({ ...value, enabled: false }));

    if (change === 'not-pro') pro.set(false);

    if (change === 'destroyed') fixture.destroy(); else fixture.detectChanges();
    expect(workouts.observed).toBe(false);
  });
  it('keeps the planned confirmation if optional saved details fail, without a status or generation request', () => {
    const { fixture, workouts, request } = setup(true, { localDate: '2026-10-30', state: 'planned' });
    workouts.next([savedWorkout()]); fixture.detectChanges();
    workouts.error(new Error('Schedule unavailable')); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Your workout is planned for today.');
    expect(fixture.nativeElement.textContent).not.toContain('Saved easy run');
    expect(fixture.componentInstance.status()?.state).toBe('planned');
    expect(request).not.toHaveBeenCalled();
  });
  it.each(['restore', 'incomplete'] as const)('withholds optional saved details during an %s schedule read', state => {
    const { fixture, watchCalendarSchedule } = setup();
    const schedule = new BehaviorSubject(savedSchedule([savedWorkout()]));
    watchCalendarSchedule.mockReturnValue(schedule);
    fixture.componentInstance.status.set({ localDate: '2026-10-30', state: 'planned' }); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Saved easy run');
    schedule.next({ ...savedSchedule([savedWorkout()]), ...(state === 'restore' ? { restoreUnavailable: true as const } : { workoutsComplete: false }) });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Your workout is planned for today.');
    expect(fixture.nativeElement.textContent).not.toContain('Saved easy run');
  });
  it.each([false, true])('resumes after deleting today’s last planned workout and reuses the daily result (already generated: %s)', async alreadyGenerated => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(new Date('2026-10-30T07:00Z'));
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    restoreVisibility = () => visibility.mockRestore();
    const controls = defaultDayWorkoutControls('2026-10-30', 'Europe/Helsinki');

    const user = signal({ uid: 'owner', settings: { unitSettings: {}, appSettings: { dailyWorkoutSuggestion: {
      enabled: true, followRoutine: true, controls } } } });

    const ready: DailyWorkoutSuggestionStatus = { localDate: controls.localDate, state: 'ready', controls, result: {
      requestId: 'daily-suggestion:2026-10-30', observedAt: new Date().toISOString(), kind: 'workout', rationale: 'Keep it easy.',
      draft: { title: 'Easy run', structure: { version: 1, sport: controls.sport, nodes: [
        { kind: 'step', id: 'easy', purpose: 'work', ending: { kind: 'time', seconds: 1800 }, targets: [] },
      ] } }, usedContext: [], missingContext: [], previousLoads: [] } };

    let covered = true, generated = alreadyGenerated, revision = 1;
    const generate = vi.fn(), revisions = new Subject<{ uid: string; revision: number }>();

    const call = vi.fn(async (_name: string, request: { action: string }) => {
      if (covered) return { data: { localDate: controls.localDate, state: 'planned' } as DailyWorkoutSuggestionStatus };

      if (request.action === 'prepare' && !generated) { generated = true; generate(); }

      return { data: generated ? ready : { localDate: controls.localDate, state: 'waiting' } as DailyWorkoutSuggestionStatus };
    });

    const values = new Map<string, string>(), haptics = { selection: vi.fn(), success: vi.fn(), error: vi.fn() };
    TestBed.configureTestingModule({ imports: [DailyWorkoutSuggestionComponent], providers: [importProvider(), DailyWorkoutSuggestionService,
      provideRouter([]), deliveryProvider(),
      { provide: MAT_ICON_DEFAULT_OPTIONS, useValue: { fontSet: 'material-symbols-rounded' } },
      { provide: Auth, useValue: { currentUser: { uid: 'owner' } } },
      { provide: AppUserService, useValue: { user, user$: of(user()), isProSignal: () => true } },
      { provide: AppFunctionsService, useValue: { call } },
      { provide: AppAnalyticsService, useValue: { logEvent: vi.fn() } },
      { provide: AppWindowService, useValue: { windowRef: { sessionStorage: {
        getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
      } } } },
      { provide: TrainingPlansService, useValue: { calendarRestDayChanges$: new Subject(), watchCalendarRestDay: () => of(null), lastCalendarRestDayRevision: () => 0, stateRevisionChanges$: revisions, lastVerifiedStateRevision: () => revision, watchCalendarSchedule: () => of(savedSchedule()) } },
      { provide: DayWorkoutService, useValue: { open: vi.fn() } }, { provide: AppHapticsService, useValue: haptics },
    ] });

    const mount = () => {
      const fixture = TestBed.createComponent(DailyWorkoutSuggestionComponent);
      fixture.componentRef.setInput('ownerUid', 'owner'); fixture.componentRef.setInput('localDate', controls.localDate);
      fixture.componentRef.setInput('sleepKey', 'night-a'); fixture.componentRef.setInput('dataReady', true);
      fixture.detectChanges();

      return fixture;
    };

    let fixture = mount(); await vi.advanceTimersByTimeAsync(1600); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Your workout is planned for today.');
    expect(call.mock.calls.map(args => args[1].action)).toEqual(['prepare']); expect(generate).not.toHaveBeenCalled();
    fixture.destroy(); fixture = mount(); await vi.advanceTimersByTimeAsync(1600);
    expect(call).toHaveBeenCalledOnce();
    // Removing one workout while another still covers the day must keep generation blocked.
    revisions.next({ uid: 'owner', revision: ++revision }); fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(1600); fixture.detectChanges();
    expect(fixture.componentInstance.status()?.state).toBe('planned'); expect(generate).not.toHaveBeenCalled();
    vi.setSystemTime(new Date('2026-10-30T13:00Z'));
    covered = false; revisions.next({ uid: 'owner', revision: ++revision }); fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(1600); fixture.detectChanges();
    expect(fixture.componentInstance.status()).toEqual(ready);
    expect(fixture.nativeElement.querySelector('.compact-row__title')?.textContent).toContain('Today’s suggestion');
    expect(fixture.nativeElement.textContent).not.toContain('Your workout is planned for today.');
    expect(fixture.nativeElement.textContent).toContain('Easy run');
    expect(generate).toHaveBeenCalledTimes(alreadyGenerated ? 0 : 1);
    expect(call.mock.calls.map(args => args[1].action)).toEqual(['prepare', 'prepare', 'prepare']);
    // Adding and deleting a replacement must expose the same daily draft, never generate a second one.
    covered = true; revisions.next({ uid: 'owner', revision: ++revision }); fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(1600); fixture.detectChanges();
    expect(fixture.componentInstance.status()?.state).toBe('planned');
    covered = false; revisions.next({ uid: 'owner', revision: ++revision }); fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(1600); fixture.detectChanges();
    expect(fixture.componentInstance.status()).toEqual(ready);
    const requests = call.mock.calls.length;
    fixture.componentInstance.visible.set(false); fixture.detectChanges();
    fixture.componentInstance.visible.set(true); fixture.detectChanges();
    revisions.next({ uid: 'owner', revision });
    await vi.advanceTimersByTimeAsync(1600); expect(call).toHaveBeenCalledTimes(requests);
    expect(generate).toHaveBeenCalledTimes(alreadyGenerated ? 0 : 1);
    expect(haptics.success).not.toHaveBeenCalled(); expect(haptics.error).not.toHaveBeenCalled();
  });
  it('does not recheck cached waiting Sleep when the same night is hydrated again', async () => {
    const { fixture, request } = setup(true, { localDate: '2026-10-30', state: 'waiting-sleep' });
    fixture.componentRef.setInput('sleepKey', 'night-a'); fixture.detectChanges();
    fixture.componentRef.setInput('sleepRevision', 44); fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(1600); expect(request).not.toHaveBeenCalled();
    fixture.componentRef.setInput('sleepKey', 'night-b'); fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(1600); fixture.detectChanges();
    expect(request.mock.calls.map(call => call[1])).toEqual(['prepare']);
  });

  it('stays off by default and does no private reads for free or shared dashboards', async () => {
    const { fixture, request, pro } = setup(false);
    expect(fixture.nativeElement.textContent).toContain('Set up'); exportQa(fixture.nativeElement, 'daily-setup');
    await vi.advanceTimersByTimeAsync(1600); expect(request).not.toHaveBeenCalled();
    pro.set(false); fixture.detectChanges(); expect(fixture.nativeElement.textContent.trim()).toBe('');
  });
  it('waits for preference write acknowledgement before reading an optimistic local settings echo', async () => {
    const { fixture, request, saving } = setup(); saving.set(true); fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(1600); expect(request).not.toHaveBeenCalled();
    saving.set(false); fixture.detectChanges(); await vi.advanceTimersByTimeAsync(1600);
    expect(request.mock.calls.map(call => call[1])).toEqual(['prepare']);
  });
  it('opens guidance after a fresh coverage check without offering to add or send a workout', async () => {
    const ready: DailyWorkoutSuggestionStatus = { localDate: '2026-10-30', state: 'ready', controls: defaultDayWorkoutControls('2026-10-30', 'Europe/Helsinki'),
      result: { version: 1, kind: 'event-advice', requestId: 'daily-suggestion:2026-10-30', observedAt: '2026-10-30T07:00Z',
        rationale: 'Follow your event routine.', events: [{ name: 'Race day', localDate: '2026-10-30' }], draft: null, previousLoads: [], usedContext: [], missingContext: [] } };

    const { fixture, request, open, openEventGuidance } = setup(true, ready);
    await vi.advanceTimersByTimeAsync(0); fixture.detectChanges(); request.mockResolvedValue(ready);
    expect(fixture.nativeElement.textContent).toContain('View guidance');
    expect(fixture.nativeElement.querySelector('.suggestion-rationale').textContent).toBe('Follow your event routine.');
    expect(fixture.nativeElement.textContent).not.toContain('Included with Pro');
    expect(fixture.nativeElement.textContent).not.toContain('Add & send');
    await fixture.componentInstance.review();
    expect(request).toHaveBeenLastCalledWith('owner', 'status', expect.any(Function), undefined, true);
    expect(openEventGuidance).toHaveBeenCalledWith('owner', ready.result, expect.any(Function)); expect(open).not.toHaveBeenCalled();
  });
  it('waits for Today data, prepares once, and opens the existing review without saving', async () => {
    const { fixture, request, event, open, haptics } = setup();
    fixture.componentRef.setInput('dataReady', false); fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(1600); expect(request).not.toHaveBeenCalled();
    fixture.componentRef.setInput('dataReady', true); fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(1600); fixture.detectChanges();
    expect(request.mock.calls.map(call => call[1])).toEqual(['prepare']);
    expect(fixture.nativeElement.textContent).toContain('Rest day suggested');
    expect(fixture.nativeElement.querySelector('.suggestion-rationale').textContent).toBe('An easy day.');
    expect(fixture.nativeElement.textContent).not.toContain('Included with Pro');
    exportQa(fixture.nativeElement, 'daily-rest'); expect(haptics.success).not.toHaveBeenCalled();
    const value = fixture.componentInstance.status()!;
    const rationale = 'An easy run fits your usual Friday routine while keeping the effort low after yesterday’s training. Keep a conversational pace and shorten the session if you feel tired.';
    fixture.componentInstance.status.set({ ...value, result: { ...value.result!, kind: 'workout', rationale, draft: {
      title: 'Easy run', structure: { version: 1, sport: value.controls!.sport, nodes: [{ kind: 'step', id: 'easy', purpose: 'work',
        ending: { kind: 'time', seconds: 1800 }, targets: [], note: 'Comfortable effort' }] },
    } } });
    fixture.detectChanges(); exportQa(fixture.nativeElement, 'daily-ready');
    expect(fixture.nativeElement.querySelector('.suggestion-rationale').textContent).toBe(rationale);
    expect(fixture.nativeElement.textContent).not.toContain('Included with Pro');
    expect(request.mock.calls.map(call => call[1])).toEqual(['prepare']);
    request.mockResolvedValueOnce(fixture.componentInstance.status()!);
    await fixture.componentInstance.review();
    expect(open).toHaveBeenCalledWith('owner', '2026-10-30', expect.any(String), expect.objectContaining({ initialResult: expect.any(Object), onAdded: expect.any(Function) }));
    expect(open.mock.calls[0][3].initialResult.rationale).toBe(rationale);
    expect(event).toHaveBeenCalledWith('owner', 'reviewed', 'ready');
    expect(event).not.toHaveBeenCalledWith('owner', 'added', 'ready');
  });
  it.each(['planned', 'completed', 'rest-day', 'dismissed', 'off'] as const)(
    'rechecks coverage on Review and withholds a cached draft when today is %s', async state => {
      const { fixture, request, open, event } = setup();
      await vi.advanceTimersByTimeAsync(1600); fixture.detectChanges(); request.mockClear();
      request.mockResolvedValueOnce({ localDate: '2026-10-30', state });
      await fixture.componentInstance.review(); fixture.detectChanges();
      expect(request).toHaveBeenCalledExactlyOnceWith('owner', 'status', expect.any(Function), undefined, true);
      expect(fixture.componentInstance.status()?.state).toBe(state);
      expect(open).not.toHaveBeenCalled(); expect(event).not.toHaveBeenCalledWith('owner', 'reviewed', 'ready');
      expect(fixture.componentInstance.busy()).toBe(false);
    });
  it('keeps a cached draft reviewable after a failed coverage check and gives error feedback', async () => {
    const { fixture, request, open, haptics } = setup();
    await vi.advanceTimersByTimeAsync(1600); fixture.detectChanges();
    const ready = fixture.componentInstance.status()!;
    request.mockRejectedValueOnce(Error('Offline'));
    await fixture.componentInstance.review(); fixture.detectChanges();
    expect(open).not.toHaveBeenCalled(); expect(haptics.error).toHaveBeenCalledOnce();
    expect(fixture.nativeElement.querySelector('[role="alert"]')?.textContent).toContain('Try Review again');
    expect(fixture.componentInstance.busy()).toBe(false);
    request.mockResolvedValueOnce(ready); await fixture.componentInstance.review();
    expect(open).toHaveBeenCalledOnce(); expect(fixture.componentInstance.actionError()).toBeNull();
  });
  it.each(['day', 'account', 'destroy'] as const)('does not open a late coverage result after %s changes', async change => {
    const { fixture, request, open, owner, preferences } = setup();
    await vi.advanceTimersByTimeAsync(1600); fixture.detectChanges();
    const ready = fixture.componentInstance.status()!;
    let finish!: (value: DailyWorkoutSuggestionStatus) => void;
    request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = fixture.componentInstance.review();

    if (change === 'account') { owner.set('other'); fixture.detectChanges(); }

    if (change === 'day') {
      preferences.update(value => ({ ...value, controls: { ...value.controls, localDate: '2026-10-31' } }));
      fixture.componentRef.setInput('localDate', '2026-10-31'); fixture.detectChanges();
    }

    if (change === 'destroy') fixture.destroy();
    finish(ready); await pending; expect(open).not.toHaveBeenCalled();
  });
  it('keeps Review and its Add callback valid across a browser-date change within the same saved-zone day', async () => {
    const { fixture, request, open, remember } = setup();
    await vi.advanceTimersByTimeAsync(1600); fixture.detectChanges();
    const ready = fixture.componentInstance.status()!;
    let finish!: (value: DailyWorkoutSuggestionStatus) => void;
    request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = fixture.componentInstance.review();
    fixture.componentRef.setInput('localDate', '2026-10-31'); fixture.detectChanges();
    finish(ready); await pending;
    expect(open).toHaveBeenCalledExactlyOnceWith('owner', '2026-10-30', expect.any(String),
      expect.objectContaining({ initialResult: ready.result }));
    // Add still belongs to the same reviewed day despite the changed browser date.
    open.mock.calls[0][3].onAdded();
    expect(remember).toHaveBeenCalledExactlyOnceWith('owner', { localDate: '2026-10-30', state: 'planned' });
    expect(fixture.componentInstance.status()?.state).toBe('planned');
  });
  it('keeps a pending dismissal valid when only the browser date changes', async () => {
    const { fixture, request, haptics, event } = setup();
    let finish!: (value: DailyWorkoutSuggestionStatus) => void;
    request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = fixture.componentInstance.dismiss();
    fixture.componentRef.setInput('localDate', '2026-10-31'); fixture.detectChanges();
    finish({ localDate: '2026-10-30', state: 'dismissed' }); await pending; fixture.detectChanges();
    expect(fixture.componentInstance.status()?.state).toBe('dismissed');
    expect(haptics.success).toHaveBeenCalledOnce(); expect(event).toHaveBeenCalledWith('owner', 'dismissed');
    expect(fixture.componentInstance.actionBusy()).toBe(false);
  });
  it.each(['workout', 'rest'] as const)('remembers an accepted %s even when Today was destroyed while the review stayed open', async kind => {
    const { fixture, request, open, remember } = setup();
    await vi.advanceTimersByTimeAsync(1600); fixture.detectChanges();
    request.mockResolvedValueOnce(fixture.componentInstance.status()!);
    await fixture.componentInstance.review();
    const onAdded = open.mock.calls[0][3].onAdded;
    fixture.destroy(); onAdded(kind);
    expect(remember).toHaveBeenCalledExactlyOnceWith('owner', { localDate: '2026-10-30', state: kind === 'rest' ? 'rest-day' : 'planned' });
  });
  it('drops late replies after account changes and destroy', async () => {
    const { fixture, request, owner } = setup(); let resolve!: (value: any) => void;
    request.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    const pending = fixture.componentInstance.load(); owner.set('other'); fixture.detectChanges();
    resolve({ localDate: '2026-10-30', state: 'ready' }); await pending; fixture.detectChanges();
    expect(fixture.componentInstance.status()).toBeNull();
    fixture.destroy(); await vi.advanceTimersByTimeAsync(1600); expect(request).toHaveBeenCalledOnce();
  });
  it.each([['day', 'workout'], ['account', 'workout'], ['day', 'rest'], ['account', 'rest']] as const)(
    'fences acceptance after a %s change (suggestion: %s)', async (change, kind) => {
    const { fixture, open, preferences, owner, event, request, remember } = setup();
    await vi.advanceTimersByTimeAsync(1600); fixture.detectChanges();
    const ready = fixture.componentInstance.status()!;

    if (kind === 'workout') fixture.componentInstance.status.set({ ...ready, result: { ...ready.result!, kind: 'workout', draft: {
      title: 'Easy run', structure: { version: 1, sport: ready.controls!.sport, nodes: [{ kind: 'step', id: 'easy', purpose: 'work',
        ending: { kind: 'time', seconds: 1800 }, targets: [] }] },
    } } });
    request.mockResolvedValueOnce(fixture.componentInstance.status()!);
    await fixture.componentInstance.review();
    const onAdded = open.mock.calls[0][3].onAdded;
    const requestsBeforeAcceptance = request.mock.calls.length;
    onAdded(kind);
    fixture.detectChanges();
    expect(fixture.componentInstance.status()).toEqual({ localDate: '2026-10-30', state: kind === 'rest' ? 'rest-day' : 'planned' });
    expect(fixture.nativeElement.textContent).toContain(kind === 'rest' ? 'Today is a rest day.' : 'Your workout is planned for today.');
    await vi.advanceTimersByTimeAsync(1600);
    expect(request).toHaveBeenCalledTimes(requestsBeforeAcceptance);
    const nextDate = change === 'day' ? '2026-10-31' : '2026-10-30';

    if (change === 'day') {
      preferences.update(value => ({ ...value, controls: { ...value.controls, localDate: nextDate } }));
      fixture.componentRef.setInput('localDate', nextDate);
    } else { owner.set('other'); fixture.componentRef.setInput('ownerUid', 'other'); }

    fixture.detectChanges();
    fixture.componentInstance.status.set({ localDate: nextDate, state: 'completed' });
    onAdded(kind);
    expect(fixture.componentInstance.status()).toEqual({ localDate: nextDate, state: 'completed' });
    expect(remember).toHaveBeenCalledOnce();
    expect(event).toHaveBeenCalledWith('owner', 'added', kind === 'rest' ? 'rest-day' : 'ready');
  });
  it('uses saved source opt-outs in preferences and keeps disable available after dismissal', async () => {
    const { fixture, open, request, save, event } = setup();
    await fixture.componentInstance.configure();
    const config = open.mock.calls[0][3]; expect(config.mode).toBe('preferences');
    await config.savePreferences({ ...config.initialControls, timelineContext: false }, false);
    expect(save).toHaveBeenCalledWith('owner', expect.objectContaining({ enabled: true, followRoutine: false, controls: expect.objectContaining({ timelineContext: false }) }), { enabled: false, providers: [] });
    expect(event).toHaveBeenCalledWith('owner', 'preferences_saved');
    expect(event).not.toHaveBeenCalledWith('owner', 'enabled');
    fixture.detectChanges();
    await fixture.componentInstance.dismiss(); fixture.detectChanges();
    expect(request).toHaveBeenCalledWith('owner', 'dismiss', expect.any(Function), '2026-10-30');
    expect(fixture.nativeElement.textContent).toContain('Dismissed for today');
    expect(fixture.nativeElement.querySelector('[aria-label="Daily workout options"]')).toBeTruthy();
  });
  it('passes explicit delivery choices to review and saves them separately without restarting daily generation', async () => {
    const { fixture, open, request, save, user, watchCalendarSchedule } = setup();
    await vi.advanceTimersByTimeAsync(1600); fixture.detectChanges();
    const component = fixture.componentInstance, status = component.status()!;

    const ready: DailyWorkoutSuggestionStatus = { ...status, result: { ...status.result!, kind: 'workout',
      draft: { title: 'Easy run', structure: savedWorkout().structure } } };

    component.status.set(ready);
    const before = request.mock.calls.length, delivery = { enabled: true, providers: ['garmin' as const] };
    user.update(value => ({ ...value, settings: { ...value.settings, appSettings: { dailyWorkoutDelivery: delivery } } }));
    fixture.detectChanges(); await vi.advanceTimersByTimeAsync(1600);
    expect(request).toHaveBeenCalledTimes(before); expect(watchCalendarSchedule).not.toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).toContain('After approval · Garmin');
    request.mockResolvedValueOnce(ready); await component.review();
    expect(open.mock.calls[0][3].dailyDelivery).toEqual(delivery);
    open.mockClear(); await component.configure();
    const options = open.mock.calls[0][3]; expect(options.dailyDelivery).toEqual(delivery);
    await options.savePreferences(options.initialControls, true, { enabled: false, providers: ['garmin'] });
    expect(save).toHaveBeenCalledWith('owner', expect.any(Object), { enabled: false, providers: ['garmin'] });
  });
  it.each([false, true])('keeps disable feedback through settings effects (failure: %s)', async fail => {
    const { fixture, save, saving, preferences, haptics, event, request } = setup();
    let finish!: () => void;
    save.mockImplementationOnce(async (_uid, value) => {
      saving.set(true); await new Promise<void>(resolve => { finish = resolve; });
      saving.set(false);

      if (fail) throw Error('Write rejected'); preferences.set(value);
    });
    const pending = fixture.componentInstance.disable(); fixture.detectChanges();
    expect(fixture.componentInstance.busy()).toBe(true);
    await vi.advanceTimersByTimeAsync(1600); expect(request).not.toHaveBeenCalled();
    finish(); await pending; fixture.detectChanges();
    expect(fixture.componentInstance.busy()).toBe(false);

    if (fail) {
      expect(fixture.nativeElement.querySelector('[role="alert"]')?.textContent).toContain('could not be saved');
      expect(haptics.error).toHaveBeenCalledOnce(); expect(event).not.toHaveBeenCalledWith('owner', 'disabled');
    } else { expect(haptics.success).toHaveBeenCalledOnce(); expect(event).toHaveBeenCalledWith('owner', 'disabled'); }
  });
  it('does not let an automatic refresh supersede a dismiss action', async () => {
    const { fixture, request, haptics } = setup(); let finish!: (value: any) => void;
    request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = fixture.componentInstance.dismiss();
    await vi.advanceTimersByTimeAsync(1600);
    expect(request).toHaveBeenCalledOnce();
    finish({ localDate: '2026-10-30', state: 'dismissed' }); await pending; fixture.detectChanges();
    expect(fixture.componentInstance.status()?.state).toBe('dismissed'); expect(haptics.success).toHaveBeenCalledOnce();
  });
  it('drops action feedback after a day or account changes', async () => {
    const { fixture, request, preferences, haptics } = setup(); let finish!: (value: any) => void;
    request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = fixture.componentInstance.dismiss();
    preferences.update(value => ({ ...value, controls: { ...value.controls, localDate: '2026-10-31' } }));
    fixture.componentRef.setInput('localDate', '2026-10-31'); fixture.detectChanges();
    finish({ localDate: '2026-10-30', state: 'dismissed' }); await pending;
    expect(haptics.success).not.toHaveBeenCalled(); expect(fixture.componentInstance.status()).toBeNull();
  });
  it('waits without polling, retries when Sleep syncs after noon, and leaves a ready suggestion unchanged', async () => {
    const { fixture, request, haptics } = setup(); let synced = false;
    const ready = await request('owner', 'prepare'); request.mockClear();
    request.mockImplementation(async (_uid, action) => synced && action === 'prepare' ? ready : { localDate: '2026-10-30', state: 'waiting-sleep' } as any);
    await vi.advanceTimersByTimeAsync(1600); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Waiting for your latest sleep'); exportQa(fixture.nativeElement, 'daily-waiting');
    const attempts = request.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000); expect(request).toHaveBeenCalledTimes(attempts);
    vi.setSystemTime(new Date('2026-10-30T13:00Z'));
    synced = true; fixture.componentRef.setInput('sleepRevision', 1); fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(1600); fixture.detectChanges();
    expect(fixture.componentInstance.status()?.state).toBe('ready'); expect(haptics.success).not.toHaveBeenCalled();
    const completed = request.mock.calls.length;
    fixture.componentRef.setInput('sleepRevision', 2); fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(1600); expect(request).toHaveBeenCalledTimes(completed);
  });
  it('notices Sleep arriving during an in-flight context read and coalesces the follow-up', async () => {
    const { fixture, request } = setup(); let finish!: (value: any) => void;
    request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = fixture.componentInstance.load();
    fixture.componentRef.setInput('sleepRevision', 1); fixture.detectChanges();
    finish({ localDate: '2026-10-30', state: 'waiting-sleep' });
    await pending; fixture.detectChanges();
    const attempts = request.mock.calls.length;
    await vi.advanceTimersByTimeAsync(1600); fixture.detectChanges();
    expect(request.mock.calls.length).toBeGreaterThan(attempts);
    expect(fixture.componentInstance.status()?.state).toBe('ready');
  });
  it('retains an in-flight result while Today readiness reloads without issuing another request', async () => {
    const { fixture, request } = setup();
    const ready = await request('owner', 'prepare'); request.mockClear();
    let finish!: (value: any) => void;
    request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = fixture.componentInstance.load();
    fixture.componentRef.setInput('dataReady', false); fixture.detectChanges();
    fixture.componentRef.setInput('sleepRevision', 1);
    fixture.componentRef.setInput('dataReady', true); fixture.detectChanges();
    finish(ready); await pending; fixture.detectChanges();
    expect(fixture.componentInstance.status()?.state).toBe('ready');
    await vi.advanceTimersByTimeAsync(1600);
    expect(request).toHaveBeenCalledOnce();
  });
  it.each(['ready', 'planned', 'completed', 'rest-day', 'dismissed', 'failed', 'preparing', 'waiting-sleep'] as const)(
    'keeps the %s row through tab switches without another API read', async state => {
      const { fixture, request, setVisible } = setup();
      const ready = await request('owner', 'prepare'); request.mockClear();
      request.mockResolvedValue({ ...ready, state } as any);
      await vi.advanceTimersByTimeAsync(1600); fixture.detectChanges();
      const status = fixture.componentInstance.status(), summary = fixture.componentInstance.summary();
      const attempts = request.mock.calls.length;

      for (let visit = 0; visit < 3; visit++) {
        setVisible(false);
        expect(fixture.componentInstance.status()).toBe(status);
        setVisible(true); await vi.advanceTimersByTimeAsync(1600); fixture.detectChanges();
        expect(fixture.componentInstance.status()).toBe(status);
        expect(fixture.componentInstance.summary()).toBe(summary);
        expect(fixture.componentInstance.busy()).toBe(false);
      }

      fixture.componentRef.setInput('dataReady', false); fixture.detectChanges();
      fixture.componentRef.setInput('dataReady', true); fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(1600);
      expect(request).toHaveBeenCalledTimes(attempts);
    });
  it('retains a read that finishes in a hidden tab and counts it shown on return', async () => {
    const { fixture, request, event, setVisible } = setup();
    const ready = await request('owner', 'prepare'); request.mockClear();
    let finish!: (value: typeof ready) => void;
    request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = fixture.componentInstance.load(); setVisible(false);
    expect(fixture.componentInstance.busy()).toBe(true);
    finish(ready); await pending; fixture.detectChanges();
    expect(fixture.componentInstance.status()).toBe(ready);
    expect(event).not.toHaveBeenCalledWith('owner', 'shown', 'ready');
    setVisible(true); await vi.advanceTimersByTimeAsync(1600); fixture.detectChanges();
    expect(request).toHaveBeenCalledOnce();
    expect(event).toHaveBeenCalledExactlyOnceWith('owner', 'shown', 'ready');
  });
  it('coalesces Sleep changes while hidden into one check on return', async () => {
    const { fixture, request, setVisible } = setup();
    const ready = await request('owner', 'prepare'); request.mockClear();
    request.mockResolvedValue({ localDate: '2026-10-30', state: 'waiting-sleep' } as any);
    await vi.advanceTimersByTimeAsync(1600); fixture.detectChanges();
    request.mockClear(); setVisible(false);
    fixture.componentRef.setInput('sleepRevision', 1); fixture.detectChanges();
    fixture.componentRef.setInput('sleepRevision', 2); fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(1600); expect(request).not.toHaveBeenCalled();
    request.mockResolvedValue(ready); setVisible(true);
    await vi.advanceTimersByTimeAsync(1600); fixture.detectChanges();
    expect(request).toHaveBeenCalledExactlyOnceWith('owner', 'prepare', expect.any(Function), undefined, true);
    expect(fixture.componentInstance.status()).toBe(ready);
  });
  it.each(['waiting', 'waiting-sleep'] as const)('defers %s preparation when a recovery status read finishes hidden', async state => {
    const { fixture, request, setVisible } = setup();
    let finish!: (value: any) => void;
    request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    fixture.componentInstance.error.set('Previous response lost');
    const pending = fixture.componentInstance.load(); setVisible(false);
    finish({ localDate: '2026-10-30', state }); await pending; fixture.detectChanges();
    expect(request.mock.calls.map(call => call[1])).toEqual(['status']);
    expect(fixture.componentInstance.status()?.state).toBe(state);
    setVisible(true); await vi.advanceTimersByTimeAsync(1600); fixture.detectChanges();
    expect(request.mock.calls.map(call => call[1])).toEqual(['status', 'prepare']);
    expect(fixture.componentInstance.status()?.state).toBe('ready');
    setVisible(false); setVisible(true); await vi.advanceTimersByTimeAsync(1600);
    expect(request).toHaveBeenCalledTimes(2);
  });
  it('keeps a failed read stable on tab return and allows an explicit retry', async () => {
    const { fixture, request, setVisible } = setup();
    request.mockRejectedValueOnce(Error('Offline'));
    await vi.advanceTimersByTimeAsync(1600); fixture.detectChanges();
    expect(fixture.componentInstance.error()).toBe('Could not retrieve today’s suggestion. Check again to see whether it finished.');
    expect(fixture.nativeElement.textContent).not.toContain('could not be generated');
    setVisible(false); setVisible(true); await vi.advanceTimersByTimeAsync(1600);
    expect(request).toHaveBeenCalledOnce();
    await fixture.componentInstance.load(); fixture.detectChanges();
    expect(fixture.componentInstance.status()?.state).toBe('ready');
    expect(fixture.componentInstance.error()).toBeNull();
  });
  it.each(['rest', 'workout'] as const)('keeps an invalidated %s recipe visible after a failed check, but requires fresh coverage before review', async kind => {
    const { fixture, request, cached, cacheRevision, open, setVisible, haptics } = setup();
    await vi.advanceTimersByTimeAsync(1600); fixture.detectChanges();
    const previous = fixture.componentInstance.status()!;

    const ready = kind === 'rest' ? previous : { ...previous, result: { ...previous.result!, kind,
      draft: { title: 'Saved easy run', structure: savedWorkout().structure } } };

    fixture.componentInstance.status.set(ready);
    request.mockClear(); request.mockRejectedValueOnce(Error('Offline'));
    cached.mockReturnValue(null); cacheRevision.update(value => value + 1); fixture.detectChanges();
    expect(fixture.componentInstance.status()).toBe(ready);
    await vi.advanceTimersByTimeAsync(1600); fixture.detectChanges();
    expect(request.mock.calls.map(call => call[1])).toEqual(['status']);
    expect(fixture.nativeElement.textContent).toContain(kind === 'rest' ? 'Rest day suggested' : 'Saved easy run');
    expect(fixture.nativeElement.textContent).toContain('Showing your saved suggestion');
    expect(fixture.nativeElement.textContent).toContain('Review');
    expect(fixture.nativeElement.textContent).not.toContain('Check again');
    expect(haptics.error).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    exportQa(fixture.nativeElement, `daily-check-failed-cached-${kind}`);
    setVisible(false); setVisible(true); await vi.advanceTimersByTimeAsync(1600);
    expect(request).toHaveBeenCalledOnce();
    request.mockRejectedValueOnce(Error('Still offline'));
    await fixture.componentInstance.review(); fixture.detectChanges();
    expect(open).not.toHaveBeenCalled();
    request.mockResolvedValueOnce({ localDate: '2026-10-30', state: 'rest-day' });
    await fixture.componentInstance.review(); fixture.detectChanges();
    expect(fixture.componentInstance.status()?.state).toBe('rest-day');
    expect(fixture.componentInstance.error()).toBeNull();
    expect(fixture.nativeElement.textContent).not.toContain('Rest day suggested');
    expect(open).not.toHaveBeenCalled();
    expect(request.mock.calls.every(call => call[1] === 'status')).toBe(true);
  });
  it.each(['day', 'account', 'preferences'] as const)('clears the display-only recipe after a %s change', async change => {
    const { fixture, request, preferences, owner } = setup();
    await vi.advanceTimersByTimeAsync(1600); fixture.detectChanges();
    expect(fixture.componentInstance.status()?.state).toBe('ready');
    request.mockClear();

    if (change === 'account') owner.set('other');
    else preferences.update(value => ({ ...value, controls: { ...value.controls,
      ...(change === 'day' ? { localDate: '2026-10-31' } : { minutes: 45 }) } }));
    fixture.detectChanges();
    expect(fixture.componentInstance.status()).toBeNull();
  });
  it('immediately replaces the display-only recipe with a verified rest day', async () => {
    const { fixture, cached, cacheRevision, request } = setup();
    await vi.advanceTimersByTimeAsync(1600); fixture.detectChanges(); request.mockClear();
    cached.mockReturnValue({ status: { localDate: '2026-10-30', state: 'rest-day' }, sleepKey: 'night-a' });
    cacheRevision.update(value => value + 1); fixture.detectChanges();
    expect(fixture.componentInstance.summary()).toBe('Today is a rest day.');
    await vi.advanceTimersByTimeAsync(1600); expect(request).not.toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).not.toContain('Review');
  });
  it('retrieves a lost preparation response without claiming failure or starting another preparation', async () => {
    const { fixture, request } = setup();
    const ready = await request('owner', 'prepare'); request.mockClear();
    request.mockRejectedValueOnce(Error('Response lost'));
    await vi.advanceTimersByTimeAsync(1600); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Check again to see whether it finished');
    expect(fixture.nativeElement.textContent).not.toContain('could not be generated');
    exportQa(fixture.nativeElement, 'daily-response-lost');
    request.mockResolvedValueOnce(ready);
    await fixture.componentInstance.load(); fixture.detectChanges();
    expect(request.mock.calls.map(call => call[1])).toEqual(['prepare', 'status']);
    expect(fixture.componentInstance.status()).toBe(ready);
    expect(fixture.componentInstance.error()).toBeNull();
  });
  it('offers manual generation only after the server confirms a failed generation', async () => {
    const { fixture } = setup(true, { localDate: '2026-10-30', state: 'failed' });
    expect(fixture.nativeElement.textContent).toContain('Today’s suggestion could not be generated.');
    expect(fixture.nativeElement.textContent).toContain('Generate manually');
    expect(fixture.nativeElement.textContent).not.toContain('Check again');
  });
  it('reports a confirmed generation failure once without counting cached displays or tab focus again', async () => {
    const { fixture, request, event, setVisible, cached, cacheRevision } = setup();
    const failed: DailyWorkoutSuggestionStatus = { localDate: '2026-10-30', state: 'failed', failureReason: 'invalid-output' };
    request.mockResolvedValue(failed);
    await vi.advanceTimersByTimeAsync(1600); fixture.detectChanges();
    expect(event).toHaveBeenCalledExactlyOnceWith('owner', 'failed', 'failed');
    setVisible(false); setVisible(true); await vi.advanceTimersByTimeAsync(1600);
    expect(request).toHaveBeenCalledOnce();
    await fixture.componentInstance.load(); fixture.detectChanges();
    expect(event).toHaveBeenCalledOnce();
    cached.mockReturnValue({ status: failed, sleepKey: 'night-a' });
    cacheRevision.update(value => value + 1); fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(1600);
    expect(event).toHaveBeenCalledOnce();
  });
  it.each([
    ['temporary-service', 'AI service was temporarily unavailable'],
    ['invalid-output', 'AI could not produce a valid workout'],
    ['unknown', 'Today’s suggestion could not be generated'],
  ] as const)('explains a confirmed %s failure and manual quota without retrying on focus', async (failureReason, message) => {
    const { fixture, request, setVisible, open } = setup(true, { localDate: '2026-10-30', state: 'failed', failureReason });
    expect(fixture.nativeElement.textContent).toContain(message);
    expect(fixture.nativeElement.textContent).toContain('Generate manually uses your Assistant allowance.');
    expect(fixture.nativeElement.textContent).not.toContain('Check again');
    exportQa(fixture.nativeElement, `daily-failed-${failureReason}`);
    setVisible(false); setVisible(true); await vi.advanceTimersByTimeAsync(1600);
    expect(request).not.toHaveBeenCalled();
    const manual = [...fixture.nativeElement.querySelectorAll('button')].find((button: HTMLButtonElement) => button.textContent?.trim() === 'Generate manually') as HTMLButtonElement;
    manual.click(); await vi.advanceTimersByTimeAsync(0);
    expect(open).toHaveBeenCalledExactlyOnceWith('owner', '2026-10-30', ActivityTypes.Running,
      { initialControls: fixture.componentInstance.preferences().controls });
    expect(request).not.toHaveBeenCalled();
  });
  it.each(['2026-10-30T00:30Z', '2026-10-30T10:00Z', '2026-10-30T13:00Z', '2026-10-30T20:30Z'])(
    'prepares on a fresh foreground visit at %s and stays cached on focus', async instant => {
      const { fixture, request, setVisible } = setup(); vi.setSystemTime(new Date(instant));
      await vi.advanceTimersByTimeAsync(1600); fixture.detectChanges();
      expect(request.mock.calls.map(call => call[1])).toEqual(['prepare']);
      expect(fixture.componentInstance.status()?.state).toBe('ready');
      setVisible(false); setVisible(true); await vi.advanceTimersByTimeAsync(1600);
      expect(request).toHaveBeenCalledOnce();
    });
  it('still retires in-flight reads when personalization changes', async () => {
    const { fixture, request, preferences } = setup();
    const ready = await request('owner', 'prepare'); request.mockClear();
    let finish!: (value: any) => void;
    request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = fixture.componentInstance.load();
    preferences.update(value => ({ ...value, controls: { ...value.controls, timelineContext: false } }));
    fixture.detectChanges(); finish(ready); await pending;
    expect(fixture.componentInstance.status()).toBeNull();
  });
  it('retains the waiting row but disables generation while readiness is loading again', () => {
    const { fixture, request } = setup();
    fixture.componentInstance.status.set({ localDate: '2026-10-30', state: 'waiting-sleep' });
    fixture.componentRef.setInput('dataReady', false); fixture.detectChanges();
    const button = [...fixture.nativeElement.querySelectorAll('button')].find((item: HTMLButtonElement) => item.textContent?.includes('Use available data')) as HTMLButtonElement;
    expect(button.disabled).toBe(true); button.click(); expect(request).not.toHaveBeenCalled();
    fixture.componentRef.setInput('dataReady', true); fixture.detectChanges();
    expect(button.disabled).toBe(false);
  });
  it('rechecks changed Sleep after noon without bypassing the gate and uses fallback only on an explicit click', async () => {
    const { fixture, request } = setup();
    const ready = await request('owner', 'prepare'); request.mockClear();
    request.mockImplementation(async (_uid, action) => action === 'use-available-data' ? ready
      : { localDate: '2026-10-30', state: 'waiting-sleep' } as any);
    fixture.componentInstance.status.set({ localDate: '2026-10-30', state: 'waiting-sleep' });
    fixture.detectChanges(); vi.setSystemTime(new Date('2026-10-30T13:00Z'));
    fixture.componentRef.setInput('sleepRevision', 1); fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(1600); fixture.detectChanges();
    expect(request.mock.calls.map(call => call[1])).toEqual(['prepare']);
    expect(fixture.componentInstance.status()?.state).toBe('waiting-sleep');
    const button = [...fixture.nativeElement.querySelectorAll('button')].find((item: HTMLButtonElement) => item.textContent?.includes('Use available data')) as HTMLButtonElement;
    button.click(); await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenLastCalledWith('owner', 'use-available-data', expect.any(Function), '2026-10-30');
    expect(fixture.componentInstance.status()?.state).toBe('ready');
  });

});
