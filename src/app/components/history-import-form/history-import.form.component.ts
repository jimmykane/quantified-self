import { Component, Input, OnChanges, OnDestroy, OnInit, SimpleChanges, inject, Output, EventEmitter, ChangeDetectorRef, signal, NgZone } from '@angular/core';
import {
  AbstractControl,
  FormControl,
  FormGroup,
  UntypedFormControl,
  UntypedFormGroup,
  Validators,
  ValidatorFn,
  ValidationErrors,
} from '@angular/forms';
import { MatSnackBar } from '@angular/material/snack-bar';
import { AppEventService } from '../../services/app.event.service';
import { AppUserUtilities } from '../../utils/app.user.utilities';
import { AppUserService } from '../../services/app.user.service';
import { AppAnalyticsService } from '../../services/app.analytics.service';
import { LoggerService } from '../../services/logger.service';
import { User } from '@sports-alliance/sports-lib';

import { AppUserServiceMetaInterface } from '../../models/app-user.interface';
import { Subscription, timeout } from 'rxjs';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { COROS_HISTORY_IMPORT_LIMIT_MONTHS, GARMIN_HISTORY_IMPORT_COOLDOWN_DAYS, GARMIN_HISTORY_IMPORT_LIMIT_YEARS, HISTORY_IMPORT_ACTIVITIES_PER_DAY_LIMIT, HISTORY_IMPORT_DEFAULT_RANGE_YEARS } from '@shared/history-import.constants';
import {
  getHealthBackfillStartMs,
  normalizeSleepBackfillDateRange,
  SleepBackfillDateRange,
  GARMIN_SLEEP_BACKFILL_REQUIRED_PERMISSIONS,
  getSleepBackfillCooldownDays,
  SLEEP_BACKFILL_COOLDOWN_DAYS,
  SleepBackfillQueueResponse,
} from '@shared/sleep-backfill';
import { SLEEP_PROVIDERS, SleepProvider, SleepSyncState } from '@shared/sleep';
import dayjs from 'dayjs';
import { AppAuthService } from '../../authentication/app.auth.service';
import { AppSleepService } from '../../services/app.sleep.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { HistoryImportStateService, HistoryImportRequestState, historyImportCooldownAt } from '../../services/history-import-state.service';
import { GOOGLE_HEALTH_HISTORY_DAYS } from '@shared/google-health';
import { connectionHistoryRange, historyRangeOptions, type ConnectionHistoryRangePreset, type ConnectionHistoryStatusProjection, type ConnectionHistoryRangeOption, type HistoryImportRange } from '@shared/connection-history';
import { activityHistoryRange } from '../../helpers/activity-history-range.helper';
import { AppPushService } from '../../services/app.push.service';
import { supportsHistoryNotification } from '@shared/history-import-notifications';


/** Response from COROS/Suunto/Wahoo history import */
export interface HistoryImportResult {
  successCount: number;
  failureCount: number;
  processedBatches: number;
  failedBatches: number;
}

interface ActivityHistoryResponse {
  stats?: HistoryImportResult;
  historyImport?: ConnectionHistoryStatusProjection;
  /** Local receipt fence, not callable input. */
  connectionGeneration?: string | null;
}

type HealthAvailabilityState = 'idle' | 'loading' | 'available' | 'unavailable' | 'error';

// Keep contention feedback visible and prevent immediate repeats while live metadata catches up.
const HISTORY_IMPORT_BUSY_RETRY_DELAY_MS = 5_000;
const SLEEP_SYNC_INITIAL_READ_TIMEOUT_MS = 10_000;


@Component({
  selector: 'app-history-import-form',
  templateUrl: './history-import.form.component.html',
  styleUrls: ['./history-import.form.component.css'],
  providers: [],
  standalone: false
})

export class HistoryImportFormComponent implements OnInit, OnDestroy, OnChanges {
  readonly push = inject(AppPushService);
  readonly notifyHistory = signal(false);
  readonly notificationError = signal('');
  historyNotificationSupported = false;
  @Input() serviceName: ServiceNames;
  @Input() userMetaForService: AppUserServiceMetaInterface | undefined;
  @Input() minDate: Date | null = null;
  @Input() missingPermissions: string[] = [];
  @Input() isLoadingParent = false;
  @Input() providerConnected = false;
  @Input() showTrackedHistoryStatus = true;
  @Input() inPanel = false;
  showSleep = false;

  selectSleep(sleep: boolean): void {
    if (this.showSleep === sleep) return;
    this.showSleep = sleep;
    this.hapticsService.selection();
  }

  onDisclosureChange(): void {
    this.hapticsService.selection();
  }
  @Output() importInitiated = new EventEmitter<void>();
  @Output() reviewGarminPermissions = new EventEmitter<void>();


  public formGroup: UntypedFormGroup;
  public historyRangeOptions: readonly ConnectionHistoryRangeOption[] = [];
  public selectedHistoryRange: HistoryImportRange = 'custom';
  private selectedHistoryDates = '';
  private historyRangeService: ServiceNames | undefined;

  public isAllowedToDoHistoryImport = false;
  public nextImportAvailableDate: Date;
  public isSubmitting = false;
  public serviceNames = ServiceNames
  public isPro = false;
  public corosHistoryLimitMonths = COROS_HISTORY_IMPORT_LIMIT_MONTHS;
  public activitiesPerDayLimit = HISTORY_IMPORT_ACTIVITIES_PER_DAY_LIMIT;
  public historyImportDefaultRangeYears = HISTORY_IMPORT_DEFAULT_RANGE_YEARS;
  public garminCooldownDays = GARMIN_HISTORY_IMPORT_COOLDOWN_DAYS;
  public garminHistoryLimitYears = GARMIN_HISTORY_IMPORT_LIMIT_YEARS;
  /** Optimistic UI flag - blocks re-submission immediately after success */
  public isHistoryImportPending = signal(false);
  public isActivityHistoryImportRunning = signal(false);
  public historyImportRunningMessage = '';
  public backgroundActivityImport = signal<ConnectionHistoryStatusProjection | null>(null);
  public backgroundImportNeedsAttention = false;
  /** Stores the actual backend response for display (COROS/Suunto/Wahoo only). */
  public pendingImportResult = signal<HistoryImportResult | null>(null);
  public isSleepBackfillSubmitting = signal(false);
  public pendingSleepBackfillResult = signal<SleepBackfillQueueResponse | null>(null);
  public sleepBackfillSyncState = signal<SleepSyncState | null>(null);
  public sleepSyncStatus = signal<'idle' | 'loading' | 'ready' | 'error'>('idle');
  public activityImportFailed = signal(false);
  public isActivityCooldownResponse = signal(false);
  public hasAcceptedActivityImport = signal(false);
  public sleepImportFailed = signal(false);
  public activityRequestRange: { startDate: Date; endDate: Date } | null = null;
  public healthAvailabilityState = signal<HealthAvailabilityState>('idle');
  public isSleepAndHealthBackfill = false;
  public checksHealthBackfillAvailability = false;
  public historyBackfillScopeTitle = 'Sleep history';
  public historyBackfillActionLabel = 'Import Sleep history';
  public historyBackfillAriaLabel = 'Sleep history import';
  public historyBackfillIcon = 'bedtime';
  public historyBackfillResultText = '';
  public showSleepHistoryDates = false;
  public selectedSleepHistoryRange: HistoryImportRange = '1_year';
  public readonly sleepHistoryDates = new FormGroup({
    startDate: new FormControl<dayjs.Dayjs | null>(null, Validators.required),
    endDate: new FormControl<dayjs.Dayjs | null>(null, Validators.required),
  });
  private sleepHistoryDateKey = '';
  /** Max date for any import is today (using dayjs for datepicker compatibility) */
  public today = dayjs().endOf('day');
  /** Expose Math for template calculations */
  public Math = Math;
  private eventService = inject(AppEventService);
  private userService = inject(AppUserService);
  private analyticsService = inject(AppAnalyticsService);
  private logger = inject(LoggerService);
  private snackBar = inject(MatSnackBar);
  private changeDetectorRef = inject(ChangeDetectorRef);
  private authService = inject(AppAuthService);
  private sleepService = inject(AppSleepService);
  private ngZone = inject(NgZone);
  private hapticsService = inject(AppHapticsService);
  private importState = inject(HistoryImportStateService);
  private isDestroyed = false;
  private activityHistoryLeaseTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  private currentUserID: string | null = null;
  private currentUser: User | null = null;
  private sleepSyncStateSubscription: Subscription | null = null;
  private sleepSyncStateKey: string | null = null;
  private healthAvailabilityRequestKey: string | null = null;
  private healthAvailabilityRequestGeneration = 0;
  private sharedStateKey: string | null = null;
  private contextGeneration = 0;
  private sharedStateSubscriptions = new Subscription();
  private authSubscription: Subscription | null = null;
  private activityState: HistoryImportRequestState<ActivityHistoryResponse> = { status: 'idle' };
  private sleepState: HistoryImportRequestState<SleepBackfillQueueResponse> = { status: 'idle' };
  private cooldownTimer: ReturnType<typeof globalThis.setTimeout> | null = null;

  async ngOnInit() {
    this.formGroup = new UntypedFormGroup({
      startDate: new UntypedFormControl(this.getDefaultHistoryStartDate(), [
        Validators.required,
        this.dateBoundsValidator,
      ]),
      endDate: new UntypedFormControl(dayjs().endOf('day'), [
        Validators.required,
        this.dateBoundsValidator,
      ]),
      accepted: new UntypedFormControl(false, [
        Validators.requiredTrue,
      ]),
    }, { validators: this.dateRangeValidator });

    this.historyRangeOptions = historyRangeOptions(this.serviceName);
    this.historyRangeService = this.serviceName;
    this.selectedHistoryRange = this.serviceName === ServiceNames.GoogleHealthAPI ? '30_days'
      : this.serviceName === ServiceNames.COROSAPI ? 'maximum' : '2_years';
    this.selectedHistoryDates = this.historyDatesKey();
    this.formGroup.disable();

    const user = await this.authService.getUser();

    if (this.isDestroyed) return;
    this.currentUser = user;
    this.currentUserID = this.coerceUserID(user);

    this.processChanges();
    this.authSubscription = this.authService.user$.subscribe(user => {
      if (this.isDestroyed) return;
      this.currentUser = user;
      this.currentUserID = this.coerceUserID(user);
      this.processChanges();
      this.changeDetectorRef.markForCheck();
    });
  }

  private getDefaultHistoryStartDate() {
    if (this.serviceName === ServiceNames.GoogleHealthAPI) return dayjs().startOf('day').subtract(GOOGLE_HEALTH_HISTORY_DAYS - 1, 'day');

    const requestedStart = this.serviceName === ServiceNames.COROSAPI
      ? dayjs().startOf('day').subtract(this.corosHistoryLimitMonths, 'month')
      : dayjs().startOf('day').subtract(this.historyImportDefaultRangeYears, 'year');

    const providerMinimum = this.minDate ? dayjs(this.minDate).startOf('day') : null;

    return providerMinimum?.isAfter(requestedStart) ? providerMinimum : requestedStart;
  }

  get usesAllAvailableHistory(): boolean {
    return this.selectedHistoryRange === 'maximum' && !this.minDate
      && (this.serviceName === ServiceNames.SuuntoApp || this.serviceName === ServiceNames.WahooAPI);
  }

  get selectedHistoryRangeLabel(): string {
    if (this.selectedHistoryRange === 'custom') return 'Custom dates';

    if (this.selectedHistoryRange === 'maximum'
      && (this.serviceName === ServiceNames.GarminAPI || this.serviceName === ServiceNames.COROSAPI)) return 'Maximum available';

    return this.historyRangeOptions.find(option => option.value === this.selectedHistoryRange)?.label ?? 'Custom dates';
  }

  onHistoryRangeChange(preset: HistoryImportRange): void {
    if (this.formGroup.disabled || preset === this.selectedHistoryRange
      || (preset !== 'custom' && !this.historyRangeOptions.some(option => option.value === preset))) return;

    if (preset !== 'custom') {
      const range = activityHistoryRange(this.serviceName, preset, new Date(), this.minDate);
      this.formGroup.patchValue({ startDate: dayjs(range.startDate), endDate: dayjs(range.endDate), accepted: false });
    } else this.formGroup.get('accepted')?.setValue(false);
    this.selectedHistoryRange = preset;
    this.selectedHistoryDates = this.historyDatesKey();
    this.hapticsService.selection();
  }

  onHistoryDatesChange(fromCalendar = false): void {
    const dates = this.historyDatesKey();

    if (this.formGroup.disabled || dates === this.selectedHistoryDates) return;
    this.selectedHistoryDates = dates;
    this.selectedHistoryRange = 'custom';
    this.formGroup.get('accepted')?.setValue(false);

    if (fromCalendar && this.formGroup.get('startDate')?.valid && this.formGroup.get('endDate')?.valid) {
      this.hapticsService.selection();
    }
  }

  onHistoryConfirmationChange(): void {
    if (!this.formGroup.disabled) this.hapticsService.selection();
  }

  onHistoryNotificationChange(selected: boolean): void {
    if (this.formGroup.disabled || (selected && !this.push.canNotifyHistory()) || selected === this.notifyHistory()) return;
    this.notifyHistory.set(selected); this.notificationError.set(''); this.hapticsService.selection();
  }

  async enableHistoryNotifications(): Promise<void> {
    if (!this.push.canEnable() || this.formGroup.disabled) return;
    const uid = this.currentUserID, service = this.serviceName, generation = this.contextGeneration;
    this.hapticsService.selection(); this.notificationError.set('');

    try {
      await this.push.enable();

      if (uid && this.isCurrentView(uid, service, generation)) this.hapticsService.success();
    } catch {
      if (uid && this.isCurrentView(uid, service, generation)) {
        this.notificationError.set('Could not enable notifications. You can still import without a notification.');
        this.hapticsService.error();
      }
    }
  }

  private historyDatesKey(): string {
    return ['startDate', 'endDate'].map(name => {
      const value = this.formGroup.get(name)?.value;

      return value && dayjs(value).isValid() ? dayjs(value).format('YYYY-MM-DD') : '';
    }).join('/');
  }

  dateRangeValidator: ValidatorFn = (group: AbstractControl): ValidationErrors | null => {
    const startControl = group.get('startDate');
    const endControl = group.get('endDate');
    const start = startControl?.value;
    const end = endControl?.value;

    if (start && end && dayjs(start).isAfter(dayjs(end))) {
      endControl?.setErrors({ dateRangeInvalid: true });

      return { dateRangeInvalid: true };
    }

    if (this.serviceName === ServiceNames.GoogleHealthAPI && start && end
      && dayjs(end).startOf('day').diff(dayjs(start).startOf('day'), 'day') >= GOOGLE_HEALTH_HISTORY_DAYS) {
      return { googleHistoryTooLong: true };
    }

    // If it was only invalid due to dateRangeInvalid, clear it. 
    // Note: this is a simple check, in a complex form we'd be more careful about other errors.
    if (endControl?.hasError('dateRangeInvalid')) {
      endControl.setErrors(null);
      // Re-trigger required validator if needed
      endControl.updateValueAndValidity({ emitEvent: false });
    }

    return null;
  };

  // Keep admission independent of the datepicker's next template-binding update.
  private dateBoundsValidator: ValidatorFn = (control: AbstractControl): ValidationErrors | null => {
    if (!control.value) return null;
    const date = dayjs(control.value);

    if (!date.isValid()) return null; // Required/datepicker parsing handles missing or malformed values.

    if (this.minDate && date.isBefore(dayjs(this.minDate), 'day')) return { historyDateMin: true };

    return date.isAfter(this.today, 'day') ? { historyDateMax: true } : null;
  };

  get isMissingGarminPermissions(): boolean {
    return this.serviceName === ServiceNames.GarminAPI &&
      (this.missingPermissions.includes('HISTORICAL_DATA_EXPORT') || this.missingPermissions.includes('ACTIVITY_EXPORT'));
  }

  ngOnChanges(changes: SimpleChanges) {
    if (!this.serviceName) {
      throw new Error('Component needs serviceName')
    }

    if (this.formGroup) {
      this.processChanges()
    }
  }

  private processChanges() {
    if (this.isDestroyed) return;
    this.historyNotificationSupported = supportsHistoryNotification(this.serviceName);
    this.isPro = AppUserUtilities.hasProAccess(this.currentUser);
    this.today = dayjs().endOf('day');
    this.historyRangeOptions = historyRangeOptions(this.serviceName);
    this.syncSharedImportState();
    this.isSubmitting = this.activityState.status === 'pending';
    const receipt = this.activityState.result;

    const accepted = receipt?.connectionGeneration === (this.userMetaForService?.connectionStateGeneration ?? null)
      ? receipt?.historyImport : undefined;

    const live = this.userMetaForService?.connectionHistoryImport;
    const latest = live && (!accepted || live.runId === accepted.runId || live.updatedAtMs > accepted.updatedAtMs) ? live : accepted;
    const background = latest?.rangePreset === 'custom' ? latest : null;
    this.backgroundActivityImport.set(background ?? null);
    this.backgroundImportNeedsAttention = !!background?.steps.some(step => step.status === 'failed' || step.status === 'skipped');
    this.isHistoryImportPending.set(!!background?.active || (!receipt?.historyImport && this.activityState.status === 'success'
      && (this.activityState.nextAllowedAtMs === undefined || this.activityState.nextAllowedAtMs > Date.now())));
    this.nextImportAvailableDate = undefined;
    this.syncActivityHistoryImportRunning();
    this.checksHealthBackfillAvailability = this.serviceName === ServiceNames.SuuntoApp
      || this.serviceName === ServiceNames.GarminAPI;
    this.syncHealthAvailability();
    this.updateSleepAndHealthBackfillAvailability();
    this.syncSleepBackfillStateSubscription();
    this.updateProviderHistoryMinimumDate();

    if (this.historyRangeService !== this.serviceName) {
      this.historyRangeService = this.serviceName;
      this.selectedHistoryRange = 'custom';
      this.formGroup.get('accepted')?.setValue(false, { emitEvent: false });
      this.selectedHistoryDates = this.historyDatesKey();
    }

    if (!this.userMetaForService || !this.userMetaForService.didLastHistoryImport) {
      this.isAllowedToDoHistoryImport = true;
      this.applyActivityCooldown();
      this.updateActivityHistoryFormState();

      return;
    }

    switch (this.serviceName) {
      case ServiceNames.SuuntoApp:
      case ServiceNames.COROSAPI:
      case ServiceNames.GoogleHealthAPI:
      case ServiceNames.WahooAPI:
        if (!this.userMetaForService.processedActivitiesFromLastHistoryImportCount) {
          this.isAllowedToDoHistoryImport = true;
          break;
        }

        this.nextImportAvailableDate = new Date(this.userMetaForService.didLastHistoryImport + ((this.userMetaForService.processedActivitiesFromLastHistoryImportCount / HISTORY_IMPORT_ACTIVITIES_PER_DAY_LIMIT) * 24 * 60 * 60 * 1000)) // 7 days for  285,7142857143 per day
        this.isAllowedToDoHistoryImport =
          this.nextImportAvailableDate.getTime() <= Date.now()
          || this.userMetaForService.processedActivitiesFromLastHistoryImportCount === 0;
        break;
      case ServiceNames.GarminAPI:
        this.nextImportAvailableDate = new Date(this.userMetaForService.didLastHistoryImport + (GARMIN_HISTORY_IMPORT_COOLDOWN_DAYS * 24 * 60 * 60 * 1000));
        this.isAllowedToDoHistoryImport = this.nextImportAvailableDate.getTime() <= Date.now()

        if (this.isMissingGarminPermissions) {
          this.isAllowedToDoHistoryImport = true; // Still allow showing the form
        }

        break;
      default:
        this.logger.error(new Error(`Service name is not available ${this.serviceName} for history import`));
        // this.formGroup.disable();
        // this.isAllowedToDoHistoryImport = false;
        break;
    }

    this.applyActivityCooldown();
    this.updateActivityHistoryFormState();
  }

  private applyActivityCooldown(): void {
    const nextAllowed = this.activityState.nextAllowedAtMs;

    if (nextAllowed !== undefined && nextAllowed > Date.now()) {
      this.isAllowedToDoHistoryImport = false;
      this.nextImportAvailableDate = new Date(Math.max(nextAllowed, this.nextImportAvailableDate?.getTime() || 0));
    }

    this.scheduleCooldownRefresh();
  }

  private syncSharedImportState(): void {
    const key = this.currentUserID ? JSON.stringify([this.currentUserID, this.serviceName]) : null;

    if (this.sharedStateKey === key) return;
    this.sharedStateSubscriptions.unsubscribe();
    this.sharedStateSubscriptions = new Subscription();
    this.sharedStateKey = key;
    this.contextGeneration += 1;
    this.resetSleepHistoryDates();
    this.notifyHistory.set(false);
    this.notificationError.set('');
    this.activityState = { status: 'idle' };
    this.sleepState = { status: 'idle' };
    this.pendingImportResult.set(null);
    this.pendingSleepBackfillResult.set(null);
    this.isSleepBackfillSubmitting.set(false);
    this.activityImportFailed.set(false);
    this.isActivityCooldownResponse.set(false);
    this.hasAcceptedActivityImport.set(false);
    this.sleepImportFailed.set(false);
    this.activityRequestRange = null;

    if (!this.currentUserID) return;
    const activityKey = this.importState.key(this.currentUserID, this.serviceName, 'activity');
    const sleepKey = this.importState.key(this.currentUserID, this.serviceName, 'sleep');
    this.sharedStateSubscriptions.add(this.importState.watch$<ActivityHistoryResponse>(activityKey).subscribe(state => {
      this.activityState = state;
      this.pendingImportResult.set(state.result?.stats ?? null);
      this.activityImportFailed.set(state.status === 'error');
      this.isActivityCooldownResponse.set(state.status === 'cooldown');
      this.hasAcceptedActivityImport.set(state.status === 'success');
      this.activityRequestRange = state.range ?? null;
      this.processChanges();
      this.changeDetectorRef.markForCheck();
    }));
    this.sharedStateSubscriptions.add(this.importState.watch$<SleepBackfillQueueResponse>(sleepKey).subscribe(state => {
      this.sleepState = state;
      this.isSleepBackfillSubmitting.set(state.status === 'pending');
      this.pendingSleepBackfillResult.set(state.result ?? null);
      this.sleepImportFailed.set(state.status === 'error');
      this.updateHistoryBackfillPresentation();
      this.scheduleCooldownRefresh();
      this.changeDetectorRef.markForCheck();
    }));
  }

  private scheduleCooldownRefresh(): void {
    if (this.cooldownTimer !== null) globalThis.clearTimeout(this.cooldownTimer);
    this.cooldownTimer = null;

    // Refresh date limits and expiring grace access even without an import deadline.
    const graceExpiryMs = AppUserUtilities.isProUser(this.currentUser)
      ? null : AppUserUtilities.getGracePeriodExpiryMs(this.currentUser);

    const futureDates = [this.activityState.nextAllowedAtMs, this.nextImportAvailableDate?.getTime(), this.sleepBackfillNextAllowedAtMs,
      graceExpiryMs, dayjs().add(1, 'day').startOf('day').valueOf()]
      .filter((value): value is number => typeof value === 'number' && value > Date.now());

    if (!futureDates.length || this.isDestroyed) return;
    this.cooldownTimer = this.ngZone.runOutsideAngular(() => globalThis.setTimeout(() => {
      this.cooldownTimer = null;

      if (this.isDestroyed) return;
      this.ngZone.run(() => {
        this.processChanges();
        this.updateHistoryBackfillPresentation();
        this.changeDetectorRef.markForCheck();
      });
    }, Math.min(Math.min(...futureDates) - Date.now(), 2_147_483_647)));
  }

  private isCurrentView(userID: string, serviceName: ServiceNames, generation: number): boolean {
    return !this.isDestroyed && this.currentUserID === userID && this.serviceName === serviceName
      && this.contextGeneration === generation;
  }

  private updateActivityHistoryFormState(): void {
    if (this.isPro && this.isAllowedToDoHistoryImport && !this.isMissingGarminPermissions
      && !!this.currentUserID && !this.isSubmitting && !this.isHistoryImportPending() && !this.isActivityHistoryImportRunning()) {
      this.formGroup.enable();
    } else {
      this.formGroup.disable();
    }
  }

  private syncActivityHistoryImportRunning(): void {
    this.clearActivityHistoryLeaseTimer();

    const providerName = this.serviceName === ServiceNames.GarminAPI ? 'Garmin'
      : this.serviceName === ServiceNames.GoogleHealthAPI ? 'Google Health'
      : this.serviceName === ServiceNames.WahooAPI ? 'Wahoo'
        : this.serviceName === ServiceNames.SuuntoApp ? 'Suunto'
          : this.serviceName === ServiceNames.COROSAPI ? 'COROS' : null;

    this.historyImportRunningMessage = providerName
      ? `A ${providerName} history import is already running. Please wait for it to finish.`
      : '';

    const expiresAt = providerName
      ? this.userMetaForService?.historyImportLeaseExpiresAt
      : undefined;

    const retryAllowedAtMs = providerName && this.activityState.status === 'running'
      ? this.activityState.retryAllowedAtMs ?? 0
      : 0;

    const leaseExpiry = typeof expiresAt === 'number' && Number.isFinite(expiresAt) ? expiresAt : 0;
    const remainingMs = Math.max(leaseExpiry, retryAllowedAtMs) - Date.now();

    const usesBackgroundActivityHistory = this.serviceName === ServiceNames.SuuntoApp
      || this.serviceName === ServiceNames.GoogleHealthAPI || this.serviceName === ServiceNames.COROSAPI || this.serviceName === ServiceNames.WahooAPI
      || this.serviceName === ServiceNames.GarminAPI;

    this.isActivityHistoryImportRunning.set((usesBackgroundActivityHistory
      && (!!this.userMetaForService?.connectionHistoryImport?.active || !!this.backgroundActivityImport()?.active))
      || remainingMs > 0);

    if (remainingMs <= 0 || this.isDestroyed) return;
    this.activityHistoryLeaseTimer = this.ngZone.runOutsideAngular(() => globalThis.setTimeout(() => {
      this.activityHistoryLeaseTimer = null;

      if (!this.isDestroyed) this.ngZone.run(() => this.processChanges());
    }, Math.min(remainingMs, 2_147_483_647)));
  }

  private clearActivityHistoryLeaseTimer(): void {
    if (this.activityHistoryLeaseTimer !== null) {
      globalThis.clearTimeout(this.activityHistoryLeaseTimer);
      this.activityHistoryLeaseTimer = null;
    }
  }

  private updateProviderHistoryMinimumDate(): void {
    const limitDate = new Date();
    limitDate.setHours(0, 0, 0, 0);

    if (this.serviceName === ServiceNames.COROSAPI) {
      this.minDate = dayjs(limitDate).subtract(this.corosHistoryLimitMonths, 'month').toDate();

      return;
    }

    if (this.serviceName === ServiceNames.GarminAPI) {
      limitDate.setFullYear(limitDate.getFullYear() - this.garminHistoryLimitYears);
      this.minDate = limitDate;
    }
  }

  async onSubmit(event: Event) {
    event.preventDefault();

    if (this.isDestroyed || !this.formGroup) return;
    this.processChanges();

    if (!this.isPro || !this.currentUserID || this.isLoadingParent || this.isSubmitting || this.formGroup.disabled || this.isHistoryImportPending() || this.isActivityHistoryImportRunning()) return;

    if (!this.formGroup.valid) {
      this.validateAllFormFields(this.formGroup);

      return;
    }

    const userID = this.currentUserID;
    const serviceName = this.serviceName;
    const generation = this.contextGeneration;
    const connectionGeneration = this.userMetaForService?.connectionStateGeneration ?? null;
    const key = this.importState.key(userID, serviceName, 'activity');
    const operation = this.importState.begin(key);

    if (!operation) return;
    const startDate = dayjs(this.formGroup.get('startDate')?.value).startOf('day').toDate();
    const endDate = dayjs(this.formGroup.get('endDate')?.value).endOf('day').toDate();
    let dispatched = false;
    this.hapticsService.selection();

    try {
      this.analyticsService.logEvent('imported_history', { method: this.serviceName });
    } catch (e) {
      this.logger.error(e);
    }

    // Explicitly disable the form to force UI state update
    this.formGroup.disable({ emitEvent: false });
    this.changeDetectorRef.detectChanges();

    try {
      if (!this.isCurrentView(userID, serviceName, generation)) return;
      this.syncActivityHistoryImportRunning();

      if (this.isActivityHistoryImportRunning()) return;

      const notification = this.notifyHistory() && this.historyNotificationSupported
        ? await this.push.historyNotificationTarget(userID) : undefined;

      // Device lookup can outlive this form or its owner; do not start an import in that case.
      if (!this.isCurrentView(userID, serviceName, generation)) return;

      if (connectionGeneration !== (this.userMetaForService?.connectionStateGeneration ?? null)) {
        this.notifyHistory.set(false);
        throw new Error('Connection changed. Review the import and try again.');
      }

      dispatched = true;

      const result = await this.userService.importServiceHistoryForCurrentUser(
        serviceName,
        startDate,
        endDate,
        userID,
        ...(notification ? [notification] as const : [] as const)
      );

      const cooldownMs = result?.historyImport ? 0 : serviceName === ServiceNames.GarminAPI
        ? GARMIN_HISTORY_IMPORT_COOLDOWN_DAYS * 86_400_000
        : typeof result?.stats?.successCount === 'number'
          ? result.stats.successCount / HISTORY_IMPORT_ACTIVITIES_PER_DAY_LIMIT * 86_400_000
          : null;

      this.importState.finish(key, operation, {
        status: 'success', result: result?.historyImport ? { ...result, connectionGeneration } : result,
        range: { startDate, endDate }, acceptedAtMs: Date.now(),
        ...(cooldownMs !== null ? { nextAllowedAtMs: Date.now() + cooldownMs } : {}),
      });

      if (!this.isCurrentView(userID, serviceName, generation)) return;
      // Consent belongs to the admitted run; another import starts with a fresh choice.
      this.notifyHistory.set(false);

      // The parent treats this event as a legacy scan result and resets import counts.
      // Background acceptance must retain server-owned progress and cooldown metadata.
      if (!result?.historyImport) this.importInitiated.emit(result);

      // Store result for display (COROS/Suunto return stats, Garmin doesn't)
      if (result?.historyImport) {
        this.snackBar.open('History import started in the background. Check progress in Connections.', undefined, { duration: 4000 });
      } else if (result?.stats) {
        if (result.stats.successCount === 0) {
          this.snackBar.open('No new activities found to import.', undefined, {
            duration: 3000,
          });
        } else {
          this.snackBar.open(`History import queued: ${result.stats.successCount} activities found.`, undefined, {
            duration: 3000,
          });
        }
      } else {
        this.snackBar.open('History import has been queued', undefined, {
          duration: 2000,
        });
      }

      this.hapticsService.success();
    } catch (e: any) {
      if (this.isCancelledHistoryRequest(e)) {
        this.importState.finish(key, operation, { status: 'idle' });

        return;
      }

      const nextAllowedAtMs = historyImportCooldownAt(e, 'activity');

      if (nextAllowedAtMs !== null) {
        this.importState.finish(key, operation, { status: 'cooldown', nextAllowedAtMs });

        if (this.isCurrentView(userID, serviceName, generation)) {
          this.snackBar.open(`Next history import available ${new Date(nextAllowedAtMs).toLocaleString()}.`, undefined, { duration: 4000 });
        }

        return;
      }

      if ((serviceName === ServiceNames.GoogleHealthAPI || serviceName === ServiceNames.WahooAPI || serviceName === ServiceNames.GarminAPI
        || serviceName === ServiceNames.SuuntoApp || serviceName === ServiceNames.COROSAPI)
        && (e?.code === 'functions/already-exists' || e?.code === 'already-exists')) {
        this.importState.finish(key, operation, {
          status: 'running', retryAllowedAtMs: Date.now() + HISTORY_IMPORT_BUSY_RETRY_DELAY_MS,
        });

        if (!this.isCurrentView(userID, serviceName, generation)) return;
        this.snackBar.open(this.historyImportRunningMessage, undefined, {
          duration: 4000,
        });

        return;
      }

      this.importState.finish(key, operation, { status: 'error' });
      this.logger.error(e);

      if (!this.isCurrentView(userID, serviceName, generation)) return;

      this.snackBar.open(`Could not import history for ${this.serviceName} due to ${e.message}`, undefined, {
        duration: 2000,
      });
      this.hapticsService.error();
    } finally {
      if (!dispatched) this.importState.finish(key, operation, { status: 'idle' });

      if (this.isCurrentView(userID, serviceName, generation)) {
        this.isSubmitting = false;
        // Re-evaluate form state
        this.processChanges();
        this.changeDetectorRef.detectChanges();
      }
    }
  }

  validateAllFormFields(formGroup: UntypedFormGroup) {
    Object.keys(formGroup.controls).forEach(field => {
      const control = formGroup.get(field);

      if (control instanceof UntypedFormControl) {
        control.markAsTouched({ onlySelf: true });
      } else if (control instanceof UntypedFormGroup) {
        this.validateAllFormFields(control);
      }
    });
  }

  ngOnDestroy(): void {
    this.isDestroyed = true;
    this.clearActivityHistoryLeaseTimer();
    this.sleepSyncStateSubscription?.unsubscribe();
    this.sharedStateSubscriptions.unsubscribe();
    this.authSubscription?.unsubscribe();

    if (this.cooldownTimer !== null) globalThis.clearTimeout(this.cooldownTimer);
    this.healthAvailabilityRequestGeneration += 1;
  }

  get cooldownDays(): number {
    if (!this.userMetaForService?.processedActivitiesFromLastHistoryImportCount) {
      return 0;
    }

    return Math.ceil(this.userMetaForService.processedActivitiesFromLastHistoryImportCount / this.activitiesPerDayLimit);
  }

  get userMeta(): any {
    return this.userMetaForService;
  }


  get sleepBackfillProvider(): SleepProvider | null {
    if (this.serviceName === ServiceNames.SuuntoApp) {
      return SLEEP_PROVIDERS.SuuntoApp;
    }

    if (this.serviceName === ServiceNames.GarminAPI) {
      return SLEEP_PROVIDERS.GarminAPI;
    }

    if (this.serviceName === ServiceNames.COROSAPI) {
      return SLEEP_PROVIDERS.COROSAPI;
    }

    return null;
  }

  get sleepBackfillProviderLabel(): string {
    switch (this.serviceName) {
      case ServiceNames.GarminAPI:
        return 'Garmin';
      case ServiceNames.COROSAPI:
        return 'COROS';
      default:
        return 'Suunto';
    }
  }

  get sleepBackfillStartDate(): Date | null {
    const provider = this.sleepBackfillProvider;

    return provider ? new Date(getHealthBackfillStartMs(provider)) : null;
  }

  get supportsSleepHistoryDates(): boolean {
    return this.serviceName === ServiceNames.SuuntoApp || this.serviceName === ServiceNames.GarminAPI;
  }

  get sleepHistoryToday(): dayjs.Dayjs {
    return dayjs(new Date(Date.now()).toISOString().slice(0, 10));
  }

  get sleepHistoryMinimum(): dayjs.Dayjs | null {
    const minimum = this.sleepBackfillStartDate;

    return minimum ? dayjs(minimum.toISOString().slice(0, 10)) : null;
  }

  get sleepHistoryDateRange(): SleepBackfillDateRange | null {
    const { startDate, endDate } = this.sleepHistoryDates.getRawValue();

    // The datepicker updates cross-field min/max validators during rendering.
    // Admission must use the current calendar values and shared range policy.
    if (!startDate?.isValid() || !endDate?.isValid()) return null;
    const range = { startDate: startDate.format('YYYY-MM-DD'), endDate: endDate.format('YYYY-MM-DD') };
    const provider = this.sleepBackfillProvider;

    if (!provider) return null;

    try {
      normalizeSleepBackfillDateRange(provider, range);

      return range;
    } catch {
      return null;
    }
  }

  get sleepHistoryDisplayRange(): SleepBackfillDateRange | null {
    const pending = this.sleepState.status === 'pending' ? this.sleepState.range : undefined;

    return pending ? {
      startDate: pending.startDate.toISOString().slice(0, 10),
      endDate: pending.endDate.toISOString().slice(0, 10),
    } : this.sleepHistoryDateRange;
  }

  get selectedSleepHistoryRangeLabel(): string {
    if (this.selectedSleepHistoryRange === 'maximum' && this.serviceName === ServiceNames.GarminAPI) return 'Maximum available';

    return this.historyRangeOptions.find(option => option.value === this.selectedSleepHistoryRange)?.label ?? 'Custom dates';
  }

  private resetSleepHistoryDates(): void {
    this.showSleepHistoryDates = false;
    this.selectedSleepHistoryRange = '1_year';

    if (!this.supportsSleepHistoryDates) {
      this.sleepHistoryDates.reset();
      this.sleepHistoryDateKey = '';

      return;
    }

    this.applySleepHistoryPreset('1_year');
  }

  private applySleepHistoryPreset(preset: ConnectionHistoryRangePreset): void {
    const range = connectionHistoryRange(Date.now(), this.serviceName, preset);
    this.sleepHistoryDates.reset({
      startDate: dayjs(new Date(range.startMs).toISOString().slice(0, 10)),
      endDate: dayjs(new Date(range.endMs).toISOString().slice(0, 10)),
    });
    this.sleepHistoryDateKey = this.sleepHistoryDateRangeKey();
  }

  onSleepHistoryRangeChange(preset: HistoryImportRange): void {
    if (this.isSleepBackfillSubmitting() || preset === this.selectedSleepHistoryRange
      || (preset !== 'custom' && !this.historyRangeOptions.some(option => option.value === preset))) return;

    if (preset !== 'custom') this.applySleepHistoryPreset(preset);
    this.selectedSleepHistoryRange = preset;
    this.hapticsService.selection();
  }

  toggleSleepHistoryDates(): void {
    this.showSleepHistoryDates = !this.showSleepHistoryDates;
    this.hapticsService.selection();
  }

  onSleepHistoryDatesChange(fromCalendar: boolean): void {
    const key = this.sleepHistoryDateRangeKey();

    if (key === this.sleepHistoryDateKey) return;
    this.sleepHistoryDateKey = key;
    this.selectedSleepHistoryRange = 'custom';

    if (fromCalendar && this.sleepHistoryDateRange) this.hapticsService.selection();
  }

  private sleepHistoryDateRangeKey(): string {
    const { startDate, endDate } = this.sleepHistoryDates.getRawValue();

    return [startDate, endDate].map(date => date?.isValid() ? date.format('YYYY-MM-DD') : '').join('/');
  }

  get sleepBackfillCooldownDays(): number {
    const provider = this.sleepBackfillProvider;

    return provider ? getSleepBackfillCooldownDays(provider) || SLEEP_BACKFILL_COOLDOWN_DAYS : SLEEP_BACKFILL_COOLDOWN_DAYS;
  }

  get isSleepBackfillVisible(): boolean {
    return !!this.sleepBackfillProvider
      && this.isPro
      && this.providerConnected;
  }

  get sleepBackfillResultVerb(): string {
    return this.serviceName === ServiceNames.GarminAPI ? 'Requested' : 'Queued';
  }

  private updateHistoryBackfillPresentation(): void {
    const healthAvailabilityState = this.healthAvailabilityState();
    const providerLabel = this.sleepBackfillProviderLabel;

    if (this.checksHealthBackfillAvailability && healthAvailabilityState === 'loading') {
      this.historyBackfillScopeTitle = `Checking ${providerLabel} import scope`;
    } else if (this.checksHealthBackfillAvailability && healthAvailabilityState === 'error') {
      this.historyBackfillScopeTitle = `${providerLabel} import scope unavailable`;
    } else if (!this.isSleepAndHealthBackfill) {
      this.historyBackfillScopeTitle = 'Sleep history';
    } else {
      this.historyBackfillScopeTitle = this.getCombinedHistoryBackfillScopeTitle();
    }

    this.historyBackfillAriaLabel = this.checksHealthBackfillAvailability
      && (healthAvailabilityState === 'loading' || healthAvailabilityState === 'error')
      ? this.historyBackfillScopeTitle
      : `${providerLabel} ${this.historyBackfillScopeTitle} import`;
    this.historyBackfillIcon = this.isSleepAndHealthBackfill ? 'monitor_heart' : 'bedtime';
    this.historyBackfillActionLabel = this.isSleepBackfillSubmitting()
      ? 'Starting import...'
      : this.sleepSyncStatus() === 'loading'
        ? 'Checking import status...'
        : this.sleepSyncStatus() === 'error'
          ? 'Import status unavailable'
      : this.checksHealthBackfillAvailability && healthAvailabilityState === 'loading'
        ? 'Checking Health availability...'
        : this.checksHealthBackfillAvailability && healthAvailabilityState === 'error'
          ? 'Health availability unavailable'
          : `Import ${this.historyBackfillScopeTitle}`;

    const result = this.pendingSleepBackfillResult();

    if (!result) {
      this.historyBackfillResultText = '';

      return;
    }

    const sleepQueued = result.sleepQueued ?? result.queued;
    const healthQueued = result.healthQueued;
    const acceptedScope = this.getCombinedHistoryBackfillScopeTitle();

    if (sleepQueued === 0 && (healthQueued ?? 0) > 0) {
      this.historyBackfillResultText = `Health history import started for ${healthQueued} Health ${healthQueued === 1 ? 'request' : 'requests'}`;

      return;
    }

    this.historyBackfillResultText = typeof healthQueued === 'number' && healthQueued > 0
      ? healthQueued === sleepQueued
        ? `${acceptedScope} import started for ${sleepQueued} date ranges`
        : `${acceptedScope} import started for ${sleepQueued} Sleep date ranges and ${healthQueued} Health requests`
      : `Sleep history import started for ${sleepQueued} date ranges`;
  }

  private getCombinedHistoryBackfillScopeTitle(): string {
    switch (this.serviceName) {
      case ServiceNames.COROSAPI: return 'Sleep & daily Health history';
      case ServiceNames.SuuntoApp: return 'Sleep & 24/7 Health history';
      case ServiceNames.GarminAPI: return 'Sleep & available Health history';
      default: return 'Sleep & Health history';
    }
  }

  get isMissingGarminSleepBackfillPermissions(): boolean {
    return this.serviceName === ServiceNames.GarminAPI
      && GARMIN_SLEEP_BACKFILL_REQUIRED_PERMISSIONS.some(permission => this.missingPermissions.includes(permission));
  }

  get sleepBackfillNextAllowedAtMs(): number | null {
    const candidates = [this.sleepState.nextAllowedAtMs, this.pendingSleepBackfillResult()?.nextAllowedAtMs,
      this.sleepBackfillSyncState()?.nextBackfillAllowedAtMs]
      .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));

    return candidates.length ? Math.max(...candidates) : null;
  }

  get isSleepBackfillCooldownActive(): boolean {
    const nextAllowedAtMs = this.sleepBackfillNextAllowedAtMs;

    return nextAllowedAtMs !== null && nextAllowedAtMs > Date.now();
  }

  get canSubmitSleepBackfill(): boolean {
    const healthAvailabilityResolved = !this.checksHealthBackfillAvailability
      || this.healthAvailabilityState() === 'available'
      || this.healthAvailabilityState() === 'unavailable';

    return this.isSleepBackfillVisible
      && !!this.currentUserID
      && this.sleepSyncStatus() === 'ready'
      && !this.isSubmitting
      && !this.isLoadingParent
      && !this.isSleepBackfillSubmitting()
      && !this.isSleepBackfillCooldownActive
      && !this.isMissingGarminSleepBackfillPermissions
      && (!this.supportsSleepHistoryDates || !!this.sleepHistoryDateRange)
      && healthAvailabilityResolved;
  }

  async onSleepBackfill(event: Event) {
    event.preventDefault();
    event.stopPropagation();

    if (this.isDestroyed || !this.formGroup) return;
    this.processChanges();
    const provider = this.sleepBackfillProvider;

    if (!this.currentUserID || !provider || !this.canSubmitSleepBackfill) {
      return;
    }

    const range = this.sleepHistoryDateRange;

    if (this.supportsSleepHistoryDates && !range) return;

    const historyName = this.historyBackfillScopeTitle;
    const userID = this.currentUserID;
    const serviceName = this.serviceName;
    const generation = this.contextGeneration;
    const key = this.importState.key(userID, serviceName, 'sleep');

    const operation = this.importState.begin(key, range ? {
      startDate: new Date(range.startDate), endDate: new Date(range.endDate),
    } : undefined);

    if (!operation) return;
    this.hapticsService.selection();
    this.updateHistoryBackfillPresentation();
    this.changeDetectorRef.detectChanges();

    try {
      this.analyticsService.logEvent('backfilled_sleep_history', {
        method: this.serviceName,
        source: 'history_import',
      });
    } catch (e) {
      this.logger.error(e);
    }

    try {
      const result = provider === SLEEP_PROVIDERS.GarminAPI
        ? await this.userService.backfillGarminHealthForCurrentUser(userID, range ?? undefined)
        : provider === SLEEP_PROVIDERS.COROSAPI
          ? await this.userService.backfillCorosSleepForCurrentUser(userID)
          : await this.userService.backfillSuuntoSleepForCurrentUser(userID, range ?? undefined);

      this.importState.finish(key, operation, { status: 'success', result, nextAllowedAtMs: result.nextAllowedAtMs });

      if (!this.isCurrentView(userID, serviceName, generation)) return;
      this.updateHistoryBackfillPresentation();

      const startedHistoryName = typeof result.healthQueued === 'number'
        ? (result.healthQueued > 0 ? this.getCombinedHistoryBackfillScopeTitle() : 'Sleep history')
        : historyName;

      const sleepQueued = result.sleepQueued ?? result.queued;

      const confirmation = sleepQueued === 0 && (result.healthQueued ?? 0) > 0
        ? this.historyBackfillResultText : `${startedHistoryName} import started for ${sleepQueued} date ranges`;

      this.snackBar.open(`${this.sleepBackfillProviderLabel} ${confirmation}.`, undefined, {
        duration: 3000,
      });
      this.hapticsService.success();
    } catch (e: any) {
      if (this.isCancelledHistoryRequest(e)) {
        this.importState.finish(key, operation, { status: 'idle' });

        return;
      }

      const nextAllowedAtMs = historyImportCooldownAt(e, 'sleep');

      if (nextAllowedAtMs !== null) {
        this.importState.finish(key, operation, { status: 'cooldown', nextAllowedAtMs });

        if (this.isCurrentView(userID, serviceName, generation)) {
          this.snackBar.open(`Next ${historyName} import available ${new Date(nextAllowedAtMs).toLocaleString()}.`, undefined, { duration: 4000 });
        }

        return;
      }

      this.importState.finish(key, operation, { status: 'error' });
      this.logger.error(e);

      if (!this.isCurrentView(userID, serviceName, generation)) return;
      this.snackBar.open(`Could not start the ${historyName} import: ${e.message}`, undefined, {
        duration: 3000,
      });
      this.hapticsService.error();
    } finally {
      if (this.isCurrentView(userID, serviceName, generation)) {
        this.updateHistoryBackfillPresentation();
        this.changeDetectorRef.detectChanges();
      }
    }
  }

  private isCancelledHistoryRequest(error: unknown): boolean {
    const candidate = error as { code?: unknown; message?: unknown } | null;

    return candidate?.code === undefined
      && candidate?.message === 'Operation cancelled because its account or view changed.';
  }

  private syncSleepBackfillStateSubscription(retainKnownState = false): void {
    const provider = this.sleepBackfillProvider;

    const key = provider && this.currentUserID
      ? `${this.currentUserID}:${provider}`
      : null;

    if (this.sleepSyncStateKey === key) {
      return;
    }

    this.sleepSyncStateSubscription?.unsubscribe();
    this.sleepSyncStateSubscription = null;
    this.sleepSyncStateKey = key;

    if (!retainKnownState) this.sleepBackfillSyncState.set(null);
    this.sleepSyncStatus.set(key ? 'loading' : 'idle');
    this.updateHistoryBackfillPresentation();

    if (!key || !this.currentUserID || !provider) {
      return;
    }

    // The admission timeout must not keep Angular unstable while the server read is pending.
    this.sleepSyncStateSubscription = this.ngZone.runOutsideAngular(() => this.sleepService
      .watchSyncState(this.currentUserID, provider, { waitForServer: true })
      .pipe(timeout({ first: SLEEP_SYNC_INITIAL_READ_TIMEOUT_MS }))
      .subscribe({
        next: (state) => {
          if (this.isDestroyed || this.sleepSyncStateKey !== key) return;
          this.sleepBackfillSyncState.set(state);
          this.sleepSyncStatus.set('ready');
          this.updateHistoryBackfillPresentation();
          this.scheduleCooldownRefresh();
          this.changeDetectorRef.markForCheck();
        },
        error: (error) => this.ngZone.run(() => {
          if (this.isDestroyed || this.sleepSyncStateKey !== key) return;
          this.logger.error(error);
          this.sleepSyncStatus.set('error');
          this.updateHistoryBackfillPresentation();
          this.changeDetectorRef.markForCheck();
        }),
      }));
  }

  public retrySleepSyncState(): void {
    if (this.isDestroyed || !this.currentUserID || this.sleepSyncStatus() !== 'error') return;
    this.hapticsService.selection();
    this.sleepSyncStateKey = null;
    this.syncSleepBackfillStateSubscription(true);
  }

  private syncHealthAvailability(): void {
    const key = this.checksHealthBackfillAvailability && this.currentUserID
      ? `${this.currentUserID}:${this.serviceName}`
      : null;

    if (this.healthAvailabilityRequestKey === key) {
      return;
    }

    this.healthAvailabilityRequestKey = key;
    const requestGeneration = ++this.healthAvailabilityRequestGeneration;
    this.healthAvailabilityState.set(key ? 'loading' : 'idle');
    this.updateSleepAndHealthBackfillAvailability();

    if (!key) {
      return;
    }

    const availabilityRequest = this.serviceName === ServiceNames.GarminAPI
      ? this.userService.getGarminHealthSyncAvailabilityForCurrentUser(true)
      : this.userService.getSuuntoHealthSyncAvailabilityForCurrentUser(true);

    void availabilityRequest
      .then((available) => {
        if (this.healthAvailabilityRequestGeneration !== requestGeneration
          || this.healthAvailabilityRequestKey !== key) return;
        this.healthAvailabilityState.set(available ? 'available' : 'unavailable');
        this.updateSleepAndHealthBackfillAvailability();
        this.changeDetectorRef.markForCheck();
      })
      .catch((error) => {
        if (this.healthAvailabilityRequestGeneration !== requestGeneration
          || this.healthAvailabilityRequestKey !== key) return;
        this.logger.error(error);
        this.healthAvailabilityState.set('error');
        this.updateSleepAndHealthBackfillAvailability();
        this.changeDetectorRef.markForCheck();
      });
  }

  public retryHealthAvailability(): void {
    if (this.isDestroyed || !this.checksHealthBackfillAvailability
      || !this.currentUserID
      || this.healthAvailabilityState() === 'loading') return;
    this.hapticsService.selection();
    this.healthAvailabilityRequestKey = null;
    this.syncHealthAvailability();
  }

  private updateSleepAndHealthBackfillAvailability(): void {
    this.isSleepAndHealthBackfill = this.serviceName === ServiceNames.COROSAPI
      || (this.checksHealthBackfillAvailability
        && this.healthAvailabilityState() === 'available');
    this.updateHistoryBackfillPresentation();
  }

  private coerceUserID(user: User | null | undefined): string | null {
    const uid = `${(user as { uid?: unknown } | null | undefined)?.uid || ''}`.trim();

    return uid || null;
  }
}
