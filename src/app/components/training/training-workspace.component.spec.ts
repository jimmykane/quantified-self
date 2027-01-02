import { APPROVED_REMAINING_SPORT_CASES } from '@shared/testing/training-remaining-sport-cases';
import { APPROVED_WATER_TEAM_SPORT_CASES } from '@shared/testing/training-water-team-cases';
import { TrainingBuildMetricsComponent } from '../shared/training-summary/training-build-metrics.component';
import { TrainingMixDetailsComponent } from '../shared/training-summary/training-mix-details.component';
import { ComponentFixture, TestBed, type TestModuleMetadata } from '@angular/core/testing';
import { Component, LOCALE_ID, NO_ERRORS_SCHEMA, signal, input } from '@angular/core';
import { MatMenuModule } from '@angular/material/menu';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatButtonModule } from '@angular/material/button';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BehaviorSubject, concat, NEVER, of, Subject, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppThemes, DistanceUnits } from '@sports-alliance/sports-lib';
import { AppAuthService } from '../../authentication/app.auth.service';
import { AppThemeService } from '../../services/app.theme.service';
import { AppSleepService } from '../../services/app.sleep.service';
import { AppAnalyticsService } from '../../services/app.analytics.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { SLEEP_PROVIDERS, type SleepSession } from '@shared/sleep';
import { DERIVED_TRAINING_POWER_SYSTEMS_POLICY_VERSION } from '@shared/derived-metrics';
import type {
  DerivedTrainingDurabilityMetricPayload,
  TrainingBuildBenchmarkSelection,
} from '@shared/derived-metrics';
import { normalizeUserUnitSettings } from '@shared/unit-aware-display';
import {
  DashboardDerivedMetricsService,
  createDashboardDerivedMetricsMissingState,
  TRAINING_WORKSPACE_DERIVED_METRIC_KINDS,
  type DashboardDerivedMetricsState,
} from '../../services/dashboard-derived-metrics.service';
import { TrainingWorkspaceComponent } from './training-workspace.component';
import { TrainingMetricTextComponent } from './training-metric-text.component';
import { SectionComponent } from '../shared/section/section.component';
import { PageHeaderComponent } from '../shared/page-header/page-header.component';
import { MetricIndicatorComponent } from '../shared/metric-indicator/metric-indicator.component';
import { TrainingSummaryCardsComponent } from '../shared/training-summary/training-summary-cards.component';
import { ActiveSicknessNoteComponent } from '../timeline-notes/active-sickness-note.component';
import { TrainingMetricGridComponent } from '../shared/training-summary/training-metric-grid.component';
import { getDateTimeFormatter } from '../../helpers/date-time-format.helper';
import { HapticTapDirective } from '../../directives/haptic-tap.directive';
import { By } from '@angular/platform-browser';
import type { TimelineNoteChartContext } from '../../helpers/timeline-notes-chart.helper';
import { OverlayContainer } from '@angular/cdk/overlay';
import { buildDashboardFormPointsFromDailyLoads } from '../../helpers/dashboard-form.helper';
import { requireTestElement, optionalTestElement } from '../../test-support/dom-elements';

@Component({ selector: 'app-timeline-notes-workspace', standalone: true, template: '<button>Timeline notes</button>' })
class TimelineNotesWorkspaceStubComponent { context = signal<TimelineNoteChartContext | null>(null); }

@Component({ selector: 'app-current-plan-rest-day', standalone: true, template: '' })
class CurrentPlanRestDayStubComponent { ownerUid = input<string | null>(null); localDate = input(''); isRestDay = signal(false); }

function createSleepService(sessions: readonly SleepSession[] = []) {
  return {
    watchForDashboard: vi.fn(() => of([...sessions])),
  };
}

function createDeferredVoidPromise() {
  let resolve!: () => void;
  let reject!: (reason?: unknown) => void;

  const promise = new Promise<void>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });

  return { promise, resolve, reject };
}

function createRouteReadyDerivedState(
  overrides: Partial<DashboardDerivedMetricsState> = {},
): DashboardDerivedMetricsState {
  return {
    ...createDashboardDerivedMetricsMissingState(),
    formStatus: 'ready',
    recoveryNowStatus: 'ready',
    acwrStatus: 'ready',
    rampRateStatus: 'ready',
    monotonyStrainStatus: 'ready',
    formNowStatus: 'ready',
    formPlus7dStatus: 'ready',
    freshnessForecastStatus: 'ready',
    intensityDistributionStatus: 'ready',
    trainingSummaryStatus: 'ready',
    trainingBuildComparisonStatus: 'ready',
    trainingCapacityStatus: 'ready',
    trainingExplanationStatus: 'ready',
    trainingDurabilityStatus: 'ready',
    trainingReadinessStatus: 'ready',
    bodyWeightTrendStatus: 'ready',
    powerCurveStatus: 'ready',
    trainingSwimPerformanceStatus: 'ready',
    trainingPowerSystemsStatus: 'ready',
    ...overrides,
  };
}

function createExcludedCyclingDurabilityPayload(): DerivedTrainingDurabilityMetricPayload {
  const coverage = {
    candidateActivityCount: 2,
    evidenceActivityCount: 2,
    eligibleActivityCount: 0,
    missingEvidenceActivityCount: 0,
    excludedActivityCount: 2,
    eligibilityRatio: 0,
    exclusions: [
      { reason: 'missing-output', activityCount: 1 },
      { reason: 'insufficient-duration', activityCount: 1 },
    ],
  };

  const window = (periodDays: 28 | 7) => ({
    periodDays,
    windowStartDayMs: 1,
    windowEndDayMs: 2,
    coverage,
    summaries: [],
  });

  return {
    dayBoundary: 'UTC',
    asOfDayMs: 2,
    currentWindowDays: 28,
    baselineBlockCount: 3,
    weeklyPointCount: 12,
    excludesMergedEvents: true,
    excludesFutureEvents: true,
    evidenceSource: 'persisted-activity-stat',
    scopes: [{
      scope: 'cycling',
      current: window(28),
      baselineBlocks: Array.from({ length: 3 }, () => window(28)),
      usual: { coverage, summaries: [] },
      weeks: Array.from({ length: 12 }, () => window(7)),
      recentSupportingEvents: [],
    }],
  };
}

describe('TrainingWorkspaceComponent', () => {
  let analyticsService: { logEvent: ReturnType<typeof vi.fn> };

  it.each(['missing', 'stale', 'failed'] as const)('ignores retired body-weight %s status in the Training route disclosure', status => {
    const component = Object.create(TrainingWorkspaceComponent.prototype) as TrainingWorkspaceComponent;
    Object.assign(component, {
      isOverviewDestination: true,
      isPowerSystemsSectionVisible: false,
      derivedState: createRouteReadyDerivedState({ bodyWeightTrendStatus: status }),
      derivedMetricsStatusExpanded: signal(false),
    });
    (component as unknown as { refreshDerivedMetricsRouteStatus(): void }).refreshDerivedMetricsRouteStatus();
    expect(component.derivedMetricsRouteStatus).toBeNull();
  });

  it('maps only real load histories, not strain as monotony, and keeps forecasts separate', () => {
    const component = Object.create(TrainingWorkspaceComponent.prototype) as TrainingWorkspaceComponent;
    const time = Date.UTC(2026, 7, 3);
    const trend8Weeks = [{ time, value: 0 }, { time: time + 7 * 86400000, value: null }];
    component.derivedState = createRouteReadyDerivedState({
      acwr: { ratio: 1.1, latestDayMs: time, acuteLoad7: 110, chronicLoad28: 100, trend8Weeks },
      monotonyStrain: { monotony: 1.2, strain: 600, weeklyLoad7: 500, latestDayMs: time, trend8Weeks },
    });
    component.loadMetrics = { ctlText: '62', atlText: '54', rampText: '+1.4', acwrText: '1.1', monotonyText: '1.2', strainText: '600', freshnessNowText: '+8', freshnessPlusSevenDaysText: '+15' };
    const current = { fitness: { trend8Weeks }, fatigue: { trend8Weeks }, rampRate: { trend8Weeks }, formNow: { trend8Weeks } };

    const metrics = (component as any).buildTrainingLoadMetricItems(current, [
      { dayMs: time, formSameDay: 8, isForecast: false },
      { dayMs: time + 86400000, formSameDay: 9, isForecast: true },
    ]);

    expect(metrics.find((metric: any) => metric.id === 'ctl').history.points).toEqual([
      { time, value: 0, valueText: '0' }, { time: time + 7 * 86400000, value: null, valueText: '--' },
    ]);
    expect(metrics.find((metric: any) => metric.id === 'monotony').history).toBeUndefined();
    expect(metrics.find((metric: any) => metric.id === 'strain').history.points[0].value).toBe(0);
    expect(metrics.find((metric: any) => metric.id === 'plus-seven-days').history).toMatchObject({
      mode: 'forecast', points: [{ time, value: 8, valueText: '+8' }, { time: time + 86400000, value: 9, valueText: '+9' }],
    });
    const noHistory = component['buildTrainingLoadMetricItems']();
    expect(noHistory.find((metric: any) => metric.id === 'ctl').history).toBeUndefined();
    expect(noHistory.find((metric: any) => metric.id === 'plus-seven-days').history).toBeUndefined();
    component.derivedState.formPoints = buildDashboardFormPointsFromDailyLoads([10, 20, 30].map((load, index) => ({ dayMs: time + index * 86400000, load })));
    component.derivedState.monotonyStrain!.latestDayMs = time + 2 * 86400000;
    const withMonotony = component['buildTrainingLoadMetricItems']();
    expect(withMonotony.find((metric: any) => metric.id === 'monotony').history).toMatchObject({
      caption: '8-week history', points: [{ time, value: 2.4495, valueText: '2.45' }],
    });
    expect(withMonotony.find((metric: any) => metric.id === 'strain').history.points[0].value).toBe(0);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  beforeEach(() => {
    analyticsService = { logEvent: vi.fn() };
  });

  function configureFixtureTestingModule(metadata: TestModuleMetadata) {
    TestBed.configureTestingModule({
      imports: [
        TrainingMetricTextComponent,
        TrainingBuildMetricsComponent,
        TrainingMixDetailsComponent,
        TimelineNotesWorkspaceStubComponent,
        MatMenuModule,
        MatTooltipModule,
        PageHeaderComponent,
        SectionComponent,
        TrainingSummaryCardsComponent,
        ActiveSicknessNoteComponent,
        CurrentPlanRestDayStubComponent,
        TrainingMetricGridComponent,
      ],
      providers: [{ provide: AppAnalyticsService, useValue: analyticsService }],
    });

    return TestBed.configureTestingModule(metadata);
  }

  it('renders the fixed training workspace without dashboard tile rendering', async () => {
    const trainingSummaryAsOfDayMs = Date.UTC(2026, 7, 6);

    const derivedState: DashboardDerivedMetricsState = {
      ...createDashboardDerivedMetricsMissingState(),
      formPoints: [],
      recoveryNow: {
        totalSeconds: 7_200,
        endTimeMs: Date.now(),
      },
      formStatus: 'ready', recoveryNowStatus: 'ready', acwrStatus: 'ready', rampRateStatus: 'ready',
      monotonyStrainStatus: 'ready', formNowStatus: 'ready', formPlus7dStatus: 'ready',
      easyPercentStatus: 'ready', hardPercentStatus: 'ready', efficiencyDelta4wStatus: 'ready',
      freshnessForecastStatus: 'ready', intensityDistributionStatus: 'ready', efficiencyTrendStatus: 'ready',
      trainingSummaryStatus: 'ready',
      trainingSummary: {
        asOfDayMs: trainingSummaryAsOfDayMs,
        currentWindowDays: 28,
        baselineWindowDays: 84,
        disciplines: [],
      },
    };

    const derivedMetrics = { watch: vi.fn(() => of(derivedState)), ensureForDashboard: vi.fn() };
    const haptics = { selection: vi.fn() };

    await configureFixtureTestingModule({
      imports: [MatButtonModule],
      declarations: [TrainingWorkspaceComponent, HapticTapDirective],
      providers: [
        { provide: AppHapticsService, useValue: haptics },
        { provide: AppAuthService, useValue: { user$: of({ uid: 'user-1' }) } },
        { provide: DashboardDerivedMetricsService, useValue: derivedMetrics },
        { provide: AppSleepService, useValue: createSleepService() },
        { provide: AppThemeService, useValue: { appTheme: () => AppThemes.Normal } },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();

    const fixture: ComponentFixture<TrainingWorkspaceComponent> = TestBed.createComponent(TrainingWorkspaceComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const element = requireTestElement(fixture.nativeElement, HTMLElement);
    expect(element.querySelector('#training-title')?.textContent?.trim()).toBe('Training');
    expect(element.querySelector('.qs-page-header__leading-icon')?.textContent?.trim()).toBe('monitoring');
    expect(element.querySelector('.qs-page-header__subtitle')?.textContent).toContain('Data through');
    expect(element.querySelector('.training-feedback-action')).toBeNull();
    expect(element.querySelector('.training-calendar-action')).toBeNull();
    expect(element.querySelector('.training-dashboard-action')).toBeNull();
    expect(element.querySelector('.training-plans-action')).toBeNull();
    expect(element.querySelector('a[href="/training/plans"]')).toBeNull();
    expect(element.querySelector('.training-page-actions')).toBeNull();
    expect(element.querySelector('.qs-page-header__actions')?.children).toHaveLength(0);
    expect(element.querySelector('.training-derived-metrics-retry')).toBeNull();
    expect(haptics.selection).not.toHaveBeenCalled();
    expect(element.querySelector('app-timeline-notes-workspace')?.hasAttribute('hidden')).toBe(true);
    expect(element.querySelector('app-page-header app-timeline-notes-workspace')).toBeNull();
    const sportVisibilityAction = element.querySelector('.training-sport-visibility-action');
    expect(sportVisibilityAction?.getAttribute('aria-label')).toContain('Choose sport shortcuts.');
    expect(sportVisibilityAction?.textContent).toContain('Shortcuts');
    const mobileDestination = element.querySelector('.training-destination-mobile');
    expect(mobileDestination?.querySelector('mat-select')).toBeNull();
    const mobileShortcuts = mobileDestination?.querySelector('.training-mobile-shortcuts');
    expect(mobileShortcuts?.textContent).toContain('All');
    expect(mobileShortcuts?.querySelectorAll('button.training-mobile-shortcut').length).toBeGreaterThan(0);
    expect(mobileDestination?.querySelector('mat-button-toggle-group')).toBeNull();
    expect(mobileDestination?.querySelector('mat-chip-listbox')).toBeNull();
    const mobileMoreAction = mobileDestination?.querySelector('.training-mobile-more-action');
    expect(mobileMoreAction?.textContent).not.toContain('More');
    expect(mobileMoreAction?.querySelector('mat-icon')?.textContent?.trim()).toBe('expand_more');
    expect(mobileMoreAction?.getAttribute('aria-label')).toBe('Choose from all training sports');
    expect(mobileMoreAction?.getAttribute('aria-haspopup')).toBe('dialog');
    expect(element.textContent).toContain('Viewing All training · All recorded training');
    expect(element.textContent).not.toContain('Best build vs now');
    const template = readFileSync(resolve(process.cwd(), 'src/app/components/training/training-workspace.component.html'), 'utf8');

    for (const actionClass of ['training-sport-visibility-action']) {
      expect(template).toMatch(new RegExp(`<[^>]+mat-button[^>]+class="${actionClass}"`, 's'));
      expect(template).not.toMatch(new RegExp(`<[^>]+mat-stroked-button[^>]+class="${actionClass}"`, 's'));
    }

    expect(element.querySelectorAll('.training-section[data-emphasis="primary"]')).toHaveLength(1);
    expect(element.querySelector('.training-status .qs-page-header--section #training-status-title')?.textContent)
      .toBe('Compared with your usual 28 days');
    expect(element.querySelector('app-training-summary-cards')).toBeTruthy();
    expect(element.querySelector('app-training-metric-grid .training-load-metrics')).toBeTruthy();
    expect(element.querySelector('.training-readiness-method')?.textContent).toContain('Freshness stays TSS-only');
    expect(element.textContent).toContain('What drove this');
    expect(element.textContent).toContain('How your load is changing');
    expect(element.textContent).toContain('Where your effort is going');
    expect(element.textContent).not.toContain('Settings vs recent evidence');
    expect(element.textContent).not.toContain('Recorded body weight');
    expect(element.textContent).not.toContain('Body context');
    const performanceGrid = element.querySelector('.training-performance-grid');
    const bodyContextSection = element.querySelector('.training-body-context-section');
    expect(performanceGrid).toBeNull();
    expect(bodyContextSection).toBeNull();
    expect(element.querySelector('app-training-body-weight-trend-chart')).toBeNull();
    expect(element.querySelector('main.training-workspace')?.lastElementChild?.getAttribute('aria-labelledby')).toBe('training-mix-title');
    expect(element.querySelector('app-durability-reading-guide[context="training"]')).toBeNull();
    expect(element.querySelector('app-tile-chart')).toBeNull();
    expect(fixture.componentInstance.freshnessForecastInfoTooltip).toContain('training load only');
    expect(fixture.componentInstance.freshnessForecastInfoTooltip).toContain('Sleep and other recovery signals appear separately');
    const recoveryContext = element.querySelector('.training-recovery-context');
    const importedRecovery = recoveryContext?.querySelector('.training-readiness-imported-recovery');
    const sleepHistory = recoveryContext?.querySelector('.training-recovery-history');
    const sleepHistoryDetails = optionalTestElement(sleepHistory?.querySelector('#training-recovery-history-details'), HTMLElement);
    expect(recoveryContext?.querySelector('#training-recovery-context-title')?.textContent).toContain('Recovery context');
    expect(element.querySelector('.training-readiness-source')?.nextElementSibling).toBe(recoveryContext);
    expect(importedRecovery?.textContent).toContain('Recovery left');
    expect(importedRecovery?.textContent).toContain('remaining · expected by');
    expect(importedRecovery?.textContent).toContain('Imported post-workout estimate');
    expect(importedRecovery?.textContent).toContain('separate from Readiness and Freshness');
    expect(sleepHistory?.querySelector('#training-recovery-history-title')?.textContent).toContain('Sleep history');
    expect(importedRecovery?.nextElementSibling).toBe(sleepHistory);
    expect(sleepHistoryDetails?.hidden).toBe(true);
    expect((importedRecovery as HTMLElement | null)?.hidden).toBe(false);
    expect(element.querySelector('#training-recovery-history-details .training-readiness-imported-recovery')).toBeNull();
    const sleepDetailsButton = optionalTestElement(sleepHistory?.querySelector('button'), HTMLButtonElement);
    expect(sleepDetailsButton?.textContent).toContain('Show sleep details');
    sleepDetailsButton?.click();
    fixture.detectChanges();
    expect(sleepDetailsButton?.textContent).toContain('Hide sleep details');
    expect(sleepHistoryDetails?.hidden).toBe(false);
    expect(element.querySelector('.training-status-grid .training-recovery-estimate-panel')).toBeNull();
    expect(element.querySelector('.training-mix-panel')).toBeNull();
    expect(element.querySelector('.training-capacity-panel')).toBeNull();
    expect(element.textContent).toContain('No eligible running, cycling, swimming, rowing, walking & hiking, nordic skiing, strength, fitness & gym, paddling, wheelchair training, climbing & mountaineering, mountain snow sports, skating, combat & martial arts, dance, team sports, racket sports, precision sports, water sports, diving, performance sports, outdoor adventures, aerial sports, motorized activities or other training workouts in the last 28 days.');
    expect(element.textContent).not.toContain('Preparing imported capacity markers');
    expect(element.querySelector('.training-power-systems-section')).toBeNull();
    expect(derivedMetrics.ensureForDashboard).toHaveBeenCalledTimes(1);
    const workspace = fixture.debugElement.query(By.directive(TimelineNotesWorkspaceStubComponent)).componentInstance as TimelineNotesWorkspaceStubComponent;
    const readiness = fixture.componentInstance.trainingReadiness.scoreText;
    fixture.componentInstance.trainingStatus = { ...fixture.componentInstance.trainingStatus, stateLabel: 'Fresh', stateCaption: 'Ready to train' };
    fixture.componentInstance.trainingSummaryCards = [{ id: 'state', kind: 'state', label: 'State', valueText: 'Fresh', captionText: 'Ready to train' }];
    workspace.context.set({ ownerUid: 'user-1', notes: [{ id: 'sickness', category: 'sickness', title: 'Sore throat',
      startDate: '2020-01-01', endDate: null, timeZone: 'UTC', revision: 1, createdAtMs: 1, updatedAtMs: 1 }],
      reportRange: vi.fn(), select: vi.fn() });
    fixture.detectChanges();
    expect(element.querySelector('app-active-sickness-note button')?.textContent).toContain('Sickness noted');
    expect(element.querySelector('.training-state-panel')?.textContent).toContain('Low training load');
    expect(element.querySelector('.training-state-panel')?.textContent).toContain('Fresh');
    expect(fixture.componentInstance.trainingReadiness.scoreText).toBe(readiness);
    workspace.context.set(null); fixture.detectChanges();
    expect(element.querySelector('app-active-sickness-note button')).toBeNull();
    expect(element.querySelector('.training-state-panel')?.textContent).toContain('Ready to train');
    const rest = fixture.debugElement.query(By.directive(CurrentPlanRestDayStubComponent)).componentInstance as CurrentPlanRestDayStubComponent;
    expect(rest.ownerUid()).toBe('user-1'); rest.isRestDay.set(true); fixture.detectChanges();
    expect(element.querySelector('.training-state-panel')?.textContent).toContain('Low training load');
    expect(fixture.componentInstance.trainingReadiness.scoreText).toBe(readiness);
  });

  it('shows the validated training-summary cutoff when the route is ready', async () => {
    const trainingSummaryAsOfDayMs = Date.UTC(2026, 7, 6);

    const derivedState = createRouteReadyDerivedState({
      trainingSummary: {
        asOfDayMs: trainingSummaryAsOfDayMs,
        currentWindowDays: 28,
        baselineWindowDays: 84,
        disciplines: [],
      },
    });

    const derivedMetrics = { watch: vi.fn(() => of(derivedState)), ensureForDashboard: vi.fn() };

    await configureFixtureTestingModule({
      imports: [TrainingMetricTextComponent, TrainingBuildMetricsComponent, TrainingMixDetailsComponent],
      declarations: [TrainingWorkspaceComponent],
      providers: [
        { provide: AppAuthService, useValue: { user$: of({ uid: 'user-1' }) } },
        { provide: DashboardDerivedMetricsService, useValue: derivedMetrics },
        { provide: AppSleepService, useValue: createSleepService() },
        { provide: AppThemeService, useValue: { appTheme: () => AppThemes.Normal } },
        { provide: LOCALE_ID, useValue: 'en-GB' },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();

    const fixture: ComponentFixture<TrainingWorkspaceComponent> = TestBed.createComponent(TrainingWorkspaceComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const expectedAsOfDate = new Intl.DateTimeFormat('en-GB', {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(trainingSummaryAsOfDayMs));

    const title = fixture.nativeElement.querySelector('#training-title');
    const subtitle = fixture.nativeElement.querySelector('.qs-page-header__subtitle');
    expect(subtitle?.textContent?.trim())
      .toBe(`Data through ${expectedAsOfDate}`);
    expect(subtitle?.previousElementSibling?.classList).toContain('qs-page-header__title-row');
    expect(subtitle?.previousElementSibling?.querySelector('#training-title')).toBe(title);
  });

  it('keeps retry and sport shortcut actions compact through tablet widths', () => {
    const stylePath = resolve(process.cwd(), 'src/app/components/training/training-workspace.component.scss');
    const styles = readFileSync(stylePath, 'utf8');
    const compactActionsStart = styles.indexOf('@media (max-width: 800px)');
    const extraSmallLayoutStart = styles.indexOf('@media (max-width: 400px)', compactActionsStart);
    const compactActionsStyles = styles.slice(compactActionsStart, extraSmallLayoutStart);

    expect(compactActionsStart).toBeGreaterThan(-1);
    expect(extraSmallLayoutStart).toBeGreaterThan(compactActionsStart);
    expect(compactActionsStyles).toContain('.training-sport-visibility-action {');
    expect(compactActionsStyles).toContain('.training-sport-visibility-action-label {');
    expect(compactActionsStyles).toContain('.training-page-actions .training-sport-visibility-action mat-icon {');
    expect(compactActionsStyles).toContain('.training-derived-metrics-retry,');
    expect(compactActionsStyles).not.toContain('.training-calendar-action');
    expect(compactActionsStyles).toContain('flex-wrap: nowrap;');
    expect(compactActionsStyles).toContain('width: 48px;');
  });

  it('uses a compact header-to-navigation gap at every width, including expanded update details', () => {
    const stylePath = resolve(process.cwd(), 'src/app/components/training/training-workspace.component.scss');
    const styles = readFileSync(stylePath, 'utf8');
    const headerRules = [...styles.matchAll(/\.training-page-header \{([^}]*)\}/g)];

    expect(headerRules).toHaveLength(1);
    expect(headerRules[0][1]).toContain('margin-bottom: var(--space-3);');
    expect(styles).toContain('.training-page-header:has(+ .training-update-details:not([hidden])) { margin-bottom: var(--space-2); }');
    expect(styles).toMatch(/\.training-update-details \{[^}]*margin: 0 0 var\(--space-3\);/);
    expect(styles).not.toContain('margin: -12px 0 0;');
  });

  it('uses the section frame as the only divider below destination navigation', () => {
    const stylePath = resolve(process.cwd(), 'src/app/components/training/training-workspace.component.scss');
    const styles = readFileSync(stylePath, 'utf8');

    expect(styles).toContain('.training-destination-navigation { display: grid; gap: var(--space-2); margin: 0;');
    expect(styles.match(/\.training-destination-navigation \{[^}]+/u)?.[0]).not.toContain('border-bottom');
  });

  it('uses compact swipeable Material buttons while the all-sports icon remains fixed', () => {
    const styles = readFileSync(
      resolve(process.cwd(), 'src/app/components/training/training-workspace.component.scss'),
      'utf8',
    );

    expect(styles).toMatch(/\.training-mobile-shortcut-scroller\s*\{[^}]*overflow-x:\s*auto/s);
    expect(styles).toMatch(/\.training-mobile-shortcuts\s*\{[^}]*display:\s*inline-flex[^}]*width:\s*max-content[^}]*min-height:\s*48px/s);
    expect(styles).toMatch(/\.training-mobile-shortcut\s*\{[^}]*min-width:\s*48px[^}]*height:\s*40px[^}]*padding-inline:\s*var\(--space-2\)/s);
    expect(styles).toContain('border-radius: var(--radius-pill);');
    expect(styles).toMatch(/\.training-mobile-shortcut-selected\s*\{[^}]*background:\s*var\(--mat-sys-secondary-container\)/s);
    expect(styles).toMatch(/\.training-mobile-shortcut-label\s*\{[^}]*display:\s*inline-flex[^}]*gap:\s*var\(--space-1\)/s);
    expect(styles).toMatch(/\.training-mobile-more-action\s*\{[^}]*width:\s*48px[^}]*height:\s*48px/s);
    expect(styles).toMatch(/\.training-destination-mobile\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\) 48px/s);

    const template = readFileSync(
      resolve(process.cwd(), 'src/app/components/training/training-workspace.component.html'),
      'utf8',
    );

    expect(template).toMatch(/<div\s+class="training-mobile-shortcuts"[\s\S]*?role="group"/);
    expect(template).toMatch(/<button\s+mat-button[\s\S]*?class="training-mobile-shortcut"/);
    expect(template).toContain('[attr.aria-current]');
    expect(template).not.toContain('<mat-chip-listbox');
    expect(template).not.toMatch(/<mat-button-toggle-group\s+class="training-mobile-shortcuts"/);
    expect(template).toMatch(/<button\s+mat-icon-button[\s\S]*?class="training-mobile-more-action"/);
    expect(template).toContain('matTooltip="All sports"');
  });

  it('uses a text-button menu with direct Material sport icons instead of an outlined form field', () => {
    const template = readFileSync(
      resolve(process.cwd(), 'src/app/components/training/training-workspace.component.html'),
      'utf8',
    );

    const menuMarkup = template.match(/<mat-menu #desktopAllSportsMenu[\s\S]*?<\/mat-menu>/)?.[0] || '';
    expect(menuMarkup).toContain('class="qs-menu-panel"');
    expect(menuMarkup).toMatch(/@if \(option\.materialIcon\) \{\s*<mat-icon/s);
    expect(menuMarkup).toContain('role="menuitemradio"');
    expect(menuMarkup).toContain('[attr.aria-checked]');
    expect(template).toMatch(/<button\s+mat-button[\s\S]*?class="training-all-sports-selector"/);
    expect(template).not.toContain('desktopAllSportsSelect');
    expect(menuMarkup).not.toContain('training-destination-option');
    expect(menuMarkup).not.toContain('<app-activity-type-icon');
    expect(template).not.toContain('alignDesktopTrainingDestinationOptions');
  });

  it('retains the selected sport icon and label in the desktop button and avoids feedback for repeated choices', async () => {
    const haptics = { selection: vi.fn() };
    await configureFixtureTestingModule({
      imports: [MatButtonModule],
      declarations: [TrainingWorkspaceComponent, HapticTapDirective],
      providers: [
        { provide: AppAuthService, useValue: { user$: of({ uid: 'user-1' }) } },
        { provide: DashboardDerivedMetricsService, useValue: { watch: vi.fn(() => of(createRouteReadyDerivedState())), ensureForDashboard: vi.fn() } },
        { provide: AppHapticsService, useValue: haptics },
        { provide: AppSleepService, useValue: createSleepService() },
        { provide: AppThemeService, useValue: { appTheme: () => AppThemes.Normal } },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();
    const fixture = TestBed.createComponent(TrainingWorkspaceComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    const trigger = requireTestElement(fixture.nativeElement.querySelector('.training-all-sports-selector'), HTMLButtonElement);
    const overlay = TestBed.inject(OverlayContainer).getContainerElement();
    expect(trigger.textContent).toContain('All sports');
    expect(trigger.classList).toContain('mat-mdc-button');
    expect(fixture.nativeElement.querySelector('.training-all-sports-selector mat-select')).toBeNull();
    expect(haptics.selection).not.toHaveBeenCalled();
    trigger.click();
    fixture.detectChanges();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(haptics.selection).toHaveBeenCalledOnce();
    requireTestElement(overlay.querySelector('[aria-label="View Cycling"]'), HTMLButtonElement).click();
    fixture.detectChanges();
    expect(fixture.componentInstance.selectedTrainingDestination).toBe('cycling');
    expect(trigger.textContent).toContain('Cycling');
    const selectedOption = fixture.componentInstance.selectedTrainingDestinationOption!;
    const sportIcon = requireTestElement(trigger.querySelector('mat-icon:not([iconPositionEnd])'), HTMLElement);
    expect(sportIcon.textContent?.trim()).toBe(selectedOption.materialIcon);
    const expectedColour = document.createElement('span');
    expect(selectedOption.iconColor).toBeTruthy();
    expectedColour.style.color = selectedOption.iconColor!;
    expect(sportIcon.style.color).toBe(expectedColour.style.color);
    expect(trigger.querySelector('[iconPositionEnd]')?.textContent?.trim()).toBe('expand_more');
    expect(haptics.selection).toHaveBeenCalledTimes(2);
    trigger.click();
    fixture.detectChanges();
    expect(haptics.selection).toHaveBeenCalledTimes(3);
    const selectedItem = requireTestElement(overlay.querySelector('[aria-label="View Cycling"]'), HTMLButtonElement);
    expect(selectedItem.getAttribute('aria-checked')).toBe('true');
    selectedItem.click();
    fixture.detectChanges();
    expect(haptics.selection).toHaveBeenCalledTimes(3);
    fixture.componentInstance.selectTrainingDestination('overview', 'shortcut');
    fixture.detectChanges();
    expect(trigger.textContent).toContain('All sports');
    expect(sportIcon.textContent?.trim()).toBe('monitoring');
    expect(sportIcon.style.color).toBe('');
  });

  it('separates adjacent Training Mix sport contexts with matching dividers', () => {
    const stylePath = resolve(process.cwd(), 'src/app/components/shared/training-summary/training-mix-details.component.scss');
    const styles = readFileSync(stylePath, 'utf8');
    const adjacentContextRule = styles.match(/\.training-mix-contexts section \+ section \{([^}]*)\}/)?.[1];

    expect(styles).toContain('--mix-divider: color-mix(in srgb, var(--mat-sys-outline) 28%, transparent);');
    expect(adjacentContextRule).toContain('padding-top: var(--space-3);');
    expect(adjacentContextRule).toContain('border-top: 1px solid var(--mix-divider);');
  });

  it('uses the full section width for one sport and rearranges its comparison inside the card', () => {
    const workspaceStyles = readFileSync(
      resolve(process.cwd(), 'src/app/components/training/training-workspace.component.scss'),
      'utf8',
    );

    const detailsStyles = readFileSync(
      resolve(process.cwd(), 'src/app/components/shared/training-summary/training-mix-details.component.scss'),
      'utf8',
    );

    expect(workspaceStyles).toMatch(/\.training-mix-grid--single\s*\{\s*grid-template-columns:\s*minmax\(0, 1fr\);/);
    expect(workspaceStyles).not.toContain('grid-template-columns: minmax(280px, 340px) minmax(0, 1fr)');
    expect(detailsStyles).toContain('@container (min-width: 760px)');
    expect(detailsStyles).toMatch(/\.training-mix-details--single\s*\{[^}]*grid-template-columns:\s*minmax\(280px, \.9fr\) minmax\(340px, 1\.1fr\)/s);
    expect(detailsStyles).toContain('@container (min-width: 760px) and (max-width: 1119px)');
    expect(detailsStyles).toContain('@container (min-width: 1120px)');
    expect(detailsStyles).toContain('.training-mix-details--single > .training-mix-zone-comparison');
    expect(detailsStyles).toContain('.training-mix-details--single > .training-mix-contexts');
    expect(detailsStyles).toContain('section:last-child:nth-child(odd) { grid-column: 1 / -1; padding-right: 0; }');
  });

  it('renders activity-family icons for sport-specific training driver cards and TSS in the overview mix', async () => {
    const coverage = {
      totalCount: 4,
      loadedCount: 4,
      classifiedCount: 4,
      unclassifiedCount: 0,
      ratio: 1,
    };

    const currentMetrics = {
      parentEventCount: 4,
      parentLoadEventCount: 4,
      parentTrainingStressScore: 300,
      parentLoadCoverage: coverage,
      childActivityCount: 4,
      childLoadActivityCount: 4,
      childTrainingStressScore: 300,
      childLoadCoverage: coverage,
      sportLoads: [{
        sport: 'cycling' as const,
        label: 'Cycling',
        activityCount: 4,
        loadActivityCount: 4,
        trainingStressScore: 300,
        loadSharePercent: 100,
      }],
      rhythms: [{
        discipline: 'running' as const,
        sessionCount: 3,
        activeDayCount: 10,
        activeWeekCount: 4,
        longestInactivityGapDays: 3,
        longestSessionDurationSeconds: 7_200,
      }],
    };

    const baselineMetrics = {
      ...currentMetrics,
      parentTrainingStressScore: 200,
      childTrainingStressScore: 200,
      sportLoads: [{
        ...currentMetrics.sportLoads[0],
        activityCount: 3,
        loadActivityCount: 3,
        trainingStressScore: 200,
      }],
      rhythms: [{
        ...currentMetrics.rhythms[0],
        sessionCount: 2,
        activeDayCount: 8,
      }],
    };

    const derivedState: DashboardDerivedMetricsState = {
      ...createDashboardDerivedMetricsMissingState(),
      trainingSummaryStatus: 'ready',
      trainingSummary: {
        asOfDayMs: 2,
        currentWindowDays: 28,
        baselineWindowDays: 84,
        disciplines: [{
          discipline: 'cycling',
          current28d: {
            periodDays: 28,
            windowStartDayMs: 1,
            windowEndDayMs: 2,
            activityCount: 4,
            durationSeconds: 7_200,
            easySeconds: 0,
            moderateSeconds: 0,
            hardSeconds: 0,
            contexts: [],
          },
          baseline28d: {
            periodDays: 28,
            windowStartDayMs: 1,
            windowEndDayMs: 2,
            activityCount: 3,
            durationSeconds: 5_400,
            easySeconds: 0,
            moderateSeconds: 0,
            hardSeconds: 0,
            contexts: [],
          },
        }],
      },
      trainingExplanationStatus: 'ready',
      trainingExplanation: {
        dayBoundary: 'UTC',
        asOfDayMs: 2,
        currentWindowDays: 28,
        baselineBlockCount: 3,
        excludesMergedEvents: true,
        excludesMissingDates: true,
        excludesFutureEvents: true,
        current: {
          periodDays: 28,
          windowStartDayMs: 1,
          windowEndDayMs: 2,
          ...currentMetrics,
        },
        baselineBlocks: Array.from({ length: 3 }, () => ({
          periodDays: 28 as const,
          windowStartDayMs: 1,
          windowEndDayMs: 2,
          ...baselineMetrics,
        })),
        baselineMedian: baselineMetrics,
        topContributors: [{
          eventId: 'event-1',
          label: 'Long ride',
          startDayMs: 1,
          trainingStressScore: 150,
          loadSharePercent: 50,
          childComposition: currentMetrics.sportLoads,
        }],
      },
    };

    const derivedMetrics = { watch: vi.fn(() => of(derivedState)), ensureForDashboard: vi.fn() };

    await configureFixtureTestingModule({
      imports: [TrainingMetricTextComponent, TrainingBuildMetricsComponent, TrainingMixDetailsComponent],
      declarations: [TrainingWorkspaceComponent],
      providers: [
        { provide: AppAuthService, useValue: { user$: of({ uid: 'user-1' }) } },
        { provide: DashboardDerivedMetricsService, useValue: derivedMetrics },
        { provide: AppSleepService, useValue: createSleepService() },
        { provide: AppThemeService, useValue: { appTheme: () => AppThemes.Normal } },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();

    const fixture = TestBed.createComponent(TrainingWorkspaceComponent);
    fixture.detectChanges();

    const cards = Array.from(
      requireTestElement(fixture.nativeElement, HTMLElement).querySelectorAll<HTMLElement>('.training-insight-panel'),
    );

    const sportCards = cards.filter(card => (
      /Largest sport load change · Cycling|Largest rhythm change · Running/u.test(card.textContent || '')
    ));

    const globalCards = cards.filter(card => /Overall load|Top contributors/u.test(card.textContent || ''));
    const icons = sportCards.map(card => card.querySelector<HTMLElement>('app-activity-type-icon'));

    expect(sportCards).toHaveLength(2);
    expect(icons.every(Boolean)).toBe(true);
    expect(icons.map(icon => icon?.getAttribute('aria-hidden'))).toEqual(['true', 'true']);
    expect(icons.map(icon => (icon as HTMLElement & { activityType?: string })?.activityType))
      .toEqual(['Cycling', 'Running']);
    expect(globalCards).toHaveLength(2);
    expect(globalCards.every(card => card.querySelector('app-activity-type-icon') === null)).toBe(true);

    const overviewCard = requireTestElement(fixture.nativeElement, HTMLElement)
      .querySelector<HTMLElement>('.training-overview-sport-panel');

    expect(overviewCard?.textContent).toContain('Workouts');
    expect(overviewCard?.textContent).toContain('Time');
    expect(overviewCard?.textContent).toContain('TSS');
    expect(overviewCard?.textContent).toContain('300');
    expect(overviewCard?.textContent).toContain('usual 200');

    const component = fixture.componentInstance as unknown as {
      derivedState: DashboardDerivedMetricsState;
      trainingMixDisciplines: Array<{ tssText: string; baselineTssText: string }>;
      refreshSportSpecificViewModels(): void;
    };

    component.derivedState = {
      ...derivedState,
      trainingExplanation: {
        ...derivedState.trainingExplanation!,
        asOfDayMs: 3,
      },
    };
    component.refreshSportSpecificViewModels();

    expect(component.trainingMixDisciplines[0].tssText).toBe('--');
    expect(component.trainingMixDisciplines[0].baselineTssText).toBe('--');
  });

  it('keeps the last complete Training state visible but labels it while the Form/TSS refresh is building', async () => {
    const nowMs = Date.UTC(2026, 6, 19, 12);
    vi.useFakeTimers();
    vi.setSystemTime(nowMs);

    const derivedState: DashboardDerivedMetricsState = {
      ...createDashboardDerivedMetricsMissingState(),
      formStatus: 'building',
      formPoints: [
        {
          time: nowMs - (7 * 24 * 60 * 60 * 1000),
          trainingStressScore: 40,
          ctl: 100,
          atl: 98,
          formSameDay: 2,
          formPriorDay: 1,
        },
        {
          time: nowMs,
          trainingStressScore: 60,
          ctl: 102,
          atl: 98,
          formSameDay: 4,
          formPriorDay: 3,
        },
      ],
      trainingSummaryStatus: 'ready',
      trainingSummary: {
        asOfDayMs: nowMs,
        currentWindowDays: 28,
        baselineWindowDays: 84,
        disciplines: [],
      },
    };

    const derivedMetrics = { watch: vi.fn(() => of(derivedState)), ensureForDashboard: vi.fn() };

    try {
      await configureFixtureTestingModule({
        declarations: [TrainingWorkspaceComponent],
        imports: [TrainingMetricTextComponent, TrainingBuildMetricsComponent, TrainingMixDetailsComponent, MetricIndicatorComponent],
        providers: [
          { provide: AppAuthService, useValue: { user$: of({ uid: 'user-1' }) } },
          { provide: DashboardDerivedMetricsService, useValue: derivedMetrics },
          { provide: AppSleepService, useValue: createSleepService() },
          { provide: AppThemeService, useValue: { appTheme: () => AppThemes.Normal } },
        ],
        schemas: [NO_ERRORS_SCHEMA],
      }).compileComponents();

      const fixture = TestBed.createComponent(TrainingWorkspaceComponent);
      fixture.detectChanges();

      const statePanel = requireTestElement(fixture.nativeElement.querySelector('.training-state-panel'), HTMLElement);
      expect(statePanel.textContent).toContain('Building');
      expect(statePanel.textContent).toContain('Updating from the latest completed TSS calculation');
      expect(statePanel.querySelector('.training-state-value-row > strong')?.textContent?.trim()).toBe('Building');
      expect(statePanel.querySelector('.training-state-value-row app-metric-indicator')).toBeNull();
      const infoButton = statePanel.querySelector('.training-state-info-button');
      expect(infoButton?.getAttribute('aria-label')).toBe('How Building is calculated');
      expect(fixture.componentInstance.trainingStatus.stateInfo.tooltip).toContain('CTL minus ATL');
      expect(fixture.componentInstance.trainingStatus.stateInfo.tooltip).toContain('Form +4 (CTL 102 − ATL 98)');
      fixture.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reuses the bounded sleep-only readiness path without loading event or activity history', async () => {
    const nowMs = Date.UTC(2026, 6, 16, 12);
    vi.useFakeTimers();
    vi.setSystemTime(nowMs);

    const createSession = (
      id: string,
      daysAgo: number,
      score: number,
      averageHrvMs: number,
      minimumHeartRateBpm: number,
    ): SleepSession => {
      const endTimeMs = nowMs - (daysAgo * 24 * 60 * 60 * 1000) - (6 * 60 * 60 * 1000);
      const startTimeMs = endTimeMs - (8 * 60 * 60 * 1000);

      return {
        id,
        userID: 'user-1',
        source: {
          provider: SLEEP_PROVIDERS.GarminAPI,
          sourceSessionKey: id,
          providerUserId: 'garmin-user-1',
        },
        sleepDate: new Date(endTimeMs).toISOString().slice(0, 10),
        startTimeMs,
        endTimeMs,
        durationSeconds: 8 * 60 * 60,
        isNap: false,
        stages: [],
        stageDurationsSeconds: {},
        score: { value: score },
        vitals: { averageHrvMs, minimumHeartRateBpm },
        createdAtMs: endTimeMs,
        updatedAtMs: endTimeMs,
      };
    };

    const sleepSessions = [
      createSession('baseline-6', 6, 75, 50, 50),
      ...Array.from({ length: 10 }, (_, index) => createSession(`baseline-${index + 6}`, index + 6, 75, 50, 50)),
      createSession('baseline-5', 5, 75, 50, 50),
      createSession('baseline-4', 4, 75, 50, 50),
      createSession('baseline-3', 3, 75, 50, 50),
      createSession('baseline-2', 2, 75, 50, 50),
      createSession('baseline-1', 1, 75, 50, 50),
      createSession('latest', 0, 90, 55, 48),
    ];

    const sleepService = createSleepService(sleepSessions);

    const derivedState: DashboardDerivedMetricsState = {
      ...createDashboardDerivedMetricsMissingState(),
      formNowStatus: 'ready',
      formNow: { latestDayMs: nowMs, value: 10, trend8Weeks: [] },
      rampRateStatus: 'ready',
      rampRate: { rampRate: 1 } as any,
      trainingReadinessStatus: 'ready',
      trainingReadiness: {
        formulaVersion: 5,
        dayBoundary: 'UTC',
        asOfDayMs: Date.UTC(2026, 6, 16),
        generatedAtMs: nowMs - 1000,
        historyDays: 14,
        points: Array.from({ length: 14 }, (_, index) => ({
          dayMs: Date.UTC(2026, 6, 3 + index),
          score: 70,
          label: 'Mixed',
          confidence: 'medium',
          availableSignalCount: 4,
          baselineEvidenceCount: 3,
          totalSignalCount: 4,
          form: 5,
          rampRate: 1,
          sleepScore: 80,
          latestSleepAtMs: Date.UTC(2026, 6, 3 + index, 6),
          hrvRatio: null,
          hrvPersonalRange: null,
          averageHeartRateRatio: 1,
          minimumHeartRateRatio: 1,
          overnightHeartRateRatio: 1,
        })),
      },
      trainingSummaryStatus: 'ready',
      trainingSummary: {
        asOfDayMs: nowMs,
        currentWindowDays: 28,
        baselineWindowDays: 84,
        disciplines: [],
      },
    };

    const derivedMetrics = { watch: vi.fn(() => of(derivedState)), ensureForDashboard: vi.fn() };

    try {
      await configureFixtureTestingModule({
        imports: [TrainingMetricTextComponent, TrainingBuildMetricsComponent, TrainingMixDetailsComponent],
        declarations: [TrainingWorkspaceComponent],
        providers: [
          { provide: AppAuthService, useValue: { user$: of({ uid: 'user-1' }) } },
          { provide: DashboardDerivedMetricsService, useValue: derivedMetrics },
          { provide: AppSleepService, useValue: sleepService },
          { provide: AppThemeService, useValue: { appTheme: () => AppThemes.Normal } },
        ],
        schemas: [NO_ERRORS_SCHEMA],
      }).compileComponents();

      const fixture = TestBed.createComponent(TrainingWorkspaceComponent);
      fixture.detectChanges();

      expect(sleepService.watchForDashboard).toHaveBeenCalledWith(
        'user-1',
        nowMs - (60 * 24 * 60 * 60 * 1000),
        Number.MAX_SAFE_INTEGER,
        { heartRateScope: 'readiness' },
      );
      const panel = requireTestElement(fixture.nativeElement.querySelector('.training-readiness-panel'), HTMLElement);
      expect(panel.textContent).toContain('Readiness today');
      expect(panel.textContent).toContain('Ready');
      expect(panel.textContent).toContain('4/4 signals');
      expect(panel.textContent).toContain('Sleep');
      expect(panel.textContent).toContain('90/100');
      expect(panel.textContent).toContain('HRV · 7-day average');
      expect(panel.textContent).toContain('50.7 ms');
      expect(panel.textContent).toContain('Within range · rising');
      expect(panel.textContent).toContain('60-day range');
      expect(panel.textContent).toContain('-4%');
      expect(panel.textContent).toContain('14-day trend');
      expect(panel.textContent).toContain('14/14 days scored');
      expect(panel.textContent).toContain('browser does not load workout history');
      expect(panel.querySelector('app-training-readiness-trend-chart')).not.toBeNull();
      expect(panel.querySelector('svg.training-readiness-trend')).toBeNull();
      expect(fixture.nativeElement.querySelector('.training-recovery-panel')).toBeNull();
      expect(fixture.nativeElement.querySelectorAll('.training-current-context-grid > article')).toHaveLength(1);
      fixture.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['load', 'sleep'])('waits for both initial readiness reads when %s arrives first', async first => {
    const nowMs = Date.now();
    const load$ = new Subject<DashboardDerivedMetricsState>();
    const sleep$ = new Subject<SleepSession[]>();
    const user$ = new BehaviorSubject({ uid: 'user-1' });

    const load = createRouteReadyDerivedState({
      formNow: { latestDayMs: nowMs, value: 10, trend8Weeks: [] },
      rampRate: { rampRate: 1 } as never,
    });

    const sleep: SleepSession = {
      id: 'latest', userID: 'user-1',
      source: { provider: SLEEP_PROVIDERS.GarminAPI, sourceSessionKey: 'latest', providerUserId: 'garmin-user-1' },
      sleepDate: new Date(nowMs).toISOString().slice(0, 10),
      startTimeMs: nowMs - 9 * 60 * 60 * 1000, endTimeMs: nowMs - 60 * 60 * 1000,
      durationSeconds: 8 * 60 * 60, isNap: false, stages: [], stageDurationsSeconds: {},
      score: { value: 80 }, createdAtMs: nowMs, updatedAtMs: nowMs,
    };

    await configureFixtureTestingModule({
      imports: [TrainingMetricTextComponent, TrainingBuildMetricsComponent, TrainingMixDetailsComponent],
      declarations: [TrainingWorkspaceComponent],
      providers: [
        { provide: AppAuthService, useValue: { user$ } },
        { provide: DashboardDerivedMetricsService, useValue: { watch: () => load$, ensureForDashboard: vi.fn() } },
        { provide: AppSleepService, useValue: { watchForDashboard: () => sleep$ } },
        { provide: AppThemeService, useValue: { appTheme: () => AppThemes.Normal } },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();
    const fixture = TestBed.createComponent(TrainingWorkspaceComponent);
    fixture.detectChanges();
    const component = fixture.componentInstance;

    if (first === 'load') load$.next(load);
    else sleep$.next([sleep]);
    fixture.detectChanges();

    expect(component.trainingReadiness.state).toBe('preparing');
    expect(component.trainingReadiness.score).toBeNull();
    expect(fixture.nativeElement.querySelector('.training-readiness-summary')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('Preparing readiness signals');
    expect(component.trainingReadiness.metricRows).toEqual([]);

    if (first === 'load') sleep$.next([sleep]);
    else load$.next(load);
    fixture.detectChanges();
    expect(component.trainingReadiness.state).toBe('ready');
    expect(component.trainingReadiness.availableSignalCount).toBe(2);

    // A resolved empty listener is valid evidence, and later live changes still apply.
    sleep$.next([]);
    fixture.detectChanges();
    expect(component.trainingReadiness.state).toBe('ready');
    expect(component.trainingReadiness.availableSignalCount).toBe(1);

    user$.next({ uid: 'user-2' });
    fixture.detectChanges();
    expect(component.trainingReadiness.state).toBe('preparing');
    expect(component.trainingReadiness.score).toBeNull();
    fixture.destroy();
  });

  it('shows a sleep read failure separately while retaining load-only readiness', async () => {
    const derivedState: DashboardDerivedMetricsState = {
      ...createDashboardDerivedMetricsMissingState(),
      formNowStatus: 'ready',
      formNow: { latestDayMs: Date.now(), value: 10, trend8Weeks: [] },
      rampRateStatus: 'ready',
      rampRate: { rampRate: 1 } as never,
      trainingReadinessStatus: 'failed',
    };

    const derivedMetrics = { watch: vi.fn(() => of(derivedState)), ensureForDashboard: vi.fn() };

    const sleepService = {
      watchForDashboard: vi.fn(() => throwError(() => new Error('sleep read failed'))),
    };

    await configureFixtureTestingModule({
      imports: [TrainingMetricTextComponent, TrainingBuildMetricsComponent, TrainingMixDetailsComponent],
      declarations: [TrainingWorkspaceComponent],
      providers: [
        { provide: AppAuthService, useValue: { user$: of({ uid: 'user-1' }) } },
        { provide: DashboardDerivedMetricsService, useValue: derivedMetrics },
        { provide: AppSleepService, useValue: sleepService },
        { provide: AppThemeService, useValue: { appTheme: () => AppThemes.Normal } },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();

    const fixture = TestBed.createComponent(TrainingWorkspaceComponent);
    fixture.detectChanges();
    const panel = requireTestElement(fixture.nativeElement.querySelector('.training-readiness-panel'), HTMLElement);

    expect(panel.textContent).toContain('showing available load signals only');
    expect(panel.textContent).toContain('Recorded sleep evidence could not be loaded');
    fixture.destroy();
  });

  it('drops eligible sleep evidence when the live listener fails after loading', async () => {
    const nowMs = Date.now();

    const sleepSession = {
      id: 'retained-sleep',
      userID: 'user-1',
      source: {
        provider: SLEEP_PROVIDERS.GarminAPI,
        sourceSessionKey: 'retained-sleep',
        providerUserId: 'garmin-user-1',
      },
      sleepDate: new Date(nowMs).toISOString().slice(0, 10),
      startTimeMs: nowMs - (9 * 60 * 60 * 1000),
      endTimeMs: nowMs - (60 * 60 * 1000),
      durationSeconds: 8 * 60 * 60,
      isNap: false,
      stages: [],
      stageDurationsSeconds: {},
      score: { value: 88 },
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
    };

    const derivedState: DashboardDerivedMetricsState = {
      ...createDashboardDerivedMetricsMissingState(),
      formNowStatus: 'ready',
      formNow: { latestDayMs: nowMs, value: 10, trend8Weeks: [] },
      rampRateStatus: 'ready',
      rampRate: { rampRate: 1 } as never,
      trainingReadinessStatus: 'failed',
    };

    const derivedMetrics = { watch: vi.fn(() => of(derivedState)), ensureForDashboard: vi.fn() };

    const sleepService = {
      watchForDashboard: vi.fn(() => concat(
        of([sleepSession]),
        throwError(() => new Error('listener disconnected')),
      )),
    };

    await configureFixtureTestingModule({
      imports: [TrainingMetricTextComponent, TrainingBuildMetricsComponent, TrainingMixDetailsComponent],
      declarations: [TrainingWorkspaceComponent],
      providers: [
        { provide: AppAuthService, useValue: { user$: of({ uid: 'user-1' }) } },
        { provide: DashboardDerivedMetricsService, useValue: derivedMetrics },
        { provide: AppSleepService, useValue: sleepService },
        { provide: AppThemeService, useValue: { appTheme: () => AppThemes.Normal } },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();

    const fixture = TestBed.createComponent(TrainingWorkspaceComponent);
    fixture.detectChanges();
    const panel = requireTestElement(fixture.nativeElement.querySelector('.training-readiness-panel'), HTMLElement);

    expect(panel.textContent).toContain('90/100');
    expect(panel.textContent).not.toContain('88/100');
    expect(panel.textContent).toContain('showing available load signals only');
    expect(panel.textContent).toContain('SleepUnavailable');
    fixture.destroy();
  });

  it('shows failed current load reads separately from missing readiness evidence', async () => {
    const derivedState: DashboardDerivedMetricsState = {
      ...createDashboardDerivedMetricsMissingState(),
      formNowStatus: 'failed',
      rampRateStatus: 'failed',
      trainingReadinessStatus: 'failed',
    };

    const derivedMetrics = { watch: vi.fn(() => of(derivedState)), ensureForDashboard: vi.fn() };
    await configureFixtureTestingModule({
      imports: [TrainingMetricTextComponent, TrainingBuildMetricsComponent, TrainingMixDetailsComponent],
      declarations: [TrainingWorkspaceComponent],
      providers: [
        { provide: AppAuthService, useValue: { user$: of({ uid: 'user-1' }) } },
        { provide: DashboardDerivedMetricsService, useValue: derivedMetrics },
        { provide: AppSleepService, useValue: createSleepService() },
        { provide: AppThemeService, useValue: { appTheme: () => AppThemes.Normal } },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();

    const fixture = TestBed.createComponent(TrainingWorkspaceComponent);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('Current load evidence could not be loaded');
    fixture.destroy();
  });

  it('refreshes the recap clock and readiness projections at the next UTC day', async () => {
    const nowMs = Date.UTC(2026, 6, 16, 23, 59, 59, 500);
    vi.useFakeTimers();
    vi.setSystemTime(nowMs);

    const derivedState: DashboardDerivedMetricsState = {
      ...createDashboardDerivedMetricsMissingState(),
      formNowStatus: 'ready',
      formNow: { latestDayMs: Date.UTC(2026, 6, 16), value: 10, trend8Weeks: [] },
      rampRateStatus: 'ready',
      rampRate: { rampRate: 1 } as never,
      trainingReadinessStatus: 'ready',
    };

    const derivedMetrics = { watch: vi.fn(() => of(derivedState)), ensureForDashboard: vi.fn() };

    try {
      await configureFixtureTestingModule({
        imports: [TrainingMetricTextComponent, TrainingBuildMetricsComponent, TrainingMixDetailsComponent],
        declarations: [TrainingWorkspaceComponent],
        providers: [
          { provide: AppAuthService, useValue: { user$: of({ uid: 'user-1' }) } },
          { provide: DashboardDerivedMetricsService, useValue: derivedMetrics },
          { provide: AppSleepService, useValue: createSleepService() },
          { provide: AppThemeService, useValue: { appTheme: () => AppThemes.Normal } },
        ],
        schemas: [NO_ERRORS_SCHEMA],
      }).compileComponents();
      const fixture = TestBed.createComponent(TrainingWorkspaceComponent);
      fixture.detectChanges();
      expect(fixture.componentInstance.trainingImpactRecapNowMs).toBe(nowMs);
      derivedMetrics.ensureForDashboard.mockClear();

      await vi.advanceTimersByTimeAsync(502);

      expect(fixture.componentInstance.trainingImpactRecapNowMs).toBe(nowMs + 501);

      expect(derivedMetrics.ensureForDashboard).toHaveBeenCalledWith(
        { uid: 'user-1' },
        derivedState,
        {
          force: true,
          metricKinds: [
            'form_now',
            'ramp_rate',
            'form_plus_7d',
            'freshness_forecast',
            'training_readiness',
          ],
        },
      );
      fixture.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('renders the workspace and requests snapshots when the derived stream has not emitted yet', async () => {
    const derivedMetrics = { watch: vi.fn(() => NEVER), ensureForDashboard: vi.fn() };

    await configureFixtureTestingModule({
      imports: [TrainingMetricTextComponent, TrainingBuildMetricsComponent, TrainingMixDetailsComponent],
      declarations: [TrainingWorkspaceComponent],
      providers: [
        { provide: AppAuthService, useValue: { user$: of({ uid: 'user-1' }) } },
        { provide: DashboardDerivedMetricsService, useValue: derivedMetrics },
        { provide: AppSleepService, useValue: createSleepService() },
        { provide: AppThemeService, useValue: { appTheme: () => AppThemes.Normal } },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();

    const fixture = TestBed.createComponent(TrainingWorkspaceComponent);
    fixture.detectChanges();

    expect(fixture.componentInstance.isLoading).toBe(false);
    expect(fixture.nativeElement.querySelector('#training-title')?.textContent?.trim()).toBe('Training');
    expect(fixture.nativeElement.querySelector('.training-derived-metrics-status')?.textContent)
      .toContain('Building derived metrics');
    expect(fixture.nativeElement.textContent).toContain('Reading your recent workouts across the Training sport groups.');
    expect(fixture.nativeElement.querySelectorAll('[role="status"]').length).toBeGreaterThanOrEqual(3);
    expect(fixture.nativeElement.textContent).toContain('Preparing training drivers');
    expect(fixture.nativeElement.textContent).toContain('Preparing load chart');
    expect(fixture.nativeElement.textContent).not.toContain('Preparing cycling power profile');
    expect(fixture.nativeElement.querySelector('.training-performance-grid')).toBeNull();
    expect(fixture.nativeElement.querySelector('.training-power-systems-section')).toBeNull();
    expect(fixture.nativeElement.querySelector('app-form-chart')).toBeNull();
    expect(fixture.nativeElement.querySelector('app-power-curve-chart')).toBeNull();
    expect(derivedMetrics.ensureForDashboard).toHaveBeenCalledWith(
      { uid: 'user-1' },
      expect.objectContaining({ trainingSummaryStatus: 'missing' }),
      { metricKinds: TRAINING_WORKSPACE_DERIVED_METRIC_KINDS },
    );
  });

  it('renders FTP only as an imported setting and does not retain the old modeled CP card', async () => {
    const derivedState: DashboardDerivedMetricsState = {
      ...createDashboardDerivedMetricsMissingState(),
      trainingSummaryStatus: 'ready',
      trainingSummary: { asOfDayMs: 0, currentWindowDays: 28, baselineWindowDays: 84, disciplines: [] },
      trainingCapacityStatus: 'ready',
      trainingCapacity: {
        asOfDayMs: Date.UTC(2026, 6, 13),
        disciplines: [{
          discipline: 'running', ftpSetting: null, importedVo2Max: null, referenceVo2Max: null,
        }, {
          discipline: 'cycling',
          ftpSetting: {
            kind: 'ftp-setting', value: 222, sourceKey: 'garmin', provenance: 'imported-activity-stat',
            firstSeenAtMs: Date.UTC(2026, 0, 1), lastSeenAtMs: Date.UTC(2026, 6, 12), observationCount: 12,
            previousValue: null, previousAtMs: null, previousSourceKey: null, changePct: null,
          },
          importedVo2Max: null,
          referenceVo2Max: null,
        }],
      },
    };

    const derivedMetrics = { watch: vi.fn(() => of(derivedState)), ensureForDashboard: vi.fn() };

    await configureFixtureTestingModule({
      imports: [TrainingMetricTextComponent, TrainingBuildMetricsComponent, TrainingMixDetailsComponent],
      declarations: [TrainingWorkspaceComponent],
      providers: [
        {
          provide: AppAuthService,
          useValue: { user$: of({ uid: 'user-1', settings: {
            appSettings: { trainingWorkspace: { preferredDestination: 'cycling' } },
            trainingSettings: { visibleDisciplines: ['cycling'] },
          } }) },
        },
        { provide: DashboardDerivedMetricsService, useValue: derivedMetrics },
        { provide: AppSleepService, useValue: createSleepService() },
        { provide: AppThemeService, useValue: { appTheme: () => AppThemes.Normal } },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();

    const fixture = TestBed.createComponent(TrainingWorkspaceComponent);
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('FTP setting');
    expect(text).toContain('Cycling capacity evidence');
    expect(text).toContain('222 W');
    expect(text).toContain('not a new Quantified Self estimate');
    expect(text).not.toContain('Modeled critical power');
    expect(text).not.toContain('186 W');
  });

  it('groups exact-type rolling power systems under the selected registered sport', async () => {
    const asOfDayMs = Date.UTC(2026, 6, 20);

    const powerSystemsEntry = (
      activityType: string,
      criticalPowerWatts: number,
      wPrimeUnstable = false,
    ) => {
      const current = {
        effectiveDayMs: asOfDayMs,
        status: wPrimeUnstable ? 'partial' as const : 'ready' as const,
        reason: wPrimeUnstable ? 'unstable-w-prime-fit' as const : null,
        activityType,
        sourceFingerprint: 'three-dimensional-capacity:0123456789abcdef',
        criticalPower: { status: 'ready' as const, reason: null, value: criticalPowerWatts },
        wPrime: wPrimeUnstable
          ? {
              status: 'unstable' as const,
              reason: 'unstable-w-prime-fit' as const,
              value: null,
            }
          : { status: 'ready' as const, reason: null, value: 18_500 },
        maximumPower: wPrimeUnstable
          ? {
              status: 'insufficient-evidence' as const,
              reason: 'unstable-w-prime-fit' as const,
              value: null,
            }
          : { status: 'ready' as const, reason: null, value: 1_200 },
        diagnostics: {
          sourceCount: 3,
          historyStartDayMs: asOfDayMs - (30 * 24 * 60 * 60 * 1000),
          historyEndDayMs: asOfDayMs - (24 * 60 * 60 * 1000),
          historySpanDays: 29,
          rejectedPointCount: 0,
          rejectedShortPowerSpikePointCount: 0,
          criticalPowerAnchorCount: 8,
          earlyCriticalPowerAnchorCount: 4,
          longCriticalPowerAnchorCount: 3,
          criticalPowerContributingSourceCount: 2,
          maximumPowerAnchorCount: 8,
          maximumPowerContributingSourceCount: 2,
          criticalPowerNormalizedRmse: 0.02,
          criticalPowerSpreadRatio: 0.01,
          wPrimeSpreadRatio: 0.04,
          wPrimeCandidateCount: wPrimeUnstable ? 3 : 0,
          wPrimeCandidateMinimumJoules: wPrimeUnstable ? 10_017 : null,
          wPrimeCandidateMaximumJoules: wPrimeUnstable ? 14_410 : null,
          criticalPowerLeaveOneOutSpreadRatio: 0.02,
          wPrimeLeaveOneOutSpreadRatio: 0.08,
          criticalPowerSourceRemovalFitCount: 2,
          criticalPowerSourceRemovalFailureCount: 0,
          criticalPowerSourceRemovalMaximumChangeRatio: 0.03,
          wPrimeSourceRemovalMaximumChangeRatio: 0.1,
          maximumPowerNormalizedRmse: 0.02,
          maximumPowerLeaveOneOutSpreadRatio: 0.04,
        },
      };

      return {
        activityType,
        current,
        history: [{
          effectiveDayMs: asOfDayMs - (7 * 24 * 60 * 60 * 1000),
          status: 'ready' as const,
          reason: null,
          criticalPowerStatus: 'ready' as const,
          criticalPowerWatts: criticalPowerWatts - 5,
          wPrimeStatus: 'ready' as const,
          wPrimeJoules: 18_000,
          maximumPowerStatus: 'ready' as const,
          maximumPowerWatts: 1_180,
        }, {
          effectiveDayMs: asOfDayMs,
          status: current.status,
          reason: current.reason,
          criticalPowerStatus: current.criticalPower.status,
          criticalPowerWatts: current.criticalPower.value,
          wPrimeStatus: current.wPrime.status,
          wPrimeJoules: current.wPrime.value,
          maximumPowerStatus: current.maximumPower.status,
          maximumPowerWatts: current.maximumPower.value,
        }],
        evidenceCounts: {
          candidateActivityCount: 4,
          usableCurveActivityCount: 3,
          excludedActivityCount: 1,
        },
      };
    };

    const derivedState: DashboardDerivedMetricsState = {
      ...createDashboardDerivedMetricsMissingState(),
      trainingSummaryStatus: 'ready',
      trainingSummary: { asOfDayMs, currentWindowDays: 28, baselineWindowDays: 84, disciplines: [] },
      trainingPowerSystemsStatus: 'ready',
      trainingPowerSystems: {
        dayBoundary: 'UTC',
        asOfDayMs,
        policyVersion: DERIVED_TRAINING_POWER_SYSTEMS_POLICY_VERSION,
        windowDays: 42,
        historyDays: 84,
        cadence: 'workout-date',
        excludesEffectiveDay: true,
        excludesMergedEvents: true,
        activityTypes: [
          powerSystemsEntry('Cycling', 260, true),
          powerSystemsEntry('Rowing', 280),
          powerSystemsEntry('Elliptical Trainer', 210),
        ],
      },
    };

    const derivedStateSubject = new Subject<DashboardDerivedMetricsState>();

    const authUser$ = new BehaviorSubject({
      uid: 'user-1',
      settings: {
        appSettings: { trainingWorkspace: { preferredDestination: 'cycling', sportShortcuts: ['swimming'] } },
        trainingSettings: { visibleDisciplines: ['swimming'] },
      },
    });

    const derivedMetrics = {
      watch: vi.fn(() => derivedStateSubject.asObservable()),
      ensureForDashboard: vi.fn(),
    };

    await configureFixtureTestingModule({
      imports: [TrainingMetricTextComponent, TrainingBuildMetricsComponent, TrainingMixDetailsComponent],
      declarations: [TrainingWorkspaceComponent],
      providers: [
        {
          provide: AppAuthService,
          useValue: { user$: authUser$ },
        },
        { provide: DashboardDerivedMetricsService, useValue: derivedMetrics },
        { provide: AppSleepService, useValue: createSleepService() },
        { provide: AppThemeService, useValue: { appTheme: () => AppThemes.Normal } },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();

    const fixture = TestBed.createComponent(TrainingWorkspaceComponent);
    fixture.detectChanges();
    derivedStateSubject.next(derivedState);
    fixture.detectChanges();

    const component = fixture.componentInstance;
    expect(component.trainingPowerSystemsActivityTypes.map(item => item.activityType)).toEqual(['Cycling']);
    expect(component.selectedTrainingPowerSystemsActivityType).toBe('Cycling');
    expect(fixture.nativeElement.querySelectorAll('.training-power-systems-trend')).toHaveLength(3);
    expect(fixture.nativeElement.textContent).toContain('260 W');
    expect(fixture.nativeElement.textContent).toContain('Critical power is usable');
    expect(fixture.nativeElement.textContent).toContain('W′ changes too much');
    expect(fixture.nativeElement.textContent).toContain('What this means');
    expect(fixture.nativeElement.textContent).toContain('from 10.0 to 14.4 kJ');
    expect(fixture.nativeElement.textContent).toContain('Pmax is intentionally unavailable');
    expect(fixture.nativeElement.textContent).toContain('Unavailable');
    expect(fixture.nativeElement.querySelector('.training-power-systems-selector')).toBeNull();

    component.selectTrainingDestination('other-power', 'desktop_selector');
    fixture.detectChanges();

    expect(component.trainingPowerSystemsActivityTypes.map(item => item.activityType))
      .toEqual(['Elliptical Trainer']);
    expect(fixture.nativeElement.textContent).toContain('Other power activities');
    expect(fixture.nativeElement.textContent).toContain('210 W');

    component.selectTrainingDestination('overview', 'shortcut');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.training-power-systems-section')).toBeNull();

    component.selectTrainingDestination('rowing', 'desktop_selector');
    fixture.detectChanges();

    expect(component.selectedTrainingPowerSystems?.activityType).toBe('Rowing');
    expect(fixture.nativeElement.textContent).toContain('Rowing');
    expect(fixture.nativeElement.textContent).toContain('280 W');
    expect(fixture.nativeElement.textContent).toContain('not TSS, FTP, fitness, fatigue, or readiness');

    derivedStateSubject.next({
      ...derivedState,
      trainingPowerSystems: {
        ...derivedState.trainingPowerSystems!,
        activityTypes: [derivedState.trainingPowerSystems!.activityTypes[1]],
      },
    });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.training-power-systems-selector')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('Modeled sustained-power boundary');
    expect(fixture.nativeElement.querySelectorAll('.training-power-systems-evidence li').length)
      .toBeGreaterThan(3);

    authUser$.next({
      uid: 'user-2',
      settings: {
        appSettings: { trainingWorkspace: { preferredDestination: 'cycling', sportShortcuts: ['swimming'] } },
        trainingSettings: { visibleDisciplines: ['swimming'] },
      },
    });
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.training-power-systems-section')).toBeNull();
  });

  it('renders only the selected sport modules and omits global Overview sections', async () => {
    const window = (activityCount: number) => ({
      periodDays: 28, windowStartDayMs: 1, windowEndDayMs: 2, activityCount,
      durationSeconds: 3600, easySeconds: 1800, moderateSeconds: 900, hardSeconds: 900,
    });

    const derivedState: DashboardDerivedMetricsState = {
      ...createDashboardDerivedMetricsMissingState(),
      trainingSummaryStatus: 'ready',
      powerCurveStatus: 'ready',
      trainingSummary: {
        asOfDayMs: 2,
        currentWindowDays: 28,
        baselineWindowDays: 84,
        disciplines: [
          { discipline: 'running', current28d: window(3), baseline28d: window(3) },
          { discipline: 'cycling', current28d: window(4), baseline28d: window(4) },
        ],
      },
      trainingCapacityStatus: 'ready',
      trainingCapacity: {
        asOfDayMs: 2,
        disciplines: [
          {
            discipline: 'running', ftpSetting: null, importedVo2Max: null, referenceVo2Max: null,
          },
          {
            discipline: 'cycling', ftpSetting: null, importedVo2Max: null, referenceVo2Max: null,
          },
        ],
      },
    };

    const derivedMetrics = { watch: vi.fn(() => of(derivedState)), ensureForDashboard: vi.fn() };

    await configureFixtureTestingModule({
      imports: [TrainingMetricTextComponent, TrainingBuildMetricsComponent, TrainingMixDetailsComponent],
      declarations: [TrainingWorkspaceComponent],
      providers: [
        {
          provide: AppAuthService,
          useValue: { user$: of({ uid: 'user-1', settings: {
            appSettings: { trainingWorkspace: { preferredDestination: 'cycling' } },
            trainingSettings: { visibleDisciplines: ['cycling'] },
          } }) },
        },
        { provide: DashboardDerivedMetricsService, useValue: derivedMetrics },
        { provide: AppSleepService, useValue: createSleepService() },
        { provide: AppThemeService, useValue: { appTheme: () => AppThemes.Normal } },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();

    const fixture = TestBed.createComponent(TrainingWorkspaceComponent);
    fixture.detectChanges();

    const element = requireTestElement(fixture.nativeElement, HTMLElement);
    expect(element.textContent).toContain('Cycling');
    expect(element.querySelectorAll('.training-build-card')).toHaveLength(1);
    const benchmarkAction = element.querySelector('.training-build-benchmark-action');
    expect(benchmarkAction?.getAttribute('aria-label')).toBe('Set Cycling benchmark');
    expect(benchmarkAction?.querySelector('.training-build-benchmark-action-label')?.textContent?.trim())
      .toBe('Set benchmark');
    expect(element.querySelectorAll('.training-mix-panel')).toHaveLength(1);
    expect(element.querySelector('.training-mix-grid')?.classList.contains('training-mix-grid--single')).toBe(true);
    expect(element.querySelector('.training-mix-zone-comparison')?.textContent).toContain('Intensity balance');
    expect(element.querySelectorAll('.training-mix-zone-track')).toHaveLength(3);
    expect(element.textContent).toContain('Cycling capacity evidence');
    expect(element.textContent).not.toContain('Running capacity evidence');
    expect(element.querySelector('app-power-curve-chart[title="Cycling Power Curve"]')).not.toBeNull();
    expect(element.querySelector('app-power-curve-chart[title="Running Power Curve"]')).toBeNull();
    expect(element.textContent).toContain('Viewing Cycling · Cycling/MTB only');
    expect(element.textContent).not.toContain('How your load is changing');
    expect(element.querySelector('app-intensity-distribution-chart')).toBeNull();
    expect(element.textContent).not.toContain('Readiness today');
  });

  it('renders Cycling exclusion evidence and its trajectory in fixed sport mode', async () => {
    const trainingDurability = createExcludedCyclingDurabilityPayload();

    const derivedState = createRouteReadyDerivedState({
      trainingSummary: {
        asOfDayMs: 2,
        currentWindowDays: 28,
        baselineWindowDays: 84,
        disciplines: [],
      },
      trainingDurability,
    });

    const derivedMetrics = { watch: vi.fn(() => of(derivedState)), ensureForDashboard: vi.fn() };

    await configureFixtureTestingModule({
      imports: [TrainingMetricTextComponent, TrainingBuildMetricsComponent, TrainingMixDetailsComponent],
      declarations: [TrainingWorkspaceComponent],
      providers: [
        {
          provide: AppAuthService,
          useValue: { user$: of({ uid: 'user-1', settings: {
            appSettings: { trainingWorkspace: { preferredDestination: 'cycling' } },
            trainingSettings: { visibleDisciplines: ['cycling'] },
          } }) },
        },
        { provide: DashboardDerivedMetricsService, useValue: derivedMetrics },
        { provide: AppSleepService, useValue: createSleepService() },
        { provide: AppThemeService, useValue: { appTheme: () => AppThemes.Normal } },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();

    const fixture = TestBed.createComponent(TrainingWorkspaceComponent);
    fixture.detectChanges();
    const element = requireTestElement(fixture.nativeElement, HTMLElement);

    expect(fixture.componentInstance.trainingDurabilityScopes[0].contexts).toHaveLength(1);
    expect(element.querySelector('app-training-durability-trajectory-chart')).not.toBeNull();
    expect(element.textContent).toContain('Cycling · Power');
    expect(element.textContent).toContain('No recorded power 1');
    expect(element.textContent).toContain('Too short 1');
    expect(element.textContent).not.toContain('Preparing durability evidence');
  });

  it('keeps selected Cycling durability visible while retained snapshots refresh', async () => {
    const window = (activityCount: number) => ({
      periodDays: 28,
      windowStartDayMs: 1,
      windowEndDayMs: 2,
      activityCount,
      durationSeconds: activityCount ? 3_600 : 0,
      easySeconds: 0,
      moderateSeconds: 0,
      hardSeconds: 0,
    });

    const trainingSummary = {
      asOfDayMs: 2,
      currentWindowDays: 28,
      baselineWindowDays: 84,
      disciplines: [{ discipline: 'cycling' as const, current28d: window(2), baseline28d: window(2) }],
    };

    const trainingDurability = createExcludedCyclingDurabilityPayload();
    const derivedState = new BehaviorSubject(createRouteReadyDerivedState({ trainingSummary, trainingDurability }));
    const derivedMetrics = { watch: vi.fn(() => derivedState.asObservable()), ensureForDashboard: vi.fn() };

    await configureFixtureTestingModule({
      imports: [TrainingMetricTextComponent, TrainingBuildMetricsComponent, TrainingMixDetailsComponent],
      declarations: [TrainingWorkspaceComponent],
      providers: [
        { provide: AppAuthService, useValue: { user$: of({
          uid: 'user-1',
          settings: { appSettings: { trainingWorkspace: { preferredDestination: 'cycling' } } },
        }) } },
        { provide: DashboardDerivedMetricsService, useValue: derivedMetrics },
        { provide: AppSleepService, useValue: createSleepService() },
        { provide: AppThemeService, useValue: { appTheme: () => AppThemes.Normal } },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();

    const fixture = TestBed.createComponent(TrainingWorkspaceComponent);
    fixture.detectChanges();
    expect(fixture.componentInstance.visibleDisciplines).toEqual(['cycling']);

    derivedState.next(createRouteReadyDerivedState({
      trainingSummary,
      trainingSummaryStatus: 'building',
      trainingDurability,
      trainingDurabilityStatus: 'building',
    }));
    fixture.detectChanges();

    expect(fixture.componentInstance.visibleDisciplines).toEqual(['cycling']);
    expect(fixture.nativeElement.querySelector('app-training-durability-trajectory-chart')).not.toBeNull();
    expect(fixture.nativeElement.textContent).toContain('Updating durability evidence');
  });

  it('renders Swimming-only detail cards without capacity or power placeholders', async () => {
    const window = (activityCount: number) => ({
      periodDays: 28, windowStartDayMs: 1, windowEndDayMs: 2, activityCount,
      durationSeconds: activityCount ? 3_600 : 0, easySeconds: 0, moderateSeconds: 0, hardSeconds: 0,
    });

    const derivedState: DashboardDerivedMetricsState = {
      ...createDashboardDerivedMetricsMissingState(),
      trainingSummaryStatus: 'ready',
      trainingSwimPerformanceStatus: 'ready',
      trainingSummary: {
        asOfDayMs: 2, currentWindowDays: 28, baselineWindowDays: 84,
        disciplines: [
          { discipline: 'running', current28d: window(2), baseline28d: window(2) },
          { discipline: 'cycling', current28d: window(2), baseline28d: window(2) },
          { discipline: 'swimming', current28d: window(3), baseline28d: window(2) },
        ],
      },
    };

    const derivedMetrics = { watch: vi.fn(() => of(derivedState)), ensureForDashboard: vi.fn() };

    await configureFixtureTestingModule({
      imports: [TrainingMetricTextComponent, TrainingBuildMetricsComponent, TrainingMixDetailsComponent],
      declarations: [TrainingWorkspaceComponent],
      providers: [
        {
          provide: AppAuthService,
          useValue: { user$: of({ uid: 'user-1', settings: {
            appSettings: { trainingWorkspace: { preferredDestination: 'swimming' } },
            trainingSettings: { visibleDisciplines: ['swimming'] },
          } }) },
        },
        { provide: DashboardDerivedMetricsService, useValue: derivedMetrics },
        { provide: AppSleepService, useValue: createSleepService() },
        { provide: AppThemeService, useValue: { appTheme: () => AppThemes.Normal } },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();

    const fixture = TestBed.createComponent(TrainingWorkspaceComponent);
    fixture.detectChanges();
    const element = requireTestElement(fixture.nativeElement, HTMLElement);

    expect(element.querySelectorAll('.training-build-card')).toHaveLength(1);
    expect(element.querySelectorAll('.training-mix-panel')).toHaveLength(1);
    expect(element.querySelector('app-training-swim-performance-chart')).not.toBeNull();
    expect(element.querySelector('app-power-curve-chart')).toBeNull();
    expect(element.textContent).not.toContain('Preparing capacity evidence');
    expect(element.textContent).not.toContain('capacity evidence');
    expect(element.textContent).toContain('Viewing Swimming · Swimming only');
    expect(element.textContent).not.toContain('Readiness today');
  });

  it('applies saved shortcuts immediately while settings propagation catches up', () => {
    const afterClosed = new Subject<{ saved: true; visibleDisciplines: ['cycling'] }>();
    const dialogRef = { afterClosed: () => afterClosed };
    const dialog = { open: vi.fn(() => dialogRef) };

    const component = new TrainingWorkspaceComponent(
      {} as any,
      {} as any,
      {} as any,
      { appTheme: () => AppThemes.Normal } as any,
      dialog as any,
      { markForCheck: vi.fn() } as any,
      null,
      analyticsService as any,
    );

    component.derivedState = {
      ...createDashboardDerivedMetricsMissingState(),
      trainingSummaryStatus: 'ready',
      trainingSummary: {
        asOfDayMs: 2, currentWindowDays: 28, baselineWindowDays: 84,
        disciplines: [{
          discipline: 'running',
          current28d: {
            periodDays: 28, windowStartDayMs: 1, windowEndDayMs: 2, activityCount: 2,
            durationSeconds: 1, easySeconds: 0, moderateSeconds: 0, hardSeconds: 0,
          },
          baseline28d: {
            periodDays: 28, windowStartDayMs: 1, windowEndDayMs: 2, activityCount: 2,
            durationSeconds: 1, easySeconds: 0, moderateSeconds: 0, hardSeconds: 0,
          },
        }],
      },
    };
    component['currentUserUID'] = 'user-1';
    component['refreshSportSpecificViewModels']();
    expect(component.sportShortcuts).toEqual(['running']);
    expect(component.visibleDisciplines).toEqual([
      'running', 'cycling', 'swimming', 'rowing', 'walking-hiking', 'nordic-skiing', 'strength',
      'fitness-gym', 'paddling', 'wheelchair', 'climbing-mountaineering', 'mountain-snow', 'skating', 'combat-martial-arts', 'dance', 'team-sports', 'racket-sports', 'precision-sports', 'water-sports', 'diving', 'performance-sports', 'outdoor-adventures', 'aerial-sports', 'motorized-activities', 'other-training',
    ]);

    component.openTrainingSportVisibilityDialog();
    expect(dialog.open).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      data: {
        userUID: 'user-1',
        visibleDisciplines: ['running'],
        isAutomatic: true,
        availableDisciplines: [
          'running', 'cycling', 'swimming', 'rowing', 'walking-hiking', 'nordic-skiing', 'strength', 'paddling',
        ],
      },
    }));
    afterClosed.next({ saved: true, visibleDisciplines: ['cycling'] });

    expect(component.sportShortcuts).toEqual(['cycling']);
    expect(component.selectedTrainingDestination).toBe('overview');
    expect(component.isAutomaticSportVisibility).toBe(false);
    expect(analyticsService.logEvent).toHaveBeenCalledWith('training_sport_shortcuts_saved', {
      selection_mode: 'fixed',
      shortcut_count: 1,
    });
  });

  it('coalesces rapid destination changes while persisting the latest account default', async () => {
    const firstWrite = createDeferredVoidPromise();

    const preferenceWriter = {
      updateTrainingWorkspacePreferences: vi.fn()
        .mockImplementationOnce(() => firstWrite.promise)
        .mockResolvedValue(undefined),
    };

    const component = new TrainingWorkspaceComponent(
      {} as any,
      {} as any,
      {} as any,
      { appTheme: () => AppThemes.Normal } as any,
      { open: vi.fn() } as any,
      { markForCheck: vi.fn() } as any,
      null,
      analyticsService as any,
      null,
      'en-US',
      preferenceWriter,
      null,
    );

    component['currentUserUID'] = 'user-1';

    component.selectTrainingDestination('cycling', 'shortcut');
    component.selectTrainingDestination('rowing', 'desktop_selector');
    component.selectTrainingDestination('swimming', 'mobile_selector');

    expect(component.selectedTrainingDestination).toBe('swimming');
    expect(component.isSavingDestination).toBe(true);
    expect(preferenceWriter.updateTrainingWorkspacePreferences).toHaveBeenCalledTimes(1);
    expect(preferenceWriter.updateTrainingWorkspacePreferences).toHaveBeenCalledWith('user-1', {
      preferredDestination: 'cycling',
    });

    firstWrite.resolve();
    await vi.waitFor(() => {
      expect(preferenceWriter.updateTrainingWorkspacePreferences).toHaveBeenCalledTimes(2);
      expect(component.isSavingDestination).toBe(false);
    });
    expect(preferenceWriter.updateTrainingWorkspacePreferences).toHaveBeenLastCalledWith('user-1', {
      preferredDestination: 'swimming',
    });
    expect(preferenceWriter.updateTrainingWorkspacePreferences).not.toHaveBeenCalledWith('user-1', {
      preferredDestination: 'rowing',
    });
    expect(analyticsService.logEvent).toHaveBeenLastCalledWith('training_destination_saved', {
      destination_type: 'sport',
      sport_family: 'swimming',
      selection_source: 'mobile_selector',
    });
  });

  it('retains the desktop destination presentation after placing an off-shortcut sport in the toggle row', () => {
    const component = new TrainingWorkspaceComponent(
      {} as any,
      {} as any,
      {} as any,
      { appTheme: () => AppThemes.Normal } as any,
      { open: vi.fn() } as any,
      { markForCheck: vi.fn() } as any,
    );

    component.selectTrainingDestination('walking-hiking', 'desktop_selector');

    expect(component.selectedTrainingDestination).toBe('walking-hiking');
    expect(component.visibleSportShortcuts[0]).toBe('walking-hiking');
    expect(component.selectedTrainingDestinationOption?.id).toBe('walking-hiking');
    expect(component.selectedTrainingDestinationOption?.label).toBe('Walking & Hiking');
    expect(component.selectedTrainingDestinationOption?.materialIcon).toBeTruthy();
  });

  it('keeps the selected shortcut in a stable slot while automatic sport evidence hydrates', () => {
    const component = new TrainingWorkspaceComponent(
      {} as any,
      {} as any,
      {} as any,
      { appTheme: () => AppThemes.Normal } as any,
      { open: vi.fn() } as any,
      { markForCheck: vi.fn() } as any,
    );

    const disciplineSummary = (discipline: string, durationSeconds: number) => ({
      discipline,
      current28d: {
        periodDays: 28, windowStartDayMs: 1, windowEndDayMs: 2, activityCount: 2,
        durationSeconds, easySeconds: 0, moderateSeconds: 0, hardSeconds: 0,
      },
      baseline28d: {
        periodDays: 28, windowStartDayMs: 1, windowEndDayMs: 2, activityCount: 2,
        durationSeconds, easySeconds: 0, moderateSeconds: 0, hardSeconds: 0,
      },
    });

    component.selectedTrainingDestination = 'strength';
    component['refreshTrainingSportVisibility']();
    expect(component.visibleSportShortcuts).toEqual(['strength']);

    component.derivedState = {
      ...createDashboardDerivedMetricsMissingState(),
      trainingSummaryStatus: 'ready',
      trainingSummary: {
        asOfDayMs: 2,
        currentWindowDays: 28,
        baselineWindowDays: 84,
        disciplines: [
          disciplineSummary('cycling', 4_000),
          disciplineSummary('strength', 3_000),
          disciplineSummary('swimming', 2_000),
          disciplineSummary('running', 1_000),
        ],
      } as any,
    };
    component['refreshTrainingSportVisibility']();

    expect(component.sportShortcuts).toEqual(['cycling', 'strength', 'swimming', 'running']);
    expect(component.visibleSportShortcuts).toEqual(['strength', 'cycling', 'swimming', 'running']);

    component.derivedState = {
      ...component.derivedState,
      trainingSummary: {
        asOfDayMs: 3,
        currentWindowDays: 28,
        baselineWindowDays: 84,
        disciplines: [
          disciplineSummary('rowing', 5_000),
          disciplineSummary('cycling', 4_000),
          disciplineSummary('swimming', 3_000),
          disciplineSummary('strength', 2_000),
        ],
      } as any,
    };
    component['refreshTrainingSportVisibility']();

    expect(component.sportShortcuts).toEqual(['rowing', 'cycling', 'swimming', 'strength']);
    expect(component.visibleSportShortcuts).toEqual(['strength', 'cycling', 'swimming', 'rowing']);
  });

  it('offers recorded-only Training groups from workout counts rather than specialist evidence', () => {
    const component = new TrainingWorkspaceComponent(
      {} as any,
      {} as any,
      {} as any,
      { appTheme: () => AppThemes.Normal } as any,
      { open: vi.fn() } as any,
      { markForCheck: vi.fn() } as any,
    );

    const window = (activityCount: number) => ({
      periodDays: 28,
      windowStartDayMs: 1,
      windowEndDayMs: 2,
      activityCount,
      durationSeconds: 0,
      easySeconds: 0,
      moderateSeconds: 0,
      hardSeconds: 0,
      contexts: [],
    });

    component.derivedState = {
      ...createDashboardDerivedMetricsMissingState(),
      trainingSummaryStatus: 'ready',
      trainingSummary: {
        asOfDayMs: 2,
        currentWindowDays: 28,
        baselineWindowDays: 84,
        disciplines: [
          { discipline: 'fitness-gym', current28d: window(1), baseline28d: window(0) },
          { discipline: 'wheelchair', current28d: window(0), baseline28d: window(1) },
          { discipline: 'other-training', current28d: window(0), baseline28d: window(0) },
        ],
      } as any,
    };

    component['refreshTrainingSportVisibility']();

    expect(component.trainingDestinationOptions.map(option => option.id)).toContain('fitness-gym');
    expect(component.trainingDestinationOptions.find(option => option.id === 'wheelchair')).toMatchObject({
      label: 'Wheelchair Training', materialIcon: 'accessible_forward',
    });
    expect(component.trainingDestinationOptions.map(option => option.id)).not.toContain('other-training');
  });

  it('opens the complete mobile sport picker and applies its destination result', () => {
    const ngZone = { run: vi.fn((callback: () => void) => callback()) };

    const bottomSheetRef = {
      dismiss: vi.fn(),
      afterDismissed: () => of({ kind: 'destination' as const, destination: 'cycling' as const }),
    };

    const bottomSheet = { open: vi.fn(() => bottomSheetRef) };

    const component = new TrainingWorkspaceComponent(
      {} as any,
      {} as any,
      {} as any,
      { appTheme: () => AppThemes.Normal } as any,
      { open: vi.fn() } as any,
      { markForCheck: vi.fn() } as any,
      ngZone as any,
      analyticsService as any,
      null,
      'en-US',
      null,
      null,
      bottomSheet as any,
    );

    component.sportShortcuts = ['cycling', 'swimming'];
    component.isAutomaticSportVisibility = true;
    component.trainingDestinationOptions = [
      { id: 'overview', label: 'All training', details: 'All', sport: null, materialIcon: 'monitoring', iconColor: null },
      {
        id: 'cycling',
        label: 'Cycling',
        details: 'Cycling',
        sport: { id: 'cycling', iconActivityType: 'Cycling' } as any,
        materialIcon: 'directions_bike',
        iconColor: '#FF7C3B',
      },
    ];

    component.openTrainingMobileDestinationSheet();

    expect(bottomSheet.open).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      ariaLabel: 'Choose training view',
      data: expect.objectContaining({
        shortcutIds: ['cycling', 'swimming'],
        selectedDestination: 'overview',
        isAutomatic: true,
        options: expect.arrayContaining([
          expect.objectContaining({ id: 'cycling', iconActivityType: 'Cycling' }),
        ]),
      }),
    }));
    expect(ngZone.run).toHaveBeenCalledOnce();
    expect(component.selectedTrainingDestination).toBe('cycling');
  });

  it('opens shortcut management after the mobile picker dismisses', () => {
    const dialogRef = { afterClosed: () => NEVER };
    const dialog = { open: vi.fn(() => dialogRef) };

    const bottomSheet = {
      open: vi.fn(() => ({
        dismiss: vi.fn(),
        afterDismissed: () => of({ kind: 'manage_shortcuts' as const }),
      })),
    };

    const component = new TrainingWorkspaceComponent(
      {} as any,
      {} as any,
      {} as any,
      { appTheme: () => AppThemes.Normal } as any,
      dialog as any,
      { markForCheck: vi.fn() } as any,
      null,
      analyticsService as any,
      null,
      'en-US',
      null,
      null,
      bottomSheet as any,
    );

    component['currentUserUID'] = 'user-1';
    component.sportShortcuts = ['cycling'];

    component.openTrainingMobileDestinationSheet();

    expect(dialog.open).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      data: {
        userUID: 'user-1',
        visibleDisciplines: ['cycling'],
        isAutomatic: true,
        availableDisciplines: ['cycling'],
      },
    }));
  });

  it('keeps the selected destination open and reports a failed account-default write', async () => {
    const preferenceWriter = {
      updateTrainingWorkspacePreferences: vi.fn().mockRejectedValue(new Error('offline')),
    };

    const snackBar = { open: vi.fn() };

    const hapticsService = {
      selection: vi.fn(),
      success: vi.fn(),
      warning: vi.fn(),
      error: vi.fn(),
    };

    const component = new TrainingWorkspaceComponent(
      {} as any,
      {} as any,
      {} as any,
      { appTheme: () => AppThemes.Normal } as any,
      { open: vi.fn() } as any,
      { markForCheck: vi.fn() } as any,
      null,
      analyticsService as any,
      null,
      'en-US',
      preferenceWriter,
      snackBar as any,
      null,
      hapticsService as any,
    );

    component['currentUserUID'] = 'user-1';

    component.selectTrainingDestination('cycling', 'desktop_selector');

    await vi.waitFor(() => expect(component.isSavingDestination).toBe(false));
    expect(component.selectedTrainingDestination).toBe('cycling');
    expect(snackBar.open).toHaveBeenCalledWith(
      'This view is open, but its account default was not saved.',
      'Dismiss',
      { duration: 6000 },
    );
    expect(analyticsService.logEvent).not.toHaveBeenCalledWith(
      'training_destination_saved',
      expect.anything(),
    );
    expect(hapticsService.selection).toHaveBeenCalledOnce();
    expect(hapticsService.error).toHaveBeenCalledOnce();
  });

  it('does not accept a local Firestore echo until the destination write is acknowledged', async () => {
    const write = createDeferredVoidPromise();

    const preferenceWriter = {
      updateTrainingWorkspacePreferences: vi.fn(() => write.promise),
    };

    const component = new TrainingWorkspaceComponent(
      {} as any,
      {} as any,
      {} as any,
      { appTheme: () => AppThemes.Normal } as any,
      { open: vi.fn() } as any,
      { markForCheck: vi.fn() } as any,
      null,
      analyticsService as any,
      null,
      'en-US',
      preferenceWriter,
      null,
    );

    component['currentUserUID'] = 'user-1';
    component['trainingWorkspacePreferences'] = { preferredDestination: 'overview' };

    component.selectTrainingDestination('cycling', 'shortcut');
    component['trainingWorkspacePreferences'] = { preferredDestination: 'cycling' };
    component['reconcilePreferredTrainingDestination']();

    expect(component['preferredDestinationOverride']).toBe('cycling');
    write.reject(new Error('permission-denied'));
    await vi.waitFor(() => expect(component.isSavingDestination).toBe(false));

    component['trainingWorkspacePreferences'] = { preferredDestination: 'overview' };
    component['reconcilePreferredTrainingDestination']();
    expect(component.selectedTrainingDestination).toBe('cycling');
  });

  it('ignores an acknowledged intermediate echo during rapid destination changes', async () => {
    const firstWrite = createDeferredVoidPromise();
    const finalWrite = createDeferredVoidPromise();

    const preferenceWriter = {
      updateTrainingWorkspacePreferences: vi.fn()
        .mockImplementationOnce(() => firstWrite.promise)
        .mockImplementationOnce(() => finalWrite.promise),
    };

    const component = new TrainingWorkspaceComponent(
      {} as any,
      {} as any,
      {} as any,
      { appTheme: () => AppThemes.Normal } as any,
      { open: vi.fn() } as any,
      { markForCheck: vi.fn() } as any,
      null,
      analyticsService as any,
      null,
      'en-US',
      preferenceWriter,
      null,
    );

    component['currentUserUID'] = 'user-1';
    component['trainingWorkspacePreferences'] = { preferredDestination: 'overview' };

    component.selectTrainingDestination('cycling', 'shortcut');
    component.selectTrainingDestination('swimming', 'mobile_selector');
    component['trainingWorkspacePreferences'] = { preferredDestination: 'cycling' };
    component['reconcilePreferredTrainingDestination']();
    expect(component.selectedTrainingDestination).toBe('swimming');

    firstWrite.resolve();
    await vi.waitFor(() => expect(preferenceWriter.updateTrainingWorkspacePreferences).toHaveBeenCalledTimes(2));
    component['reconcilePreferredTrainingDestination']();
    expect(component.selectedTrainingDestination).toBe('swimming');

    component['trainingWorkspacePreferences'] = { preferredDestination: 'swimming' };
    component['reconcilePreferredTrainingDestination']();
    expect(component['preferredDestinationOverride']).toBe('swimming');
    finalWrite.resolve();
    await vi.waitFor(() => expect(component.isSavingDestination).toBe(false));

    expect(component.selectedTrainingDestination).toBe('swimming');
    expect(component['preferredDestinationOverride']).toBeNull();
  });

  it('drops queued destination writes and optimistic state when the account changes', async () => {
    const firstWrite = createDeferredVoidPromise();

    const preferenceWriter = {
      updateTrainingWorkspacePreferences: vi.fn(() => firstWrite.promise),
    };

    const authUser$ = new BehaviorSubject<any>({ uid: 'user-1' });

    const component = new TrainingWorkspaceComponent(
      { user$: authUser$ } as any,
      { watch: vi.fn(() => NEVER), ensureForDashboard: vi.fn() } as any,
      createSleepService() as any,
      { appTheme: () => AppThemes.Normal } as any,
      { open: vi.fn() } as any,
      { markForCheck: vi.fn() } as any,
      null,
      analyticsService as any,
      null,
      'en-US',
      preferenceWriter,
      null,
    );

    component.ngOnInit();

    component.selectTrainingDestination('cycling', 'shortcut');
    component.selectTrainingDestination('swimming', 'mobile_selector');
    authUser$.next({
      uid: 'user-2',
      settings: { appSettings: { trainingWorkspace: { preferredDestination: 'rowing' } } },
    });

    expect(component.selectedTrainingDestination).toBe('rowing');
    firstWrite.resolve();
    await vi.waitFor(() => expect(preferenceWriter.updateTrainingWorkspacePreferences).toHaveBeenCalledTimes(1));
    expect(preferenceWriter.updateTrainingWorkspacePreferences).toHaveBeenCalledWith('user-1', {
      preferredDestination: 'cycling',
    });
    expect(analyticsService.logEvent).not.toHaveBeenCalledWith(
      'training_destination_saved',
      expect.anything(),
    );

    component.ngOnDestroy();
    authUser$.complete();
  });

  it('opens the benchmark picker as a wide dialog bounded by the viewport', () => {
    const afterClosed = new Subject<{ saved: true; selection: null }>();
    const dialog = { open: vi.fn(() => ({ afterClosed: () => afterClosed })) };

    const component = new TrainingWorkspaceComponent(
      {} as any,
      {} as any,
      {} as any,
      { appTheme: () => AppThemes.Normal } as any,
      dialog as any,
      { markForCheck: vi.fn() } as any,
      null,
      analyticsService as any,
    );

    component.toggleTrainingBuildRecovery('cycling');
    component.openTrainingBuildBenchmarkDialog('cycling');

    expect(dialog.open).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      width: '720px',
      maxWidth: 'calc(100vw - 32px)',
      maxHeight: 'calc(100vh - 32px)',
      data: expect.objectContaining({ discipline: 'cycling' }),
    }));
    afterClosed.next({ saved: true, selection: null });
    expect(component.trainingBuildRecoveryExpanded.cycling).toBe(false);
    expect(analyticsService.logEvent).toHaveBeenCalledWith('training_benchmark_saved', {
      action: 'cleared',
      discipline: 'cycling',
    });
  });

  it('opens Training state details in a viewport-bounded dialog for mobile', () => {
    const dialogRef = { afterClosed: () => of(undefined) };
    const dialog = { open: vi.fn(() => dialogRef) };

    const component = new TrainingWorkspaceComponent(
      {} as any,
      {} as any,
      {} as any,
      { appTheme: () => AppThemes.Normal } as any,
      dialog as any,
      { markForCheck: vi.fn() } as any,
    );

    (component as any).trainingStateDetailsDialogTemplate = {};
    const stopPropagation = vi.fn();

    component.openTrainingStateDetailsDialog(Object.assign(new MouseEvent('click'), { stopPropagation }));

    expect(stopPropagation).toHaveBeenCalledTimes(1);
    expect(dialog.open).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      ariaLabel: 'Training state details',
      autoFocus: false,
      maxWidth: '340px',
      restoreFocus: true,
      width: 'calc(100vw - 32px)',
    }));
  });

  it('records only the non-identifying benchmark configuration after a saved selection', () => {
    const afterClosed = new Subject<{ saved: true; selection: TrainingBuildBenchmarkSelection }>();
    const dialog = { open: vi.fn(() => ({ afterClosed: () => afterClosed })) };

    const component = new TrainingWorkspaceComponent(
      {} as any,
      {} as any,
      {} as any,
      { appTheme: () => AppThemes.Normal } as any,
      dialog as any,
      { markForCheck: vi.fn() } as any,
      null,
      analyticsService as any,
    );

    component.openTrainingBuildBenchmarkDialog('swimming');
    afterClosed.next({
      saved: true,
      selection: { mode: 'period', durationWeeks: 12, endDayMs: Date.UTC(2026, 6, 18) },
    });

    expect(analyticsService.logEvent).toHaveBeenCalledWith('training_benchmark_saved', {
      action: 'set',
      discipline: 'swimming',
      reference_mode: 'period',
      duration_weeks: 12,
    });
  });

  it('does not retain a pending override when settings propagated before the dialog result', () => {
    const afterClosed = new Subject<{ saved: true; visibleDisciplines: ['cycling'] }>();
    const dialog = { open: vi.fn(() => ({ afterClosed: () => afterClosed })) };

    const component = new TrainingWorkspaceComponent(
      {} as any,
      {} as any,
      {} as any,
      { appTheme: () => AppThemes.Normal } as any,
      dialog as any,
      { markForCheck: vi.fn() } as any,
    );

    component['currentUserUID'] = 'user-1';
    component['trainingWorkspacePreferences'] = { sportShortcuts: ['cycling'] };
    component['refreshSportSpecificViewModels']();

    component.openTrainingSportVisibilityDialog();
    afterClosed.next({ saved: true, visibleDisciplines: ['cycling'] });

    expect(component['pendingTrainingVisibleDisciplines']).toBeUndefined();
    component['trainingWorkspacePreferences'] = { sportShortcuts: ['running'] };
    component['reconcilePendingTrainingSportVisibility']();
    component['refreshSportSpecificViewModels']();
    expect(component.sportShortcuts).toEqual(['running']);
  });

  it('releases a pending override when a newer persisted choice arrives from another tab', () => {
    const afterClosed = new Subject<{ saved: true; visibleDisciplines: ['cycling'] }>();
    const dialog = { open: vi.fn(() => ({ afterClosed: () => afterClosed })) };

    const component = new TrainingWorkspaceComponent(
      {} as any,
      {} as any,
      {} as any,
      { appTheme: () => AppThemes.Normal } as any,
      dialog as any,
      { markForCheck: vi.fn() } as any,
    );

    component['currentUserUID'] = 'user-1';
    component['refreshSportSpecificViewModels']();

    component.openTrainingSportVisibilityDialog();
    afterClosed.next({ saved: true, visibleDisciplines: ['cycling'] });
    expect(component.sportShortcuts).toEqual(['cycling']);

    component['trainingWorkspacePreferences'] = { sportShortcuts: ['running'] };
    component['reconcilePendingTrainingSportVisibility']();
    component['refreshSportSpecificViewModels']();

    expect(component['pendingTrainingVisibleDisciplines']).toBeUndefined();
    expect(component.sportShortcuts).toEqual(['running']);
  });

  it('distinguishes benchmark card states and formats comparison deltas without a chart', () => {
    const component = new TrainingWorkspaceComponent(
      {} as any,
      {} as any,
      {} as any,
      { appTheme: () => AppThemes.Normal } as any,
      { open: vi.fn() } as any,
      { markForCheck: vi.fn() } as any,
    );

    const selection = { mode: 'period' as const, durationWeeks: 12 as const, endDayMs: Date.UTC(2025, 5, 1) };

    const readySource = {
      discipline: 'running' as const,
      status: 'ready' as const,
      selection: {
        ...selection,
        selectionKey: 'period:12:1748736000000',
        windowStartDayMs: Date.UTC(2025, 3, 8),
        windowEndDayMs: Date.UTC(2025, 5, 1),
        label: null,
      },
      current: null,
      benchmark: null,
      suggestedRaces: [],
    } as any;

    component.derivedState = {
      ...createDashboardDerivedMetricsMissingState(),
      trainingBuildComparisonStatus: 'ready',
    };
    expect(component['resolveTrainingBuildEventSuggestionsState'](null)).toBe('loading');
    expect(component['resolveTrainingBuildEventSuggestionsState'](readySource)).toBe('ready');
    expect(component['resolveTrainingBuildCardState']('running', null, null)).toBe('not-configured');
    expect(component['resolveTrainingBuildCardState']('running', readySource, selection)).toBe('ready');
    expect(component['resolveTrainingBuildCardState']('running', readySource, {
      mode: 'period', durationWeeks: 10, endDayMs: Date.UTC(2025, 5, 1),
    })).toBe('updating');
    expect(component['resolveTrainingBuildCardState']('running', { ...readySource, status: 'invalid-selection' }, selection)).toBe('invalid');

    component.derivedState = { ...component.derivedState, trainingBuildComparisonStatus: 'building' };
    expect(component['resolveTrainingBuildCardState']('running', null, selection)).toBe('updating');
    component.derivedState = { ...component.derivedState, trainingBuildComparisonStatus: 'failed' };
    expect(component['resolveTrainingBuildEventSuggestionsState'](null)).toBe('unavailable');
    expect(component['resolveTrainingBuildCardState']('running', null, selection)).toBe('unavailable');
    expect(component.formatTrainingBuildDelta(14, 10)).toBe('+4');
    expect(component.formatTrainingBuildDurationDelta(5_400, 3_600)).toBe('+30m');
    expect(component.formatTrainingBuildDurationDelta(3_600, 3_600)).toBe('Same');
    expect(component['formatTrainingBuildActiveWeeks'](8, 12)).toBe('8 / 12');
    expect(component['formatTrainingBuildActiveWeeks'](8, null)).toBe('--');

    component.derivedState = { ...component.derivedState, trainingBuildComparisonStatus: 'ready' };

    const recoveryComparison = {
      sameProvider: true,
      isComparable: true,
      current: {
        periodDays: 28, windowStartDayMs: 1, windowEndDayMs: 2, provider: 'GarminAPI',
        recordedNightCount: 20, expectedNightCount: 28, coverage: 'sufficient',
        averageSleepSeconds: 8 * 3600, typicalLocalStartMinutes: 22 * 60, typicalLocalEndMinutes: 6 * 60, bedtimeVariationMinutes: 30,
        medianOvernightHrvMs: 60, overnightHrvNightCount: 20,
      },
      reference: {
        periodDays: 84, windowStartDayMs: 1, windowEndDayMs: 2, provider: 'GarminAPI',
        recordedNightCount: 50, expectedNightCount: 84, coverage: 'sufficient',
        averageSleepSeconds: 7 * 3600, typicalLocalStartMinutes: (22 * 60) + 15, typicalLocalEndMinutes: (6 * 60) + 15, bedtimeVariationMinutes: 45,
        medianOvernightHrvMs: 50, overnightHrvNightCount: 50,
      },
    };

    const recoveryView = (component as any).buildTrainingRecoveryViewModel(recoveryComparison, 'Now', 'Usual');
    expect(recoveryView).toMatchObject({ state: 'ready', isUpdating: false });
    expect(recoveryView.compactText).toBe('Sleep 1h 00m longer per night · Overnight HRV +10 ms');
    expect(recoveryView.metricRows).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: 'Sleep / night', currentText: '8h 00m', deltaText: '+1h 00m', deltaTone: 'positive' }),
      expect.objectContaining({ label: 'Typical sleep window', currentText: '22:00\n06:00', referenceText: '22:15\n06:15', deltaText: '15m earlier', deltaTone: 'neutral' }),
      expect.objectContaining({ label: 'Recorded nights', deltaTone: 'positive' }),
      expect.objectContaining({ label: 'Bedtime variation', deltaText: '15m steadier', deltaTone: 'positive' }),
      expect.objectContaining({ label: 'Overnight HRV', deltaText: '+10 ms', deltaTone: 'positive' }),
    ]));
    expect(recoveryView.sourceText).toContain('Garmin');
    expect(recoveryView.sourceText).toContain('naps are excluded');

    const missingBedtimeRecoveryView = (component as any).buildTrainingRecoveryViewModel({
      ...recoveryComparison,
      reference: {
        ...recoveryComparison.reference,
        bedtimeVariationMinutes: null,
      },
    }, 'Now', 'Benchmark');

    expect(missingBedtimeRecoveryView.metricRows).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: 'Bedtime variation', referenceText: '--', deltaText: '--' }),
      expect.objectContaining({ label: 'Overnight HRV', referenceText: '50 ms', deltaText: '+10 ms' }),
    ]));
    expect(missingBedtimeRecoveryView.detailText).toBe(
      'Recorded sleep coverage supports comparison where matching metrics are available.',
    );
    expect(missingBedtimeRecoveryView.sourceText).toContain(
      'Bedtime variation and the typical sleep window need at least five nights with local start and end times.',
    );
    expect(missingBedtimeRecoveryView.sourceText).not.toContain('Overnight HRV needs');

    const missingHrvRecoveryView = (component as any).buildTrainingRecoveryViewModel({
      ...recoveryComparison,
      reference: {
        ...recoveryComparison.reference,
        medianOvernightHrvMs: null,
        overnightHrvNightCount: 0,
      },
    }, 'Now', 'Benchmark');

    expect(missingHrvRecoveryView.metricRows).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: 'Bedtime variation', referenceText: '±45m', deltaText: '15m steadier' }),
      expect.objectContaining({ label: 'Overnight HRV', referenceText: '--', deltaText: '--' }),
    ]));
    expect(missingHrvRecoveryView.sourceText).toContain(
      'Overnight HRV needs at least five nights that include HRV data.',
    );
    expect(missingHrvRecoveryView.sourceText).not.toContain('Bedtime variation needs');

    const bedtimeOnlyRecoveryView = (component as any).buildTrainingRecoveryViewModel({
      ...recoveryComparison,
      current: {
        ...recoveryComparison.current,
        averageSleepSeconds: null,
        medianOvernightHrvMs: null,
        overnightHrvNightCount: 0,
      },
      reference: {
        ...recoveryComparison.reference,
        averageSleepSeconds: null,
        medianOvernightHrvMs: null,
        overnightHrvNightCount: 0,
      },
    }, 'Now', 'Benchmark');

    expect(bedtimeOnlyRecoveryView.compactText).toBe('Bedtime 15m steadier');

    const similarSleepRecoveryView = (component as any).buildTrainingRecoveryViewModel({
      ...recoveryComparison,
      current: {
        ...recoveryComparison.current,
        averageSleepSeconds: recoveryComparison.reference.averageSleepSeconds + (10 * 60),
        bedtimeVariationMinutes: null,
        medianOvernightHrvMs: null,
        overnightHrvNightCount: 0,
      },
      reference: {
        ...recoveryComparison.reference,
        bedtimeVariationMinutes: null,
        medianOvernightHrvMs: null,
        overnightHrvNightCount: 0,
      },
    }, 'Now', 'Benchmark');

    expect(similarSleepRecoveryView.compactText).toBe('Sleep is similar per night');

    const lowerRecoveryView = (component as any).buildTrainingRecoveryViewModel({
      ...recoveryComparison,
      current: {
        ...recoveryComparison.current,
        recordedNightCount: 14,
        averageSleepSeconds: 6 * 3600,
        bedtimeVariationMinutes: 60,
        medianOvernightHrvMs: 40,
      },
    }, 'Now', 'Usual');

    expect(lowerRecoveryView.metricRows).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: 'Sleep / night', deltaTone: 'negative' }),
      expect.objectContaining({ label: 'Recorded nights', deltaTone: 'negative' }),
      expect.objectContaining({ label: 'Bedtime variation', deltaText: '15m more variable', deltaTone: 'negative' }),
      expect.objectContaining({ label: 'Overnight HRV', deltaTone: 'negative' }),
    ]));
    expect(component['resolveTrainingComparisonDeltaTone'](100.4, 100, 'direct', 0.5)).toBe('neutral');
    expect(component['resolveTrainingComparisonDeltaTone'](null, 100)).toBe('neutral');
    expect((component as any).formatTrainingRecoveryCoverageDelta(
      { ...recoveryComparison.current, recordedNightCount: 21 },
      { ...recoveryComparison.reference, recordedNightCount: 62 },
    )).toBe('+1 pt');
    expect((component as any).formatTrainingRecoveryCoverageDelta(
      { ...recoveryComparison.current, expectedNightCount: 0 },
      recoveryComparison.reference,
    )).toBe('--');
    expect((component as any).resolveTrainingRecoveryCoverageDeltaTone(
      { ...recoveryComparison.current, expectedNightCount: 0 },
      recoveryComparison.reference,
    )).toBe('neutral');

    component.derivedState = { ...component.derivedState, trainingBuildComparisonStatus: 'failed' };
    const failedRecoveryView = (component as any).buildTrainingRecoveryViewModel(recoveryComparison, 'Now', 'Usual');
    expect(failedRecoveryView).toMatchObject({
      state: 'unavailable',
      isUpdating: false,
      metricRows: [],
    });
    expect(failedRecoveryView.detailText).toContain('could not be refreshed');
    expect(failedRecoveryView.sourceText).toContain('may be incomplete or stale');

    expect(component.trainingBuildRecoveryExpanded.cycling).toBe(false);
    component.toggleTrainingBuildRecovery('cycling');
    expect(component.trainingBuildRecoveryExpanded.cycling).toBe(true);
    expect(component.trainingBuildRecoveryExpanded.running).toBe(false);

    const swimWindow = {
      periodWeeks: 12, windowStartDayMs: 1, windowEndDayMs: 2, activityCount: 4,
      durationSeconds: 10_000, distanceMeters: 8_000, distanceEventCount: 4,
      trainingStressScore: 250, trainingStressScoreEventCount: 4, activeWeekCount: 4,
      longestActivityDurationSeconds: 3_000, easySeconds: null, moderateSeconds: null, hardSeconds: null,
      intensitySourceEventCount: 0,
      durability: {
        evidenceActivityCount: 4,
        medianDurationSeconds: 3_600,
        medianCoverageRatio: 0.9,
        aerobic: {
          sampleCount: 4,
          medianDecouplingPercent: 3,
          medianOutputRetentionPercent: 97,
          medianHeartRateDriftBpm: 4,
        },
        pool: null,
      },
      poolAveragePaceSecondsPer100m: 95, poolPaceActivityCount: 3,
      openWaterAveragePaceSecondsPer100m: null, openWaterPaceActivityCount: 0,
      contexts: [],
    };

    const swimRows = (component as any).buildTrainingBuildMetricRows({
      current: swimWindow,
      benchmark: {
        ...swimWindow,
        activityCount: 3,
        durationSeconds: 9_000,
        distanceMeters: 7_000,
        trainingStressScore: 200,
        activeWeekCount: 3,
        longestActivityDurationSeconds: 2_500,
        poolAveragePaceSecondsPer100m: 100,
      },
    }, 'swimming');

    expect(swimRows).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: 'Distance', deltaTone: 'positive' }),
      expect.objectContaining({ label: 'Time', deltaTone: 'positive' }),
      expect.objectContaining({ label: 'Workouts', deltaTone: 'positive' }),
      expect.objectContaining({ label: 'Active weeks', deltaTone: 'positive' }),
      expect.objectContaining({ label: 'Longest workout', deltaTone: 'positive' }),
      expect.objectContaining({ label: 'Pool pace', deltaText: '0:05 /100m faster', deltaTone: 'positive' }),
      expect.objectContaining({ label: 'Open-water pace', currentText: '--', benchmarkText: '--', deltaTone: 'neutral' }),
      expect.objectContaining({ label: 'TSS', deltaTone: 'positive' }),
    ]));
    expect(swimRows).not.toEqual(expect.arrayContaining([expect.objectContaining({ label: 'Power / HR' })]));

    const gravityWindow = {
      ...swimWindow,
      trainingStressScore: null,
      trainingStressScoreEventCount: 0,
      durability: null,
      poolAveragePaceSecondsPer100m: null,
      poolPaceActivityCount: 0,
      contexts: [{
        context: 'downhill', profile: 'gravity', activityCount: 4,
        metrics: [
          { metric: 'descent', value: 4_000, sourceActivityCount: 4 },
          { metric: 'descent-time', value: 2_400, sourceActivityCount: 4 },
          { metric: 'jump-count', value: 18, sourceActivityCount: 3 },
          { metric: 'max-jump-distance', value: 7.4, sourceActivityCount: 3 },
        ],
      }],
    };

    const gravityRows = (component as any).buildTrainingBuildMetricRows({
      current: gravityWindow,
      benchmark: {
        ...gravityWindow,
        contexts: [{
          ...gravityWindow.contexts[0],
          metrics: [
            { metric: 'descent', value: 3_000, sourceActivityCount: 4 },
            { metric: 'descent-time', value: 2_100, sourceActivityCount: 4 },
            { metric: 'jump-count', value: 12, sourceActivityCount: 3 },
            { metric: 'max-jump-distance', value: 5.8, sourceActivityCount: 3 },
          ],
        }],
      },
    }, 'cycling');

    expect(gravityRows).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: 'Downhill MTB · Descent', deltaTone: 'neutral' }),
      expect.objectContaining({ label: 'Downhill MTB · Descent time', deltaTone: 'neutral' }),
      expect.objectContaining({ label: 'Downhill MTB · Jumps', deltaText: '+6' }),
      expect.objectContaining({
        label: 'Downhill MTB · Longest jump',
        currentText: '7.4 m',
        benchmarkText: '5.8 m',
        deltaText: '+1.6 m',
      }),
    ]));
    expect(gravityRows).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ label: 'TSS' }),
      expect.objectContaining({ label: 'Intensity mix' }),
    ]));
    expect(component.formatTrainingBuildFootnote('cycling')).toContain('Enduro and Downhill');
    expect(component.formatTrainingBuildFootnote('rowing')).toContain('durability is not available');
    expect(component['formatTrainingProfileMetric']('stroke-distance', 10, 'rowing')).toBe('10.0 m');
    expect(component['formatTrainingProfileMetric']('stroke-rate', 28, 'rowing')).toBe('28 spm');
    expect(component['formatTrainingProfileMetric']('descent', 4_000, 'cycling')).toMatch(/^4[,.]000 m$/);
    component.unitSettings = normalizeUserUnitSettings({ distanceUnits: DistanceUnits.Miles });
    expect(component['formatTrainingProfileMetric']('max-jump-distance', 7.4, 'cycling')).toBe('24.3 ft');
    component.unitSettings = null;
    expect(component['buildTrainingContextMetricViews']([{
      context: 'strength', profile: 'strength', activityCount: 2,
      metrics: [{ metric: 'elapsed-time', value: 7_200, sourceActivityCount: 2 }],
    }], [], 'strength', true)).toEqual([expect.objectContaining({
      context: 'strength',
      metrics: [expect.objectContaining({ metric: 'elapsed-time', currentText: '02h 00m' })],
    })]);

    const durabilityContext = {
      contextKey: 'pool:25:freestyle', scope: 'pool-swimming', outputSource: 'pool-length-speed',
      outputUnit: 'm/s', poolLengthMeters: 25, stroke: 'freestyle',
    };

    const durabilitySummary = {
      context: durabilityContext,
      sampleCount: 3,
      medianDurationSeconds: 3_600,
      medianCoverageRatio: 0.9,
      medianDecouplingPercent: null,
      medianOutputRetentionPercent: null,
      medianHeartRateDriftBpm: null,
      medianPaceRetentionPercent: 98,
      medianSwolfChange: 1,
    };

    const durabilityRows = (component as any).buildTrainingBuildMetricRows({
      current: swimWindow,
      benchmark: swimWindow,
      durabilityComparisons: [{
        context: durabilityContext,
        current: durabilitySummary,
        benchmark: { ...durabilitySummary, sampleCount: 4, medianPaceRetentionPercent: 96, medianSwolfChange: 2 },
        isComparable: true,
      }],
    }, 'swimming');

    expect(durabilityRows).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: '25 m freestyle evidence', currentText: '3 workouts', benchmarkText: '4 workouts' }),
      expect.objectContaining({ label: '25 m freestyle pace retained', deltaText: '+2%', deltaTone: 'positive' }),
      expect.objectContaining({ label: '25 m freestyle SWOLF change', deltaText: '−1', deltaTone: 'positive' }),
    ]));

    const aerobicContext = {
      contextKey: 'running:power', scope: 'running', outputSource: 'power',
      outputUnit: 'W', poolLengthMeters: null, stroke: null,
    };

    const aerobicSummary = {
      ...durabilitySummary,
      context: aerobicContext,
      medianDecouplingPercent: -5,
      medianOutputRetentionPercent: 95,
      medianHeartRateDriftBpm: -5,
      medianPaceRetentionPercent: null,
      medianSwolfChange: null,
    };

    const aerobicRows = (component as any).buildTrainingBuildMetricRows({
      current: swimWindow,
      benchmark: swimWindow,
      durabilityComparisons: [{
        context: aerobicContext,
        current: aerobicSummary,
        benchmark: { ...aerobicSummary, medianDecouplingPercent: 1, medianHeartRateDriftBpm: 1 },
        isComparable: true,
      }],
    }, 'running');

    expect(aerobicRows).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: 'Power decoupling', deltaText: '−6%', deltaTone: 'negative' }),
      expect.objectContaining({ label: 'Power HR drift', deltaText: '−6 bpm', deltaTone: 'negative' }),
    ]));

    const slowerSwimRows = (component as any).buildTrainingBuildMetricRows({
      current: { ...swimWindow, poolAveragePaceSecondsPer100m: 105 },
      benchmark: { ...swimWindow, poolAveragePaceSecondsPer100m: 100 },
    }, 'swimming');

    expect(slowerSwimRows).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: 'Pool pace', deltaText: '0:05 /100m slower', deltaTone: 'negative' }),
    ]));

    const rangeFormatter = getDateTimeFormatter(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    });

    expect(component['formatTrainingBuildRange'](Date.UTC(2026, 0, 1), Date.UTC(2026, 0, 2)))
      .toBe(`${rangeFormatter.format(new Date(Date.UTC(2026, 0, 1)))} – ${rangeFormatter.format(new Date(Date.UTC(2026, 0, 2)))}`);
  });

  it('presents canonical stair climbing ascent under metric and miles settings with its recorded-zone policy', () => {
    const component = new TrainingWorkspaceComponent(
      {} as any, {} as any, {} as any,
      { appTheme: () => AppThemes.Normal } as any,
      { open: vi.fn() } as any, { markForCheck: vi.fn() } as any,
    );

    const contexts = [{ context: 'stair-climbing', profile: 'general', activityCount: 1, metrics: [
      { metric: 'elapsed-time', value: 1_800, sourceActivityCount: 1 },
      { metric: 'ascent', value: 120, sourceActivityCount: 1 },
    ] }];

    expect((component as any).areObservedTrainingContextsVolumeOnly(contexts, 'intensityPolicy')).toBe(false);
    expect((component as any).buildTrainingContextMetricViews(contexts, [], 'fitness-gym', true)).toEqual([
      expect.objectContaining({ context: 'stair-climbing', label: 'Stair Climbing', metrics: [
        expect.objectContaining({ metric: 'elapsed-time', currentText: '30m', referenceText: '--' }),
        expect.objectContaining({ metric: 'ascent', currentText: '120 m', referenceText: '--' }),
      ] }),
    ]);
    component.unitSettings = normalizeUserUnitSettings({ distanceUnits: DistanceUnits.Miles });
    expect((component as any).buildTrainingContextMetricViews(contexts, [], 'fitness-gym', true)[0].metrics[1].currentText)
      .toBe('120 m');
    expect((component as any).buildTrainingContextMetricViews([{ ...contexts[0], metrics: [contexts[0].metrics[0]] }], [], 'fitness-gym', true))
      .toEqual([expect.objectContaining({ label: 'Stair Climbing', metrics: [
        expect.objectContaining({ metric: 'elapsed-time', currentText: '30m' }),
      ] })]);
    expect((component as any).buildTrainingContextMetricViews([{ ...contexts[0], metrics: [] }], [], 'fitness-gym', true))
      .toEqual([]);
  });

  it('presents both approved 50-sport context batches with separate canonical labels, durations and unit-aware recorded metrics', () => {
    const component = new TrainingWorkspaceComponent({} as any, {} as any, {} as any,
      { appTheme: () => AppThemes.Normal } as any, { open: vi.fn() } as any, { markForCheck: vi.fn() } as any);

    const expected = [
      { sport: 'walking-hiking', name: 'Snowshoeing', context: 'snowshoeing', profile: 'vertical-endurance', zones: true },
      { sport: 'climbing-mountaineering', name: 'Bouldering', context: 'bouldering', profile: 'general', zones: false },
      { sport: 'climbing-mountaineering', name: 'Climbing', context: 'climbing', profile: 'general', zones: false },
      { sport: 'climbing-mountaineering', name: 'Rock Climbing', context: 'rock-climbing', profile: 'general', zones: false },
      { sport: 'climbing-mountaineering', name: 'Indoor Climbing', context: 'indoor-climbing', profile: 'general', zones: false },
      { sport: 'climbing-mountaineering', name: 'Via Ferrata', context: 'via-ferrata', profile: 'general', zones: false },
      { sport: 'climbing-mountaineering', name: 'Mountaineering', context: 'mountaineering', profile: 'vertical-endurance', zones: true },
      { sport: 'mountain-snow', name: 'Ski Touring', context: 'ski-touring', profile: 'mixed-gravity', zones: true },
      { sport: 'mountain-snow', name: 'Ski Mountaineering', context: 'ski-mountaineering', profile: 'mixed-gravity', zones: true },
      { sport: 'mountain-snow', name: 'Backcountry Skiing', context: 'backcountry-skiing', profile: 'mixed-gravity', zones: true },
      { sport: 'mountain-snow', name: 'Backcountry Snowboarding', context: 'backcountry-snowboarding', profile: 'mixed-gravity', zones: true },
      { sport: 'mountain-snow', name: 'Splitboarding', context: 'splitboarding', profile: 'mixed-gravity', zones: true },
      { sport: 'mountain-snow', name: 'Alpine Skiing', context: 'alpine-skiing', profile: 'gravity', zones: false },
      { sport: 'mountain-snow', name: 'Snowboarding', context: 'snowboarding', profile: 'gravity', zones: false },
      { sport: 'mountain-snow', name: 'Telemark Skiing', context: 'telemark-skiing', profile: 'gravity', zones: false },
      { sport: 'skating', name: 'Inline Skating', context: 'inline-skating', profile: 'endurance', zones: true },
      { sport: 'skating', name: 'Skating', context: 'skating', profile: 'general', zones: false },
      { sport: 'skating', name: 'Ice Skating', context: 'ice-skating', profile: 'general', zones: false },
      { sport: 'skating', name: 'Skateboarding', context: 'skateboarding', profile: 'general', zones: false },
      { sport: 'combat-martial-arts', name: 'Boxing', context: 'boxing', profile: 'general', zones: false },
      { sport: 'combat-martial-arts', name: 'Combat', context: 'combat', profile: 'general', zones: false },
      { sport: 'combat-martial-arts', name: 'Judo', context: 'judo', profile: 'general', zones: false },
      { sport: 'combat-martial-arts', name: 'Kickboxing', context: 'kickboxing', profile: 'general', zones: false },
      { sport: 'combat-martial-arts', name: 'Mixed Martial Arts', context: 'mixed-martial-arts', profile: 'general', zones: false },
      { sport: 'combat-martial-arts', name: 'Taekwondo', context: 'taekwondo', profile: 'general', zones: false },
      { sport: 'dance', name: 'Ballet Dancing', context: 'ballet-dancing', profile: 'general', zones: false },
      { sport: 'dance', name: 'Ballroom Dancing', context: 'ballroom-dancing', profile: 'general', zones: false },
      { sport: 'dance', name: 'Dancing', context: 'dancing', profile: 'general', zones: false },
      { sport: 'dance', name: 'Jazz Dancing', context: 'jazz-dancing', profile: 'general', zones: false },
      { sport: 'dance', name: 'Latin Dancing', context: 'latin-dancing', profile: 'general', zones: false },
      { sport: 'dance', name: 'Modern Dancing', context: 'modern-dancing', profile: 'general', zones: false },
      { sport: 'dance', name: 'Show Dancing', context: 'show-dancing', profile: 'general', zones: false },
      { sport: 'dance', name: 'Street Dancing', context: 'street-dancing', profile: 'general', zones: false },
      { sport: 'team-sports', name: 'Basketball', context: 'basketball', profile: 'general', zones: false },
      { sport: 'team-sports', name: 'Wheelchair Basketball', context: 'wheelchair-basketball', profile: 'general', zones: false },
      { sport: 'team-sports', name: 'Football', context: 'football', profile: 'general', zones: false },
      { sport: 'team-sports', name: 'Soccer', context: 'soccer', profile: 'general', zones: false },
      { sport: 'team-sports', name: 'Volleyball', context: 'volleyball', profile: 'general', zones: false },
      { sport: 'team-sports', name: 'Beach Volleyball', context: 'beach-volleyball', profile: 'general', zones: false },
      { sport: 'racket-sports', name: 'Badminton', context: 'badminton', profile: 'general', zones: false },
      { sport: 'racket-sports', name: 'Beach Tennis', context: 'beach-tennis', profile: 'general', zones: false },
      { sport: 'racket-sports', name: 'Padel', context: 'padel', profile: 'general', zones: false },
      { sport: 'racket-sports', name: 'Pickleball', context: 'pickleball', profile: 'general', zones: false },
      { sport: 'racket-sports', name: 'Platform Tennis', context: 'platform-tennis', profile: 'general', zones: false },
      { sport: 'racket-sports', name: 'Racket Sport', context: 'racket-sport', profile: 'general', zones: false },
      { sport: 'racket-sports', name: 'Racquet Ball', context: 'racquet-ball', profile: 'general', zones: false },
      { sport: 'racket-sports', name: 'Squash', context: 'squash', profile: 'general', zones: false },
      { sport: 'racket-sports', name: 'Table Tennis', context: 'table-tennis', profile: 'general', zones: false },
      { sport: 'racket-sports', name: 'Tennis', context: 'tennis', profile: 'general', zones: false },
      { sport: 'racket-sports', name: 'Wheelchair Tennis', context: 'wheelchair-tennis', profile: 'general', zones: false },
      ...APPROVED_WATER_TEAM_SPORT_CASES,
      ...APPROVED_REMAINING_SPORT_CASES,

    ];

    for (const item of expected) {
      expect((component as any).formatTrainingProfileMetric('elapsed-time', 0, item.sport)).toBe('0s');

      const contexts = [{ context: item.context, profile: item.profile, activityCount: 1,
        metrics: [{ metric: 'elapsed-time', value: 1_800, sourceActivityCount: 1 }] }];

      const zeroContexts = [{ ...contexts[0], metrics: [{ metric: 'elapsed-time', value: 0, sourceActivityCount: 1 }] }];
      expect((component as any).buildTrainingContextMetricViews(zeroContexts, [], item.sport, true)[0]?.metrics)
        .toContainEqual(expect.objectContaining({ metric: 'elapsed-time', currentText: '0s', referenceText: '--' }));
      expect((component as any).buildTrainingBuildContextMetricRows({ contexts: zeroContexts }, { contexts: [] }, item.sport))
        .toContainEqual(expect.objectContaining({ label: `${item.name} · Elapsed time`, currentText: '0s', benchmarkText: '--' }));
      expect((component as any).areObservedTrainingContextsVolumeOnly(contexts, 'intensityPolicy')).toBe(!item.zones);
      expect((component as any).buildTrainingBuildContextMetricRows({ contexts }, { contexts: [] }, item.sport))
        .toContainEqual(expect.objectContaining({ label: `${item.name} · Elapsed time`, currentText: '30m', benchmarkText: '--' }));
      expect((component as any).buildTrainingBuildContextMetricRows({ contexts: [] }, { contexts }, item.sport))
        .toContainEqual(expect.objectContaining({ label: `${item.name} · Elapsed time`, currentText: '--', benchmarkText: '30m' }));
      expect((component as any).buildTrainingContextMetricViews(contexts, [], item.sport, true)).toEqual([
        expect.objectContaining({ context: item.context, label: item.name, metrics: [
          expect.objectContaining({ metric: 'elapsed-time', currentText: '30m', referenceText: '--' }),
        ] }),
      ]);
    }

    const contexts = [{ context: 'snowshoeing', profile: 'vertical-endurance', activityCount: 1, metrics: [
      { metric: 'distance', value: 1_609.344, sourceActivityCount: 1 },
      { metric: 'ascent', value: 120, sourceActivityCount: 1 },
    ] }];

    const metricRows = (component as any).buildTrainingContextMetricViews(contexts, [], 'walking-hiking', true)[0].metrics;
    expect(metricRows.find(row => row.metric === 'distance').currentText).toBe('1.61 Km');
    component.unitSettings = normalizeUserUnitSettings({ distanceUnits: DistanceUnits.Miles });
    const milesRows = (component as any).buildTrainingContextMetricViews(contexts, [], 'walking-hiking', true)[0].metrics;
    expect(milesRows.find(row => row.metric === 'distance').currentText).toBe('1.00 mi');
    expect(milesRows.find(row => row.metric === 'ascent').currentText).toBe('120 m');
    expect(component['formatTrainingProfileMetric']('elapsed-time', 0, 'dance')).toBe('0s');
    expect(component['formatTrainingProfileMetric']('descent-time', 0, 'mountain-snow')).toBe('0s');
    expect(component['formatTrainingProfileMetric']('elapsed-time', undefined, 'dance')).toBe('--');
    expect(component['formatTrainingProfileMetricDelta']('elapsed-time', 120, 0, 'dance')).toBe('+02m');
    expect(component['formatTrainingProfileMetric']('elapsed-time', 90_000, 'dance')).toBe('1d 01h 00m');
  });

  it('keeps build sleep comparison compact until details are requested', async () => {
    const derivedState$ = new Subject<DashboardDerivedMetricsState>();
    const derivedMetrics = { watch: vi.fn(() => derivedState$), ensureForDashboard: vi.fn() };
    const eventId = 'event-1';
    const selection = { mode: 'event' as const, durationWeeks: 12 as const, eventId };

    await configureFixtureTestingModule({
      imports: [TrainingMetricTextComponent, TrainingBuildMetricsComponent, TrainingMixDetailsComponent],
      declarations: [TrainingWorkspaceComponent],
      providers: [
        { provide: AppAuthService, useValue: { user$: of({
          uid: 'user-1',
          settings: {
            appSettings: { trainingWorkspace: { preferredDestination: 'cycling' } },
            trainingSettings: { visibleDisciplines: ['cycling'], buildBenchmarks: { cycling: selection } },
          },
        }) } },
        { provide: DashboardDerivedMetricsService, useValue: derivedMetrics },
        { provide: AppSleepService, useValue: createSleepService() },
        { provide: AppThemeService, useValue: { appTheme: () => AppThemes.Normal } },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();

    const fixture = TestBed.createComponent(TrainingWorkspaceComponent);
    fixture.detectChanges();
    derivedState$.next({
      ...createDashboardDerivedMetricsMissingState(),
      trainingBuildComparisonStatus: 'ready',
      trainingBuildComparison: {
        asOfDayMs: Date.UTC(2026, 6, 15),
        recovery: null,
        disciplines: [{
          discipline: 'cycling', status: 'ready',
          selection: {
            ...selection,
            selectionKey: `event:12:${eventId}`,
            windowStartDayMs: Date.UTC(2026, 0, 1), windowEndDayMs: Date.UTC(2026, 2, 25), label: 'New Event',
          },
          current: null, benchmark: null, suggestedRaces: [], suggestedEvents: [],
          recovery: {
            sameProvider: true, isComparable: true,
            current: {
              periodDays: 84, windowStartDayMs: 1, windowEndDayMs: 2, provider: 'GarminAPI',
              recordedNightCount: 78, expectedNightCount: 84, coverage: 'sufficient',
              averageSleepSeconds: 31_200, typicalLocalStartMinutes: 1_380, typicalLocalEndMinutes: 420, bedtimeVariationMinutes: 36,
              medianOvernightHrvMs: 33, overnightHrvNightCount: 78,
            },
            reference: {
              periodDays: 84, windowStartDayMs: 1, windowEndDayMs: 2, provider: 'GarminAPI',
              recordedNightCount: 78, expectedNightCount: 84, coverage: 'sufficient',
              averageSleepSeconds: 32_400, typicalLocalStartMinutes: 1_365, typicalLocalEndMinutes: 405, bedtimeVariationMinutes: 35,
              medianOvernightHrvMs: 30, overnightHrvNightCount: 78,
            },
          },
        }],
      },
    } as any);
    fixture.detectChanges();

    const element = requireTestElement(fixture.nativeElement, HTMLElement);
    const benchmarkAction = element.querySelector('.training-build-benchmark-action');
    expect(benchmarkAction?.getAttribute('aria-label')).toBe('Change Cycling benchmark');
    expect(benchmarkAction?.querySelector('.training-build-benchmark-action-label')?.textContent?.trim())
      .toBe('Change');
    expect(element.textContent).toContain('Selected reference event');
    expect(element.textContent).toContain('12-week build before this event');
    expect(element.textContent).toContain('Used as the comparison reference; event day is excluded.');
    const toggle = element.querySelector<HTMLButtonElement>('.training-build-recovery-toggle');
    expect(element.textContent).toContain('Sleep 20m shorter per night · Overnight HRV +3 ms');
    expect(element.querySelectorAll('.training-build-card .training-build-delta').length).toBeGreaterThan(0);
    expect(element.querySelector('.training-build-card .training-comparison-delta')).toBeNull();
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');
    const details = element.querySelector<HTMLElement>('.training-build-recovery-details');
    expect(details?.hidden).toBe(true);

    toggle?.click();
    fixture.detectChanges();

    expect(toggle?.getAttribute('aria-expanded')).toBe('true');
    expect(details?.hidden).toBe(false);
    expect(details?.textContent).toContain('8h 40m');
    expect(details?.textContent).toContain('Garmin');
  });

  it('updates an open benchmark dialog when event suggestions arrive', () => {
    const component = new TrainingWorkspaceComponent(
      {} as any,
      {} as any,
      {} as any,
      { appTheme: () => AppThemes.Normal } as any,
      { open: vi.fn() } as any,
      { markForCheck: vi.fn() } as any,
    );

    const updateEventSuggestions = vi.fn();

    const suggestedEvent = {
      eventId: 'event-1',
      startDayMs: Date.UTC(2025, 7, 20),
      label: 'New event',
      distanceMeters: 80_000,
      durationSeconds: 10_800,
      trainingStressScore: 220,
    };

    component.derivedState = {
      ...createDashboardDerivedMetricsMissingState(),
      trainingBuildComparisonStatus: 'ready',
      trainingBuildComparison: {
        asOfDayMs: Date.UTC(2026, 0, 2),
        disciplines: [
          {
            discipline: 'running', status: 'not-configured', selection: null, current: null, benchmark: null,
            suggestedRaces: [], suggestedEvents: [],
          },
          {
            discipline: 'cycling', status: 'not-configured', selection: null, current: null, benchmark: null,
            suggestedRaces: [], suggestedEvents: [suggestedEvent],
          },
        ],
      },
    } as any;
    component.selectedTrainingDestination = 'cycling';
    component['refreshTrainingSportVisibility']();
    (component as any).trainingBuildBenchmarkDialogRef = { componentInstance: { updateEventSuggestions } };
    component['trainingBuildBenchmarkDialogDiscipline'] = 'cycling';

    component['refreshTrainingBuildCards']();

    expect(updateEventSuggestions).toHaveBeenCalledWith({
      asOfDayMs: Date.UTC(2026, 0, 2),
      suggestedRaces: [],
      suggestedEvents: [suggestedEvent],
      state: 'ready',
    });
  });

  it('uses the selected event date when a saved benchmark has only a generic name', () => {
    const component = new TrainingWorkspaceComponent(
      {} as any,
      {} as any,
      {} as any,
      { appTheme: () => AppThemes.Normal } as any,
      { open: vi.fn() } as any,
      { markForCheck: vi.fn() } as any,
    );

    const genericEvent = {
      selection: {
        mode: 'event',
        eventId: 'event-1',
        label: 'New Event',
        windowStartDayMs: Date.UTC(2026, 0, 17),
        windowEndDayMs: Date.UTC(2026, 2, 13),
      },
    };

    expect((component as any).formatTrainingBuildReference(genericEvent))
      .toMatch(/^Event on (Mar 14, 2026|14 Mar 2026)$/);
    expect((component as any).formatTrainingBuildReference({
      selection: { ...genericEvent.selection, label: 'Gran Fondo' },
    })).toBe('Gran Fondo');
  });

  it('keeps derived metric listeners active after the initial user change', async () => {
    const derivedState$ = new Subject<DashboardDerivedMetricsState>();
    const user$ = new BehaviorSubject({ uid: 'user-1' });
    const derivedMetrics = { watch: vi.fn(() => derivedState$), ensureForDashboard: vi.fn() };
    const haptics = { selection: vi.fn() };

    await configureFixtureTestingModule({
      imports: [TrainingMetricTextComponent, TrainingBuildMetricsComponent, TrainingMixDetailsComponent],
      declarations: [TrainingWorkspaceComponent],
      providers: [
        { provide: AppAuthService, useValue: { user$ } },
        { provide: DashboardDerivedMetricsService, useValue: derivedMetrics },
        { provide: AppHapticsService, useValue: haptics },
        { provide: AppSleepService, useValue: createSleepService() },
        { provide: AppThemeService, useValue: { appTheme: () => AppThemes.Normal } },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();

    const fixture = TestBed.createComponent(TrainingWorkspaceComponent);
    fixture.detectChanges();
    derivedState$.next({
      ...createDashboardDerivedMetricsMissingState(),
      formNow: { latestDayMs: null, value: 8.5, trend8Weeks: [] },
      formStatus: 'ready', recoveryNowStatus: 'ready', acwrStatus: 'ready', rampRateStatus: 'ready',
      monotonyStrainStatus: 'ready', formNowStatus: 'ready', formPlus7dStatus: 'ready',
      easyPercentStatus: 'ready', hardPercentStatus: 'ready', efficiencyDelta4wStatus: 'ready',
      freshnessForecastStatus: 'ready', intensityDistributionStatus: 'ready', efficiencyTrendStatus: 'ready',
      trainingSummaryStatus: 'stale',
      trainingSummary: {
        asOfDayMs: 0,
        currentWindowDays: 28,
        baselineWindowDays: 84,
        disciplines: [],
      },
    });

    fixture.detectChanges();
    expect(fixture.componentInstance.derivedState.formNow?.value).toBe(8.5);
    expect(fixture.componentInstance.trainingComparisonState).toBe('updating');
    const routeStatus = optionalTestElement(fixture.nativeElement.querySelector('.training-derived-metrics-status'), HTMLElement);
    const pageHeader = routeStatus?.closest('.training-page-header');
    const firstSection = fixture.nativeElement.querySelector('.training-section');
    expect(routeStatus?.textContent).toContain('Refreshing derived metrics');
    expect(routeStatus?.textContent).toContain('Available last completed values');
    const statusToggle = requireTestElement(fixture.nativeElement.querySelector('.training-update-toggle'), HTMLButtonElement);
    const statusDetails = requireTestElement(fixture.nativeElement.querySelector('#training-update-details'), HTMLElement);
    expect(statusToggle.getAttribute('aria-expanded')).toBe('false');
    expect(statusToggle.getAttribute('aria-controls')).toBe(statusDetails.id);
    expect(statusToggle.querySelector('mat-icon')?.classList).toContain('training-update-spinning');
    expect(statusDetails.hidden).toBe(true);
    expect(haptics.selection).not.toHaveBeenCalled();
    statusToggle.click();
    fixture.detectChanges();
    expect(statusToggle.getAttribute('aria-expanded')).toBe('true');
    expect(statusDetails.hidden).toBe(false);
    expect(statusDetails.textContent).toContain('Available last completed values');
    expect(haptics.selection).toHaveBeenCalledOnce();
    statusToggle.click();
    fixture.detectChanges();
    expect(statusDetails.hidden).toBe(true);
    expect(haptics.selection).toHaveBeenCalledTimes(2);
    expect(pageHeader?.nextElementSibling).toBe(statusDetails);
    expect(statusDetails.nextElementSibling?.classList).toContain('training-destination-navigation');
    const sicknessContext = statusDetails.nextElementSibling?.nextElementSibling;
    expect(sicknessContext?.tagName.toLowerCase()).toBe('app-active-sickness-note');
    const restContext = sicknessContext?.nextElementSibling;
    expect(restContext?.tagName.toLowerCase()).toBe('app-current-plan-rest-day');
    expect(restContext?.nextElementSibling).toBe(firstSection);
    expect(fixture.nativeElement.textContent).toContain('Updating your training comparison');

    derivedState$.next({
      ...createDashboardDerivedMetricsMissingState(),
      trainingSummaryStatus: 'failed',
      trainingSummary: {
        asOfDayMs: 0,
        currentWindowDays: 28,
        baselineWindowDays: 84,
        disciplines: [],
      },
    });
    fixture.detectChanges();
    const retryButton = requireTestElement(fixture.nativeElement.querySelector('.training-derived-metrics-retry'), HTMLButtonElement);
    expect(fixture.nativeElement.querySelector('.training-derived-metrics-status')?.textContent)
      .toContain('Derived metrics update failed');
    expect(statusToggle.querySelector('mat-icon')?.classList).not.toContain('training-update-spinning');
    expect(retryButton.getAttribute('aria-label')).toBe('Retry derived metrics update');
    expect(retryButton.parentElement?.classList).toContain('training-page-actions');
    expect(retryButton.parentElement?.querySelectorAll('button')).toHaveLength(1);
    expect(retryButton.parentElement?.querySelector('.training-plans-action')).toBeNull();
    retryButton.click();
    expect(derivedMetrics.ensureForDashboard).toHaveBeenLastCalledWith(
      { uid: 'user-1' },
      expect.objectContaining({ trainingSummaryStatus: 'failed' }),
      { force: true, metricKinds: TRAINING_WORKSPACE_DERIVED_METRIC_KINDS },
    );
    statusToggle.click();
    fixture.detectChanges();
    derivedState$.next(createRouteReadyDerivedState());
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.training-update-toggle')).toBeNull();
    expect(fixture.nativeElement.querySelector('.training-page-actions')).toBeNull();
    expect(fixture.componentInstance.derivedMetricsStatusExpanded()).toBe(false);
    expect(haptics.selection).toHaveBeenCalledTimes(3);
    fixture.componentInstance.toggleDerivedMetricsStatusDetails();
    expect(haptics.selection).toHaveBeenCalledTimes(3);
    derivedState$.next(createRouteReadyDerivedState({ trainingSummaryStatus: 'processing' }));
    fixture.detectChanges();
    expect(requireTestElement(fixture.nativeElement.querySelector('#training-update-details'), HTMLElement).hidden).toBe(true);
    requireTestElement(fixture.nativeElement.querySelector('.training-update-toggle'), HTMLButtonElement).click();
    user$.next({ uid: 'user-2' });
    fixture.detectChanges();
    expect(fixture.componentInstance.derivedMetricsStatusExpanded()).toBe(false);
    expect(haptics.selection).toHaveBeenCalledTimes(4);
  });

  it('ignores the optional recovery status unless an active estimate is visible', () => {
    const nowMs = Date.UTC(2026, 6, 18, 12);
    vi.useFakeTimers();
    vi.setSystemTime(new Date(nowMs));

    const component = new TrainingWorkspaceComponent(
      {} as any,
      {} as any,
      {} as any,
      { appTheme: () => AppThemes.Normal } as any,
      { open: vi.fn() } as any,
      { markForCheck: vi.fn() } as any,
    );

    component.derivedState = createRouteReadyDerivedState({ recoveryNowStatus: 'failed' });

    component['refreshTrainingRecoveryEstimate']();
    component['refreshDerivedMetricsRouteStatus']();
    expect(component.derivedMetricsRouteStatus).toBeNull();

    component.derivedState = createRouteReadyDerivedState({
      recoveryNowStatus: 'failed',
      recoveryNow: { totalSeconds: 3_600, endTimeMs: nowMs },
    });
    component['refreshTrainingRecoveryEstimate']();
    component['refreshDerivedMetricsRouteStatus']();
    expect(component.derivedMetricsRouteStatus?.type).toBe('warning');
  });

  it('includes the visible sleep-history snapshot in the overview route status', () => {
    const component = new TrainingWorkspaceComponent(
      {} as any,
      {} as any,
      {} as any,
      { appTheme: () => AppThemes.Normal } as any,
      { open: vi.fn() } as any,
      { markForCheck: vi.fn() } as any,
    );

    component.derivedState = createRouteReadyDerivedState({
      trainingBuildComparisonStatus: 'failed',
    });

    component['refreshDerivedMetricsRouteStatus']();

    expect(component.derivedMetricsRouteStatus?.type).toBe('warning');
  });

  it('ignores durability failures unless a visible sport supports durability', () => {
    const component = new TrainingWorkspaceComponent(
      {} as any,
      {} as any,
      {} as any,
      { appTheme: () => AppThemes.Normal } as any,
      { open: vi.fn() } as any,
      { markForCheck: vi.fn() } as any,
    );

    component.derivedState = createRouteReadyDerivedState({ trainingDurabilityStatus: 'failed' });
    component.isOverviewDestination = false;
    component.isSportDestination = true;
    component.visibleTrainingCapabilities = new Set(['best-build']);

    component['refreshDerivedMetricsRouteStatus']();
    expect(component.derivedMetricsRouteStatus).toBeNull();

    component.visibleTrainingCapabilities = new Set(['best-build', 'durability']);
    component['refreshDerivedMetricsRouteStatus']();
    expect(component.derivedMetricsRouteStatus?.type).toBe('warning');
  });

  it('ignores Best Build failures for volume-only sport groups', () => {
    const component = new TrainingWorkspaceComponent(
      {} as any,
      {} as any,
      {} as any,
      { appTheme: () => AppThemes.Normal } as any,
      { open: vi.fn() } as any,
      { markForCheck: vi.fn() } as any,
    );

    component.derivedState = createRouteReadyDerivedState({ trainingBuildComparisonStatus: 'failed' });
    component.isOverviewDestination = false;
    component.isSportDestination = true;
    component.visibleTrainingCapabilities = new Set(['training-mix']);

    component['refreshDerivedMetricsRouteStatus']();
    expect(component.derivedMetricsRouteStatus).toBeNull();

    component.visibleTrainingCapabilities = new Set(['training-mix', 'best-build']);
    component['refreshDerivedMetricsRouteStatus']();
    expect(component.derivedMetricsRouteStatus?.type).toBe('warning');
  });

  it('ignores compact fallback failures when the rendered Form and forecast series supply those values', () => {
    const nowMs = Date.UTC(2026, 6, 18);
    vi.useFakeTimers();
    vi.setSystemTime(new Date(nowMs));

    const component = new TrainingWorkspaceComponent(
      {} as any,
      {} as any,
      {} as any,
      { appTheme: () => AppThemes.Normal } as any,
      { open: vi.fn() } as any,
      { markForCheck: vi.fn() } as any,
    );

    const formPoints = [
      {
        time: nowMs - (7 * 24 * 60 * 60 * 1000),
        trainingStressScore: 40,
        ctl: 100,
        atl: 98,
        formSameDay: 2,
        formPriorDay: 1,
      },
      {
        time: nowMs,
        trainingStressScore: 60,
        ctl: 102,
        atl: 98,
        formSameDay: 4,
        formPriorDay: 3,
      },
    ];

    const freshnessForecast = {
      generatedAtMs: nowMs,
      points: [{
        dayMs: nowMs + (7 * 24 * 60 * 60 * 1000),
        trainingStressScore: 0,
        ctl: 90,
        atl: 70,
        formSameDay: 20,
        formPriorDay: 19,
        isForecast: true,
      }],
    };

    component.derivedState = createRouteReadyDerivedState({
      formPoints,
      freshnessForecast,
      formNowStatus: 'failed',
      rampRateStatus: 'failed',
      formPlus7dStatus: 'failed',
    });

    component['refreshDerivedMetricsRouteStatus']();
    expect(component.derivedMetricsRouteStatus).toBeNull();

    component.derivedState = { ...component.derivedState, formPoints: null };
    component['refreshDerivedMetricsRouteStatus']();
    expect(component.derivedMetricsRouteStatus?.type).toBe('warning');

    component.derivedState = { ...component.derivedState, formPoints, freshnessForecast: null };
    component['refreshDerivedMetricsRouteStatus']();
    expect(component.derivedMetricsRouteStatus?.type).toBe('warning');
  });
});
