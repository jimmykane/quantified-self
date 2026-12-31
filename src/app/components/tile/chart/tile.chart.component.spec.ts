import type { TimelineNoteChartContext } from '../../../helpers/timeline-notes-chart.helper';
import { resolveDashboardChartInfoTooltip } from '../../../helpers/dashboard-chart-info.helper';
import { normalizeUserUnitSettings } from '@shared/unit-aware-display';
import { Component, EventEmitter, Input, NO_ERRORS_SCHEMA, Output, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  ChartDataCategoryTypes,
  ChartDataValueTypes,
  ChartTypes,
  ActivityTypes,
  TimeIntervals
} from '@sports-alliance/sports-lib';
import { describe, expect, it, beforeEach } from 'vitest';
import { TileChartComponent } from './tile.chart.component';
import type { DashboardRecoveryNowContext } from '../../../helpers/dashboard-recovery-now.helper';
import {
  DASHBOARD_ACWR_KPI_CHART_TYPE,
  DASHBOARD_ACTIVITY_CALENDAR_CHART_TYPE,
  DASHBOARD_EASY_PERCENT_KPI_CHART_TYPE,
  DASHBOARD_EFFICIENCY_DELTA_4W_KPI_CHART_TYPE,
  DASHBOARD_EFFICIENCY_TREND_CHART_TYPE,
  DASHBOARD_FATIGUE_ATL_KPI_CHART_TYPE,
  DASHBOARD_FATIGUE_TREND_KPI_CHART_TYPE,
  DASHBOARD_FITNESS_CTL_KPI_CHART_TYPE,
  DASHBOARD_FITNESS_TREND_KPI_CHART_TYPE,
  DASHBOARD_FRESHNESS_FORECAST_CHART_TYPE,
  DASHBOARD_FORM_CHART_TYPE,
  DASHBOARD_FORM_NOW_KPI_CHART_TYPE,
  DASHBOARD_FORM_PLUS_7D_KPI_CHART_TYPE,
  DASHBOARD_HARD_PERCENT_KPI_CHART_TYPE,
  DASHBOARD_INTENSITY_DISTRIBUTION_CHART_TYPE,
  DASHBOARD_LOAD_STATUS_KPI_CHART_TYPE,
  DASHBOARD_MONOTONY_STRAIN_KPI_CHART_TYPE,
  DASHBOARD_POWER_CURVE_CHART_TYPE,
  DASHBOARD_RAMP_RATE_KPI_CHART_TYPE,
  DASHBOARD_RECOVERY_DEBT_KPI_CHART_TYPE,
  DASHBOARD_RECOVERY_NOW_CHART_TYPE,
  DASHBOARD_SLEEP_TREND_CHART_TYPE,
  DASHBOARD_HRV_TREND_CHART_TYPE,
  DASHBOARD_TRAINING_BALANCE_KPI_CHART_TYPE,
} from '../../../helpers/dashboard-special-chart-types';
import { DASHBOARD_ECHARTS_MOBILE_TAP_FEEDBACK_OPTIONS } from '../../../helpers/echarts-tooltip-interaction.helper';
import { requireTestElement } from '../../../test-support/dom-elements';

@Component({
  selector: 'app-columns-chart',
  template: '',
  standalone: false
})
class MockColumnsChartComponent {
  @Input() isLoading = false;
  @Input() data: any;
  @Input() darkTheme = false;
  @Input() type: 'columns' | 'pyramids' = 'columns';
  @Input() vertical = true;
  @Input() chartDataType?: string;
  @Input() chartDataValueType?: ChartDataValueTypes;
  @Input() chartDataCategoryType?: ChartDataCategoryTypes;
  @Input() chartDataTimeInterval?: TimeIntervals;
  @Input() recoveryNow?: DashboardRecoveryNowContext | null;
  @Input() mobileTapFeedbackOptions?: unknown;
}

@Component({
  selector: 'app-tile-chart-actions',
  template: '',
  standalone: false
})
class MockTileChartActionsComponent {
  @Input() user: any;
  @Input() chartType?: any;
  @Input() order?: number;
  @Input() size: any;
  @Input() type: any;
  @Input() chartDataType?: string;
  @Input() chartDataCategoryType?: ChartDataCategoryTypes;
  @Input() chartTimeInterval?: TimeIntervals;
  @Input() chartDataValueType?: ChartDataValueTypes;
  @Input() showLayoutControls = true;
  @Input() calendarViewSaving = false;
  @Output() savingChange = new EventEmitter<boolean>();
  @Output() editTile = new EventEmitter<number>();
}

@Component({
  selector: 'app-dashboard-tile-event-filters',
  template: '',
  standalone: false
})
class MockDashboardTileEventFiltersComponent {
  @Input() eventFilters: any;
  @Input() canNavigateNewer = false;
  @Input() showActivityFilter = true;
  @Output() rangeChange = new EventEmitter<any>();
  @Output() activityTypesChange = new EventEmitter<any>();
  @Output() navigate = new EventEmitter<any>();
}

@Component({
  selector: 'app-chart-range-selector',
  template: '',
  standalone: false
})
class MockChartRangeSelectorComponent {
  @Input() options: any[] = [];
  @Input() value?: string | null;
  @Input() ariaLabel = '';
  @Input() disabled = false;
  @Output() valueChange = new EventEmitter<string>();
}

@Component({ selector: 'app-activity-calendar-tile', template: '', standalone: false })
class MockActivityCalendarTileComponent {
  @Input() user: unknown;
  @Input() timelineNotes: unknown;
  @Input() dayContextEnabled = false;
  @Input() showPeriodTotals = false;
  @Input() privateHealthEnabled = false;
  @Input() viewSaving = false;
  @Input() view: 'month' | '30d' = 'month';
  @Output() viewChange = new EventEmitter<'month' | '30d'>();
  @Output() selectedDateKeyChange = new EventEmitter<string>();
}

@Component({
  selector: 'app-xy-chart',
  template: '',
  standalone: false
})
class MockXYChartComponent {
  @Input() isLoading = false;
  @Input() data: any;
  @Input() darkTheme = false;
  @Input() chartDataType?: string;
  @Input() chartDataValueType?: ChartDataValueTypes;
  @Input() chartDataCategoryType?: ChartDataCategoryTypes;
  @Input() chartDataTimeInterval?: TimeIntervals;
  @Input() vertical = true;
  @Input() recoveryNow?: DashboardRecoveryNowContext | null;
  @Input() mobileTapFeedbackOptions?: unknown;
}

@Component({
  selector: 'app-pie-chart',
  template: '',
  standalone: false
})
class MockPieChartComponent {
  @Input() isLoading = false;
  @Input() data: any;
  @Input() darkTheme = false;
  @Input() chartDataType?: string;
  @Input() chartDataValueType?: ChartDataValueTypes;
  @Input() chartDataCategoryType?: ChartDataCategoryTypes;
  @Input() chartDataTimeInterval?: TimeIntervals;
  @Input() recoveryNow?: DashboardRecoveryNowContext | null;
  @Input() recoveryNowStatus?: string | null;
  @Input() enableRecoveryNowMode = false;
  @Input() mobileTapFeedbackOptions?: unknown;
}

@Component({
  selector: 'app-form-chart',
  template: '',
  standalone: false
})
class MockFormChartComponent {
  @Input() timelineNotes: TimelineNoteChartContext | null = null;
  @Input() isLoading = false;
  @Input() data: any;
  @Input() darkTheme = false;
  @Input() absoluteLatestPoint: any;
  @Input() formStatus?: string | null;
  @Input() infoTooltip?: string | null;
  @Input() timelineWindow?: string;
  @Input() reserveTitleActionSpace = false;
  @Input() mobileTapFeedbackOptions?: unknown;
}

@Component({
  selector: 'app-kpi-chart',
  template: '',
  standalone: false
})
class MockKpiChartComponent {
  @Input() isLoading = false;
  @Input() darkTheme = false;
  @Input() chartType: any;
  @Input() infoTooltip?: string | null;
  @Input() reserveTitleActionSpace = false;
  @Input() compactRow = false;
  @Input() mobileTapFeedbackOptions?: unknown;
  @Input() acwr: any;
  @Input() rampRate: any;
  @Input() monotonyStrain: any;
  @Input() formNow: any;
  @Input() fitnessCtl: any;
  @Input() fatigueAtl: any;
  @Input() formPlus7d: any;
  @Input() easyPercent: any;
  @Input() hardPercent: any;
  @Input() efficiencyDelta4w: any;
  @Input() freshnessForecast: any;
  @Input() intensityDistribution: any;
  @Input() acwrStatus?: string | null;
  @Input() rampRateStatus?: string | null;
  @Input() monotonyStrainStatus?: string | null;
  @Input() formNowStatus?: string | null;
  @Input() fitnessCtlStatus?: string | null;
  @Input() fatigueAtlStatus?: string | null;
  @Input() formPlus7dStatus?: string | null;
  @Input() easyPercentStatus?: string | null;
  @Input() hardPercentStatus?: string | null;
  @Input() efficiencyDelta4wStatus?: string | null;
  @Input() freshnessForecastStatus?: string | null;
  @Input() intensityDistributionStatus?: string | null;
}

@Component({
  selector: 'app-freshness-forecast-chart',
  template: '',
  standalone: false
})
class MockFreshnessForecastChartComponent {
  @Input() timelineNotes: TimelineNoteChartContext | null = null;
  @Input() isLoading = false;
  @Input() darkTheme = false;
  @Input() forecast: any;
  @Input() status?: string | null;
  @Input() infoTooltip?: string | null;
  @Input() mobileTapFeedbackOptions?: unknown;
}

@Component({
  selector: 'app-intensity-distribution-chart',
  template: '',
  standalone: false
})
class MockIntensityDistributionChartComponent {
  @Input() isLoading = false;
  @Input() darkTheme = false;
  @Input() distribution: any;
  @Input() status?: string | null;
  @Input() infoTooltip?: string | null;
  @Input() range?: string;
  @Input() reserveTitleActionSpace = false;
  @Input() mobileTapFeedbackOptions?: unknown;
}

@Component({
  selector: 'app-efficiency-trend-chart',
  template: '',
  standalone: false
})
class MockEfficiencyTrendChartComponent {
  @Input() isLoading = false;
  @Input() darkTheme = false;
  @Input() trend: any;
  @Input() status?: string | null;
  @Input() infoTooltip?: string | null;
  @Input() range?: string;
  @Input() reserveTitleActionSpace = false;
  @Input() mobileTapFeedbackOptions?: unknown;
}

@Component({
  selector: 'app-sleep-trend-chart',
  template: '',
  standalone: false
})
class MockSleepTrendChartComponent {
  @Input() timelineNotes: TimelineNoteChartContext | null = null;
  @Input() displayMode: string;
  @Input() unitSettings: unknown;
  @Input() isLoading = false;
  @Input() darkTheme = false;
  @Input() sleepTrend: any;
  @Input() sleepRange: any;
  @Input() sleepWindowLabel?: string | null;
  @Input() canNavigateOlder = false;
  @Input() canNavigateNewer = false;
  @Input() infoTooltip?: string | null;
  @Input() reserveTitleActionSpace = false;
  @Input() mobileTapFeedbackOptions?: unknown;
}

@Component({
  selector: 'app-power-curve-chart',
  template: '',
  standalone: false
})
class MockPowerCurveChartComponent {
  @Input() isLoading = false;
  @Input() darkTheme = false;
  @Input() title = '';
  @Input() powerCurve: any;
  @Input() infoTooltip?: string | null;
  @Input() reserveTitleActionSpace = false;
  @Input() mobileTapFeedbackOptions?: unknown;
}

@Component({
  selector: 'app-event-intensity-zones',
  template: '',
  standalone: false
})
class MockEventIntensityZonesComponent {
  @Input() activities: any;
  @Input() darkTheme = false;
  @Input() orientation?: 'horizontal' | 'vertical';
  @Input() showHeader = true;
  @Input() mobileTapFeedbackOptions?: unknown;
}

@Component({ selector: 'app-hrv-chart', template: '', standalone: false })
class MockHrvChartComponent {
  @Input() timelineNotes: TimelineNoteChartContext | null = null;
  @Input() infoTooltip: string;
  @Input() context: unknown;
  @Input() unitSettings: unknown;
  @Input() preferredSource: string;
  @Input() isLoading = false;
  @Input() darkTheme = false;
  @Input() reserveTitleActionSpace = false;
}

describe('TileChartComponent', () => {
  let fixture: ComponentFixture<TileChartComponent>;
  let component: TileChartComponent;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      declarations: [
        TileChartComponent,
        MockColumnsChartComponent,
        MockTileChartActionsComponent,
        MockDashboardTileEventFiltersComponent,
        MockChartRangeSelectorComponent,
        MockActivityCalendarTileComponent,
        MockXYChartComponent,
        MockPieChartComponent,
        MockFormChartComponent,
        MockKpiChartComponent,
        MockFreshnessForecastChartComponent,
        MockIntensityDistributionChartComponent,
        MockEfficiencyTrendChartComponent,
        MockSleepTrendChartComponent,
        MockHrvChartComponent,
        MockPowerCurveChartComponent,
        MockEventIntensityZonesComponent,
      ],
      schemas: [NO_ERRORS_SCHEMA]
    }).compileComponents();

    fixture = TestBed.createComponent(TileChartComponent);
    component = fixture.componentInstance;
    component.darkTheme = false;
    component.dataValueType = ChartDataValueTypes.Total;
    component.dataCategoryType = ChartDataCategoryTypes.ActivityType;
    component.dataTimeInterval = TimeIntervals.Daily;
    component.dataType = 'distance';
    component.data = [];
    component.isLoading = false;
  });

  const getColumnsComponent = (): MockColumnsChartComponent => {
    const columnsDebugElement = fixture.debugElement.query(By.directive(MockColumnsChartComponent));

    return columnsDebugElement.componentInstance as MockColumnsChartComponent;
  };

  it.each([
    [DASHBOARD_HRV_TREND_CHART_TYPE, MockHrvChartComponent],
    [DASHBOARD_FORM_CHART_TYPE, MockFormChartComponent],
    [DASHBOARD_SLEEP_TREND_CHART_TYPE, MockSleepTrendChartComponent],
    [DASHBOARD_FRESHNESS_FORECAST_CHART_TYPE, MockFreshnessForecastChartComponent],
  ])('shares live notes with %s and leaves library previews unannotated', (chartType, chartComponent) => {
    fixture.componentRef.setInput('chartType', chartType);
    fixture.detectChanges();
    const chart = () => fixture.debugElement.query(By.directive(chartComponent)).componentInstance;
    expect(chart().timelineNotes).toBeNull();
    const source = signal<TimelineNoteChartContext | null>({ notes: [], ownerUid: 'owner', select: () => {}, reportRange: () => {} });
    fixture.componentRef.setInput('timelineNotes', source);
    fixture.detectChanges();
    expect(chart().timelineNotes).toBe(source());
    source.set({ ...source()!, notes: [{ id: 'a'.repeat(64), title: 'Trip', category: 'travel', startDate: '2026-09-01', endDate: null, timeZone: 'UTC', revision: 1, createdAtMs: 1, updatedAtMs: 1 }] });
    fixture.detectChanges();
    expect(chart().timelineNotes.notes).toHaveLength(1);
    fixture.componentRef.setInput('previewMode', true);
    fixture.detectChanges();
    expect(chart().timelineNotes).toBeNull();
  });

  const getXYComponent = (): MockXYChartComponent => {
    const xyDebugElement = fixture.debugElement.query(By.directive(MockXYChartComponent));

    return xyDebugElement.componentInstance as MockXYChartComponent;
  };

  const getActionsComponent = (): MockTileChartActionsComponent => {
    const actionsDebugElement = fixture.debugElement.query(By.directive(MockTileChartActionsComponent));

    return actionsDebugElement.componentInstance as MockTileChartActionsComponent;
  };

  const getEventFiltersComponent = (): MockDashboardTileEventFiltersComponent => {
    const filtersDebugElement = fixture.debugElement.query(By.directive(MockDashboardTileEventFiltersComponent));

    return filtersDebugElement?.componentInstance as MockDashboardTileEventFiltersComponent;
  };

  const getRangeSelectorComponents = (): MockChartRangeSelectorComponent[] =>
    fixture.debugElement
      .queryAll(By.directive(MockChartRangeSelectorComponent))
      .map(debugElement => debugElement.componentInstance as MockChartRangeSelectorComponent);

  const getPieComponent = (): MockPieChartComponent => {
    const pieDebugElement = fixture.debugElement.query(By.directive(MockPieChartComponent));

    return pieDebugElement.componentInstance as MockPieChartComponent;
  };

  const getFormComponent = (): MockFormChartComponent => {
    const formDebugElement = fixture.debugElement.query(By.directive(MockFormChartComponent));

    return formDebugElement.componentInstance as MockFormChartComponent;
  };

  const getKpiComponent = (): MockKpiChartComponent => {
    const kpiDebugElement = fixture.debugElement.query(By.directive(MockKpiChartComponent));

    return kpiDebugElement.componentInstance as MockKpiChartComponent;
  };

  const getFreshnessForecastComponent = (): MockFreshnessForecastChartComponent => {
    const debugElement = fixture.debugElement.query(By.directive(MockFreshnessForecastChartComponent));

    return debugElement.componentInstance as MockFreshnessForecastChartComponent;
  };

  const getIntensityDistributionComponent = (): MockIntensityDistributionChartComponent => {
    const debugElement = fixture.debugElement.query(By.directive(MockIntensityDistributionChartComponent));

    return debugElement.componentInstance as MockIntensityDistributionChartComponent;
  };

  const getEfficiencyTrendComponent = (): MockEfficiencyTrendChartComponent => {
    const debugElement = fixture.debugElement.query(By.directive(MockEfficiencyTrendChartComponent));

    return debugElement.componentInstance as MockEfficiencyTrendChartComponent;
  };

  const getSleepTrendComponent = (): MockSleepTrendChartComponent => {
    const debugElement = fixture.debugElement.query(By.directive(MockSleepTrendChartComponent));

    return debugElement.componentInstance as MockSleepTrendChartComponent;
  };

  const getPowerCurveComponent = (): MockPowerCurveChartComponent => {
    const debugElement = fixture.debugElement.query(By.directive(MockPowerCurveChartComponent));

    return debugElement.componentInstance as MockPowerCurveChartComponent;
  };

  it('should set vertical=false for LinesHorizontal', () => {
    component.chartType = ChartTypes.LinesHorizontal;

    fixture.detectChanges();

    const xy = getXYComponent();
    expect(xy.vertical).toBe(false);
  });

  it('should set vertical=true for LinesVertical', () => {
    component.chartType = ChartTypes.LinesVertical;

    fixture.detectChanges();

    const xy = getXYComponent();
    expect(xy.vertical).toBe(true);
  });

  it('should set vertical=false for ColumnsHorizontal', () => {
    component.chartType = ChartTypes.ColumnsHorizontal;

    fixture.detectChanges();

    const columns = getColumnsComponent();
    expect(columns.type).toBe('columns');
    expect(columns.vertical).toBe(false);
  });

  it('should pass the dashboard mobile tap profile to custom chart renderers', () => {
    component.chartType = ChartTypes.ColumnsVertical;

    fixture.detectChanges();

    expect(getColumnsComponent().mobileTapFeedbackOptions).toBe(DASHBOARD_ECHARTS_MOBILE_TAP_FEEDBACK_OPTIONS);
  });

  it('should pass the dashboard mobile tap profile to intensity zones chart renderer', () => {
    component.chartType = ChartTypes.IntensityZones;

    fixture.detectChanges();

    const intensityZones = fixture.debugElement.query(By.directive(MockEventIntensityZonesComponent))
      .componentInstance as MockEventIntensityZonesComponent;

    expect(intensityZones.mobileTapFeedbackOptions).toBe(DASHBOARD_ECHARTS_MOBILE_TAP_FEEDBACK_OPTIONS);
  });

  it('should set vertical=true for ColumnsVertical', () => {
    component.chartType = ChartTypes.ColumnsVertical;

    fixture.detectChanges();

    const columns = getColumnsComponent();
    expect(columns.type).toBe('columns');
    expect(columns.vertical).toBe(true);
  });

  it('should set pyramids type and keep vertical=true for PyramidsVertical', () => {
    component.chartType = ChartTypes.PyramidsVertical;

    fixture.detectChanges();

    const columns = getColumnsComponent();
    expect(columns.type).toBe('pyramids');
    expect(columns.vertical).toBe(true);
  });

  it('should pass loading=true to line charts while tile action save is in progress', () => {
    component.chartType = ChartTypes.LinesVertical;
    component.showActions = true;
    component.isLoading = false;

    fixture.detectChanges();

    const actions = getActionsComponent();
    actions.savingChange.emit(true);
    fixture.detectChanges();

    const xy = getXYComponent();
    expect(xy.isLoading).toBe(true);
  });

  it('should pass loading=true to columns while tile action save is in progress', () => {
    component.chartType = ChartTypes.ColumnsVertical;
    component.showActions = true;
    component.isLoading = false;

    fixture.detectChanges();

    const actions = getActionsComponent();
    actions.savingChange.emit(true);
    fixture.detectChanges();

    const columns = getColumnsComponent();
    expect(columns.isLoading).toBe(true);
  });

  it('should re-emit dashboard manager edit requests from tile actions', () => {
    component.chartType = ChartTypes.ColumnsVertical;
    component.showActions = true;
    const emittedOrders: number[] = [];
    component.editTile.subscribe((order) => emittedOrders.push(order));

    fixture.detectChanges();

    const actions = getActionsComponent();
    actions.editTile.emit(4);

    expect(emittedOrders).toEqual([4]);
  });

  it('should render and re-emit event filter controls for custom chart tiles', () => {
    component.chartType = ChartTypes.ColumnsVertical;
    component.showActions = true;
    component.eventFilters = { range: '90d', activityTypes: [] };
    component.canNavigateTileEventsNewer = true;
    const ranges: string[] = [];
    const activitySelections: ActivityTypes[][] = [];
    const directions: string[] = [];
    component.eventFilterRangeChange.subscribe(range => ranges.push(range));
    component.eventFilterActivityTypesChange.subscribe(activityTypes => activitySelections.push(activityTypes));
    component.eventFilterNavigate.subscribe(direction => directions.push(direction));

    fixture.detectChanges();

    const headerControls = requireTestElement(fixture.nativeElement.querySelector('.tile-header-controls'), HTMLElement);
    expect(headerControls).toBeTruthy();
    expect(headerControls.querySelector('.tile-event-filter-controls')).toBeTruthy();
    expect(headerControls.querySelector('.actions')).toBeTruthy();

    const filters = getEventFiltersComponent();
    expect(filters.eventFilters).toEqual(component.eventFilters);
    expect(filters.canNavigateNewer).toBe(true);
    expect(filters.showActivityFilter).toBe(true);

    filters.rangeChange.emit('30d');
    filters.activityTypesChange.emit([ActivityTypes.Running]);
    filters.navigate.emit('older');

    expect(ranges).toEqual(['30d']);
    expect(activitySelections).toEqual([[ActivityTypes.Running]]);
    expect(directions).toEqual(['older']);
  });

  it('should render Power Curve with prepared range and comparison controls only', () => {
    const powerCurve = {
      eventCount: 1,
      series: [],
      summaryPoints: [],
      latestEventID: 'event-1',
      latestEventStartMs: Date.now(),
    };

    component.chartType = DASHBOARD_POWER_CURVE_CHART_TYPE as any;
    component.tileName = 'Running Power Curve';
    component.powerCurve = powerCurve as any;
    component.powerCurveCompareMode = 'best30d';
    component.showActions = true;
    component.eventFilters = { range: '1y', activityTypes: [] };
    const compareModes: string[] = [];
    component.powerCurveCompareModeChange.subscribe(mode => compareModes.push(mode));

    fixture.detectChanges();

    const chart = getPowerCurveComponent();
    expect(chart.title).toBe('Running Power Curve');
    expect(chart.powerCurve).toBe(powerCurve);
    expect(chart.infoTooltip).toBe(resolveDashboardChartInfoTooltip(DASHBOARD_POWER_CURVE_CHART_TYPE));
    expect(chart.reserveTitleActionSpace).toBe(true);
    expect(getEventFiltersComponent()).toBeUndefined();
    const rangeSelector = getRangeSelectorComponents().find(selector => selector.ariaLabel === 'Select Power Curve range');
    expect(rangeSelector?.value).toBe('1y');
    expect(rangeSelector?.options.map(option => option.value)).toEqual([
      'thisWeek', 'thisMonth', '14d', '30d', '90d', '1y', '2y', '3y', '4y', 'all',
    ]);
    const compareSelector = getRangeSelectorComponents().find(selector => selector.ariaLabel === 'Select Power Curve comparison');
    expect(compareSelector).toBeTruthy();
    expect(compareSelector?.value).toBe('best30d');
    expect(requireTestElement(fixture.nativeElement.querySelector('section'), HTMLElement).classList.contains('tile-has-stacked-mobile-controls')).toBe(true);
    compareSelector?.valueChange.emit('best90d');
    expect(compareModes).toEqual(['best90d']);
  });

  it('should offset chart loading shades when top header controls are shown', () => {
    component.chartType = ChartTypes.ColumnsVertical;
    component.showActions = true;

    fixture.detectChanges();

    expect(requireTestElement(fixture.nativeElement.querySelector('section'), HTMLElement).classList.contains('tile-has-header-controls')).toBe(true);
  });

  it('should not offset compact KPI row loading shades', () => {
    component.chartType = DASHBOARD_ACWR_KPI_CHART_TYPE as any;
    component.showActions = true;
    component.compactKpiRow = true;

    fixture.detectChanges();

    expect(requireTestElement(fixture.nativeElement.querySelector('section'), HTMLElement).classList.contains('tile-has-header-controls')).toBe(false);
  });

  it('should hide event filter controls for derived chart tiles', () => {
    component.chartType = DASHBOARD_FORM_CHART_TYPE as any;

    fixture.detectChanges();

    expect(getEventFiltersComponent()).toBeFalsy();
  });

  it('should keep generic pie renderer in non-curated mode', () => {
    const recoveryNow = { totalSeconds: 4800, endTimeMs: Date.UTC(2024, 0, 3, 10, 0, 0) };
    component.chartType = ChartTypes.Pie;
    component.recoveryNow = recoveryNow as any;

    fixture.detectChanges();

    const pie = getPieComponent();
    expect(pie.enableRecoveryNowMode).toBe(false);
    expect(pie.recoveryNow).toBeUndefined();
  });

  it('should render curated recovery chart type using pie renderer', () => {
    const recoveryNow = { totalSeconds: 3600, endTimeMs: Date.UTC(2024, 0, 1, 12, 0, 0) };
    component.chartType = DASHBOARD_RECOVERY_NOW_CHART_TYPE as any;
    component.recoveryNow = recoveryNow as any;
    component.recoveryNowStatus = 'stale' as any;

    fixture.detectChanges();

    const pie = getPieComponent();
    expect(pie).toBeTruthy();
    expect(pie.enableRecoveryNowMode).toBe(true);
    expect(pie.recoveryNow).toEqual(recoveryNow);
    expect(pie.recoveryNowStatus).toBe('stale');
  });

  it('should render form chart type using form renderer', () => {
    component.chartType = DASHBOARD_FORM_CHART_TYPE as any;
    component.formStatus = 'stale' as any;
    component.absoluteLatestFormPoint = {
      time: Date.UTC(2024, 0, 5),
      trainingStressScore: 12,
      ctl: 10,
      atl: 12,
      formSameDay: -2,
      formPriorDay: -3,
    } as any;

    fixture.detectChanges();

    const form = getFormComponent();
    expect(form).toBeTruthy();
    expect(form.data).toBe(component.data);
    expect(form.formStatus).toBe('stale');
    expect(form.absoluteLatestPoint).toEqual(component.absoluteLatestFormPoint);
  });

  it('should route ACWR KPI chart type to the KPI renderer', () => {
    component.chartType = DASHBOARD_ACWR_KPI_CHART_TYPE as any;
    component.acwr = { ratio: 1.1 } as any;
    component.acwrStatus = 'ready' as any;

    fixture.detectChanges();

    const kpi = getKpiComponent();
    expect(kpi.chartType).toBe(DASHBOARD_ACWR_KPI_CHART_TYPE);
    expect(kpi.acwr).toEqual(component.acwr);
    expect(kpi.mobileTapFeedbackOptions).toBe(DASHBOARD_ECHARTS_MOBILE_TAP_FEEDBACK_OPTIONS);
  });

  it('should route Ramp Rate KPI chart type to the KPI renderer', () => {
    component.chartType = DASHBOARD_RAMP_RATE_KPI_CHART_TYPE as any;
    component.rampRate = { rampRate: 3 } as any;
    component.rampRateStatus = 'stale' as any;
    fixture.detectChanges();

    expect(getKpiComponent().chartType).toBe(DASHBOARD_RAMP_RATE_KPI_CHART_TYPE);
  });

  it('should route Monotony/Strain KPI chart type to the KPI renderer', () => {
    component.chartType = DASHBOARD_MONOTONY_STRAIN_KPI_CHART_TYPE as any;
    component.monotonyStrain = { strain: 500 } as any;
    fixture.detectChanges();

    expect(getKpiComponent().chartType).toBe(DASHBOARD_MONOTONY_STRAIN_KPI_CHART_TYPE);
  });

  it('should route Form Now KPI chart type to the KPI renderer', () => {
    component.chartType = DASHBOARD_FORM_NOW_KPI_CHART_TYPE as any;
    component.formNow = { value: -3.2 } as any;
    component.formNowStatus = 'processing' as any;
    fixture.detectChanges();

    const kpi = getKpiComponent();
    expect(kpi.chartType).toBe(DASHBOARD_FORM_NOW_KPI_CHART_TYPE);
    expect(kpi.formNow).toEqual(component.formNow);
    expect(kpi.formNowStatus).toBe('processing');
  });

  it('should route Fitness CTL KPI chart type to the KPI renderer', () => {
    component.chartType = DASHBOARD_FITNESS_CTL_KPI_CHART_TYPE as any;
    component.fitnessCtl = { value: 58.4 } as any;
    component.fitnessCtlStatus = 'ready' as any;
    fixture.detectChanges();

    const kpi = getKpiComponent();
    expect(kpi.chartType).toBe(DASHBOARD_FITNESS_CTL_KPI_CHART_TYPE);
    expect(kpi.fitnessCtl).toEqual(component.fitnessCtl);
    expect(kpi.fitnessCtlStatus).toBe('ready');
  });

  it('should route Fatigue ATL KPI chart type to the KPI renderer', () => {
    component.chartType = DASHBOARD_FATIGUE_ATL_KPI_CHART_TYPE as any;
    component.fatigueAtl = { value: 71.4 } as any;
    component.fatigueAtlStatus = 'stale' as any;
    fixture.detectChanges();

    const kpi = getKpiComponent();
    expect(kpi.chartType).toBe(DASHBOARD_FATIGUE_ATL_KPI_CHART_TYPE);
    expect(kpi.fatigueAtl).toEqual(component.fatigueAtl);
    expect(kpi.fatigueAtlStatus).toBe('stale');
  });

  it('should route Load Status KPI chart type to the KPI renderer', () => {
    component.chartType = DASHBOARD_LOAD_STATUS_KPI_CHART_TYPE as any;
    component.formNow = { value: -3 } as any;
    component.rampRate = { rampRate: 1.2 } as any;
    component.fitnessCtl = { value: 40 } as any;
    component.fatigueAtl = { value: 55 } as any;
    component.formNowStatus = 'ready' as any;
    fixture.detectChanges();

    const kpi = getKpiComponent();
    expect(kpi.chartType).toBe(DASHBOARD_LOAD_STATUS_KPI_CHART_TYPE);
    expect(kpi.formNow).toEqual(component.formNow);
    expect(kpi.rampRate).toEqual(component.rampRate);
    expect(kpi.fitnessCtl).toEqual(component.fitnessCtl);
    expect(kpi.fatigueAtl).toEqual(component.fatigueAtl);
  });

  it('should route Recovery Debt KPI chart type to the KPI renderer', () => {
    component.chartType = DASHBOARD_RECOVERY_DEBT_KPI_CHART_TYPE as any;
    component.formNow = { value: -3 } as any;
    component.formPlus7d = { value: 5 } as any;
    component.freshnessForecast = { points: [] } as any;
    component.freshnessForecastStatus = 'processing' as any;
    fixture.detectChanges();

    const kpi = getKpiComponent();
    expect(kpi.chartType).toBe(DASHBOARD_RECOVERY_DEBT_KPI_CHART_TYPE);
    expect(kpi.formNow).toEqual(component.formNow);
    expect(kpi.formPlus7d).toEqual(component.formPlus7d);
    expect(kpi.freshnessForecast).toEqual(component.freshnessForecast);
    expect(kpi.freshnessForecastStatus).toBe('processing');
  });

  it('should route Training Balance KPI chart type to the KPI renderer', () => {
    component.chartType = DASHBOARD_TRAINING_BALANCE_KPI_CHART_TYPE as any;
    component.easyPercent = { value: 70 } as any;
    component.hardPercent = { value: 12 } as any;
    component.intensityDistribution = { latestEasyPercent: 70, latestModeratePercent: 18, latestHardPercent: 12 } as any;
    component.intensityDistributionStatus = 'ready' as any;
    fixture.detectChanges();

    const kpi = getKpiComponent();
    expect(kpi.chartType).toBe(DASHBOARD_TRAINING_BALANCE_KPI_CHART_TYPE);
    expect(kpi.easyPercent).toEqual(component.easyPercent);
    expect(kpi.hardPercent).toEqual(component.hardPercent);
    expect(kpi.intensityDistribution).toEqual(component.intensityDistribution);
    expect(kpi.intensityDistributionStatus).toBe('ready');
  });

  it('should route Fitness Trend KPI chart type to the KPI renderer', () => {
    component.chartType = DASHBOARD_FITNESS_TREND_KPI_CHART_TYPE as any;
    component.fitnessCtl = { value: 58.4 } as any;
    fixture.detectChanges();

    expect(getKpiComponent().chartType).toBe(DASHBOARD_FITNESS_TREND_KPI_CHART_TYPE);
    expect(getKpiComponent().fitnessCtl).toEqual(component.fitnessCtl);
  });

  it('should route Fatigue Trend KPI chart type to the KPI renderer', () => {
    component.chartType = DASHBOARD_FATIGUE_TREND_KPI_CHART_TYPE as any;
    component.fatigueAtl = { value: 71.4 } as any;
    fixture.detectChanges();

    expect(getKpiComponent().chartType).toBe(DASHBOARD_FATIGUE_TREND_KPI_CHART_TYPE);
    expect(getKpiComponent().fatigueAtl).toEqual(component.fatigueAtl);
  });

  it('should hide layout controls for compact KPI row actions', () => {
    component.chartType = DASHBOARD_FORM_NOW_KPI_CHART_TYPE as any;
    component.showActions = true;
    component.compactKpiRow = true;
    fixture.detectChanges();

    expect(getActionsComponent().showLayoutControls).toBe(false);
  });

  it('should keep layout controls for non-compact chart tile actions', () => {
    component.chartType = ChartTypes.ColumnsVertical;
    component.showActions = true;
    component.compactKpiRow = false;
    fixture.detectChanges();

    expect(getActionsComponent().showLayoutControls).toBe(true);
  });

  it('should route Efficiency Δ (4w) KPI chart type to the KPI renderer', () => {
    component.chartType = DASHBOARD_EFFICIENCY_DELTA_4W_KPI_CHART_TYPE as any;
    component.efficiencyDelta4w = { deltaAbs: 0.12, deltaPct: 6 } as any;
    component.efficiencyDelta4wStatus = 'queued' as any;
    fixture.detectChanges();

    expect(getKpiComponent().chartType).toBe(DASHBOARD_EFFICIENCY_DELTA_4W_KPI_CHART_TYPE);
  });

  it('should route Easy % KPI chart type to the KPI renderer', () => {
    component.chartType = DASHBOARD_EASY_PERCENT_KPI_CHART_TYPE as any;
    component.easyPercent = { value: 67 } as any;
    component.easyPercentStatus = 'ready' as any;
    fixture.detectChanges();
    expect(getKpiComponent().chartType).toBe(DASHBOARD_EASY_PERCENT_KPI_CHART_TYPE);
  });

  it('should route Hard % KPI chart type to the KPI renderer', () => {
    component.chartType = DASHBOARD_HARD_PERCENT_KPI_CHART_TYPE as any;
    component.hardPercent = { value: 12 } as any;
    component.hardPercentStatus = 'ready' as any;
    fixture.detectChanges();
    expect(getKpiComponent().chartType).toBe(DASHBOARD_HARD_PERCENT_KPI_CHART_TYPE);
  });

  it('should route Form +7d KPI chart type to the KPI renderer', () => {
    component.chartType = DASHBOARD_FORM_PLUS_7D_KPI_CHART_TYPE as any;
    component.formPlus7d = { value: 4.1 } as any;
    component.formPlus7dStatus = 'ready' as any;
    fixture.detectChanges();
    expect(getKpiComponent().chartType).toBe(DASHBOARD_FORM_PLUS_7D_KPI_CHART_TYPE);
  });

  it('should route freshness forecast chart type to dedicated renderer', () => {
    component.chartType = DASHBOARD_FRESHNESS_FORECAST_CHART_TYPE as any;
    component.freshnessForecast = { points: [] } as any;
    component.freshnessForecastStatus = 'queued' as any;
    fixture.detectChanges();
    expect(getFreshnessForecastComponent().forecast).toEqual(component.freshnessForecast);
  });

  it('should route intensity distribution chart type to dedicated renderer', () => {
    component.chartType = DASHBOARD_INTENSITY_DISTRIBUTION_CHART_TYPE as any;
    component.showActions = true;
    component.derivedChartRange = '12w';
    component.intensityDistribution = { weeks: [] } as any;
    component.intensityDistributionStatus = 'processing' as any;
    fixture.detectChanges();
    const intensityDistribution = getIntensityDistributionComponent();
    const rangeSelector = getRangeSelectorComponents()[0];

    expect(fixture.nativeElement.querySelector('.tile-header-controls .tile-local-range-selector')).toBeTruthy();
    expect(rangeSelector.value).toBe('12w');
    expect(rangeSelector.options.map(option => option.value)).toEqual(['8w', '12w', '6m', '1y', 'all']);
    expect(intensityDistribution.distribution).toEqual(component.intensityDistribution);
    expect(intensityDistribution.range).toBe('12w');
    expect(intensityDistribution.reserveTitleActionSpace).toBe(true);
  });

  it('should route efficiency trend chart type to dedicated renderer', () => {
    component.chartType = DASHBOARD_EFFICIENCY_TREND_CHART_TYPE as any;
    component.showActions = true;
    component.efficiencyTrend = { points: [] } as any;
    component.efficiencyTrendStatus = 'failed' as any;
    fixture.detectChanges();
    const efficiencyTrend = getEfficiencyTrendComponent();
    const rangeSelector = getRangeSelectorComponents()[0];

    expect(fixture.nativeElement.querySelector('.tile-header-controls .tile-local-range-selector')).toBeTruthy();
    expect(rangeSelector.value).toBe('1y');
    expect(efficiencyTrend.trend).toEqual(component.efficiencyTrend);
    expect(efficiencyTrend.range).toBe('1y');
    expect(efficiencyTrend.reserveTitleActionSpace).toBe(true);
  });

  it('should update derived chart range through the shared tile header selector', () => {
    component.chartType = DASHBOARD_INTENSITY_DISTRIBUTION_CHART_TYPE as any;
    component.showActions = true;
    const ranges: string[] = [];
    component.derivedChartRangeChange.subscribe(range => ranges.push(range));
    fixture.detectChanges();

    const rangeSelector = getRangeSelectorComponents()[0];
    rangeSelector.valueChange.emit('8w');
    fixture.detectChanges();

    expect(component.derivedChartRange).toBe('8w');
    expect(ranges).toEqual(['8w']);
    expect(getIntensityDistributionComponent().range).toBe('8w');
  });

  it('should route form chart window selection through the shared tile header selector', () => {
    component.chartType = DASHBOARD_FORM_CHART_TYPE as any;
    component.showActions = true;
    component.formTimelineWindow = 'y';
    const windows: string[] = [];
    component.formTimelineWindowChange.subscribe(window => windows.push(window));
    fixture.detectChanges();

    const rangeSelector = getRangeSelectorComponents()[0];
    expect(rangeSelector.value).toBe('y');
    expect(rangeSelector.options.map(option => option.value)).toEqual(['w', 'm', 'y']);

    rangeSelector.valueChange.emit('m');
    fixture.detectChanges();

    const form = getFormComponent();
    expect(component.formTimelineWindow).toBe('m');
    expect(windows).toEqual(['m']);
    expect(form.timelineWindow).toBe('m');
    expect(form.reserveTitleActionSpace).toBe(true);
  });

  it('should route sleep trend chart type to dedicated renderer', () => {
    component.chartType = DASHBOARD_SLEEP_TREND_CHART_TYPE as any;
    component.showActions = true;
    component.sleepTrend = { points: [], latestPoint: null } as any;
    component.sleepTrendRange = '30d';
    component.sleepTrendWindowLabel = 'Last 30 days';
    component.sleepTrendCanNavigateOlder = true;
    component.sleepTrendCanNavigateNewer = false;
    fixture.detectChanges();

    const sleepTrend = getSleepTrendComponent();
    const rangeSelector = getRangeSelectorComponents()[0];
    const navButtons = fixture.nativeElement.querySelectorAll('.tile-header-controls .tile-local-range-nav-button');

    expect(fixture.nativeElement.querySelector('.tile-header-controls .tile-local-range-navigation')).toBeTruthy();
    expect(rangeSelector.value).toBe('30d');
    expect(rangeSelector.options.map(option => option.value)).toEqual(['14d', '30d', '90d', '1y']);
    expect(navButtons).toHaveLength(2);
    expect((navButtons[0] as HTMLButtonElement).disabled).toBe(false);
    expect((navButtons[1] as HTMLButtonElement).disabled).toBe(true);
    expect(sleepTrend.sleepTrend).toEqual(component.sleepTrend);
    expect(sleepTrend.sleepRange).toBe('30d');
    expect(sleepTrend.sleepWindowLabel).toBe('Last 30 days');
    expect(sleepTrend.canNavigateOlder).toBe(true);
    expect(sleepTrend.canNavigateNewer).toBe(false);
    expect(sleepTrend.infoTooltip).toBe(resolveDashboardChartInfoTooltip(DASHBOARD_SLEEP_TREND_CHART_TYPE));
    expect(sleepTrend.reserveTitleActionSpace).toBe(true);
  });

  it('renders the Health HRV context with shared range controls and user unit preferences', () => {
    component.user = { ...component.user, settings: { ...component.user?.settings, unitSettings: normalizeUserUnitSettings({}) } } as typeof component.user;
    component.chartType = DASHBOARD_HRV_TREND_CHART_TYPE;
    component.sleepTrend = { points: [], latestPoint: null };
    component.sleepTrendRange = '30d';
    component.showActions = true;
    fixture.detectChanges();
    const chart = fixture.debugElement.query(By.directive(MockHrvChartComponent)).componentInstance as MockHrvChartComponent;
    expect(chart.infoTooltip).toBe(resolveDashboardChartInfoTooltip(DASHBOARD_HRV_TREND_CHART_TYPE));
    expect(chart.context).toBe(component.hrvTrend);
    expect(fixture.debugElement.query(By.directive(MockSleepTrendChartComponent))).toBeNull();
    expect(chart.unitSettings).toBe(component.user.settings.unitSettings);
    expect(component.showEventFilters).toBe(false);
    expect(component.showSleepRangeControls).toBe(true);
    expect(fixture.nativeElement.querySelector('[aria-label="Show older HRV window"]')).not.toBeNull();
    fixture.componentRef.setInput('showActions', false); fixture.componentRef.setInput('previewMode', true); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.tile-local-range-navigation')).toBeNull();
  });

  it('routes HRV header actions only to HRV outputs', () => {
    component.chartType = DASHBOARD_HRV_TREND_CHART_TYPE;
    component.hrvTrendRange = '90d'; component.sleepTrendRange = '14d';
    component.hrvTrendCanNavigateNewer = true; component.sleepTrendCanNavigateNewer = false;
    component.showActions = true; fixture.detectChanges();
    const hrvRange = vi.spyOn(component.hrvTrendRangeChange, 'emit');
    const sleepRange = vi.spyOn(component.sleepTrendRangeChange, 'emit');
    const hrvNavigation = vi.spyOn(component.hrvTrendNavigate, 'emit');
    const sleepNavigation = vi.spyOn(component.sleepTrendNavigate, 'emit');
    component.onSleepRangeSelection('30d');
    fixture.nativeElement.querySelector('[aria-label="Show newer HRV window"]').click();
    expect(hrvRange).toHaveBeenCalledWith('30d');
    expect(hrvNavigation).toHaveBeenCalledWith('newer');
    expect(sleepRange).not.toHaveBeenCalled(); expect(sleepNavigation).not.toHaveBeenCalled();
    expect(component.sleepTrendRange).toBe('14d');
  });

  it('should emit sleep trend range and navigation events from shared tile header controls', () => {
    component.chartType = DASHBOARD_SLEEP_TREND_CHART_TYPE as any;
    component.sleepTrendRange = '14d';
    component.sleepTrendCanNavigateOlder = true;
    component.sleepTrendCanNavigateNewer = true;
    const ranges: string[] = [];
    const directions: string[] = [];
    component.sleepTrendRangeChange.subscribe(range => ranges.push(range));
    component.sleepTrendNavigate.subscribe(direction => directions.push(direction));
    fixture.detectChanges();

    const rangeSelector = getRangeSelectorComponents()[0];
    const navButtons = fixture.nativeElement.querySelectorAll('.tile-header-controls .tile-local-range-nav-button');
    rangeSelector.valueChange.emit('90d');
    (navButtons[0] as HTMLButtonElement).click();
    (navButtons[1] as HTMLButtonElement).click();

    expect(ranges).toEqual(['90d']);
    expect(directions).toEqual(['older', 'newer']);
  });

  it('should pass info tooltip text to derived curated chart renderers', () => {
    component.chartType = DASHBOARD_FORM_CHART_TYPE as any;
    component.showActions = false;
    fixture.detectChanges();

    expect(component.chartInfoTooltip).toContain('CTL');
    expect(getFormComponent().infoTooltip).toContain('CTL');
  });

  it('should pass info tooltip text to KPI chart renderer', () => {
    component.chartType = DASHBOARD_ACWR_KPI_CHART_TYPE as any;
    component.showActions = true;
    fixture.detectChanges();

    expect(component.chartInfoTooltip).toContain('7 days');
    expect(getKpiComponent().infoTooltip).toContain('7 days');
    expect(getKpiComponent().reserveTitleActionSpace).toBe(true);
  });

  it('should pass compact KPI row mode to the KPI renderer', () => {
    component.chartType = DASHBOARD_ACWR_KPI_CHART_TYPE as any;
    component.compactKpiRow = true;
    fixture.detectChanges();

    expect(getKpiComponent().compactRow).toBe(true);
    expect(fixture.nativeElement.querySelector('.tile-chart-kpi-row')).toBeTruthy();
  });

  it('should keep tooltip text null for custom chart types', () => {
    component.chartType = ChartTypes.ColumnsVertical;
    component.showActions = false;
    fixture.detectChanges();

    expect(component.chartInfoTooltip).toBeNull();
  });

  it('should render the activity calendar with only its full-page action', () => {
    component.chartType = DASHBOARD_ACTIVITY_CALENDAR_CHART_TYPE;
    component.showActions = false;
    fixture.detectChanges();

    expect(component.showCalendarRouteAction).toBe(true);
    expect(component.showEventFilters).toBe(false);
    expect(fixture.nativeElement.querySelector('app-activity-calendar-tile')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('.calendar-route-action')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('.tile-event-filter-controls')).toBeNull();
  });

  it('forwards a selected Calendar date to its dashboard section', () => {
    component.chartType = DASHBOARD_ACTIVITY_CALENDAR_CHART_TYPE;
    fixture.detectChanges();
    const selectedDates: string[] = [];
    component.calendarDateChange.subscribe(dateKey => selectedDates.push(dateKey));

    const calendar = fixture.debugElement.query(By.directive(MockActivityCalendarTileComponent))
      .componentInstance as MockActivityCalendarTileComponent;

    calendar.selectedDateKeyChange.emit('2026-09-09');
    expect(selectedDates).toEqual(['2026-09-09']);
  });

  it('shows calendar period totals in the dashboard while leaving chart previews unchanged', () => {
    component.chartType = DASHBOARD_ACTIVITY_CALENDAR_CHART_TYPE;
    fixture.detectChanges();

    const calendar = fixture.debugElement.query(By.directive(MockActivityCalendarTileComponent))
      .componentInstance as MockActivityCalendarTileComponent;

    expect(calendar.showPeriodTotals).toBe(true);
    expect(calendar.dayContextEnabled).toBe(true);
    fixture.componentRef.setInput('previewMode', true);
    fixture.detectChanges();
    expect(calendar.showPeriodTotals).toBe(false);
    expect(calendar.dayContextEnabled).toBe(false);
  });

  it('keeps the owner calendar header free of a duplicate full-page action', () => {
    component.chartType = DASHBOARD_ACTIVITY_CALENDAR_CHART_TYPE;
    component.showActions = true;
    fixture.detectChanges();
    expect(component.showCalendarRouteAction).toBe(false);
    expect(fixture.nativeElement.querySelector('.calendar-route-action')).toBeNull();
  });

  it('forwards Calendar selector changes through the existing settings save and blocks concurrent actions', () => {
    component.chartType = DASHBOARD_ACTIVITY_CALENDAR_CHART_TYPE;
    component.showActions = true;
    fixture.detectChanges();
    const calendar = fixture.debugElement.query(By.directive(MockActivityCalendarTileComponent)).componentInstance as MockActivityCalendarTileComponent;
    const actions = getActionsComponent();
    const persisted = vi.spyOn(component.calendarViewChange, 'emit');
    expect(calendar.view).toBe('month');
    calendar.viewChange.emit('30d'); fixture.detectChanges();
    expect(persisted).toHaveBeenCalledExactlyOnceWith('30d');
    fixture.componentRef.setInput('calendarView', '30d'); fixture.detectChanges();
    expect(calendar.view).toBe('30d');
    fixture.componentRef.setInput('calendarViewSaving', true); fixture.detectChanges();
    expect(actions.calendarViewSaving).toBe(true);
    expect(calendar.viewSaving).toBe(true);
    fixture.componentRef.setInput('calendarViewSaving', false);
    component.onTileActionSaving(true); fixture.detectChanges();
    expect(calendar.viewSaving).toBe(true);
  });

  it('should size the Calendar route action like other compact tile-header buttons', () => {
    const stylePath = resolve(process.cwd(), 'src/app/components/tile/tile.abstract.css');
    const styles = readFileSync(stylePath, 'utf8');
    const buttonRule = styles.match(/\.calendar-route-action,\s*\.drag-handle-indicator\s*\{([^}]*)\}/)?.[1];
    const iconRule = styles.match(/\.calendar-route-action mat-icon,\s*\.drag-handle-indicator mat-icon\s*\{([^}]*)\}/)?.[1];

    expect(buttonRule).toContain('width: 24px;');
    expect(buttonRule).toContain('height: 24px;');
    expect(buttonRule).toContain('--mat-icon-button-state-layer-size: 24px;');
    expect(iconRule).toContain('width: var(--qs-icon-size-md);');
    expect(iconRule).toContain('height: var(--qs-icon-size-md);');
    expect(iconRule).toContain('font-size: var(--qs-icon-size-md);');
  });

  it('should render a visible drag handle button for desktop drag mode', () => {
    const templatePath = resolve(process.cwd(), 'src/app/components/tile/chart/tile.chart.component.html');
    const template = readFileSync(templatePath, 'utf8');
    expect(template).toContain('button mat-icon-button cdkDragHandle class="drag-handle-indicator"');
    expect(template).toContain('drag_indicator');
  });

  it('should provide the shared loading overlay offset from tile styles', () => {
    const stylePath = resolve(process.cwd(), 'src/app/components/tile/tile.abstract.css');
    const styles = readFileSync(stylePath, 'utf8');

    expect(styles).toContain('.tile-has-header-controls {');
    expect(styles).toContain('--tile-header-controls-height: 48px;');
    expect(styles).toContain('--loading-overlay-top-offset: var(--tile-header-controls-height);');
    expect(styles).toContain('section > :not(.tile-header-controls) {');
    expect(styles).toContain('z-index: 20;');
    expect(styles).toContain('.tile-has-stacked-mobile-controls {');
    expect(styles).toContain('--tile-header-controls-height: 48px;');
    expect(styles).toContain('--power-curve-mobile-header-reserve-right: 214px;');
  });
});
