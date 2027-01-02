import { Component, DestroyRef, DOCUMENT, ElementRef, Injector, Input, OnChanges, OnDestroy, OnInit, TemplateRef, afterNextRender, inject, signal, viewChild } from '@angular/core';
import { Location } from '@angular/common';
import { Clipboard } from '@angular/cdk/clipboard';
import { ActivatedRoute, NavigationExtras, Router } from '@angular/router';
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

import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import type { PushNotificationSettingsComponent } from '../push-notification-settings/push-notification-settings.component';
import { DeleteAccountDialogComponent } from '../delete-account-dialog/delete-account-dialog.component';
import { MatSnackBar } from '@angular/material/snack-bar';
import { AbstractControl, UntypedFormControl, UntypedFormGroup, ValidationErrors, ValidatorFn, Validators } from '@angular/forms';
import { LoggerService } from '../../services/logger.service';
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

type SettingsDrawerSection = 'units' | 'training' | 'workout-power' | 'charts' | 'map' | 'notifications';

type SettingsSaveScope = 'preferences' | 'units' | 'charts' | 'map' | 'privacy' | 'account';

const presetControls = [
  'distanceUnitsToUse', 'elevationUnitsToUse', 'speedUnitsToUse',
  'paceUnitsToUse', 'swimPaceUnitsToUse', 'verticalSpeedUnitsToUse',
];

const independentUnitControls = ['weightUnitsToUse'];
const unitControls = [...presetControls, ...independentUnitControls];

const saveScopeControls: Record<SettingsSaveScope, readonly string[]> = {
  preferences: ['formatLocale', 'startOfTheWeek', 'eventsPerPage'],
  units: unitControls,
  account: ['displayName'],
  privacy: ['acceptedTrackingPolicy', 'acceptedMarketingPolicy'],
  map: ['mapType', 'mapStrokeWidth', 'showMapLaps', 'showMapArrows', 'mapLapTypes'],
  charts: [
    'dataTypesToUse', 'brandText', 'chartDownSamplingLevel', 'chartStrokeWidth', 'chartGainAndLossThreshold',
    'chartStrokeOpacity', 'chartFillOpacity', 'chartLapTypes', 'showChartLaps', 'showChartSwimLengths', 'showChartGrid',
    'xAxisType', 'useAnimations', 'useDistinctComparisonLinePatterns', 'eventLineContinuityMode', 'eventLineGapSeconds',
    'chartHideAllSeriesOnInit', 'showAllData', 'chartDisableGrouping', 'chartCursorBehaviour',
    'removeAscentForActivitiesSummaries', 'removeDescentForActivitiesSummaries',
  ],
};

interface SettingsSaveState {
  dirty: boolean;
  invalid: boolean;
  invalidLabels: string[];
  saving: boolean;
  error: string | null;
  notice: string | null;
}

interface SettingsSectionOption {
  id: SettingsDrawerSection;
  label: string;
  description: string;
  scope?: SettingsSaveScope;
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
  private saveStatusScope: SettingsSaveScope | 'all' | null = null;
  private readonly location = inject(Location);
  public activeSection: SettingsSectionId | null = null;
  public readonly notificationPanel = viewChild<PushNotificationSettingsComponent>('notificationPanel');
  private readonly drawerBody = viewChild<ElementRef<HTMLElement>>('settingsDrawerBody');
  private readonly drawerBack = viewChild('settingsDrawerBack', { read: ElementRef<HTMLButtonElement> });
  private readonly profileEditor = viewChild<TemplateRef<unknown>>('profileEditor');
  private profileDialog: MatDialogRef<unknown> | null = null;
  private panelOpener: HTMLElement | null = null;
  private destroying = false;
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
  public readonly managementSections: SettingsSectionOption[] = [
    {
      id: 'training',
      label: 'Training load',
      description: 'Sport preferences for fitness and fatigue',
    },
    { id: 'workout-power', label: 'Workout power', description: 'Reference power for generated workouts' },
    {
      id: 'charts',
      label: 'Charts & summaries',
      description: 'Chart defaults and activity summaries',
      scope: 'charts',
    },
    {
      id: 'map',
      label: 'Maps',
      description: 'Route rendering defaults',
      scope: 'map',
    },
  ];
  public readonly notificationSection: SettingsSectionOption = {
    id: 'notifications', label: 'Notifications', description: 'Categories, devices and test notifications',
  };
  public readonly settingsSectionOptions: SettingsSectionOption[] = [
    { id: 'units', label: 'Customize units', description: 'Individual measurement units', scope: 'units' },
    ...this.managementSections,
    this.notificationSection,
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
  public readonly pageSizeOptions = this.eventsPerPage.map(value => ({ value: String(value), label: String(value) }));
  public readonly weekOptions = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
    .map((label, value) => ({ label, value: String(value) }));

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
  public readonly inlineUnitPresetOptions = [...UNIT_SETUP_PRESET_OPTIONS, { value: null, label: 'Custom', disabled: true }];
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
  private stagedUnitPreset: { preset: UnitSetupPreset } | null = null;
  private readonly controlLabels = new Map([
    ['displayName', 'Name'],
    ['brandText', 'Watermark Brand Text'],
    ['formatLocale', 'Regional formatting'],
    ['dataTypesToUse', 'Default chart metrics'],
    ['xAxisType', 'Data Scaling (X-Axis)'],
    ['chartStrokeWidth', 'Line Width'],
    ['chartFillOpacity', 'Fill Intensity'],
    ['eventLineContinuityMode', 'Line continuity'],
    ['eventLineGapSeconds', 'Maximum gap between readings'],
    ['startOfTheWeek', 'Start of the Week'],
    ['distanceUnitsToUse', 'Distance Units'],
    ['weightUnitsToUse', 'Weight Units'],
    ['elevationUnitsToUse', 'Elevation Units'],
    ['speedUnitsToUse', 'Preferred Speed Units'],
    ['paceUnitsToUse', 'Preferred Pace Units'],
    ['swimPaceUnitsToUse', 'Swim Pace Preference'],
    ['verticalSpeedUnitsToUse', 'Vertical Speed Preference'],
    ['mapType', 'Map Layer (Default)'],
    ['eventsPerPage', 'Activities per Page'],
  ]);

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
    this.destroying = true;
    this.profileDialog?.close();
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

    const settings = AppUserUtilities.fillMissingAppSettings(this.user);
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
        this.errorSaving = null;
        this.saveStatusScope = null;
        this.clearSaveNotice();
      }

      this.stagedUnitPreset = null;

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
    if (!this.shouldShowValidationDebug) {
      return [];
    }

    return Object.entries(this.userSettingsFormGroup.controls)
      .filter(([, control]) => control.invalid)
      .map(([controlName, control]) => ({
        control: controlName,
        label: this.controlLabels.get(controlName) || controlName,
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

  get drawerSection(): SettingsDrawerSection | null {
    if (this.activeSection === 'dashboard') return 'charts';

    return this.settingsSectionOptions.find(option => option.id === this.activeSection)?.id ?? null;
  }

  get drawerTitle(): string {
    return this.settingsSectionOptions.find(option => option.id === this.drawerSection)?.label || 'Settings';
  }

  get saveStates(): Record<SettingsSaveScope, SettingsSaveState> {
    return {
      preferences: this.saveState('preferences'),
      units: this.saveState('units'),
      charts: this.saveState('charts'),
      map: this.saveState('map'),
      privacy: this.saveState('privacy'),
      account: this.saveState('account'),
    };
  }

  get profileNameControl(): UntypedFormControl {
    const control = this.userSettingsFormGroup.get('displayName');

    if (!(control instanceof UntypedFormControl)) throw new Error('Settings profile name control is missing.');

    return control;
  }

  private saveControlNames(scope: SettingsSaveScope): readonly string[] {
    if (this.stagedUnitPreset) {
      if (scope === 'preferences') return [...saveScopeControls.preferences, ...presetControls];

      if (scope === 'units') return independentUnitControls;
    }

    return saveScopeControls[scope];
  }

  private saveState(scope: SettingsSaveScope): SettingsSaveState {
    const names = this.saveControlNames(scope);
    const controls = names.map(name => this.userSettingsFormGroup.get(name));
    const relevant = this.saveStatusScope === scope || this.saveStatusScope === 'all';

    const invalidLabels = this.invalidControlDiagnostics
      .filter(entry => names.includes(entry.control))
      .map(entry => entry.label);

    return {
      dirty: controls.some(control => control.enabled && control.dirty),
      invalid: invalidLabels.length > 0,
      invalidLabels,
      saving: (relevant || this.saveStatusScope === null) && this.isSaving,
      error: relevant ? this.errorSaving : null,
      notice: relevant ? this.saveNotice() : null,
    };
  }

  async selectSettingsSection(section: SettingsSectionId | null, opener?: EventTarget | null, feedback = true): Promise<void> {
    if (section === this.activeSection || this.isDeleting) return;

    if (opener instanceof HTMLElement && this.settingsSectionOptions.some(option => option.id === section)) {
      this.panelOpener = opener;
    }

    const fromDirectory = !this.activeSection;

    if (feedback) this.hapticsService.selection();

    // Pop the entry created by the directory. A shortcut or deep link has no directory behind it.
    // SAFETY: We write this optional history flag below and only accept the literal true.
    const state = this.location.getState() as { settingsDirectory?: unknown } | null;

    if (section === null && state?.settingsDirectory === true) {
      this.location.back();

      return;
    }

    this.openSection(section);

    const extras: NavigationExtras = {
      relativeTo: this.route,
      queryParams: { section },
      queryParamsHandling: 'merge',
    };

    if (section === null) extras.replaceUrl = true;
    else if (fromDirectory) extras.state = { settingsDirectory: true };

    await this.router.navigate([], extras);
  }

  restoreDirectoryFocus(): void {
    if (this.drawerSection) return;
    const opener = this.panelOpener;
    this.panelOpener = null;

    if (!opener?.isConnected) return;
    const { activeElement, body } = opener.ownerDocument;

    if (activeElement === body || activeElement?.closest('.settings-management-panel')) {
      opener.focus({ preventScroll: true });
    }
  }

  updateInlineNumber(name: 'eventsPerPage' | 'startOfTheWeek', value: string): void {
    const options = name === 'eventsPerPage' ? this.pageSizeOptions : this.weekOptions;
    const control = this.userSettingsFormGroup.get(name);

    if (this.isDeleting || !options.some(option => option.value === value) || control.value === Number(value)) return;
    control.markAsDirty();
    control.setValue(Number(value));
    this.hapticsService.selection();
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

  onUnitPresetChange(preset: UnitSetupPreset | null): void {
    if (this.isDeleting || !preset || preset === this.selectedUnitPreset) return;
    this.stagedUnitPreset = { preset };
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

  onCustomUnitChange(): void {
    if (this.isDeleting) return;
    this.stagedUnitPreset = null;
    this.hapticsService.selection();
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

  async onSubmit(event: Event, scope: SettingsSaveScope | 'all' = 'all') {
    event.preventDefault();
    const form = this.userSettingsFormGroup;
    const names = scope === 'all' ? Object.keys(form.controls) : this.saveControlNames(scope);
    const isEdited = (name: string) => names.includes(name) && form.get(name).dirty;

    if (this.isSaving || this.isDeleting || !form.dirty || (scope !== 'all' && !names.some(isEdited))) return;
    const invalidControls = this.invalidControlDiagnostics.filter(entry => names.includes(entry.control));

    if (invalidControls.length) {
      this.logger.warn('[UserSettingsComponent] Save blocked by invalid form controls', {
        uid: this.user?.uid,
        invalidControls,
      });

      for (const name of names) form.get(name).markAsTouched();

      return;
    }

    this.isSaving = true;
    this.errorSaving = null;
    this.clearSaveNotice();
    this.saveStatusScope = scope;

    const submittedPreset = this.stagedUnitPreset;

    const submitted = names.map(name => ({ name, control: form.get(name) }))
      .filter(({ control }) => control.enabled && control.dirty)
      .map(({ name, control }) => ({ name, control, value: Array.isArray(control.value) ? [...control.value] : control.value }));

    const finishProgress = this.releaseOnDestroy(this.routeProgress.beginSettingsSave());
    let resumeLocaleReconciliation: (() => void) | undefined;
    const continuityMode = form.get('eventLineContinuityMode');
    const continuityLimit = form.get('eventLineGapSeconds');
    const tracking = form.get('acceptedTrackingPolicy');
    const marketing = form.get('acceptedMarketingPolicy');

    try {
      const editedValues = (fields: Record<string, string>): Record<string, unknown> => {
        const entries = Object.entries(fields).filter(([, control]) => isEdited(control));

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

      if (isEdited('dataTypesToUse')) {
        const selected = new Set<string>(chartMetrics.value);
        chartSettings['dataTypeSettings'] = Object.fromEntries(getAppCanonicalChartDataTypes()
          .map(type => [type, { enabled: selected.has(type) }]));
      }

      if (isEdited('eventLineContinuityMode') || isEdited('eventLineGapSeconds')) {
        chartSettings['eventLineContinuity'] = resolveEventLineContinuity({
          mode: continuityMode.value, maxGapSeconds: continuityLimit.value,
        });
      }

      const cursor = form.get('chartCursorBehaviour');

      if (isEdited('chartCursorBehaviour')) {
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

      const currentSettings = AppUserUtilities.fillMissingAppSettings(this.user);
      const completesUnitSetup = this.shouldCompleteUnitSetupFromForm(currentSettings, isEdited);

      if ('speedUnits' in unitSettings) {
        unitSettings['gradeAdjustedSpeedUnits'] = AppUserUtilities.getGradeAdjustedSpeedUnitsFromSpeedUnits(form.get('speedUnitsToUse').value);
      }

      if ('paceUnits' in unitSettings) {
        unitSettings['gradeAdjustedPaceUnits'] = AppUserUtilities.getGradeAdjustedPaceUnitsFromPaceUnits(form.get('paceUnitsToUse').value);
      }

      const appSettings: Record<string, unknown> = {};
      const locale = form.get('formatLocale');
      const selectedFormatLocale = normalizeAppFormatLocalePreference(locale.value);
      const savesLocale = isEdited('formatLocale');

      if (savesLocale) appSettings['formatLocale'] = selectedFormatLocale;

      if (completesUnitSetup) {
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

      if (isEdited('acceptedTrackingPolicy')) propertiesToUpdate['acceptedTrackingPolicy'] = tracking.value === true;

      if (isEdited('acceptedMarketingPolicy')) propertiesToUpdate['acceptedMarketingPolicy'] = marketing.value === true;
      const brandText = form.get('brandText');

      if (isEdited('brandText') && this.canEditBrandText) {
        const text = typeof brandText.value === 'string' ? brandText.value.trim() : '';
        propertiesToUpdate['brandText'] = text || null;
      }

      // Firestore merges the supplied leaves. Omit empty sections so they cannot replace saved maps.
      if (!Object.keys(propertiesToUpdate).length) {
        for (const name of names) form.get(name).markAsPristine();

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
      for (const { name, control, value } of submitted) {
        // A newly selected preset must retain the full bundle for its own save.
        if (this.stagedUnitPreset && this.stagedUnitPreset !== submittedPreset && presetControls.includes(name)) continue;

        if (equal(control.value, value)) {
          control.markAsPristine();
          control.markAsUntouched();
        }
      }

      if (presetControls.every(name => form.get(name).pristine)) this.stagedUnitPreset = null;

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

    const previousDrawer = this.drawerSection;
    this.activeSection = section;

    if (section !== 'account' && this.profileDialog) {
      const profile = this.profileDialog;
      this.profileDialog = null;
      profile.close();
    }

    if (previousDrawer && !this.drawerSection && !this.panelOpener) {
      this.panelOpener = this.injector.get(DOCUMENT).getElementById(`settings-${previousDrawer}-title`);
    }

    if (!section) return;

    afterNextRender(() => {
      if (this.activeSection !== section) return;

      if (section === 'account') {
        this.openProfileDialog();
      } else if (this.drawerSection) {
        const body = this.drawerBody()?.nativeElement;

        if (body) body.scrollTop = 0;
        this.drawerBack()?.nativeElement.focus({ preventScroll: true });
      } else {
        this.injector.get(DOCUMENT).getElementById(`settings-${section}-title`)?.scrollIntoView?.({ block: 'start' });
      }
    }, { injector: this.injector });
  }

  private openProfileDialog(): void {
    const template = this.profileEditor();

    if (!template || this.profileDialog) return;
    const ref = this.dialog.open(template, { width: '420px', maxWidth: 'calc(100vw - 24px)', autoFocus: 'first-tabbable' });
    this.profileDialog = ref;
    ref.afterClosed().subscribe(saved => {
      if (this.destroying || this.profileDialog !== ref) return;
      this.profileDialog = null;
      void this.selectSettingsSection(null, undefined, saved !== true);
    });
  }

  async saveProfile(event: Event): Promise<void> {
    const ref = this.profileDialog;

    await this.onSubmit(event, 'account');

    if (this.profileDialog === ref && !this.errorSaving && !this.profileNameControl.dirty) ref?.close(true);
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

    if (this.stagedUnitPreset && this.stagedUnitPreset.preset !== this.selectedUnitPreset) this.stagedUnitPreset = null;
    this.sectionSummaries.set({
      units: [distance, elevation, weight].filter(Boolean).join(' · '),
      dashboard: `${value.eventsPerPage} activities per page`,
      charts: `${metrics} default ${metrics === 1 ? 'metric' : 'metrics'} · ${value.xAxisType} axis`,
      map: [map, value.showMapArrows ? 'Direction arrows on' : 'Direction arrows off'].filter(Boolean).join(' · '),
      privacy: `Analytics ${value.acceptedTrackingPolicy === true ? 'on' : 'off'} · Marketing ${value.acceptedMarketingPolicy === true ? 'on' : 'off'}`,
    });
  }

  private shouldCompleteUnitSetupFromForm(settings: AppUserSettingsInterface, isEdited: (name: string) => boolean): boolean {
    if (settings.appSettings?.unitSetupCompleted !== false || !this.userSettingsFormGroup) {
      return false;
    }

    const unitSettings = settings.unitSettings;

    const saved: ReadonlyArray<readonly [string, unknown]> = [
      ['startOfTheWeek', unitSettings.startOfTheWeek],
      ['distanceUnitsToUse', unitSettings.distanceUnits],
      ['elevationUnitsToUse', unitSettings.elevationUnits],
      ['weightUnitsToUse', unitSettings.weightUnits],
      ['speedUnitsToUse', unitSettings.speedUnits],
      ['paceUnitsToUse', unitSettings.paceUnits],
      ['swimPaceUnitsToUse', unitSettings.swimPaceUnits],
      ['verticalSpeedUnitsToUse', unitSettings.verticalSpeedUnits],
    ];

    return saved.some(([name, value]) => isEdited(name) && !equal(this.userSettingsFormGroup.get(name).value, value));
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
