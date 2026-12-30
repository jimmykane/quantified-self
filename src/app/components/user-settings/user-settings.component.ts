import { Component, DestroyRef, DOCUMENT, Injector, Input, OnChanges, OnDestroy, OnInit, afterNextRender, inject, signal, viewChild } from '@angular/core';
import { Clipboard } from '@angular/cdk/clipboard';
import { ActivatedRoute, Router } from '@angular/router';
import { Subscription } from 'rxjs';
import equal from 'fast-deep-equal';
import { AppWindowService } from '../../services/app.window.service';
import { AppChartSettingsInterface, AppUserInterface, AppUserSettingsInterface } from '../../models/app-user.interface';
import { AppAuthService } from '../../authentication/app.auth.service';
import { AppUserService } from '../../services/app.user.service';
import { AppUserUtilities } from '../../utils/app.user.utilities';
import {
  EVENT_LINE_CONTINUITY_OPTIONS,
  MAX_EVENT_LINE_GAP_SECONDS,
  EventLineContinuitySettings,
  equalEventLineContinuity,
  isValidEventLineGapSeconds,
  resolveEventLineContinuity,
} from '../../helpers/event-chart-line-continuity.helper';

import { MatDialog } from '@angular/material/dialog';
import type { PushNotificationSettingsComponent } from '../push-notification-settings/push-notification-settings.component';
import { DeleteAccountDialogComponent } from '../delete-account-dialog/delete-account-dialog.component';
import { MatSnackBar } from '@angular/material/snack-bar';
import { AbstractControl, UntypedFormControl, UntypedFormGroup, ValidationErrors, ValidatorFn, Validators } from '@angular/forms';
import { LoggerService } from '../../services/logger.service';
import { User } from '@sports-alliance/sports-lib';
import {
  ChartCursorBehaviours,
  XAxisTypes,
} from '@sports-alliance/sports-lib';
import { AppThemes } from '@sports-alliance/sports-lib';
import {
  DistanceUnits,
  PaceUnits,
  SpeedUnits,
  SwimPaceUnits,
  VerticalSpeedUnits,
  WeightUnits,
  ElevationUnits,
} from '@sports-alliance/sports-lib';
import { ACTIVITIES_EXCLUDED_FROM_ASCENT, ACTIVITIES_EXCLUDED_FROM_DESCENT } from '@sports-alliance/sports-lib';
import { LapTypesHelper } from '@sports-alliance/sports-lib';
import { AppAnalyticsService } from '../../services/app.analytics.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import type { ActivityTypes } from '@sports-alliance/sports-lib';
import { isSameActivityTypeSelection, normalizeActivityTypeSelection } from '../../helpers/activity-type-family-filter.helper';
import { MapTypes } from '@sports-alliance/sports-lib';
import { AppThemePreference, isAppThemePreference, SYSTEM_THEME_PREFERENCE } from '../../models/app-theme-preference.type';
import {
  buildUnitSettingsForUnitSetupPreset,
  resolveUnitSetupPreset,
  UNIT_SETUP_PRESET_OPTIONS,
  UnitSetupPreset,
} from '../../helpers/unit-setup-preset.helper';
import {
  getAppAdvancedChartDataTypes,
  getChartMetricPickerLabel,
  getAppBasicChartDataTypes,
  getAppCanonicalChartDataTypes,
} from '../../helpers/app-chart-data-types.helper';
import { AppLocaleService } from '../../services/app.locale.service';
import { AppThemeService } from '../../services/app.theme.service';
import { RouteProgressService } from '../../services/route-progress.service';
import {
  APP_FORMAT_LOCALE_OPTIONS,
  buildAppFormatLocalePreview,
  normalizeAppFormatLocalePreference,
} from '../../shared/adapters/app-locale';

type SettingsSectionId = 'notifications' | 'workout-power' | 'training' | 'privacy' | 'dashboard' | 'map' | 'charts' | 'units' | 'account' | 'data-management';

interface SettingsSectionOption {
  id: Exclude<SettingsSectionId, 'account'>;
  label: string;
  description: string;
  icon: string;
}

@Component({
  selector: 'app-user-settings',
  templateUrl: './user-settings.component.html',
  styleUrls: ['./user-settings.component.scss'],
  standalone: false
})
export class UserSettingsComponent implements OnChanges, OnDestroy, OnInit {
  public readonly getChartMetricPickerLabel = getChartMetricPickerLabel;

  public mandatoryAscentExclusions = ACTIVITIES_EXCLUDED_FROM_ASCENT;
  public mandatoryDescentExclusions = ACTIVITIES_EXCLUDED_FROM_DESCENT;

  @Input() user: AppUserInterface;
  public isSaving = false;
  public isSavingTheme = false;
  public themeSaved = false;
  public themeSaveError = false;
  private lastDistinctLinePatternsValue = false;
  private lastLineContinuity = resolveEventLineContinuity(undefined);
  public readonly lineContinuityOptions = EVENT_LINE_CONTINUITY_OPTIONS;
  public readonly maxLineGapSeconds = MAX_EVENT_LINE_GAP_SECONDS;
  public isDeleting = false;
  public consentToDelete: boolean;
  public errorDeleting;
  public errorSaving: string | null = null;
  public readonly saveNotice = signal<string | null>(null);
  private saveNoticeTimer?: ReturnType<typeof setTimeout>;
  public activeSection: SettingsSectionId | null = null;
  public readonly customUnitsExpanded = signal(false);
  public readonly notificationPanel = viewChild<PushNotificationSettingsComponent>('notificationPanel');
  public readonly sectionSummaries = signal<Partial<Record<SettingsSectionId, string>>>({});
  public readonly sectionOrder: SettingsSectionId[] = [
    'account',
    'units',
    'dashboard',
    'training',
    'workout-power',
    'charts',
    'map',
    'notifications',
    'privacy',
    'data-management',
  ];
  public readonly settingsSectionOptions: SettingsSectionOption[] = [
    {
      id: 'units',
      label: 'Units & formatting',
      description: 'Measurement units, regional format, and week start',
      icon: 'straighten',
    },
    {
      id: 'dashboard',
      label: 'Dashboard',
      description: 'Summary and table behavior',
      icon: 'dashboard_customize',
    },
    {
      id: 'training',
      label: 'Training load',
      description: 'Sport preferences for fitness and fatigue',
      icon: 'monitor_heart',
    },
    { id: 'workout-power', label: 'Workout power', description: 'Reference power for generated workouts', icon: 'bolt' },
    {
      id: 'charts',
      label: 'Charts',
      description: 'Metrics and chart defaults',
      icon: 'monitoring',
    },
    {
      id: 'map',
      label: 'Maps',
      description: 'Route rendering defaults',
      icon: 'map',
    },
    { id: 'notifications', label: 'Notifications', description: 'Categories, devices and test notifications', icon: 'notifications' },
    {
      id: 'privacy',
      label: 'Privacy & emails',
      description: 'Usage analytics and marketing emails',
      icon: 'privacy_tip',
    },
    {
      id: 'data-management',
      label: 'Data management',
      description: 'Delete your account and associated data',
      icon: 'storage',
    },
  ];
  public readonly settingsGroups = [
    { id: 'preferences', label: 'Preferences', sections: this.settingsSectionOptions.slice(0, 6) },
    { id: 'privacy-account', label: 'Privacy & data', sections: this.settingsSectionOptions.slice(6) },
  ];
  public readonly brandTextMaxLength = 60;

  public xAxisTypes = XAxisTypes;



  public dataGroups = [
    {
      name: 'Basic Data',
      data: getAppBasicChartDataTypes()
    },
    {
      name: 'Advanced Data',
      data: getAppAdvancedChartDataTypes()
    },
  ];

  public readonly appThemeOptions: Array<{ label: string; value: AppThemePreference }> = [
    { label: 'System', value: SYSTEM_THEME_PREFERENCE },
    { label: 'Light', value: AppThemes.Normal },
    { label: 'Dark', value: AppThemes.Dark },
  ];
  public lapTypes = LapTypesHelper.getLapTypesAsUniqueArray();

  public eventsPerPage = [10, 25, 50, 100, 250, 500, 1000, 2500, 5000];

  public mapTypes = MapTypes;

  public speedUnits = SpeedUnits;
  public readonly distanceUnitOptions: Array<{ label: string; value: DistanceUnits }> = [
    { label: 'Kilometers', value: DistanceUnits.Kilometers },
    { label: 'Miles', value: DistanceUnits.Miles },
  ];
  public readonly elevationUnitOptions = [
    { label: 'Metres (m)', value: ElevationUnits.Meters },
    { label: 'Feet (ft)', value: ElevationUnits.Feet },
  ];
  public readonly weightUnitOptions: Array<{ label: string; value: WeightUnits }> = [
    { label: 'Kilograms (kg)', value: WeightUnits.Kilograms },
    { label: 'Pounds (lb)', value: WeightUnits.Pounds },
  ];
  public readonly unitPresetOptions = UNIT_SETUP_PRESET_OPTIONS;
  public readonly formatLocaleOptions = APP_FORMAT_LOCALE_OPTIONS.map(option => ({
    ...option,
    preview: buildAppFormatLocalePreview(option.value),
  }));
  public selectedUnitPreset: UnitSetupPreset | null = null;
  public verticalSpeedUnits = VerticalSpeedUnits;
  public paceUnits = PaceUnits;
  public swimPaceUnits = SwimPaceUnits;
  public userSettingsFormGroup: UntypedFormGroup;

  private analyticsService = inject(AppAnalyticsService);
  private clipboard = inject(Clipboard);
  private hapticsService = inject(AppHapticsService);
  private readonly localeService = inject(AppLocaleService);
  private readonly themeService = inject(AppThemeService);
  private readonly routeProgress = inject(RouteProgressService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  public readonly themePreference = this.themeService.themePreference;
  private themeSaveId = 0;
  private localeReloadPending = false;

  public get selectedFormatLocaleLabel(): string {
    const selected = normalizeAppFormatLocalePreference(
      this.userSettingsFormGroup?.get('formatLocale')?.value,
    );
    return this.formatLocaleOptions.find(option => option.value === selected)?.label
      ?? this.formatLocaleOptions[0].label;
  }



  public isAdminUser = false;
  private initializedUserUID: string | null = null;
  private routeSubscription?: Subscription;
  private formSubscription?: Subscription;
  private readonly controlLabels: Record<string, string> = {
    displayName: 'Name',
    formatLocale: 'Regional formatting',
    dataTypesToUse: 'Default chart metrics',
    xAxisType: 'Data Scaling (X-Axis)',
    chartStrokeWidth: 'Line Width',
    chartFillOpacity: 'Fill Intensity',
    eventLineContinuityMode: 'Line continuity',
    eventLineGapSeconds: 'Maximum gap between readings',
    startOfTheWeek: 'Start of the Week',
    distanceUnitsToUse: 'Distance Units',
    weightUnitsToUse: 'Weight Units',
    elevationUnitsToUse: 'Elevation Units',
    speedUnitsToUse: 'Preferred Speed Units',
    paceUnitsToUse: 'Preferred Pace Units',
    swimPaceUnitsToUse: 'Swim Pace Preference',
    verticalSpeedUnitsToUse: 'Vertical Speed Preference',
    mapType: 'Map Layer (Default)',
    eventsPerPage: 'Activities per Page',
  };

  get isProUser(): boolean {
    return AppUserUtilities.isProUser(this.user, this.isAdminUser);
  }

  get canEditBrandText(): boolean {
    return AppUserUtilities.hasPaidAccessUser(this.user, this.isAdminUser);
  }

  get userAvatarUrl(): string {
    if (this.user?.photoURL) {
      return this.user.photoURL;
    }
    const name = this.user?.displayName || 'Guest';
    return `https://ui-avatars.com/api/?name=${encodeURIComponent(name)}&background=random`;
  }

  constructor(private authService: AppAuthService,
    private route: ActivatedRoute,
    private userService: AppUserService,
    private router: Router,
    private snackBar: MatSnackBar,
    private windowService: AppWindowService,
    private dialog: MatDialog,
    private logger: LoggerService) {
  }

  ngOnInit(): void {
    this.applyRouteSectionParam();
    this.routeSubscription = this.route.queryParamMap.subscribe(params => {
      this.applySectionParam(params.get('section'));
    });
  }

  ngOnDestroy(): void {
    this.routeSubscription?.unsubscribe();
    this.formSubscription?.unsubscribe();
    this.clearSaveNotice();
  }



  ngOnChanges(): void {
    if (!this.user) {
      return;
    }

    if (this.user) {
      void this.userService.isAdmin()
        .then(isAdmin => {
          this.isAdminUser = isAdmin;
          this.syncBrandTextControlState();
          this.refreshSectionSummaries();
        })
        .catch((error) => {
          this.isAdminUser = false;
          this.syncBrandTextControlState();
          this.refreshSectionSummaries();
          this.logger.error('[UserSettingsComponent] Failed to resolve admin status', error);
        });
    }

    const settings = AppUserUtilities.fillMissingAppSettings(this.user as unknown as User);
    const chartSettings = settings.chartSettings as unknown as AppChartSettingsInterface;
    const savedLinePatterns = chartSettings.useDistinctComparisonLinePatterns === true;
    const savedLineContinuity = resolveEventLineContinuity(chartSettings.eventLineContinuity);

    // Initialize the user settings and get the enabled ones
    const dataTypesToUse = Object.keys(settings.chartSettings.dataTypeSettings).filter((dataTypeSettingKey) =>
      settings.chartSettings.dataTypeSettings[dataTypeSettingKey].enabled === true
    );

    const savedForm = new UntypedFormGroup({
      displayName: new UntypedFormControl(this.user.displayName, []),
      dataTypesToUse: new UntypedFormControl(dataTypesToUse, [
        Validators.required,
      ]),
      formatLocale: new UntypedFormControl(
        normalizeAppFormatLocalePreference(settings.appSettings.formatLocale),
        [Validators.required],
      ),
      acceptedTrackingPolicy: new UntypedFormControl(this.user.acceptedTrackingPolicy === true, []),
      acceptedMarketingPolicy: new UntypedFormControl(this.user.acceptedMarketingPolicy === true, []),
      brandText: new UntypedFormControl(
        {
          value: (this.user as any).brandText || '',
          disabled: !this.canEditBrandText,
        },
        [this.maxTrimmedLength(this.brandTextMaxLength)]
      ),
      chartDownSamplingLevel: new UntypedFormControl(settings.chartSettings.downSamplingLevel, [
        Validators.required,
      ]),
      chartStrokeWidth: new UntypedFormControl(settings.chartSettings.strokeWidth, [
        Validators.required,
      ]),
      chartGainAndLossThreshold: new UntypedFormControl(settings.chartSettings.gainAndLossThreshold, [
        Validators.required,
      ]),
      chartStrokeOpacity: new UntypedFormControl(settings.chartSettings.strokeOpacity, [
        Validators.required,
      ]),
      chartFillOpacity: new UntypedFormControl(AppUserUtilities.getResolvedChartFillOpacity(chartSettings), [
        Validators.required,
      ]),
      chartLapTypes: new UntypedFormControl(settings.chartSettings.lapTypes, []),
      showChartLaps: new UntypedFormControl(settings.chartSettings.showLaps, []),
      showChartSwimLengths: new UntypedFormControl(chartSettings.showSwimLengths !== false, []),
      showChartGrid: new UntypedFormControl(settings.chartSettings.showGrid, []),
      xAxisType: new UntypedFormControl(settings.chartSettings.xAxisType, [
        Validators.required,
      ]),
      useAnimations: new UntypedFormControl(settings.chartSettings.useAnimations, []),
      useDistinctComparisonLinePatterns: new UntypedFormControl(savedLinePatterns, []),
      eventLineContinuityMode: new UntypedFormControl(savedLineContinuity.mode, [
        control => EVENT_LINE_CONTINUITY_OPTIONS.some(option => option.value === control.value) ? null : { mode: true },
      ]),
      eventLineGapSeconds: new UntypedFormControl(savedLineContinuity.maxGapSeconds, [
        control => control.parent?.get('eventLineContinuityMode')?.value !== 'custom'
          || isValidEventLineGapSeconds(control.value) ? null : { gapSeconds: true },
      ]),
      chartHideAllSeriesOnInit: new UntypedFormControl(settings.chartSettings.hideAllSeriesOnInit, []),
      showAllData: new UntypedFormControl(settings.chartSettings.showAllData, []),
      chartDisableGrouping: new UntypedFormControl(settings.chartSettings.disableGrouping, []),
      removeAscentForActivitiesSummaries: new UntypedFormControl([...new Set([...(settings.summariesSettings?.removeAscentForEventTypes || []), ...this.mandatoryAscentExclusions])], []),
      removeDescentForActivitiesSummaries: new UntypedFormControl([...new Set([...((settings.summariesSettings as any)?.removeDescentForEventTypes || []), ...this.mandatoryDescentExclusions])], []),
      chartCursorBehaviour: new UntypedFormControl(settings.chartSettings.chartCursorBehaviour === ChartCursorBehaviours.SelectX, []),
      startOfTheWeek: new UntypedFormControl(settings.unitSettings.startOfTheWeek, [
        Validators.required,
      ]),
      distanceUnitsToUse: new UntypedFormControl(settings.unitSettings.distanceUnits, [
        Validators.required,
      ]),
      elevationUnitsToUse: new UntypedFormControl(settings.unitSettings.elevationUnits, [Validators.required]),
      weightUnitsToUse: new UntypedFormControl(settings.unitSettings.weightUnits, [
        Validators.required,
      ]),
      speedUnitsToUse: new UntypedFormControl(settings.unitSettings.speedUnits, [
        Validators.required,
      ]),
      paceUnitsToUse: new UntypedFormControl(settings.unitSettings.paceUnits, [
        Validators.required,
      ]),
      swimPaceUnitsToUse: new UntypedFormControl(settings.unitSettings.swimPaceUnits, [
        Validators.required,
      ]),
      verticalSpeedUnitsToUse: new UntypedFormControl(settings.unitSettings.verticalSpeedUnits, [
        Validators.required,
      ]),
      mapType: new UntypedFormControl(settings.mapSettings.mapType, []),
      mapStrokeWidth: new UntypedFormControl(settings.mapSettings.strokeWidth, []),
      showMapLaps: new UntypedFormControl(settings.mapSettings.showLaps, []),
      showMapArrows: new UntypedFormControl(settings.mapSettings.showArrows, []),
      mapLapTypes: new UntypedFormControl(settings.mapSettings.lapTypes, []),
      eventsPerPage: new UntypedFormControl(settings.dashboardSettings.tableSettings.eventsPerPage, [
        Validators.required,
      ]),
    });

    const draft = this.userSettingsFormGroup;
    if (draft?.dirty && this.initializedUserUID === this.user.uid) {
      // Refresh untouched fields from the account while keeping explicit local edits.
      const savedValues = savedForm.getRawValue();
      const continuityEdited = draft.get('eventLineContinuityMode').dirty || draft.get('eventLineGapSeconds').dirty;
      if (continuityEdited) {
        delete savedValues.eventLineContinuityMode;
        delete savedValues.eventLineGapSeconds;
      }
      draft.patchValue(Object.fromEntries(Object.entries(savedValues)
        .filter(([name]) => draft.get(name).pristine)), { emitEvent: false });
      draft.get('eventLineGapSeconds').updateValueAndValidity({ emitEvent: false });
    } else {
      this.formSubscription?.unsubscribe();
      if (this.initializedUserUID !== this.user.uid) {
        this.localeReloadPending = false;
        this.themeSaved = false;
        this.themeSaveError = false;
        this.clearSaveNotice();
      }
      this.userSettingsFormGroup = savedForm;
      this.initializedUserUID = this.user.uid;
      this.formSubscription = savedForm.valueChanges.subscribe(() => {
        savedForm.get('eventLineGapSeconds').updateValueAndValidity({ emitEvent: false });
        if (!this.isSaving) {
          this.errorSaving = null;
          this.clearSaveNotice();
        }
        this.refreshSectionSummaries();
      });
    }

    const form = this.userSettingsFormGroup;
    this.lastDistinctLinePatternsValue = form.get('useDistinctComparisonLinePatterns').value === true;
    this.lastLineContinuity = resolveEventLineContinuity({
      mode: form.get('eventLineContinuityMode').value,
      maxGapSeconds: form.get('eventLineGapSeconds').value,
    });
    this.syncBrandTextControlState();
    this.refreshSectionSummaries();
  }

  hasError(field?: string) {
    if (!field) {
      return !this.userSettingsFormGroup.valid;
    }
    return !(this.userSettingsFormGroup.get(field).valid && this.userSettingsFormGroup.get(field).touched);
  }

  get invalidControlDiagnostics(): Array<{ control: string; label: string; errors: string[] }> {
    if (!this.userSettingsFormGroup) {
      return [];
    }

    return Object.entries(this.userSettingsFormGroup.controls)
      .filter(([, control]) => control.invalid)
      .map(([controlName, control]) => ({
        control: controlName,
        label: this.controlLabels[controlName] || controlName,
        errors: Object.keys(control.errors || {}),
      }));
  }

  get shouldShowValidationDebug(): boolean {
    return !!this.userSettingsFormGroup && this.userSettingsFormGroup.invalid;
  }

  isMandatoryExclusion(type: any): boolean {
    return this.mandatoryAscentExclusions.indexOf(type) >= 0;
  }

  isMandatoryDescentExclusion(type: any): boolean {
    return this.mandatoryDescentExclusions.indexOf(type) >= 0;
  }

  async toggleSettingsSection(section: SettingsSectionId): Promise<void> {
    await this.selectSettingsSection(section === this.activeSection ? null : section);
  }

  async selectSettingsSection(section: SettingsSectionId | null): Promise<void> {
    if (section === this.activeSection || this.isDeleting) return;

    this.openSection(section);
    this.hapticsService.selection();

    await this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { section },
      queryParamsHandling: 'merge',
    });
  }

  copyUserId(): void {
    const userId = `${this.user?.uid || ''}`.trim();
    if (!userId) {
      return;
    }

    if (this.clipboard.copy(userId)) {
      this.snackBar.open('User ID copied.', undefined, { duration: 2000 });
      this.hapticsService.success();
      return;
    }

    this.snackBar.open('Could not copy the user ID. Please copy it manually.', undefined, { duration: 4000 });
    this.hapticsService.error();
  }

  onUnitPresetChange(preset: UnitSetupPreset): void {
    if (this.isDeleting || preset === this.selectedUnitPreset) return;
    this.selectedUnitPreset = preset;
    const presetSettings = buildUnitSettingsForUnitSetupPreset(preset);

    const presetValues = {
      distanceUnitsToUse: presetSettings.distanceUnits,
      elevationUnitsToUse: presetSettings.elevationUnits,
      speedUnitsToUse: presetSettings.speedUnits,
      paceUnitsToUse: presetSettings.paceUnits,
      swimPaceUnitsToUse: presetSettings.swimPaceUnits,
      verticalSpeedUnitsToUse: presetSettings.verticalSpeedUnits,
    };
    for (const name of Object.keys(presetValues)) this.userSettingsFormGroup.get(name).markAsDirty();
    this.userSettingsFormGroup.patchValue(presetValues);
    this.hapticsService.selection();
  }

  toggleCustomUnits(): void {
    if (this.isDeleting) return;
    this.customUnitsExpanded.update(expanded => !expanded);
    this.hapticsService.selection();
  }

  changeElevationExclusions(metric: 'ascent' | 'descent', values: readonly ActivityTypes[]): void {
    if (this.isDeleting) return;
    const mandatory = metric === 'ascent' ? this.mandatoryAscentExclusions : this.mandatoryDescentExclusions;
    const control = this.userSettingsFormGroup.get(metric === 'ascent'
      ? 'removeAscentForActivitiesSummaries' : 'removeDescentForActivitiesSummaries');
    const next = normalizeActivityTypeSelection([...values, ...mandatory]);
    if (isSameActivityTypeSelection(normalizeActivityTypeSelection(control.value || []), next)) return;
    control.setValue(next);
    control.markAsDirty();
    // The sport picker owns selection feedback; persistence remains in Save changes.
  }

  onPreferenceChange(): void {
    if (this.isDeleting) return;
    this.hapticsService.selection();
  }

  onDistinctLinePatternsChange(enabled: boolean): void {
    if (this.isDeleting || enabled === this.lastDistinctLinePatternsValue) {
      return;
    }
    this.lastDistinctLinePatternsValue = enabled;
    this.hapticsService.selection();
  }

  onLineContinuityChange(): void {
    if (this.isDeleting) return;
    const mode = this.userSettingsFormGroup.get('eventLineContinuityMode').value;
    const limitControl = this.userSettingsFormGroup.get('eventLineGapSeconds');
    // A hidden invalid custom limit must not block saving another mode.
    if (mode !== 'custom' && !isValidEventLineGapSeconds(limitControl.value)) {
      limitControl.setValue(this.lastLineContinuity.maxGapSeconds);
    }
    const settings = { mode, maxGapSeconds: limitControl.value } as EventLineContinuitySettings;
    if (!isValidEventLineGapSeconds(settings.maxGapSeconds) || equalEventLineContinuity(settings, this.lastLineContinuity)) return;
    this.lastLineContinuity = settings;
    this.hapticsService.selection();
  }

  onPrivacyPreferenceChange(): void {
    if (this.isDeleting) return;
    this.hapticsService.selection();
  }

  onFormatLocaleChange(): void {
    this.hapticsService.selection();
  }

  onWeightUnitChange(): void {
    this.hapticsService.selection();
  }

  async onThemeChange(preference: unknown): Promise<void> {
    if (this.isDeleting || !isAppThemePreference(preference) || preference === this.themePreference()) return;
    const userId = this.user.uid;
    const requestId = ++this.themeSaveId;
    const finishProgress = this.releaseOnDestroy(this.routeProgress.beginSettingsSave());
    this.themeSaveError = false;
    this.themeSaved = false;
    this.isSavingTheme = true;
    this.hapticsService.selection();

    try {
      await this.themeService.setPreferredTheme(preference);
      if (this.isCurrentThemeSave(userId, requestId)) {
        this.themeSaved = true;
        this.hapticsService.success();
      }
    } catch (error) {
      this.logger.error('[UserSettingsComponent] Theme save failed.', error);
      if (this.isCurrentThemeSave(userId, requestId)) {
        this.themeSaveError = true;
        this.hapticsService.error();
      }
    } finally {
      finishProgress();
      if (requestId === this.themeSaveId) {
        this.isSavingTheme = false;
        this.reloadLocaleWhenReady();
      }
    }
  }

  private isCurrentThemeSave(userId: string, requestId: number): boolean {
    return !this.destroyRef.destroyed && this.user?.uid === userId && requestId === this.themeSaveId;
  }

  private releaseOnDestroy(finish: () => void): () => void {
    const unregister = this.destroyRef.onDestroy(finish);
    return () => {
      finish();
      if (!this.destroyRef.destroyed) unregister();
    };
  }

  private reloadLocaleWhenReady(): void {
    if (this.destroyRef.destroyed || !this.localeReloadPending || this.isSaving || this.isSavingTheme
      || this.isDeleting || this.userSettingsFormGroup.dirty) return;
    this.localeReloadPending = false;
    this.localeService.reload();
  }

  async onSubmit(event) {
    event.preventDefault();
    if (this.isSaving || this.isDeleting || !this.userSettingsFormGroup.dirty) return;
    if (!this.userSettingsFormGroup.valid) {
      const invalidControls = this.invalidControlDiagnostics;
      this.logger.warn('[UserSettingsComponent] Save blocked by invalid form controls', {
        uid: this.user?.uid,
        invalidControls,
      });
      this.validateAllFormFields(this.userSettingsFormGroup);
      return;
    }

    this.isSaving = true;
    this.errorSaving = null;
    this.clearSaveNotice();
    const form = this.userSettingsFormGroup;
    const submitted = Object.values(form.controls)
      .filter(control => control.enabled && control.dirty)
      .map(control => [control, Array.isArray(control.value) ? [...control.value] : control.value] as const);
    const finishProgress = this.releaseOnDestroy(this.routeProgress.beginSettingsSave());
    let resumeLocaleReconciliation: (() => void) | undefined;
    const continuityMode = form.get('eventLineContinuityMode');
    const continuityLimit = form.get('eventLineGapSeconds');
    const tracking = form.get('acceptedTrackingPolicy');
    const marketing = form.get('acceptedMarketingPolicy');
    try {
      const editedValues = (fields: Record<string, string>): Record<string, unknown> => {
        const entries = Object.entries(fields).filter(([, control]) => form.get(control).dirty);
        return Object.fromEntries(entries.map(([field, control]) => [field, form.get(control).value]));
      };

      const chartSettings = editedValues({
        useAnimations: 'useAnimations',
        useDistinctComparisonLinePatterns: 'useDistinctComparisonLinePatterns',
        xAxisType: 'xAxisType',
        showAllData: 'showAllData',
        strokeWidth: 'chartStrokeWidth',
        strokeOpacity: 'chartStrokeOpacity',
        fillOpacity: 'chartFillOpacity',
        lapTypes: 'chartLapTypes',
        showLaps: 'showChartLaps',
        showSwimLengths: 'showChartSwimLengths',
        showGrid: 'showChartGrid',
        disableGrouping: 'chartDisableGrouping',
        hideAllSeriesOnInit: 'chartHideAllSeriesOnInit',
        gainAndLossThreshold: 'chartGainAndLossThreshold',
        downSamplingLevel: 'chartDownSamplingLevel',
      });
      const chartMetrics = form.get('dataTypesToUse');
      if (chartMetrics.dirty) {
        const selected = new Set<string>(chartMetrics.value);
        chartSettings['dataTypeSettings'] = Object.fromEntries(getAppCanonicalChartDataTypes()
          .map(type => [type, { enabled: selected.has(type) }]));
      }
      if (continuityMode.dirty || continuityLimit.dirty) {
        chartSettings['eventLineContinuity'] = resolveEventLineContinuity({
          mode: continuityMode.value, maxGapSeconds: continuityLimit.value,
        });
      }
      const cursor = form.get('chartCursorBehaviour');
      if (cursor.dirty) {
        chartSettings['chartCursorBehaviour'] = cursor.value ? ChartCursorBehaviours.SelectX : ChartCursorBehaviours.ZoomX;
      }
      if ('fillOpacity' in chartSettings) chartSettings['fillOpacityVersion'] = 1;

      const unitSettings = editedValues({
        speedUnits: 'speedUnitsToUse',
        paceUnits: 'paceUnitsToUse',
        swimPaceUnits: 'swimPaceUnitsToUse',
        verticalSpeedUnits: 'verticalSpeedUnitsToUse',
        distanceUnits: 'distanceUnitsToUse',
        weightUnits: 'weightUnitsToUse',
        elevationUnits: 'elevationUnitsToUse',
        startOfTheWeek: 'startOfTheWeek',
      });
      if ('speedUnits' in unitSettings) {
        unitSettings['gradeAdjustedSpeedUnits'] = AppUserUtilities.getGradeAdjustedSpeedUnitsFromSpeedUnits(form.get('speedUnitsToUse').value);
      }
      if ('paceUnits' in unitSettings) {
        unitSettings['gradeAdjustedPaceUnits'] = AppUserUtilities.getGradeAdjustedPaceUnitsFromPaceUnits(form.get('paceUnitsToUse').value);
      }

      const appSettings: Record<string, unknown> = {};
      const locale = form.get('formatLocale');
      const selectedFormatLocale = normalizeAppFormatLocalePreference(locale.value);
      const currentSettings = AppUserUtilities.fillMissingAppSettings(this.user as unknown as User);
      const savesLocale = locale.dirty;
      if (savesLocale) appSettings['formatLocale'] = selectedFormatLocale;
      if (Object.keys(unitSettings).length && this.shouldCompleteUnitSetupFromForm(currentSettings)) {
        appSettings['unitSetupCompleted'] = true;
      }

      const tableSettings = editedValues({ eventsPerPage: 'eventsPerPage' });
      const settings = Object.fromEntries(Object.entries({
        appSettings,
        chartSettings,
        dashboardSettings: Object.keys(tableSettings).length ? { tableSettings } : {},
        mapSettings: editedValues({
          showLaps: 'showMapLaps',
          showArrows: 'showMapArrows',
          lapTypes: 'mapLapTypes',
          mapType: 'mapType',
          strokeWidth: 'mapStrokeWidth',
        }),
        unitSettings,
        summariesSettings: editedValues({
          removeAscentForEventTypes: 'removeAscentForActivitiesSummaries',
          removeDescentForEventTypes: 'removeDescentForActivitiesSummaries',
        }),
      }).filter(([, section]) => Object.keys(section).length));

      const propertiesToUpdate = editedValues({ displayName: 'displayName' });
      if (Object.keys(settings).length) propertiesToUpdate['settings'] = settings;
      if (tracking.dirty) propertiesToUpdate['acceptedTrackingPolicy'] = tracking.value === true;
      if (marketing.dirty) propertiesToUpdate['acceptedMarketingPolicy'] = marketing.value === true;
      const brandText = form.get('brandText');
      if (brandText.dirty && this.canEditBrandText) {
        const text = typeof brandText.value === 'string' ? brandText.value.trim() : '';
        propertiesToUpdate['brandText'] = text || null;
      }

      // Firestore merges the supplied leaves. Omit empty sections so they cannot replace saved maps.
      if (!Object.keys(propertiesToUpdate).length) {
        form.markAsPristine();
        return;
      }
      if (savesLocale) {
        resumeLocaleReconciliation = this.releaseOnDestroy(this.localeService.pauseAccountReconciliation(this.user.uid));
      }
      await this.userService.updateUserProperties(this.user, propertiesToUpdate);
      if (this.destroyRef.destroyed || this.userSettingsFormGroup !== form) return;
      const localeSyncResult = savesLocale
        ? this.localeService.cachePreference(selectedFormatLocale)
        : 'unchanged';
      // Acknowledge the submitted values and retain any newer edits for the next save.
      for (const [control, value] of submitted) {
        if (equal(control.value, value)) {
          control.markAsPristine();
          control.markAsUntouched();
        }
      }
      if (localeSyncResult === 'updated') this.localeReloadPending = true;
      this.analyticsService.logEvent('user_settings_update');

      if (localeSyncResult === 'storage-unavailable') {
        this.localeReloadPending = false;
        this.showSaveNotice('Settings saved, but this browser could not apply the regional format.', 5000);
        this.hapticsService.warning();
        return;
      }

      let notice = form.dirty ? 'Settings saved. New edits still need saving.' : 'Settings saved.';
      if (this.localeReloadPending) {
        notice = form.dirty
          ? 'Settings saved. Save your remaining edits to apply the regional format.'
          : 'Settings saved. Applying regional format…';
      }
      this.showSaveNotice(notice);
      this.hapticsService.success();
    } catch (e) {
      this.logger.error('[UserSettingsComponent] onSubmit FAILED. Error details:', e);
      if (this.destroyRef.destroyed || this.userSettingsFormGroup !== form) return;
      this.errorSaving = 'Changes could not be saved. Try again.';
      this.hapticsService.error();
    } finally {
      this.isSaving = false;
      resumeLocaleReconciliation?.();
      finishProgress();
      this.reloadLocaleWhenReady();
    }
  }

  private showSaveNotice(message: string, duration = 2000): void {
    this.clearSaveNotice();
    this.saveNotice.set(message);
    this.saveNoticeTimer = setTimeout(() => this.clearSaveNotice(), duration);
  }

  private clearSaveNotice(): void {
    clearTimeout(this.saveNoticeTimer);
    this.saveNoticeTimer = undefined;
    this.saveNotice.set(null);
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

  private syncBrandTextControlState(): void {
    const brandTextControl = this.userSettingsFormGroup?.get('brandText');
    if (!brandTextControl) return;

    if (this.canEditBrandText) {
      if (brandTextControl.disabled) {
        brandTextControl.enable({ emitEvent: false });
      }
      return;
    }

    if (brandTextControl.enabled) {
      brandTextControl.disable({ emitEvent: false });
    }
  }

  private applyRouteSectionParam(): void {
    const section = this.route.snapshot.queryParamMap?.get('section')
      || this.route.snapshot.queryParams?.['section'];
    this.applySectionParam(section);
  }

  private applySectionParam(section: unknown): void {
    if (section === 'delete-account') return this.openSection('data-management');

    if (section === 'profile') return this.openSection('account');

    this.openSection(this.isSettingsSection(section) ? section : null);
  }

  private openSection(section: SettingsSectionId | null): void {
    if (section === this.activeSection) return;

    this.activeSection = section;

    if (!section || section === 'account') return;

    // Closing a long section above the new one can move its heading out of view.
    afterNextRender(() => {
      if (this.activeSection !== section) return;

      this.injector.get(DOCUMENT).getElementById(`settings-${section}-title`)?.scrollIntoView?.({ block: 'start' });
    }, { injector: this.injector });
  }

  private isSettingsSection(section: unknown): section is SettingsSectionId {
    return typeof section === 'string' && this.sectionOrder.includes(section as SettingsSectionId);
  }

  private refreshSectionSummaries(): void {
    if (!this.userSettingsFormGroup) return;
    const value = this.userSettingsFormGroup.getRawValue();
    const distance = this.distanceUnitOptions.find(option => option.value === value.distanceUnitsToUse)?.label;
    const elevation = this.elevationUnitOptions.find(option => option.value === value.elevationUnitsToUse)?.label;
    const weight = this.weightUnitOptions.find(option => option.value === value.weightUnitsToUse)?.label;
    const metrics = Array.isArray(value.dataTypesToUse) ? value.dataTypesToUse.length : 0;
    const map = Object.entries(this.mapTypes).find(([, type]) => type === value.mapType)?.[0]?.replace(/([a-z])([A-Z])/g, '$1 $2');
    this.selectedUnitPreset = resolveUnitSetupPreset({
      distanceUnits: value.distanceUnitsToUse,
      elevationUnits: value.elevationUnitsToUse,
      speedUnits: value.speedUnitsToUse,
      paceUnits: value.paceUnitsToUse,
      swimPaceUnits: value.swimPaceUnitsToUse,
      verticalSpeedUnits: value.verticalSpeedUnitsToUse,
    });
    this.sectionSummaries.set({
      units: [distance, elevation, weight, this.selectedFormatLocaleLabel].filter(Boolean).join(' · '),
      dashboard: `${value.eventsPerPage} activities per page`,
      charts: `${metrics} default ${metrics === 1 ? 'metric' : 'metrics'} · ${value.xAxisType} axis`,
      map: [map, value.showMapArrows ? 'Direction arrows on' : 'Direction arrows off'].filter(Boolean).join(' · '),
      privacy: `Analytics ${value.acceptedTrackingPolicy === true ? 'on' : 'off'} · Marketing ${value.acceptedMarketingPolicy === true ? 'on' : 'off'}`,
    });
  }

  private shouldCompleteUnitSetupFromForm(settings: AppUserSettingsInterface): boolean {
    if ((settings.appSettings as any)?.unitSetupCompleted !== false || !this.userSettingsFormGroup) {
      return false;
    }

    const unitSettings = settings.unitSettings;
    return this.userSettingsFormGroup.get('startOfTheWeek')?.value !== unitSettings.startOfTheWeek
      || this.userSettingsFormGroup.get('distanceUnitsToUse')?.value !== unitSettings.distanceUnits
      || this.userSettingsFormGroup.get('elevationUnitsToUse')?.value !== unitSettings.elevationUnits
      || this.userSettingsFormGroup.get('weightUnitsToUse')?.value !== unitSettings.weightUnits
      || !this.areFormArraysEqual(this.userSettingsFormGroup.get('speedUnitsToUse')?.value, unitSettings.speedUnits)
      || !this.areFormArraysEqual(this.userSettingsFormGroup.get('paceUnitsToUse')?.value, unitSettings.paceUnits)
      || !this.areFormArraysEqual(this.userSettingsFormGroup.get('swimPaceUnitsToUse')?.value, unitSettings.swimPaceUnits)
      || !this.areFormArraysEqual(this.userSettingsFormGroup.get('verticalSpeedUnitsToUse')?.value, unitSettings.verticalSpeedUnits);
  }

  private areFormArraysEqual(left: unknown, right: unknown): boolean {
    if (!Array.isArray(left) || !Array.isArray(right)) {
      return false;
    }

    if (left.length !== right.length) {
      return false;
    }

    return left.every((value, index) => value === right[index]);
  }

  private maxTrimmedLength(maxLength: number): ValidatorFn {
    return (control: AbstractControl): ValidationErrors | null => {
      if (typeof control.value !== 'string') {
        return null;
      }
      const trimmedLength = control.value.trim().length;
      if (trimmedLength <= maxLength) {
        return null;
      }
      return {
        maxTrimmedLength: {
          requiredLength: maxLength,
          actualLength: trimmedLength,
        },
      };
    };
  }

  public deleteUser(event: Event) {
    event.preventDefault();
    if (this.isSaving || this.isSavingTheme || this.isDeleting) {
      return;
    }

    // Check if user has an active paid subscription
    const stripeRole = (this.user as any).stripeRole;
    const hasActiveSubscription = stripeRole === 'pro';

    this.hapticsService.selection();
    const dialogRef = this.dialog.open(DeleteAccountDialogComponent, {
      data: {
        displayName: this.user.displayName,
        hasActiveSubscription
      }
    });

    dialogRef.afterClosed().subscribe(async (confirmed: boolean) => {
      if (!confirmed) {
        return;
      }

      this.isDeleting = true;
      try {
        await this.userService.deleteAllUserData(this.user);
        this.analyticsService.logEvent('user_delete', {});
        await this.authService.signOut();
        await this.router.navigate(['/']);
        this.snackBar.open('Account deleted! You are now logged out.', undefined, {
          duration: 5000,
        });
        this.hapticsService.success();
        localStorage.clear();
        this.windowService.windowRef.location.reload();
      } catch (e) {
        this.logger.error(e);
        this.errorDeleting = e;
        this.hapticsService.error();
        this.isDeleting = false;
      }
    });
  }
}
