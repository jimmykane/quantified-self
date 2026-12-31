import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA, SimpleChange } from '@angular/core';
import {
  ActivityTypes,
  DataDepthAvg,
  DataDepthAvgFeet,
  DataDistance,
  DataDiveAscentRateAvg,
  DataDiveAscentRateAvgFeetPerSecond,
  DataHeartRateAvg,
  DataHeartRateMax,
  DataHeartRateMin,
  DataPowerAvg,
  DataPowerMax,
  DataPowerMin,
  DataSpeedAvgKilometersPerHour,
  DataSwimDistance,
  DistanceUnits,
  DynamicDataLoader,
  SwimPaceUnits,
} from '@sports-alliance/sports-lib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HeaderStatsComponent } from './header-stats.component';
import { MatTooltip, MatTooltipModule } from '@angular/material/tooltip';
import { MatChipsModule } from '@angular/material/chips';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { By } from '@angular/platform-browser';
import { DataRRArtifactCount, DataRRArtifactPercentage } from '@sports-alliance/sports-lib/metrics';
import { RR_STAT_TOOLTIPS } from '../../constants/rr-metrics';
import { getDefaultUserUnitSettings } from '@shared/unit-aware-display';
import { BreakpointObserver } from '@angular/cdk/layout';
import { of } from 'rxjs';

const createStat = (type: string, displayType: string, displayValue: string, displayUnit = '') => {
  return {
    getType: () => type,
    getDisplayType: () => displayType,
    getDisplayValue: () => displayValue,
    getDisplayUnit: () => displayUnit,
  } as any;
};

describe('HeaderStatsComponent', () => {
  let component: HeaderStatsComponent;
  let fixture: ComponentFixture<HeaderStatsComponent>;

  const applyChanges = (componentToUpdate: HeaderStatsComponent) => {
    componentToUpdate.ngOnChanges({
      statsToShow: new SimpleChange(null, componentToUpdate.statsToShow, true),
      stats: new SimpleChange(null, componentToUpdate.stats, true),
      layout: new SimpleChange(null, componentToUpdate.layout, true),
      unitSettings: new SimpleChange(null, componentToUpdate.unitSettings, true),
      showDiff: new SimpleChange(null, componentToUpdate.showDiff, true),
      diffByType: new SimpleChange(null, componentToUpdate.diffByType, true),
      singleValueTypes: new SimpleChange(null, componentToUpdate.singleValueTypes, true),
      activityTypes: new SimpleChange(null, componentToUpdate.activityTypes, true),
    });
    fixture.detectChanges();
  };

  beforeEach(async () => {
    vi.spyOn(DynamicDataLoader, 'getUnitBasedDataFromDataInstance').mockImplementation((stat: any) => [stat]);

    await TestBed.configureTestingModule({
      declarations: [HeaderStatsComponent],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();

    fixture = TestBed.createComponent(HeaderStatsComponent);
    component = fixture.componentInstance;
    component.unitSettings = {} as any;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should combine avg/min/max into one grid card', () => {
    component.layout = 'grid';
    component.statsToShow = [DataPowerAvg.type];
    component.stats = [
      createStat(DataPowerAvg.type, 'Average Power', '250', 'W'),
      createStat(DataPowerMin.type, 'Minimum Power', '120', 'W'),
      createStat(DataPowerMax.type, 'Maximum Power', '680', 'W'),
    ];

    applyChanges(component);

    expect(component.displayedStatCards.length).toBe(1);
    expect(component.displayedStatCards[0].label).toBe('Power');
    expect(component.displayedStatCards[0].valueItems.map(item => item.type)).toEqual([
      DataPowerAvg.type,
      DataPowerMin.type,
      DataPowerMax.type,
    ]);
  });

  it('should pull full family when only one family member is requested', () => {
    component.layout = 'grid';
    component.statsToShow = [DataPowerMin.type];
    component.stats = [
      createStat(DataPowerAvg.type, 'Average Power', '250', 'W'),
      createStat(DataPowerMin.type, 'Minimum Power', '120', 'W'),
      createStat(DataPowerMax.type, 'Maximum Power', '680', 'W'),
    ];

    applyChanges(component);

    expect(component.displayedStatCards.length).toBe(1);
    expect(component.displayedStatCards[0].valueItems.map(item => item.key)).toEqual(['AVG', 'MIN', 'MAX']);
  });

  it('should render only available family values when one is missing', () => {
    component.layout = 'grid';
    component.statsToShow = [DataPowerAvg.type];
    component.stats = [
      createStat(DataPowerAvg.type, 'Average Power', '250', 'W'),
      createStat(DataPowerMax.type, 'Maximum Power', '680', 'W'),
    ];

    applyChanges(component);

    expect(component.displayedStatCards.length).toBe(1);
    expect(component.displayedStatCards[0].valueItems.map(item => item.key)).toEqual(['AVG', 'MAX']);
  });

  it('should provide diff for each composite row when present', () => {
    component.layout = 'grid';
    component.showDiff = true;
    component.diffByType = new Map([
      [DataPowerAvg.type, { display: '10 W', percent: 4.0, color: '#0f0' }],
      [DataPowerMin.type, { display: '5 W', percent: 2.0, color: '#0f0' }],
      [DataPowerMax.type, { display: '20 W', percent: 3.0, color: '#0f0' }],
    ]);
    component.statsToShow = [DataPowerAvg.type];
    component.stats = [
      createStat(DataPowerAvg.type, 'Average Power', '250', 'W'),
      createStat(DataPowerMin.type, 'Minimum Power', '120', 'W'),
      createStat(DataPowerMax.type, 'Maximum Power', '680', 'W'),
    ];

    applyChanges(component);

    const card = component.displayedStatCards[0];
    card.valueItems.forEach((item) => {
      expect(component.getDiffForType(item.type)).toBeTruthy();
    });
  });

  it('should keep condensed mode stat expansion unchanged', () => {
    component.layout = 'condensed';
    component.statsToShow = [DataPowerAvg.type];
    component.stats = [
      createStat(DataPowerAvg.type, 'Average Power', '250', 'W'),
      createStat(DataPowerMin.type, 'Minimum Power', '120', 'W'),
      createStat(DataPowerMax.type, 'Maximum Power', '680', 'W'),
    ];

    applyChanges(component);

    expect(component.displayedStats.map(stat => stat.getType())).toEqual([DataPowerAvg.type]);
  });

  it('should keep configured single-value types as single cards', () => {
    component.layout = 'grid';
    component.singleValueTypes = [DataHeartRateAvg.type];
    component.statsToShow = [DataHeartRateAvg.type];
    component.stats = [
      createStat(DataHeartRateAvg.type, 'Average Heart Rate', '152', 'bpm'),
      createStat(DataHeartRateMin.type, 'Minimum Heart Rate', '98', 'bpm'),
      createStat(DataHeartRateMax.type, 'Maximum Heart Rate', '183', 'bpm'),
    ];

    applyChanges(component);

    expect(component.displayedStatCards.length).toBe(1);
    expect(component.displayedStatCards[0].isComposite).toBe(false);
    expect(component.displayedStatCards[0].valueItems.map(item => item.type)).toEqual([DataHeartRateAvg.type]);
  });

  it('should normalize unit-derived labels while keeping non-unit labels unchanged', () => {
    const derived = createStat(
      DataSpeedAvgKilometersPerHour.type,
      'Average speed in kilometers per hour',
      '31',
      'km/h'
    );

    const nonDerived = createStat(DataPowerAvg.type, 'Average Power', '250', 'W');

    expect(component.getNormalizedStatLabel(derived)).toBe('Average Speed');
    expect(component.getNormalizedStatLabel(nonDerived)).toBe('Average Power');
  });

  it('updates optional context labels without changing values or the default label', () => {
    const stat = createStat(DataPowerAvg.type, 'Average Power', '250', 'W');
    component.statsToShow = [DataPowerAvg.type]; component.stats = [stat];
    component.singleValueTypes = [DataPowerAvg.type];
    applyChanges(component);
    expect(component.displayedStatCards[0].label).toBe('Average Power');
    component.statLabels = { [DataPowerAvg.type]: 'Recorded power' };
    component.ngOnChanges({ statLabels: new SimpleChange(undefined, component.statLabels, false) });
    expect(component.displayedStatCards[0].label).toBe('Recorded power');
    expect(component.getNormalizedStatLabel(stat)).toBe('Recorded power');
    expect(component.displayedStatCards[0].valueItems[0].displayValue).toBe('250');
    component.statLabels = undefined;
    component.ngOnChanges({ statLabels: new SimpleChange({}, undefined, false) });
    expect(component.displayedStatCards[0].label).toBe('Average Power');
  });

  it('should hide NaN values from cards and remove single-value cards that only contain NaN', () => {
    component.layout = 'grid';
    component.statsToShow = [DataPowerAvg.type, DataHeartRateAvg.type];
    component.stats = [
      createStat(DataPowerAvg.type, 'Average Power', 'NaN', 'W'),
      createStat(DataPowerMin.type, 'Minimum Power', '120', 'W'),
      createStat(DataPowerMax.type, 'Maximum Power', '680', 'W'),
      createStat(DataHeartRateAvg.type, 'Average Heart Rate', 'NaN', 'bpm'),
    ];

    applyChanges(component);

    expect(component.displayedStatCards.length).toBe(1);
    expect(component.displayedStatCards[0].label).toBe('Power');
    expect(component.displayedStatCards[0].valueItems.map(item => item.key)).toEqual(['MIN', 'MAX']);
  });

  it('should hide NaN diffs for display and composite visibility checks', () => {
    component.layout = 'grid';
    component.showDiff = true;
    component.diffByType = new Map([
      [DataPowerAvg.type, { display: 'NaN', percent: NaN, color: '#0f0' }],
      [DataPowerMin.type, { display: '5 W', percent: 2, color: '#0f0' }],
    ]);
    component.statsToShow = [DataPowerAvg.type];
    component.stats = [
      createStat(DataPowerAvg.type, 'Average Power', '250', 'W'),
      createStat(DataPowerMin.type, 'Minimum Power', '120', 'W'),
      createStat(DataPowerMax.type, 'Maximum Power', '680', 'W'),
    ];

    applyChanges(component);

    const card = component.displayedStatCards[0];
    expect(component.getDiffForType(DataPowerAvg.type)).toBeNull();
    expect(component.getDiffForType(DataPowerMin.type)).toBeTruthy();
    expect(component.hasCompositeDiff(card)).toBe(true);
  });

  it('should strip trailing units from composite delta display', () => {
    expect(component.getCompositeDeltaDisplay('10 W', 'W')).toBe('10');
    expect(component.getCompositeDeltaDisplay('10w', 'W')).toBe('10');
    expect(component.getCompositeDeltaDisplay('10', 'W')).toBe('10');
  });

  it('shows swimming header cards in yards with the first swim-pace preference', () => {
    component.layout = 'grid';
    component.activityTypes = [ActivityTypes.Swimming];
    component.unitSettings = { swimPaceUnits: [SwimPaceUnits.MinutesPer100Yard] } as any;
    component.statsToShow = [DataDistance.type];
    component.stats = [new DataDistance(91.44)];
    applyChanges(component);
    expect(component.displayedStatCards[0].valueItems[0]).toMatchObject({ displayValue: '100', displayUnit: 'yd' });
  });

  it('should keep swimming distance summary cards in meters with miles distance preference', () => {
    component.layout = 'grid';
    component.activityTypes = [ActivityTypes.Swimming];
    component.unitSettings = { distanceUnits: DistanceUnits.Miles } as any;
    component.statsToShow = [DataDistance.type];
    component.stats = [new DataDistance(1500)];

    applyChanges(component);

    expect(component.displayedStatCards).toHaveLength(1);
    expect(component.displayedStatCards[0].label).toBe(DataDistance.type);
    const expectedDistance = new DataSwimDistance(1500);
    expect(component.displayedStatCards[0].valueItems[0]).toEqual(expect.objectContaining({
      type: DataDistance.type,
      displayType: DataDistance.type,
      displayValue: `${expectedDistance.getDisplayValue()}`,
      displayUnit: 'm',
    }));
  });

  it('should display dive summaries with the source precision and selected dive unit family', () => {
    vi.mocked(DynamicDataLoader.getUnitBasedDataFromDataInstance).mockRestore();
    component.layout = 'grid';
    component.unitSettings = { swimPaceUnits: [SwimPaceUnits.MinutesPer100Yard] } as any;
    component.statsToShow = [DataDepthAvg.type, DataDiveAscentRateAvg.type];
    component.stats = [new DataDepthAvg(3.86), new DataDiveAscentRateAvg(0.044)];

    applyChanges(component);

    const valueItems = component.displayedStatCards.flatMap(card => card.valueItems);
    expect(valueItems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: DataDepthAvgFeet.type,
          displayType: DataDepthAvg.type,
          displayValue: '12.664',
          displayUnit: 'ft',
        }),
        expect.objectContaining({
          type: DataDiveAscentRateAvgFeetPerSecond.type,
          displayType: DataDiveAscentRateAvg.type,
          displayValue: '0.144',
          displayUnit: 'ft/s',
        }),
      ]),
    );
  });

});

describe('condensed artifact tooltips', () => {
  it('uses the artifact explanation on chips while retaining ordinary labels and canonical zero values', async () => {
    await TestBed.configureTestingModule({
      declarations: [HeaderStatsComponent], imports: [MatTooltipModule, MatChipsModule, NoopAnimationsModule], schemas: [NO_ERRORS_SCHEMA],
      providers: [{ provide: BreakpointObserver, useValue: { observe: () => of({ matches: false, breakpoints: {} }), isMatched: () => false } }],
    }).compileComponents();
    const fixture = TestBed.createComponent(HeaderStatsComponent);
    fixture.componentRef.setInput('layout', 'condensed');
    fixture.componentRef.setInput('unitSettings', getDefaultUserUnitSettings());
    fixture.componentRef.setInput('statsToShow', [DataRRArtifactPercentage.type, DataRRArtifactCount.type, DataHeartRateAvg.type]);
    fixture.componentRef.setInput('stats', [new DataRRArtifactPercentage(0), new DataRRArtifactCount(0), new DataHeartRateAvg(100)]);
    fixture.detectChanges();
    const chips = fixture.debugElement.queryAll(By.directive(MatTooltip));
    expect(chips.map(chip => chip.injector.get(MatTooltip).message)).toEqual([
      RR_STAT_TOOLTIPS[DataRRArtifactPercentage.type], RR_STAT_TOOLTIPS[DataRRArtifactCount.type], 'Average Heart Rate',
    ]);
    expect(chips[0].nativeElement.textContent).toContain('0.0 %');
    expect(chips[1].nativeElement.textContent).toContain('0');
  });
});
