import {
  DataDepthMax,
  DataDepthMaxFeet,
  DataDepthAvg,
  DataDepthAvgFeet,
  DataDiveAscentRateAvgFeetPerSecond,
  DataAscent,
  DataAltitudeAvg,
  DataAltitudeMax,
  DataAltitudeMin,
  DataBeginningPotentialStamina,
  DataCadenceMax,
  DataCadenceMin,
  DataContactTimeToFlightTimeRatioAvg,
  DataContactTimeToFlightTimeRatioMax,
  DataContactTimeToFlightTimeRatioMin,
  DataStrokeRateAvg,
  DataStrokeRateMax,
  DataStrokeRateMin,
  DataDescent,
  DataDistance,
  DataDistanceFeet,
  DataDistanceMiles,
  DataEndingPotentialStamina,
  DataEnergy,
  DataMetabolicCalories,
  DataFeeling,
  DataGradeAdjustedPaceAvg,
  DataGroundContactTimePercentageAvg,
  DataGroundContactTimePercentageMax,
  DataGroundContactTimePercentageMin,
  DataPaceAvg,
  DataPotentialStamina,
  DataPotentialStaminaAvg,
  DataPotentialStaminaMax,
  DataPotentialStaminaMin,
  DataPressureSACAvg,
  DataPowerMax,
  DataPowerMin,
  DataJumpCount,
  DataJumpDistance,
  DataJumpDistanceAvg,
  DataJumpDistanceMax,
  DataJumpDistanceMin,
  DataJumpHangTimeAvg,
  DataJumpHangTimeMax,
  DataJumpHangTimeMin,
  DataJumpHeightAvg,
  DataJumpHeightMax,
  DataJumpHeightMin,
  DataJumpRotationsAvg,
  DataJumpRotationsMax,
  DataJumpRotationsMin,
  DataJumpScoreAvg,
  DataJumpScoreMax,
  DataJumpScoreMin,
  DataJumpSpeedAvg,
  DataJumpSpeedAvgFeetPerMinute,
  DataJumpSpeedAvgFeetPerSecond,
  DataJumpSpeedAvgKilometersPerHour,
  DataJumpSpeedAvgKnots,
  DataJumpSpeedAvgMetersPerMinute,
  DataJumpSpeedAvgMilesPerHour,
  DataJumpSpeedMax,
  DataJumpSpeedMaxFeetPerMinute,
  DataJumpSpeedMaxFeetPerSecond,
  DataJumpSpeedMaxKilometersPerHour,
  DataJumpSpeedMaxKnots,
  DataJumpSpeedMaxMetersPerMinute,
  DataJumpSpeedMaxMilesPerHour,
  DataJumpSpeedMin,
  DataJumpSpeedMinFeetPerMinute,
  DataJumpSpeedMinFeetPerSecond,
  DataJumpSpeedMinKilometersPerHour,
  DataJumpSpeedMinKnots,
  DataJumpSpeedMinMetersPerMinute,
  DataJumpSpeedMinMilesPerHour,
  DataImpactLoadingRateBalanceLeft,
  DataImpactLoadingRateBalanceRight,
  DataLegSpringStiffnessBalanceLeft,
  DataLegSpringStiffnessBalanceRight,
  DataRPE,
  DataRunningFlightTimeAvg,
  DataRunningFlightTimeMax,
  DataRunningFlightTimeMin,
  DataStamina,
  DataStaminaAvg,
  DataStaminaMax,
  DataStaminaMin,
  DataTemperatureMax,
  DataTemperatureMin,
  DataVerticalSpeedAvg,
  DataVerticalOscillation,
  DataVerticalOscillationAvg,
  DataVerticalOscillationBalanceLeft,
  DataVerticalOscillationBalanceRight,
  DataVerticalOscillationMax,
  DataVerticalOscillationMin
} from '@sports-alliance/sports-lib';
import { describe, expect, it } from 'vitest';
import * as SportsLib from '@sports-alliance/sports-lib';
import * as RRMetrics from '@sports-alliance/sports-lib/metrics';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { MatTooltip } from '@angular/material/tooltip';
import { EVENT_SUMMARY_METRIC_GROUPS } from '../../constants/event-summary-metric-groups';
import { DataTypeIconComponent } from './data-type-icon.component';
import { RR_METRICS, RR_STAT_TOOLTIPS } from '../../constants/rr-metrics';
import { HeaderStatsComponent } from '../header-stats/header-stats.component';
import { getDefaultUserUnitSettings } from '@shared/unit-aware-display';
import { requireTestElement } from '../../test-support/dom-elements';

describe('DataTypeIconComponent', () => {
  const familyIcons = [
    ['DataSpeed', 'speed'],
    ['DataGradeAdjustedSpeed', 'speed'],
    ['DataPace', 'steps'],
    ['DataGradeAdjustedPace', 'steps'],
    ['DataEffortPace', 'steps'],
    ['DataSwimPace', 'pool'],
    ['DataGNSSDistance', 'satellite_alt'],
  ];

  const familyVariants = familyIcons.flatMap(([prefix, icon]) => Object.entries(SportsLib).flatMap(([name, candidate]) =>
    name.startsWith(prefix) && !name.startsWith(`${prefix}Zone`) && typeof candidate === 'function'
      && 'type' in candidate && typeof candidate.type === 'string' ? [[candidate.type, icon]] : []));

  it.each(familyVariants)('uses the family icon for %s', (type, icon) => {
    expect(new DataTypeIconComponent().getColumnHeaderIcon(type)).toBe(icon);
  });

  const convertedSummaryCases = [
    [SportsLib.DataSpeedMin.type, 'speed'],
    [SportsLib.DataSpeedMax.type, 'speed'],
    [SportsLib.DataGradeAdjustedSpeedMin.type, 'speed'],
    [SportsLib.DataGradeAdjustedSpeedMax.type, 'speed'],
    [SportsLib.DataPaceMin.type, 'steps'],
    [SportsLib.DataPaceMax.type, 'steps'],
    [SportsLib.DataGradeAdjustedPaceMin.type, 'steps'],
    [SportsLib.DataGradeAdjustedPaceMax.type, 'steps'],
    [SportsLib.DataEffortPace.type, 'steps'],
    [SportsLib.DataSwimPace.type, 'pool'],
    [SportsLib.DataSwimPaceMin.type, 'pool'],
    [SportsLib.DataSwimPaceMax.type, 'pool'],
    [SportsLib.DataGNSSDistance.type, 'satellite_alt'],
    [SportsLib.DataVerticalSpeedMin.type, 'unfold_more_double'],
  ];

  const unitPreferences = [
    ['default', getDefaultUserUnitSettings()],
    ['all supported units', {
      ...getDefaultUserUnitSettings(),
      speedUnits: Object.values(SportsLib.SpeedUnits),
      gradeAdjustedSpeedUnits: Object.values(SportsLib.GradeAdjustedSpeedUnits),
      paceUnits: Object.values(SportsLib.PaceUnits),
      gradeAdjustedPaceUnits: Object.values(SportsLib.GradeAdjustedPaceUnits),
      swimPaceUnits: Object.values(SportsLib.SwimPaceUnits),
      verticalSpeedUnits: Object.values(SportsLib.VerticalSpeedUnits),
      distanceUnits: SportsLib.DistanceUnits.Miles,
    }],
  ] as const;

  describe.each(unitPreferences)('summary cards using %s', (_name, unitSettings) => {
    it.each(convertedSummaryCases)('keeps an icon for %s when no average is present', (type, expectedIcon) => {
      const summary = new HeaderStatsComponent();
      const stat = SportsLib.DynamicDataLoader.getDataInstanceFromDataType(type, 1);
      expect(stat).toBeDefined();
      summary.stats = [stat!];
      summary.statsToShow = [type];
      summary.unitSettings = unitSettings;
      summary.activityTypes = [SportsLib.ActivityTypes.Running];
      summary.ngOnChanges({});

      expect(summary.displayedStatCards.length).toBeGreaterThan(0);
      summary.displayedStatCards.forEach(card => {
        expect(new DataTypeIconComponent().getColumnHeaderIcon(card.iconType), card.iconType).toBe(expectedIcon);
      });
    });
  });

  it('does not mistake unrelated or unregistered metrics for a supported family', () => {
    const component = new DataTypeIconComponent();
    [SportsLib.DataSpeedZoneOneDuration.type, SportsLib.DataWheelchairPushDistance.type,
      'Minimum speed in an unknown unit', 'Custom Grade Adjusted Pace'].forEach(type => {
      expect(component.getColumnHeaderIcon(type)).toBeNull();
    });
    expect(component.getColumnHeaderIcon('Average Flow')).toBe('automation');
    expect(component.getColumnHeaderIcon('Flow')).toBe('water');
    expect(component.getColumnHeaderSVGIcon(SportsLib.DataPeakEPOC.type)).toBe('epoc');
  });

  const rrIconCases = [
    [RRMetrics.DataRRCoverage.type, 'data_usage'],
    [RRMetrics.DataRRArtifactPercentage.type, 'filter_alt'],
    [RRMetrics.DataRRSuspectedEctopicPairCount.type, 'join_inner'],
    [RRMetrics.DataRRRMSSD.type, 'ssid_chart'],
    [RRMetrics.DataRRSDNN.type, 'scatter_plot'],
    [RRMetrics.DataRRPNN50.type, 'percent'],
    [RRMetrics.DataRRDFAAlpha1Median.type, 'timeline'],
    [RRMetrics.DataRRArtifactCount.type, 'filter_alt'],
    [RRMetrics.DataRRSuspectedEctopicPairRate.type, 'join_inner'],
    [RRMetrics.DataRRIntervalCount.type, 'format_list_numbered'],
    [RRMetrics.DataRRInvalidIntervalCount.type, 'rule'],
    [RRMetrics.DataRRGapCount.type, 'pause_circle'],
    [RRMetrics.DataRRLongestGap.type, 'timer_off'],
    [RRMetrics.DataRRMeanInterval.type, 'straighten'],
    [RRMetrics.DataRRHeartRateAvg.type, 'ecg_heart'],
    [RRMetrics.DataRRHeartRateMin.type, 'ecg_heart'],
    [RRMetrics.DataRRHeartRateMax.type, 'ecg_heart'],
    [RRMetrics.DataRRDFAAlpha1Min.type, 'timeline'],
    [RRMetrics.DataRRDFAAlpha1Max.type, 'timeline'],
    [RRMetrics.DataRRDFAWindowCount.type, 'view_module'],
  ] as const;

  it.each(rrIconCases)('uses the metric-specific R–R icon for %s', (type, icon) => {
    expect(new DataTypeIconComponent().getColumnHeaderIcon(type)).toBe(icon);
  });

  it('covers every primary and extra R–R statistic with an icon', () => {
    expect(rrIconCases.map(([type]) => type)).toEqual(RR_METRICS.map(metric => metric.type));
  });

  const verticalSpeedTypes = Object.entries(SportsLib).flatMap(([name, candidate]) =>
    name.startsWith('DataVerticalSpeed') && typeof candidate === 'function'
      && 'type' in candidate && typeof candidate.type === 'string' ? [candidate.type] : []);

  it.each(verticalSpeedTypes)('uses the vertical-speed icon for %s', type => {
    expect(new DataTypeIconComponent().getColumnHeaderIcon(type)).toBe('unfold_more_double');
  });

  it.each([
    ['Minimum vertical speed in feet per hour', 'MV'],
    ['  Unknown\tprovider   metric  ', 'UP'],
    ['Custom', 'C'],
    ['', ''],
    [undefined, ''],
  ])('keeps fallback initials within two characters for %s', (type, initials) => {
    expect(new DataTypeIconComponent().getColumnHeaderTextInitials(type)).toBe(initials);
  });

  it('renders a real icon for the reported unit variant and retains the full label on unknown fallbacks', async () => {
    await TestBed.configureTestingModule({ imports: [DataTypeIconComponent] }).compileComponents();
    const fixture = TestBed.createComponent(DataTypeIconComponent);
    fixture.componentRef.setInput('dataType', 'Minimum vertical speed in feet per hour');
    fixture.detectChanges();
    const host = requireTestElement(fixture.nativeElement, HTMLElement);
    expect(host.querySelector('mat-icon')?.textContent?.trim()).toBe('unfold_more_double');
    expect(host.querySelector('[data-letters]')).toBeNull();
    fixture.componentRef.setInput('dataType', 'Unknown provider metric with a long name');
    fixture.detectChanges();
    expect(host.querySelector('[data-letters]')?.getAttribute('data-letters')).toBe('UP');
    expect(fixture.debugElement.query(By.directive(MatTooltip)).injector.get(MatTooltip).message)
      .toBe('Unknown provider metric with a long name');
  });

  it('supports a focusable, labelled column explanation for icons and text fallbacks', async () => {
    await TestBed.configureTestingModule({ imports: [DataTypeIconComponent] }).compileComponents();
    const fixture = TestBed.createComponent(DataTypeIconComponent);
    fixture.componentRef.setInput('focusable', true);
    fixture.componentRef.setInput('tooltip', 'Total strokes across the active lengths; excludes rest.');

    for (const type of ['Total strokes', 'Unknown provider field']) {
      fixture.componentRef.setInput('dataType', type);
      fixture.detectChanges();
      const target = fixture.debugElement.query(By.directive(MatTooltip));
      expect(target.injector.get(MatTooltip).message).toBe('Total strokes across the active lengths; excludes rest.');
      expect(target.nativeElement.getAttribute('tabindex')).toBe('0');
      expect(target.nativeElement.getAttribute('aria-hidden')).toBe('false');
      expect(target.nativeElement.getAttribute('aria-label')).toBe(target.injector.get(MatTooltip).message);
    }

    fixture.componentRef.setInput('tooltip', undefined);
    fixture.componentRef.setInput('focusable', false);
    fixture.detectChanges();
    expect(fixture.debugElement.query(By.directive(MatTooltip)).nativeElement.hasAttribute('tabindex')).toBe(false);
    fixture.componentRef.setInput('dataType', 'Total strokes');
    fixture.detectChanges();
    expect(fixture.debugElement.query(By.directive(MatTooltip)).nativeElement.getAttribute('aria-hidden')).toBe('true');
  });

  it('explains both artifact metrics in their icon tooltip and restores ordinary metric labels', async () => {
    await TestBed.configureTestingModule({ imports: [DataTypeIconComponent] }).compileComponents();
    const fixture = TestBed.createComponent(DataTypeIconComponent);

    for (const type of [RRMetrics.DataRRArtifactPercentage.type, RRMetrics.DataRRArtifactCount.type]) {
      fixture.componentRef.setInput('dataType', type); fixture.detectChanges();
      const message = fixture.debugElement.query(By.directive(MatTooltip)).injector.get(MatTooltip).message;
      expect(message).toBe(RR_STAT_TOOLTIPS[type]);
      expect(message).toContain('comparisons within QS');
      expect(message).toContain('aren’t directly comparable with other apps');
      expect(message).toContain('aren’t confirmed strap errors');
    }

    for (const type of [RRMetrics.DataRRRMSSD.type, 'constructor', 'toString']) {
      fixture.componentRef.setInput('dataType', type); fixture.detectChanges();
      expect(fixture.debugElement.query(By.directive(MatTooltip)).injector.get(MatTooltip).message).toBe(type);
    }
  });

  it('should return icons for newly surfaced max/min metrics', () => {
    const component = new DataTypeIconComponent();

    expect(component.getColumnHeaderIcon(DataPowerMax.type)).toBe('bolt');
    expect(component.getColumnHeaderIcon(DataPowerMin.type)).toBe('bolt');
    expect(component.getColumnHeaderIcon(DataCadenceMax.type)).toBe('cadence');
    expect(component.getColumnHeaderIcon(DataCadenceMin.type)).toBe('cadence');
    expect(component.getColumnHeaderIcon(DataStrokeRateAvg.type)).toBe('cadence');
    expect(component.getColumnHeaderIcon(DataStrokeRateMax.type)).toBe('cadence');
    expect(component.getColumnHeaderIcon(DataStrokeRateMin.type)).toBe('cadence');
    expect(component.getColumnHeaderIcon(DataTemperatureMax.type)).toBe('device_thermostat');
    expect(component.getColumnHeaderIcon(DataTemperatureMin.type)).toBe('device_thermostat');
    expect(component.getColumnHeaderIcon(DataAltitudeMax.type)).toBe('landscape');
    expect(component.getColumnHeaderIcon(DataAltitudeMin.type)).toBe('landscape');
    expect(component.getColumnHeaderIcon(DataAltitudeAvg.type)).toBe('landscape');
    expect(component.getColumnHeaderIcon(DataVerticalSpeedAvg.type)).toBe('unfold_more_double');
  });

  it('should return icons for physiological subjective metrics', () => {
    const component = new DataTypeIconComponent();

    expect(component.getColumnHeaderIcon(DataFeeling.type)).toBe('mood');
    expect(component.getColumnHeaderIcon(DataRPE.type)).toBe('fitness_center');
  });

  it('should return a public icon for the shared event state column', () => {
    const component = new DataTypeIconComponent();

    expect(component.getColumnHeaderIcon('Shared')).toBe('public');
  });

  it('uses the existing scuba-diving icon for maximum depth', () => {
    const component = new DataTypeIconComponent();

    expect(component.getColumnHeaderIcon(DataDepthMax.type)).toBe('scuba_diving');
    expect(component.getColumnHeaderIcon(DataDepthMaxFeet.type)).toBe('scuba_diving');
    expect(component.getColumnHeaderIcon(DataDepthAvg.type)).toBe('scuba_diving');
    expect(component.getColumnHeaderIcon(DataDepthAvgFeet.type)).toBe('scuba_diving');
    expect(component.getColumnHeaderIcon(DataDiveAscentRateAvgFeetPerSecond.type)).toBe('scuba_diving');
    expect(component.getColumnHeaderIcon(DataPressureSACAvg.type)).toBe('scuba_diving');
  });

  it('should map ascent and descent to elevation', () => {
    const component = new DataTypeIconComponent();

    expect(component.getColumnHeaderIcon(DataAscent.type)).toBe('elevation');
    expect(component.getColumnHeaderIcon(DataDescent.type)).toBe('elevation');
  });

  it('should map distance unit variants to the normal distance icon', () => {
    const component = new DataTypeIconComponent();

    expect(component.getColumnHeaderIcon(DataDistance.type)).toBe('route');
    expect(component.getColumnHeaderIcon(DataDistanceMiles.type)).toBe('route');
    expect(component.getColumnHeaderIcon(DataDistanceFeet.type)).toBe('route');
  });

  it('should return mirror class for descent only', () => {
    const component = new DataTypeIconComponent();

    expect(component.getColumnHeaderIconClass(DataDescent.type)).toBe('icon-mirror-x');
    expect(component.getColumnHeaderIconClass(DataAscent.type)).toBeNull();
  });

  it('should provide icon mappings for all configured performance tab metrics', () => {
    const component = new DataTypeIconComponent();
    const performanceGroup = EVENT_SUMMARY_METRIC_GROUPS.find((group) => group.id === 'performance');
    const performanceMetricTypes = performanceGroup?.metricTypes || [];

    expect(performanceMetricTypes.length).toBeGreaterThan(0);
    performanceMetricTypes.forEach((metricType) => {
      expect(component.getColumnHeaderIcon(metricType) || component.getColumnHeaderSVGIcon(metricType)).toBeTruthy();
    });
  });

  it('should provide icon mappings for ascent and descent time', () => {
    const component = new DataTypeIconComponent();

    expect(component.getColumnHeaderIcon('Ascent Time')).toBe('elevation');
    expect(component.getColumnHeaderIcon('Descent Time')).toBe('elevation');
  });

  it('should provide icon mappings for requested environment metrics', () => {
    const component = new DataTypeIconComponent();

    expect(component.getColumnHeaderIcon('Average Absolute Pressure')).toBe('compress');
    expect(component.getColumnHeaderIcon('Minimum Absolute Pressure')).toBe('compress');
    expect(component.getColumnHeaderIcon('Maximum Absolute Pressure')).toBe('compress');
    expect(component.getColumnHeaderIcon('Average Grade')).toBe('tools_level');
    expect(component.getColumnHeaderIcon('Minimum Grade')).toBe('tools_level');
    expect(component.getColumnHeaderIcon('Maximum Grade')).toBe('tools_level');
  });

  it('should provide icon mappings for requested performance run-dynamics metrics', () => {
    const component = new DataTypeIconComponent();

    expect(component.getColumnHeaderIcon('Average Ground Contact Time')).toBe('step_over');
    expect(component.getColumnHeaderIcon('Minimum Ground Contact Time')).toBe('step_over');
    expect(component.getColumnHeaderIcon('Maximum Ground Contact Time')).toBe('step_over');
    expect(component.getColumnHeaderIcon(DataGroundContactTimePercentageAvg.type)).toBe('step_over');
    expect(component.getColumnHeaderIcon(DataGroundContactTimePercentageMin.type)).toBe('step_over');
    expect(component.getColumnHeaderIcon(DataGroundContactTimePercentageMax.type)).toBe('step_over');
    expect(component.getColumnHeaderIcon(DataRunningFlightTimeAvg.type)).toBe('step_over');
    expect(component.getColumnHeaderIcon(DataRunningFlightTimeMin.type)).toBe('step_over');
    expect(component.getColumnHeaderIcon(DataRunningFlightTimeMax.type)).toBe('step_over');
    expect(component.getColumnHeaderIcon(DataContactTimeToFlightTimeRatioAvg.type)).toBe('step_over');
    expect(component.getColumnHeaderIcon(DataContactTimeToFlightTimeRatioMin.type)).toBe('step_over');
    expect(component.getColumnHeaderIcon(DataContactTimeToFlightTimeRatioMax.type)).toBe('step_over');
    expect(component.getColumnHeaderIcon(DataImpactLoadingRateBalanceLeft.type)).toBe('step_over');
    expect(component.getColumnHeaderIcon(DataImpactLoadingRateBalanceRight.type)).toBe('step_over');
    expect(component.getColumnHeaderIcon(DataVerticalOscillation.type)).toBe('swap_vert');
    expect(component.getColumnHeaderIcon(DataVerticalOscillationAvg.type)).toBe('swap_vert');
    expect(component.getColumnHeaderIcon(DataVerticalOscillationMin.type)).toBe('swap_vert');
    expect(component.getColumnHeaderIcon(DataVerticalOscillationMax.type)).toBe('swap_vert');
    expect(component.getColumnHeaderIcon(DataVerticalOscillationBalanceLeft.type)).toBe('swap_vert');
    expect(component.getColumnHeaderIcon(DataVerticalOscillationBalanceRight.type)).toBe('swap_vert');
    expect(component.getColumnHeaderIcon('Vertical Oscillation')).toBe('swap_vert');
    expect(component.getColumnHeaderIcon('Average Vertical Ratio')).toBe('arrows_outward');
    expect(component.getColumnHeaderIcon('Average Leg Stiffness')).toBe('accessibility_new');
    expect(component.getColumnHeaderIcon(DataLegSpringStiffnessBalanceLeft.type)).toBe('accessibility_new');
    expect(component.getColumnHeaderIcon(DataLegSpringStiffnessBalanceRight.type)).toBe('accessibility_new');
    expect(component.getColumnHeaderIcon('Stance Time')).toBe('step_over');
    expect(component.getColumnHeaderIcon('Stance Time Balance Left')).toBe('step_over');
  });

  it('should provide icon mappings for grit and flow metrics', () => {
    const component = new DataTypeIconComponent();

    expect(component.getColumnHeaderIcon('Flow')).toBe('water');
    expect(component.getColumnHeaderIcon('Average Flow')).toBe('automation');
    expect(component.getColumnHeaderIcon('Avg Flow')).toBe('water');
    expect(component.getColumnHeaderIcon('Total Flow')).toBe('water');
    expect(component.getColumnHeaderIcon('Grit')).toBe('cheer');
    expect(component.getColumnHeaderIcon('Avg Grit')).toBe('cheer');
    expect(component.getColumnHeaderIcon('Total Grit')).toBe('cheer');
  });

  it('should provide icon mappings for FTP', () => {
    const component = new DataTypeIconComponent();

    expect(component.getColumnHeaderIcon('FTP')).toBe('recent_patient');
    expect(component.getColumnHeaderIcon('CriticalPower')).toBe('offline_bolt');
    expect(component.getColumnHeaderIcon('Power Normalized')).toBe('electric_bolt');
  });

  it('should provide icon mapping for Jump Count', () => {
    const component = new DataTypeIconComponent();

    expect(component.getColumnHeaderIcon(DataJumpCount.type)).toBe('123');
  });

  it('should provide icon mappings for jump stat families', () => {
    const component = new DataTypeIconComponent();

    expect(component.getColumnHeaderIcon(DataJumpDistance.type)).toBe('straighten');
    expect(component.getColumnHeaderIcon(DataJumpDistanceAvg.type)).toBe('straighten');
    expect(component.getColumnHeaderIcon(DataJumpDistanceMin.type)).toBe('straighten');
    expect(component.getColumnHeaderIcon(DataJumpDistanceMax.type)).toBe('straighten');
    expect(component.getColumnHeaderIcon(DataJumpHangTimeAvg.type)).toBe('timer_arrow_up');
    expect(component.getColumnHeaderIcon(DataJumpHangTimeMin.type)).toBe('timer_arrow_up');
    expect(component.getColumnHeaderIcon(DataJumpHangTimeMax.type)).toBe('timer_arrow_up');
    expect(component.getColumnHeaderIcon(DataJumpHeightAvg.type)).toBe('height');
    expect(component.getColumnHeaderIcon(DataJumpHeightMin.type)).toBe('height');
    expect(component.getColumnHeaderIcon(DataJumpHeightMax.type)).toBe('height');
    expect(component.getColumnHeaderIcon(DataJumpSpeedAvg.type)).toBe('speed');
    expect(component.getColumnHeaderIcon(DataJumpSpeedMin.type)).toBe('speed');
    expect(component.getColumnHeaderIcon(DataJumpSpeedMax.type)).toBe('speed');
    expect(component.getColumnHeaderIcon(DataJumpSpeedAvgKilometersPerHour.type)).toBe('speed');
    expect(component.getColumnHeaderIcon(DataJumpSpeedAvgMilesPerHour.type)).toBe('speed');
    expect(component.getColumnHeaderIcon(DataJumpSpeedAvgFeetPerSecond.type)).toBe('speed');
    expect(component.getColumnHeaderIcon(DataJumpSpeedAvgMetersPerMinute.type)).toBe('speed');
    expect(component.getColumnHeaderIcon(DataJumpSpeedAvgFeetPerMinute.type)).toBe('speed');
    expect(component.getColumnHeaderIcon(DataJumpSpeedAvgKnots.type)).toBe('speed');
    expect(component.getColumnHeaderIcon(DataJumpSpeedMinKilometersPerHour.type)).toBe('speed');
    expect(component.getColumnHeaderIcon(DataJumpSpeedMinMilesPerHour.type)).toBe('speed');
    expect(component.getColumnHeaderIcon(DataJumpSpeedMinFeetPerSecond.type)).toBe('speed');
    expect(component.getColumnHeaderIcon(DataJumpSpeedMinMetersPerMinute.type)).toBe('speed');
    expect(component.getColumnHeaderIcon(DataJumpSpeedMinFeetPerMinute.type)).toBe('speed');
    expect(component.getColumnHeaderIcon(DataJumpSpeedMinKnots.type)).toBe('speed');
    expect(component.getColumnHeaderIcon(DataJumpSpeedMaxKilometersPerHour.type)).toBe('speed');
    expect(component.getColumnHeaderIcon(DataJumpSpeedMaxMilesPerHour.type)).toBe('speed');
    expect(component.getColumnHeaderIcon(DataJumpSpeedMaxFeetPerSecond.type)).toBe('speed');
    expect(component.getColumnHeaderIcon(DataJumpSpeedMaxMetersPerMinute.type)).toBe('speed');
    expect(component.getColumnHeaderIcon(DataJumpSpeedMaxFeetPerMinute.type)).toBe('speed');
    expect(component.getColumnHeaderIcon(DataJumpSpeedMaxKnots.type)).toBe('speed');
    expect(component.getColumnHeaderIcon(DataJumpRotationsAvg.type)).toBe('autorenew');
    expect(component.getColumnHeaderIcon(DataJumpRotationsMin.type)).toBe('autorenew');
    expect(component.getColumnHeaderIcon(DataJumpRotationsMax.type)).toBe('autorenew');
    expect(component.getColumnHeaderIcon(DataJumpScoreAvg.type)).toBe('military_tech');
    expect(component.getColumnHeaderIcon(DataJumpScoreMin.type)).toBe('military_tech');
    expect(component.getColumnHeaderIcon(DataJumpScoreMax.type)).toBe('military_tech');
    expect(component.getColumnHeaderIcon('At')).toBe('schedule');
    expect(component.getColumnHeaderIcon('Jump Distance')).toBe('straighten');
    expect(component.getColumnHeaderIcon('Jump Height')).toBe('height');
    expect(component.getColumnHeaderIcon('Jump Hang Time')).toBe('timer_arrow_up');
    expect(component.getColumnHeaderIcon('Jump Speed')).toBe('speed');
    expect(component.getColumnHeaderIcon('Jump Rotations')).toBe('autorenew');
    expect(component.getColumnHeaderIcon('Jump Score')).toBe('military_tech');
  });

  it('should provide icon mapping for Avg VAM', () => {
    const component = new DataTypeIconComponent();

    expect(component.getColumnHeaderIcon('Avg VAM')).toBe('trending_up');
  });

  it('should provide icon mappings for GNSS and Stryd distance', () => {
    const component = new DataTypeIconComponent();

    expect(component.getColumnHeaderIcon('GNSS Distance')).toBe('satellite_alt');
    expect(component.getColumnHeaderIcon('Distance (Stryd)')).toBe('route');
  });

  it('should provide icon mappings for pace and grade adjusted pace metrics', () => {
    const component = new DataTypeIconComponent();

    expect(component.getColumnHeaderIcon(DataPaceAvg.type)).toBe('steps');
    expect(component.getColumnHeaderIcon('Effort Pace')).toBe('steps');
    expect(component.getColumnHeaderIcon(DataGradeAdjustedPaceAvg.type)).toBe('steps');
    expect(component.getColumnHeaderIcon('Minimum Grade Adjusted Pace')).toBe('steps');
    expect(component.getColumnHeaderIcon('Maximum Grade Adjusted Pace')).toBe('steps');
  });

  it('should provide icon mappings for respiration rate metrics', () => {
    const component = new DataTypeIconComponent();

    expect(component.getColumnHeaderIcon('Avg Respiration Rate')).toBe('pulmonology');
    expect(component.getColumnHeaderIcon('Min Respiration Rate')).toBe('pulmonology');
    expect(component.getColumnHeaderIcon('Max Respiration Rate')).toBe('pulmonology');
  });

  it('should provide icon mapping for anaerobic training effect', () => {
    const component = new DataTypeIconComponent();

    expect(component.getColumnHeaderIcon('Anaerobic Training Effect')).toBe('cardio_load');
  });

  it('should provide icon mappings for requested device metrics', () => {
    const component = new DataTypeIconComponent();

    expect(component.getColumnHeaderIcon('Average EVPE')).toBe('monitor_heart');
    expect(component.getColumnHeaderIcon('Average EHPE')).toBe('monitor_heart');
    expect(component.getColumnHeaderIcon('Average Satellite 5 Best SNR')).toBe('satellite_alt');
    expect(component.getColumnHeaderIcon('Average Number of Satellites')).toBe('satellite_alt');
    expect(component.getColumnHeaderIcon('Battery Charge')).toBe('battery_full');
    expect(component.getColumnHeaderIcon('Battery Consumption')).toBe('battery_alert');
    expect(component.getColumnHeaderIcon('Battery Current')).toBe('electric_bolt');
  });

  it('should provide icon mappings for physiological profile metrics', () => {
    const component = new DataTypeIconComponent();

    expect(component.getColumnHeaderIcon(DataEnergy.type)).toBe('metabolism');
    expect(component.getColumnHeaderIcon(DataMetabolicCalories.type)).toBe('metabolism');
    expect(component.getColumnHeaderIcon('Weight')).toBe('monitor_weight');
    expect(component.getColumnHeaderIcon('Height')).toBe('height');
    expect(component.getColumnHeaderIcon('Gender')).toBe('wc');
    expect(component.getColumnHeaderIcon('Fitness Age')).toBe('cake');
    expect(component.getColumnHeaderIcon('Age')).toBe('cake');
  });

  it('should provide icon mappings for stamina metrics', () => {
    const component = new DataTypeIconComponent();

    expect(component.getColumnHeaderIcon(DataStamina.type)).toBe('battery_full');
    expect(component.getColumnHeaderIcon(DataStaminaAvg.type)).toBe('battery_full');
    expect(component.getColumnHeaderIcon(DataStaminaMin.type)).toBe('battery_full');
    expect(component.getColumnHeaderIcon(DataStaminaMax.type)).toBe('battery_full');
    expect(component.getColumnHeaderIcon(DataPotentialStamina.type)).toBe('battery_charging_full');
    expect(component.getColumnHeaderIcon(DataPotentialStaminaAvg.type)).toBe('battery_charging_full');
    expect(component.getColumnHeaderIcon(DataPotentialStaminaMin.type)).toBe('battery_charging_full');
    expect(component.getColumnHeaderIcon(DataPotentialStaminaMax.type)).toBe('battery_charging_full');
    expect(component.getColumnHeaderIcon(DataBeginningPotentialStamina.type)).toBe('battery_charging_full');
    expect(component.getColumnHeaderIcon(DataEndingPotentialStamina.type)).toBe('battery_charging_full');
  });

  it('should provide icon mappings for swim length table columns', () => {
    const component = new DataTypeIconComponent();

    expect(component.getColumnHeaderIcon('#')).toBe('tag');
    expect(component.getColumnHeaderIcon('Lap')).toBe('linear_scale');
    expect(component.getColumnHeaderIcon('Split')).toBe('linear_scale');
    expect(component.getColumnHeaderIcon('Pool Length')).toBe('route');
    expect(component.getColumnHeaderIcon('Swim Pace')).toBe('pool');
    expect(component.getColumnHeaderIcon('Stroke')).toBe('pool');
    expect(component.getColumnHeaderIcon('Strokes')).toBe('front_hand');
    expect(component.getColumnHeaderIcon('SWOLF')).toBe('scoreboard');
  });
});
