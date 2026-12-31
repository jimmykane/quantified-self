import { NO_ERRORS_SCHEMA } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { BreakpointObserver } from '@angular/cdk/layout';
import {
  ActivityInterface,
  DynamicDataLoader,
  EventInterface,
  UserUnitSettingsInterface,
} from '@sports-alliance/sports-lib';
import { MatSortModule, Sort } from '@angular/material/sort';
import { MatTableModule } from '@angular/material/table';
import { MatTabsModule } from '@angular/material/tabs';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { EventCardJumpsComponent } from './event.card.jumps.component';
import { getLocalDateTimeFormatter } from '../../../helpers/date-time-format.helper';
import { of } from 'rxjs';

function createStat(displayValue: string, displayUnit = '', numericValue?: number): any {
  return {
    getDisplayValue: vi.fn(() => displayValue),
    getDisplayUnit: vi.fn(() => displayUnit),
    getValue: vi.fn(() => numericValue),
  };
}

function createJumpEvent(timestamp: number, overrides: Record<string, unknown> = {}): any {
  return {
    timestamp,
    jumpData: {
      distance: createStat('10', 'm', 10),
      score: createStat('8.2', '', 8.2),
      ...overrides,
    },
  };
}

function createActivity(activityID: string, activityType: string, events: any[]): ActivityInterface {
  return {
    type: activityType,
    creator: {
      name: `${activityType} Device`,
      swInfo: '1.0.0',
    },
    getID: () => activityID,
    getAllEvents: () => events,
  } as unknown as ActivityInterface;
}

describe('EventCardJumpsComponent', () => {
  let component: EventCardJumpsComponent;
  let fixture: ComponentFixture<EventCardJumpsComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      declarations: [EventCardJumpsComponent],
      imports: [CommonModule, MatTableModule, MatSortModule, MatTabsModule],
      providers: [
        { provide: BreakpointObserver, useValue: { observe: () => of({ matches: false, breakpoints: {} }) } },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();

    fixture = TestBed.createComponent(EventCardJumpsComponent);
    component = fixture.componentInstance;
    component.event = { isMerge: false } as EventInterface;
    component.unitSettings = {} as UserUnitSettingsInterface;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders one jump activity directly without a redundant activity tab', () => {
    const jumpActivity = createActivity('activity-1', 'Running', [createJumpEvent(90)]);
    const noJumpActivity = createActivity('activity-2', 'Cycling', []);

    component.selectedActivities = [jumpActivity, noJumpActivity];
    component.ngOnChanges();
    fixture.detectChanges();

    expect(component.activitiesWithJumps).toEqual([jumpActivity]);
    expect(fixture.nativeElement.querySelector('mat-tab-group')).toBeNull();
    expect(fixture.nativeElement.querySelectorAll('table')).toHaveLength(1);
    expect(fixture.nativeElement.querySelector('table')?.getAttribute('aria-label')).toBe('Running jumps');
    expect(fixture.nativeElement.querySelector('.jump-activity-label')?.textContent?.trim()).toBe('Running');
  });

  it('keeps activity tabs when multiple selected activities contain jumps', () => {
    const running = createActivity('running', 'Running', [createJumpEvent(90)]);
    const cycling = createActivity('cycling', 'Cycling', [createJumpEvent(120)]);
    const noJumps = createActivity('empty', 'Hiking', []);
    component.selectedActivities = [running, noJumps, cycling];
    component.ngOnChanges();
    fixture.detectChanges();

    expect(component.activitiesWithJumps).toEqual([running, cycling]);
    const tabs = [...fixture.nativeElement.querySelectorAll('[role="tab"]')] as HTMLElement[];
    expect(tabs.map(tab => tab.textContent?.trim())).toEqual(['Running 1', 'Cycling 2']);

    component.selectedActivities = [cycling];
    component.ngOnChanges();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('mat-tab-group')).toBeNull();
    expect(fixture.nativeElement.querySelector('table')?.getAttribute('aria-label')).toBe('Cycling jumps');
    expect(fixture.nativeElement.querySelector('.jump-activity-label')).toBeNull();
  });

  it('keeps stable jump activity view keys when activity instances are rebuilt', () => {
    const firstActivity = createActivity('activity-1', 'Running', [createJumpEvent(90)]);

    component.selectedActivities = [firstActivity];
    component.ngOnChanges();

    const firstKey = component.jumpActivityViews[0]?.key;
    const rebuiltActivity = createActivity('activity-1', 'Running', [createJumpEvent(95)]);

    component.selectedActivities = [rebuiltActivity];
    component.ngOnChanges();

    expect(component.jumpActivityViews[0]?.key).toBe(firstKey);
    expect(component.jumpActivityViews[0]?.activity).toBe(rebuiltActivity);
  });

  it('uses the stats-grid performance icon for the jumps section header', () => {
    const jumpActivity = createActivity('activity-1', 'Skiing', [createJumpEvent(90)]);

    component.selectedActivities = [jumpActivity];
    component.ngOnChanges();
    fixture.detectChanges();

    const sectionHeader = fixture.nativeElement.querySelector('app-event-section-header');
    expect(sectionHeader?.getAttribute('icon')).toBe('monitoring');
  });

  it('shows all supported jump columns when values exist', () => {
    const jumpActivity = createActivity('activity-1', 'Snowboarding', [createJumpEvent(120, {
      height: createStat('3.1', 'm', 3.1),
      hang_time: { getDisplayValue: vi.fn(() => '01.2s') },
      speed: createStat('12.4', 'm/s', 12.4),
      rotations: createStat('1.5', '', 1.5),
    })]);

    component.selectedActivities = [jumpActivity];
    component.ngOnChanges();

    const columns = component.getColumns(jumpActivity);
    expect(columns).toEqual([
      '#',
      'At',
      'Jump Distance',
      'Jump Height',
      'Jump Hang Time',
      'Jump Speed',
      'Jump Rotations',
      'Jump Score',
    ]);
    fixture.detectChanges();
    const table = fixture.nativeElement.querySelector('table');
    expect(table.getAttribute('aria-label')).toBe('Snowboarding jumps');
    expect(table.querySelectorAll('th')).toHaveLength(columns.length);
    const cells = table.querySelectorAll('td');
    expect(cells).toHaveLength(columns.length);
    expect(cells[0].textContent.trim()).toBe('1');
    expect(cells[1].textContent.trim()).toBe(component.getDataSource(jumpActivity)!.data[0].At);
  });

  it('hides the rotations column when no jump row has rotations', () => {
    const jumpActivity = createActivity('activity-1', 'Kitesurfing', [
      createJumpEvent(75, {
        height: createStat('2.0', 'm', 2),
        hang_time: { getDisplayValue: vi.fn(() => '00.9s') },
      }),
      createJumpEvent(110, {
        speed: createStat('10.8', 'm/s', 10.8),
      }),
    ]);

    component.selectedActivities = [jumpActivity];
    component.ngOnChanges();

    const columns = component.getColumns(jumpActivity);
    expect(columns.includes('Jump Rotations')).toBe(false);
  });

  it('sorts visible jump columns by their numeric values instead of formatted unit text', () => {
    const jumpActivity = createActivity('activity-1', 'Snowboarding', [
      createJumpEvent(120, { distance: createStat('9.8', 'm', 9.8) }),
      createJumpEvent(60, { distance: createStat('12.1', 'm', 12.1) }),
      createJumpEvent(180, { distance: createStat('3.4', 'm', 3.4) }),
    ]);

    component.selectedActivities = [jumpActivity];
    component.ngOnChanges();

    const dataSource = component.getDataSource(jumpActivity)!;
    component.sortRows(dataSource, { active: 'Jump Distance', direction: 'asc' } as Sort);

    expect(dataSource.data.map(row => row['Jump Distance'])).toEqual(['3.4 m', '9.8 m', '12.1 m']);

    component.sortRows(dataSource, { active: 'At', direction: 'desc' } as Sort);

    expect(dataSource.data.map(row => row.sortValues.At)).toEqual([180, 120, 60]);

    fixture.detectChanges();
    fixture.nativeElement.querySelector('th[aria-label="Sort by Jump Distance"]').click();
    fixture.detectChanges();
    expect(dataSource.data.map(row => row['Jump Distance'])).toEqual(['3.4 m', '9.8 m', '12.1 m']);
  });

  it('preserves second-level precision for absolute jump timestamps', () => {
    const timestamp = Date.UTC(2026, 8, 21, 10, 11, 12);
    const jumpActivity = createActivity('activity-1', 'Snowboarding', [createJumpEvent(timestamp)]);

    component.selectedActivities = [jumpActivity];
    component.ngOnChanges();

    expect(component.getDataSource(jumpActivity)?.data[0]?.At)
      .toBe(getLocalDateTimeFormatter().format(new Date(timestamp)));
  });

  it('keeps rows without a sortable value after rows with data in either direction', () => {
    const jumpActivity = createActivity('activity-1', 'Snowboarding', [
      createJumpEvent(120, { height: createStat('2.2', 'm', 2.2) }),
      createJumpEvent(60, { height: undefined }),
      createJumpEvent(180, { height: createStat('1.4', 'm', 1.4) }),
    ]);

    component.selectedActivities = [jumpActivity];
    component.ngOnChanges();

    const dataSource = component.getDataSource(jumpActivity)!;
    component.sortRows(dataSource, { active: 'Jump Height', direction: 'desc' } as Sort);

    expect(dataSource.data.map(row => row['Jump Height'])).toEqual(['2.2 m', '1.4 m', '']);
  });

  it('ignores malformed jump-like events with empty jumpData payloads', () => {
    const jumpActivity = createActivity('activity-1', 'Kitesurfing', [
      { timestamp: 20, jumpData: null },
      { timestamp: 22, jumpData: '' },
    ]);

    component.selectedActivities = [jumpActivity];
    component.ngOnChanges();

    expect(component.activitiesWithJumps).toEqual([]);
    expect(component.getDataSource(jumpActivity)).toBeUndefined();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-event-section-header')).toBeNull();
    expect(fixture.nativeElement.querySelector('table')).toBeNull();
  });

  it('formats unit-based jump values using converted user unit preferences', () => {
    const distanceStat = createStat('10', 'm', 10);
    const speedStat = createStat('10', 'm/s', 10);
    const heightStat = createStat('2', 'm', 2);

    const jumpActivity = createActivity('activity-1', 'Skiing', [createJumpEvent(50, {
      distance: distanceStat,
      height: heightStat,
      speed: speedStat,
    })]);

    vi.spyOn(DynamicDataLoader, 'getUnitBasedDataFromDataInstance').mockImplementation((stat: any) => {
      if (stat === distanceStat) {
        return [createStat('32.8', 'ft', 32.8)];
      }

      if (stat === heightStat) {
        return [createStat('6.6', 'ft', 6.6)];
      }

      if (stat === speedStat) {
        return [createStat('22.4', 'mph', 22.4)];
      }

      return [stat];
    });

    component.selectedActivities = [jumpActivity];
    component.ngOnChanges();

    const row = component.getDataSource(jumpActivity)?.data?.[0];
    expect(row?.['Jump Distance']).toBe('32.8 ft');
    expect(row?.['Jump Height']).toBe('6.6 ft');
    expect(row?.['Jump Speed']).toBe('22.4 mph');
  });

  it('falls back to raw jump stat display values when conversion fails', () => {
    const distanceStat = createStat('10', 'm', 10);

    const jumpActivity = createActivity('activity-1', 'Skiing', [createJumpEvent(50, {
      distance: distanceStat,
    })]);

    vi.spyOn(DynamicDataLoader, 'getUnitBasedDataFromDataInstance').mockImplementation(() => {
      throw new Error('conversion failed');
    });

    component.selectedActivities = [jumpActivity];
    component.ngOnChanges();

    const row = component.getDataSource(jumpActivity)?.data?.[0];
    expect(row?.['Jump Distance']).toBe('10 m');
  });
});
