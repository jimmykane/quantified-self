import { DestroyRef, Injectable, effect, inject, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Auth, type FirebaseUserType } from 'app/firebase/auth';
import { deleteField } from 'app/firebase/firestore';
import { defaultDayWorkoutControls, dayWorkoutLocalDate, parseGenerateDayWorkoutRequest, type GenerateDayWorkoutRequest } from '@shared/day-workout';
import { isDailyWorkoutFailureReason, isDailyWorkoutEventAdvice, dailyWorkoutSuggestionMergePatch, parseDailyWorkoutSuggestionPreferences, type RegenerateDailyWorkoutSuggestionRequest, type DailyWorkoutSuggestionPreferences, type DailyWorkoutSuggestionRequest, type DailyWorkoutSuggestionStatus } from '@shared/daily-workout-suggestion';
import { AppFunctionsService, callableDiagnosticErrorCode, type CallableFailureStage } from './app.functions.service';
import { AppUserService } from './app.user.service';
import { AppAnalyticsService } from './app.analytics.service';
import { AppWindowService } from './app.window.service';
import { TrainingPlansService } from './training-plans.service';
import { parseWorkoutStructureV1 } from '@shared/planned-workout';
import { isStrengthWorkoutSportV1, parseStrengthWorkoutDraftV1, strengthProjectionMatchesDetails } from '@shared/strength-workout';
import { DAILY_WORKOUT_SUGGESTION_SESSION_CACHE_KEY as CACHE_KEY } from '../shared/daily-workout-suggestion-cache';
import { Subscription, firstValueFrom, take } from 'rxjs';
import { LoggerService } from './logger.service';
import { calendarRestReadFailureDetails } from './training-rest-days.service';
import { parseDailyWorkoutDeliveryPreferences, type DailyWorkoutDeliveryPreferences } from '../helpers/daily-workout-delivery.helper';

const MAX_CACHE_CHARACTERS = 400_000;
const TRANSIENT_STATUS_CODES = ['internal', 'unavailable', 'deadline-exceeded'];
const states: DailyWorkoutSuggestionStatus['state'][] = ['off', 'waiting', 'waiting-sleep', 'waiting-import', 'waiting-training', 'ready', 'dismissed', 'failed', 'planned', 'completed', 'rest-day'];

interface CachedDailyWorkoutSuggestion {
  key: string; uid: string; status: DailyWorkoutSuggestionStatus | null; sleepKey: string | null;
  trainingKey?: string | null;
  scheduleRevision?: number | null;
  restDayRevision?: number;
}

interface DailyWorkoutSuggestionCache extends CachedDailyWorkoutSuggestion {
  authUser: FirebaseUserType | null; epoch: number; observedSleepKey: string | null; observedTrainingKey: string | null;
  pending: Map<string, Promise<DailyWorkoutSuggestionStatus>>;
}

@Injectable({ providedIn: 'root' })
export class DailyWorkoutSuggestionService {
  private readonly auth = inject(Auth);
  private readonly users = inject(AppUserService);
  private readonly functions = inject(AppFunctionsService);
  private readonly analytics = inject(AppAnalyticsService);
  private readonly window = inject(AppWindowService);
  private readonly plans = inject(TrainingPlansService);
  private readonly logger = inject(LoggerService);
  private diagnosticScope = '';
  private readonly reportedFailures = new Set<string>();
  private restRead: { uid: string; localDate: string; authUser: FirebaseUserType | null; subscription: Subscription } | null = null;
  private cache: DailyWorkoutSuggestionCache | null = null;
  readonly cacheRevision = signal(0);
  private writes: Promise<void> = Promise.resolve();
  readonly saving = signal(false);
  isOwner(uid: string): boolean { return !!uid && this.auth.currentUser?.uid === uid && this.users.user()?.uid === uid; }
  eligible(uid: string): boolean { return this.isOwner(uid) && this.users.isProSignal(); }
  preferences(): DailyWorkoutSuggestionPreferences {
    try { return parseDailyWorkoutSuggestionPreferences(this.users.user()?.settings?.appSettings?.dailyWorkoutSuggestion); }
    catch {
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

      return { enabled: false, followRoutine: true, controls: defaultDayWorkoutControls(dayWorkoutLocalDate(new Date(), zone), zone) };
    }
  }
  constructor() {
    inject(DestroyRef).onDestroy(() => this.stopRestRead());
    effect(() => {
      const uid = this.users.user()?.uid, preferences = this.preferences();
      const enabled = uid && this.eligible(uid) && preferences.enabled;
      untracked(() => enabled ? this.ensureRestRead(uid, preferences.controls.localDate) : this.stopRestRead());
    });
    effect(() => {
      const uid = this.users.user()?.uid, pro = this.users.isProSignal();

      if (this.cache && (this.cache.uid !== uid || !pro)) untracked(() => this.clear());
    });
    this.plans.stateRevisionChanges$.pipe(takeUntilDestroyed(inject(DestroyRef))).subscribe(({ uid, revision }) => {
      this.acceptScheduleRevision(uid, revision);
    });
    this.plans.calendarRestDayChanges$.pipe(takeUntilDestroyed(inject(DestroyRef))).subscribe(({ uid, localDate, revision }) => {
      this.acceptRestDayRevision(uid, localDate, revision);
    });
  }
  private stopRestRead(): void {
    this.restRead?.subscription.unsubscribe(); this.restRead = null;
  }
  private ensureRestRead(uid: string, localDate: string, retry = false): void {
    const previous = this.restRead, authUser = this.auth.currentUser;

    if (previous?.uid === uid && previous.localDate === localDate && previous.authUser === authUser
      && (!previous.subscription.closed || !retry)) return;
    this.stopRestRead();
    // Bind before subscribing: a shared replay can synchronously remember rest and re-enter entry().
    const context = { uid, localDate, authUser, subscription: new Subscription() };
    this.restRead = context;
    context.subscription.add(this.plans.watchCalendarRestDay(uid, localDate).subscribe({ next: record => untracked(() => {
      if (this.restRead !== context || this.auth.currentUser !== authUser || !this.eligible(uid)
        || this.preferences().controls.localDate !== localDate) return;
      this.acceptRestDayRevision(uid, localDate, record?.revision ?? 0);

      if (record?.isRestDay && this.cache?.status?.state !== 'dismissed') this.remember(uid, { localDate, state: 'rest-day' });
    }), error: error => untracked(() => {
      context.subscription.unsubscribe();

      if (this.restRead !== context || this.auth.currentUser !== authUser
        || this.preferences().controls.localDate !== localDate) return;
      this.reportFailure(uid, 'calendar-rest', error);

      if (this.cache?.uid === uid && this.cache.status?.state !== 'dismissed'
        && (this.cache.status || this.cache.pending.size)) { this.invalidate(); this.persist(); }
    }) }));
  }
  private acceptRestDayRevision(uid: string, localDate: string, revision: number): void {
    if (!this.cache || this.cache.uid !== uid || !this.eligible(uid) || localDate !== this.preferences().controls.localDate
      || this.cache.key !== this.key(uid) || this.cache.restDayRevision === revision) return;
    const previous = this.cache.restDayRevision;
    this.cache.restDayRevision = revision;

    if ((previous !== undefined || this.cache.status) && this.cache.status?.state !== 'dismissed') this.invalidate();
    this.persist();
  }
  private acceptScheduleRevision(uid: string, revision: number | null): void {
    if (!this.cache || this.cache.uid !== uid || !this.eligible(uid)) return;
    const previous = this.cache.scheduleRevision;

    if (previous === revision) return;
    this.cache.scheduleRevision = revision;

    if ((previous !== undefined || this.cache.status) && this.cache.status?.state !== 'dismissed') this.invalidate();
    this.persist();
  }
  private key(uid: string): string { return JSON.stringify([uid, this.preferences()]); }
  private clear(): void {
    this.cache = null; this.cacheRevision.update(value => value + 1);
    this.diagnosticScope = ''; this.reportedFailures.clear();

    try { this.window.windowRef.sessionStorage.removeItem(CACHE_KEY); } catch { /* Storage may be blocked. */ }
  }
  private invalidate(): void {
    if (!this.cache) return;
    this.cache.epoch++; this.cache.pending.clear(); this.cache.status = null;
    this.cacheRevision.update(value => value + 1);
  }
  private entry(uid: string, retryRest = false): DailyWorkoutSuggestionCache {
    const preferences = this.preferences();

    if (preferences.enabled) this.ensureRestRead(uid, preferences.controls.localDate, retryRest);
    const key = this.key(uid);

    if (this.cache?.key === key && this.cache.authUser === this.auth.currentUser) return this.cache;
    this.cache = { key, uid, authUser: this.auth.currentUser, epoch: 0, status: null, sleepKey: null,
      observedSleepKey: null, observedTrainingKey: null, trainingKey: null, pending: new Map() };

    try {
      const text = this.window.windowRef.sessionStorage.getItem(CACHE_KEY);

      if (text && text.length <= MAX_CACHE_CHARACTERS) {
        const saved = JSON.parse(text) as CachedDailyWorkoutSuggestion;

        if (saved.key === key && saved.uid === uid && this.validStatus(saved.status)
          && (saved.sleepKey === null || typeof saved.sleepKey === 'string')
          && (saved.trainingKey == null || typeof saved.trainingKey === 'string')
          && (saved.scheduleRevision === undefined || saved.scheduleRevision === null || Number.isSafeInteger(saved.scheduleRevision))
          && (saved.restDayRevision === undefined || (Number.isSafeInteger(saved.restDayRevision) && saved.restDayRevision >= 0))) {
          Object.assign(this.cache, { status: saved.status, sleepKey: saved.sleepKey, trainingKey: saved.trainingKey ?? null, scheduleRevision: saved.scheduleRevision, restDayRevision: saved.restDayRevision });
        } else this.window.windowRef.sessionStorage.removeItem(CACHE_KEY);
      } else {
        this.window.windowRef.sessionStorage.removeItem(CACHE_KEY);
      }
    } catch { /* A corrupt/unavailable session cache is a miss, never a dashboard failure. */ }

    const revision = this.plans.lastVerifiedStateRevision(uid);

    if (revision !== undefined) this.acceptScheduleRevision(uid, revision);
    const restRevision = this.plans.lastCalendarRestDayRevision(uid, this.preferences().controls.localDate);

    if (restRevision !== undefined) this.acceptRestDayRevision(uid, this.preferences().controls.localDate, restRevision);

    return this.cache;
  }
  private validStatus(status: DailyWorkoutSuggestionStatus | null): status is DailyWorkoutSuggestionStatus {
    try {
      if (!status || !states.includes(status.state) || status.localDate !== this.preferences().controls.localDate) return false;

      if (status.failureReason !== undefined && (status.state !== 'failed' || !isDailyWorkoutFailureReason(status.failureReason))) return false;

      if (status.state !== 'ready') return true;
      const result = status.result;

      if (!status.controls || !result || typeof result.requestId !== 'string' || !/^[a-zA-Z0-9:_-]{8,100}$/.test(result.requestId)
        || result.requestId.startsWith('daily-suggestion:') && result.requestId !== `daily-suggestion:${status.localDate}`
        || !Number.isFinite(Date.parse(result.observedAt)) || typeof result.rationale !== 'string'
        || ![result.usedContext, result.missingContext].every(items => Array.isArray(items) && items.every(item => typeof item === 'string'))) return false;
      const controls = parseGenerateDayWorkoutRequest({ requestId: result.requestId, controls: status.controls }).controls;

      if (controls.localDate !== status.localDate || controls.timeZone !== this.preferences().controls.timeZone
        || controls.destinationPlanId !== null || !controls.trainingContext || controls.activityContext === false) return false;

      if (result.kind === 'event-advice') return isDailyWorkoutEventAdvice(result) && result.events.every(event => event.localDate === status.localDate);

      if (!Array.isArray(result.previousLoads) || !result.previousLoads.every(source => source
        && typeof source.exerciseId === 'string' && typeof source.localDate === 'string')) return false;

      if (result.kind === 'rest') return result.draft === null;

      if (result.kind !== 'workout' || !result.draft || typeof result.draft.title !== 'string') return false;
      const structure = parseWorkoutStructureV1(result.draft.structure);

      if (structure.sport !== controls.sport) return false;
      const estimate = result.draft.estimatedMinutes;

      if (estimate && (!Number.isFinite(estimate.minimum) || !Number.isFinite(estimate.maximum)
        || estimate.minimum < 1 || estimate.maximum < estimate.minimum || estimate.maximum > 480)) return false;

      if (!isStrengthWorkoutSportV1(controls.sport)) return result.draft.strength === undefined && estimate === undefined;

      if (!result.draft.strength) return false;
      const strength = parseStrengthWorkoutDraftV1(result.draft.strength);

      return strengthProjectionMatchesDetails(structure, { ...strength, workoutId: 'draft', revision: 1 });
    } catch { return false; }
  }
  private persist(): void {
    const entry = this.cache;

    try {
      if (!entry?.status || entry.status.state === 'preparing') { this.window.windowRef.sessionStorage.removeItem(CACHE_KEY);

        return; }

      const { key, uid, status, sleepKey, trainingKey, scheduleRevision, restDayRevision } = entry;
      const text = JSON.stringify({ key, uid, status, sleepKey, trainingKey, scheduleRevision, restDayRevision });

      if (text.length <= MAX_CACHE_CHARACTERS) this.window.windowRef.sessionStorage.setItem(CACHE_KEY, text);
      else this.window.windowRef.sessionStorage.removeItem(CACHE_KEY);
    } catch { /* In-memory caching still works when session storage is unavailable. */ }
  }
  cached(uid: string): Pick<CachedDailyWorkoutSuggestion, 'status' | 'sleepKey' | 'trainingKey'> | null {
    if (!this.eligible(uid)) return null;
    const entry = this.entry(uid);

    if (entry.status?.state !== 'dismissed' && this.plans.lastCalendarRestDayRevision(uid, this.preferences().controls.localDate) === undefined) return null;

    return entry.status && entry.pending.size === 0 ? { status: entry.status, sleepKey: entry.sleepKey, trainingKey: entry.trainingKey } : null;
  }
  observeSleep(uid: string, key: string): void {
    if (!this.eligible(uid)) return;
    const entry = this.entry(uid);
    entry.observedSleepKey = key;

    if (entry.status?.state === 'waiting-sleep' && entry.sleepKey !== key && entry.pending.size === 0) {
      this.invalidate(); this.persist();
    }
  }
  observeTraining(uid: string, key: string | null): void {
    if (!this.eligible(uid)) return;
    const entry = this.entry(uid);
    entry.observedTrainingKey = key;

    if (key !== null && entry.status?.state === 'waiting-training' && entry.trainingKey !== key && entry.pending.size === 0) {
      this.invalidate(); this.persist();
    }
  }
  remember(uid: string, status: DailyWorkoutSuggestionStatus): void {
    if (!this.eligible(uid) || status.localDate !== this.preferences().controls.localDate) return;
    const entry = this.entry(uid);
    this.invalidate(); entry.status = status; this.persist();
  }
  async regenerate(uid: string, expectedRequestId: string, request: GenerateDayWorkoutRequest,
    current: () => boolean): Promise<DailyWorkoutSuggestionStatus> {
    const entry = this.entry(uid), key = this.key(uid), epoch = entry.epoch;

    // Status reads can discover coverage or another device's result without changing the listener epoch.
    const active = () => this.cache === entry && entry.epoch === epoch && this.key(uid) === key && entry.authUser === this.auth.currentUser
      && this.eligible(uid) && current() && (!entry.status || entry.status.state === 'ready'
        && [expectedRequestId, request.requestId].includes(entry.status.result?.requestId ?? ''));

    if (!active()) throw Error('Daily suggestion access changed.');

    const { data } = await this.functions.call<RegenerateDailyWorkoutSuggestionRequest, DailyWorkoutSuggestionStatus>('generateDayWorkout',
      { mode: 'daily-suggestion', action: 'regenerate', expectedRequestId, request }, { canExecute: active });

    if (!active() || data.localDate !== request.controls.localDate) throw Error('Daily suggestion access changed.');
    this.remember(uid, data);

    return data;
  }
  async request(uid: string, action: DailyWorkoutSuggestionRequest['action'], current: () => boolean, expectedDate?: string,
    refresh = false): Promise<DailyWorkoutSuggestionStatus> {
    if (!this.eligible(uid) || !current()) throw Error('Daily suggestion access changed.');

    if ((action === 'dismiss' || action === 'use-available-data') && !expectedDate) throw Error('Choose the displayed day.');
    const entry = this.entry(uid, true), localDate = this.preferences().controls.localDate;

    // A cached recipe cannot establish that no new standalone rest marker exists.
    if (action !== 'dismiss' && this.plans.lastCalendarRestDayRevision(uid, localDate) === undefined) {
      await firstValueFrom(this.plans.watchCalendarRestDay(uid, localDate).pipe(take(1)));

      if (this.cache !== entry || entry.authUser !== this.auth.currentUser || !this.eligible(uid) || !current()
        || this.key(uid) !== entry.key || this.preferences().controls.localDate !== localDate) throw Error('Daily suggestion access changed.');
    }

    if (expectedDate && expectedDate !== this.preferences().controls.localDate) throw Error('The displayed day changed.');
    const existing = entry.pending.get(action);

    if (existing) return existing;
    const processing = entry.pending.get('dismiss') ?? entry.pending.get('use-available-data') ?? entry.pending.get('prepare') ?? entry.pending.get('status');

    if (action !== 'dismiss' && processing) {
      // A recreated view joins generation; an explicit stronger request waits for the preceding read/check.
      if (action === 'status' || (action === 'prepare' && entry.pending.has('use-available-data'))) return processing;
      const waitingEpoch = entry.epoch;
      await processing;

      if (this.cache !== entry || entry.epoch !== waitingEpoch) throw Error('Daily suggestion access changed.');

      // The completed read already refreshed this scope. Recheck access and prepare only if it is still waiting.
      return this.request(uid, action, current, expectedDate, action === 'prepare' ? false : refresh);
    }

    if (action === 'status' && !refresh && entry.status) return entry.status;

    if (action === 'prepare' && !refresh && entry.status && !['waiting', 'waiting-sleep', 'waiting-import', 'waiting-training'].includes(entry.status.state)) return entry.status;

    if (action === 'dismiss') this.invalidate();
    const epoch = entry.epoch, sleepKey = entry.observedSleepKey, trainingKey = entry.observedTrainingKey;

    const active = () => this.cache === entry && entry.epoch === epoch && entry.authUser === this.auth.currentUser
      && this.eligible(uid) && this.key(uid) === entry.key;

    const request: DailyWorkoutSuggestionRequest = action === 'dismiss' || action === 'use-available-data'
      ? { mode: 'daily-suggestion', action, localDate: expectedDate!, resultVersion: 2 } : { mode: 'daily-suggestion', action, resultVersion: 2 };

    // The shared operation belongs to this authenticated day, not the component that first requested it.
    const canExecute = () => active() && (!expectedDate || current());
    let failureStage: CallableFailureStage | 'response_handling' | undefined;

    const invoke = () => this.functions.call<DailyWorkoutSuggestionRequest, DailyWorkoutSuggestionStatus>('generateDayWorkout', request,
      { canExecute, onFailure: stage => { failureStage = stage; } });

    const retrieve = async () => {
      try { return await invoke(); }
      catch (error) {
        const code = (error as { code?: unknown } | null)?.code;

        // Only repeat a read. A lost preparation response must never replay a model request.
        if (action !== 'status' || !canExecute() || typeof code !== 'string'
          || !TRANSIENT_STATUS_CODES.includes(code.replace(/^functions\//, ''))) throw error;
        await new Promise(resolve => setTimeout(resolve, 500));

        if (!canExecute()) throw Error('Daily suggestion access changed.');

        return invoke();
      }
    };

    const pending = retrieve().then(({ data }) => {
        failureStage = 'response_handling';

        if (!active()) throw Error('Daily suggestion access changed.');

        if (data.localDate !== this.preferences().controls.localDate) throw Error('The day changed.');
        entry.status = data;

        // A receipt read does not check current Sleep evidence. Preserve the last actual context check.
        if (action !== 'status' || data.state !== 'waiting-sleep') entry.sleepKey = sleepKey;

        if (action !== 'status' || data.state !== 'waiting-training') entry.trainingKey = trainingKey;
        this.persist();

      return data;
      }).catch(error => {
        if (canExecute()) this.reportFailure(uid, action, error, failureStage);
        throw error;
      }).finally(() => { if (entry.pending.get(action) === pending) entry.pending.delete(action); });

    entry.pending.set(action, pending);

    return pending;
  }
  private reportFailure(uid: string, operation: DailyWorkoutSuggestionRequest['action'] | 'calendar-rest', error: unknown,
    stage?: CallableFailureStage | 'response_handling'): void {
    try {
      if (!this.eligible(uid)) return;
      const user = this.logger.getUser();

      if (user.id !== uid) return;
      const scope = this.key(uid);

      if (this.diagnosticScope !== scope) { this.diagnosticScope = scope; this.reportedFailures.clear(); }

      const errorCode = callableDiagnosticErrorCode(error);
      const key = `${operation}:${errorCode}`;

      if (this.reportedFailures.has(key)) return;
      this.reportedFailures.add(key);
      // Fixed labels only: no exception text, workout, preferences, sleep or Timeline content.
      this.logger.captureMessage('Daily workout suggestion request failed', {
        level: 'warning', user, fingerprint: ['daily-workout-suggestion', operation, errorCode],
        tags: { operation: 'daily-workout-suggestion', action: operation, errorCode },
        contexts: { dailyWorkoutRequest: {
          stage: operation === 'calendar-rest' ? 'calendar_rest_read' : stage ?? 'unknown',
          ...(operation === 'calendar-rest' ? calendarRestReadFailureDetails(error) : null),
          online: typeof navigator === 'undefined' ? null : navigator.onLine,
          visibility: typeof document === 'undefined' ? 'unknown'
            : document.visibilityState === 'visible' ? 'visible' : document.visibilityState === 'hidden' ? 'hidden' : 'unknown',
        } },
      });
    } catch { /* Diagnostics must preserve the original failure. */ }
  }
  save(uid: string, value: DailyWorkoutSuggestionPreferences, delivery?: DailyWorkoutDeliveryPreferences): Promise<void> {
    const preferences = parseDailyWorkoutSuggestionPreferences(value);
    const deliveryPreferences = delivery === undefined ? undefined : parseDailyWorkoutDeliveryPreferences(delivery);

    const write = this.writes.then(async () => {
      if (!this.eligible(uid)) throw Error('The signed-in account changed.');
      const user = this.users.user()!;
      const changed = this.key(uid) !== JSON.stringify([uid, preferences]);
      this.saving.set(true);

      try {
        await this.users.updateUserProperties(user, { settings: { appSettings: { dailyWorkoutSuggestion: dailyWorkoutSuggestionMergePatch(preferences, deleteField()),
          ...(deliveryPreferences ? { dailyWorkoutDelivery: deliveryPreferences } : {}) } } });

        if (changed && this.isOwner(uid)) this.clear();
      }
      finally { this.saving.set(false); }
    });

    this.writes = write.catch(() => undefined);

    return write;
  }
  event(uid: string, action: 'shown' | 'reviewed' | 'added' | 'dismissed' | 'enabled' | 'preferences_saved' | 'disabled' | 'failed',
    state?: DailyWorkoutSuggestionStatus['state']): void {
    if (this.eligible(uid)) this.analytics.logEvent('daily_workout_suggestion', { action, ...(state ? { state } : {}) });
  }
}
