import { getDashboardChartCatalog } from '../../helpers/dashboard-chart-catalog.helper';
import { HealthMetricQueryService } from '../../services/health-metric-query.service';
import { DashboardLibraryModule } from '../../modules/dashboard-library.module';
import { DashboardConfigurationService } from '../../services/dashboard-configuration.service';
import { Component, Input, PLATFORM_ID, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Location } from '@angular/common';
import { provideLocationMocks } from '@angular/common/testing';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatDialog } from '@angular/material/dialog';
import { MatBottomSheet } from '@angular/material/bottom-sheet';
import { By } from '@angular/platform-browser';
import { NavigationEnd, provideRouter, Router } from '@angular/router';
import { AppThemes, DistanceUnits } from '@sports-alliance/sports-lib';
import type { UserUnitSettingsInterface } from '@sports-alliance/sports-lib';
import { getDefaultUserUnitSettings, normalizeUserUnitSettings } from '@shared/unit-aware-display';
import { formatCanonicalHealthMetricSportsLibValue } from '@shared/sports-lib-health-data';
import {
  HEALTH_COVERAGE_STATUSES,
  HEALTH_METRIC_CATALOG,
  HEALTH_METRIC_IDS,
  HEALTH_NORMALIZATION_STATUSES,
  HEALTH_PROVIDERS,
  HEALTH_QUALITY_STATUSES,
  HEALTH_RECORDING_METHODS,
  HEALTH_SCHEMA_VERSION,
  HEALTH_SOURCE_RECORD_KINDS,
  HEALTH_SYNC_STATUSES,
  HEALTH_VALUE_ORIGINS,
  HEALTH_VALUE_TYPES,
  HealthMetricId,
  HealthProvider,
  HealthSourceRecord,
  HealthSampleChunk,
  HealthSyncState,
  getHealthMetricDefinition,
} from '@shared/health';
import { ProviderPresentation } from '@shared/provider-presentation';
import {
  ACTIVITY_HEALTH_SOURCE_KINDS,
  type ActivityHealthRangeResult,
} from '@shared/activity-health';
import { SLEEP_PROVIDERS, SleepSession } from '@shared/sleep';
import { projectLoadedHealthRange } from '@shared/health-query';
import { BehaviorSubject, filter, firstValueFrom, of, Subject, throwError } from 'rxjs';
import { AppChartsModule } from '../../modules/app-charts.module';
import { AppEventService } from '../../services/app.event.service';
import { AppHealthService, HealthWorkspaceRangeLoad } from '../../services/app.health.service';
import { BrowserCompatibilityService } from '../../services/browser.compatibility.service';
import { EChartsLoaderService } from '../../services/echarts-loader.service';
import { AppSleepService } from '../../services/app.sleep.service';
import { AppThemeService } from '../../services/app.theme.service';
import { AppUserSettingsQueryService } from '../../services/app.user-settings-query.service';
import { AppUserService } from '../../services/app.user.service';

// Native Web Crypto completes outside Angular's test stability tracking. The
// request-queue spec verifies real hashing; workspace tests keep it deterministic.
vi.mock('@shared/nightly-hrv', async importOriginal => ({
  ...await importOriginal<typeof import('@shared/nightly-hrv')>(),
  nightlyHealthAccountKey: (uid: string, provider: string, account: string) => Promise.resolve(JSON.stringify([uid, provider, account])),
}));

import { AppHapticsService } from '../../services/app.haptics.service';
import { DASHBOARD_ECHARTS_MOBILE_TAP_FEEDBACK_OPTIONS } from '../../helpers/echarts-tooltip-interaction.helper';
import { AppHealthWorkspaceMetric, AppHealthWorkspaceRange, AppHealthHighlightSources, AppHealthMetricSources } from '../../models/app-user.interface';
import {
  HealthWorkspaceSeries,
  type ManualHealthObservationEdit,
  localCalendarDate,
} from '../../helpers/health-workspace.helper';
import { ServiceSourceIconComponent } from '../event-summary/service-source-icon/service-source-icon.component';
import { HealthMetricChartComponent } from './health-metric-chart.component';
import type { HrvStabilityChartWindow } from '../../helpers/hrv-stability.helper';
import { HealthWorkspaceComponent } from './health-workspace.component';
import { HealthCategoryOverviewComponent } from './health-category-overview.component';
import { EventEmitter, Output } from '@angular/core';
import { HealthPrioritySummaryComponent } from './health-priority-summary.component';
import { TimelineNotesWorkspaceComponent } from '../timeline-notes/timeline-notes-workspace.component';
import { HealthActivityQueryService } from './health-activity-query.service';
import { HealthSourcesBottomSheetComponent, type HealthSourcesResult } from './health-sources-bottom-sheet.component';
import { HealthMetricsBottomSheetComponent } from './health-metrics-bottom-sheet.component';
import type { HealthWorkspaceMetricSelection } from '../../helpers/health-workspace.helper';
import { requireTestElement } from '../../test-support/dom-elements';

// The library's overlay/navigation has its own integration suite. Keep this
// workspace suite's input bindings real without initializing dashboard readers.
@Component({ selector: 'app-dashboard-chart-library', standalone: true, template: '' })
class DashboardChartLibraryStubComponent {
  @Input() darkTheme = false;
  @Input() user: unknown;
  @Input() lane: unknown;
  @Input() hideEntryAction = false;
  @Input() seed: unknown;
  @Input() providerFilter: readonly HealthProvider[] = [];
  @Input() timelineNotes: unknown;
}

@Component({ selector: 'app-health-category-overview', standalone: true,
  template: '<h2 id="health-overview-title" tabindex="-1">Your overview</h2><ng-content select="[healthOverviewHighlights]"></ng-content><ng-content select="[healthVitalsHighlights]"></ng-content><button (click)="metricSelected.emit(\'body_weight\')">View Weight history</button>' })
class HealthCategoryOverviewStubComponent {
  @Input() user: unknown;
  @Input() groups: unknown;
  @Input() showSleep = false;
  @Input() highlightedMetrics: readonly HealthWorkspaceMetricSelection[] = [];
  @Input() vitalsHighlightedMetrics: readonly HealthWorkspaceMetricSelection[] = [];
  @Input() changeSignals: unknown;
  @Input() darkTheme = false;
  @Input() providerFilter: readonly HealthProvider[] = [];
  @Input() referenceDate: string | null = null;
  @Input() timelineNotes: unknown;
  @Input() preferredSources: AppHealthMetricSources = {};
  @Input() savingPreferences = false;
  @Output() sourceSelected = new EventEmitter<{ uid: string; metric: HealthWorkspaceMetricSelection; sourceKey: string }>();
  @Output() readingOpened = new EventEmitter<{ uid: string; metric: HealthWorkspaceMetricSelection; sourceKey: string }>();
  @Output() metricSelected = new EventEmitter<HealthWorkspaceMetricSelection>();
  @Output() providersObserved = new EventEmitter<{ uid: string; providers: HealthProvider[] }>();
}

@Component({
  selector: 'app-sleep-trend-chart',
  standalone: true,
  template: '<div class="sleep-chart-stub" role="img" aria-label="Sleep trend"></div>',
})
class SleepTrendStubComponent {
  @Input() mobileTapFeedbackOptions: unknown;
  @Input() timelineNotes = null;
  @Input() darkTheme = false;
  @Input() unitSettings: UserUnitSettingsInterface | null = null;
  @Input() isLoading = false;
  @Input() sleepTrend: unknown;
  @Input() sleepRange: unknown;
  @Input() sleepWindowLabel: unknown;
  @Input() canNavigateOlder = false;
  @Input() canNavigateNewer = false;
  @Input() infoTooltip: unknown;
}

@Component({
  selector: 'app-service-source-icon',
  standalone: true,
  template: '<span class="source-icon-stub" aria-hidden="true"></span>',
})
class ServiceSourceIconStubComponent {
  @Input() presentation: ProviderPresentation | null = null;
  @Input() showText = false;
  @Input() showTooltip = false;
  @Input() iconWidth: number | null = null;
  @Input() iconHeight = 20;
}

@Component({
  selector: 'app-health-metric-chart',
  standalone: true,
  template: `
    @for (item of series; track item.id) {
      <article class="health-chart-panel">
        <span>{{ item.sourceLabel }}</span>
        <div class="health-echarts-stub" role="img" [attr.aria-label]="item.semanticLabel"></div>
      </article>
    }
  `,
})
class HealthMetricChartStubComponent {
  @Input() readingNotice: string | null = null;
  @Input() selectedSourceKey: string | null = null;
  @Output() sourceSelected = new EventEmitter<string>();
  @Input() fillHeight = false;
  @Input() timelineNotes = null;
  @Input() series: readonly HealthWorkspaceSeries[] = [];
  @Input() startTimeMs = 0;
  @Input() endTimeMs = 0;
  @Input() darkTheme = false;
  @Input() unitSettings: UserUnitSettingsInterface | null = null;
  @Input() chartStatuses: Readonly<Record<string, unknown>> = {};
  @Input() stabilityWindow: HrvStabilityChartWindow | null = null;
}

const testNowMs = Date.UTC(2026, 8, 14, 12);
const todayDate = localCalendarDate(testNowMs);

@Component({ selector: 'app-timeline-notes-workspace', standalone: true, template: '<button>Timeline notes</button>' })
class TimelineNotesWorkspaceStubComponent { context = () => null; }

const todayStartMs = Date.parse(`${todayDate}T00:00:00.000Z`);

function metricEntry(metricId: HealthMetricId, value: number) {
  const definition = getHealthMetricDefinition(metricId);

  return {
    kind: 'value' as const,
    metricId,
    valueType: definition.valueType,
    aggregation: 'average',
    semanticVariant: 'provider_daily_summary',
    origin: HEALTH_VALUE_ORIGINS.ProviderSummary,
    recordingMethod: HEALTH_RECORDING_METHODS.ProviderCalculated,
    quality: { status: HEALTH_QUALITY_STATUSES.Valid },
    normalizationStatus: HEALTH_NORMALIZATION_STATUSES.Canonical,
    native: { metric: metricId, value, unit: definition.canonicalUnit },
    canonical: { value, unit: definition.canonicalUnit },
  };
}

function sourceRecord(metricId: HealthMetricId, provider: HealthProvider, value: number, suffix: string): HealthSourceRecord {
  const entry = metricEntry(metricId, value);

  return {
    schemaVersion: HEALTH_SCHEMA_VERSION,
    id: `record-${suffix}`,
    userID: 'user-1',
    kind: HEALTH_SOURCE_RECORD_KINDS.DailySummary,
    source: {
      provider,
      accountKey: `secret-account-${suffix}`,
      sourceRecordType: 'daily',
      sourceRecordKey: `opaque-record-${suffix}`,
      revision: { order: 1, token: 'one', digest: `digest-${suffix}` },
      receivedAtMs: todayStartMs + 1_000,
    },
    calendarDate: todayDate,
    startTimeMs: todayStartMs,
    endTimeMs: todayStartMs + (24 * 60 * 60 * 1000) - 1,
    metrics: [entry],
    metricIds: [metricId],
    coverage: { status: HEALTH_COVERAGE_STATUSES.Complete },
    device: { manufacturer: provider === HEALTH_PROVIDERS.GarminAPI ? 'Garmin' : 'COROS', model: 'Test watch' },
    sampleChunkIds: [],
    createdAtMs: todayStartMs,
    updatedAtMs: todayStartMs,
  };
}

function manualSourceRecord(
  metricId: typeof HEALTH_METRIC_IDS.BodyWeight | typeof HEALTH_METRIC_IDS.Vo2Max,
  value: number,
  suffix: string,
): HealthSourceRecord {
  const record = sourceRecord(metricId, HEALTH_PROVIDERS.QuantifiedSelf, value, suffix);
  const metric = record.metrics[0];

  if (metric.kind !== 'value') throw new Error('Expected a scalar test metric.');

  return {
    ...record,
    kind: HEALTH_SOURCE_RECORD_KINDS.PointMeasurement,
    timezoneOffsetSeconds: 7_200,
    source: {
      ...record.source,
      sourceRecordType: 'manual_measurement',
      revision: { ...record.source.revision, order: 4 },
    },
    metrics: [{
      ...metric,
      aggregation: 'measurement',
      semanticVariant: metricId === HEALTH_METRIC_IDS.BodyWeight
        ? 'point'
        : 'manual_running_lab_test',
      origin: HEALTH_VALUE_ORIGINS.Recorded,
      recordingMethod: HEALTH_RECORDING_METHODS.Manual,
      native: {
        ...metric.native,
        qualifiers: metricId === HEALTH_METRIC_IDS.Vo2Max
          ? { context: 'running', method: 'lab_test' }
          : undefined,
      },
    }],
  };
}

function rangeLoad(metricId: HealthMetricId, empty = false, allDayHeartRate = true): HealthWorkspaceRangeLoad {
  const records = empty ? [] : [
    sourceRecord(metricId, HEALTH_PROVIDERS.GarminAPI, metricId === HEALTH_METRIC_IDS.HeartRateVariability ? 55 : 52, 'garmin'),
    sourceRecord(metricId, metricId === HEALTH_METRIC_IDS.HeartRate && allDayHeartRate ? HEALTH_PROVIDERS.SuuntoApp : HEALTH_PROVIDERS.COROSAPI,
      metricId === HEALTH_METRIC_IDS.HeartRateVariability ? 61 : 58, 'coros'),
  ];

  const chunks: HealthSampleChunk[] = metricId === HEALTH_METRIC_IDS.HeartRate && allDayHeartRate ? records.map((record, index) => {
    const id = `chunk-${index}`;
    record.sampleChunkIds = [id];
    const value = index ? 58 : 52;

    return {
      schemaVersion: HEALTH_SCHEMA_VERSION, id, userID: 'user-1', parentSourceRecordId: record.id,
      provider: record.source.provider, accountKey: record.source.accountKey, metricId, valueType: 'number',
      aggregation: index ? 'average' : 'representative_sample',
      semanticVariant: index ? 'activity_interval_average' : 'daily_15_second',
      origin: HEALTH_VALUE_ORIGINS.Recorded, recordingMethod: HEALTH_RECORDING_METHODS.Device,
      normalizationStatus: HEALTH_NORMALIZATION_STATUSES.Canonical,
      nativeMetric: 'heartRate', nativeUnit: 'bpm', canonicalUnit: 'bpm',
      calendarDate: todayDate, startTimeMs: todayStartMs, endTimeMs: todayStartMs + (index + 1) * 60_000,
      seriesKey: id, chunkIndex: 0, offsetMs: [0, (index + 1) * 60_000],
      nativeValues: [value - 2, value], canonicalValues: [value - 2, value],
      revision: record.source.revision, coverage: record.coverage,
      receivedAtMs: record.source.receivedAtMs, createdAtMs: todayStartMs, updatedAtMs: todayStartMs,
    };
  }) : [];

  const result = projectLoadedHealthRange(records, chunks, {
    startDate: new Date(todayStartMs - (29 * 24 * 60 * 60 * 1000)).toISOString().slice(0, 10),
    endDate: todayDate,
    metricIds: [metricId],
    includeSamples: chunks.length > 0,
  }, { sourceRecordsComplete: true, samplesComplete: true });

  return {
    result,
    limitReached: null,
    sourceRecordCount: records.length,
    sampleChunkCount: 0,
    samplePointCount: 0,
    serializedBytes: 1_000,
    hasMatchingSourceRecords: records.length > 0,
    hasSampleBackedMetric: false,
    providers: [...new Set(records.map(record => record.source.provider))],
    sampleBackedProviders: [],
  };
}

function activityRangeResult(
  options: {
    metricId?: typeof HEALTH_METRIC_IDS.BodyWeight | typeof HEALTH_METRIC_IDS.Vo2Max;
    provider?: HealthProvider;
  } = {},
): ActivityHealthRangeResult {
  const metricId = options.metricId || HEALTH_METRIC_IDS.BodyWeight;
  const isWeight = metricId === HEALTH_METRIC_IDS.BodyWeight;

  return {
    observations: [{
      id: 'opaque-workout-observation',
      metricId,
      observedAtMs: todayStartMs + 10_000,
      value: isWeight ? 72 : 51,
      unit: isWeight ? 'kg' : 'ml_per_kg_per_min',
      provider: options.provider || HEALTH_PROVIDERS.GarminAPI,
      sourceAccountKey: 'opaque-workout-account',
      sourceKind: isWeight
        ? ACTIVITY_HEALTH_SOURCE_KINDS.WorkoutProfileContext
        : ACTIVITY_HEALTH_SOURCE_KINDS.WorkoutImported,
      discipline: isWeight ? null : 'running',
      semanticVariant: isWeight ? 'workout_profile_context' : 'workout_imported_running',
    }],
    complete: true,
    incompleteReason: null,
    candidateCount: 1,
    serializedBytes: 256,
  };
}

function sleepSession(overrides: Partial<SleepSession> = {}): SleepSession {
  return {
    id: 'sleep-one',
    userID: 'user-1',
    source: {
      provider: SLEEP_PROVIDERS.GarminAPI,
      sourceSessionKey: 'opaque-sleep',
      providerUserId: 'secret-provider-user',
    },
    sleepDate: todayDate,
    startTimeMs: todayStartMs - (8 * 60 * 60 * 1000),
    endTimeMs: todayStartMs,
    durationSeconds: 8 * 60 * 60,
    isNap: false,
    stages: [],
    stageDurationsSeconds: {
      deep: 7_200,
      light: 14_400,
      rem: 5_400,
      awake: 1_800,
    },
    score: { value: 86 },
    vitals: { averageHrvMs: 58, averageHeartRateBpm: 52 },
    createdAtMs: todayStartMs,
    updatedAtMs: todayStartMs,
    ...overrides,
  };
}

function hrvSleepSessions(): SleepSession[] {
  return [
    { daysAgo: 4, value: 50 },
    { daysAgo: 2, value: 52 },
    { daysAgo: 0, value: 58 },
  ].map(({ daysAgo, value }) => {
    const endTimeMs = todayStartMs - (daysAgo * 24 * 60 * 60 * 1000);

    return sleepSession({
      id: `sleep-${daysAgo}`,
      sleepDate: localCalendarDate(endTimeMs),
      startTimeMs: endTimeMs - (8 * 60 * 60 * 1000),
      endTimeMs,
      vitals: { averageHrvMs: value, averageHeartRateBpm: 52 },
    });
  });
}

function hrvBaselineSleepSessions(): SleepSession[] {
  return Array.from({ length: 20 }, (_, daysAgo) => {
    const endTimeMs = todayStartMs - (daysAgo * 24 * 60 * 60 * 1000);

    return sleepSession({
      id: `baseline-sleep-${daysAgo}`,
      sleepDate: localCalendarDate(endTimeMs),
      startTimeMs: endTimeMs - (8 * 60 * 60 * 1000),
      endTimeMs,
      vitals: { averageHrvMs: 50 + (daysAgo % 3), averageHeartRateBpm: 52 },
    });
  });
}

describe('HealthWorkspaceComponent', () => {
  let pageScroller: HTMLElement | null = null;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(testNowMs);
  });
  afterEach(() => {
    pageScroller?.remove();
    pageScroller = null;
    vi.useRealTimers();
  });

  let haptics: { selection: ReturnType<typeof vi.fn>; success: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };
  let fixture: ComponentFixture<HealthWorkspaceComponent>;
  let component: HealthWorkspaceComponent;
  let router: Router;
  let openBottomSheet: ReturnType<typeof vi.fn>;
  let dismissBottomSheet: ReturnType<typeof vi.fn>;
  let sourcesDismissed: Subject<HealthSourcesResult | undefined>;
  let metricsDismissed: Subject<HealthWorkspaceMetricSelection | undefined>;
  let loadMetricRange: ReturnType<typeof vi.fn>;
  let loadAvailableMetricIds: ReturnType<typeof vi.fn>;
  let loadActivityHealthRange: ReturnType<typeof vi.fn>;
  let saveManualMeasurement: ReturnType<typeof vi.fn>;
  let deleteManualMeasurement: ReturnType<typeof vi.fn>;
  let loadManualBloodPressure: ReturnType<typeof vi.fn>;
  let updateHealthWorkspacePreferences: ReturnType<typeof vi.fn>;
  let hydrateSavedRange: (range: AppHealthWorkspaceRange) => void;
  let hydrateSavedMetric: (metric: AppHealthWorkspaceMetric) => void;
  let hydrateHighlightSources: (sources: AppHealthHighlightSources) => void;
  let hydrateMetricSources: (sources: AppHealthMetricSources) => void;
  let syncStates: BehaviorSubject<HealthSyncState[]>;
  let setCurrentUserID: (uid: string) => void;

  function attachPageScroller(): HTMLElement {
    pageScroller = document.createElement('mat-sidenav-content');
    document.body.append(pageScroller);
    pageScroller.append(fixture.nativeElement);

    return pageScroller;
  }

  async function createComponent(
    loadImplementation?: (metricId: HealthMetricId) => Promise<HealthWorkspaceRangeLoad>,
    savedRange?: AppHealthWorkspaceRange,
    availability: {
      metricIds?: readonly HealthMetricId[];
      healthError?: unknown;
      hasSleep?: boolean;
      sleepSessions?: readonly SleepSession[];
      sleepError?: unknown;
    } = {},
    savedMetric?: AppHealthWorkspaceMetric,
    highlightSources?: AppHealthHighlightSources,
    initialUrl = '/',
    platformId = 'browser',
    metricSources?: AppHealthMetricSources,
  ): Promise<void> {
    haptics = { selection: vi.fn(), success: vi.fn(), error: vi.fn() };
    sourcesDismissed = new Subject();
    metricsDismissed = new Subject();
    dismissBottomSheet = vi.fn();
    openBottomSheet = vi.fn().mockImplementation(sheetComponent => ({
      dismiss: dismissBottomSheet,
      afterDismissed: () => sheetComponent === HealthMetricsBottomSheetComponent
        ? metricsDismissed.asObservable() : sourcesDismissed.asObservable(),
    }));
    loadMetricRange = vi.fn().mockImplementation((_uid: string, request: { metricId: HealthMetricId }) =>
      loadImplementation ? loadImplementation(request.metricId) : Promise.resolve(rangeLoad(request.metricId)));
    loadAvailableMetricIds = availability.healthError
      ? vi.fn().mockRejectedValue(availability.healthError)
      : vi.fn().mockResolvedValue(
        availability.metricIds || Object.keys(HEALTH_METRIC_CATALOG) as HealthMetricId[],
      );
    loadActivityHealthRange = vi.fn().mockResolvedValue(activityRangeResult());
    saveManualMeasurement = vi.fn().mockResolvedValue({
      sourceRecordId: 'manual-record',
      revisionOrder: todayStartMs,
    });
    deleteManualMeasurement = vi.fn().mockResolvedValue({ deleted: true });
    loadManualBloodPressure = vi.fn();
    updateHealthWorkspacePreferences = vi.fn().mockResolvedValue(undefined);

    const savedHealthWorkspace = {
      ...(highlightSources ? { highlightSources } : {}),
      ...(metricSources ? { metricSources } : {}),
      ...(savedRange ? { range: savedRange } : {}),
      ...(savedMetric ? { metric: savedMetric } : {}),
    };

    const user = signal({
      uid: 'user-1',
      settings: Object.keys(savedHealthWorkspace).length > 0
        ? { appSettings: { healthWorkspace: savedHealthWorkspace } }
        : {},
    });

    setCurrentUserID = uid => user.update(current => ({ ...current, uid }));
    hydrateHighlightSources = highlightSources => user.update(current => ({
      ...current,
      settings: { appSettings: { healthWorkspace: {
        ...current.settings.appSettings?.healthWorkspace, highlightSources,
      } } },
    }));
    hydrateMetricSources = metricSources => user.update(current => ({
      ...current,
      settings: { appSettings: { healthWorkspace: {
        ...current.settings.appSettings?.healthWorkspace, metricSources,
      } } },
    }));
    hydrateSavedRange = range => user.update(current => ({
      ...current,
      settings: {
        appSettings: {
          healthWorkspace: {
            ...current.settings.appSettings?.healthWorkspace,
            range,
          },
        },
      },
    }));
    hydrateSavedMetric = metric => user.update(current => ({
      ...current,
      settings: {
        appSettings: {
          healthWorkspace: {
            ...current.settings.appSettings?.healthWorkspace,
            metric,
          },
        },
      },
    }));
    syncStates = new BehaviorSubject<HealthSyncState[]>([{
      provider: HEALTH_PROVIDERS.GarminAPI,
      status: HEALTH_SYNC_STATUSES.Ready,
      lastSyncedAtMs: todayStartMs,
      updatedAtMs: 1,
    }]);
    const defaultSleepSessions = (availability.hasSleep ?? true) ? [sleepSession()] : [];

    await TestBed.configureTestingModule({
      imports: [HealthWorkspaceComponent],
      providers: [
        provideRouter([]),
        provideLocationMocks(),
        { provide: PLATFORM_ID, useValue: platformId },
        {provide:DashboardConfigurationService,useValue:{save:vi.fn().mockResolvedValue(undefined)}},
        { provide: AppHapticsService, useValue: haptics },
        { provide: MatBottomSheet, useValue: { open: openBottomSheet } },
        { provide: AppEventService, useValue: { getEventMetaDataKeys: () => of([]) } },
        {
          provide: AppUserService,
          useValue: {
            user,
          },
        },
        {
          provide: AppUserSettingsQueryService,
          useValue: {
            unitSettings: signal(getDefaultUserUnitSettings()),
            updateHealthWorkspacePreferences,
          },
        },
        {
          provide: AppHealthService,
          useValue: {
            loadMetricRange,
            loadActivityHealthRange,
            loadAvailableMetricIds,
            saveManualMeasurement,
            deleteManualMeasurement,
            loadManualBloodPressure,
            watchSyncStates: () => syncStates.asObservable(),
          },
        },
        {
          provide: BrowserCompatibilityService,
          useValue: { createRandomUUID: () => '123e4567-e89b-42d3-a456-426614174000' },
        },
        {
          provide: HealthActivityQueryService,
          useValue: { loadRange: loadActivityHealthRange },
        },
        {
          provide: AppSleepService,
          useValue: {
            watchForDashboard: () => of([...(availability.sleepSessions || defaultSleepSessions)]),
            watchHasAnySleepSession: () => availability.sleepError
              ? throwError(() => availability.sleepError)
              : of(availability.hasSleep ?? true),
          },
        },
        { provide: AppThemeService, useValue: { appTheme: signal(AppThemes.Light) } },
        // Highlight charts use the series component directly. Keep workspace
        // orchestration tests independent of real canvas/timing; chart behavior
        // has its own component suites.
        { provide: EChartsLoaderService, useValue: {
          init: vi.fn().mockResolvedValue({ isDisposed: () => false, dispatchAction: vi.fn() }),
          setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn(),
          subscribeToViewportResize: vi.fn().mockReturnValue(() => undefined),
          attachMobileSeriesTapFeedback: vi.fn().mockReturnValue(() => undefined),
        } },
      ],
    })
      .overrideComponent(HealthWorkspaceComponent, {
        remove: { imports: [HealthCategoryOverviewComponent, DashboardLibraryModule, AppChartsModule, ServiceSourceIconComponent, HealthMetricChartComponent, TimelineNotesWorkspaceComponent] },
        add: { imports: [HealthCategoryOverviewStubComponent, DashboardChartLibraryStubComponent, SleepTrendStubComponent, ServiceSourceIconStubComponent, HealthMetricChartStubComponent, TimelineNotesWorkspaceStubComponent] },
      })
      .overrideComponent(ServiceSourceIconComponent, {
        set: { template: '<span class="source-icon-stub" aria-hidden="true"></span>' },
      })
      .compileComponents();

    router = TestBed.inject(Router);
    router.initialNavigation();
    await router.navigateByUrl(initialUrl);
    fixture = TestBed.createComponent(HealthWorkspaceComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  it('starts on the category overview and opens history with the saved range and local source filters', async () => {
    await createComponent(undefined, '14d');
    const host = requireTestElement(fixture.nativeElement, HTMLElement);
    expect(component.metricDetailOpen()).toBe(false);
    expect(host.querySelector<HTMLElement>('.health-history')!.hidden).toBe(true);
    expect(host.querySelector<HTMLElement>('app-health-category-overview')!.hidden).toBe(false);
    const highlights = host.querySelector('app-health-priority-summary')!;
    expect(highlights.closest('app-health-category-overview')).not.toBeNull();
    expect(host.querySelector('.health-history app-health-priority-summary')).toBeNull();
    const overview = fixture.debugElement.query(By.directive(HealthCategoryOverviewStubComponent)).componentInstance as HealthCategoryOverviewStubComponent;
    expect(overview.highlightedMetrics).toEqual(component.visibleOverviewPriorityCards().map(card => card.metric));
    expect(overview.changeSignals).toEqual(component.overviewChangeSignals());
    expect(overview.vitalsHighlightedMetrics).toEqual([HEALTH_METRIC_IDS.HeartRate]);
    expect(host.querySelector('[healthOverviewHighlights] #health-priority-card-heart_rate')).toBeNull();
    expect(host.querySelector('[healthVitalsHighlights] #health-priority-card-heart_rate')).not.toBeNull();
    expect(host.querySelectorAll('#health-priority-title')).toHaveLength(1);
    expect(host.querySelector('#health-vitals-highlight-title')?.textContent).toBe('Today in Vitals');
    component.toggleProvider(HEALTH_PROVIDERS.GarminAPI);
    haptics.selection.mockClear();
    host.querySelector<HTMLButtonElement>('app-health-category-overview > button')!.click();
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(component.metricDetailOpen()).toBe(true);
    expect(host.querySelector<HTMLElement>('.health-history')!.hidden).toBe(false);
    expect(host.querySelector<HTMLElement>('app-health-category-overview')!.hidden).toBe(true);
    expect(host.querySelector('app-health-priority-summary')).toBe(highlights);
    expect(component.routeState()).toMatchObject({ metric: 'body_weight', range: '14d' });
    expect(component.selectedProviders()).toEqual([HEALTH_PROVIDERS.GarminAPI]);
    expect(haptics.selection).toHaveBeenCalledTimes(1);
    const saveCount = updateHealthWorkspacePreferences.mock.calls.length;
    host.querySelector<HTMLButtonElement>('.health-back-overview')!.click();
    fixture.detectChanges(); await fixture.whenStable();
    expect(component.metricDetailOpen()).toBe(false);
    expect(host.querySelector<HTMLElement>('app-health-category-overview')!.hidden).toBe(false);
    expect(host.querySelector('app-health-priority-summary')).toBe(highlights);
    expect(component.routeState()).toMatchObject({ metric: 'body_weight', range: '14d' });
    expect(component.selectedProviders()).toEqual([HEALTH_PROVIDERS.GarminAPI]);
    expect(updateHealthWorkspacePreferences).toHaveBeenCalledTimes(saveCount);
    expect(haptics.selection).toHaveBeenCalledTimes(2);
    component.showOverview(); expect(haptics.selection).toHaveBeenCalledTimes(2);
  });

  it('resets history visibility when changing account without navigation feedback', async () => {
    await createComponent(); component.selectPriorityMetric('body_weight'); fixture.detectChanges(); await fixture.whenStable();
    haptics.selection.mockClear(); setCurrentUserID('user-2'); fixture.detectChanges(); await fixture.whenStable();
    expect(component.metricDetailOpen()).toBe(false); expect(haptics.selection).not.toHaveBeenCalled();
    expect(router.parseUrl(router.url).queryParamMap.has('metric')).toBe(false);
  });

  it('clears pending metric navigation when the signed-in account changes', async () => {
    await createComponent();
    component.selectPriorityMetric(HEALTH_METRIC_IDS.BodyWeight);
    setCurrentUserID('user-2');
    haptics.selection.mockClear();
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(component.metricDetailOpen()).toBe(false);
    expect(router.parseUrl(router.url).queryParamMap.has('metric')).toBe(false);
    expect(haptics.selection).not.toHaveBeenCalled();
  });

  async function moveBrowserHistory(direction: 'back' | 'forward'): Promise<void> {
    const navigation = firstValueFrom(router.events.pipe(filter(event => event instanceof NavigationEnd)));
    TestBed.inject(Location)[direction]();
    await navigation;
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
  }

  it('opens metric history at the shell top and restores overview scroll and focus on Back', async () => {
    await createComponent();
    const scroller = attachPageScroller();
    const card = scroller.querySelector<HTMLButtonElement>('app-health-category-overview > button')!;
    card.focus();
    scroller.scrollTop = 740; scroller.scrollLeft = 12;
    card.click();
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(scroller.scrollTop).toBe(0);
    expect(scroller.scrollLeft).toBe(0);
    expect(document.activeElement).toBe(scroller.querySelector('#health-detail-title'));
    scroller.scrollTop = 420;
    component.showOverview();
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(scroller.scrollTop).toBe(740);
    expect(scroller.scrollLeft).toBe(12);
    expect(document.activeElement).toBe(card);
    // Reopening the same remembered metric captures the new overview position.
    scroller.scrollTop = 880;
    card.click(); fixture.detectChanges(); await fixture.whenStable();
    expect(scroller.scrollTop).toBe(0);
    component.showOverview(); fixture.detectChanges(); await fixture.whenStable();
    expect(scroller.scrollTop).toBe(880);
  });

  it('resets different metric navigation, including browser history, without losing the overview position', async () => {
    await createComponent();
    const scroller = attachPageScroller();
    scroller.scrollTop = 640;
    component.selectPriorityMetric('body_weight'); fixture.detectChanges(); await fixture.whenStable();
    scroller.scrollTop = 320;
    component.openMetricPicker(); metricsDismissed.next('sleep');
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(scroller.scrollTop).toBe(0);
    scroller.scrollTop = 230;
    await moveBrowserHistory('back');
    expect(component.selectedMetric()).toBe('body_weight');
    expect(scroller.scrollTop).toBe(0);
    await moveBrowserHistory('back');
    expect(component.metricDetailOpen()).toBe(false);
    expect(scroller.scrollTop).toBe(640);
    await moveBrowserHistory('forward');
    expect(scroller.scrollTop).toBe(0);
    await moveBrowserHistory('back');
    expect(scroller.scrollTop).toBe(640);
  });

  it('keeps scroll and focus for unchanged metrics, date/source changes and background hydration', async () => {
    await createComponent();
    const scroller = attachPageScroller();
    component.selectPriorityMetric('body_weight'); fixture.detectChanges(); await fixture.whenStable();
    const back = scroller.querySelector<HTMLButtonElement>('.health-back-overview')!;
    back.focus(); scroller.scrollTop = 350;
    haptics.selection.mockClear();
    component.selectMetric('body_weight'); fixture.detectChanges(); await fixture.whenStable();
    expect(scroller.scrollTop).toBe(350);
    expect(document.activeElement).toBe(back);
    expect(haptics.selection).not.toHaveBeenCalled();
    component.selectRange('14d');
    component.navigateWindow('older');
    component.toggleProvider(HEALTH_PROVIDERS.GarminAPI);
    component.refreshRevision.update(value => value + 1);
    hydrateSavedMetric('steps');
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(scroller.scrollTop).toBe(350);
    expect(document.activeElement).toBe(back);
    expect(component.selectedMetric()).toBe('body_weight');
  });

  it('keeps the overview position across rapid navigation before the next render', async () => {
    await createComponent();
    const scroller = attachPageScroller();
    scroller.scrollTop = 720;
    component.selectPriorityMetric('body_weight');
    component.selectMetric('steps');
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(component.selectedMetric()).toBe('steps');
    expect(scroller.scrollTop).toBe(0);
    scroller.scrollTop = 310;
    // The detail DOM is still visible when the new opening is requested.
    component.showOverview();
    component.selectPriorityMetric('sleep');
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(component.selectedMetric()).toBe('sleep');
    expect(scroller.scrollTop).toBe(0);
    component.showOverview(); fixture.detectChanges(); await fixture.whenStable();
    expect(scroller.scrollTop).toBe(720);
    // Opening and immediately backing out must not run the old detail callback.
    component.selectPriorityMetric('body_weight');
    component.showOverview();
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(component.metricDetailOpen()).toBe(false);
    expect(scroller.scrollTop).toBe(720);
  });

  it('uses the document scroll owner when rendered outside the app shell', async () => {
    await createComponent();
    const scroller = (document.scrollingElement || document.documentElement) as HTMLElement;
    const previous = { top: scroller.scrollTop, left: scroller.scrollLeft };

    try {
      scroller.scrollTop = 560; scroller.scrollLeft = 8;
      expect(component.metricDetailOpen()).toBe(false);
      component.selectPriorityMetric('body_weight');
      expect(component['overviewPosition']).toMatchObject({ scroller, top: 560, left: 8 });
      fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
      expect(scroller.scrollTop).toBe(0);
      expect(scroller.scrollLeft).toBe(0);
      expect(component['overviewPosition']).toMatchObject({ scroller, top: 560, left: 8 });
      component.showOverview(); fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
      expect(component.metricDetailOpen()).toBe(false);
      expect(component['overviewPosition']).toMatchObject({ scroller, top: 560, left: 8 });
      expect(scroller.scrollTop).toBe(560);
      expect(scroller.scrollLeft).toBe(8);
    } finally {
      scroller.scrollTop = previous.top; scroller.scrollLeft = previous.left;
    }
  });

  it('does not apply a stale detail scroll after an account change or workspace destruction', async () => {
    await createComponent();
    const scroller = attachPageScroller();
    scroller.scrollTop = 610;
    component.selectPriorityMetric('body_weight');
    setCurrentUserID('user-2');
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(component.metricDetailOpen()).toBe(false);
    expect(scroller.scrollTop).toBe(610);
    component.selectPriorityMetric('steps');
    fixture.destroy();
    await TestBed.inject(Router).navigateByUrl('/');
    expect(scroller.scrollTop).toBe(610);
  });

  it('does not read or change page scroll during server-side rendering', async () => {
    await createComponent(undefined, undefined, {}, undefined, undefined, '/?metric=steps', 'server');
    expect(component.metricDetailOpen()).toBe(true);
    const readScroller = vi.spyOn(component as never, 'pageScroller' as never);
    component.showOverview(); fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(component.metricDetailOpen()).toBe(false);
    expect(readScroller).not.toHaveBeenCalled();
    expect(component['overviewPosition']).toBeNull();
  });

  it('restores metrics and overview with browser Back/Forward while retaining the inspected window and sources', async () => {
    await createComponent(undefined, '14d', {}, undefined, undefined, '/?from=health#readings');
    component.navigateWindow('older');
    component.toggleProvider(HEALTH_PROVIDERS.GarminAPI);
    const inspectedEndDate = component.routeState().endDate;
    component.selectPriorityMetric(HEALTH_METRIC_IDS.BodyWeight);
    fixture.detectChanges(); await fixture.whenStable();
    component.openMetricPicker(); metricsDismissed.next('sleep');
    fixture.detectChanges(); await fixture.whenStable();
    expect(router.url).toContain('metric=sleep');
    expect(router.url).toContain('from=health');
    expect(router.url).toContain('#readings');
    const writes = updateHealthWorkspacePreferences.mock.calls.length;
    const navigate = vi.spyOn(router, 'navigate');
    haptics.selection.mockClear();

    await moveBrowserHistory('back');
    expect(component.routeState()).toEqual({ metric: 'body_weight', range: '14d', endDate: inspectedEndDate });
    expect(component.metricDetailOpen()).toBe(true);
    await moveBrowserHistory('back');
    expect(component.metricDetailOpen()).toBe(false);
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector<HTMLElement>('.health-history')!.hidden).toBe(true);
    await moveBrowserHistory('forward');
    expect(component.selectedMetric()).toBe('body_weight');
    expect(component.metricDetailOpen()).toBe(true);
    await moveBrowserHistory('forward');
    expect(component.routeState()).toEqual({ metric: 'sleep', range: '14d', endDate: inspectedEndDate });
    expect(component.selectedProviders()).toEqual([HEALTH_PROVIDERS.GarminAPI]);
    expect(component.metricDetailOpen()).toBe(true);
    expect(updateHealthWorkspacePreferences).toHaveBeenCalledTimes(writes);
    expect(navigate).not.toHaveBeenCalled();
    expect(haptics.selection).not.toHaveBeenCalled();
  });

  it('records opening the remembered metric and returning to overview without duplicating unchanged choices', async () => {
    await createComponent(undefined, '14d', {}, HEALTH_METRIC_IDS.Steps);
    component.selectPriorityMetric(HEALTH_METRIC_IDS.Steps);
    fixture.detectChanges(); await fixture.whenStable();
    const navigate = vi.spyOn(router, 'navigate');
    component.selectMetric(HEALTH_METRIC_IDS.Steps);
    component.selectPriorityMetric(HEALTH_METRIC_IDS.Steps);
    fixture.detectChanges(); await fixture.whenStable();
    expect(navigate).not.toHaveBeenCalled();
    expect(updateHealthWorkspacePreferences).not.toHaveBeenCalled();
    component.showOverview();
    fixture.detectChanges(); await fixture.whenStable();
    expect(router.parseUrl(router.url).queryParamMap.has('metric')).toBe(false);
    await moveBrowserHistory('back');
    expect(component.selectedMetric()).toBe('steps');
    expect(component.metricDetailOpen()).toBe(true);
    await moveBrowserHistory('forward');
    expect(component.metricDetailOpen()).toBe(false);
  });

  it('opens a valid metric URL without writes and protects it from late saved-metric hydration', async () => {
    await createComponent(undefined, '14d', {}, undefined, undefined, '/?metric=steps');
    expect(component.routeState()).toMatchObject({ metric: 'steps', range: '14d' });
    expect(component.metricDetailOpen()).toBe(true);
    hydrateSavedMetric(HEALTH_METRIC_IDS.BodyWeight);
    fixture.detectChanges(); await fixture.whenStable();
    expect(component.selectedMetric()).toBe('steps');
    expect(updateHealthWorkspacePreferences).not.toHaveBeenCalled();
    expect(haptics.selection).not.toHaveBeenCalled();
  });

  it('invalidates an open metric picker when browser Back returns to overview', async () => {
    await createComponent(undefined, '14d', {}, HEALTH_METRIC_IDS.Steps);
    component.selectPriorityMetric(HEALTH_METRIC_IDS.Steps);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    component.openMetricPicker();
    await moveBrowserHistory('back');
    expect(dismissBottomSheet).toHaveBeenCalledOnce();
    const writes = updateHealthWorkspacePreferences.mock.calls.length;
    haptics.selection.mockClear();
    metricsDismissed.next('sleep');
    expect(component.selectedMetric()).toBe('steps');
    expect(component.metricDetailOpen()).toBe(false);
    expect(updateHealthWorkspacePreferences).toHaveBeenCalledTimes(writes);
    expect(haptics.selection).not.toHaveBeenCalled();
  });

  it.each(['unregistered', ''])('ignores an invalid metric URL (%s) and uses the saved overview selection', async metric => {
    await createComponent(undefined, '14d', {}, HEALTH_METRIC_IDS.Steps, undefined, `/?metric=${metric}`);
    expect(component.routeState()).toMatchObject({ metric: 'steps', range: '14d' });
    expect(component.metricDetailOpen()).toBe(false);
    expect(updateHealthWorkspacePreferences).not.toHaveBeenCalled();
    expect(haptics.selection).not.toHaveBeenCalled();
  });

  it('replaces an unavailable URL metric with the existing catalog fallback without a new entry or preference write', async () => {
    await createComponent(metric => Promise.resolve(rangeLoad(metric, metric !== HEALTH_METRIC_IDS.Steps)),
      '14d', { metricIds: [HEALTH_METRIC_IDS.Steps], hasSleep: false },
      undefined, undefined, '/?metric=body_fat');
    expect(component.selectedMetric()).toBe('steps');
    expect(router.parseUrl(router.url).queryParamMap.get('metric')).toBe('steps');
    expect(component.metricDetailOpen()).toBe(true);
    expect(updateHealthWorkspacePreferences).not.toHaveBeenCalled();
    expect(haptics.selection).not.toHaveBeenCalled();
  });
  it('advances the overview window after a midnight refresh or returning from history', async () => {
    await createComponent();
    expect(component.overviewEndDate()).toBe(todayDate);
    vi.setSystemTime(testNowMs + 86400000);
    component.refreshRevision.update(value => value + 1);
    expect(component.overviewEndDate()).toBe(localCalendarDate());
    component.metricDetailOpen.set(true); fixture.detectChanges();
    vi.setSystemTime(testNowMs + 2 * 86400000);
    component.showOverview();
    expect(component.overviewEndDate()).toBe(localCalendarDate());
  });
  it('includes providers discovered by overview cards in Sources without claiming a selected-metric absence', async () => {
    await createComponent();
    const overview = fixture.debugElement.query(By.directive(HealthCategoryOverviewStubComponent)).componentInstance as HealthCategoryOverviewStubComponent;
    overview.providersObserved.emit({ uid: 'user-1', providers: [HEALTH_PROVIDERS.QuantifiedSelf] });
    expect(component.workspaceSourceOptions().find(option => option.provider === HEALTH_PROVIDERS.QuantifiedSelf)?.hasDataInView).toBeNull();
    expect(haptics.selection).not.toHaveBeenCalled();
    overview.providersObserved.emit({ uid: 'other-user', providers: [HEALTH_PROVIDERS.WahooAPI] });
    expect(component.workspaceSourceOptions().some(option => option.provider === HEALTH_PROVIDERS.WahooAPI)).toBe(false);
  });

  it('pins the selected metric with its range length and views existing tiles without changing them', async () => {
    await createComponent(undefined, '90d', {}, 'steps');
    const user = component.dashboardUser()!;
    user.settings.dashboardSettings = { tiles: [] } as never;
    await component.addToDashboard();
    expect(component.dashboardLibrary.healthSettings()).toMatchObject({ metric: 'steps', range: '90d' });
    expect(component.dashboardLibrary.pinnedFromHealth()).toBe(true);
    expect(component.dashboardLibrary.activeLane()).toBe('section:health');
    expect(updateHealthWorkspacePreferences).not.toHaveBeenCalled();
    const existing = structuredClone(getDashboardChartCatalog().find(entry => entry.definition.id === 'health:steps')!.tile);
    existing['healthMetric'] = { metric: 'steps', range: '14d', sourceKey: 'explicit-source' };
    user.settings.dashboardSettings.tiles = [existing];
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    await component.addToDashboard();
    expect(navigate).toHaveBeenCalledWith(['/dashboard'], { queryParams: { healthMetric: 'steps' } });
    expect(existing['healthMetric']).toEqual({ metric: 'steps', range: '14d', sourceKey: 'explicit-source' });
  });

  it('reveals a hidden existing chart before navigating without announcing another chart addition', async () => {
    await createComponent(undefined, '90d', {}, 'steps');
    const user = component.dashboardUser()!;
    const existing = structuredClone(getDashboardChartCatalog().find(entry => entry.definition.id === 'health:steps')!.tile);
    user.settings.dashboardSettings = { tiles: [existing], hiddenSections: ['kpi', 'section:health'] };
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    const notice = vi.spyOn(TestBed.inject(MatSnackBar), 'open');
    const save = TestBed.inject(DashboardConfigurationService).save;
    await component.addToDashboard();
    expect(save).toHaveBeenCalledOnce();
    expect(user.settings.dashboardSettings.hiddenSections).toEqual(['kpi']);
    expect(user.settings.dashboardSettings.tiles).toEqual([existing]);
    expect(navigate).toHaveBeenCalledWith(['/dashboard'], { queryParams: { healthMetric: 'steps' } });
    expect(notice).not.toHaveBeenCalledWith('Chart added to dashboard', 'Undo', expect.anything());
    expect(haptics.selection).toHaveBeenCalledOnce(); expect(haptics.success).toHaveBeenCalledOnce();
  });

  it('keeps a hidden dashboard chart and the current page when revealing it fails', async () => {
    await createComponent(undefined, '90d', {}, 'steps');
    const user = component.dashboardUser()!;
    const existing = structuredClone(getDashboardChartCatalog().find(entry => entry.definition.id === 'health:steps')!.tile);
    user.settings.dashboardSettings = { tiles: [existing], hiddenSections: ['section:health'] };
    vi.mocked(TestBed.inject(DashboardConfigurationService).save).mockRejectedValueOnce(new Error('offline'));
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    const notice = vi.spyOn(TestBed.inject(MatSnackBar), 'open');
    await component.addToDashboard();
    expect(navigate).not.toHaveBeenCalled();
    expect(user.settings.dashboardSettings.hiddenSections).toEqual(['section:health']);
    expect(notice).toHaveBeenCalledWith('offline', 'Dismiss', { duration: 6000 });
    expect(haptics.error).toHaveBeenCalledOnce(); expect(haptics.success).not.toHaveBeenCalled();
  });

  it('shows busy feedback until an existing chart has been revealed and opened', async () => {
    await createComponent(undefined, '90d', {}, 'steps');
    const user = component.dashboardUser()!;
    const existing = structuredClone(getDashboardChartCatalog().find(entry => entry.definition.id === 'health:steps')!.tile);
    user.settings.dashboardSettings = { tiles: [existing], hiddenSections: ['section:health'] };
    component.dashboardLibrary.changed$.next(null); fixture.detectChanges();
    let finish!: () => void;
    vi.mocked(TestBed.inject(DashboardConfigurationService).save).mockReturnValueOnce(new Promise<void>(resolve => finish = resolve));
    vi.spyOn(router, 'navigate').mockResolvedValue(true);
    const pending = component.addToDashboard(); await Promise.resolve(); fixture.detectChanges();
    const button = requireTestElement(fixture.nativeElement.querySelector('.health-dashboard-action'), HTMLButtonElement);
    expect(button.disabled).toBe(true); expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.getAttribute('aria-label')).toBe('Opening chart on dashboard');
    expect(button.querySelector('mat-spinner')).not.toBeNull();
    finish(); await pending; fixture.detectChanges();
    expect(button.disabled).toBe(false); expect(button.querySelector('mat-spinner')).toBeNull();
    expect(button.getAttribute('aria-label')).toBe('View on dashboard');
  });

  it('ignores repeated and late hidden-chart navigation after the Health account changes', async () => {
    await createComponent(undefined, '90d', {}, 'steps');
    const user = component.dashboardUser()!;
    const existing = structuredClone(getDashboardChartCatalog().find(entry => entry.definition.id === 'health:steps')!.tile);
    user.settings.dashboardSettings = { tiles: [existing], hiddenSections: ['section:health'] };
    let finish!: () => void;
    const save = vi.mocked(TestBed.inject(DashboardConfigurationService).save);
    save.mockReturnValueOnce(new Promise<void>(resolve => finish = resolve));
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    const pending = component.addToDashboard(); await Promise.resolve();
    await component.addToDashboard(); expect(save).toHaveBeenCalledOnce();
    setCurrentUserID('user-2'); fixture.detectChanges(); await fixture.whenStable();
    finish(); await pending;
    expect(navigate).not.toHaveBeenCalledWith(['/dashboard'], expect.anything());
    expect(user.settings.dashboardSettings.hiddenSections).toEqual(['section:health']);
    expect(haptics.success).not.toHaveBeenCalled();
  });

  it('does not reseed a retained draft when switching previews is cancelled', async () => {
    await createComponent(undefined, '90d', {}, 'steps');
    const user = component.dashboardUser()!;
    user.settings.dashboardSettings = { tiles: [] } as never;
    const entry = getDashboardChartCatalog().find(item => item.definition.id === 'health:resting_heart_rate')!;
    await component.dashboardLibrary.select(user, entry);
    component.dashboardLibrary.updateHealthSettings({ metric: 'resting_heart_rate', range: '14d', sourceKey: 'chosen-reading' });
    const before = component.dashboardLibrary.draft();
    vi.spyOn(component.dashboardLibrary, 'select').mockResolvedValue(false);
    await component.addToDashboard();
    expect(component.dashboardLibrary.draft()).toBe(before);
    expect(component.dashboardLibrary.pinnedFromHealth()).toBe(false);
  });

  it('clears dashboard drafts and ignores late pinning when the Health owner changes', async () => {
    await createComponent(undefined, '90d', {}, 'steps');
    const user = component.dashboardUser()!;
    user.settings.dashboardSettings = { tiles: [] } as never;
    await component.addToDashboard();
    expect(component.dashboardLibrary.draft()).not.toBeNull();
    let finish!: (selected: boolean) => void;
    vi.spyOn(component.dashboardLibrary, 'select').mockImplementation(() => new Promise(resolve => finish = resolve));
    const pending = component.addToDashboard();
    setCurrentUserID('user-2'); fixture.detectChanges(); await fixture.whenStable();
    expect(component.dashboardLibrary.draft()).toBeNull();
    expect(component.dashboardLibrary.activeLane()).toBeNull();
    finish(true); await pending;
    expect(component.dashboardLibrary.pinnedFromHealth()).toBe(false);
    expect(component.dashboardLibrary.activeLane()).toBeNull();
  });

  it('offers Undo after a Health pin and updates the dashboard state without changing Health preferences', async () => {
    await createComponent();
    const user = component.dashboardUser()!;
    user.settings.dashboardSettings = { tiles: [] } as never;
    const action = new Subject<void>();
    const snack = vi.spyOn(TestBed.inject(MatSnackBar), 'open').mockReturnValue({ onAction: () => action } as never);
    const undo = vi.spyOn(component.dashboardLibrary, 'undo').mockResolvedValue(undefined);
    component.dashboardLibrary.undoAvailable.set(true);
    component.dashboardLibrary.changed$.next(0);
    expect(snack).toHaveBeenCalledWith('Chart added to dashboard', 'Undo', { duration: 7000 });
    action.next(); await Promise.resolve();
    expect(undo).toHaveBeenCalledWith(user);
    expect(updateHealthWorkspacePreferences).not.toHaveBeenCalled();
  });

  it('keeps initialization, saved-view hydration, and sync refreshes silent', async () => {
    await createComponent();
    hydrateSavedMetric(HEALTH_METRIC_IDS.Steps);
    hydrateSavedRange('14d');
    syncStates.next([{ provider: HEALTH_PROVIDERS.GarminAPI, status: HEALTH_SYNC_STATUSES.Ready, updatedAtMs: 2 }]);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(haptics.selection).not.toHaveBeenCalled();
    expect(haptics.success).not.toHaveBeenCalled();
    expect(haptics.error).not.toHaveBeenCalled();
  });

  it('provides one selection pulse for metric, range, source, and window actions, but none for no-ops', async () => {
    await createComponent();
    const host = requireTestElement(fixture.nativeElement, HTMLElement);
    component.selectMetric(component.routeState().metric);
    component.selectRange(component.routeState().range);
    component.showAllProviders();
    component.jumpToToday();
    host.querySelector<HTMLButtonElement>('.health-window-newer')!.click();
    expect(haptics.selection).not.toHaveBeenCalled();

    host.querySelector<HTMLButtonElement>('.health-mobile-metric-title')!.click();
    expect(haptics.selection).toHaveBeenCalledTimes(1);
    metricsDismissed.next(HEALTH_METRIC_IDS.Steps);
    expect(haptics.selection).toHaveBeenCalledTimes(2);
    fixture.detectChanges();
    await fixture.whenStable();
    host.querySelector<HTMLButtonElement>('button[aria-label="14 days"]')!.click();
    expect(haptics.selection).toHaveBeenCalledTimes(3);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    component.toggleProvider(HEALTH_PROVIDERS.GarminAPI);
    expect(haptics.selection).toHaveBeenCalledTimes(4);
    component.showAllProviders();
    expect(haptics.selection).toHaveBeenCalledTimes(5);
    host.querySelector<HTMLButtonElement>('.health-window-older')!.click();
    fixture.detectChanges();
    expect(haptics.selection).toHaveBeenCalledTimes(6);
    host.querySelector<HTMLButtonElement>('.health-window-today')!.click();
    expect(haptics.selection).toHaveBeenCalledTimes(7);
  });

  it('uses the mobile title picker without a duplicate form field and saves through existing preferences', async () => {
    await createComponent(undefined, '14d');
    const host = requireTestElement(fixture.nativeElement, HTMLElement);
    expect(host.querySelector('.health-mobile-metric-selector')).toBeNull();
    expect(host.querySelector('.health-explorer mat-select')).toBeNull();
    expect(host.querySelector('.health-metric-list')).toBeNull();
    const trigger = host.querySelector<HTMLButtonElement>('.health-mobile-metric-title')!;
    expect(trigger.closest('h2')?.id).toBe('health-detail-title');
    expect(trigger.getAttribute('aria-haspopup')).toBe('dialog');
    trigger.click(); component.openMetricPicker();
    fixture.detectChanges();
    expect(openBottomSheet).toHaveBeenCalledOnce();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(openBottomSheet).toHaveBeenCalledWith(HealthMetricsBottomSheetComponent, expect.objectContaining({
      autoFocus: 'first-tabbable', restoreFocus: true, data: expect.objectContaining({ selected: component.selectedMetric() }),
    }));
    metricsDismissed.next('sleep');
    fixture.detectChanges(); await fixture.whenStable();
    expect(component.routeState()).toMatchObject({ metric: 'sleep', range: '14d' });
    expect(updateHealthWorkspacePreferences).toHaveBeenCalledWith('user-1', expect.objectContaining({ metric: 'sleep', range: '14d' }));
    expect(component.metricPickerOpen()).toBe(false);
    expect(haptics.selection).toHaveBeenCalledTimes(2);
  });

  it('does not save cancelled, unchanged, unavailable or unauthenticated metric choices', async () => {
    await createComponent();
    component.openMetricPicker(); metricsDismissed.next(undefined);
    component.openMetricPicker(); metricsDismissed.next(component.selectedMetric());
    component.openMetricPicker(); metricsDismissed.next('not-a-metric' as HealthWorkspaceMetricSelection);
    expect(updateHealthWorkspacePreferences).not.toHaveBeenCalled();
    expect(haptics.selection).toHaveBeenCalledTimes(3);
    setCurrentUserID(''); fixture.detectChanges(); await fixture.whenStable();
    component.openMetricPicker();
    expect(openBottomSheet).toHaveBeenCalledTimes(3);
  });

  it.each(['metric', 'window', 'account', 'destroy'] as const)('rejects a late metric choice after a %s change', async change => {
    await createComponent();
    component.openMetricPicker();

    if (change === 'metric') component.selectMetric(HEALTH_METRIC_IDS.Steps);

    if (change === 'window') component.navigateWindow('older');

    if (change === 'account') setCurrentUserID('user-2');

    if (change === 'destroy') fixture.destroy();
    else { fixture.detectChanges(); await fixture.whenStable(); }

    expect(dismissBottomSheet).toHaveBeenCalledOnce();
    const selected = component.selectedMetric();
    haptics.selection.mockClear(); updateHealthWorkspacePreferences.mockClear();
    metricsDismissed.next('sleep');
    expect(component.selectedMetric()).toBe(selected);
    expect(haptics.selection).not.toHaveBeenCalled();
    expect(updateHealthWorkspacePreferences).not.toHaveBeenCalled();
  });

  it('wires highlight selection, Sleep chart gestures, and mouse/keyboard observation disclosure', async () => {
    await createComponent();
    const host = requireTestElement(fixture.nativeElement, HTMLElement);
    host.querySelector<HTMLButtonElement>('[aria-label="Open Sleep"]')!.click();
    expect(haptics.selection).toHaveBeenCalledTimes(1);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.debugElement.query(By.directive(SleepTrendStubComponent)).componentInstance.mobileTapFeedbackOptions)
      .toEqual(DASHBOARD_ECHARTS_MOBILE_TAP_FEEDBACK_OPTIONS);
    const header = host.querySelector<HTMLElement>('mat-expansion-panel-header')!;
    header.click();
    expect(haptics.selection).toHaveBeenCalledTimes(2);
    header.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
    expect(haptics.selection).toHaveBeenCalledTimes(3);
  });

  it('defaults to Resting heart rate for 30 days and keeps priority cards in product order', async () => {
    await createComponent();

    expect(component.routeState()).toMatchObject({
      metric: HEALTH_METRIC_IDS.RestingHeartRate,
      range: '30d',
      endDate: todayDate,
    });
    expect(component.priorityCards().map(card => card.label)).toEqual(['Sleep', 'Today’s heart rate', 'HRV']);
    const prioritySection = requireTestElement(fixture.nativeElement, HTMLElement).querySelector('.health-priority-section');
    expect(prioritySection?.textContent).toContain('Highlights');
    expect(prioritySection?.textContent).not.toContain('Last 30 days');
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('#health-detail-title')?.textContent).toContain('Resting heart rate');
    expect(fixture.debugElement.query(By.directive(HealthMetricChartStubComponent)).componentInstance.fillHeight).toBe(true);
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('.health-priority-grid')?.tagName).toBe('DIV');
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelectorAll('.health-priority-card app-compact-row')).toHaveLength(2);
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelectorAll('.health-priority-card')).toHaveLength(2);
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('.health-priority-card mat-card-header')).toBeNull();
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('.health-priority-card mat-card-actions')).toBeNull();
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('.health-explorer')?.classList).not.toContain('qs-glass-card-panel');
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('.health-sync-footer')).toBeNull();
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('.qs-page-header__title-row .health-sources-button')).not.toBeNull();
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('.health-sync-card')).toBeNull();
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('a[href="/dashboard"]')).toBeNull();

    const connectivityLinks = requireTestElement(fixture.nativeElement, HTMLElement).querySelectorAll(
      'a[aria-label="Manage Health connections in Connectivity"]',
    );

    expect(connectivityLinks).toHaveLength(0);
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector(
      'app-page-header a[aria-label="Manage Health connections in Connectivity"]',
    )).toBeNull();
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('.health-metric-list')).toBeNull();
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelectorAll('.health-priority-card .compact-row__icon > mat-icon')).toHaveLength(2);
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('.health-priority-card-selected')).toBeNull();
    expect(Array.from(
      requireTestElement(fixture.nativeElement, HTMLElement).querySelectorAll('.health-priority-open-button'),
    ).every(button => button.getAttribute('aria-pressed') === null)).toBe(true);
    expect(fixture.debugElement.queryAll(By.css(
      '.health-priority-card app-service-source-icon',
    ))).toHaveLength(0);

    const prioritySourceLabels = Array.from(
      requireTestElement(fixture.nativeElement, HTMLElement).querySelectorAll('.health-priority-source-label'),
    );

    expect(prioritySourceLabels.length).toBeGreaterThan(0);
    expect(prioritySourceLabels.some(label => label.textContent?.trim() === 'Garmin')).toBe(true);
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelectorAll('.health-priority-chart-source')).toHaveLength(1);
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelectorAll('.health-priority-source-tabs [role="tab"]')).toHaveLength(2);
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('[aria-label="Open HRV"]')).toBeNull();
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('.health-priority-grid')?.classList)
      .toContain('health-priority-grid-single');
    const sleepDetails = requireTestElement(fixture.nativeElement, HTMLElement).querySelector('.health-priority-card:first-child')?.textContent;
    expect(sleepDetails).toContain('Score86');
    expect(sleepDetails).toContain('Sleep HRV58 ms');
    expect(sleepDetails).toContain('Average sleep HR52 bpm');
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelectorAll('app-health-sleep-stage-summary')).toHaveLength(1);
    expect(sleepDetails).toContain('Sleep stages');
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('.health-provider-filters')).toBeNull();
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('mat-chip-listbox')).toBeNull();
    expect(router.url).not.toContain('?');
    expect(updateHealthWorkspacePreferences).not.toHaveBeenCalled();
    expect(loadMetricRange).toHaveBeenCalledWith('user-1', expect.objectContaining({
      metricId: HEALTH_METRIC_IDS.HeartRate,
      includeSamples: true,
    }));
    expect(loadMetricRange).toHaveBeenCalledWith('user-1', expect.objectContaining({
      metricId: HEALTH_METRIC_IDS.HeartRateVariability,
      includeSamples: false,
    }));
  }, 10_000);

  it('opens the source sheet from the title and keeps range selection beside the chart', async () => {
    await createComponent();
    const button = requireTestElement(fixture.nativeElement.querySelector('.health-sources-button'), HTMLButtonElement);
    expect(button.closest('.qs-page-header__title-row')).not.toBeNull();
    expect(button.getAttribute('aria-label')).toContain('Health sources: All sources');
    expect(fixture.nativeElement.querySelector('.health-mobile-view-options')).toBeNull();
    expect(fixture.nativeElement.querySelector('.health-range-menu-button').closest('.health-window-navigation')).not.toBeNull();
    button.click();
    component.openSources();
    expect(openBottomSheet).toHaveBeenCalledOnce();
    expect(openBottomSheet).toHaveBeenCalledWith(HealthSourcesBottomSheetComponent, expect.objectContaining({
      ariaLabel: 'Health sources', restoreFocus: true,
      data: expect.objectContaining({ providers: component.workspaceSourceOptions(), syncStatus: 'ready' }),
    }));
    expect(haptics.selection).toHaveBeenCalledOnce();
    sourcesDismissed.next(undefined);
    expect(component.sourcesOpen()).toBe(false);
    expect(updateHealthWorkspacePreferences).not.toHaveBeenCalled();
  });

  it('applies sources to Highlights and the explorer without changing preferences or fetching data', async () => {
    await createComponent();
    const loads = loadMetricRange.mock.calls.length;
    component.openSources();
    sourcesDismissed.next({ providers: [HEALTH_PROVIDERS.GarminAPI] });
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.routeState().range).toBe('30d');
    expect(component.effectiveProviderFilters()).toEqual([HEALTH_PROVIDERS.GarminAPI]);
    expect(component.visiblePriorityCards().flatMap(card => [...card.rows, ...card.chartSeries])
      .every(item => item.provider === HEALTH_PROVIDERS.GarminAPI)).toBe(true);
    expect(component.metricView().series.every(series => series.provider === HEALTH_PROVIDERS.GarminAPI)).toBe(true);
    expect(updateHealthWorkspacePreferences).not.toHaveBeenCalled();
    expect(loadMetricRange).toHaveBeenCalledTimes(loads);
    expect(component.sourcesButtonLabel()).toBe('Sources · 1');
    expect(haptics.selection).toHaveBeenCalledTimes(2);
  });

  it('does not substitute other providers when the selected source has no data', async () => {
    await createComponent();
    component.selectedProviders.set([HEALTH_PROVIDERS.QuantifiedSelf]);
    fixture.detectChanges();
    expect(component.effectiveProviderFilters()).toEqual([HEALTH_PROVIDERS.QuantifiedSelf]);
    expect(component.metricView().series).toEqual([]);
    expect(component.visiblePriorityCards()).toEqual([]);
    expect(fixture.nativeElement.textContent).toContain('No readings from your selected sources');
    component.selectMetric('sleep');
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.filteredSleepSessions()).toEqual([]);
    component.showAllProviders();
    expect(component.filteredSleepSessions().length).toBeGreaterThan(0);
  });

  it('keeps provider choices discovered in another metric until the account changes', async () => {
    await createComponent(async metric => ({
      ...rangeLoad(metric),
      providers: metric === HEALTH_METRIC_IDS.BodyWeight ? [HEALTH_PROVIDERS.QuantifiedSelf] : rangeLoad(metric).providers,
    }));
    component.selectMetric(HEALTH_METRIC_IDS.BodyWeight);
    fixture.detectChanges();
    await fixture.whenStable();
    component.selectMetric(HEALTH_METRIC_IDS.RestingHeartRate);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.workspaceSourceOptions().map(option => option.provider)).toContain(HEALTH_PROVIDERS.QuantifiedSelf);
    component.selectedProviders.set([HEALTH_PROVIDERS.QuantifiedSelf]);
    setCurrentUserID('user-2');
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.selectedProviders()).toEqual([]);
    expect(component.workspaceSourceOptions().map(option => option.provider)).not.toContain(HEALTH_PROVIDERS.QuantifiedSelf);
  });

  it('keeps an unchanged source Apply silent', async () => {
    await createComponent();
    component.openSources();
    sourcesDismissed.next({ providers: null });
    expect(haptics.selection).toHaveBeenCalledOnce();
    component.openSources();
    sourcesDismissed.next({ providers: [] });
    expect(haptics.selection).toHaveBeenCalledTimes(2);
    expect(updateHealthWorkspacePreferences).not.toHaveBeenCalled();
  });

  it.each(['metric', 'window', 'account', 'destroy'] as const)('rejects a late source draft after a %s change', async change => {
    await createComponent();
    component.openSources();

    if (change === 'metric') component.selectMetric(HEALTH_METRIC_IDS.Steps);

    if (change === 'window') component.navigateWindow('older');

    if (change === 'account') setCurrentUserID('user-2');

    if (change === 'destroy') fixture.destroy();
    else { fixture.detectChanges(); await fixture.whenStable(); }

    expect(dismissBottomSheet).toHaveBeenCalledOnce();
    haptics.selection.mockClear();
    sourcesDismissed.next({ providers: [HEALTH_PROVIDERS.GarminAPI] });
    expect(component.selectedProviders()).toEqual([]);
    expect(haptics.selection).not.toHaveBeenCalled();
  });

  it('keeps sources independent from range changes, including during loading', async () => {
    await createComponent();
    component.selectedProviders.set([HEALTH_PROVIDERS.GarminAPI]);
    component.selectedHealthStatus.set('loading');
    component.openSources();
    expect(openBottomSheet.mock.calls[0][1].data.providers.length).toBeGreaterThan(0);
    sourcesDismissed.next({ providers: null });
    component.selectRange('14d');
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.selectedProviders()).toEqual([HEALTH_PROVIDERS.GarminAPI]);
    expect(updateHealthWorkspacePreferences).toHaveBeenCalledWith('user-1', {
      metric: HEALTH_METRIC_IDS.RestingHeartRate, range: '14d',
    });
  });

  it('uses a Material range menu with checked selection and semantic haptics', async () => {
    await createComponent();
    fixture.nativeElement.querySelector('.health-range-menu-button').click();
    fixture.detectChanges();
    await fixture.whenStable();
    const choices = Array.from(document.querySelectorAll<HTMLButtonElement>('.qs-menu-panel [role="menuitemradio"]'));
    expect(choices).toHaveLength(5);
    expect(choices.find(choice => choice.textContent?.includes('30 days'))?.getAttribute('aria-checked')).toBe('true');
    choices.find(choice => choice.textContent?.includes('14 days'))?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.routeState().range).toBe('14d');
    expect(haptics.selection).toHaveBeenCalledTimes(2);
  });

  it('opens highlight metrics without styling the highlight as selected', async () => {
    await createComponent();
    const host = requireTestElement(fixture.nativeElement, HTMLElement);
    const openHeartRate = host.querySelector<HTMLButtonElement>('[aria-label="Open Today’s heart rate"]');
    const heading = host.querySelector<HTMLElement>('#health-detail-title')!;
    heading.scrollIntoView = vi.fn();

    openHeartRate?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component.routeState().metric).toBe(HEALTH_METRIC_IDS.HeartRate);
    expect(host.querySelector('.health-priority-card-selected')).toBeNull();
    expect(openHeartRate?.getAttribute('aria-pressed')).toBeNull();
    expect(component.metricDetailOpen()).toBe(true);
    expect(document.activeElement).toBe(heading);
    expect(heading.scrollIntoView).not.toHaveBeenCalled();
    expect(haptics.selection).toHaveBeenCalledTimes(1);

    // Returning to All and reopening the same metric must still focus its chart.
    host.querySelector<HTMLButtonElement>('.health-back-overview')!.click();
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(host.querySelector<HTMLElement>('app-health-category-overview')!.hidden).toBe(false);
    openHeartRate?.click();
    fixture.detectChanges(); await fixture.whenStable();
    expect(document.activeElement).toBe(heading);
    expect(heading.scrollIntoView).not.toHaveBeenCalled();
    expect(haptics.selection).toHaveBeenCalledTimes(3);
    expect(component.selectedRange()).toBe('30d');
  });

  it('removes unavailable highlights instead of rendering empty cards', async () => {
    await createComponent(metricId => Promise.resolve(rangeLoad(
      metricId,
      metricId === HEALTH_METRIC_IDS.HeartRateVariability,
    )), undefined, {
      sleepSessions: [sleepSession({ vitals: { averageHeartRateBpm: 52 } })],
    });

    expect(component.visiblePriorityCards().map(card => card.label)).toEqual(['Sleep', 'Today’s heart rate']);

    const cards = Array.from(
      requireTestElement(fixture.nativeElement, HTMLElement).querySelectorAll<HTMLElement>('.health-priority-card'),
    );

    expect(cards).toHaveLength(2);
    expect(cards.map(card => card.querySelector('h3')?.textContent?.trim())).toEqual(['Sleep', 'Today’s heart rate']);
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('.health-priority-grid')?.classList)
      .toContain('health-priority-grid-single');
  });

  it('surfaces normalized Sleep HRV when standalone Health HRV is unavailable', async () => {
    await createComponent(metricId => Promise.resolve(rangeLoad(
      metricId,
      metricId === HEALTH_METRIC_IDS.HeartRateVariability,
    )), undefined, {
      metricIds: [HEALTH_METRIC_IDS.HeartRate],
      sleepSessions: hrvSleepSessions(),
    }, HEALTH_METRIC_IDS.HeartRateVariability);

    expect(component.routeState().metric).toBe(HEALTH_METRIC_IDS.HeartRateVariability);
    expect(component.metricCatalogGroups().flatMap(group => group.metrics.map(metric => metric.id)))
      .toContain(HEALTH_METRIC_IDS.HeartRateVariability);
    expect(component.metricView().series).toEqual([
      expect.objectContaining({
        provider: HEALTH_PROVIDERS.GarminAPI,
        semanticVariant: 'sleep_session_average_hrv',
        semanticLabel: 'Average HRV · Sleep session · Provider summary · Provider calculated',
      }),
    ]);
    expect(component.workspaceSourceOptions().map(provider => provider.label)).toContain('Garmin');
    expect(component.sleepHrvNotice()).toContain('shown separately from other HRV measurements');
    expect(component.visiblePriorityCards().map(card => card.label)).toContain('HRV');
    const hostText = requireTestElement(fixture.nativeElement, HTMLElement).textContent;
    expect(hostText).toContain('HRV recorded during sleep is shown separately');
    expect(hostText).toContain('Sleep HRV · 14-day trend');
    expect(hostText).toContain('Building personal range');
    expect(hostText).toContain('3/14 nights');
    expect(loadMetricRange).toHaveBeenCalledWith('user-1', expect.objectContaining({
      metricId: HEALTH_METRIC_IDS.HeartRateVariability,
      startDate: component.priorityHrvHistoryStartDate,
      includeSamples: false,
    }));
    expect(
      (Date.parse(`${component.priorityHrvWindow.endDate}T00:00:00.000Z`)
        - Date.parse(`${component.priorityHrvHistoryStartDate}T00:00:00.000Z`))
      / (24 * 60 * 60 * 1000),
    ).toBe(72);
  });

  it('shows a source-specific HRV personal range after enough recorded nights', async () => {
    await createComponent(metricId => Promise.resolve(rangeLoad(
      metricId,
      metricId === HEALTH_METRIC_IDS.HeartRateVariability,
    )), undefined, {
      metricIds: [HEALTH_METRIC_IDS.HeartRate],
      sleepSessions: hrvBaselineSleepSessions(),
    });

    const host = requireTestElement(fixture.nativeElement, HTMLElement);
    const hrvCard = host.querySelector<HTMLElement>('[aria-labelledby="health-priority-card-heart_rate_variability"]');
    expect(hrvCard?.textContent).toContain('Within personal range');
    expect(hrvCard?.textContent).toContain('7-day average');
    expect(hrvCard?.textContent).toContain('60-day range');
    expect(hrvCard?.querySelector<HTMLElement>('.health-priority-range-status-dot')?.style.backgroundColor).not.toBe('');
    const setOption = TestBed.inject(EChartsLoaderService).setOption as ReturnType<typeof vi.fn>;
    let hrvChartOption: { series?: Array<{ lineStyle?: { color?: string } }> } | undefined;
    await vi.waitFor(() => {
      hrvChartOption = setOption.mock.calls
        .map(call => call[1] as { series?: Array<{ lineStyle?: { color?: string } }> })
        .find(option => option.series?.[0]?.lineStyle?.color === 'transparent');
      expect(hrvChartOption).toBeDefined();
    });
    expect(hrvChartOption?.series?.length).toBeGreaterThan(1);
    expect(hrvChartOption?.series?.slice(1).every(series => series.lineStyle?.color !== 'transparent')).toBe(true);
  });

  it('retains the HRV chart but withholds its change assessment after a failed refresh and recovers on success', async () => {
    await createComponent(metricId => Promise.resolve(rangeLoad(metricId, metricId === HEALTH_METRIC_IDS.HeartRateVariability)),
      undefined, { sleepSessions: hrvBaselineSleepSessions() });
    const previous = component.priorityHrvLoad();
    expect(component.overviewChangeSignals().find(signal => signal.id === 'heart_rate_variability')?.state).toBe('within-range');
    loadMetricRange.mockRejectedValueOnce(new Error('offline'));
    TestBed.inject(HealthMetricQueryService).invalidate('user-1');
    await component['loadPriorityMetric']('user-1', HEALTH_METRIC_IDS.HeartRateVariability,
      component.priorityHrvHistoryStartDate, component['priorityLoadGeneration'], false);
    expect(component.priorityHrvLoad()).toBe(previous);
    expect(component.priorityHrvStatus()).toBe('ready');
    expect(component.overviewChangeSignals().find(signal => signal.id === 'heart_rate_variability')?.state).toBe('unavailable');
    loadMetricRange.mockResolvedValueOnce(previous!);
    TestBed.inject(HealthMetricQueryService).invalidate('user-1');
    await component['loadPriorityMetric']('user-1', HEALTH_METRIC_IDS.HeartRateVariability,
      component.priorityHrvHistoryStartDate, component['priorityLoadGeneration'], false);
    expect(component.overviewChangeSignals().find(signal => signal.id === 'heart_rate_variability')?.state).toBe('within-range');
  });

  it('withholds overview range conclusions while evidence is missing, loading, partial or stale', async () => {
    await createComponent();
    component.priorityHrvStatus.set('ready');
    component.prioritySleepStatus.set('ready');
    component.priorityHrvLoad.set({ ...rangeLoad(HEALTH_METRIC_IDS.HeartRateVariability, false), limitReached: 'source_records' });
    expect(component.overviewChangeSignals().find(signal => signal.id === 'heart_rate_variability')?.state).toBe('unavailable');
    component.priorityHrvLoad.set(rangeLoad(HEALTH_METRIC_IDS.HeartRateVariability, false));
    component.priorityHrvLoad.update(load => load ? { ...load, result: { ...load.result,
      pageInfo: { ...load.result.pageInfo, sourceRecordAggregateComplete: false } } } : null);
    expect(component.overviewChangeSignals().find(signal => signal.id === 'heart_rate_variability')?.state).toBe('unavailable');
    component.priorityHrvLoad.set(rangeLoad(HEALTH_METRIC_IDS.HeartRateVariability, false));
    component.priorityHrvRefreshFailed.set(true);
    expect(component.overviewChangeSignals().find(signal => signal.id === 'heart_rate_variability')?.state).toBe('unavailable');
    component.priorityHrvRefreshFailed.set(false);
    component.priorityHrvRefreshing.set(true);
    expect(component.overviewChangeSignals().find(signal => signal.id === 'heart_rate_variability')?.state).toBe('loading');
    component.priorityHrvRefreshing.set(false);
    component.prioritySleepStatus.set('loading');
    expect(component.overviewChangeSignals().find(signal => signal.id === 'heart_rate_variability')?.state).toBe('loading');
    component.prioritySleepStatus.set('error');
    expect(component.overviewChangeSignals().find(signal => signal.id === 'heart_rate_variability')?.state).toBe('unavailable');
    component.prioritySleepStatus.set('ready');
    component.prioritySleepSessions.set([]);
    expect(component.overviewChangeSignals().map(signal => signal.state)).toEqual(['insufficient', 'insufficient']);
  });

  it.each([
    { hrvMs: 30, tone: 'negative', label: 'Far outside personal range' },
    { hrvMs: 51, tone: 'positive', label: 'Within personal range' },
    { hrvMs: 62, tone: 'neutral', label: 'Above personal range' },
  ])('grades every displayed HRV highlight point when an out-of-window Health summary enriches Sleep: $label', async ({ hrvMs, tone, label }) => {
    await createComponent(metricId => Promise.resolve(rangeLoad(metricId, true)));
    const accountKey = 'secret-account-nightly';
    const endTimeMs = todayStartMs + 8 * 3_600_000;

    const record = { ...sourceRecord(HEALTH_METRIC_IDS.HeartRateVariability, HEALTH_PROVIDERS.GarminAPI, hrvMs, 'nightly'),
      startTimeMs: endTimeMs - 8 * 3_600_000, endTimeMs: component.priorityHrvWindow.endTimeMs + 1,
      metrics: [{ ...metricEntry(HEALTH_METRIC_IDS.HeartRateVariability, hrvMs), semanticVariant: 'overnight_rmssd' }] };

    const current = { ...sleepSession({ endTimeMs, startTimeMs: endTimeMs - 8 * 3_600_000, vitals: { overnightHrvMs: hrvMs } }),
      healthAccountKey: accountKey, nightlyHrvSourceKey: JSON.stringify(['health',
        JSON.stringify([SLEEP_PROVIDERS.GarminAPI, sleepSession().source.providerUserId]), 'overnight_rmssd',
        'average', HEALTH_VALUE_ORIGINS.ProviderSummary, HEALTH_RECORDING_METHODS.ProviderCalculated]) };

    const previous = Array.from({ length: 23 }, (_, index) => {
      const wakeTime = endTimeMs - (index + 1) * 86_400_000;

      return { ...sleepSession({ id: `native-night-${index}`, sleepDate: localCalendarDate(wakeTime),
        startTimeMs: wakeTime - 8 * 3_600_000, endTimeMs: wakeTime, vitals: { overnightHrvMs: 50 + index % 3 } }),
        healthAccountKey: accountKey };
    });

    component.prioritySleepSessions.set([...previous, current]);
    component.priorityHrvLoad.set({ ...rangeLoad(HEALTH_METRIC_IDS.HeartRateVariability, true),
      result: projectLoadedHealthRange([record], [], { startDate: component.priorityHrvHistoryStartDate,
        endDate: component.priorityHrvWindow.endDate, metricIds: [HEALTH_METRIC_IDS.HeartRateVariability] },
        { sourceRecordsComplete: true, samplesComplete: true }),
    });
    fixture.detectChanges();
    const series = component.priorityHrvTrendSeries()[0];
    expect(series.points.at(-1)).toMatchObject({ timestampMs: endTimeMs, value: hrvMs });
    const status = component.priorityHrvChartStatuses()[series.id];
    expect(status.pointStatuses).toHaveLength(series.points.length);
    const latest = status.pointStatuses.at(-1)!;
    expect(latest).toMatchObject({ timestampMs: endTimeMs, tone, label, normalRange: expect.any(Object) });

    if (tone === 'negative') {
      expect(hrvMs).toBeLessThan(latest.normalRange!.min);
    } else if (tone === 'neutral') {
      expect(hrvMs).toBeGreaterThan(latest.normalRange!.max);
    } else {
      expect(hrvMs).toBeGreaterThanOrEqual(latest.normalRange!.min);
      expect(hrvMs).toBeLessThanOrEqual(latest.normalRange!.max);
    }
  });

  it('applies the same historical personal-range colors to the selected HRV chart', async () => {
    await createComponent(metricId => Promise.resolve(rangeLoad(
      metricId,
      metricId === HEALTH_METRIC_IDS.HeartRateVariability,
    )), undefined, {
      metricIds: [HEALTH_METRIC_IDS.HeartRate],
      sleepSessions: hrvBaselineSleepSessions(),
    }, HEALTH_METRIC_IDS.HeartRateVariability);

    const chart = fixture.debugElement.query(By.directive(HealthMetricChartStubComponent))
      .componentInstance as HealthMetricChartStubComponent;

    const sleepHrvSeries = component.metricView().series.find(series =>
      series.semanticVariant === 'sleep_session_average_hrv');

    expect(sleepHrvSeries).toBeDefined();
    expect(chart.chartStatuses[sleepHrvSeries!.id]).toMatchObject({
      label: 'Within personal range',
      normalRange: expect.any(Object),
    });
    expect(chart.chartStatuses[sleepHrvSeries!.id].pointStatuses).toHaveLength(
      sleepHrvSeries!.points.length,
    );
    expect(loadMetricRange).toHaveBeenCalledWith('user-1', {
      ...component.selectedHrvContextWindow(),
      metricId: HEALTH_METRIC_IDS.HeartRateVariability,
      includeSamples: false,
    });
  });

  it.each(['visible', 'history'])('keeps typed Sleep account identity from the %s range across the explorer baseline', async location => {
    const sessions = Array.from({ length: 74 }, (_, daysAgo) => {
      const endTimeMs = todayStartMs + 8 * 3_600_000 - daysAgo * 86_400_000;

      return sleepSession({ id: `reference-night-${daysAgo}`, sleepDate: localCalendarDate(endTimeMs),
        startTimeMs: endTimeMs - 8 * 3_600_000, endTimeMs, vitals: { averageHrvMs: 50 + daysAgo % 3 } });
    });

    await createComponent(metricId => Promise.resolve(rangeLoad(metricId, true)), '14d',
      { sleepSessions: sessions }, HEALTH_METRIC_IDS.HeartRateVariability);
    // The query service normally attaches hashes; exercise its native-only fallback after a crypto failure.
    component.selectedSleepSessions.set(sessions);
    const session = sessions[location === 'visible' ? 0 : 14];

    const reference = { ...sourceRecord(HEALTH_METRIC_IDS.HeartRateVariability, HEALTH_PROVIDERS.GarminAPI, 50, 'sleep-reference'),
      calendarDate: session.sleepDate, startTimeMs: session.startTimeMs, endTimeMs: session.endTimeMs,
      metrics: [{ kind: 'sleep_reference' as const, metricId: HEALTH_METRIC_IDS.HeartRateVariability,
        valueType: HEALTH_VALUE_TYPES.Number, aggregation: 'average', semanticVariant: 'sleep_session_average_hrv',
        origin: HEALTH_VALUE_ORIGINS.ProviderSummary, recordingMethod: HEALTH_RECORDING_METHODS.ProviderCalculated,
        quality: { status: HEALTH_QUALITY_STATUSES.Valid },
        reference: { domain: 'sleep' as const, documentId: session.id!, field: 'vitals.averageHrvMs' as const } }] };

    const load = (window: { startDate: string; endDate: string }): HealthWorkspaceRangeLoad => ({
      ...rangeLoad(HEALTH_METRIC_IDS.HeartRateVariability, true),
      result: projectLoadedHealthRange([reference], [], { ...window, metricIds: [HEALTH_METRIC_IDS.HeartRateVariability] },
        { sourceRecordsComplete: true, samplesComplete: true }),
    });

    component.selectedHealthLoad.set(load(component.selectedWindow()));
    component.selectedHrvContextHealthLoad.set(load(component.selectedHrvContextWindow()));
    fixture.detectChanges();
    const series = component.metricView().series;
    expect(series).toHaveLength(1);
    expect(series[0].sourceLabel).toBe('Garmin');
    expect(component.selectedHrvChartStatuses()[series[0].id]).toMatchObject({
      observationDayCount: 60, normalRange: expect.any(Object),
    });
    expect(component.selectedHrvChartStatuses()[series[0].id].pointStatuses.every(point => point.normalRange !== null)).toBe(true);
  });

  it('passes incomplete nightly HRV reads through to the detail chart', async () => {
    await createComponent(undefined, '30d', {}, HEALTH_METRIC_IDS.HeartRateVariability);

    const chart = fixture.debugElement.query(By.directive(HealthMetricChartStubComponent))
      .componentInstance as HealthMetricChartStubComponent;

    expect(chart.stabilityWindow?.readComplete).toBe(true);

    const load = component.selectedHealthLoad()!;
    component.selectedHealthLoad.set({
      ...load,
      limitReached: 'source_records',
      result: { ...load.result, pageInfo: { ...load.result.pageInfo, sourceRecordAggregateComplete: false } },
    });
    fixture.detectChanges();

    expect(chart.series.length).toBeGreaterThan(0);
    expect(chart.stabilityWindow?.readComplete).toBe(false);
  });

  it('restores account preferences and records metric switches in the URL while keeping the range account-owned', async () => {
    await createComponent(undefined, '90d', {}, HEALTH_METRIC_IDS.Steps);

    expect(component.routeState().metric).toBe(HEALTH_METRIC_IDS.Steps);
    expect(component.routeState().range).toBe('90d');
    component.selectMetric(HEALTH_METRIC_IDS.HeartRateVariability);
    await fixture.whenStable();
    component.selectRange('14d');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component.routeState().range).toBe('14d');
    expect(updateHealthWorkspacePreferences).toHaveBeenLastCalledWith('user-1', {
      metric: HEALTH_METRIC_IDS.HeartRateVariability,
      range: '14d',
    });
    expect(router.parseUrl(router.url).queryParamMap.get('metric')).toBe(HEALTH_METRIC_IDS.HeartRateVariability);
    expect(router.parseUrl(router.url).queryParamMap.has('range')).toBe(false);
    expect(component.isSavingPreferences()).toBe(false);
  });

  it('loads and remembers the 1d sample-enabled window', async () => {
    await createComponent();

    component.selectRange('today');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component.routeState().range).toBe('today');
    expect(component.selectedWindow()).toMatchObject({
      startDate: todayDate,
      endDate: todayDate,
      dayCount: 1,
      includeSamples: true,
    });

    const explicitTodayLabel = new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(`${todayDate}T00:00:00.000Z`));

    expect(component.selectedWindow().label).toBe(`Today · ${explicitTodayLabel}`);
    expect(component.detailSubtitle()).toBe(component.selectedWindow().label);
    expect(component.ranges[0]).toMatchObject({ range: 'today', label: '1 day', buttonLabel: '1d' });
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('.health-range-selector')?.textContent).toContain('1d');
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('button[aria-label="1 day"]')?.textContent).toContain('1d');
    expect(updateHealthWorkspacePreferences).toHaveBeenCalledWith('user-1', {
      metric: HEALTH_METRIC_IDS.RestingHeartRate,
      range: 'today',
    });
    expect(loadMetricRange.mock.calls.some(([, request]) => request.startDate === todayDate
      && request.endDate === todayDate
      && request.includeSamples === true)).toBe(true);
    expect(router.url).not.toContain('?');
  });

  it('identifies one-day history and jumps back to today without changing saved range', async () => {
    await createComponent();

    component.selectRange('today');
    await fixture.whenStable();
    component.navigateWindow('older');
    fixture.detectChanges();

    const yesterdayDate = new Date(
      Date.parse(`${todayDate}T00:00:00.000Z`) - (24 * 60 * 60 * 1000),
    ).toISOString().slice(0, 10);

    expect(component.selectedEndDate()).toBe(yesterdayDate);
    expect(component.selectedWindow().label).toMatch(/^Yesterday · /);

    const todayButton = requireTestElement(fixture.nativeElement, HTMLElement)
      .querySelector<HTMLButtonElement>('[aria-label="Jump to today"]');

    expect(todayButton).not.toBeNull();
    expect(todayButton?.closest('.health-detail-window')).not.toBeNull();
    expect(todayButton?.closest('.health-window-navigation')).toBeNull();
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelectorAll('.health-window-navigation > button'))
      .toHaveLength(3);

    todayButton?.click();
    fixture.detectChanges();

    expect(component.selectedEndDate()).toBe(todayDate);
    expect(component.selectedWindow().label).toMatch(/^Today · /);
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('[aria-label="Jump to today"]')).toBeNull();
    expect(updateHealthWorkspacePreferences).toHaveBeenLastCalledWith('user-1', {
      metric: HEALTH_METRIC_IDS.RestingHeartRate,
      range: 'today',
    });
  });

  it('shows only metrics with stored history and falls back from an unavailable default', async () => {
    await createComponent(undefined, undefined, {
      metricIds: [
        HEALTH_METRIC_IDS.Steps,
        HEALTH_METRIC_IDS.HeartRate,
        HEALTH_METRIC_IDS.BodyWeight,
        HEALTH_METRIC_IDS.Vo2Max,
      ],
      hasSleep: false,
    });

    const host = requireTestElement(fixture.nativeElement, HTMLElement);
    const overview = fixture.debugElement.query(By.directive(HealthCategoryOverviewStubComponent)).componentInstance as HealthCategoryOverviewStubComponent;
    const metricLabels = (overview.groups as ReturnType<typeof component.metricCatalogGroups>).flatMap(group => group.metrics.map(metric => metric.label));
    expect(metricLabels).toEqual(['Heart rate', 'Steps', 'Body weight', 'VO2 max']);
    expect(host.textContent).not.toContain('Sleep overview');
    expect(host.textContent).not.toContain('Resting heart rate');
    expect(component.routeState().metric).toBe(HEALTH_METRIC_IDS.HeartRate);
    expect(requireTestElement(host.querySelector('[aria-label="Open Today’s heart rate"]'), HTMLButtonElement).disabled).toBe(false);
    expect(host.querySelector('[aria-label="Open Sleep"]')).toBeNull();
    expect(host.querySelector('[aria-label="Open HRV"]')).toBeNull();
  });

  it('keeps the verified metric catalog filtered while a saved metric preference echoes back', async () => {
    await createComponent(undefined, undefined, {
      metricIds: [HEALTH_METRIC_IDS.HeartRate, HEALTH_METRIC_IDS.Steps],
      hasSleep: false,
    });

    const initialLabels = component.metricCatalogGroups().flatMap(group => group.metrics.map(metric => metric.label));
    expect(initialLabels).toEqual(['Heart rate', 'Steps', 'Body weight', 'VO2 max']);
    expect(component.showSleepMetric()).toBe(false);

    let resolveUnexpectedAvailabilityLoad: (metricIds: HealthMetricId[]) => void;

    const unexpectedAvailabilityLoad = new Promise<HealthMetricId[]>(resolve => {
      resolveUnexpectedAvailabilityLoad = resolve;
    });

    loadAvailableMetricIds.mockImplementationOnce(() => unexpectedAvailabilityLoad);

    component.selectMetric(HEALTH_METRIC_IDS.Steps);
    hydrateSavedMetric(HEALTH_METRIC_IDS.Steps);
    fixture.detectChanges();

    expect(loadAvailableMetricIds).toHaveBeenCalledTimes(1);
    expect(component.healthMetricAvailabilityStatus()).toBe('ready');
    expect(component.sleepMetricAvailabilityStatus()).toBe('ready');
    expect(component.metricCatalogGroups().flatMap(group => group.metrics.map(metric => metric.id))).toEqual([
      HEALTH_METRIC_IDS.HeartRate,
      HEALTH_METRIC_IDS.Steps,
      HEALTH_METRIC_IDS.BodyWeight,
      HEALTH_METRIC_IDS.Vo2Max,
    ]);
    expect(component.showSleepMetric()).toBe(false);

    resolveUnexpectedAvailabilityLoad!([]);
  });

  it('discovers Suunto duration and score from loaded Sleep sessions without Health records', async () => {
    await createComponent(metric => Promise.resolve(rangeLoad(metric, true)), undefined, {
      metricIds: [], hasSleep: true,
      sleepSessions: [sleepSession({ source: { provider: SLEEP_PROVIDERS.SuuntoApp, providerUserId: 'suunto-account', sourceSessionKey: 'night' } })],
    });
    expect(component.availableMetricSelections()).toContain(HEALTH_METRIC_IDS.SleepDuration);
    expect(component.availableMetricSelections()).toContain(HEALTH_METRIC_IDS.SleepScore);
    component.selectedSleepSessions.set([]);
    component.prioritySleepSessions.set([]);
    fixture.detectChanges();
    expect(component.availableMetricSelections()).toContain(HEALTH_METRIC_IDS.SleepDuration);
    expect(component.availableMetricSelections()).toContain(HEALTH_METRIC_IDS.SleepScore);
    setCurrentUserID('another-owner');
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(component.availableMetricSelections()).not.toContain(HEALTH_METRIC_IDS.SleepDuration);
    expect(component.availableMetricSelections()).not.toContain(HEALTH_METRIC_IDS.SleepScore);
  });

  it.each([HEALTH_METRIC_IDS.SleepDuration, HEALTH_METRIC_IDS.SleepScore, HEALTH_METRIC_IDS.HeartRate,
    HEALTH_METRIC_IDS.RestingHeartRate, HEALTH_METRIC_IDS.BloodOxygenSaturation, HEALTH_METRIC_IDS.RespirationRate])(
    'shows and discovers %s from Sleep without Health records, respecting the provider filter', async metric => {
      await createComponent(id => Promise.resolve(rangeLoad(id, true)), '30d', {
        metricIds: [], hasSleep: true, sleepSessions: [sleepSession({
          source: { provider: SLEEP_PROVIDERS.SuuntoApp, providerUserId: 'suunto', sourceSessionKey: 'night' },
          vitals: { averageHeartRateBpm: 58, minimumHeartRateBpm: 47, restingHeartRateBpm: 52, maxSpo2Percent: 98, averageRespirationBrpm: 14 },
        })],
      }, metric);
      expect(component.selectedMetric()).toBe(metric);
      expect(component.availableMetricSelections()).toContain(metric);
      expect(component.hasData()).toBe(true);
      expect(component.availableProviders()).toEqual([HEALTH_PROVIDERS.SuuntoApp]);
      component.metricDetailOpen.set(true);
      expect(component.workspaceSourceOptions().find(source => source.provider === HEALTH_PROVIDERS.SuuntoApp)?.hasDataInView).toBe(true);
      expect(component.metricView().series.every(series => series.provider === HEALTH_PROVIDERS.SuuntoApp)).toBe(true);
      component.selectedProviders.set([HEALTH_PROVIDERS.GarminAPI]); fixture.detectChanges();
      expect(component.metricView().series).toEqual([]);
    });

  it('keeps sleep-backed metrics loading until Sleep settles and reports a failed Sleep read', async () => {
    await createComponent(id => Promise.resolve(rangeLoad(id, true)), '30d', { sleepSessions: [] }, HEALTH_METRIC_IDS.HeartRate);
    component.selectedSleepStatus.set('loading'); fixture.detectChanges();
    expect(component.isLoading()).toBe(true); expect(component.isEmpty()).toBe(false);
    component.selectedSleepStatus.set('error'); fixture.detectChanges();
    expect(component.hasLoadError()).toBe(true); expect(component.isEmpty()).toBe(false);
  });

  it('keeps real Sleep readings visible when Health fails, with an explicit partial-source notice', async () => {
    await createComponent(() => Promise.reject(Error('offline')), '30d', { sleepSessions: [sleepSession({
      vitals: { restingHeartRateBpm: 52 },
    })] }, HEALTH_METRIC_IDS.RestingHeartRate);
    expect(component.hasData()).toBe(true); expect(component.hasLoadError()).toBe(false);
    expect(component.metricSourceNotice()).toContain('Health readings could not be loaded');
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('app-health-metric-chart')).toBeTruthy();
    expect(haptics.selection).not.toHaveBeenCalled();
  });

  it.each([HEALTH_METRIC_IDS.RestingHeartRate, HEALTH_METRIC_IDS.BloodOxygenSaturation])(
    'keeps %s charts mounted while additional source readings load, with progress in the date header', async metric => {
      await createComponent(undefined, '30d', {}, metric);
      const root = requireTestElement(fixture.nativeElement, HTMLElement);
      const chart = root.querySelector('app-health-metric-chart');
      const progress = root.querySelector('.health-detail-window .health-view-progress');
      expect(chart).toBeTruthy();
      expect(progress?.querySelector('mat-spinner')).toBeNull();

      component.selectedSleepStatus.set('loading');
      fixture.detectChanges();
      expect(component.metricSourcesLoading()).toBe(true);
      expect(component.metricSourceNotice()).toBeNull();
      expect(root.querySelector('app-health-metric-chart')).toBe(chart);
      expect(progress?.querySelector('mat-spinner')).toBeTruthy();
      expect(progress?.textContent).toContain('Loading additional readings');
      expect([...root.querySelectorAll('.health-notice')].some(notice => notice.textContent?.includes('Loading additional readings'))).toBe(false);

      component.selectedSleepStatus.set('ready');
      fixture.detectChanges();
      expect(root.querySelector('.health-view-progress')).toBe(progress);
      expect(progress?.querySelector('mat-spinner')).toBeNull();
      expect(root.querySelector('app-health-metric-chart')).toBe(chart);
      expect(haptics.selection).not.toHaveBeenCalled();
    });

  it('keeps provider readings visible when Sleep fails and explains omitted all-day samples beside a Sleep summary', async () => {
    await createComponent(undefined, '1y', {}, HEALTH_METRIC_IDS.HeartRate);
    component.selectedSleepStatus.set('error'); fixture.detectChanges();
    expect(component.selectedStatus()).toBe('ready');
    expect(component.metricSourceNotice()).toContain('Sleep readings could not be loaded');
    component.selectedSleepStatus.set('ready');
    component.selectedHealthLoad.set({ ...rangeLoad(HEALTH_METRIC_IDS.HeartRate, true), hasSampleBackedMetric: true,
      sampleBackedProviders: [HEALTH_PROVIDERS.GarminAPI] }); fixture.detectChanges();
    expect(component.hasData()).toBe(true);
    expect(component.sampleOnlyLongRange()).toBe(false);
    expect(component.omittedSampleSourceNotice()).toContain('Select 90 days or less');
  });

  it('keeps the complete catalog visible when availability discovery fails', async () => {
    await createComponent(undefined, undefined, {
      healthError: new Error('offline'),
      sleepError: new Error('offline'),
    });

    expect(component.metricCatalogGroups().flatMap(group => group.metrics))
      .toHaveLength(Object.keys(HEALTH_METRIC_CATALOG).length - 3);

    for (const metric of [HEALTH_METRIC_IDS.Distance, HEALTH_METRIC_IDS.ActiveDuration, HEALTH_METRIC_IDS.Altitude]) {
      expect(component.availableMetricSelections()).not.toContain(metric);
    }

    expect(component.showSleepMetric()).toBe(true);
    expect(component.routeState().metric).toBe(HEALTH_METRIC_IDS.RestingHeartRate);
    expect(requireTestElement(fixture.nativeElement, HTMLElement).textContent)
      .toContain('Some metric availability could not be verified');
  });

  it('keeps Health filtering active when only Sleep availability fails', async () => {
    await createComponent(undefined, undefined, {
      metricIds: [HEALTH_METRIC_IDS.Steps],
      sleepError: new Error('offline'),
    });

    const labels = [...(component.showSleepMetric() ? ['Sleep overview'] : []), ...component.metricCatalogGroups().flatMap(group => group.metrics.map(metric => metric.label))];
    expect(labels).toEqual(['Sleep overview', 'Heart rate', 'Heart rate variability', 'Sleep duration', 'Sleep score', 'Steps', 'Body weight', 'VO2 max']);
    expect(component.routeState().metric).toBe('sleep');
  });

  it('keeps Sleep filtering active when only Health availability fails', async () => {
    await createComponent(undefined, undefined, {
      healthError: new Error('offline'),
      hasSleep: false,
    });

    expect(component.metricCatalogGroups().flatMap(group => group.metrics))
      .toHaveLength(Object.keys(HEALTH_METRIC_CATALOG).length - 3);
    expect(component.showSleepMetric()).toBe(false);
    expect(requireTestElement(fixture.nativeElement, HTMLElement).textContent).not.toContain('Sleep overview');
  });

  it('restores a saved range when settings hydrate after the signed-in account', async () => {
    await createComponent();

    hydrateSavedRange('1y');
    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.routeState().range).toBe('1y');
    expect(updateHealthWorkspacePreferences).not.toHaveBeenCalled();
  });

  it('restores a saved metric when settings hydrate late without overwriting a local selection', async () => {
    await createComponent();

    hydrateSavedMetric(HEALTH_METRIC_IDS.Steps);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.routeState().metric).toBe(HEALTH_METRIC_IDS.Steps);
    expect(updateHealthWorkspacePreferences).not.toHaveBeenCalled();

    component.selectMetric(HEALTH_METRIC_IDS.HeartRate);
    await fixture.whenStable();
    hydrateSavedMetric(HEALTH_METRIC_IDS.BodyWeight);
    fixture.detectChanges();

    expect(component.routeState().metric).toBe(HEALTH_METRIC_IDS.HeartRate);
    expect(updateHealthWorkspacePreferences).toHaveBeenLastCalledWith('user-1', {
      metric: HEALTH_METRIC_IDS.HeartRate,
      range: '30d',
    });
  });

  it('keeps loaded highlights mounted when same-user metric and range settings change', async () => {
    await createComponent();
    const host = requireTestElement(fixture.nativeElement, HTMLElement);
    const priorityGrid = host.querySelector('.health-priority-grid');
    const sleepSummary = host.querySelector('app-health-sleep-stage-summary');

    const priorityCalls = (metricId: HealthMetricId) => loadMetricRange.mock.calls
      .filter(([, request]) => request.metricId === metricId);

    expect(priorityCalls(HEALTH_METRIC_IDS.HeartRate)).toHaveLength(1);
    expect(priorityCalls(HEALTH_METRIC_IDS.HeartRateVariability)).toHaveLength(1);

    loadMetricRange.mockImplementation(() => new Promise<HealthWorkspaceRangeLoad>(() => undefined));
    hydrateSavedMetric(HEALTH_METRIC_IDS.Steps);
    fixture.detectChanges();
    await Promise.resolve();
    hydrateSavedRange('90d');
    fixture.detectChanges();
    await Promise.resolve();
    fixture.detectChanges();

    expect(host.querySelector('.health-priority-grid')).toBe(priorityGrid);
    expect(host.querySelector('app-health-sleep-stage-summary')).toBe(sleepSummary);
    expect(priorityGrid?.textContent).not.toContain('Loading sources…');
    expect(priorityCalls(HEALTH_METRIC_IDS.HeartRate)).toHaveLength(1);
    expect(priorityCalls(HEALTH_METRIC_IDS.HeartRateVariability)).toHaveLength(1);
  });

  it('shows today’s recorded HR and its latest time independently of the explorer range', async () => {
    await createComponent(undefined, '1y');
    const summary = fixture.debugElement.query(By.css('[healthVitalsHighlights]')).componentInstance as HealthPrioritySummaryComponent;
    const heart = summary.renderedCards().find(card => card.id === 'heart_rate')!;
    const window = component.priorityHeartRateWindow;
    expect(window.dayCount).toBe(1);
    expect(heart.chartModels.every(chart => chart.startTimeMs === window.startTimeMs && chart.endTimeMs === window.endTimeMs)).toBe(true);
    expect(loadMetricRange).toHaveBeenCalledWith('user-1', {
      metricId: HEALTH_METRIC_IDS.HeartRate, includeSamples: true,
      startDate: new Date(todayStartMs - 86_400_000).toISOString().slice(0, 10),
      endDate: new Date(todayStartMs + 86_400_000).toISOString().slice(0, 10),
    });
    const chart = heart.sources[heart.selectedSourceIndex].chart!;

    const latestTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })
      .format(todayStartMs + 120_000);

    expect(chart.latestValueText).toBe('58 bpm');
    expect(chart.contextText).toBe(`Last recorded ${latestTime}`);
    expect(component.priorityWindow.dayCount).toBe(30);
    expect(component.priorityHrvWindow.label).toBe('14-day trend');
    expect(component.selectedRange()).toBe('1y');
  });
  it('uses the shared default source policy for highlights and preserves an explicit provider choice', async () => {
    await createComponent();
    const summaryFixture = TestBed.createComponent(HealthPrioritySummaryComponent);
    const heart = component.priorityCards().find(card => card.id === 'heart_rate')!;

    const series = heart.chartSeries.map(source => ({ ...source, points: source.points.map(point => ({
      ...point, value: source.provider === HEALTH_PROVIDERS.GarminAPI ? 0 : point.value,
    })) })).sort((left, right) => left.provider.localeCompare(right.provider));

    const garmin = series.find(source => source.provider === HEALTH_PROVIDERS.GarminAPI)!;
    garmin.points.push({ ...garmin.points[0], value: 120, timestampMs: component.priorityHeartRateWindow.endTimeMs + 1000 });
    summaryFixture.componentRef.setInput('cards', [{ ...heart, chartSeries: series }]);
    summaryFixture.componentRef.setInput('startTimeMs', component.priorityHeartRateWindow.startTimeMs);
    summaryFixture.componentRef.setInput('endTimeMs', component.priorityHeartRateWindow.endTimeMs);
    summaryFixture.detectChanges();

    const selected = () => {
      const card = summaryFixture.componentInstance.renderedCards()[0];

      return card.sources[card.selectedSourceIndex];
    };

    expect(selected().label).toBe('Suunto');
    const garminKey = garmin.sourceSelectionKey!;
    summaryFixture.componentRef.setInput('preferredSources', { heart_rate: garminKey }); summaryFixture.detectChanges();
    expect(selected().label).toBe('Garmin');
    expect(selected().valueText).toBe('0 bpm');
    expect(selected().chart?.model.displayedPoints.every(point => point.value === 0)).toBe(true);
    expect(haptics.selection).not.toHaveBeenCalled();
    summaryFixture.destroy();
  });

  it('keeps successfully loaded today readings reachable when the metric inventory is stale', async () => {
    await createComponent(undefined, undefined, { metricIds: [], hasSleep: false });
    expect(component.metricCatalogGroups().flatMap(group => group.metrics.map(metric => metric.id)))
      .toContain(HEALTH_METRIC_IDS.HeartRate);
    const overview = fixture.debugElement.query(By.directive(HealthCategoryOverviewStubComponent)).componentInstance as HealthCategoryOverviewStubComponent;
    expect(overview.vitalsHighlightedMetrics).toEqual([HEALTH_METRIC_IDS.HeartRate]);
    const summary = fixture.debugElement.query(By.css('[healthVitalsHighlights]')).componentInstance as HealthPrioritySummaryComponent;
    expect(summary.renderedCards().find(card => card.id === 'heart_rate')!.available).toBe(true);
    const action = requireTestElement(fixture.nativeElement, HTMLElement).querySelector<HTMLButtonElement>('[aria-label="Open Today’s heart rate"]')!;
    expect(action.disabled).toBe(false);
    action.click(); fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(component.routeState().metric).toBe(HEALTH_METRIC_IDS.HeartRate);
    expect(component.metricDetailOpen()).toBe(true);
    expect(haptics.selection).toHaveBeenCalledTimes(1);
  });

  it('hides today’s HR without eligible samples, including empty, failed, and filtered sources', async () => {
    await createComponent();
    const host = requireTestElement(fixture.nativeElement, HTMLElement);
    component.toggleProvider(HEALTH_PROVIDERS.COROSAPI);
    fixture.detectChanges();
    expect(host.querySelector('#health-priority-card-heart_rate')).toBeNull();
    component.showAllProviders();
    component.priorityHeartRateLoad.set(rangeLoad(HEALTH_METRIC_IDS.HeartRate, false, false));
    fixture.detectChanges();
    expect(host.querySelector('#health-priority-card-heart_rate')).toBeNull();
    expect(host.querySelector('#health-priority-card-sleep')).not.toBeNull();
    component.priorityHeartRateLoad.set(null);
    component.priorityHeartRateStatus.set('error');
    fixture.detectChanges();
    expect(host.querySelector('#health-priority-card-heart_rate')).toBeNull();
    component.priorityHeartRateStatus.set('ready');
    component.priorityHeartRateLoad.set(rangeLoad(HEALTH_METRIC_IDS.HeartRate, true));
    fixture.detectChanges();
    expect(host.querySelector('#health-priority-card-heart_rate')).toBeNull();
  });

  it('shows an unavailable saved source instead of another source’s current readings', async () => {
    await createComponent();
    const summary = fixture.debugElement.query(By.css('[healthVitalsHighlights]')).componentInstance as HealthPrioritySummaryComponent;
    const heart = () => summary.renderedCards().find(card => card.id === 'heart_rate');
    const key = heart()!.sources[1].key;
    hydrateHighlightSources({ heart_rate: key });
    const original = component.priorityHeartRateLoad()!;

    const previousDay = (load: HealthWorkspaceRangeLoad, provider?: HealthProvider) => ({ ...load,
      result: { ...load.result, sampleChunks: load.result.sampleChunks.map(chunk => provider && chunk.provider !== provider
        ? chunk : { ...chunk, startTimeMs: component.priorityHeartRateWindow.startTimeMs - 86_400_000,
          endTimeMs: component.priorityHeartRateWindow.startTimeMs - 1 }) },
    });

    component.priorityHeartRateLoad.set(previousDay(original, HEALTH_PROVIDERS.GarminAPI));
    fixture.detectChanges();
    await fixture.whenStable();
    expect(heart()!.sources).toHaveLength(2);
    expect(heart()!.sources[heart()!.selectedSourceIndex]).toMatchObject({ key, missing: true });
    expect(heart()!.sources[1].label).toBe('Suunto');
    expect(component.preferredHighlightSources().heart_rate).toBe(key);
    component.priorityHeartRateLoad.set(previousDay(original));
    fixture.detectChanges();
    expect(heart()).toBeUndefined();
    component.priorityHeartRateLoad.set(original);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(heart()!.sources[heart()!.selectedSourceIndex].key).toBe(key);
    expect(updateHealthWorkspacePreferences).not.toHaveBeenCalled();
    expect(haptics.selection).not.toHaveBeenCalled();
  });

  it('switches one highlight chart using Material tabs, keeps both readings, and saves only accepted selections', async () => {
    await createComponent();
    const heart = requireTestElement(fixture.nativeElement.querySelector('[aria-labelledby="health-priority-card-heart_rate"]'), HTMLElement);
    const tabs = heart.querySelectorAll<HTMLElement>('[role="tab"]');
    const loadCount = loadMetricRange.mock.calls.length;
    expect(tabs).toHaveLength(2);
    expect(tabs[0].textContent).toContain('58 bpm');
    expect(tabs[1].textContent).toContain('52 bpm');
    expect(heart.querySelectorAll('app-health-metric-series-chart')).toHaveLength(1);
    expect(updateHealthWorkspacePreferences).not.toHaveBeenCalled();
    expect(haptics.selection).not.toHaveBeenCalled();

    tabs[1].click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const key = component.visiblePriorityCards().find(card => card.id === 'heart_rate')!.chartSeries[1].sourceSelectionKey!;
    expect(tabs[1].getAttribute('aria-selected')).toBe('true');
    expect(heart.querySelectorAll('app-health-metric-series-chart')).toHaveLength(1);
    expect(heart.querySelector('app-health-metric-series-chart [role="img"]')?.getAttribute('aria-label')).toContain('Garmin');
    expect(updateHealthWorkspacePreferences).toHaveBeenLastCalledWith('user-1', {
      metric: HEALTH_METRIC_IDS.RestingHeartRate, range: '30d', highlightSources: { heart_rate: key },
    });
    expect(component.selectedProviders()).toEqual([]);
    expect(loadMetricRange.mock.calls.length).toBe(loadCount);
    expect(haptics.selection).toHaveBeenCalledTimes(1);

    tabs[1].click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(updateHealthWorkspacePreferences).toHaveBeenCalledTimes(1);
    expect(haptics.selection).toHaveBeenCalledTimes(1);
  });

  it('restores highlight choices on a fresh visit and keeps Sports Lib formatting under non-default units', async () => {
    await createComponent();
    const key = component.visiblePriorityCards().find(card => card.id === 'heart_rate')!.chartSeries[1].sourceSelectionKey!;
    fixture.destroy();
    TestBed.resetTestingModule();
    await createComponent(undefined, '14d', {}, undefined, { heart_rate: key });
    const summary = fixture.debugElement.query(By.css('[healthVitalsHighlights]')).componentInstance as HealthPrioritySummaryComponent;
    const units = normalizeUserUnitSettings({ distanceUnits: DistanceUnits.Miles });
    (TestBed.inject(AppUserSettingsQueryService).unitSettings as ReturnType<typeof signal<UserUnitSettingsInterface>>).set(units);
    fixture.detectChanges();
    await fixture.whenStable();
    const heart = summary.renderedCards().find(card => card.id === 'heart_rate')!;
    expect(heart.sources[heart.selectedSourceIndex].key).toBe(key);
    const formatted = formatCanonicalHealthMetricSportsLibValue(HEALTH_METRIC_IDS.HeartRate, 52, units)!;
    expect(heart.sources[heart.selectedSourceIndex].valueText).toBe(`${formatted.value} ${formatted.unit}`);
    expect(updateHealthWorkspacePreferences).not.toHaveBeenCalled();
    expect(haptics.selection).not.toHaveBeenCalled();
  });

  it('hydrates a saved highlight independently and retains it through filters and late settings', async () => {
    await createComponent();
    const summary = fixture.debugElement.query(By.css('[healthVitalsHighlights]')).componentInstance as HealthPrioritySummaryComponent;
    const heart = () => summary.renderedCards().find(card => card.id === 'heart_rate')!;
    const selectedKey = heart().sources[1].key;
    hydrateHighlightSources({ heart_rate: selectedKey });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(heart().sources[heart().selectedSourceIndex].key).toBe(selectedKey);
    expect(updateHealthWorkspacePreferences).not.toHaveBeenCalled();
    expect(haptics.selection).not.toHaveBeenCalled();

    component.toggleProvider(HEALTH_PROVIDERS.SuuntoApp);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(heart().sources).toHaveLength(2);
    expect(heart().sources[heart().selectedSourceIndex]).toMatchObject({ key: selectedKey, missing: true });
    fixture.detectChanges();
    const heartElement = requireTestElement(fixture.nativeElement.querySelector('[aria-labelledby="health-priority-card-heart_rate"]'), HTMLElement);
    expect(heartElement.textContent).toContain('Your preferred source has no readings');
    expect(heartElement.querySelector('app-health-metric-series-chart')).toBeNull();
    expect(component.preferredHighlightSources().heart_rate).toBe(selectedKey);
    component.showAllProviders();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(heart().sources[heart().selectedSourceIndex].key).toBe(selectedKey);
    expect(updateHealthWorkspacePreferences).not.toHaveBeenCalled();

    const other = heart().sources[0].key;
    component.selectHighlightSource({ cardId: 'heart_rate', sourceKey: other });
    hydrateHighlightSources({ heart_rate: selectedKey, sleep: 'health-series-0123456789abcdef' });
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.preferredHighlightSources()).toEqual({ heart_rate: other, sleep: 'health-series-0123456789abcdef' });
  });

  it('restores per-metric sources on a fresh visit and protects touched choices from late settings', async () => {
    const saved = { body_weight: 'health-series-0123456789abcdef', vo2_max: 'health-series-abcdef0123456789' };
    await createComponent(undefined, undefined, {}, undefined, undefined, '/', 'browser', saved);
    const overview = fixture.debugElement.query(By.directive(HealthCategoryOverviewStubComponent)).componentInstance as HealthCategoryOverviewStubComponent;
    expect(overview.preferredSources).toEqual(saved);
    expect(updateHealthWorkspacePreferences).not.toHaveBeenCalled();
    expect(haptics.selection).not.toHaveBeenCalled();
    const next = 'health-series-1111111111111111';
    overview.sourceSelected.emit({ uid: 'user-1', metric: 'body_weight', sourceKey: next });
    fixture.detectChanges(); await fixture.whenStable();
    expect(updateHealthWorkspacePreferences).toHaveBeenCalledExactlyOnceWith('user-1', {
      metric: HEALTH_METRIC_IDS.RestingHeartRate, range: '30d', metricSources: { body_weight: next },
    });
    hydrateMetricSources({ ...saved, vo2_max: 'health-series-2222222222222222' });
    fixture.detectChanges(); await fixture.whenStable();
    expect(component.preferredMetricSources()).toEqual({ body_weight: next, vo2_max: 'health-series-2222222222222222' });
    overview.sourceSelected.emit({ uid: 'user-1', metric: 'body_weight', sourceKey: next });
    overview.sourceSelected.emit({ uid: 'user-1', metric: 'body_weight', sourceKey: 'raw-account' });
    overview.sourceSelected.emit({ uid: 'user-1', metric: 'toString' as never, sourceKey: next });
    overview.sourceSelected.emit({ uid: 'other-owner', metric: 'body_weight', sourceKey: saved.body_weight });
    expect(updateHealthWorkspacePreferences).toHaveBeenCalledTimes(1);
    expect(haptics.selection).not.toHaveBeenCalled();
  });

  it('compacts history chrome and passes heart-rate explanations into the recording details', async () => {
    await createComponent(undefined, undefined, {}, HEALTH_METRIC_IDS.HeartRate);
    const host = requireTestElement(fixture.nativeElement, HTMLElement);
    const chart = fixture.debugElement.query(By.directive(HealthMetricChartStubComponent)).componentInstance as HealthMetricChartStubComponent;
    expect(chart.readingNotice).toBe(component.heartRateReadingNotice());
    expect(chart.readingNotice).toContain('Readings recorded during the day');
    expect(host.querySelector('.health-explorer-heading')).toBeNull();
    expect(host.querySelector('.health-explorer')?.getAttribute('aria-label')).toBe('Measurement history');
    expect(host.querySelector('.health-detail > .health-notice')?.textContent).not.toContain('Readings recorded during the day');
    const shortcut = host.querySelector<HTMLButtonElement>('.health-dashboard-action')!;
    expect(shortcut.hasAttribute('mat-icon-button')).toBe(true);
    const openDashboard = vi.spyOn(component, 'addToDashboard').mockResolvedValue(undefined);
    shortcut.click();
    expect(openDashboard).toHaveBeenCalledOnce();
    expect(['Add to dashboard', 'View on dashboard']).toContain(shortcut.getAttribute('aria-label'));
    expect(host.querySelector('.health-window-navigation')).not.toBeNull();
    expect(host.querySelector('[aria-label="Show older Health data"]')).not.toBeNull();
  });

  it('explains only the selected heart-rate measurement rather than unrelated provider summaries', async () => {
    await createComponent(metric => {
      const loaded = rangeLoad(metric);

      return Promise.resolve(metric !== HEALTH_METRIC_IDS.HeartRate ? loaded : { ...loaded, result: { ...loaded.result,
        observations: loaded.result.observations.map(item => ({ ...item, entry: { ...item.entry, semanticVariant: 'rolling_7_day_average' } })),
      } });
    }, undefined, {}, HEALTH_METRIC_IDS.HeartRate);
    expect(component.heartRateReadingNotice()).toContain('Readings recorded during the day');
    expect(component.heartRateReadingNotice()).not.toContain('rolling value');
    const rolling = component.metricView().series.find(item => item.semanticVariant === 'rolling_7_day_average')!;
    expect(rolling).toBeDefined();
    component.selectDetailSource(rolling.id);
    expect(component.heartRateReadingNotice()).toContain('The source reports a moving 7-day average');
    expect(component.heartRateReadingNotice()).toContain('Changing the chart’s date range does not recalculate it');
    expect(component.heartRateReadingNotice()).not.toContain('Readings recorded during the day');
    component.selectMetricSource({ uid: 'user-1', metric: HEALTH_METRIC_IDS.HeartRate, sourceKey: 'health-series-1111111111111111' });
    expect(component.heartRateReadingNotice()).toBeNull();
  });

  it('keeps the overview reading in history and accepts detail source changes with one feedback owner', async () => {
    await createComponent();
    const [first, second] = component.metricView().series;
    expect(first).toBeDefined(); expect(second).toBeDefined();
    const overview = fixture.debugElement.query(By.directive(HealthCategoryOverviewStubComponent)).componentInstance as HealthCategoryOverviewStubComponent;
    overview.readingOpened.emit({ uid: 'user-1', metric: component.selectedMetric(), sourceKey: first.id });
    overview.metricSelected.emit(component.selectedMetric());
    fixture.detectChanges(); await fixture.whenStable();
    const chart = fixture.debugElement.query(By.directive(HealthMetricChartStubComponent)).componentInstance as HealthMetricChartStubComponent;
    expect(chart.selectedSourceKey).toBe(first.id);
    haptics.selection.mockClear();
    chart.sourceSelected.emit(second.id);
    fixture.detectChanges(); await fixture.whenStable();
    expect(chart.selectedSourceKey).toBe(second.id);
    expect(haptics.selection).toHaveBeenCalledOnce();
    const writes = updateHealthWorkspacePreferences.mock.calls.length;
    chart.sourceSelected.emit(second.id); chart.sourceSelected.emit('unavailable');
    expect(haptics.selection).toHaveBeenCalledOnce();
    expect(updateHealthWorkspacePreferences).toHaveBeenCalledTimes(writes);
  });

  it('queues metric-source and range changes together and discards pending pins when the owner changes', async () => {
    await createComponent();
    let finish!: () => void;
    updateHealthWorkspacePreferences.mockReturnValueOnce(new Promise<void>(resolve => finish = resolve));
    const select = (metric: HealthWorkspaceMetricSelection, sourceKey: string) => component.selectMetricSource({ uid: 'user-1', metric, sourceKey });
    select('body_weight', 'health-series-1111111111111111');
    component.selectRange('90d');
    select('vo2_max', 'health-series-2222222222222222');
    expect(updateHealthWorkspacePreferences).toHaveBeenCalledTimes(1);
    finish(); await fixture.whenStable();
    expect(updateHealthWorkspacePreferences).toHaveBeenLastCalledWith('user-1', {
      metric: HEALTH_METRIC_IDS.RestingHeartRate, range: '90d',
      metricSources: { body_weight: 'health-series-1111111111111111', vo2_max: 'health-series-2222222222222222' },
    });
    updateHealthWorkspacePreferences.mockReturnValueOnce(new Promise<void>(resolve => finish = resolve));
    select('body_weight', 'health-series-3333333333333333');
    select('body_weight', 'health-series-4444444444444444');
    setCurrentUserID('user-2'); hydrateMetricSources({}); fixture.detectChanges();
    finish(); await fixture.whenStable();
    select('vo2_max', 'health-series-5555555555555555');
    expect(component.preferredMetricSources()).toEqual({});
    expect(updateHealthWorkspacePreferences).toHaveBeenCalledTimes(3);
    expect(updateHealthWorkspacePreferences.mock.calls.every(([uid]) => uid === 'user-1')).toBe(true);
  });

  it('retains an unsaved metric pin and retries it through the existing preference failure notice', async () => {
    await createComponent();
    updateHealthWorkspacePreferences.mockRejectedValueOnce(new Error('offline'));
    const sourceKey = 'health-series-0123456789abcdef';
    component.selectMetricSource({ uid: 'user-1', metric: 'body_weight', sourceKey });
    await fixture.whenStable(); fixture.detectChanges();
    expect(component.preferredMetricSources()).toEqual({ body_weight: sourceKey });
    expect(component.preferencesSaveFailed()).toBe(true); expect(haptics.error).toHaveBeenCalledOnce();
    const alert = requireTestElement(fixture.nativeElement.querySelector('.health-range-save-status-error'), HTMLElement);
    expect(component.metricDetailOpen()).toBe(false);
    expect(alert.closest('[hidden]')).toBeNull();
    component.retryPreferenceSave(); await fixture.whenStable();
    expect(component.preferencesSaveFailed()).toBe(false);
    expect(updateHealthWorkspacePreferences).toHaveBeenLastCalledWith('user-1', {
      metric: HEALTH_METRIC_IDS.RestingHeartRate, range: '30d', metricSources: { body_weight: sourceKey },
    });
  });

  it('requires an explicit tab choice to replace an unavailable preferred source', async () => {
    await createComponent();
    const summary = fixture.debugElement.query(By.css('[healthVitalsHighlights]')).componentInstance as HealthPrioritySummaryComponent;
    const initial = summary.renderedCards().find(card => card.id === 'heart_rate')!;
    const missingKey = initial.sources[1].key, availableKey = initial.sources[0].key;
    hydrateHighlightSources({ heart_rate: missingKey });
    component.toggleProvider(HEALTH_PROVIDERS.SuuntoApp);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    const heart = requireTestElement(fixture.nativeElement.querySelector('[aria-labelledby="health-priority-card-heart_rate"]'), HTMLElement);
    expect(heart.querySelector('app-health-metric-series-chart')).toBeNull();
    expect(updateHealthWorkspacePreferences).not.toHaveBeenCalled();
    haptics.selection.mockClear();
    heart.querySelectorAll<HTMLElement>('[role="tab"]')[1].click();
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(heart.querySelectorAll('app-health-metric-series-chart')).toHaveLength(1);
    expect(heart.textContent).not.toContain('Your preferred source has no readings');
    expect(component.preferredHighlightSources().heart_rate).toBe(availableKey);
    expect(updateHealthWorkspacePreferences).toHaveBeenCalledExactlyOnceWith('user-1', {
      metric: HEALTH_METRIC_IDS.RestingHeartRate, range: '30d', highlightSources: { heart_rate: availableKey },
    });
    expect(haptics.selection).toHaveBeenCalledOnce();
  });

  it('keeps the selected source when newer data changes source ordering', async () => {
    await createComponent();
    const summary = fixture.debugElement.query(By.css('[healthVitalsHighlights]')).componentInstance as HealthPrioritySummaryComponent;
    const heart = () => summary.renderedCards().find(card => card.id === 'heart_rate')!;
    const key = heart().sources[1].key;
    hydrateHighlightSources({ heart_rate: key });
    fixture.detectChanges();
    await fixture.whenStable();
    component.priorityHeartRateLoad.update(load => {
      if (!load) return load;

      return { ...load, result: { ...load.result, sampleChunks: load.result.sampleChunks.map(item => ({
        ...item,
        endTimeMs: todayStartMs + (item.provider === HEALTH_PROVIDERS.GarminAPI ? 180_000 : 120_000),
        offsetMs: [0, item.provider === HEALTH_PROVIDERS.GarminAPI ? 180_000 : 120_000],
      })) } };
    });
    fixture.detectChanges();
    await fixture.whenStable();
    expect(heart().selectedSourceIndex).toBe(0);
    expect(heart().sources[heart().selectedSourceIndex].key).toBe(key);
    expect(updateHealthWorkspacePreferences).not.toHaveBeenCalled();
    expect(haptics.selection).not.toHaveBeenCalled();
  });

  it('queues source and range changes together and clears pending source choices on an account switch', async () => {
    await createComponent();
    const sources = component.visiblePriorityCards().find(card => card.id === 'heart_rate')!.chartSeries;
    let resolveFirst!: () => void;
    updateHealthWorkspacePreferences.mockReturnValueOnce(new Promise<void>(resolve => resolveFirst = resolve));
    component.selectHighlightSource({ cardId: 'heart_rate', sourceKey: sources[1].sourceSelectionKey! });
    component.selectRange('90d');
    component.selectHighlightSource({ cardId: 'heart_rate', sourceKey: sources[0].sourceSelectionKey! });
    expect(updateHealthWorkspacePreferences).toHaveBeenCalledTimes(1);
    resolveFirst();
    await fixture.whenStable();
    expect(updateHealthWorkspacePreferences).toHaveBeenLastCalledWith('user-1', {
      metric: HEALTH_METRIC_IDS.RestingHeartRate, range: '90d',
      highlightSources: { heart_rate: sources[0].sourceSelectionKey },
    });

    updateHealthWorkspacePreferences.mockReturnValueOnce(new Promise<void>(resolve => resolveFirst = resolve));
    component.selectHighlightSource({ cardId: 'heart_rate', sourceKey: sources[1].sourceSelectionKey! });
    component.selectHighlightSource({ cardId: 'heart_rate', sourceKey: sources[0].sourceSelectionKey! });
    setCurrentUserID('user-2');
    hydrateHighlightSources({});
    fixture.detectChanges();
    resolveFirst();
    await fixture.whenStable();
    expect(component.preferredHighlightSources()).toEqual({});
    expect(updateHealthWorkspacePreferences).toHaveBeenCalledTimes(3);
    expect(updateHealthWorkspacePreferences.mock.calls.every(([uid]) => uid === 'user-1')).toBe(true);
  });

  it('keeps a failed source selection active and retries it without changing other highlights', async () => {
    await createComponent();
    const sourceKey = component.visiblePriorityCards().find(card => card.id === 'heart_rate')!.chartSeries[1].sourceSelectionKey!;
    updateHealthWorkspacePreferences.mockRejectedValueOnce(new Error('offline'));
    component.selectHighlightSource({ cardId: 'heart_rate', sourceKey });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(component.preferencesSaveFailed()).toBe(true);
    expect(component.preferredHighlightSources()).toEqual({ heart_rate: sourceKey });
    expect(haptics.error).toHaveBeenCalledOnce();
    component.retryPreferenceSave();
    await fixture.whenStable();
    expect(component.preferencesSaveFailed()).toBe(false);
    expect(updateHealthWorkspacePreferences).toHaveBeenLastCalledWith('user-1', {
      metric: HEALTH_METRIC_IDS.RestingHeartRate, range: '30d', highlightSources: { heart_rate: sourceKey },
    });
  });

  it('keeps a single Sleep summary visible when choosing between two accounts', async () => {
    await createComponent(undefined, undefined, { sleepSessions: [sleepSession(), sleepSession({
      id: 'second-sleep', durationSeconds: 7 * 3600,
      source: { provider: SLEEP_PROVIDERS.GarminAPI, providerUserId: 'second-private-account', sourceSessionKey: 'second-session' },
    })] });
    const sleep = requireTestElement(fixture.nativeElement.querySelector('[aria-labelledby="health-priority-card-sleep"]'), HTMLElement);
    const tabs = sleep.querySelectorAll<HTMLElement>('[role="tab"]');
    expect(tabs).toHaveLength(2);
    expect(sleep.textContent).toContain('Garmin account 1');
    expect(sleep.textContent).toContain('Garmin account 2');
    expect(sleep.textContent).not.toContain('second-private-account');
    tabs[1].click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(sleep.querySelectorAll('app-health-sleep-stage-summary')).toHaveLength(1);
    expect(component.preferredHighlightSources().sleep).toMatch(/^health-series-[a-f0-9]{16}$/);
  });

  it('serializes rapid metric and range changes without losing either preference', async () => {
    await createComponent();
    let resolveFirstWrite: () => void;

    const firstWrite = new Promise<void>(resolve => {
      resolveFirstWrite = resolve;
    });

    updateHealthWorkspacePreferences.mockReturnValueOnce(firstWrite);

    component.selectMetric(HEALTH_METRIC_IDS.Steps);
    component.selectRange('90d');

    expect(updateHealthWorkspacePreferences).toHaveBeenCalledTimes(1);
    expect(updateHealthWorkspacePreferences).toHaveBeenNthCalledWith(1, 'user-1', {
      metric: HEALTH_METRIC_IDS.Steps,
      range: '30d',
    });

    resolveFirstWrite!();
    await fixture.whenStable();

    expect(updateHealthWorkspacePreferences).toHaveBeenCalledTimes(2);
    expect(updateHealthWorkspacePreferences).toHaveBeenLastCalledWith('user-1', {
      metric: HEALTH_METRIC_IDS.Steps,
      range: '90d',
    });
  });

  it('renders providers as separate series, exposes an accessible source table, and filters locally', async () => {
    await createComponent();
    const nativeElement = requireTestElement(fixture.nativeElement, HTMLElement);
    expect(nativeElement.querySelectorAll('.health-chart-panel')).toHaveLength(2);
    expect(nativeElement.querySelectorAll('.health-echarts-stub')).toHaveLength(2);
    expect(nativeElement.querySelector('.health-chart-svg')).toBeNull();
    expect(nativeElement.textContent).toContain('Garmin');
    expect(nativeElement.textContent).toContain('COROS');
    expect(nativeElement.textContent).not.toContain('secret-account');
    expect(nativeElement.textContent).toContain('each source kept separate');
    expect(nativeElement.querySelector('table caption')?.textContent).toContain('Multiple accounts from the same service are numbered');
    expect(nativeElement.querySelector('mat-expansion-panel.health-source-table-panel')).toBeTruthy();
    expect(nativeElement.querySelector('details.health-source-table-panel')).toBeNull();
    expect(nativeElement.textContent).toContain('missing');
    expect(nativeElement.textContent).toContain('Coverage is shown separately for each chart');
    expect(nativeElement.textContent).not.toContain('source-days');

    expect(component.allProvidersSelected()).toBe(true);
    component.openSources();
    sourcesDismissed.next({ providers: [HEALTH_PROVIDERS.GarminAPI] });
    fixture.detectChanges();

    expect(nativeElement.querySelectorAll('.health-chart-panel')).toHaveLength(1);
    expect(nativeElement.querySelector('.health-chart-panel')?.textContent).toContain('Garmin');
    expect(component.sourcesAriaLabel()).toContain('Garmin');
    expect(component.allProvidersSelected()).toBe(false);
    expect(loadMetricRange).toHaveBeenCalledTimes(3);
  });

  it('opens Sleep in metric history and reuses the normalized Sleep trend surface', async () => {
    await createComponent();
    component.selectMetric('sleep');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component.routeState()).toEqual({ metric: 'sleep', range: '30d', endDate: todayDate });
    expect(router.parseUrl(router.url).queryParamMap.get('metric')).toBe('sleep');
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('.sleep-chart-stub')).toBeTruthy();
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('table caption')?.textContent)
      .toContain('Sleep records from each source');
    expect(requireTestElement(fixture.nativeElement, HTMLElement).textContent).not.toContain('secret-provider-user');
  });

  it('keeps a 1d Sleep view on the selected sleep date without blending same-day providers', async () => {
    const yesterdayDate = new Date(todayStartMs - (24 * 60 * 60 * 1000)).toISOString().slice(0, 10);

    const previousSleep = {
      ...sleepSession(),
      id: 'sleep-previous',
      sleepDate: yesterdayDate,
      startTimeMs: todayStartMs - (26 * 60 * 60 * 1000),
      endTimeMs: todayStartMs,
    };

    const sameDaySuuntoSleep = {
      ...sleepSession(),
      id: 'sleep-suunto',
      source: {
        ...sleepSession().source,
        provider: SLEEP_PROVIDERS.SuuntoApp,
        sourceSessionKey: 'opaque-suunto-sleep',
      },
    };

    await createComponent(undefined, undefined, {
      sleepSessions: [previousSleep, sleepSession(), sameDaySuuntoSleep],
    });

    component.selectMetric('sleep');
    component.selectRange('today');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component.windowedSleepSessions().map(session => session.id)).toEqual(['sleep-one', 'sleep-suunto']);
    expect(component.sleepTrend().points.filter(point => !point.isPlaceholder)).toHaveLength(2);
    expect(component.sleepRows()).toHaveLength(2);
    expect(component.availableProviders()).toEqual([
      HEALTH_PROVIDERS.GarminAPI,
      HEALTH_PROVIDERS.SuuntoApp,
    ]);
  });

  it('ignores a stale in-flight metric response after local metric navigation changes', async () => {
    await createComponent();
    let resolveSteps: ((value: HealthWorkspaceRangeLoad) => void) | null = null;

    const stepsPromise = new Promise<HealthWorkspaceRangeLoad>(resolve => {
      resolveSteps = resolve;
    });

    loadMetricRange.mockImplementation((_uid: string, request: { metricId: HealthMetricId }) =>
      request.metricId === HEALTH_METRIC_IDS.Steps
        ? stepsPromise
        : Promise.resolve(rangeLoad(request.metricId)));

    component.selectMetric(HEALTH_METRIC_IDS.Steps);
    fixture.detectChanges();
    await Promise.resolve();
    component.selectMetric(HEALTH_METRIC_IDS.HeartRateVariability);
    fixture.detectChanges();
    await Promise.resolve();
    resolveSteps?.(rangeLoad(HEALTH_METRIC_IDS.Steps));
    await Promise.resolve();
    fixture.detectChanges();

    expect(component.routeState().metric).toBe(HEALTH_METRIC_IDS.HeartRateVariability);
    expect(component.selectedHealthLoad()?.result.query.metricIds).toEqual([HEALTH_METRIC_IDS.HeartRateVariability]);
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('#health-detail-title')?.textContent).toContain('Heart rate variability');
  });

  it('loads workout Weight for the exact remembered Health window and labels it as fallback context', async () => {
    await createComponent(metricId => Promise.resolve(rangeLoad(metricId, metricId === HEALTH_METRIC_IDS.BodyWeight)));

    component.selectMetric(HEALTH_METRIC_IDS.BodyWeight);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(loadActivityHealthRange).toHaveBeenCalledWith({
      metricId: HEALTH_METRIC_IDS.BodyWeight,
      startTimeMs: component.selectedWindow().startTimeMs,
      endTimeMs: component.selectedWindow().endTimeMs,
    });
    const host = requireTestElement(fixture.nativeElement, HTMLElement);
    expect(host.textContent).toContain('Weight saved in your latest workout profile: 72.0 kg from Garmin');
    expect(host.textContent).toContain('It is not plotted as a weigh-in');
    expect(host.textContent).not.toContain('opaque-workout-account');
    expect(host.querySelectorAll('.health-chart-panel')).toHaveLength(0);
  });

  it('keeps workout Weight as fallback context while provider filters change', async () => {
    const garminWeight = sourceRecord(
      HEALTH_METRIC_IDS.BodyWeight,
      HEALTH_PROVIDERS.GarminAPI,
      71,
      'garmin-weight',
    );

    const garminOnlyLoad = (): HealthWorkspaceRangeLoad => {
      const result = projectLoadedHealthRange([garminWeight], [], {
        startDate: new Date(todayStartMs - (29 * 24 * 60 * 60 * 1000)).toISOString().slice(0, 10),
        endDate: todayDate,
        metricIds: [HEALTH_METRIC_IDS.BodyWeight],
        includeSamples: false,
      }, { sourceRecordsComplete: true, samplesComplete: true });

      return {
        result,
        limitReached: null,
        sourceRecordCount: 1,
        sampleChunkCount: 0,
        samplePointCount: 0,
        serializedBytes: 500,
        hasMatchingSourceRecords: true,
        hasSampleBackedMetric: false,
        providers: [HEALTH_PROVIDERS.GarminAPI],
        sampleBackedProviders: [],
      };
    };

    await createComponent(metricId => Promise.resolve(
      metricId === HEALTH_METRIC_IDS.BodyWeight ? garminOnlyLoad() : rangeLoad(metricId),
    ));
    loadActivityHealthRange.mockResolvedValue(activityRangeResult({
      provider: HEALTH_PROVIDERS.SuuntoApp,
    }));

    component.selectMetric(HEALTH_METRIC_IDS.BodyWeight);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component.metricView().series.map(series => series.provider)).toEqual([
      HEALTH_PROVIDERS.GarminAPI,
    ]);

    component.toggleProvider(HEALTH_PROVIDERS.SuuntoApp);
    fixture.detectChanges();
    expect(component.metricView().series).toEqual([]);
    expect(component.workoutWeightFallback()).toMatchObject({ sourceLabel: 'Suunto' });

    component.showAllProviders();
    fixture.detectChanges();
    expect(component.metricView().series.map(series => series.provider)).toEqual([
      HEALTH_PROVIDERS.GarminAPI,
    ]);
    expect(component.workoutWeightFallback()).toBeNull();
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelectorAll('.health-chart-panel')).toHaveLength(1);
  });

  it('keeps a later workout-metric response when an earlier request resolves late', async () => {
    await createComponent(metricId => Promise.resolve(rangeLoad(metricId, true)));
    let resolveWeight: ((value: ActivityHealthRangeResult) => void) | null = null;

    const weightPromise = new Promise<ActivityHealthRangeResult>(resolve => {
      resolveWeight = resolve;
    });

    loadActivityHealthRange.mockImplementation((request: { metricId: HealthMetricId }) => (
      request.metricId === HEALTH_METRIC_IDS.BodyWeight
        ? weightPromise
        : Promise.resolve(activityRangeResult({ metricId: HEALTH_METRIC_IDS.Vo2Max }))
    ));

    component.selectMetric(HEALTH_METRIC_IDS.BodyWeight);
    fixture.detectChanges();
    await Promise.resolve();
    component.selectMetric(HEALTH_METRIC_IDS.Vo2Max);
    fixture.detectChanges();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();
    expect(component.selectedActivityHealthResult()?.observations[0].metricId).toBe(HEALTH_METRIC_IDS.Vo2Max);
    resolveWeight?.(activityRangeResult());
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component.routeState().metric).toBe(HEALTH_METRIC_IDS.Vo2Max);
    expect(component.selectedActivityHealthResult()?.observations[0].metricId).toBe(HEALTH_METRIC_IDS.Vo2Max);
    expect(requireTestElement(fixture.nativeElement, HTMLElement).textContent).toContain('VO₂ max from workouts is shown separately');
  });

  it('surfaces incomplete and failed workout-source loads without hiding valid Health data', async () => {
    await createComponent();
    loadMetricRange.mockResolvedValueOnce({
      ...rangeLoad(HEALTH_METRIC_IDS.Vo2Max),
      limitReached: 'source_records',
    });
    loadActivityHealthRange.mockResolvedValueOnce({
      ...activityRangeResult({ metricId: HEALTH_METRIC_IDS.Vo2Max }),
      complete: false,
      incompleteReason: 'candidate_limit',
      candidateCount: 2_048,
    });
    component.selectMetric(HEALTH_METRIC_IDS.Vo2Max);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(requireTestElement(fixture.nativeElement, HTMLElement).textContent).toContain('Not all readings could be loaded');
    expect(requireTestElement(fixture.nativeElement, HTMLElement).textContent).not.toContain('workout candidates');
    expect(requireTestElement(fixture.nativeElement, HTMLElement).textContent).toContain('Choose a shorter or earlier date range');

    loadActivityHealthRange.mockRejectedValueOnce(new Error('irrelevant private provider failure'));
    component.selectMetric(HEALTH_METRIC_IDS.BodyWeight);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(requireTestElement(fixture.nativeElement, HTMLElement).textContent)
      .not.toContain('Readings from workouts could not be loaded');

    TestBed.inject(HealthMetricQueryService).invalidate('user-1');
    loadActivityHealthRange.mockRejectedValueOnce(new Error('private provider failure'));
    component.selectMetric(HEALTH_METRIC_IDS.Vo2Max);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const text = requireTestElement(fixture.nativeElement, HTMLElement).textContent || '';
    expect(text).toContain('Readings from workouts could not be loaded');
    expect(text).not.toContain('private provider failure');
  });

  it.each(['create', 'update', 'delete'])('invalidates an open %s dialog when the account changes', async action => {
    await createComponent(metricId => Promise.resolve(rangeLoad(metricId, true)));
    component.selectMetric(HEALTH_METRIC_IDS.BodyWeight);
    const closed = new Subject<unknown>();
    const close = vi.fn();
    vi.spyOn(fixture.debugElement.injector.get(MatDialog), 'open').mockReturnValue({
      afterClosed: () => closed.asObservable(), close,
    } as never);

    const measurement: ManualHealthObservationEdit = {
      sourceRecordId: 'manual-record', expectedRevisionOrder: 1,
      metricId: HEALTH_METRIC_IDS.BodyWeight, canonicalValue: 72,
      observedAtMs: todayStartMs, timezoneOffsetSeconds: 0,
    };

    if (action === 'create') component.openManualMeasurement();
    else if (action === 'update') component.editManualMeasurement(measurement);
    else component.deleteManualMeasurement(measurement);

    setCurrentUserID('user-2');
    fixture.detectChanges();
    await fixture.whenStable();
    // Even a late dialog result must not submit under the new account.
    closed.next(action === 'delete' ? true : measurement);
    await fixture.whenStable();
    expect(saveManualMeasurement).not.toHaveBeenCalled();
    expect(deleteManualMeasurement).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalled();
  });

  it('discards a manual dialog result after leaving the workspace', async () => {
    await createComponent();
    component.selectMetric(HEALTH_METRIC_IDS.BodyWeight);
    const closed = new Subject<unknown>();
    const close = vi.fn();
    vi.spyOn(fixture.debugElement.injector.get(MatDialog), 'open').mockReturnValue({
      afterClosed: () => closed.asObservable(), close,
    } as never);
    component.openManualMeasurement();
    fixture.destroy();
    closed.next({ canonicalValue: 72, observedAtMs: todayStartMs, timezoneOffsetSeconds: 0 });
    expect(saveManualMeasurement).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalled();
  });

  it.each([
    HEALTH_METRIC_IDS.BodyFat, HEALTH_METRIC_IDS.MuscleMass, HEALTH_METRIC_IDS.BodyWater, HEALTH_METRIC_IDS.BoneMass, HEALTH_METRIC_IDS.BloodOxygenSaturation,
  ])('opens the general picker from an unsupported metric and reveals a saved %s observation in its date window', async metricId => {
    await createComponent(undefined, '14d', { metricIds: [HEALTH_METRIC_IDS.HeartRate], hasSleep: false });
    const closed = new Subject<unknown>();

    const open = vi.spyOn(fixture.debugElement.injector.get(MatDialog), 'open').mockReturnValue({
      afterClosed: () => closed.asObservable(), close: vi.fn(),
    } as never);

    const button = requireTestElement(fixture.nativeElement, HTMLElement).querySelector<HTMLButtonElement>('app-page-header .health-add-measurement');
    expect(button?.textContent).toContain('Add measurement');
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('app-page-header .qs-page-header--compact')).toBeNull();
    button!.click();
    expect(open).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ data: expect.objectContaining({ metricId: HEALTH_METRIC_IDS.BodyWeight }) }));
    loadAvailableMetricIds.mockResolvedValue([metricId]);
    closed.next({ metricId, canonicalValue: 20,
      observedAtMs: Date.UTC(2025, 0, 15, 9), timezoneOffsetSeconds: 0 });
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(saveManualMeasurement).toHaveBeenCalledWith(expect.objectContaining({ metricId, canonicalValue: 20 }), 'user-1');
    expect(component.selectedMetric()).toBe(metricId);
    expect(component.selectedRange()).toBe('14d');
    expect(component.selectedEndDate()).toBe('2025-01-15');
    expect(component.selectedProviders()).toEqual([]);
  });

  it('preselects blood pressure from a diastolic view and loads the complete pair before editing', async () => {
    await createComponent();
    component.selectMetric(HEALTH_METRIC_IDS.BloodPressureDiastolic);

    const open = vi.spyOn(fixture.debugElement.injector.get(MatDialog), 'open').mockReturnValue({
      afterClosed: () => of(undefined), close: vi.fn(),
    } as never);

    component.openManualMeasurement();
    expect(open).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ data: expect.objectContaining({ metricId: HEALTH_METRIC_IDS.BloodPressureSystolic }) }));

    const measurement: ManualHealthObservationEdit = { metricId: HEALTH_METRIC_IDS.BloodPressureSystolic,
      canonicalValue: 80, observedAtMs: todayStartMs, timezoneOffsetSeconds: 0,
      sourceRecordId: 'a'.repeat(64), expectedRevisionOrder: 3 };

    loadManualBloodPressure.mockResolvedValue({ ...measurement, canonicalValue: 120, diastolicValue: 80, pulseValue: 65 });
    await component.editManualMeasurement(measurement);
    expect(loadManualBloodPressure).toHaveBeenCalledWith('user-1', measurement.sourceRecordId, 3);
    expect(open).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ data: expect.objectContaining({ existing: expect.objectContaining({ canonicalValue: 120, diastolicValue: 80, pulseValue: 65 }) }) }));
  });

  it('discards a paired edit load when its owner changes', async () => {
    await createComponent();
    const open = vi.spyOn(fixture.debugElement.injector.get(MatDialog), 'open');
    let resolveLoad: (value: unknown) => void;
    loadManualBloodPressure.mockReturnValue(new Promise(resolve => { resolveLoad = resolve; }));

    const measurement: ManualHealthObservationEdit = { metricId: HEALTH_METRIC_IDS.BloodPressureSystolic,
      canonicalValue: 80, observedAtMs: todayStartMs, timezoneOffsetSeconds: 0,
      sourceRecordId: 'a'.repeat(64), expectedRevisionOrder: 3 };

    const pending = component.editManualMeasurement(measurement);
    setCurrentUserID('user-2');
    fixture.detectChanges();
    resolveLoad!({ ...measurement, canonicalValue: 120, diastolicValue: 80 });
    await pending;
    expect(open).not.toHaveBeenCalled();
    expect(saveManualMeasurement).not.toHaveBeenCalled();
    expect(component.manualMutationBusy()).toBe(false);
    expect(component.metricDetailOpen()).toBe(false);
  });

  it('keeps the measurement action in a block-level centered row, not a baseline-aligned inline row', () => {
    const styles = readFileSync(resolve(
      process.cwd(), 'src/app/components/health/health-workspace.component.scss',
    ), 'utf8');

    const contentRule = styles.match(/\.health-add-measurement-content\s*\{([^}]+)\}/)?.[1];
    expect(contentRule).toMatch(/display:\s*flex\s*;/);
    expect(contentRule).toMatch(/align-items:\s*center\s*;/);
    expect(contentRule).toMatch(/justify-content:\s*center\s*;/);
  });

  it('uses a compact mobile measurement label with a full accessible name and a plain Material action', async () => {
    await createComponent();
    const button = requireTestElement(fixture.nativeElement, HTMLElement).querySelector<HTMLButtonElement>('.health-add-measurement')!;
    expect(button.hasAttribute('mat-button')).toBe(true);
    expect(button.hasAttribute('mat-flat-button')).toBe(false);
    expect(button.getAttribute('aria-label')).toBe('Add measurement');
    expect(button.querySelector('.health-add-measurement-label')?.textContent).toBe('Add measurement');
    expect(button.querySelector('.health-add-measurement-label-compact')?.textContent).toBe('Add');
    const styles = readFileSync(resolve(process.cwd(), 'src/app/components/health/health-workspace.component.scss'), 'utf8');
    const mobileStyles = styles.slice(styles.indexOf('@media (max-width: 599px)'));
    expect(mobileStyles).toMatch(/\.health-add-measurement-label\s*\{\s*display: none;/);
    expect(mobileStyles).toMatch(/\.health-add-measurement-label-compact\s*\{\s*display: inline;/);
    expect(mobileStyles).toContain('--mat-button-text-container-height: 44px;');
  });

  it('shows save progress, creates manual Weight with an idempotency key, and refreshes the range', async () => {
    await createComponent(metricId => Promise.resolve(rangeLoad(metricId, true)));
    component.selectMetric(HEALTH_METRIC_IDS.BodyWeight);
    await fixture.whenStable();
    const host = requireTestElement(fixture.nativeElement, HTMLElement);
    const addButton = host.querySelector<HTMLButtonElement>('.health-add-measurement')!;
    const contentRow = addButton.querySelector('.health-add-measurement-content')!;
    expect(contentRow.querySelector('mat-icon')?.parentElement).toBe(contentRow);
    const callsBeforeMutation = loadMetricRange.mock.calls.length;
    let finishSave!: (value: { sourceRecordId: string; revisionOrder: number }) => void;
    saveManualMeasurement.mockReturnValueOnce(new Promise(resolve => { finishSave = resolve; }));

    const pendingSave = (component as unknown as {
      createManualMeasurement: (
        metricId: typeof HEALTH_METRIC_IDS.BodyWeight,
        value: { canonicalValue: number; observedAtMs: number; timezoneOffsetSeconds: number },
      ) => Promise<void>;
    }).createManualMeasurement(HEALTH_METRIC_IDS.BodyWeight, {
      canonicalValue: 72.4,
      observedAtMs: todayStartMs + 10_000,
      timezoneOffsetSeconds: 7_200,
    });

    fixture.detectChanges();
    expect(addButton.disabled).toBe(true);
    expect(addButton.querySelector('.health-add-measurement-content')).toBe(contentRow);
    expect(addButton.querySelector('mat-spinner')?.parentElement).toBe(contentRow);
    expect(addButton.querySelector('mat-spinner')?.getAttribute('diameter')).toBe('18');
    expect(addButton.textContent).toContain('Add measurement');
    expect(host.querySelector('[role="status"].cdk-visually-hidden')?.textContent).toContain('Updating measurements');
    expect(haptics.success).not.toHaveBeenCalled();
    haptics.selection.mockClear();

    finishSave({ sourceRecordId: 'opaque', revisionOrder: 1 });
    await pendingSave;
    expect(haptics.success).toHaveBeenCalledOnce();
    expect(haptics.selection).not.toHaveBeenCalled();
    fixture.detectChanges();
    await fixture.whenStable();

    expect(saveManualMeasurement).toHaveBeenCalledWith({
      mode: 'create',
      clientMutationId: expect.stringMatching(/^[0-9a-f-]{36}$/i),
      metricId: HEALTH_METRIC_IDS.BodyWeight,
      canonicalValue: 72.4,
      observedAtMs: todayStartMs + 10_000,
      timezoneOffsetSeconds: 7_200,
    }, 'user-1');
    expect(loadMetricRange.mock.calls.length).toBeGreaterThan(callsBeforeMutation);
    expect(component.manualMutationBusy()).toBe(false);
    expect(component.metricDetailOpen()).toBe(true);
    expect(addButton.disabled).toBe(false);
    expect(addButton.querySelector('mat-spinner')).toBeNull();
    expect(addButton.querySelector('.health-add-measurement-content')).toBe(contentRow);
    expect(contentRow.querySelector('mat-icon')?.parentElement).toBe(contentRow);
    expect(host.querySelector('[role="status"].cdk-visually-hidden')?.textContent?.trim()).toBe('');
  });

  it('reveals a saved measurement after midnight without changing the remembered range', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });

    try {
      vi.setSystemTime(new Date(2026, 8, 6, 23, 59));
      await createComponent(undefined, '14d');
      expect(component.selectedWindow().endDate).toBe('2026-09-06');
      vi.setSystemTime(new Date(2026, 8, 7, 0, 1));
      const observed = new Date();
      const closed = new Subject<unknown>();
      vi.spyOn(fixture.debugElement.injector.get(MatDialog), 'open').mockReturnValue({
        afterClosed: () => closed.asObservable(), close: vi.fn(),
      } as never);
      component.openManualMeasurement();
      closed.next({
        metricId: HEALTH_METRIC_IDS.BodyFat, canonicalValue: 20,
        observedAtMs: observed.getTime(), timezoneOffsetSeconds: -observed.getTimezoneOffset() * 60,
      });
      await fixture.whenStable();
      fixture.detectChanges();
      expect(saveManualMeasurement).toHaveBeenCalledOnce();
      expect(component.selectedWindow()).toMatchObject({ endDate: '2026-09-07', range: '14d' });
      expect(component.selectedMetric()).toBe(HEALTH_METRIC_IDS.BodyFat);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reveals an edited measurement whose original timezone is already on the next calendar day', async () => {
    vi.stubEnv('TZ', 'UTC');
    vi.useFakeTimers({ toFake: ['Date'] });

    try {
      vi.setSystemTime(Date.UTC(2026, 8, 6, 20));
      await createComponent(undefined, '14d');

      const measurement: ManualHealthObservationEdit = {
        sourceRecordId: 'manual-record', expectedRevisionOrder: 1,
        metricId: HEALTH_METRIC_IDS.BodyFat, canonicalValue: 20,
        observedAtMs: Date.now(), timezoneOffsetSeconds: 9 * 3600,
      };

      const closed = new Subject<unknown>();
      vi.spyOn(fixture.debugElement.injector.get(MatDialog), 'open').mockReturnValue({
        afterClosed: () => closed.asObservable(), close: vi.fn(),
      } as never);
      await component.editManualMeasurement(measurement);
      closed.next({
        metricId: measurement.metricId, canonicalValue: 21,
        observedAtMs: measurement.observedAtMs, timezoneOffsetSeconds: measurement.timezoneOffsetSeconds,
      });
      await fixture.whenStable();
      fixture.detectChanges();
      expect(saveManualMeasurement).toHaveBeenCalledOnce();
      expect(component.selectedWindow()).toMatchObject({ endDate: '2026-09-07', range: '14d' });
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });

  it.each(['success', 'failure'])('ignores a stale create %s without clearing the new account mutation', async outcome => {
    await createComponent();
    const value = { canonicalValue: 72, observedAtMs: todayStartMs, timezoneOffsetSeconds: 0 };

    const mutations = component as unknown as {
      createManualMeasurement(metricId: typeof HEALTH_METRIC_IDS.BodyWeight, measurement: typeof value): Promise<void>;
    };

    let finishOld!: () => void;
    let finishNew!: () => void;
    saveManualMeasurement.mockReturnValueOnce(new Promise((resolve, reject) => {
      finishOld = () => outcome === 'success' ? resolve({ sourceRecordId: 'old', revisionOrder: 1 })
        : reject(new Error('delayed failure'));
    })).mockReturnValueOnce(new Promise(resolve => {
      finishNew = () => resolve({ sourceRecordId: 'new', revisionOrder: 1 });
    }));
    const notice = vi.spyOn(TestBed.inject(MatSnackBar), 'open');
    const oldRequest = mutations.createManualMeasurement(HEALTH_METRIC_IDS.BodyWeight, value);
    setCurrentUserID('user-2');
    fixture.detectChanges();
    await fixture.whenStable();
    const newRequest = mutations.createManualMeasurement(HEALTH_METRIC_IDS.BodyWeight, value);
    finishOld();
    await oldRequest;
    expect(component.manualMutationBusy()).toBe(true);
    expect(notice).not.toHaveBeenCalled();
    expect(haptics.success).not.toHaveBeenCalled();
    expect(haptics.error).not.toHaveBeenCalled();
    finishNew();
    await newRequest;
    expect(component.manualMutationBusy()).toBe(false);
    expect(saveManualMeasurement.mock.calls.map(([, uid]) => uid)).toEqual(['user-1', 'user-2']);
  });

  it('reuses the same idempotency key when the user retries an ambiguous create failure', async () => {
    await createComponent(metricId => Promise.resolve(rangeLoad(metricId, true)));
    const retryAction = new Subject<void>();
    const snackBar = TestBed.inject(MatSnackBar);
    vi.spyOn(snackBar, 'open').mockReturnValue({
      onAction: () => retryAction.asObservable(),
    } as never);
    saveManualMeasurement
      .mockRejectedValueOnce(new Error('ambiguous response'))
      .mockResolvedValueOnce({ sourceRecordId: 'opaque', revisionOrder: 1 });
    const mutationId = '123e4567-e89b-42d3-a456-426614174000';

    const value = {
      canonicalValue: 72.4,
      observedAtMs: todayStartMs + 10_000,
      timezoneOffsetSeconds: 7_200,
    };

    await (component as unknown as {
      createManualMeasurement: (
        metricId: typeof HEALTH_METRIC_IDS.BodyWeight,
        measurement: typeof value,
        clientMutationId: string,
      ) => Promise<void>;
    }).createManualMeasurement(HEALTH_METRIC_IDS.BodyWeight, value, mutationId);
    expect(haptics.error).toHaveBeenCalledOnce();
    expect(haptics.success).not.toHaveBeenCalled();
    retryAction.next();

    await vi.waitFor(() => expect(saveManualMeasurement).toHaveBeenCalledTimes(2));
    expect(saveManualMeasurement.mock.calls.map(([request]) => request.clientMutationId))
      .toEqual([mutationId, mutationId]);
    expect(haptics.selection).toHaveBeenCalledOnce();
    expect(haptics.success).toHaveBeenCalledOnce();
  });

  it('does not submit a manual measurement when the browser cannot create a secure UUID', async () => {
    await createComponent(metricId => Promise.resolve(rangeLoad(metricId, true)));
    vi.spyOn(TestBed.inject(BrowserCompatibilityService), 'createRandomUUID').mockReturnValue(null);
    const snackBar = TestBed.inject(MatSnackBar);
    const notice = vi.spyOn(snackBar, 'open');

    await (component as unknown as {
      createManualMeasurement: (
        metricId: typeof HEALTH_METRIC_IDS.BodyWeight,
        measurement: {
          canonicalValue: number;
          observedAtMs: number;
          timezoneOffsetSeconds: number;
        },
      ) => Promise<void>;
    }).createManualMeasurement(HEALTH_METRIC_IDS.BodyWeight, {
      canonicalValue: 72.4,
      observedAtMs: todayStartMs + 10_000,
      timezoneOffsetSeconds: 7_200,
    });

    expect(saveManualMeasurement).not.toHaveBeenCalled();
    expect(notice).toHaveBeenCalledWith(
      'This browser cannot create a secure measurement ID.',
      'Dismiss',
      { duration: 5000 },
    );
    expect(component.manualMutationBusy()).toBe(false);
  });

  it('offers manual creation and exposes edit/delete actions only for manual observations', async () => {
    const manualRecord = manualSourceRecord(HEALTH_METRIC_IDS.BodyWeight, 72.4, 'manual');
    await createComponent(metricId => {
      const records = metricId === HEALTH_METRIC_IDS.BodyWeight ? [manualRecord] : [];

      const result = projectLoadedHealthRange(records, [], {
        startDate: new Date(todayStartMs - (29 * 24 * 60 * 60 * 1000)).toISOString().slice(0, 10),
        endDate: todayDate,
        metricIds: [metricId],
        includeSamples: false,
      }, { sourceRecordsComplete: true, samplesComplete: true });

      return Promise.resolve({
        result,
        limitReached: null,
        sourceRecordCount: records.length,
        sampleChunkCount: 0,
        samplePointCount: 0,
        serializedBytes: 500,
        hasMatchingSourceRecords: records.length > 0,
        hasSampleBackedMetric: false,
        providers: records.map(record => record.source.provider),
        sampleBackedProviders: [],
      });
    });

    component.selectMetric(HEALTH_METRIC_IDS.BodyWeight);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const host = requireTestElement(fixture.nativeElement, HTMLElement);
    expect(host.querySelector('.health-add-measurement')?.textContent).toContain('Add measurement');
    expect(host.querySelector('[aria-label="Edit manual measurement"]')).toBeTruthy();
    expect(host.querySelector('[aria-label="Delete manual measurement"]')).toBeTruthy();
    expect(component.metricRows()[0]?.manualMeasurement).toMatchObject({
      expectedRevisionOrder: 4,
      metricId: HEALTH_METRIC_IDS.BodyWeight,
      canonicalValue: 72.4,
      timezoneOffsetSeconds: 7_200,
    });
  });

  it('updates and deletes only the selected manual record revision', async () => {
    await createComponent(metricId => Promise.resolve(rangeLoad(metricId, true)));
    component.selectMetric(HEALTH_METRIC_IDS.Vo2Max);
    await fixture.whenStable();

    const measurement: ManualHealthObservationEdit = {
      sourceRecordId: 'manual-record',
      expectedRevisionOrder: 42,
      metricId: HEALTH_METRIC_IDS.Vo2Max,
      canonicalValue: 51,
      observedAtMs: todayStartMs,
      timezoneOffsetSeconds: 7_200,
      vo2Context: 'running',
      vo2Method: 'lab_test',
    };

    await (component as unknown as {
      updateManualMeasurement: (
        current: ManualHealthObservationEdit,
        value: {
          canonicalValue: number;
          observedAtMs: number;
          timezoneOffsetSeconds: number;
          vo2Context: 'cycling';
          vo2Method: 'field_test';
        },
      ) => Promise<void>;
    }).updateManualMeasurement(measurement, {
      canonicalValue: 53,
      observedAtMs: todayStartMs + 20_000,
      timezoneOffsetSeconds: 7_200,
      vo2Context: 'cycling',
      vo2Method: 'field_test',
    });
    await (component as unknown as {
      removeManualMeasurement: (current: ManualHealthObservationEdit) => Promise<void>;
    }).removeManualMeasurement(measurement);

    expect(saveManualMeasurement).toHaveBeenCalledWith({
      mode: 'update',
      sourceRecordId: 'manual-record',
      expectedRevisionOrder: 42,
      metricId: HEALTH_METRIC_IDS.Vo2Max,
      canonicalValue: 53,
      observedAtMs: todayStartMs + 20_000,
      timezoneOffsetSeconds: 7_200,
      vo2Context: 'cycling',
      vo2Method: 'field_test',
    }, 'user-1');
    expect(deleteManualMeasurement).toHaveBeenCalledWith({
      sourceRecordId: 'manual-record',
      expectedRevisionOrder: 42,
    }, 'user-1');
    expect(haptics.success).toHaveBeenCalledTimes(2);
    expect(component.manualMutationBusy()).toBe(false);
  });

  it('refreshes selected and priority data when sync-state timestamps advance', async () => {
    await createComponent();
    expect(loadMetricRange).toHaveBeenCalledTimes(3);
    expect(loadAvailableMetricIds).toHaveBeenCalledTimes(1);

    syncStates.next([{
      provider: HEALTH_PROVIDERS.GarminAPI,
      status: HEALTH_SYNC_STATUSES.Ready,
      lastSyncedAtMs: todayStartMs + 1_000,
      updatedAtMs: 2,
    }]);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(loadMetricRange.mock.calls.length).toBeGreaterThanOrEqual(6);
    expect(loadAvailableMetricIds).toHaveBeenCalledTimes(2);
  });

  it('keeps rendered highlights mounted while a sync-driven refresh is pending', async () => {
    await createComponent();
    const host = requireTestElement(fixture.nativeElement, HTMLElement);
    const priorityGrid = host.querySelector('.health-priority-grid');
    const sleepSummary = host.querySelector('app-health-sleep-stage-summary');
    const originalText = priorityGrid?.textContent;
    loadMetricRange.mockImplementation(() => new Promise<HealthWorkspaceRangeLoad>(() => undefined));

    syncStates.next([{
      provider: HEALTH_PROVIDERS.GarminAPI,
      status: HEALTH_SYNC_STATUSES.Ready,
      lastSyncedAtMs: todayStartMs + 1_000,
      updatedAtMs: 2,
    }]);
    fixture.detectChanges();
    await Promise.resolve();
    fixture.detectChanges();

    expect(host.querySelector('.health-priority-grid')).toBe(priorityGrid);
    expect(host.querySelector('app-health-sleep-stage-summary')).toBe(sleepSummary);
    expect(priorityGrid?.textContent).toBe(originalText);
    expect(priorityGrid?.textContent).not.toContain('Loading sources…');
  });

  it.each([HEALTH_PROVIDERS.GarminAPI, HEALTH_PROVIDERS.SuuntoApp, HEALTH_PROVIDERS.COROSAPI])(
    'distinguishes pending retries, exhausted failures and recovery for %s', async provider => {
      await createComponent();
      const lastSyncedAtMs = todayStartMs + 1_000;
      const view = () => component.syncStateViews().find(row => row.provider === provider)!;
      syncStates.next([{ provider, status: HEALTH_SYNC_STATUSES.Failed, retryPending: true, lastSyncedAtMs, updatedAtMs: 2 }]);
      fixture.detectChanges();
      expect(view()).toMatchObject({ statusLabel: 'Retrying', tone: 'delayed' });
      expect(view().statusTooltip).toContain('retry automatically; no action is needed');
      const updateText = view().lastUpdateText;
      syncStates.next([{ provider, status: HEALTH_SYNC_STATUSES.Failed, retryPending: false, lastSyncedAtMs, updatedAtMs: 3 }]);
      fixture.detectChanges();
      expect(view()).toMatchObject({ statusLabel: 'Sync failed', tone: 'error', lastUpdateText: updateText });
      syncStates.next([{ provider, status: HEALTH_SYNC_STATUSES.Ready, lastSyncedAtMs, updatedAtMs: 4 }]);
      fixture.detectChanges();
      expect(view().statusLabel).toBe('Current');
      syncStates.next([{ provider, status: HEALTH_SYNC_STATUSES.Failed, lastSyncedAtMs, updatedAtMs: 5 }]);
      fixture.detectChanges();
      expect(view().statusLabel).toBe('Sync failed');
    },
  );

  it('shows the newest provider sync timestamp even when an older field is also present', async () => {
    await createComponent();
    const newestTimestamp = todayStartMs + (2 * 60 * 60 * 1000);
    syncStates.next([{
      provider: HEALTH_PROVIDERS.GarminAPI,
      status: HEALTH_SYNC_STATUSES.Ready,
      lastSyncedAtMs: todayStartMs + (60 * 60 * 1000),
      lastWebhookAtMs: newestTimestamp,
      updatedAtMs: 2,
    }]);
    fixture.detectChanges();

    const expectedDate = new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(newestTimestamp));

    expect(component.syncStateViews()[0].lastUpdateText).toContain(expectedDate);
  });

  it('maps sync-state permission failures to Connectivity instead of emitting an unhandled error', async () => {
    await createComponent();

    syncStates.error({ code: 'permission-denied' });
    fixture.detectChanges();

    const host = requireTestElement(fixture.nativeElement, HTMLElement);
    expect(component.syncStatesStatus()).toBe('denied');
    expect(host.querySelector('.health-sources-dot[data-tone="error"]')).toBeTruthy();
    component.openSources();
    expect(openBottomSheet.mock.calls[0][1].data.syncStatus).toBe('denied');
  });

  it('maps ready source recency to current, delayed, stale, and waiting source-sheet states', async () => {
    await createComponent();
    const nowMs = Date.now();
    syncStates.next([
      {
        provider: HEALTH_PROVIDERS.GarminAPI,
        status: HEALTH_SYNC_STATUSES.Ready,
        lastSyncedAtMs: nowMs - (2 * 60 * 60 * 1000),
        updatedAtMs: 4,
      },
      {
        provider: HEALTH_PROVIDERS.SuuntoApp,
        status: HEALTH_SYNC_STATUSES.Ready,
        lastSyncedAtMs: nowMs - (2 * 24 * 60 * 60 * 1000),
        updatedAtMs: 3,
      },
      {
        provider: HEALTH_PROVIDERS.COROSAPI,
        status: HEALTH_SYNC_STATUSES.Ready,
        lastSyncedAtMs: nowMs - (8 * 24 * 60 * 60 * 1000),
        updatedAtMs: 2,
      },
      {
        provider: HEALTH_PROVIDERS.WahooAPI,
        status: HEALTH_SYNC_STATUSES.Ready,
        updatedAtMs: 1,
      },
    ]);
    fixture.detectChanges();

    expect(Object.fromEntries(component.syncStateViews().map(state => [state.provider, {
      statusLabel: state.statusLabel,
      tone: state.tone,
      statusTooltip: state.statusTooltip,
    }]))).toEqual({
      [HEALTH_PROVIDERS.COROSAPI]: {
        statusLabel: 'Stale',
        tone: 'stale',
        statusTooltip: 'Stale: no source update has arrived for more than 7 days.',
      },
      [HEALTH_PROVIDERS.GarminAPI]: {
        statusLabel: 'Current',
        tone: 'current',
        statusTooltip: 'Current: the latest source update arrived within the last 36 hours.',
      },
      [HEALTH_PROVIDERS.SuuntoApp]: {
        statusLabel: 'Delayed',
        tone: 'delayed',
        statusTooltip: 'Delayed: the latest source update is between 36 hours and 7 days old.',
      },
      [HEALTH_PROVIDERS.WahooAPI]: {
        statusLabel: 'Waiting',
        tone: 'neutral',
        statusTooltip: 'Waiting: no Health update has arrived yet.',
      },
    });
    component.openSources();
    const options = openBottomSheet.mock.calls[0][1].data.providers;
    expect(options).toHaveLength(4);
    expect(options.find(option => option.provider === HEALTH_PROVIDERS.GarminAPI).sync.tone).toBe('current');
    expect(options.find(option => option.provider === HEALTH_PROVIDERS.SuuntoApp).sync.tone).toBe('delayed');
    expect(component.sourceAttention()).toBe('error');
  });

  it('removes the provider footer and its old import surface', async () => {
    await createComponent();
    const host = requireTestElement(fixture.nativeElement, HTMLElement);
    expect(host.querySelector('.health-sync-footer')).toBeNull();
    expect(host.querySelector('.health-mobile-view-options')).toBeNull();
    expect(host.textContent).not.toContain('Import history');
    expect('startHistoryImport' in component).toBe(false);
    expect(host.querySelector('.health-sources-button')).not.toBeNull();
  });

  it('refreshes when one provider advances below another provider timestamp', async () => {
    await createComponent();
    syncStates.next([
      {
        provider: HEALTH_PROVIDERS.GarminAPI,
        status: HEALTH_SYNC_STATUSES.Ready,
        lastSyncedAtMs: todayStartMs,
        updatedAtMs: 30,
      },
      {
        provider: HEALTH_PROVIDERS.SuuntoApp,
        status: HEALTH_SYNC_STATUSES.Ready,
        lastSyncedAtMs: todayStartMs,
        updatedAtMs: 10,
      },
    ]);
    fixture.detectChanges();
    await fixture.whenStable();
    const callCountAfterGarminAdvanced = loadMetricRange.mock.calls.length;

    syncStates.next([
      {
        provider: HEALTH_PROVIDERS.GarminAPI,
        status: HEALTH_SYNC_STATUSES.Ready,
        lastSyncedAtMs: todayStartMs,
        updatedAtMs: 30,
      },
      {
        provider: HEALTH_PROVIDERS.SuuntoApp,
        status: HEALTH_SYNC_STATUSES.Ready,
        lastSyncedAtMs: todayStartMs,
        updatedAtMs: 20,
      },
    ]);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(loadMetricRange.mock.calls.length).toBeGreaterThanOrEqual(callCountAfterGarminAdvanced + 3);
  });

  it('maps denied reads to Connectivity, but keeps empty windows actionable in place', async () => {
    await createComponent(() => Promise.reject({ code: 'permission-denied' }));
    expect(requireTestElement(fixture.nativeElement, HTMLElement).textContent).toContain('Health data access was denied');
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('[routerlink="/services"]')).toBeTruthy();

    TestBed.resetTestingModule();
    await createComponent(metricId => Promise.resolve(rangeLoad(metricId, true)));
    const emptyState = requireTestElement(fixture.nativeElement, HTMLElement).querySelector('.health-detail-state');
    expect(emptyState?.textContent).toContain('No Resting heart rate data in this window');
    expect(emptyState?.textContent).toContain('Choose another date range or a metric with imported readings.');
    expect(emptyState?.querySelector('[routerlink="/services"]')).toBeNull();
  });

  it('clamps sample-only metrics to 90 days and prevents reopening an unsupported year', async () => {
    await createComponent(undefined, undefined, {
      sleepSessions: [], metricIds: [HEALTH_METRIC_IDS.StressState],
    });
    loadMetricRange.mockImplementation((_uid: string, request: { metricId: HealthMetricId }) => Promise.resolve({
      ...rangeLoad(request.metricId, true),
      hasMatchingSourceRecords: true,
      hasSampleBackedMetric: true,
      providers: [HEALTH_PROVIDERS.GarminAPI],
      sampleBackedProviders: [HEALTH_PROVIDERS.GarminAPI],
    }));

    component.selectMetric(HEALTH_METRIC_IDS.StressState);
    component.selectRange('1y');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component.routeState().range).toBe('90d');
    expect(component.selectedWindow().includeSamples).toBe(true);
    expect(component.isRangeDisabled('1y')).toBe(true);
    expect(updateHealthWorkspacePreferences).toHaveBeenLastCalledWith('user-1', {
      metric: HEALTH_METRIC_IDS.StressState,
      range: '90d',
    });
  });

  it('keeps sample-only providers filterable and scopes the long-range explanation', async () => {
    await createComponent(undefined, undefined, {
      sleepSessions: [], metricIds: [HEALTH_METRIC_IDS.StressState],
    });
    loadMetricRange.mockImplementation((_uid: string, request: { metricId: HealthMetricId }) => Promise.resolve({
      ...rangeLoad(request.metricId, true),
      hasMatchingSourceRecords: true,
      hasSampleBackedMetric: true,
      providers: [HEALTH_PROVIDERS.GarminAPI, HEALTH_PROVIDERS.COROSAPI],
      sampleBackedProviders: [HEALTH_PROVIDERS.GarminAPI],
    }));

    component.selectMetric(HEALTH_METRIC_IDS.StressState);
    component.selectRange('90d');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component.availableProviders()).toEqual([HEALTH_PROVIDERS.COROSAPI, HEALTH_PROVIDERS.GarminAPI]);
    expect(component.sampleOnlyLongRange()).toBe(false);
    expect(component.isRangeDisabled('1y')).toBe(true);

    component.toggleProvider(HEALTH_PROVIDERS.COROSAPI);
    fixture.detectChanges();

    expect(component.isRangeDisabled('1y')).toBe(false);
    expect(requireTestElement(fixture.nativeElement, HTMLElement).textContent).toContain('No Stress state data in this window');
  });

  it('explains a missing sample-only source even when another provider has visible summaries', async () => {
    await createComponent();
    loadMetricRange.mockImplementation((_uid: string, request: { metricId: HealthMetricId }) => Promise.resolve({
      ...rangeLoad(request.metricId, false, false),
      providers: [HEALTH_PROVIDERS.GarminAPI, HEALTH_PROVIDERS.COROSAPI, HEALTH_PROVIDERS.SuuntoApp],
      sampleBackedProviders: [HEALTH_PROVIDERS.SuuntoApp],
    }));
    component.selectMetric(HEALTH_METRIC_IDS.HeartRate);
    component.selectRange('1y');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(component.hasData()).toBe(true);
    expect(component.omittedSampleSourceNotice()).toContain('Suunto: detailed readings exist');
    expect(requireTestElement(fixture.nativeElement, HTMLElement).textContent).toContain('no daily summary is available');
    component.toggleProvider(HEALTH_PROVIDERS.GarminAPI);
    fixture.detectChanges();
    expect(component.omittedSampleSourceNotice()).toBeNull();
  });

  it('shows pending preference saves in the reserved date-header slot without replacing the chart', async () => {
    await createComponent();
    let finishSave!: () => void;
    updateHealthWorkspacePreferences.mockImplementationOnce(() => new Promise<void>(resolve => { finishSave = resolve; }));
    const root = requireTestElement(fixture.nativeElement, HTMLElement);
    const progress = root.querySelector('.health-detail-window .health-view-progress');

    component.selectRange('14d');
    fixture.detectChanges();
    expect(component.isSavingPreferences()).toBe(true);
    expect(progress?.querySelector('mat-spinner')).toBeTruthy();
    expect(progress?.textContent).toContain('Saving Health view');
    expect(root.querySelector('.health-range-save-status')).toBeNull();
    // The new date window legitimately loads new readings; the pending settings
    // write must neither hide them nor replace their chart when saving finishes.
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(root.querySelector('app-health-metric-chart')).toBeTruthy();
    });
    const chart = root.querySelector('app-health-metric-chart');
    expect(component.isSavingPreferences()).toBe(true);

    finishSave();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(component.isSavingPreferences()).toBe(false);
    expect(root.querySelector('.health-view-progress')).toBe(progress);
    expect(progress?.querySelector('mat-spinner')).toBeNull();
    expect(root.querySelector('app-health-metric-chart')).toBe(chart);
    expect(haptics.selection).toHaveBeenCalledTimes(1);
  });

  it('keeps a selected Health view active and offers retry when preference persistence fails', async () => {
    await createComponent();
    updateHealthWorkspacePreferences.mockRejectedValueOnce(new Error('offline'));

    component.selectMetric(HEALTH_METRIC_IDS.Steps);
    await fixture.whenStable();
    updateHealthWorkspacePreferences.mockRejectedValueOnce(new Error('offline'));
    component.selectRange('1y');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component.routeState().range).toBe('1y');
    expect(component.preferencesSaveFailed()).toBe(true);
    expect(haptics.error).toHaveBeenCalledTimes(2);
    expect(requireTestElement(fixture.nativeElement, HTMLElement).textContent).toContain('This Health view is active, but it was not saved');

    component.retryPreferenceSave();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(updateHealthWorkspacePreferences).toHaveBeenLastCalledWith('user-1', {
      metric: HEALTH_METRIC_IDS.Steps,
      range: '1y',
    });
    expect(component.preferencesSaveFailed()).toBe(false);
  });
});
