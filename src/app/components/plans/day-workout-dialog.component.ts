import { workoutPowerSummary, workoutPowerZones } from '../../helpers/workout-power-settings.helper';
import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterRenderEffect, computed, inject, signal, viewChild } from '@angular/core';
import { takeUntilDestroyed, toObservable, toSignal } from '@angular/core/rxjs-interop';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { DatePipe, NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { NavigationStart, Router } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { catchError, defer, distinctUntilChanged, firstValueFrom, map, of, startWith, Subscription, switchMap } from 'rxjs';
import { ActivityTypes } from '@sports-alliance/sports-lib';
import { DAY_WORKOUT_EQUIPMENT, DAY_WORKOUT_SPORTS, defaultDayWorkoutControls, dayWorkoutLocalDate, dayWorkoutDateOffset,
  dayWorkoutPurposes, dayWorkoutTargets, dayWorkoutSupportsGarminPowerAveraging, DAY_WORKOUT_SIGNAL_OPTIONS, dayWorkoutReadinessSourcesEnabled,
  type DayWorkoutControls, type GenerateDayWorkoutRequest, type GenerateDayWorkoutResponse } from '@shared/day-workout';
import { isStrengthWorkoutSportV1 } from '@shared/strength-workout';
import { formatWorkoutPrescriptionSummaryV1 } from '@shared/planned-workout-analysis-display';
import { isTrainingLocalDateWithinPlan, isTrainingPlanRestDay, normalizeTrainingLocalDate, type ScheduledWorkoutV1 } from '@shared/training-plans';
import { TrainingDeliveryButtonComponent } from './training-delivery-button.component';
import { AppChartSharedModule } from '../../modules/app-chart-shared.module';
import { AppHapticsService } from '../../services/app.haptics.service';
import { AppUserService } from '../../services/app.user.service';
import { DayWorkoutService, type DayWorkoutEditorDraft } from '../../services/day-workout.service';
import { TrainingPlansService, type CurrentTrainingScheduleV1 } from '../../services/training-plans.service';
import { TrainingDeliveryService } from '../../services/training-delivery.service';
import { dayWorkoutReview } from '../../helpers/day-workout-review.helper';
import { ConfirmationDialogComponent } from '../confirmation-dialog/confirmation-dialog.component';
import { Auth, authState } from 'app/firebase/auth';
import { CompactSelectComponent } from '../shared/compact-select/compact-select.component';
import { CompactRowComponent } from '../shared/compact-row/compact-row.component';
import { ActivityFilterPickerComponent } from '../shared/activity-filter-picker/activity-filter-picker.component';
import { SummaryDisclosureComponent } from '../shared/summary-disclosure/summary-disclosure.component';
import { AssistantQuotaService, watchAssistantQuotaRenewal } from '../../services/assistant-quota.service';
import type { AssistantQuotaStatus } from '@shared/assistant.types';
import { dailyWorkoutDeliveryPreferences, DAILY_WORKOUT_DELIVERY_SERVICES, type DailyWorkoutDeliveryPreferences } from '../../helpers/daily-workout-delivery.helper';
import type { CreatedWorkoutDeliveryOutcomeV1, TrainingScheduleSaveResponseV1, TrainingScheduleSaveRequestV1 } from '@shared/training-workout-delivery-save';
import { PLANNED_WORKOUT_PROVIDER_IDS, PLANNED_WORKOUT_PROVIDER_CAPABILITIES_V1, type PlannedWorkoutProviderId } from '@shared/planned-workout-providers';
import { ServiceSourceIconComponent } from '../event-summary/service-source-icon/service-source-icon.component';
import { buildDestinationProviderPresentation } from '../../helpers/provider-presentation.helper';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { WorkoutPowerSettingsService } from '../../services/workout-power-settings.service';

export interface DayWorkoutDialogData {
  ownerUid: string; localDate: string; sport: ActivityTypes;
  mode?: 'preferences'; initialControls?: DayWorkoutControls; initialResult?: GenerateDayWorkoutResponse;
  followRoutine?: boolean;
  replacement?: Pick<ScheduledWorkoutV1, 'id' | 'revision' | 'title'>;
  regenerateSuggestion?: (request: GenerateDayWorkoutRequest, current: () => boolean) => Promise<GenerateDayWorkoutResponse>;
  dailyDelivery?: DailyWorkoutDeliveryPreferences;
  savePreferences?: (controls: DayWorkoutControls, followRoutine: boolean, delivery?: DailyWorkoutDeliveryPreferences) => Promise<void>;
  onAdded?: (kind: GenerateDayWorkoutResponse['kind']) => void;
}

type ChoiceKey = 'purpose' | 'destinationPlanId' | 'equipment' | 'timing' | 'target' | 'structure' | 'strengthFocus';

interface Choice { key: ChoiceKey; label: string; options: { value: string | null; label: string }[] }

@Component({ selector: 'app-day-workout-dialog', standalone: true, imports: [DatePipe, NgTemplateOutlet, FormsModule, MatDialogModule, MatButtonModule, MatCheckboxModule,
  MatFormFieldModule, MatIconModule, MatInputModule, MatSelectModule, AppChartSharedModule,
  CompactSelectComponent, CompactRowComponent, SummaryDisclosureComponent, ActivityFilterPickerComponent, TrainingDeliveryButtonComponent, ServiceSourceIconComponent, MatSlideToggleModule],
  templateUrl: './day-workout-dialog.component.html', styleUrls: ['./day-workout-dialog.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush })
export class DayWorkoutDialogComponent {
  readonly data = inject<DayWorkoutDialogData>(MAT_DIALOG_DATA);
  readonly haptics = inject(AppHapticsService);
  private readonly users = inject(AppUserService);
  private readonly generation = inject(DayWorkoutService);
  private readonly quotaService = inject(AssistantQuotaService);
  private readonly powerSettings = inject(WorkoutPowerSettingsService);
  private readonly plansService = inject(TrainingPlansService);
  private readonly delivery = inject(TrainingDeliveryService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly dialogs = inject(MatDialog);
  private readonly ref = inject(MatDialogRef<DayWorkoutDialogComponent, DayWorkoutEditorDraft | undefined>);
  readonly timeZone = this.data.initialControls?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  readonly today = dayWorkoutLocalDate(new Date(), this.timeZone);
  readonly latestDate = dayWorkoutDateOffset(this.today, 365);
  readonly controls = signal(this.data.initialControls ? structuredClone(this.data.initialControls) : defaultDayWorkoutControls(this.data.localDate, this.timeZone, this.data.sport));
  readonly durationMode = computed(() => this.controls().durationMode ?? 'manual');
  readonly durationOptions = [{ value: 'auto' as const, label: 'Auto' }, { value: 'manual' as const, label: 'Set minutes' }];
  private manualMinutes = this.controls().minutes ?? 30;
  private manualTiming = this.controls().timing;
  readonly followRoutine = signal(this.data.followRoutine ?? true);
  readonly more = signal(false);
  readonly showPersonalization = signal(true);
  readonly showSettings = signal(false);
  readonly busy = signal<'generate' | 'save' | null>(null);
  readonly error = signal<string | null>(null);
  readonly result = signal<GenerateDayWorkoutResponse | null>(this.data.initialResult ? structuredClone(this.data.initialResult) : null);
  readonly schedule = signal<CurrentTrainingScheduleV1 | null>(null);
  readonly scheduleFailed = signal(false);
  readonly staleReview = signal(false);
  readonly saveUncertain = signal(false);
  readonly savedWorkoutId = signal<string | null>(null);
  readonly dailyDelivery = signal(dailyWorkoutDeliveryPreferences(this.data.dailyDelivery));
  readonly skipSendingToday = signal(false);
  readonly deliveryOutcomeText = signal<string | null>(null);
  private readonly savedAcknowledgement = signal<ScheduledWorkoutV1 | null>(null);
  private savedAcknowledgementRevision: number | null = null;
  readonly savedWorkout = computed(() => {
    const live = this.schedule()?.workouts.find(workout => workout.id === this.savedWorkoutId());
    const saved = this.savedAcknowledgement();

    if (saved && (!live || live.revision < saved.revision)) return saved;

    return live?.lifecycle === 'deleted' ? null : live ?? null;
  });
  readonly savedSyncAvailable = computed(() => {
    const schedule = this.schedule(), workout = this.savedWorkout();

    return !!this.savedWorkoutId() && !!workout && workout.lifecycle !== 'deleted' && !!schedule
      && !this.scheduleFailed() && !schedule.restoreUnavailable && schedule.workoutsComplete !== false;
  });
  readonly savedDetails = computed(() => {
    const workout = this.savedWorkout(), controls = this.controls();
    const planId = workout ? workout.planId : controls.destinationPlanId;

    return {
      title: workout?.title ?? this.result()?.draft?.title ?? 'Workout', localDate: workout?.localDate ?? controls.localDate,
      sport: workout?.structure.sport ?? controls.sport,
      summary: workout ? formatWorkoutPrescriptionSummaryV1(workout.structure, this.user()?.settings?.unitSettings, workout.structure.sport) : this.review()?.summary,
      plan: this.schedule()?.plans.find(plan => plan.id === planId) ?? null,
      standalone: planId === null, workouts: workout ? [workout] : null,
    };
  });
  readonly syncLabel = signal('');
  readonly quota = signal<AssistantQuotaStatus | null>(null);
  readonly quotaLoading = signal(true);
  readonly quotaText = computed(() => {
    if (this.quotaLoading()) return 'Assistant allowance: loading…';
    const status = this.quota();

    return status ? `Assistant: ${status.remainingCount} of ${status.limit} remaining${status.isEligible ? '' : ' · Pro required'}`
      : 'Assistant allowance unavailable';
  });
  private readonly reviewHeading = viewChild<ElementRef<HTMLElement>>('reviewHeading');
  private readonly savedHeading = viewChild<ElementRef<HTMLElement>>('savedHeading');
  private readonly generationError = viewChild<ElementRef<HTMLElement>>('generationError');
  private readonly outcomeFocus = afterRenderEffect(() => {
    const target = this.savedWorkoutId() ? this.savedHeading()?.nativeElement : this.error() ? this.generationError()?.nativeElement
      : this.result() ? this.reviewHeading()?.nativeElement : null;

    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: 'nearest' });
  });
  readonly averagingAvailable = computed(() => dayWorkoutSupportsGarminPowerAveraging(this.controls()));
  readonly strength = computed(() => isStrengthWorkoutSportV1(this.controls().sport));
  readonly planOptions = computed(() => this.schedule()?.plans.filter(plan => plan.lifecycle !== 'archived') ?? []);
  readonly selectedPlan = computed(() => this.planOptions().find(plan => plan.id === this.controls().destinationPlanId) ?? null);
  readonly restDayPlan = computed(() => {
    if (!this.controls().trainingContext || this.scheduleFailed() || this.schedule()?.restoreUnavailable) return null;
    const planId = this.controls().destinationPlanId ?? this.schedule()?.state.activePlanId;
    const plan = this.planOptions().find(item => item.id === planId);

    return plan && isTrainingPlanRestDay(plan, this.controls().localDate) ? plan : null;
  });
  private readonly calendarRestScope = computed(() => this.controls().trainingContext && this.data.mode !== 'preferences'
    && !this.savedWorkoutId() ? this.controls().localDate : '');
  private readonly calendarRest = toSignal(toObservable(this.calendarRestScope).pipe(switchMap(localDate => localDate
    ? this.plansService.watchCalendarRestDay(this.data.ownerUid, localDate).pipe(
      map(record => ({ localDate, isRestDay: record?.isRestDay === true })), startWith(null), catchError(() => of(null))) : of(null))), { initialValue: null });
  readonly calendarRestDay = computed(() => this.controls().trainingContext && this.calendarRest()?.localDate === this.controls().localDate
    && this.calendarRest()?.isRestDay === true);
  readonly declaredRestDay = computed(() => this.calendarRestDay() || !!this.restDayPlan());
  readonly existing = computed(() => this.schedule()?.workouts.filter(workout => workout.lifecycle !== 'deleted' && workout.id !== this.data.replacement?.id
    && workout.localDate === this.controls().localDate
    && [null, this.schedule()?.state.activePlanId, this.controls().destinationPlanId].includes(workout.planId)) ?? []);
  readonly user = toSignal(this.users.user$, { initialValue: this.users.user() });
  // Check only explicit Power options in this dialog. Today and cached reviews add no reads.
  readonly powerSport = computed(() => this.controls().target === 'power' && !this.strength() && !this.result() && this.busy() !== 'generate'
    && !this.savedWorkoutId() && this.user()?.uid === this.data.ownerUid ? this.controls().sport : null);
  readonly importedPowerAllowed = computed(() => this.controls().activityContext !== false);
  private readonly powerRetry = signal(0);
  private readonly powerScope = computed(() => {
    const sport = this.powerSport();

    return sport ? { sport, retry: this.powerRetry(), allowImported: this.importedPowerAllowed() } : null;
  });
  private readonly powerCheck = toSignal(toObservable(this.powerScope).pipe(switchMap(scope => scope
    ? defer(() => this.powerSettings.loadReference(this.data.ownerUid, scope.sport, this.timeZone, scope.allowImported)).pipe(
      map(reference => ({ ...scope, reference, status: reference ? 'available' as const : 'missing' as const })),
      startWith({ ...scope, reference: null, status: 'loading' as const }),
      catchError(() => of({ ...scope, reference: null, status: 'error' as const }))) : of(null))), { initialValue: null });
  readonly powerStatus = computed(() => this.powerSport() && this.powerCheck()?.sport === this.powerSport() && this.powerCheck()?.retry === this.powerRetry()
    && this.powerCheck()?.allowImported === this.importedPowerAllowed()
    ? this.powerCheck()!.status : 'loading');
  readonly powerImportedSummary = computed(() => {
    const reference = this.powerStatus() === 'available' ? this.powerCheck()?.reference : null;

    return reference && 'kind' in reference && reference.kind === 'imported-ftp'
      ? workoutPowerSummary(reference, this.user()?.settings?.unitSettings, this.timeZone) : null;
  });
  readonly missingPowerTargets = computed(() => this.controls().target === 'power' && !!this.result()?.draft
    && !this.result()!.draft!.structure.nodes.some(node => (node.kind === 'step' ? [node] : node.steps)
      .some(step => step.targets.some(target => target.kind === 'power'))));
  readonly garminZonesAvailable = computed(() => dayWorkoutTargets(this.controls().sport).includes('garmin-power-zone'));
  // Only Preferences and delivery-enabled daily reviews observe connections; Today adds no listener.
  private readonly deliveryConnections = toSignal(this.users.user$.pipe(
    distinctUntilChanged((previous, current) => previous?.uid === current?.uid),
    switchMap(user => user?.uid === this.data.ownerUid
    && (this.data.mode === 'preferences' || this.dailyDelivery().enabled && (this.data.initialResult?.kind === 'workout' || !!this.data.regenerateSuggestion))
    ? this.users.watchActivityServiceConnectionState(user).pipe(catchError(() => of(null))) : of(null))), { initialValue: null });
  readonly showDailyDelivery = computed(() => this.data.mode === 'preferences' || !this.data.replacement && this.dailyDelivery().enabled && this.data.dailyDelivery !== undefined
    && this.result()?.kind === 'workout' && (!!this.data.regenerateSuggestion || this.result()?.requestId === this.data.initialResult?.requestId)
    && this.controls().destinationPlanId === null);
  readonly deliveryRows = computed(() => PLANNED_WORKOUT_PROVIDER_IDS
    .filter(provider => this.delivery.isVisible(provider) || this.dailyDelivery().providers.includes(provider))
    .map(provider => ({ provider, label: PLANNED_WORKOUT_PROVIDER_CAPABILITIES_V1[provider].label,
      presentation: buildDestinationProviderPresentation(DAILY_WORKOUT_DELIVERY_SERVICES[provider]),
      connected: this.delivery.isReady(provider) && this.deliveryConnections()?.[DAILY_WORKOUT_DELIVERY_SERVICES[provider]] === true,
      selected: this.dailyDelivery().providers.includes(provider) })));
  readonly deliveryLabel = computed(() => this.dailyDelivery().providers.map(provider => PLANNED_WORKOUT_PROVIDER_CAPABILITIES_V1[provider].label).join(', '));
  readonly sendAfterApproval = computed(() => this.showDailyDelivery() && this.dailyDelivery().enabled && !this.skipSendingToday());
  readonly deliveryValid = computed(() => !this.sendAfterApproval() || this.dailyDelivery().providers.length > 0
    && this.dailyDelivery().providers.every(provider => this.deliveryRows().some(row => row.provider === provider && row.connected)));
  readonly review = computed(() => { const draft = this.result()?.draft;

    return draft ? dayWorkoutReview(draft, this.user()?.settings?.unitSettings, this.result()?.previousLoads) : null; });
  readonly powerReview = computed(() => {
    const profile = this.result()?.powerReference;

    return profile ? { summary: workoutPowerSummary(profile, this.user()?.settings?.unitSettings, this.timeZone),
      notice: 'kind' in profile && profile.kind === 'imported-ftp'
        ? 'Observed in activity data; not a new FTP test.' : 'Saved reference at generation time.',
      zones: workoutPowerZones(profile, this.user()?.settings?.unitSettings) } : null;
  });
  readonly contextDetails = computed(() => [...(this.result()?.usedContext ?? []), ...(this.result()?.missingContext ?? [])]);
  readonly valid = computed(() => { try {
    const controls = this.controls(); const date = normalizeTrainingLocalDate(controls.localDate);

    return date >= this.today && date <= this.latestDate && (controls.durationMode === 'auto' || Number.isSafeInteger(controls.minutes)
      && controls.minutes >= 5 && controls.minutes <= 240) && controls.equipment.length > 0
      && (this.data.mode === 'preferences' || !!this.schedule() && !this.scheduleFailed() && !this.schedule()?.restoreUnavailable)
      && (!this.controls().destinationPlanId || !!this.selectedPlan());
  } catch { return false; } });
  readonly replacementCompleted = toSignal(this.data.replacement
    ? this.plansService.watchWorkoutCompletionsForWorkouts(this.data.ownerUid, [this.data.replacement.id]).pipe(
      map(completions => completions.length > 0), catchError(() => of(null))) : of(false));
  readonly replacementCurrent = computed(() => {
    if (!this.data.replacement) return true;
    const target = this.schedule()?.workouts.find(workout => workout.id === this.data.replacement!.id);

    return this.replacementCompleted() === false && target?.revision === this.data.replacement.revision && target.lifecycle === 'planned'
      && target.planId === this.controls().destinationPlanId && target.localDate === this.controls().localDate
      && target.structure.sport === this.controls().sport;
  });
  readonly approvalValid = computed(() => this.valid() && this.replacementCurrent() && this.deliveryValid());
  readonly labels: Record<string, string> = {
    suggest: 'Suggest for me', recovery: 'Recovery / easy',
    none: 'No targets', speed: 'Pace / speed', power: 'Power (FTP / CP)', 'garmin-power-zone': 'Garmin power zones',
    strict: 'Finish within this time',
  };
  private choice(key: ChoiceKey, label: string, values: readonly string[]): Choice {
    return { key, label, options: values.map(value => ({ value, label: this.labels[value] ?? value.charAt(0).toUpperCase() + value.slice(1).replaceAll('-', ' ') })) };
  }
  readonly sportOptions = DAY_WORKOUT_SPORTS.map(sport => ({ value: sport, label: sport, activityType: sport }))
    .sort((a, b) => a.label.localeCompare(b.label));
  readonly selectedSports = computed(() => [this.controls().sport]);
  readonly mainChoices = computed<Choice[]>(() => [
    this.choice('purpose', 'Purpose', dayWorkoutPurposes(this.controls().sport)),
    ...(this.data.mode === 'preferences' || this.data.replacement || this.data.regenerateSuggestion ? [] : [{ key: 'destinationPlanId' as const, label: 'Add to', options: [{ value: null, label: 'Standalone' },
      ...this.planOptions().map(plan => ({ value: plan.id, label: `${plan.name}${plan.lifecycle === 'paused' ? ' (paused)' : ''}` }))] }]),
    ...(this.strength() ? [this.choice('equipment', 'Available equipment', DAY_WORKOUT_EQUIPMENT)] : [])]);
  readonly moreChoices = computed<Choice[]>(() => this.strength()
    ? [this.choice('strengthFocus', 'Strength focus', ['full-body', 'upper-body', 'lower-body', 'core'])]
    : [...(this.durationMode() === 'auto' ? [] : [this.choice('timing', 'Timing', ['approximate', 'strict'])]), this.choice('target', 'Targets', dayWorkoutTargets(this.controls().sport)),
      this.choice('structure', 'Session structure', ['auto', 'simple'])]);
  readonly readinessSourcesEnabled = computed(() => dayWorkoutReadinessSourcesEnabled(this.controls()));
  readonly contextChoices = computed(() => [
    ...DAY_WORKOUT_SIGNAL_OPTIONS,
    { key: 'trainingContext' as const, label: 'Training plans & workouts' },
    { key: 'timelineContext' as const, label: 'Timeline notes' },
    ...(this.strength() ? [{ key: 'usePreviousWeights' as const, label: 'Reuse planned weights' }] : []),
  ].map(choice => {
    const requiredForDailySuggestion = (this.data.mode === 'preferences' || !!this.data.regenerateSuggestion) && ['trainingContext', 'activityContext'].includes(choice.key)
      || !!this.data.replacement && choice.key === 'trainingContext';

    const disabled = requiredForDailySuggestion || choice.key === 'routineContext' && this.controls().activityContext === false
      || choice.key === 'readinessContext' && !this.readinessSourcesEnabled()
      || ['usePreviousWeights', 'goalsContext'].includes(choice.key) && !this.controls().trainingContext;

    return { ...choice, disabled, checked: (!disabled || requiredForDailySuggestion) && this.controls()[choice.key] !== false };
  }));
  readonly contextSelection = computed(() => {
    const choices = this.contextChoices();
    const count = choices.filter(choice => choice.checked).length;

    return count === choices.length ? 'All selected' : `${count} of ${choices.length} selected`;
  });
  readonly primaryLabel = computed(() => {
    if (this.data.mode === 'preferences') return this.busy() ? 'Saving…' : 'Save preferences';

    if (this.data.replacement && this.busy() === 'save') return 'Replacing…';

    if (this.busy()) return this.busy() === 'save' ? this.result()?.kind === 'rest' ? 'Marking…' : 'Adding…' : 'Generating…';

    if (this.data.replacement && this.result()) return this.result()?.kind === 'rest' ? 'Keep current workout'
      : this.saveUncertain() ? 'Retry replacement' : 'Replace workout';

    if (this.result()?.draft) return this.saveUncertain() ? 'Retry Add' : this.sendAfterApproval() ? 'Add & send' : 'Add workout';

    if (this.result()) return this.declaredRestDay() ? 'Keep rest day' : 'Mark as rest day';

    return this.error() ? 'Retry generation' : 'Generate workout';
  });
  async primaryAction(): Promise<void> {
    if (this.savedWorkoutId()) return;

    if (this.data.mode === 'preferences') {
      if (!this.approvalValid() || this.busy() || !this.generation.isOwner(this.data.ownerUid)) return;
      const sequence = ++this.sequence;
      this.busy.set('save'); this.ref.disableClose = true; this.error.set(null);

      try {
        await this.data.savePreferences?.({ ...this.controls(), destinationPlanId: null }, this.followRoutine(), this.dailyDelivery());

        if (this.current(sequence)) { this.haptics.success(); this.ref.close(); }
      } catch { if (this.current(sequence)) { this.error.set('Daily suggestion preferences could not be saved. Your choices are kept.'); this.haptics.error(); } }
      finally { if (this.current(sequence)) { this.busy.set(null); this.ref.disableClose = false; } }

      return;
    }

    if (this.result()?.kind === 'rest' && (this.declaredRestDay() || this.data.replacement)) {
      if (this.busy() || !this.generation.isOwner(this.data.ownerUid)) return;
      this.haptics.selection(); this.ref.close();

      return;
    }

    if (this.result()?.draft) return this.add();

    if (this.result()?.kind === 'rest') return this.markRestDay();

    return this.generate(!!this.error());
  }
  private request: GenerateDayWorkoutRequest | null = null;
  private command: TrainingScheduleSaveRequestV1 | null = null;
  private reviewedSchedule: CurrentTrainingScheduleV1 | null = null;
  private syncSubscription?: Subscription;
  private syncKey: string | null | undefined;
  private initializedDestination = false;
  private sequence = 0;
  private quotaSequence = 0;
  private readonly requestQuotaRefresh: () => void;
  private scheduleSubscription?: Subscription;

  constructor() {
    authState(inject(Auth)).pipe(takeUntilDestroyed()).subscribe(user => {
      if (user?.uid !== this.data.ownerUid) {
        this.sequence++; this.quotaSequence++; this.quota.set(null);
        this.savedWorkoutId.set(null); this.savedAcknowledgement.set(null); this.savedAcknowledgementRevision = null; this.ref.close();
      }
    });
    inject(Router).events.pipe(takeUntilDestroyed()).subscribe(event => {
      if (event instanceof NavigationStart && this.savedWorkoutId()) this.ref.close();
    });

    if (this.data.mode !== 'preferences') this.loadSchedule();
    this.requestQuotaRefresh = watchAssistantQuotaRenewal(this.quota, () => this.refreshQuota(false),
      () => this.generation.isOwner(this.data.ownerUid) ? this.data.ownerUid : null);
    void this.refreshQuota();
    this.destroyRef.onDestroy(() => { this.sequence++; this.scheduleSubscription?.unsubscribe(); this.syncSubscription?.unsubscribe(); });
  }
  private async refreshQuota(retryOnFailure = true): Promise<boolean> {
    if (this.destroyRef.destroyed || !this.generation.isOwner(this.data.ownerUid)) return false;
    const sequence = ++this.quotaSequence;
    const status = await this.quotaService.loadQuotaStatus().catch(() => null);

    if (this.destroyRef.destroyed || sequence !== this.quotaSequence || !this.generation.isOwner(this.data.ownerUid)) return false;

    if (status) this.quota.set(status);
    this.quotaLoading.set(false);

    if (!status && retryOnFailure) this.requestQuotaRefresh();

    return status !== null;
  }
  private current(sequence: number): boolean { return !this.destroyRef.destroyed && sequence === this.sequence && this.generation.isOwner(this.data.ownerUid); }
  loadSchedule(): void {
    this.scheduleSubscription?.unsubscribe(); this.scheduleFailed.set(false);
    this.scheduleSubscription = this.plansService.watchSchedule(this.data.ownerUid).subscribe({ next: schedule => {
      if (!this.generation.isOwner(this.data.ownerUid)) return;
      this.schedule.set(schedule);
      this.reconcileSavedAcknowledgement(schedule);

      if (!this.initializedDestination && !this.data.initialControls) {
        const active = schedule.plans.find(plan => plan.id === schedule.state.activePlanId && plan.lifecycle === 'active'
          && isTrainingLocalDateWithinPlan(this.controls().localDate, plan));

        this.controls.update(value => ({ ...value, destinationPlanId: active?.id ?? null }));
        this.initializedDestination = true;
      }

      if (!this.reviewedSchedule && this.data.initialResult && this.result()) this.reviewedSchedule = schedule;

      if (!this.savedWorkoutId() && this.reviewedSchedule && this.result() && this.reviewedSchedule.state.revision !== schedule.state.revision) this.staleReview.set(true);
      this.watchSync();
    }, error: () => { this.scheduleFailed.set(true); this.schedule.set(null); } });
  }
  private reconcileSavedAcknowledgement(schedule: CurrentTrainingScheduleV1 | null): void {
    const id = this.savedWorkoutId(), revision = this.savedAcknowledgementRevision;

    if (!id || !schedule || schedule.restoreUnavailable || schedule.workoutsComplete === false) return;
    // State and workouts are independent listeners: a newer state alone cannot prove a missing workout.
    const live = schedule.workouts.find(workout => workout.id === id), saved = this.savedAcknowledgement();

    if (live ? !saved || live.revision >= saved.revision
      : revision !== null && schedule.state.revision >= revision
        && schedule.state.currentWorkoutCount === schedule.workouts.length) this.savedAcknowledgement.set(null);
  }
  selectSport(values: readonly string[]): void {
    const sport = values.length === 1 ? DAY_WORKOUT_SPORTS.find(sport => sport === values[0]) : undefined;

    if (sport) this.set('sport', sport);
  }
  setDeliveryEnabled(enabled: boolean): void {
    if (this.data.mode !== 'preferences' || this.busy() || this.dailyDelivery().enabled === enabled) return;
    this.dailyDelivery.update(value => ({ ...value, enabled }));
    this.haptics.selection();
  }
  selectDeliveryProvider(provider: PlannedWorkoutProviderId, selected: boolean): void {
    const row = this.deliveryRows().find(row => row.provider === provider);

    if (this.data.mode !== 'preferences' || !row || this.busy() || row.selected === selected || selected && !row.connected) return;
    this.dailyDelivery.update(value => ({ ...value, providers: PLANNED_WORKOUT_PROVIDER_IDS.filter(id =>
      id === provider ? selected : value.providers.includes(id)) }));
    this.haptics.selection();
  }
  setSkipSendingToday(skip: boolean): void {
    if (this.data.mode === 'preferences' || !this.showDailyDelivery() || this.savedWorkoutId()
      || this.busy() || this.saveUncertain() || this.skipSendingToday() === skip) return;
    this.skipSendingToday.set(skip); this.haptics.selection();
  }
  set<K extends keyof DayWorkoutControls>(key: K, value: DayWorkoutControls[K], feedback = true): void {
    if (this.data.replacement && ['sport', 'destinationPlanId', 'localDate', 'timeZone', 'trainingContext'].includes(key)) return;

    if (this.data.regenerateSuggestion && ['destinationPlanId', 'localDate', 'timeZone', 'trainingContext', 'activityContext'].includes(key)) return;

    if (this.savedWorkoutId() || this.busy() || this.saveUncertain() || JSON.stringify(this.controls()[key]) === JSON.stringify(value)) return;
    this.controls.update(controls => {
      const next = { ...controls, [key]: value };

      if (key === 'durationMode') {
        if (value === 'auto') {
          this.manualMinutes = controls.minutes ?? 30; this.manualTiming = controls.timing;
          delete next.minutes; next.timing = 'approximate';
        } else {
          next.minutes = this.manualMinutes;
          next.timing = isStrengthWorkoutSportV1(next.sport) ? 'approximate' : this.manualTiming;
        }
      }

      if (key === 'minutes') next.durationMode = 'manual';

      if (key === 'sport') {
        next.purpose = 'suggest'; next.target = isStrengthWorkoutSportV1(next.sport) ? 'none' : 'auto'; next.timing = 'approximate';

        if (!next.equipment.length) next.equipment = ['bodyweight'];
      }

      if (!dayWorkoutSupportsGarminPowerAveraging(next) || next.garminPowerAveragingSeconds === undefined) delete next.garminPowerAveragingSeconds;

      if (!dayWorkoutReadinessSourcesEnabled(next)) next.readinessContext = false;

      return next;
    });
    this.sequence++; this.result.set(null); this.request = null; this.command = null; this.reviewedSchedule = null;
    this.staleReview.set(false); this.error.set(null); this.watchSync();

    if (feedback) this.haptics.selection();
  }
  setAveraging(value: number): void {
    if (!this.averagingAvailable() || ![0, 3, 10, 30].includes(value)) return;
    this.set('garminPowerAveragingSeconds', value === 0 ? undefined : value as 3 | 10 | 30);
  }
  recheckPower(): void {
    if (!this.powerSport() || this.powerStatus() === 'loading' || this.busy() || this.saveUncertain()) return;
    this.powerRetry.update(value => value + 1); this.haptics.selection();
  }
  private watchSync(): void {
    if (this.savedWorkoutId()) { this.syncSubscription?.unsubscribe();

      return; }

    const key = this.controls().destinationPlanId;

    if (key === this.syncKey) return;
    this.syncKey = key; this.syncSubscription?.unsubscribe();

    if (this.data.replacement) { this.syncLabel.set('Existing sync settings still apply. Replacement may update connected services or require Review sync.');

      return; }

    if (!key) { this.syncLabel.set('Standalone: send separately after saving.');

      return; }

    this.syncLabel.set('Checking plan sync…');
    this.syncSubscription = this.delivery.watchScope(this.data.ownerUid, 'plan', key, 1, false).subscribe({ next: view => {
      if (!this.generation.isOwner(this.data.ownerUid) || this.syncKey !== key) return;
      const names = view.settings.filter(item => item.enabled && !item.suppressed).map(item => item.provider);
      this.syncLabel.set(names.length ? `Inherits plan sync: ${names.join(', ')}. May send automatically.`
        : 'Plan sync is off; send after saving.');
    }, error: () => this.syncLabel.set('Sync unavailable. Existing plan sync may send automatically.') });
  }
  async generate(retry = false): Promise<void> {
    if (this.savedWorkoutId() || !this.valid() || !this.replacementCurrent() || this.busy() || this.saveUncertain()) return;
    const sequence = ++this.sequence;
    this.ref.disableClose = true; this.busy.set('generate'); this.error.set(null); this.haptics.selection();
    this.result.set(null); this.command = null; this.staleReview.set(false);
    this.reviewedSchedule = this.schedule();

    if (!retry || !this.request) this.request = { requestId: this.plansService.createMutationId('day-workout'), controls: structuredClone(this.controls()),
      ...(this.data.replacement ? { replaceWorkout: { id: this.data.replacement.id, revision: this.data.replacement.revision } } : {}) };

    try {
      const result = this.data.regenerateSuggestion
        ? await this.data.regenerateSuggestion(this.request, () => this.current(sequence))
        : await this.generation.generate(this.data.ownerUid, this.request, () => this.current(sequence));

      if (!this.current(sequence)) return;

      if (result.requestId !== this.request.requestId) throw new Error('The generation response does not match this request.');
      this.result.set(result); this.showSettings.set(false);
      this.staleReview.set(this.reviewedSchedule?.state.revision !== this.schedule()?.state.revision);
      this.haptics.success();
    } catch (error) { if (this.current(sequence)) {
      const code = String((error as { code?: string }).code).replace('functions/', '');
      this.error.set(code === 'resource-exhausted' ? 'AI allowance reached. Try again after it resets.'
        : code === 'permission-denied' ? 'Assistant access is unavailable. Check your account setup.'
          : 'Generation failed. Retry checks this request; Generate again uses a new AI request.');
      this.haptics.error();
    } }
    finally { if (this.current(sequence)) {
      this.busy.set(null); this.ref.disableClose = false; void this.refreshQuota();
    } }
  }
  async easy(): Promise<void> { this.set('purpose', this.strength() ? 'general-strength' : 'recovery', false); await this.generate(); }
  private async markRestDay(): Promise<void> {
    if (this.result()?.kind !== 'rest' || this.busy() || !this.valid() || !this.generation.isOwner(this.data.ownerUid)) return;
    const sequence = ++this.sequence, localDate = this.controls().localDate, requestId = this.result()!.requestId;
    const current = () => this.current(sequence) && this.controls().localDate === localDate && this.result()?.requestId === requestId;
    let accepted = false;
    this.busy.set('save'); this.ref.disableClose = true; this.error.set(null);

    try {
      const marker = await firstValueFrom(this.plansService.watchCalendarRestDay(this.data.ownerUid, localDate).pipe(takeUntilDestroyed(this.destroyRef)));

      if (!current()) return;
      await this.plansService.setCalendarRestDay(this.data.ownerUid, localDate, true, marker?.revision ?? 0, current);

      if (!current()) return;
      this.haptics.success();

      if (this.data.regenerateSuggestion || requestId === this.data.initialResult?.requestId) this.data.onAdded?.('rest');
      this.ref.close(); accepted = true;
    } catch {
      if (current()) { this.error.set('Rest day could not be confirmed. Try Mark as rest day again.'); this.haptics.error(); }
    } finally { if (!accepted && current()) { this.busy.set(null); this.ref.disableClose = false; } }
  }
  refreshReview(): void {
    if (this.savedWorkoutId() || !this.schedule() || this.busy() || this.saveUncertain()) return;
    this.reviewedSchedule = this.schedule(); this.command = null; this.staleReview.set(false); this.error.set(null); this.haptics.selection();
  }
  private saveCommand(): TrainingScheduleSaveRequestV1 {
    if (this.command) return this.command;
    const schedule = this.reviewedSchedule; const draft = this.result()?.draft;

    if (!schedule || !draft) throw new Error('Review a complete workout first.');
    const plan = schedule.plans.find(item => item.id === this.controls().destinationPlanId);
    this.command = { mutationId: this.plansService.createMutationId('ai-workout-save'),
      ...(this.data.replacement ? { requireUncompletedWorkout: true } : {}),
      expectedRevisions: [{ scope: 'state', id: 'current', revision: schedule.state.revision },
        ...(plan ? [{ scope: 'plan' as const, id: plan.id, revision: plan.revision }] : []),
        ...(this.data.replacement ? [{ scope: 'workout' as const, id: this.data.replacement.id, revision: this.data.replacement.revision }] : [])],
      operation: { kind: this.data.replacement ? 'update-workout' : 'create-workout', workoutId: this.data.replacement?.id ?? this.plansService.createEntityId('workout'),
        planId: this.controls().destinationPlanId, localDate: this.controls().localDate, title: draft.title,
        structure: draft.structure, ...(draft.strength ? { strength: draft.strength } : {}), confirmPlanRangeExtension: false } };

    return this.command;
  }
  edit(): void {
    if (this.data.replacement || this.savedWorkoutId() || !this.result()?.draft || this.busy() || this.staleReview() || this.saveUncertain()) return;
    this.ref.close({ ownerUid: this.data.ownerUid, controls: structuredClone(this.controls()),
      draft: structuredClone(this.result()!.draft!), saveRequest: this.saveCommand() });
  }
  async add(): Promise<void> {
    if (this.savedWorkoutId() || !this.result()?.draft || this.busy() || (!this.saveUncertain() && (this.staleReview() || !this.approvalValid()))) return;
    const sequence = ++this.sequence;
    const approvedProviders = this.sendAfterApproval() ? [...this.dailyDelivery().providers] : [];
    this.busy.set('save'); this.ref.disableClose = true; this.error.set(null);

    try {
      let command = this.saveCommand();
      const plan = this.selectedPlan();

      if (!this.saveUncertain() && plan && !isTrainingLocalDateWithinPlan(this.controls().localDate, plan)
        && command.operation.kind === 'create-workout' && !command.operation.confirmPlanRangeExtension) {
        const confirmed = await firstValueFrom(this.dialogs.open(ConfirmationDialogComponent, { data: {
          title: 'Extend plan dates?', message: `Extend ${plan.name} to include ${this.controls().localDate} and add this workout?`, confirmText: 'Extend and add',
        } }).afterClosed());

        if (!confirmed || !this.current(sequence)) return;
        command = this.command = { ...command, operation: { ...command.operation, confirmPlanRangeExtension: true } };
      }

      const current = () => this.current(sequence);

      const response: TrainingScheduleSaveResponseV1 = approvedProviders.length
        ? await this.plansService.mutateWithDelivery(command, { providers: approvedProviders, timeZone: this.controls().timeZone }, current)
        : await this.plansService.mutate(command, current);

      if (this.current(sequence) && (command.operation.kind === 'create-workout' || command.operation.kind === 'update-workout')) {
        const id = command.operation.workoutId;
        this.savedAcknowledgementRevision = response.state?.revision ?? null;
        this.savedAcknowledgement.set(response.workouts?.find(workout => workout.id === id) ?? null);
        this.savedWorkoutId.set(id); this.saveUncertain.set(false); this.staleReview.set(false);
        this.reconcileSavedAcknowledgement(this.schedule());
        this.ref.updateSize(undefined, 'auto');
        this.syncSubscription?.unsubscribe();

        if (this.data.replacement || this.data.regenerateSuggestion || this.result()?.requestId === this.data.initialResult?.requestId) this.data.onAdded?.('workout');

        if (approvedProviders.length) {
          this.showSavedDeliveryOutcome(approvedProviders, response.deliveryOutcomes);
        }

        if (this.current(sequence)) this.haptics.success();
      }
    } catch (error) {
      if (!this.current(sequence)) return;
      const code = (error as { code?: string }).code;

      const rejected = ['aborted', 'failed-precondition', 'invalid-argument', 'permission-denied', 'unauthenticated', 'resource-exhausted', 'not-found']
        .some(value => code === value || code === `functions/${value}`);

      this.saveUncertain.set(!rejected);

      if (rejected) { this.staleReview.set(true); this.command = null; }

      this.error.set(rejected ? 'Save rejected. Your draft is kept; review the updated schedule before retrying.'
        : this.data.replacement ? 'Save confirmation lost. Retry replacement checks the same update.' : 'Save confirmation lost. Keep this dialog open and Retry Add to check the same workout.');
      this.haptics.error();
    } finally { if (this.current(sequence)) { this.busy.set(null); this.ref.disableClose = this.saveUncertain(); } }
  }
  private showSavedDeliveryOutcome(providers: PlannedWorkoutProviderId[], outcomes: readonly CreatedWorkoutDeliveryOutcomeV1[] = []): void {
    const queued = providers.filter(provider => outcomes.some(outcome => outcome.provider === provider && outcome.state === 'queued'))
      .map(provider => PLANNED_WORKOUT_PROVIDER_CAPABILITIES_V1[provider].label);

    const review = providers.filter(provider => !outcomes.some(outcome => outcome.provider === provider && outcome.state === 'queued'))
      .map(provider => PLANNED_WORKOUT_PROVIDER_CAPABILITIES_V1[provider].label);

    this.deliveryOutcomeText.set([queued.length ? `Delivery queued for ${queued.join(', ')}. Sync your device after the service accepts it.` : '',
      review.length ? `Your workout is saved. Review sync for ${review.join(', ')} to check compatibility or an unfinished send.` : ''].filter(Boolean).join(' '));
  }
}
