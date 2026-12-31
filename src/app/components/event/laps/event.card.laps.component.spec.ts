import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, NO_ERRORS_SCHEMA, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatMenuModule } from '@angular/material/menu';
import { MatDialogModule } from '@angular/material/dialog';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatTableModule } from '@angular/material/table';
import { MatSelectionListChange } from '@angular/material/list';
import {
    ActivityInterface,
    ActivityTypes,
    DataDistance,
    DataActiveLap,
    DataActiveLengths,
    DataDuration,
    DataHeartRateMax,
    DataHeartRate,
    DataPowerAvg,
    DataJumpHangTimeMax,
    DataHeartRateAvg,
    DataHeartRateMin,
    DataPaceAvg,
    DataSpeedAvg,
    DataSpeedMax,
    DataSpeedMin,
    DataStrokeRate,
    DataSwimPaceAvg,
    DataTotalCycles,
    DistanceUnits,
    EventImporterJSON,
    EventInterface,
    FileType,
    LapInterface,
    LapJSONInterface,
    LapTypes,
    Privacy,
    SpeedUnits,
    Stream,
    SwimPaceUnits,
    UserUnitSettingsInterface
} from '@sports-alliance/sports-lib';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { vi } from 'vitest';
import { EventCardLapsComponent } from './event.card.laps.component';
import { AppEventColorService } from '../../../services/color/app.event.color.service';
import { AppUserSettingsQueryService } from '../../../services/app.user-settings-query.service';
import { MatSnackBar } from '@angular/material/snack-bar';
import { EVENT_LAP_STROKE_COLUMN, normalizeEventDetailsSettings } from '../../../helpers/event-lap-table-columns.helper';
import { getDefaultUserUnitSettings } from '../../../../../shared/unit-aware-display';
import { AppHapticsService } from '../../../services/app.haptics.service';
import { HapticTapDirective } from '../../../directives/haptic-tap.directive';
import { EVENT_LAP_STROKES_COLUMN, EVENT_LAP_SWOLF_COLUMN } from '../../../helpers/event-swim-analytics.helper';
import { createSwimIntervalFixture } from '../../../helpers/event-swim-interval.test-fixtures';
import { getSwimLapLengths } from '../../../helpers/event-swim-length.helper';
import { createNominalYardPoolFixture } from '../../../helpers/event-swim-distance-display.test-fixtures';
import { requireTestElement } from '../../../test-support/dom-elements';

function createActivity(laps: LapInterface[]): ActivityInterface {
    return {
        type: 'Running',
        getID: () => 'activity-1',
        getLaps: () => laps,
    } as ActivityInterface;
}

function createHydratedActivity(laps: LapJSONInterface[]): ActivityInterface {
    return EventImporterJSON.getActivityFromJSON({
        name: null, startDate: 0, endDate: 600_000, type: ActivityTypes.MountainBiking,
        powerMeter: false, trainer: false, creator: { name: 'Test', devices: [] },
        stats: { [DataDuration.type]: 600, [DataDistance.type]: 2000 },
        laps, streams: [], intensityZones: [], events: [],
    });
}

function createRenderableLap(type: LapTypes): LapInterface {
    return {
        type,
        getStatsAsArray: () => [],
        getStat: () => undefined,
        getDuration: () => ({
            getDisplayValue: () => '00:10',
            getStopwatchDisplayValue: () => '0:12.85',
        }),
    } as unknown as LapInterface;
}

function createLapColumnSelectionChange(
    metricTypes: string[],
    selected = true,
): MatSelectionListChange {
    return {
        options: metricTypes.map((value) => ({ value, selected })),
    } as unknown as MatSelectionListChange;
}

function createRestActivity(durations: number[], heartRates: (number | undefined)[] = [], withLengths = false): ActivityInterface {
    let startDate = 0;

    const laps = durations.map((duration, index) => {
        const endDate = startDate + Math.round(duration * 1000);

        const row = { lapId: index + 1, startDate, endDate, startIndex: 0, endIndex: 0, type: LapTypes.Manual,
            stats: { [DataDuration.type]: duration, [DataDistance.type]: 0, [DataActiveLap.type]: false,
                ...(heartRates[index] === undefined ? {} : { [DataHeartRateAvg.type]: heartRates[index] }),
                [DataHeartRateMax.type]: 150 + index } };

        startDate = endDate;

        return row;
    });

    const activity = EventImporterJSON.getActivityFromJSON({
        name: null, startDate: 0, endDate: startDate, type: ActivityTypes.Swimming,
        powerMeter: false, trainer: false, creator: { name: 'Test', devices: [] },
        stats: { [DataDuration.type]: durations.reduce((a, b) => a + b, 0), [DataDistance.type]: 0 },
        laps, streams: [], intensityZones: [], events: [],
        swimLengths: withLengths ? laps.map((lap, index) => ({
            index: index + 1, lapIndex: index + 1, startDate: lap.startDate, endDate: lap.endDate,
            type: 'idle', stroke: null, strokes: 0, elapsedTime: durations[index], timerTime: durations[index],
            distance: 0, poolLength: 25, avgSpeed: 0, avgCadence: 0, avgHeartRate: null, maxHeartRate: null,
            swolf: null, calories: null,
        })) : [],
    });

    activity.setID('rest-activity');

    return activity;
}

describe('EventCardLapsComponent', () => {
    let component: EventCardLapsComponent;
    let fixture: ComponentFixture<EventCardLapsComponent>;
    let eventDetailsSettings: ReturnType<typeof signal>;
    let updateLapTableColumns: ReturnType<typeof vi.fn>;
    let snackBar: { open: ReturnType<typeof vi.fn> };
    let haptics: { selection: ReturnType<typeof vi.fn>; success: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };

    describe('table state and rendering', () => {
    beforeEach(async () => {
        eventDetailsSettings = signal(normalizeEventDetailsSettings(null));
        updateLapTableColumns = vi.fn().mockResolvedValue(undefined);
        snackBar = { open: vi.fn() };
        haptics = { selection: vi.fn(), success: vi.fn(), error: vi.fn() };
        await TestBed.configureTestingModule({
            imports: [CommonModule, MatCheckboxModule, MatMenuModule, MatDialogModule, MatTableModule, MatButtonToggleModule],
            declarations: [EventCardLapsComponent, HapticTapDirective],
            providers: [
                { provide: AppEventColorService, useValue: {} },
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn(), detectChanges: vi.fn() } },
                {
                    provide: AppUserSettingsQueryService,
                    useValue: { eventDetailsSettings, updateLapTableColumns },
                },
                { provide: MatSnackBar, useValue: snackBar },
                { provide: AppHapticsService, useValue: haptics },
            ],
            schemas: [NO_ERRORS_SCHEMA],
        }).compileComponents();

        fixture = TestBed.createComponent(EventCardLapsComponent);
        component = fixture.componentInstance;
        component.selectedActivities = [] as ActivityInterface[];
        component.unitSettings = {} as UserUnitSettingsInterface;
        component.event = { getActivities: () => [] } as EventInterface;
        fixture.detectChanges();
    });

    it('defaults overlapping swim laps to one complete interval table and switches back through the real control', () => {
        const activity = createSwimIntervalFixture();
        activity.setID('synthetic-swim');
        const source = JSON.stringify(activity.toJSON());
        component.selectedActivities = [activity];
        component.event = { getActivities: () => [activity] } as EventInterface;
        component.ngOnChanges();
        fixture.detectChanges();
        expect(component.hasSwimIntervals).toBe(true);
        expect(component.availableLapTypes).toEqual([LapTypes.Interval]);
        expect(fixture.nativeElement.querySelector('.lap-type-tabs')).toBeNull();
        const table = component.lapTableGroups[0].tables[0];
        const rows = table.dataSource.data.filter(row => !row.isLapAverage);
        expect(rows.map(row => row[EVENT_LAP_STROKES_COLUMN])).toEqual(['53', '', '8', '', '28']);
        expect(rows.map(row => row[EVENT_LAP_STROKE_COLUMN])).toEqual(['Freestyle', '', 'Butterfly', '', 'Mixed']);
        expect(rows.map(row => row.isRest)).toEqual([false, true, false, true, false]);
        expect(haptics.selection).not.toHaveBeenCalled();
        expect(fixture.nativeElement.querySelector('.swim-swolf-heading').getAttribute('aria-label')).toContain('SWOLF (25 m).');
        component.toggleLapLengths(rows[0]);
        component.toggleLapSelection(table, rows[0]);
        component.unitSettings = { ...getDefaultUserUnitSettings(), swimPaceUnits: [SwimPaceUnits.MinutesPer100Yard] };
        component.ngOnChanges();
        fixture.detectChanges();
        const refreshed = component.lapTableGroups[0].tables[0];
        const first = refreshed.dataSource.data.find(row => !row.isLapAverage)!;
        expect(first.lengthsExpanded).toBe(true);
        expect(fixture.nativeElement.querySelector('.swim-swolf-heading').getAttribute('aria-label')).toContain('SWOLF (25 yd).');
        expect(refreshed.selectedCount).toBe(1);
        expect(getSwimLapLengths(refreshed.activity).get(first.lap)?.map(length => length.index)).toEqual([1, 2, 3, 4]);
        haptics.selection.mockClear();
        fixture.nativeElement.querySelectorAll('mat-button-toggle button')[1].click();
        fixture.detectChanges();
        expect(component.showOriginalLaps()).toBe(true);
        expect(component.availableLapTypes).toEqual([LapTypes.FitnessEquipment, LapTypes.Manual]);
        expect(component.lapTableGroups.every(group => group.tables[0].selectedCount === 0)).toBe(true);
        expect(haptics.selection).toHaveBeenCalledTimes(1);
        component.setOriginalLaps(true);
        expect(haptics.selection).toHaveBeenCalledTimes(1);
        fixture.nativeElement.querySelectorAll('mat-button-toggle button')[0].click();
        fixture.detectChanges();
        expect(component.availableLapTypes).toEqual([LapTypes.Interval]);
        expect(JSON.stringify(activity.toJSON())).toBe(source);
    });

    it('focuses swim/rest intervals through chart buttons without changing row selection or feedback on a no-op', () => {
        const activity = createSwimIntervalFixture(); activity.setID('focus-swim');
        component.selectedActivities = [activity];
        component.event = { getActivities: () => [activity] } as EventInterface;
        component.canFocusCharts = true; component.ngOnChanges(); fixture.detectChanges();
        const emit = vi.spyOn(component.swimIntervalFocus, 'emit');
        const table = component.lapTableGroups[0].tables[0];
        const rows = table.dataSource.data.filter(row => !row.isLapAverage);
        const buttons = fixture.nativeElement.querySelectorAll('button[aria-pressed]');
        expect(buttons.length).toBe(rows.length);
        expect(haptics.selection).not.toHaveBeenCalled();
        buttons[1].click(); fixture.detectChanges();
        expect(emit).toHaveBeenCalledWith(expect.objectContaining({ activity, startTime: 120000, endTime: 180000 }));
        expect(table.selectedCount).toBe(0);
        expect(haptics.selection).toHaveBeenCalledTimes(1);
        component.focusedSwimInterval = rows[1].chartFocus; component.ngOnChanges(); fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('.lap-chart-focused button[aria-pressed]').getAttribute('aria-pressed')).toBe('true');
        component.focusSwimInterval(rows[1]);
        expect(haptics.selection).toHaveBeenCalledTimes(1);
        const clear = vi.spyOn(component.swimIntervalFocusCleared, 'emit');
        component.setOriginalLaps(true);
        expect(clear).toHaveBeenCalledWith(rows[1].chartFocus);
        component.canFocusCharts = false; component.ngOnChanges(); fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('button[aria-pressed]')).toBeNull();
    });

    it('renders corroborated whole yards in an unassigned swim interval and its selected summary', () => {
        const { activity, rawLengths } = createNominalYardPoolFixture();
        rawLengths.forEach(length => length.lapIndex = null);
        component.selectedActivities = [activity];
        component.unitSettings = { ...getDefaultUserUnitSettings(), swimPaceUnits: [SwimPaceUnits.MinutesPer100Yard] };
        component.ngOnChanges();
        const table = component.lapTableGroups[0].tables[0];
        const row = table.dataSource.data.find(row => !row.isLapAverage)!;
        expect(row[DataDistance.type]).toBe('100 yd');
        expect(row[EVENT_LAP_STROKES_COLUMN]).toBe('40');
        component.toggleLapSelection(table, row);
        expect(table.selectedSummary[DataDistance.type]).toBe('100 yd · 1/1');
        component.unitSettings = getDefaultUserUnitSettings();
        component.ngOnChanges();
        expect(component.lapTableGroups[0].tables[0].dataSource.data[0][DataDistance.type]).toBe('91.59 m');
    });

    it.each([false, true])('keeps row state on unchanged intervals after length regrouping (in-place update: %s)', inPlace => {
        const source = createSwimIntervalFixture();
        source.setID('live-swim');
        component.selectedActivities = [source];
        component.event = { getActivities: () => component.selectedActivities } as EventInterface;
        component.ngOnChanges();
        fixture.detectChanges();
        const originalTable = component.lapTableGroups[0].tables[0];
        const originalRows = originalTable.dataSource.data.filter(row => !row.isLapAverage);

        for (const row of [originalRows[0], originalRows.at(-1)!]) {
            component.toggleLapSelection(originalTable, row);
            component.toggleLapLengths(row);
        }

        haptics.selection.mockClear();
        const updated = inPlace ? source : createSwimIntervalFixture();
        updated.setID('live-swim');
        const firstLength = updated.getSwimLengths()[0];
        firstLength.type = 'idle';
        firstLength.stroke = null;
        firstLength.strokes = 0;
        firstLength.distance = new DataDistance(0);
        updated.addStat(new DataActiveLengths(6));
        updated.addStat(new DataDistance(150));
        component.selectedActivities = [updated];
        component.ngOnChanges();
        fixture.detectChanges();
        const table = component.lapTableGroups[0].tables[0];
        const rows = table.dataSource.data.filter(row => !row.isLapAverage);
        expect(rows).toHaveLength(6);
        expect(rows.filter(row => row.isRest).every(row => !row.isSelected && !row.lengthsExpanded)).toBe(true);
        expect(table.selectedCount).toBe(1);
        expect(rows.at(-1)).toMatchObject({ isSelected: true, lengthsExpanded: true });
        expect(table.selectedSummary[EVENT_LAP_STROKES_COLUMN]).toBe('28 · 1/1');
        expect(haptics.selection).not.toHaveBeenCalled();
    });

    it('keeps comparison headers bound to original activities across interval refreshes', () => {
        const sources = [createSwimIntervalFixture(), createSwimIntervalFixture()];
        sources.forEach((activity, index) => activity.setID(`source-${index}`));
        component.selectedActivities = sources;
        component.event = { getActivities: () => sources, isMerge: true } as EventInterface;

        for (const unit of [SwimPaceUnits.MinutesPer100Meter, SwimPaceUnits.MinutesPer100Yard, SwimPaceUnits.MinutesPer100Meter]) {
            component.unitSettings = { ...getDefaultUserUnitSettings(), swimPaceUnits: [unit] };
            component.ngOnChanges();
            fixture.detectChanges();
            const headers = fixture.nativeElement.querySelectorAll('app-activity-toggle');
            expect(headers).toHaveLength(2);
            sources.forEach((source, index) => {
                expect(headers[index].activity).toBe(source);
                expect(component.lapTableGroups[0].tables[index].activity).not.toBe(source);
            });
        }
    });

    it('keeps the final derived interval local when its length clock rounds into a following sport', () => {
        const source = createSwimIntervalFixture();
        source.getSwimLengths().at(-1)!.endDate = new Date(300500);

        const next: ActivityInterface = { ...createActivity([]), type: ActivityTypes.Cycling,
            startDate: new Date(300000), endDate: new Date(600000) };

        component.selectedActivities = [source];
        component.event = { getActivities: () => [source, next] } as EventInterface;
        component.ngOnChanges();
        fixture.detectChanges();
        const table = component.lapTableGroups[0].tables[0];
        const last = table.dataSource.data.at(-1)!;
        expect(last.contextLabel).toBe('');
        expect(last[EVENT_LAP_STROKE_COLUMN]).toBe('Mixed');
        expect(last[DataSwimPaceAvg.type]).toBe('02:00 min/100m');
        component.toggleLapSelection(table, last);
        expect(table.selectedSummary[EVENT_LAP_STROKES_COLUMN]).toBe('28 · 1/1');
    });

    it('uses original lap ownership in other legs while switching the swim display and selected activities', () => {
        const swim = createSwimIntervalFixture();
        swim.setID('multisport-swim');

        const cycling = createHydratedActivity([
            swim.getLaps()[1].toJSON(),
            { lapId: 2, type: LapTypes.Manual, startDate: 300000, endDate: 600000,
                startIndex: null, endIndex: null,
                stats: { [DataDuration.type]: 300, [DataDistance.type]: 2000 } },
        ]);

        cycling.setID('multisport-cycling');
        cycling.startDate = new Date(300000);
        cycling.addStat(new DataDuration(300));
        const sources = [swim, cycling];
        const before = JSON.stringify(sources.map(activity => activity.toJSON()));
        component.event = { getActivities: () => sources } as EventInterface;
        component.selectedActivities = sources;
        component.ngOnChanges();
        fixture.detectChanges();

        const assertCyclingRows = () => {
            const tables = component.lapTableGroups.flatMap(group => group.tables)
                .filter(table => table.activity === cycling);

            expect(tables).toHaveLength(1);
            expect(tables[0].dataSource.data.filter(row => !row.isLapAverage).map(row => row.lap))
                .toEqual([cycling.getLaps()[1]]);
        };

        assertCyclingRows();

        for (const original of [true, false]) {
            component.setOriginalLaps(original);
            fixture.detectChanges();
            assertCyclingRows();
        }

        for (const selected of [[cycling], sources]) {
            component.selectedActivities = selected;
            component.ngOnChanges();
            fixture.detectChanges();
            assertCyclingRows();
        }

        expect(JSON.stringify(sources.map(activity => activity.toJSON()))).toBe(before);
    });

    it('keeps incomplete derived SWOLF out of rows and summaries while retaining its available metrics', () => {
        const activity = createSwimIntervalFixture();
        activity.getSwimLengths()[0].strokes = null;
        activity.getSwimLengths()[0].avgCadence = new DataStrokeRate(20);
        component.selectedActivities = [activity];
        component.event = { getActivities: () => [activity] } as EventInterface;
        component.ngOnChanges();
        fixture.detectChanges();
        const table = component.lapTableGroups[0].tables[0];
        const first = table.dataSource.data.find(row => !row.isLapAverage)!;
        expect(first[EVENT_LAP_STROKES_COLUMN]).toBe('');
        expect(first[EVENT_LAP_SWOLF_COLUMN]).toBe('');
        expect(first[DataSwimPaceAvg.type]).toBe('02:00 min/100m');
        expect(table.dataSource.data.find(row => row.isLapAverage)?.[EVENT_LAP_SWOLF_COLUMN]).toBe('42');
        component.toggleLapSelection(table, first);
        fixture.detectChanges();
        expect(table.selectedSummary[EVENT_LAP_SWOLF_COLUMN]).toBe('— · 0/1');
        expect(fixture.nativeElement.querySelector('mat-footer-cell.mat-column-Normalized-SWOLF').textContent).toContain('— · 0/1');
    });

    it.each(['none', 'whole-activity'])('can return to intervals when original laps are %s', kind => {
        const activity = createSwimIntervalFixture();
        activity.getLaps().splice(0, kind === 'none' ? 2 : 1);
        component.selectedActivities = [activity];
        component.event = { getActivities: () => [activity] } as EventInterface;
        component.ngOnChanges();
        fixture.detectChanges();
        expect(component.availableLapTypes).toEqual([LapTypes.Interval]);
        fixture.nativeElement.querySelectorAll('mat-button-toggle button')[1].click();
        fixture.detectChanges();
        expect(component.availableLapTypes).toEqual([]);
        expect(fixture.nativeElement.textContent).toContain('No separate original laps to display.');
        expect(fixture.nativeElement.querySelector('.lap-type-tabs')).toBeNull();
        fixture.nativeElement.querySelectorAll('mat-button-toggle button')[0].click();
        fixture.detectChanges();
        expect(component.availableLapTypes).toEqual([LapTypes.Interval]);
        expect(haptics.selection).toHaveBeenCalledTimes(2);
    });

    it('explains rejected lap timing while retaining lap distance and identity', () => {
        const lap = { ...createRenderableLap(LapTypes.Manual), getDuration: () => new DataDuration(4000000),
            getDistance: () => new DataDistance(25), timingValidity: { version: 1, reason: 'exceeds-workout-envelope', timerTime: 4000000 } } as unknown as LapInterface;

        component.selectedActivities = [{ ...createActivity([lap]), type: 'Swimming' } as ActivityInterface];
        component.ngOnChanges();
        fixture.detectChanges();
        const row = component.lapTableGroups[0].tables[0].dataSource.data.find(row => row.lap === lap)!;
        expect(row[DataDuration.type]).toBe('');
        expect(row.timingExplanation).toContain('Recorded timing exceeds');
        const explanation = fixture.nativeElement.querySelector('mat-icon[aria-label^="Recorded timing exceeds"]');
        expect(explanation.getAttribute('aria-hidden')).toBe('false');
        expect(explanation.getAttribute('tabindex')).toBe('0');
    });

    it('expands only recorded lengths, retains disclosure and selection across units, and labels rest rows', () => {
        const laps = [createRenderableLap(LapTypes.Manual), createRenderableLap(LapTypes.Manual)];

        const activity = { ...createActivity(laps), type: 'Swimming', getSwimLengths: () => [
            { index: 1, lapIndex: 1, type: 'active', stroke: 'freestyle', startDate: 0, endDate: 30_000,
                timerTime: 30, distance: 22.86, strokes: 10, avgCadence: 20 },
            { index: 2, lapIndex: 2, type: 'idle', startDate: 30_000, endDate: 60_000, timerTime: 30, distance: 0 },
        ] } as unknown as ActivityInterface;

        component.selectedActivities = [activity];
        component.ngOnChanges();
        fixture.detectChanges();
        const table = component.lapTableGroups[0].tables[0];
        expect(table.columns).toContain('lengths');
        const active = table.dataSource.data.find(row => row.lap === laps[0])!;
        const rest = table.dataSource.data.find(row => row.lap === laps[1])!;
        expect(rest.isRest).toBe(true);
        expect(fixture.nativeElement.querySelector('.lap-rest-row').textContent).toContain('Rest');
        expect(haptics.selection).not.toHaveBeenCalled();
        const button = fixture.nativeElement.querySelector('button[aria-label="Show lengths for lap 1"]');
        button.click();
        fixture.detectChanges();
        expect(button.getAttribute('aria-expanded')).toBe('true');
        expect(fixture.nativeElement.querySelector('.lap-length-detail-row:not([hidden]) app-event-card-swim-lengths')).toBeTruthy();
        expect(haptics.selection).toHaveBeenCalledTimes(1);
        component.toggleLapSelection(table, active);
        component.unitSettings = { ...getDefaultUserUnitSettings(), swimPaceUnits: [SwimPaceUnits.MinutesPer100Yard] };
        component.ngOnChanges();
        fixture.detectChanges();
        const refreshed = component.lapTableGroups[0].tables[0];
        expect(refreshed.selectedCount).toBe(1);
        expect(refreshed.dataSource.data.find(row => row.lap === laps[0])?.lengthsExpanded).toBe(true);
        expect(fixture.nativeElement.querySelector('button[aria-label="Hide lengths for lap 1"]')).toBeTruthy();
        expect(component.swolfColumnLabel).toBe('SWOLF (25 yd)');
        const summaryCell = fixture.nativeElement.querySelector('mat-footer-cell.mat-column-Normalized-SWOLF');
        expect(summaryCell.textContent).toContain('40 · 1/1');
        expect(haptics.selection).toHaveBeenCalledTimes(2);
        fixture.nativeElement.querySelector('button[aria-label="Hide lengths for lap 1"]').click();
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('.lap-length-detail-row:not([hidden])')).toBeNull();
        expect(haptics.selection).toHaveBeenCalledTimes(3);
        component.toggleLapLengths({ '#': 'Summary', isLapAverage: true });
        expect(haptics.selection).toHaveBeenCalledTimes(3);
    });

    it('renders a corroborated nominal lap distance and retains metric precision when units change', () => {
        const { activity, lap } = createNominalYardPoolFixture();
        component.selectedActivities = [activity];
        component.unitSettings = { ...getDefaultUserUnitSettings(), swimPaceUnits: [SwimPaceUnits.MinutesPer100Yard] };
        component.ngOnChanges();
        fixture.detectChanges();
        const row = component.lapTableGroups[0].tables[0].dataSource.data.find(row => row.lap === lap)!;
        expect(row.Distance).toBe('100 yd');
        expect(fixture.nativeElement.querySelector('.table-container table').textContent).toContain('100 yd');
        expect(lap.getDistance().getValue()).toBe(91.4);
        component.unitSettings = getDefaultUserUnitSettings();
        component.ngOnChanges();
        expect(component.lapTableGroups[0].tables[0].dataSource.data.find(row => row.lap === lap)?.Distance).toBe('91.4 m');
    });

    it('renders a clean selected distance average when a nominal swim and recorded rest are selected together', () => {
        const { activity, lap } = createNominalYardPoolFixture();

        const rest = { ...lap, startDate: new Date(120000), endDate: new Date(130000),
            getDistance: () => new DataDistance(0), getDuration: () => new DataDuration(10),
            getStat: (type: string) => type === DataActiveLap.type ? new DataActiveLap(false) : undefined,
        } as LapInterface;

        activity.getLaps = () => [lap, rest];
        component.selectedActivities = [activity];
        component.unitSettings = { ...getDefaultUserUnitSettings(), swimPaceUnits: [SwimPaceUnits.MinutesPer100Yard] };
        component.ngOnChanges();
        const table = component.lapTableGroups[0].tables[0];
        component.toggleAllLapSelections(table);
        fixture.detectChanges();
        expect(table.selectedSummary.Distance).toBe('50 yd · 2/2');
        expect(fixture.nativeElement.querySelector('.lap-selected-summary-row .mat-column-Distance').textContent).toContain('50 yd · 2/2');
        expect(lap.getDistance().getValue()).toBe(91.4);
        expect(rest.getDistance().getValue()).toBe(0);
    });

    it('puts the five swim metrics together in the chosen order and restores that order on reload', async () => {
        const laps = [1, 2].map(() => ({
            ...createRenderableLap(LapTypes.Manual),
            getDistance: () => new DataDistance(22.86),
        } as LapInterface));

        const activity = { ...createActivity(laps), type: 'Swimming', getSwimLengths: () => [
            { index: 1, lapIndex: 1, type: 'active', stroke: 'freestyle', startDate: 0, endDate: 30_000,
                timerTime: 30, distance: 22.86, strokes: 10, avgCadence: 20 },
            { index: 2, lapIndex: 2, type: 'active', stroke: 'freestyle', startDate: 30_000, endDate: 60_000,
                timerTime: 30, distance: 22.86, strokes: 10, avgCadence: 20 },
        ] } as unknown as ActivityInterface;

        const initial = [DataDuration.type, DataDistance.type, DataHeartRateMax.type,
            EVENT_LAP_STROKES_COLUMN, EVENT_LAP_SWOLF_COLUMN, DataSwimPaceAvg.type];

        component.canCustomize = true;
        component.selectedActivities = [activity];
        eventDetailsSettings.set(normalizeEventDetailsSettings({ lapTableColumnsBySportFamily: { swimming: initial } }));
        fixture.detectChanges();
        component.ngOnChanges();
        const table = component.lapTableGroups[0].tables[0];
        component.toggleAllLapSelections(table);
        component.toggleLapLengths(table.dataSource.data.find(row => row.hasLengths)!);

        for (let i = 0; i < 3; i++) await component.moveLapColumn('swimming', DataSwimPaceAvg.type, -1);

        for (let i = 0; i < 2; i++) await component.moveLapColumn('swimming', EVENT_LAP_SWOLF_COLUMN, -1);
        await component.moveLapColumn('swimming', EVENT_LAP_STROKES_COLUMN, -1);

        const ordered = [DataDuration.type, DataDistance.type, DataSwimPaceAvg.type,
            EVENT_LAP_SWOLF_COLUMN, EVENT_LAP_STROKES_COLUMN, DataHeartRateMax.type];

        expect(component.getColumnsToDisplay('Swimming')).toEqual(['#', ...ordered]);
        expect(component.getColumns(activity, LapTypes.Manual)).toEqual(['selection', '#', 'lengths', ...ordered.slice(0, 5)]);
        expect(updateLapTableColumns).toHaveBeenLastCalledWith('swimming', ordered);
        expect(component.lapTableGroups[0].tables[0].selectedCount).toBe(2);
        expect(component.lapTableGroups[0].tables[0].dataSource.data.find(row => row.hasLengths)?.lengthsExpanded).toBe(true);

        eventDetailsSettings.set(normalizeEventDetailsSettings({ lapTableColumnsBySportFamily: { swimming: ordered } }));
        fixture.destroy();
        fixture = TestBed.createComponent(EventCardLapsComponent);
        component = fixture.componentInstance;
        fixture.componentRef.setInput('canCustomize', true);
        fixture.componentRef.setInput('selectedActivities', [activity]);
        fixture.detectChanges();
        expect(component.getColumnsToDisplay('Swimming')).toEqual(['#', ...ordered]);
        expect(component.activeLapColumnMenuGroup?.selectedMetrics.map(metric => metric.type)).toEqual(ordered);
        expect(component.activeLapColumnMenuGroup?.selectedUnavailableMetricCount).toBe(1);
    });

    it('keeps reordering no-ops, non-owner actions and busy-family actions silent', async () => {
        component.canCustomize = true;
        component.selectedActivities = [createActivity([createRenderableLap(LapTypes.Manual)])];
        eventDetailsSettings.set(normalizeEventDetailsSettings({ lapTableColumnsBySportFamily: { running: [DataDuration.type, DataPaceAvg.type] } }));
        fixture.detectChanges();
        component.ngOnChanges();
        await component.moveLapColumn('running', DataDuration.type, -1);
        await component.moveLapColumn('running', DataPaceAvg.type, 1);
        await component.moveLapColumn('running', 'missing', -1);
        await component.onLapColumnCheckedChange('running', DataDuration.type, true);
        component.canCustomize = false;
        await component.moveLapColumn('running', DataPaceAvg.type, -1);
        expect(updateLapTableColumns).not.toHaveBeenCalled();
        expect(haptics.selection).not.toHaveBeenCalled();
        component.canCustomize = true;
        let finishSave!: () => void;
        updateLapTableColumns.mockImplementationOnce(() => new Promise<void>(resolve => { finishSave = resolve; }));
        const saving = component.moveLapColumn('running', DataPaceAvg.type, -1);
        await component.moveLapColumn('running', DataPaceAvg.type, 1);
        await component.onLapColumnCheckedChange('running', DataDuration.type, false);
        expect(updateLapTableColumns).toHaveBeenCalledTimes(1);
        expect(haptics.selection).toHaveBeenCalledTimes(1);
        expect(haptics.success).not.toHaveBeenCalled();
        finishSave();
        await saving;
        expect(haptics.success).toHaveBeenCalledTimes(1);
        expect(component.lapColumnAnnouncement()).toContain('position 1 of 2');
    });

    it('rolls back the exact failed order while preserving a parallel family reorder through a settings refresh', async () => {
        const running = createActivity([createRenderableLap(LapTypes.Manual)]);
        const swimming = { ...createActivity([createRenderableLap(LapTypes.Manual)]), type: 'Swimming', getID: () => 'swim' } as ActivityInterface;
        const swimmingOrder = [DataDuration.type, DataDistance.type, DataSwimPaceAvg.type];
        component.canCustomize = true;
        component.selectedActivities = [running, swimming];
        eventDetailsSettings.set(normalizeEventDetailsSettings({ lapTableColumnsBySportFamily: {
            running: [DataDuration.type, DataPaceAvg.type], swimming: swimmingOrder,
        } }));
        fixture.detectChanges();
        component.ngOnChanges();
        let rejectSwimming!: (error: Error) => void;
        let finishRunning!: () => void;
        updateLapTableColumns
            .mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { rejectSwimming = reject; }))
            .mockImplementationOnce(() => new Promise<void>(resolve => { finishRunning = resolve; }));
        const swimSave = component.moveLapColumn('swimming', DataSwimPaceAvg.type, -1);
        const runSave = component.moveLapColumn('running', DataPaceAvg.type, -1);
        eventDetailsSettings.set(normalizeEventDetailsSettings({ lapTableColumnsBySportFamily: {
            running: [DataPaceAvg.type, DataDuration.type], swimming: swimmingOrder, cycling: [],
        } }));
        fixture.detectChanges();
        expect(component.getColumnsToDisplay('Swimming')).toEqual(['#', DataDuration.type, DataSwimPaceAvg.type, DataDistance.type]);
        rejectSwimming(new Error('offline'));
        await swimSave;
        expect(component.savingLapColumnSportFamilies().has('running')).toBe(true);
        expect(component.getColumnsToDisplay('Swimming')).toEqual(['#', ...swimmingOrder]);
        expect(component.getColumnsToDisplay('Running')).toEqual(['#', DataPaceAvg.type, DataDuration.type]);
        expect(component.getColumnsToDisplay('Cycling')).toEqual(['#']);
        expect(component.activeLapColumnMenuGroup?.family).toBe('running');
        expect(component.lapColumnAnnouncement()).toBe('');
        finishRunning();
        await runSave;
        expect(component.savingLapColumnSportFamilies().size).toBe(0);
        expect(haptics.error).toHaveBeenCalledTimes(1);
        expect(haptics.success).toHaveBeenCalledTimes(1);
    });

    it('keeps the complete selected order visible above a filtered catalog and appends additions', async () => {
        component.canCustomize = true;
        component.selectedActivities = [createActivity([createRenderableLap(LapTypes.Manual)])];
        const order = [DataHeartRateMax.type, DataPaceAvg.type, DataDuration.type];
        eventDetailsSettings.set(normalizeEventDetailsSettings({ lapTableColumnsBySportFamily: { running: order } }));
        fixture.detectChanges();
        component.ngOnChanges();
        const group = component.activeLapColumnMenuGroup!;
        component.onLapColumnMetricSearchInput(group, { target: { value: 'min speed' } } as unknown as Event);
        expect(group.selectedMetrics.map(metric => metric.type)).toEqual(order);
        expect(group.selectedMetrics[0].label).toBe(DataHeartRateMax.type);
        expect(group.filteredMetricGroups.flatMap(category => category.metrics.map(metric => metric.type))).toContain(DataSpeedMin.type);
        await component.onLapColumnSelectionChange('running', createLapColumnSelectionChange([DataSpeedMin.type]));
        expect(group.selectedMetricTypes).toEqual([...order, DataSpeedMin.type]);
        expect(group.filteredMetricGroups.flatMap(category => category.metrics.map(metric => metric.type))).not.toContain(DataSpeedMin.type);
        await component.onLapColumnCheckedChange('running', DataPaceAvg.type, false);
        expect(group.selectedMetricTypes).toEqual([DataHeartRateMax.type, DataDuration.type, DataSpeedMin.type]);
    });

    it('discovers unselected unusual swim metrics from laps and reports their coverage across tables', () => {
        const recordedLap = {
            ...createRenderableLap(LapTypes.Manual),
            getStat: (type: string) => type === DataPowerAvg.type ? new DataPowerAvg(0)
                : type === DataJumpHangTimeMax.type ? new DataJumpHangTimeMax(Number.NaN) : undefined,
        } as LapInterface;

        const swimming = { ...createActivity([recordedLap]), type: 'Swimming' } as ActivityInterface;

        const openWater = {
            ...createActivity([createRenderableLap(LapTypes.Manual)]),
            type: 'Open Water Swimming', getID: () => 'open-water',
            getStat: () => new DataJumpHangTimeMax(2),
        } as ActivityInterface;

        component.canCustomize = true;
        component.selectedActivities = [swimming, openWater];
        component.ngOnChanges();
        const group = component.activeLapColumnMenuGroup!;
        expect(group.metricGroups.flatMap(item => item.metrics.map(metric => metric.type))).not.toContain(DataPowerAvg.type);
        expect(group.selectedMetricTypes).not.toContain(DataPowerAvg.type);
        expect(group.recordedAdditionalMetricCount).toBe(1);
        expect(group.metricAvailability[DataPowerAvg.type]).toEqual({
            availableTableCount: 1, tableCount: 2, label: 'Recorded in 1 of 2 lap tables',
        });
        expect(group.metricAvailability[DataJumpHangTimeMax.type].availableTableCount).toBe(0);
        expect(haptics.selection).not.toHaveBeenCalled();
    });

    it('preserves legacy additional selections and order through focused search, removal, restoration and failed saves', async () => {
        const saved = [DataJumpHangTimeMax.type, DataDuration.type, DataPowerAvg.type];
        component.canCustomize = true;
        component.selectedActivities = [{ ...createActivity([createRenderableLap(LapTypes.Manual)]), type: 'Swimming' } as ActivityInterface];
        eventDetailsSettings.set(normalizeEventDetailsSettings({ lapTableColumnsBySportFamily: { swimming: saved, cycling: [DataSpeedAvg.type] } }));
        fixture.detectChanges();
        component.ngOnChanges();
        const group = component.activeLapColumnMenuGroup!;
        expect(group.selectedMetricTypes).toEqual(saved);
        expect(group.selectedAdditionalMetricCount).toBe(2);
        expect(group.selectedUnavailableMetricCount).toBe(2);
        component.onLapColumnMetricSearchInput(group, { target: { value: 'average power' } } as unknown as Event);
        expect(group.filteredMetricGroups).toEqual([]);
        expect(group.filteredAdditionalMetricGroups.flatMap(item => item.metrics.map(metric => metric.type))).not.toContain(DataPowerAvg.type);
        component.toggleLapAdditionalMetrics(group);
        await component.onLapColumnSelectionChange('swimming', createLapColumnSelectionChange([DataHeartRateMax.type]));
        expect(updateLapTableColumns).toHaveBeenLastCalledWith('swimming', [...saved, DataHeartRateMax.type]);
        expect(component.activeLapColumnMenuGroup).toBe(group);
        expect(group.showAdditionalMetrics).toBe(true);
        expect(group.searchTerm).toBe('average power');
        expect(component.getColumnsToDisplay('Cycling')).toEqual(['#', DataSpeedAvg.type]);
        updateLapTableColumns.mockRejectedValueOnce(new Error('save failed'));
        await component.onLapColumnSelectionChange('swimming', createLapColumnSelectionChange([DataPowerAvg.type], false));
        expect(group.selectedMetricTypes).toEqual([...saved, DataHeartRateMax.type]);
        expect(group.showAdditionalMetrics).toBe(true);
        expect(haptics.error).toHaveBeenCalledTimes(1);
        await component.onLapColumnSelectionChange('swimming', createLapColumnSelectionChange([DataPowerAvg.type], false));
        expect(group.selectedAdditionalMetricCount).toBe(1);
        expect(group.filteredAdditionalMetricGroups.flatMap(item => item.metrics.map(metric => metric.type))).toContain(DataPowerAvg.type);
        await component.onLapColumnSelectionChange('swimming', createLapColumnSelectionChange([DataPowerAvg.type]));
        expect(group.selectedMetricTypes).toEqual([DataJumpHangTimeMax.type, DataDuration.type, DataHeartRateMax.type, DataPowerAvg.type]);
    });

    it.each([
        { distanceUnits: DistanceUnits.Kilometers, distance: '1.20 Km' },
        { distanceUnits: DistanceUnits.Miles, distance: '0.75 mi' },
    ])('labels a shared multisport lap once, with generic $distanceUnits display and no sport average', ({ distanceUnits, distance }) => {
        const lap = { lapId: 1, startDate: 0, endDate: 450_000, startIndex: null, endIndex: null,
            type: LapTypes.Manual, stats: { [DataDuration.type]: 450, [DataDistance.type]: 1200,
                [DataSpeedAvg.type]: 1200 / 450 } };

        const first = createHydratedActivity([lap]);
        const last = createHydratedActivity([lap]);
        first.setID('first'); last.setID('last');
        first.endDate = new Date(300_000); first.type = ActivityTypes.Swimming;
        last.startDate = new Date(300_000); last.type = ActivityTypes.Running;
        component.selectedActivities = [first, last];
        component.event = { getActivities: () => [first, last] } as EventInterface;
        component.unitSettings = { ...getDefaultUserUnitSettings(), distanceUnits };
        component.ngOnChanges();
        fixture.detectChanges();
        const tables = component.lapTableGroups.flatMap(g => g.tables);
        expect(tables).toHaveLength(1);
        const rows = tables[0].dataSource.data;
        expect(rows).toHaveLength(1);
        expect(rows[0][DataDistance.type]).toBe(distance);
        expect(rows[0].contextLabel).toBe('Multisport lap');
        expect(fixture.nativeElement.textContent).toContain('Multisport lap');
        expect(fixture.nativeElement.querySelector('.table-container.lap-context-table')).not.toBeNull();
        expect(first.getLaps()).toHaveLength(1);
    });

    it('does not describe a cross-sport lap using only its ending swim lengths', () => {
        const lap = { lapId: 1, startDate: 0, endDate: 450_000, startIndex: null, endIndex: null,
            type: LapTypes.Manual, stats: { [DataDuration.type]: 450, [DataDistance.type]: 1200 } };

        const first = createHydratedActivity([]), last = createHydratedActivity([lap]);
        first.setID('first'); last.setID('last');
        first.type = ActivityTypes.Running; first.endDate = new Date(300_000);
        last.type = ActivityTypes.Swimming; last.startDate = new Date(300_000);
        vi.spyOn(last, 'getSwimLengths').mockReturnValue([
            { index: 1, lapIndex: 1, type: 'active', stroke: 'freestyle',
                startDate: 300_000, endDate: 325_000 } as never,
        ]);
        component.selectedActivities = [first, last];
        component.event = { getActivities: () => [first, last] } as EventInterface;
        component.unitSettings = getDefaultUserUnitSettings();
        component.ngOnChanges();
        fixture.detectChanges();
        const row = component.lapTableGroups.flatMap(g => g.tables)[0].dataSource.data[0];
        expect(row.contextLabel).toBe('Multisport lap');
        expect(row[EVENT_LAP_STROKE_COLUMN]).toBe('');
        expect(row[EVENT_LAP_SWOLF_COLUMN]).toBe('');
        expect(row.hasLengths).toBe(false);
    });

    it('should create', () => {
        expect(component).toBeTruthy();
    });

    it('discovers unselected swim metrics inside collapsed rest-block members', () => {
        const activity = createRestActivity([10, 30], [100, 140]);
        activity.getLaps()[1].addStat(new DataPowerAvg(0));
        component.canCustomize = true;
        component.selectedActivities = [activity];
        eventDetailsSettings.set(normalizeEventDetailsSettings({ lapTableColumnsBySportFamily: { swimming: [DataDuration.type] } }));
        fixture.detectChanges();
        component.ngOnChanges();
        const table = component.lapTableGroups[0].tables[0];
        expect(table.dataSource.data.filter(row => !row.isLapAverage)).toHaveLength(1);
        expect(table.dataSource.data.find(row => row.members)?.members).toHaveLength(2);
        const group = component.activeLapColumnMenuGroup!;
        expect(group.selectedMetricTypes).not.toContain(DataPowerAvg.type);
        expect(group.recordedAdditionalMetricCount).toBe(1);
        expect(group.metricAvailability[DataPowerAvg.type].availableTableCount).toBe(1);
        expect(group.metricAvailability[DataHeartRateAvg.type].availableTableCount).toBe(1);
        expect(updateLapTableColumns).not.toHaveBeenCalled();
    });

    it('uses one session peak across lap tabs, keeps selections local and never adds an empty activity table', () => {
        const activity = createRestActivity([30, 30, 30, 10], [100, 100, 110, 130]);
        const laps = activity.getLaps();

        for (const [index, maximum] of [110, 110, 137, 165].entries()) {
            laps[index].addStat(new DataHeartRateMax(maximum));

            if (index < 3) {
                laps[index].addStat(new DataActiveLap(true));
                laps[index].addStat(new DataDistance(25));
            }

            if (index > 1) laps[index].type = LapTypes.AutoLap;
        }

        activity.addStat(new DataHeartRateMax(155));
        const samples = Array<number>(101).fill(120);
        samples[95] = 170;
        activity.addStream(new Stream(DataHeartRate.type, samples));
        const empty = { ...createActivity([]), getID: () => 'empty', getStat: () => new DataHeartRateMax(210) } as ActivityInterface;
        component.selectedActivities = [activity, empty];
        component.ngOnChanges();
        fixture.detectChanges();

        const tables = component.lapTableGroups.flatMap(group => group.tables);
        expect(tables).toHaveLength(2);

        for (const table of tables) {
            expect(table.activity).toBe(activity);
            expect(table.dataSource.data[0]).toMatchObject({ '#': 'Summary', [DataHeartRateMax.type]: '170 bpm' });
            expect(table.dataSource.data[0].metricNotes?.[DataHeartRateMax.type]).toContain('including rest');
            expect(table.dataSource.data[0].metricNotes?.[DataHeartRateAvg.type]).toContain('excludes rest');
        }

        const automatic = tables.find(table => table.dataSource.data.some(row => row.lap === laps[3]))!;
        component.toggleLapSelection(automatic, automatic.dataSource.data.find(row => row.lap === laps[3])!);
        fixture.detectChanges();
        expect(automatic.selectedSummaryLabel).toBe('Selected summary · 1');
        expect(automatic.selectedSummary[DataHeartRateMax.type]).toBe('165 bpm · 1/1');
        expect(fixture.nativeElement.textContent).toContain('Selected summary · 1');
        expect(activity.getStat(DataHeartRateMax.type)?.getValue()).toBe(155);
        expect(activity.getStreamData(DataHeartRate.type)).toEqual(samples);
    });

    it.each(['session', 'samples', 'other lap tab'] as const)('keeps the swim picker consistent with a peak from %s', source => {
        const activity = createRestActivity(source === 'other lap tab' ? [30, 30, 30, 30] : [30, 30]);
        activity.getLaps().forEach(lap => lap.removeStat(DataHeartRateMax.type));

        if (source === 'session') activity.addStat(new DataHeartRateMax(170));

        if (source === 'samples') activity.addStream(new Stream(DataHeartRate.type, [120, 170]));

        if (source === 'other lap tab') {
            activity.getLaps().slice(2).forEach(lap => lap.type = LapTypes.AutoLap);
            activity.getLaps()[3].addStat(new DataHeartRateMax(170));
        }

        component.selectedActivities = [activity];
        eventDetailsSettings.set(normalizeEventDetailsSettings({ lapTableColumnsBySportFamily: { swimming: [DataDuration.type] } }));
        fixture.detectChanges();
        component.ngOnChanges();
        const group = component.activeLapColumnMenuGroup!;
        expect(group.metricAvailability[DataHeartRateMax.type].availableTableCount)
            .toBe(group.metricAvailability[DataHeartRateMax.type].tableCount);
        expect(group.metricAvailability[DataHeartRateMax.type].label).toBe('Available in current lap tables');

        eventDetailsSettings.set(normalizeEventDetailsSettings({ lapTableColumnsBySportFamily: { swimming: [DataDuration.type, DataHeartRateMax.type] } }));
        fixture.detectChanges();
        const table = component.lapTableGroups[0].tables[0];
        expect(table.columns).toContain(DataHeartRateMax.type);
        expect(table.dataSource.data[0][DataHeartRateMax.type]).toBe('170 bpm');
        expect(group.metricAvailability[DataHeartRateMax.type].label).toBeNull();
        expect(group.selectedUnavailableMetricCount).toBe(0);
    });

    it('does not promote a cross-sport context peak through another lap tab', () => {
        const activity = createRestActivity([30, 30, 10]);
        activity.getLaps()[0].addStat(new DataActiveLap(true));
        activity.getLaps()[0].addStat(new DataDistance(25));
        const context = activity.getLaps()[2];
        context.type = LapTypes.AutoLap;
        context.startDate = new Date(0);
        context.endDate = new Date(120_000);
        context.addStat(new DataHeartRateMax(220));

        const sibling = { ...createActivity([]), type: 'Cycling', getID: () => 'next-leg',
            startDate: new Date(70_000), endDate: new Date(120_000) } as ActivityInterface;

        component.selectedActivities = [activity, sibling];
        component.event = { getActivities: () => [activity, sibling] } as EventInterface;
        component.ngOnChanges();
        const manual = component.getDataSource(activity, LapTypes.Manual)!;
        expect(manual.data[0]).toMatchObject({ '#': 'Summary', [DataHeartRateMax.type]: '151 bpm' });
        const automatic = component.getDataSource(activity, LapTypes.AutoLap)!;
        expect(automatic.data).toHaveLength(1);
        expect(automatic.data[0].contextLabel).toBe('Multisport lap');
    });

    it('renders a rest block with total time, weighted HR, original lap expansion and partial selection', () => {
        const activity = createRestActivity([10, 30], [100, 140]);
        component.selectedActivities = [activity];
        component.ngOnChanges();
        fixture.detectChanges();
        let table = component.lapTableGroups[0].tables[0];
        const block = table.dataSource.data.find(row => row.members)!;
        expect(table.dataSource.data).toHaveLength(2);
        expect(table.dataSource.data[0]).toMatchObject({ '#': 'Summary', [DataHeartRateMax.type]: '151 bpm' });
        expect(block).toMatchObject({ '#': '1–2', Duration: '0:40.00', Distance: '0 m',
            [DataHeartRateAvg.type]: '130 bpm', [DataHeartRateMax.type]: '151 bpm' });
        expect(block.members?.map(row => row.lap)).toEqual(activity.getLaps());
        expect(block.metricNotes?.[DataHeartRateAvg.type]).toContain('Estimate');
        expect(haptics.selection).not.toHaveBeenCalled();
        const button = fixture.nativeElement.querySelector('button[aria-label="Show recorded laps 1–2"]');
        button.click();
        fixture.detectChanges();
        expect(button.getAttribute('aria-expanded')).toBe('true');
        expect(fixture.nativeElement.querySelectorAll('table')).toHaveLength(2);
        expect(fixture.nativeElement.querySelector('[aria-label="Recorded laps 1–2"]').textContent).toContain('0:10.00');
        expect(fixture.nativeElement.querySelector('[aria-label="Recorded laps 1–2"]').textContent).toContain('0:30.00');
        fixture.nativeElement.querySelector('input[aria-label="Select lap 1"]').click();
        fixture.detectChanges();
        expect(block.isPartiallySelected).toBe(true);
        expect(table.someLapRowsSelected).toBe(true);
        expect(table.selectedCount).toBe(1);
        expect(table.selectedSummary[DataHeartRateMax.type]).toBe('150 bpm · 1/1');
        const blockCheckbox = fixture.nativeElement.querySelector('input[aria-label="Select laps 1–2"]');
        expect(blockCheckbox.indeterminate).toBe(true);
        blockCheckbox.click();
        fixture.detectChanges();
        expect(table.selectedCount).toBe(2);
        expect(table.allLapRowsSelected).toBe(true);
        expect(table.selectedSummary.Duration).toBe('0:20.00 · 2/2');
        expect(table.selectedSummary[DataHeartRateMax.type]).toBe('151 bpm · 2/2');
        expect(block.isPartiallySelected).toBe(false);
        component.unitSettings = { ...getDefaultUserUnitSettings(), swimPaceUnits: [SwimPaceUnits.MinutesPer100Yard] };
        component.ngOnChanges();
        fixture.detectChanges();
        table = component.lapTableGroups[0].tables[0];
        expect(table.selectedCount).toBe(2);
        expect(table.allLapRowsSelected).toBe(true);
        expect(table.dataSource.data.find(row => row.members)!.lengthsExpanded).toBe(true);
        expect(table.dataSource.data.find(row => row.members)!.Distance).toBe('0 yd');
        fixture.nativeElement.querySelector('input[aria-label="Select all laps in this table"]').click();
        fixture.detectChanges();
        expect(table.selectedCount).toBe(0);
        expect(table.dataSource.data.find(row => row.members)!.isSelected).toBe(false);
        expect(haptics.selection).toHaveBeenCalledTimes(4);
    });

    it('preserves rest-block selection and nested length expansion when reordering columns', async () => {
        const activity = createRestActivity([10, 30], [100, 140], true);
        const order = [DataDuration.type, DataDistance.type, DataHeartRateAvg.type, DataHeartRateMax.type];
        component.canCustomize = true;
        component.selectedActivities = [activity];
        eventDetailsSettings.set(normalizeEventDetailsSettings({ lapTableColumnsBySportFamily: { swimming: order } }));
        component.ngOnChanges();
        fixture.detectChanges();
        const table = component.lapTableGroups[0].tables[0];
        const block = table.dataSource.data.find(row => row.members)!;
        component.toggleLapLengths(block);
        component.toggleLapLengths(block.members![1]);
        component.toggleLapSelection(table, block.members![0]);

        await component.moveLapColumn('swimming', DataHeartRateMax.type, -1);
        fixture.detectChanges();

        const reordered = [DataDuration.type, DataDistance.type, DataHeartRateMax.type, DataHeartRateAvg.type];
        const refreshed = component.lapTableGroups[0].tables[0];
        const refreshedBlock = refreshed.dataSource.data.find(row => row.members)!;
        expect(refreshed.columns).toEqual(['selection', '#', 'lengths', ...reordered]);
        expect(updateLapTableColumns).toHaveBeenCalledWith('swimming', reordered);
        expect(refreshed.selectedCount).toBe(1);
        expect(refreshedBlock.isPartiallySelected).toBe(true);
        expect(refreshedBlock.members?.map(row => row.isSelected)).toEqual([true, false]);
        expect(refreshedBlock.lengthsExpanded).toBe(true);
        expect(refreshedBlock.members![1].lengthsExpanded).toBe(true);
        expect(fixture.nativeElement.querySelector('app-event-card-swim-lengths').lap).toBe(activity.getLaps()[1]);
    });

    it('preserves each original identity when lap IDs repeat, and sums fractional recorded time once', () => {
        const activity = createRestActivity([33.76, .51, 69.91, 8.14, 21.51]);
        activity.getLaps().forEach(lap => lap.lapId = 1);
        component.selectedActivities = [activity];
        component.ngOnChanges();
        const table = component.lapTableGroups[0].tables[0];
        const block = table.dataSource.data.find(row => row.members)!;
        expect(block.Duration).toBe('2:13.83');
        expect(new Set(block.members!.map(row => row.selectionKey)).size).toBe(5);
        component.toggleLapSelection(table, block);
        expect(table.selectedCount).toBe(5);
        expect(table.allLapRowsSelected).toBe(true);
        component.ngOnChanges();
        expect(component.lapTableGroups[0].tables[0].selectedCount).toBe(5);
    });

    it('shows partial HR coverage and keeps rest blocks isolated by activity', () => {
        const first = createRestActivity([10, 30], [100]);
        const second = createRestActivity([10, 30], [120, 140]);
        second.setID('second-rest-activity');
        component.selectedActivities = [first, second];
        component.ngOnChanges();
        expect(component.lapTableGroups[0].tables).toHaveLength(2);
        const [a, b] = component.lapTableGroups[0].tables;
        expect(a.dataSource.data.find(row => row.members)![DataHeartRateAvg.type]).toBe('100 bpm · 1/2 laps');
        component.toggleLapSelection(a, a.dataSource.data.find(row => row.members)!);
        expect(a.selectedCount).toBe(2);
        expect(b.selectedCount).toBe(0);
    });

    it('keeps a drill with a recorded active-length count separate when length details are missing', () => {
        const activity = createRestActivity([10, 30, 10]);
        activity.getLaps()[1].addStat(new DataActiveLengths(1));
        component.selectedActivities = [activity];
        component.ngOnChanges();
        fixture.detectChanges();
        const rows = component.lapTableGroups[0].tables[0].dataSource.data.filter(row => row.lap);
        expect(rows).toHaveLength(3);
        expect(rows.map(row => row.isRest)).toEqual([true, false, true]);
        expect(rows.every(row => !row.members)).toBe(true);
        expect(fixture.nativeElement.querySelectorAll('.lap-rest-row')).toHaveLength(2);
    });

    it('retains original recorded-length disclosures inside a rest block across refreshes', () => {
        const activity = createRestActivity([10, 30], [], true);
        component.selectedActivities = [activity];
        component.ngOnChanges();
        let block = component.lapTableGroups[0].tables[0].dataSource.data.find(row => row.members)!;
        expect(block.members?.map(row => row.hasLengths)).toEqual([true, true]);
        component.toggleLapLengths(block);
        component.toggleLapLengths(block.members![1]);
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('app-event-card-swim-lengths').lap).toBe(activity.getLaps()[1]);
        component.unitSettings = { ...getDefaultUserUnitSettings(), swimPaceUnits: [SwimPaceUnits.MinutesPer100Yard] };
        component.ngOnChanges();
        fixture.detectChanges();
        block = component.lapTableGroups[0].tables[0].dataSource.data.find(row => row.members)!;
        expect(block.lengthsExpanded).toBe(true);
        expect(block.members![1].lengthsExpanded).toBe(true);
        expect(fixture.nativeElement.querySelector('app-event-card-swim-lengths').lap).toBe(activity.getLaps()[1]);
        expect(haptics.selection).toHaveBeenCalledTimes(2);
    });

    it('shows stroke in swimming defaults and preserves per-lap metadata across filtered lap types', () => {
        const laps = [createRenderableLap(LapTypes.Manual), createRenderableLap(LapTypes.Interval), createRenderableLap(LapTypes.Manual)];

        const activity = {
            ...createActivity(laps), type: 'Swimming',
            getSwimLengths: () => [
                { index: 1, lapIndex: 1, type: 'active', stroke: 'freestyle', startDate: 0, endDate: 25_000 },
                { index: 2, lapIndex: 1, type: 'idle', stroke: 'backstroke', startDate: 25_000, endDate: 35_000 },
                { index: 3, lapIndex: 2, type: 'active', stroke: 'backstroke', startDate: 35_000, endDate: 60_000 },
                { index: 4, lapIndex: 3, type: 'active', stroke: 'breaststroke', startDate: 60_000, endDate: 85_000 },
                { index: 5, lapIndex: 3, type: 'active', stroke: 'butterfly', startDate: 85_000, endDate: 110_000 },
            ],
        } as unknown as ActivityInterface;

        component.canCustomize = true;
        component.selectedActivities = [activity];
        component.ngOnChanges();
        fixture.detectChanges();
        const manual = component.getDataSource(activity, LapTypes.Manual)?.data;
        const interval = component.getDataSource(activity, LapTypes.Interval)?.data;
        expect(manual?.map(row => row[EVENT_LAP_STROKE_COLUMN])).toEqual(['Freestyle', 'Mixed']);
        expect(interval?.map(row => row[EVENT_LAP_STROKE_COLUMN])).toEqual(['Backstroke']);
        expect(component.getColumns(activity, LapTypes.Manual)).toContain(EVENT_LAP_STROKE_COLUMN);
        expect(fixture.nativeElement.textContent).toContain('Freestyle');
        const table = component.lapTableGroups.find(group => group.lapType === LapTypes.Manual)!.tables[0];
        const footer = requireTestElement(fixture.nativeElement.querySelector('.lap-selected-summary-row'), HTMLElement);
        expect(footer.getAttribute('hidden')).toBe('');
        expect(haptics.selection).not.toHaveBeenCalled();
        component.toggleAllLapSelections(table);
        fixture.detectChanges();
        expect(footer.getAttribute('hidden')).toBeNull();
        expect(haptics.selection).toHaveBeenCalledTimes(1);
        expect(table.selectedSummary[EVENT_LAP_STROKE_COLUMN]).toBeUndefined();
    });

    it('lets owners hide and restore the default Stroke column without overwriting other saved sport layouts', async () => {
        const activity = {
            ...createActivity([createRenderableLap(LapTypes.Manual)]), type: 'Swimming',
            getSwimLengths: () => [{ index: 1, lapIndex: 1, type: 'active', stroke: 'freestyle', startDate: 0, endDate: 25_000 }],
        } as unknown as ActivityInterface;

        component.canCustomize = true;
        component.selectedActivities = [activity];
        eventDetailsSettings.set(normalizeEventDetailsSettings({ lapTableColumnsBySportFamily: { running: [] } }));
        fixture.detectChanges();
        component.ngOnChanges();
        expect(component.getColumns(activity, LapTypes.Manual)).toContain(EVENT_LAP_STROKE_COLUMN);
        await component.onLapColumnSelectionChange('swimming', createLapColumnSelectionChange([EVENT_LAP_STROKE_COLUMN], false));
        expect(component.getColumns(activity, LapTypes.Manual)).not.toContain(EVENT_LAP_STROKE_COLUMN);
        expect(component.getColumnsToDisplay('Running')).toEqual(['#']);
        expect(updateLapTableColumns.mock.calls[0][1]).not.toContain(EVENT_LAP_STROKE_COLUMN);
        await component.onLapColumnSelectionChange('swimming', createLapColumnSelectionChange([EVENT_LAP_STROKE_COLUMN]));
        expect(component.getColumns(activity, LapTypes.Manual)).toContain(EVENT_LAP_STROKE_COLUMN);
        expect(updateLapTableColumns.mock.calls[1][1]).toContain(EVENT_LAP_STROKE_COLUMN);
    });

    it('keeps custom swim choices and hides stroke when no recorded stroke is available', () => {
        const activity = { ...createActivity([createRenderableLap(LapTypes.Manual)]), type: 'Swimming' } as ActivityInterface;
        component.canCustomize = true;
        component.selectedActivities = [activity];
        component.ngOnChanges();
        expect(component.getColumnsToDisplay('Swimming')).toContain(EVENT_LAP_STROKE_COLUMN);
        expect(component.getColumns(activity, LapTypes.Manual)).not.toContain(EVENT_LAP_STROKE_COLUMN);
        const group = component.lapColumnMenuGroups[0];
        expect(group.metricAvailability[EVENT_LAP_STROKE_COLUMN].label).toContain('No data');
        eventDetailsSettings.set(normalizeEventDetailsSettings({ lapTableColumnsBySportFamily: { swimming: [DataDuration.type] } }));
        fixture.detectChanges();
        expect(component.getColumnsToDisplay('Swimming')).toEqual(['#', DataDuration.type]);
    });

    it('does not offer swim columns or show cycling crank cycles as total strokes', () => {
        const cyclingLap = {
            ...createRenderableLap(LapTypes.Manual),
            getStat: (type: string) => type === DataTotalCycles.type ? new DataTotalCycles(500) : undefined,
        } as LapInterface;

        const cycling = { ...createActivity([cyclingLap]), type: 'Cycling' } as ActivityInterface;
        component.canCustomize = true;
        eventDetailsSettings.set(normalizeEventDetailsSettings({ lapTableColumnsBySportFamily: {
            cycling: [DataDuration.type, EVENT_LAP_STROKES_COLUMN, EVENT_LAP_SWOLF_COLUMN, EVENT_LAP_STROKE_COLUMN],
        } }));
        fixture.detectChanges();
        component.selectedActivities = [cycling];
        component.ngOnChanges();
        fixture.detectChanges();
        expect(component.getColumns(cycling, LapTypes.Manual)).toEqual(['selection', '#', DataDuration.type]);
        const offered = component.lapColumnMenuGroups[0].metricGroups.flatMap(group => group.metrics.map(metric => metric.type));
        expect(offered).not.toContain(EVENT_LAP_STROKES_COLUMN);
        expect(offered).not.toContain(EVENT_LAP_SWOLF_COLUMN);
        expect(offered).not.toContain(EVENT_LAP_STROKE_COLUMN);
    });

    it('gives column feedback only for accepted changes and confirmed saves, keeping initialization and no-ops silent', async () => {
        component.canCustomize = true;
        component.selectedActivities = [createActivity([createRenderableLap(LapTypes.Manual)])];
        component.ngOnChanges();
        fixture.detectChanges();
        expect(haptics.selection).not.toHaveBeenCalled();
        await component.onLapColumnSelectionChange('running', createLapColumnSelectionChange([DataPaceAvg.type]));
        expect(haptics.selection).not.toHaveBeenCalled();
        expect(updateLapTableColumns).not.toHaveBeenCalled();
        let finishSave: (() => void) | undefined;
        updateLapTableColumns.mockImplementationOnce(() => new Promise<void>(resolve => { finishSave = resolve; }));
        const saving = component.onLapColumnSelectionChange('running', createLapColumnSelectionChange([DataSpeedMin.type]));
        expect(haptics.selection).toHaveBeenCalledTimes(1);
        expect(haptics.success).not.toHaveBeenCalled();
        await component.onLapColumnSelectionChange('running', createLapColumnSelectionChange([DataSpeedMax.type]));
        expect(haptics.selection).toHaveBeenCalledTimes(1);
        finishSave!();
        await saving;
        expect(haptics.success).toHaveBeenCalledTimes(1);
        updateLapTableColumns.mockRejectedValueOnce(new Error('save failed'));
        await component.onLapColumnSelectionChange('running', createLapColumnSelectionChange([DataSpeedMax.type]));
        expect(haptics.selection).toHaveBeenCalledTimes(2);
        expect(haptics.error).toHaveBeenCalledTimes(1);
        expect(haptics.success).toHaveBeenCalledTimes(1);
    });

    it('rolls back only a failed swimming layout without discarding another sport save or lap selection', async () => {
        const swimming = {
            ...createActivity([createRenderableLap(LapTypes.Manual)]), type: 'Swimming',
            getSwimLengths: () => [{ index: 1, lapIndex: 1, type: 'active', stroke: 'freestyle', startDate: 0, endDate: 25_000 }],
        } as unknown as ActivityInterface;

        const running: ActivityInterface = { ...createActivity([createRenderableLap(LapTypes.Manual)]), getID: () => 'running-activity' };
        component.canCustomize = true;
        component.selectedActivities = [swimming, running];
        eventDetailsSettings.set(normalizeEventDetailsSettings({ lapTableColumnsBySportFamily: { running: [] } }));
        fixture.detectChanges();
        component.ngOnChanges();
        const swimTable = component.lapTableGroups[0].tables.find(table => table.activity === swimming)!;
        component.toggleAllLapSelections(swimTable);
        let rejectSwimSave!: (error: Error) => void;
        updateLapTableColumns.mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { rejectSwimSave = reject; }));

        const savingSwimming = component.onLapColumnSelectionChange(
            'swimming', createLapColumnSelectionChange([EVENT_LAP_STROKE_COLUMN], false),
        );

        await component.onLapColumnSelectionChange('running', createLapColumnSelectionChange([DataDuration.type]));
        rejectSwimSave(new Error('swimming save failed'));
        await savingSwimming;
        fixture.detectChanges();

        expect(component.getColumnsToDisplay('Running')).toEqual(['#', DataDuration.type]);
        expect(component.getColumns(swimming, LapTypes.Manual)).toContain(EVENT_LAP_STROKE_COLUMN);
        expect(component.lapTableGroups[0].tables.find(table => table.activity === swimming)?.selectedCount).toBe(1);
        expect(component.savingLapColumnSportFamilies().size).toBe(0);
        expect(haptics.success).toHaveBeenCalledTimes(1);
        expect(haptics.error).toHaveBeenCalledTimes(1);
    });

    it('keeps a pending Stroke choice when another sport preference refreshes', async () => {
        const swimming = {
            ...createActivity([createRenderableLap(LapTypes.Manual)]), type: 'Swimming',
            getSwimLengths: () => [{ index: 1, lapIndex: 1, type: 'active', stroke: 'freestyle', startDate: 0, endDate: 25_000 }],
        } as unknown as ActivityInterface;

        component.canCustomize = true;
        component.selectedActivities = [swimming];
        component.ngOnChanges();
        let finishSave!: () => void;
        updateLapTableColumns.mockImplementationOnce(() => new Promise<void>(resolve => { finishSave = resolve; }));

        const saving = component.onLapColumnSelectionChange(
            'swimming', createLapColumnSelectionChange([EVENT_LAP_STROKE_COLUMN], false),
        );

        eventDetailsSettings.set(normalizeEventDetailsSettings({ lapTableColumnsBySportFamily: { running: [DataDuration.type] } }));
        fixture.detectChanges();
        const group = component.lapColumnMenuGroups[0];
        const strokeStillHidden = !component.getColumns(swimming, LapTypes.Manual).includes(EVENT_LAP_STROKE_COLUMN);
        const strokeStillUnchecked = !group.selectedMetricTypes.includes(EVENT_LAP_STROKE_COLUMN);
        finishSave();
        await saving;

        expect(strokeStillHidden).toBe(true);
        expect(strokeStillUnchecked).toBe(true);
        expect(component.getColumnsToDisplay('Running')).toEqual(['#', DataDuration.type]);
        expect(component.getColumns(swimming, LapTypes.Manual)).not.toContain(EVENT_LAP_STROKE_COLUMN);
        expect(haptics.selection).toHaveBeenCalledTimes(1);
        expect(haptics.success).toHaveBeenCalledTimes(1);
        expect(haptics.error).not.toHaveBeenCalled();
    });

    it('keeps typing and unchanged column-menu selections silent with feedback for menu actions', () => {
        component.canCustomize = true;
        component.selectedActivities = [
            createActivity([createRenderableLap(LapTypes.Manual)]),
            { ...createActivity([createRenderableLap(LapTypes.Manual)]), type: 'Cycling', getID: () => 'activity-2' } as ActivityInterface,
        ];
        component.ngOnChanges();
        fixture.detectChanges();
        const group = component.activeLapColumnMenuGroup!;
        component.onLapColumnMenuSportFamilyChange('running');
        component.onLapColumnMetricSearchInput(group, { target: { value: 'stroke' } } as unknown as Event);
        expect(haptics.selection).not.toHaveBeenCalled();
        component.clearLapColumnMetricSearch(group);
        expect(haptics.selection).toHaveBeenCalledTimes(1);
        component.clearLapColumnMetricSearch(group);
        component.onLapColumnMenuSportFamilyChange('invalid');
        expect(haptics.selection).toHaveBeenCalledTimes(1);
        component.onLapColumnMenuSportFamilyChange('cycling');
        expect(haptics.selection).toHaveBeenCalledTimes(2);
        component.onLapColumnMenuSportFamilyChange('cycling');
        expect(haptics.selection).toHaveBeenCalledTimes(2);
        fixture.nativeElement.querySelector('button[aria-label="Choose lap columns"]').click();
        expect(haptics.selection).toHaveBeenCalledTimes(3);
    });

    it('should resolve renderable lap types when visible laps exist', () => {
        const activity = createActivity([
            createRenderableLap(LapTypes.Manual),
        ]);

        component.selectedActivities = [activity];
        component.ngOnChanges();

        expect(component.availableLapTypes).toEqual([LapTypes.Manual]);
        expect(component.lapTableGroups).toHaveLength(1);
        expect(component.lapTableGroups[0]?.tables[0]?.dataSource.data[0].Duration).toBe('0:12.85');
        expect(component.getDataSource(activity, LapTypes.Manual)?.data[0].Duration).toBe('0:12.85');
    });

    it('renders a single lap type without tab chrome', () => {
        const activity = createActivity([createRenderableLap(LapTypes.Manual)]);
        component.selectedActivities = [activity];
        component.ngOnChanges();
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('mat-tab-group')).toBeNull();
        expect(fixture.nativeElement.querySelector('table[mat-table]')).toBeTruthy();
    });

    it('renders tabs when multiple lap types are available', () => {
        const activity = createActivity([
            createRenderableLap(LapTypes.Manual),
            createRenderableLap(LapTypes.AutoLap),
        ]);

        component.selectedActivities = [activity];
        component.ngOnChanges();
        fixture.detectChanges();

        expect(component.lapTableGroups).toHaveLength(2);
        expect(fixture.nativeElement.querySelector('mat-tab-group')).toBeTruthy();
    });

    it('shows running pace instead of a mislabeled average speed column', () => {
        const pace = new DataPaceAvg(300);

        const activity = createActivity([{
            ...createRenderableLap(LapTypes.Manual),
            getStat: (type: string) => type === DataPaceAvg.type ? pace : undefined,
        } as unknown as LapInterface]);

        component.selectedActivities = [activity];

        component.ngOnChanges();

        expect(component.getColumns(activity, LapTypes.Manual)).toContain(DataPaceAvg.type);
        expect(component.getColumns(activity, LapTypes.Manual)).not.toContain(DataSpeedAvg.type);
        expect(component.getDataSource(activity, LapTypes.Manual)?.data[0][DataPaceAvg.type]).toBe('05:00 min/km');
    });

    it('shows pace for persisted speed-only laps after Sports Lib JSON hydration', () => {
        const hydratedEvent = EventImporterJSON.getEventFromJSON({
            name: 'speed-only laps',
            startDate: 0,
            endDate: 2000,
            srcFileType: FileType.FIT,
            description: null,
            isMerge: false,
            privacy: Privacy.Private,
            powerCurve: null,
            stats: {},
            activities: [{
                name: null,
                startDate: 0,
                endDate: 2000,
                type: ActivityTypes.Running,
                powerMeter: false,
                trainer: false,
                powerCurve: null,
                stats: {},
                streams: [],
                laps: [4, 5].map((averageSpeed, index) => ({
                    lapId: index + 1,
                    startDate: index * 1000,
                    endDate: (index + 1) * 1000,
                    startIndex: null,
                    endIndex: null,
                    type: LapTypes.Manual,
                    stats: { [DataSpeedAvg.type]: averageSpeed },
                })),
                creator: { name: 'test', devices: [] },
                intensityZones: [],
                events: [],
            }],
        });

        const activity = hydratedEvent.getFirstActivity();
        component.event = hydratedEvent;
        component.selectedActivities = [activity];

        component.ngOnChanges();

        expect(component.getColumns(activity, LapTypes.Manual)).toContain(DataPaceAvg.type);
        const rows = component.getDataSource(activity, LapTypes.Manual)?.data;
        expect(rows?.[0]).toMatchObject({
            '#': 'Summary',
            isLapAverage: true,
            [DataPaceAvg.type]: '03:45 min/km',
        });
        expect(rows?.[1]).toMatchObject({ '#': 1, [DataPaceAvg.type]: '04:10 min/km' });
        expect(rows?.[2]).toMatchObject({ '#': 2, [DataPaceAvg.type]: '03:20 min/km' });
    });

    it.each(['Running', 'Cycling', 'Swimming', 'Hiking'])('omits the persistent summary for a single %s lap without hiding the lap or selection', sport => {
        const lap = {
            ...createRenderableLap(LapTypes.Manual),
            getDuration: () => new DataDuration(60),
            getStat: (type: string) => type === DataHeartRateAvg.type ? new DataHeartRateAvg(130) : undefined,
        } as unknown as LapInterface;

        const activity = { ...createActivity([lap]), type: sport } as ActivityInterface;
        component.selectedActivities = [activity];
        component.ngOnChanges();
        fixture.detectChanges();

        const table = component.lapTableGroups[0].tables[0];
        expect(table.dataSource.data).toHaveLength(1);
        expect(table.dataSource.data[0]).toMatchObject({ '#': 1, [DataHeartRateAvg.type]: '130 bpm' });
        expect(table.dataSource.data[0].lap).toBe(lap);
        expect(fixture.nativeElement.querySelector('.lap-average-row')).toBeNull();
        expect(fixture.nativeElement.querySelectorAll('mat-row:not(.lap-length-detail-row)')).toHaveLength(1);
        expect(haptics.selection).not.toHaveBeenCalled();
        fixture.nativeElement.querySelector('input[aria-label="Select lap 1"]').click();
        fixture.detectChanges();
        expect(table.selectedCount).toBe(1);
        expect(fixture.nativeElement.querySelector('.lap-selected-summary-row:not([hidden])')?.textContent)
            .toContain('Selected summary · 1');
        expect(haptics.selection).toHaveBeenCalledOnce();
    });

    it('adds and removes the persistent summary as the visible lap count changes', () => {
        const laps = [300, 330].map(pace => ({
            ...createRenderableLap(LapTypes.Manual),
            getStat: (type: string) => type === DataPaceAvg.type ? new DataPaceAvg(pace) : undefined,
        } as unknown as LapInterface));

        const activity = createActivity(laps);
        component.selectedActivities = [activity];
        component.ngOnChanges();
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelectorAll('.lap-average-row')).toHaveLength(1);
        expect(component.getDataSource(activity, LapTypes.Manual)?.data[0][DataPaceAvg.type]).toBe('05:15 min/km');

        laps.pop();
        component.ngOnChanges();
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('.lap-average-row')).toBeNull();
        expect(component.getDataSource(activity, LapTypes.Manual)?.data).toHaveLength(1);

        laps.push({ ...createRenderableLap(LapTypes.Manual),
            getStat: (type: string) => type === DataPaceAvg.type ? new DataPaceAvg(330) : undefined,
        } as unknown as LapInterface);
        component.ngOnChanges();
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelectorAll('.lap-average-row')).toHaveLength(1);
        expect(component.getDataSource(activity, LapTypes.Manual)?.data).toHaveLength(3);
    });

    it('counts laps per activity and lap type instead of across the entire event', () => {
        const createMeasuredLap = (type: LapTypes) => ({ ...createRenderableLap(type),
            getStat: (metric: string) => metric === DataHeartRateAvg.type ? new DataHeartRateAvg(130) : undefined,
        } as unknown as LapInterface);

        const running = createActivity([createMeasuredLap(LapTypes.Manual), createMeasuredLap(LapTypes.AutoLap)]);

        const cycling = { ...createActivity([createMeasuredLap(LapTypes.Manual), createMeasuredLap(LapTypes.Manual)]),
            getID: () => 'cycling', type: 'Cycling',
        } as ActivityInterface;

        component.selectedActivities = [running, cycling];
        component.ngOnChanges();

        for (const type of [LapTypes.Manual, LapTypes.AutoLap]) {
            expect(component.getDataSource(running, type)?.data).toHaveLength(1);
            expect(component.getDataSource(running, type)?.data[0].isLapAverage).not.toBe(true);
        }

        expect(component.getDataSource(cycling, LapTypes.Manual)?.data).toHaveLength(3);
        expect(component.getDataSource(cycling, LapTypes.Manual)?.data[0].isLapAverage).toBe(true);
    });

    it('keeps persistent and selected summary labels across the two pinned identifier columns', () => {
        const activity = createActivity([300, 330].map(pace => ({
            ...createRenderableLap(LapTypes.Manual),
            getStat: (type: string) => type === DataPaceAvg.type ? new DataPaceAvg(pace) : undefined,
        } as unknown as LapInterface)));

        component.selectedActivities = [activity];
        component.ngOnChanges();
        fixture.detectChanges();

        const table = component.lapTableGroups[0].tables[0];
        const summary = requireTestElement(fixture.nativeElement.querySelector('.lap-average-row'), HTMLElement);
        expect(summary.querySelector('.lap-average-label')?.textContent?.trim()).toBe('Summary');
        expect(summary.querySelector('.lap-average-index-spacer')?.textContent?.trim()).toBe('');
        expect(summary.querySelector('.lap-average-index-spacer .lap-index-label')).toBeNull();
        expect(summary.querySelector('mat-checkbox')).toBeNull();
        expect(fixture.nativeElement.querySelectorAll('mat-row:not(.lap-length-detail-row)')).toHaveLength(3);
        expect(component.isLapAverageRow(0, table.dataSource.data[0])).toBe(true);
        expect(component.isLapDataRow(0, table.dataSource.data[0])).toBe(false);
        expect(component.isLapAverageRow(1, table.dataSource.data[1])).toBe(false);
        expect(component.isLapDataRow(1, table.dataSource.data[1])).toBe(true);
        expect(fixture.nativeElement.querySelectorAll('input[aria-label^="Select lap "]')).toHaveLength(2);

        fixture.nativeElement.querySelector('input[aria-label="Select lap 1"]').click();
        fixture.detectChanges();
        const footer = requireTestElement(fixture.nativeElement.querySelector('.lap-selected-summary-row:not([hidden])'), HTMLElement);
        expect(footer.querySelector('.lap-selected-summary-label')?.textContent).toContain('Selected summary · 1');
        expect(footer.querySelector('.lap-selected-summary-index-spacer')?.textContent?.trim()).toBe('');
        expect(haptics.selection).toHaveBeenCalledOnce();
    });

    it('shows unit-aware metric averages directly below the table header', () => {
        const activity = createActivity([300, 330].map((pace) => ({
            ...createRenderableLap(LapTypes.Manual),
            getStat: (type: string) => type === DataPaceAvg.type ? new DataPaceAvg(pace) : undefined,
        } as unknown as LapInterface)));

        component.selectedActivities = [activity];

        component.ngOnChanges();

        const rows = component.getDataSource(activity, LapTypes.Manual)?.data;
        expect(rows?.[0]).toMatchObject({
            '#': 'Summary',
            isLapAverage: true,
            [DataPaceAvg.type]: '05:15 min/km',
        });
        expect(rows?.[1]?.['#']).toBe(1);
    });

    it('does not average accumulated lap totals', () => {
        const activity = createActivity([120, 180].map((duration, index) => ({
            ...createRenderableLap(LapTypes.Manual),
            getDuration: () => new DataDuration(duration),
            getStat: (type: string) => type === DataPaceAvg.type
                ? new DataPaceAvg(index === 0 ? 300 : 330)
                : undefined,
        } as unknown as LapInterface)));

        component.selectedActivities = [activity];

        component.ngOnChanges();

        const averageRow = component.getDataSource(activity, LapTypes.Manual)?.data[0];
        expect(averageRow).toMatchObject({
            '#': 'Summary',
            [DataPaceAvg.type]: '05:15 min/km',
        });
        expect(averageRow).not.toHaveProperty(DataDuration.type);
    });

    it('keeps table average rows sport-aware', () => {
        const running = createActivity([300, 300].map(pace => ({
            ...createRenderableLap(LapTypes.Manual),
            getStat: (type: string) => type === DataPaceAvg.type ? new DataPaceAvg(pace) : undefined,
        } as unknown as LapInterface)));

        const cycling = {
            ...createActivity([5, 5].map(speed => ({
                ...createRenderableLap(LapTypes.Manual),
                getStat: (type: string) => type === DataSpeedAvg.type ? new DataSpeedAvg(speed) : undefined,
            } as unknown as LapInterface))),
            getID: () => 'activity-2',
            type: 'Cycling',
        } as ActivityInterface;

        component.selectedActivities = [running, cycling];

        component.ngOnChanges();

        expect(component.getDataSource(running, LapTypes.Manual)?.data[0]).toMatchObject({
            '#': 'Summary',
            isLapAverage: true,
            [DataPaceAvg.type]: '05:00 min/km',
        });
        expect(component.getDataSource(cycling, LapTypes.Manual)?.data[0]).toMatchObject({
            '#': 'Summary',
            isLapAverage: true,
            [DataSpeedAvg.type]: '18.00 km/h',
        });
    });

    it.each(['Climbing', 'Rock Climbing', 'Indoor Climbing', 'Bouldering', 'Floor Climbing'])('omits unconfigured effort columns for %s without changing raw lap stats', sport => {
            const speed = new DataSpeedAvg(5);

            const lap = { ...createRenderableLap(LapTypes.Manual),
                getStat: (type: string) => type === DataSpeedAvg.type ? speed : undefined,
            } as unknown as LapInterface;

            const activity = { ...createActivity([lap]), type: sport } as ActivityInterface;
            component.selectedActivities = [activity];
            component.ngOnChanges();

            expect(component.getColumnsToDisplay(sport)).not.toContain(DataSpeedAvg.type);
            expect(component.getDataSource(activity, LapTypes.Manual)?.data[0][DataSpeedAvg.type]).toBeUndefined();
            expect(component.lapColumnMenuGroups[0].selectedMetricTypes).not.toContain(DataSpeedAvg.type);
            expect(lap.getStat(DataSpeedAvg.type)).toBe(speed);
        });

    it('keeps movement sport defaults alongside climbing in a mixed lap view', () => {
        const lap = { ...createRenderableLap(LapTypes.Manual),
            getStat: (type: string) => type === DataSpeedAvg.type ? new DataSpeedAvg(5)
                : type === DataPaceAvg.type ? new DataPaceAvg(300) : undefined,
        } as unknown as LapInterface;

        const climbing: ActivityInterface = { ...createActivity([lap]), type: ActivityTypes.Climbing, getID: () => 'climbing' };
        const hiking: ActivityInterface = { ...createActivity([lap]), type: ActivityTypes.Hiking, getID: () => 'hiking' };
        const running: ActivityInterface = { ...createActivity([lap]), getID: () => 'running' };
        component.selectedActivities = [climbing, hiking, running];
        component.ngOnChanges();

        expect(component.getColumns(climbing, LapTypes.Manual)).not.toContain(DataSpeedAvg.type);
        expect(component.getColumns(hiking, LapTypes.Manual)).toContain(DataSpeedAvg.type);
        expect(component.getColumns(running, LapTypes.Manual)).toContain(DataPaceAvg.type);
        expect(component.lapColumnMenuGroups.find(group => group.family === 'other')?.selectedMetricTypes).toContain(DataSpeedAvg.type);
    });

    it('retains saved climbing speed and pace columns and avoids saving a hidden default accidentally', async () => {
        const lap = { ...createRenderableLap(LapTypes.Manual),
            getStat: (type: string) => type === DataSpeedAvg.type ? new DataSpeedAvg(5)
                : type === DataPaceAvg.type ? new DataPaceAvg(300) : undefined,
        } as unknown as LapInterface;

        const activity: ActivityInterface = { ...createActivity([lap]), type: ActivityTypes.Climbing };
        component.canCustomize = true;
        component.selectedActivities = [activity];
        component.ngOnChanges();
        await component.onLapColumnSelectionChange('other', createLapColumnSelectionChange([DataHeartRateMin.type]));
        expect(updateLapTableColumns.mock.calls[0][1]).not.toContain(DataSpeedAvg.type);

        eventDetailsSettings.set(normalizeEventDetailsSettings({ lapTableColumnsBySportFamily: {
            other: [DataSpeedAvg.type, DataPaceAvg.type],
        } }));
        fixture.detectChanges();
        component.ngOnChanges();
        expect(component.getColumns(activity, LapTypes.Manual)).toEqual(['selection', '#', DataSpeedAvg.type, DataPaceAvg.type]);
        expect(component.lapColumnMenuGroups[0].selectedMetricTypes).toEqual([DataSpeedAvg.type, DataPaceAvg.type]);
    });

    it('uses speed for cycling laps', () => {
        const speed = new DataSpeedAvg(5);

        const activity = {
            ...createActivity([{
                ...createRenderableLap(LapTypes.Manual),
                getStat: (type: string) => type === DataSpeedAvg.type ? speed : undefined,
            } as unknown as LapInterface]),
            type: 'Cycling',
        } as ActivityInterface;

        component.selectedActivities = [activity];

        component.ngOnChanges();

        expect(component.getColumns(activity, LapTypes.Manual)).toContain(DataSpeedAvg.type);
        expect(component.getDataSource(activity, LapTypes.Manual)?.data[0][DataSpeedAvg.type]).toBe('18.00 km/h');
    });

    it('renders selected cycling speed minimum and maximum lap metrics', async () => {
        const activity = {
            ...createActivity([{
                ...createRenderableLap(LapTypes.Manual),
                getStat: (type: string) => {
                    if (type === DataSpeedAvg.type) {
                        return new DataSpeedAvg(5);
                    }
                    if (type === DataSpeedMin.type) {
                        return new DataSpeedMin(1);
                    }
                    if (type === DataSpeedMax.type) {
                        return new DataSpeedMax(10);
                    }
                    return undefined;
                },
            } as unknown as LapInterface]),
            type: 'Cycling',
        } as ActivityInterface;

        component.canCustomize = true;
        component.selectedActivities = [activity];
        eventDetailsSettings.set(normalizeEventDetailsSettings({
            lapTableColumnsBySportFamily: { cycling: [] },
        }));
        fixture.detectChanges();

        component.ngOnChanges();
        await component.onLapColumnSelectionChange(
            'cycling',
            createLapColumnSelectionChange([DataSpeedAvg.type, DataSpeedMin.type, DataSpeedMax.type]),
        );

        expect(component.getColumns(activity, LapTypes.Manual)).toEqual([
            'selection',
            '#',
            DataSpeedAvg.type,
            DataSpeedMin.type,
            DataSpeedMax.type,
        ]);
        expect(component.getDataSource(activity, LapTypes.Manual)?.data).toEqual([
            {
                '#': 1,
                [DataSpeedAvg.type]: '18.00 km/h',
                [DataSpeedMin.type]: '3.60 km/h',
                [DataSpeedMax.type]: '36.00 km/h',
            },
        ]);
    });

    it('updates an owner-selected sport family column layout immediately and persists it', async () => {
        const activity = createActivity([createRenderableLap(LapTypes.Manual)]);
        component.canCustomize = true;
        component.selectedActivities = [activity];
        eventDetailsSettings.set(normalizeEventDetailsSettings({
            lapTableColumnsBySportFamily: { running: [] },
        }));
        fixture.detectChanges();
        component.ngOnChanges();

        await component.onLapColumnSelectionChange(
            'running',
            createLapColumnSelectionChange([DataPaceAvg.type]),
        );

        expect(component.getColumnsToDisplay('Running')).toEqual(['#', DataPaceAvg.type]);
        expect(updateLapTableColumns).toHaveBeenCalledWith('running', [DataPaceAvg.type]);
    });

    it('keeps the open column menu group stable while a selected column refreshes the table', async () => {
        const activity = createActivity([{
            ...createRenderableLap(LapTypes.Manual),
            getStat: (type: string) => type === DataHeartRateMax.type
                ? new DataHeartRateMax(175)
                : undefined,
        } as unknown as LapInterface]);

        component.canCustomize = true;
        component.selectedActivities = [activity];
        eventDetailsSettings.set(normalizeEventDetailsSettings({
            lapTableColumnsBySportFamily: { running: [] },
        }));
        fixture.detectChanges();
        component.ngOnChanges();

        const runningGroup = component.activeLapColumnMenuGroup;

        if (!runningGroup) {
            throw new Error('Expected running lap column group');
        }

        component.onLapColumnMetricSearchInput(runningGroup, {
            target: { value: 'maximum heart rate' },
        } as unknown as Event);

        await component.onLapColumnSelectionChange(
            'running',
            createLapColumnSelectionChange([DataHeartRateMax.type]),
        );

        expect(component.activeLapColumnMenuGroup).toBe(runningGroup);
        expect(runningGroup.searchTerm).toBe('maximum heart rate');
        expect(runningGroup.selectedMetricTypes).toEqual([DataHeartRateMax.type]);
        expect(component.getColumns(activity, LapTypes.Manual)).toEqual([
            'selection',
            '#',
            DataHeartRateMax.type,
        ]);
    });

    it('keeps saved metrics checked and explains when the current laps have no data', () => {
        const activityWithHeartRate = createActivity([{
            ...createRenderableLap(LapTypes.Manual),
            getStat: (type: string) => type === DataHeartRateMax.type
                ? new DataHeartRateMax(175)
                : undefined,
        } as unknown as LapInterface]);

        const activityWithoutHeartRate: ActivityInterface = {
            ...createActivity([createRenderableLap(LapTypes.Manual)]),
            getID: () => 'activity-2',
        };

        component.canCustomize = true;
        eventDetailsSettings.set(normalizeEventDetailsSettings({
            lapTableColumnsBySportFamily: { running: [DataHeartRateMax.type] },
        }));
        component.selectedActivities = [activityWithHeartRate];
        fixture.detectChanges();
        component.ngOnChanges();

        expect(component.lapColumnMenuGroups.find((group) => group.family === 'running')
            ?.metricAvailability[DataHeartRateMax.type]?.availableTableCount).toBe(1);

        component.selectedActivities = [activityWithoutHeartRate];
        component.ngOnChanges();

        const runningGroup = component.lapColumnMenuGroups.find((group) => group.family === 'running');
        expect(runningGroup?.selectedMetricTypes).toEqual([DataHeartRateMax.type]);
        expect(runningGroup?.selectedUnavailableMetricCount).toBe(1);
        expect(runningGroup?.metricAvailability[DataHeartRateMax.type]).toEqual({
            availableTableCount: 0,
            tableCount: 1,
            label: 'No data in current laps — hidden from the table',
        });
        expect(runningGroup?.metricAvailability[DataSpeedAvg.type]?.label).toBeNull();
        expect(component.getColumns(activityWithoutHeartRate, LapTypes.Manual))
            .not.toContain(DataHeartRateMax.type);
    });

    it('reports partial availability across the current lap tables without clearing saved metrics', () => {
        const activityWithHeartRate = createActivity([{
            ...createRenderableLap(LapTypes.Manual),
            getStat: (type: string) => type === DataHeartRateMax.type
                ? new DataHeartRateMax(175)
                : undefined,
        } as unknown as LapInterface]);

        const activityWithoutHeartRate: ActivityInterface = {
            ...createActivity([createRenderableLap(LapTypes.Manual)]),
            getID: () => 'activity-2',
        };

        component.canCustomize = true;
        eventDetailsSettings.set(normalizeEventDetailsSettings({
            lapTableColumnsBySportFamily: { running: [DataHeartRateMax.type] },
        }));
        component.selectedActivities = [activityWithHeartRate, activityWithoutHeartRate];
        fixture.detectChanges();
        component.ngOnChanges();

        const runningGroup = component.lapColumnMenuGroups.find((group) => group.family === 'running');
        expect(runningGroup?.selectedMetricTypes).toEqual([DataHeartRateMax.type]);
        expect(runningGroup?.selectedUnavailableMetricCount).toBe(0);
        expect(runningGroup?.metricAvailability[DataHeartRateMax.type]).toEqual({
            availableTableCount: 1,
            tableCount: 2,
            label: 'Available in 1 of 2 lap tables',
        });
        expect(component.getColumns(activityWithHeartRate, LapTypes.Manual))
            .toContain(DataHeartRateMax.type);
        expect(component.getColumns(activityWithoutHeartRate, LapTypes.Manual))
            .not.toContain(DataHeartRateMax.type);
    });

    it('retains selected metrics when selecting a metric from a filtered column search', async () => {
        const activity = createActivity([createRenderableLap(LapTypes.Manual)]);
        const initialMetricTypes = [DataDuration.type, DataPaceAvg.type];
        component.canCustomize = true;
        component.selectedActivities = [activity];
        eventDetailsSettings.set(normalizeEventDetailsSettings({
            lapTableColumnsBySportFamily: { running: [] },
        }));
        fixture.detectChanges();
        component.ngOnChanges();

        await component.onLapColumnSelectionChange(
            'running',
            createLapColumnSelectionChange(initialMetricTypes),
        );
        updateLapTableColumns.mockClear();

        const runningGroup = component.lapColumnMenuGroups.find((group) => group.family === 'running');

        if (!runningGroup) {
            throw new Error('Expected running lap column group');
        }

        component.onLapColumnMetricSearchInput(runningGroup, {
            target: { value: 'maximum heart rate' },
        } as unknown as Event);

        await component.onLapColumnSelectionChange(
            'running',
            createLapColumnSelectionChange([DataHeartRateMax.type]),
        );

        expect(component.getColumnsToDisplay('Running')).toEqual([
            '#',
            ...initialMetricTypes,
            DataHeartRateMax.type,
        ]);
        expect(updateLapTableColumns).toHaveBeenCalledWith('running', [
            ...initialMetricTypes,
            DataHeartRateMax.type,
        ]);
    });

    it('retains metrics outside the search when deselecting a filtered metric', async () => {
        const activity = createActivity([createRenderableLap(LapTypes.Manual)]);
        const initialMetricTypes = [DataDuration.type, DataPaceAvg.type, DataHeartRateMax.type];
        component.canCustomize = true;
        component.selectedActivities = [activity];
        eventDetailsSettings.set(normalizeEventDetailsSettings({
            lapTableColumnsBySportFamily: { running: initialMetricTypes },
        }));
        fixture.detectChanges();
        component.ngOnChanges();

        const runningGroup = component.lapColumnMenuGroups.find((group) => group.family === 'running');

        if (!runningGroup) {
            throw new Error('Expected running lap column group');
        }

        component.onLapColumnMetricSearchInput(runningGroup, {
            target: { value: 'maximum heart rate' },
        } as unknown as Event);

        await component.onLapColumnSelectionChange(
            'running',
            createLapColumnSelectionChange([DataHeartRateMax.type], false),
        );

        expect(component.getColumnsToDisplay('Running')).toEqual([
            '#',
            DataDuration.type,
            DataPaceAvg.type,
        ]);
        expect(updateLapTableColumns).toHaveBeenCalledWith('running', [
            DataDuration.type,
            DataPaceAvg.type,
        ]);
    });

    it('keeps independent column menu groups for multisport event details', () => {
        const running = createActivity([createRenderableLap(LapTypes.Manual)]);

        const cycling = {
            ...createActivity([createRenderableLap(LapTypes.Manual)]),
            getID: () => 'activity-2',
            type: 'Cycling',
        } as ActivityInterface;

        component.canCustomize = true;
        component.selectedActivities = [running, cycling];

        component.ngOnChanges();

        expect(component.lapColumnMenuGroups.map((group) => group.family)).toEqual(['running', 'cycling']);
        expect(component.lapColumnMenuGroups[0]?.selectedMetricTypes).toContain(DataPaceAvg.type);
        expect(component.lapColumnMenuGroups[1]?.selectedMetricTypes).toContain(DataSpeedAvg.type);
        expect(component.activeLapColumnMenuGroup?.family).toBe('running');

        component.onLapColumnMenuSportFamilyChange('cycling');

        expect(component.activeLapColumnMenuGroup?.family).toBe('cycling');

        component.ngOnChanges();

        expect(component.activeLapColumnMenuGroup?.family).toBe('cycling');
    });

    it('filters lap metric groups by typed metric and group names', () => {
        const activity = {
            ...createActivity([createRenderableLap(LapTypes.Manual)]),
            type: 'Cycling',
        } as ActivityInterface;

        component.canCustomize = true;
        component.selectedActivities = [activity];
        component.ngOnChanges();

        const cyclingGroup = component.lapColumnMenuGroups.find((group) => group.family === 'cycling');

        if (!cyclingGroup) {
            throw new Error('Expected cycling lap column group');
        }

        component.onLapColumnMetricSearchInput(cyclingGroup, {
            target: { value: 'min speed' },
        } as unknown as Event);

        expect(cyclingGroup.searchTerm).toBe('min speed');
        expect(cyclingGroup.filteredMetricGroups).toEqual(expect.arrayContaining([expect.objectContaining({
            label: 'Speed',
            metrics: [{ type: DataSpeedMin.type, label: 'Minimum' }],
        })]));

        component.onLapColumnMetricSearchInput(cyclingGroup, {
            target: { value: 'not a metric' },
        } as unknown as Event);

        expect(cyclingGroup.filteredMetricGroups).toEqual([]);

        component.clearLapColumnMetricSearch(cyclingGroup);

        expect(cyclingGroup.searchTerm).toBe('');
        expect(cyclingGroup.filteredMetricGroups).toBe(cyclingGroup.availableMetricGroups);
    });

    it('restores the prior column layout when its profile save fails', async () => {
        const activity = createActivity([createRenderableLap(LapTypes.Manual)]);
        updateLapTableColumns.mockRejectedValueOnce(new Error('save failed'));
        component.canCustomize = true;
        component.selectedActivities = [activity];
        component.ngOnChanges();

        await component.onLapColumnSelectionChange(
            'running',
            createLapColumnSelectionChange([DataSpeedMin.type]),
        );

        expect(component.getColumnsToDisplay('Running')).toContain(DataDuration.type);
        expect(snackBar.open).toHaveBeenCalledWith('Could not save lap columns. Please try again.', 'Close');
    });

    it('should format durations from cached lap data without the stopwatch formatter', () => {
        const activity = createActivity([{
            ...createRenderableLap(LapTypes.Manual),
            getDuration: () => ({
                getValue: () => 12.85,
            }),
        } as unknown as LapInterface]);

        component.selectedActivities = [activity];

        component.ngOnChanges();

        expect(component.getDataSource(activity, LapTypes.Manual)?.data[0].Duration).toBe('0:12.85');
    });

    it('hides a sole lap that duplicates the whole activity', () => {
        const activity = createHydratedActivity([{
            lapId: 1, startDate: 0, endDate: 600_000, startIndex: null, endIndex: null,
            type: LapTypes.session_end,
            stats: { [DataDuration.type]: 600, [DataDistance.type]: 2000 },
        }]);

        component.selectedActivities = [activity];

        component.ngOnChanges();

        expect(component.availableLapTypes).toEqual([]);
        expect(component.getDataSource(activity, LapTypes.session_end)).toBeUndefined();
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('app-event-section-header')).toBeNull();
    });

    it.each([
        { flags: { isMerge: true }, distanceUnits: DistanceUnits.Kilometers, distance: '2.00 Km' },
        { flags: { hasBenchmark: true }, distanceUnits: DistanceUnits.Miles, distance: '1.24 mi' },
        { flags: { isMerge: false, mergeType: 'benchmark' }, distanceUnits: DistanceUnits.Kilometers, distance: '2.00 Km' },
    ])('keeps both comparison whole-activity laps with $distanceUnits units', ({ flags, distanceUnits, distance }) => {
        const sources = [2000, 1998.33].map((lapDistance, index) => {
            const activity = createHydratedActivity([{
                lapId: 1, startDate: 0, endDate: 600_000, startIndex: null, endIndex: null,
                type: LapTypes.Unknown, stats: { [DataDuration.type]: 600, [DataDistance.type]: lapDistance },
            }]);

            activity.setID(`comparison-source-${index}`);

            return activity;
        });

        const before = sources.map(activity => JSON.stringify(activity.toJSON()));
        component.selectedActivities = sources;
        component.event = { ...flags, getActivities: () => sources } as EventInterface;
        component.unitSettings = { ...getDefaultUserUnitSettings(), distanceUnits };
        component.canCustomize = true;
        component.ngOnChanges();
        fixture.detectChanges();

        expect(component.availableLapTypes).toEqual([LapTypes.Unknown]);
        const tables = component.lapTableGroups[0].tables;
        expect(tables).toHaveLength(2);
        tables.forEach((table, index) => {
            expect(table.sourceActivity).toBe(sources[index]);
            expect(table.isWholeActivity).toBe(true);
            expect(table.dataSource.data).toHaveLength(1);
            expect(table.dataSource.data[0].lap).toBe(sources[index].getLaps()[0]);
            expect(table.dataSource.data[0].isLapAverage).toBeFalsy();
        });
        expect(tables[0].dataSource.data[0][DataDistance.type]).toBe(distance);
        expect(fixture.nativeElement.querySelectorAll('.lap-whole-activity-label')).toHaveLength(2);
        const headers = fixture.nativeElement.querySelectorAll('app-activity-toggle');
        sources.forEach((source, index) => expect(headers[index].activity).toBe(source));
        expect(component.comparisonActivitiesWithoutLaps).toEqual([]);
        expect(fixture.nativeElement.querySelector('[aria-label="Choose lap columns"]')).not.toBeNull();
        expect(haptics.selection).not.toHaveBeenCalled();

        component.selectedActivities = [sources[0]];
        component.ngOnChanges();
        fixture.detectChanges();
        expect(component.lapTableGroups[0].tables).toHaveLength(1);
        expect(fixture.nativeElement.querySelectorAll('.lap-whole-activity-label')).toHaveLength(1);
        expect(sources.map(activity => JSON.stringify(activity.toJSON()))).toEqual(before);
    });

    it('keeps rounded whole-activity source laps without a false cross-leg label', () => {
        const sources = [0, 1].map(index => {
            const activity = createHydratedActivity([{
                lapId: 1, startDate: 0, endDate: 600_000, startIndex: null, endIndex: null,
                type: LapTypes.Unknown, stats: { [DataDuration.type]: 600, [DataDistance.type]: 2000 },
            }]);

            activity.setID(`rounded-source-${index}`);

            return activity;
        });

        sources[0].endDate = new Date(599_000);
        const before = sources.map(activity => JSON.stringify(activity.toJSON()));
        component.selectedActivities = sources;
        component.event = { isMerge: true, getActivities: () => sources } as EventInterface;
        component.ngOnChanges();
        fixture.detectChanges();

        const tables = component.lapTableGroups[0].tables;
        expect(tables).toHaveLength(2);
        tables.forEach(table => {
            expect(table.isWholeActivity).toBe(true);
            expect(table.hasContextLabels).toBe(false);
            expect(table.dataSource.data[0].contextLabel).toBe('');
        });
        expect(fixture.nativeElement.querySelectorAll('.lap-whole-activity-label')).toHaveLength(2);
        expect(fixture.nativeElement.textContent).not.toContain('Across activity legs');
        expect(sources.map(activity => JSON.stringify(activity.toJSON()))).toEqual(before);
    });

    it('explains a comparison source with no laps and updates the message with source selection', () => {
        const withLap = createHydratedActivity([{
            lapId: 1, startDate: 0, endDate: 600_000, startIndex: null, endIndex: null,
            type: LapTypes.Unknown, stats: { [DataDuration.type]: 600, [DataDistance.type]: 2000 },
        }]);

        const withoutLaps = createHydratedActivity([]);
        withLap.setID('with-lap');
        withoutLaps.setID('without-laps');
        component.selectedActivities = [withLap, withoutLaps];
        component.event = { isMerge: true, getActivities: () => [withLap, withoutLaps] } as EventInterface;
        component.ngOnChanges();
        fixture.detectChanges();

        const emptyState = fixture.nativeElement.querySelector('.lap-source-empty-state');
        expect(emptyState.textContent).toContain('No laps recorded.');
        expect(emptyState.querySelector('app-activity-toggle').activity).toBe(withoutLaps);
        expect(component.lapTableGroups[0].tables[0].sourceActivity).toBe(withLap);

        component.selectedActivities = [withLap];
        component.ngOnChanges();
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('.lap-source-empty-state')).toBeNull();

        component.selectedActivities = [withoutLaps];
        component.ngOnChanges();
        fixture.detectChanges();
        expect(component.lapTableGroups).toEqual([]);
        expect(fixture.nativeElement.querySelector('app-event-section-header')).not.toBeNull();
        expect(fixture.nativeElement.querySelector('.lap-source-empty-state').textContent).toContain('No laps recorded.');
    });

    it('shows a source-specific message when no compared source recorded laps', () => {
        const sources = [createHydratedActivity([]), createHydratedActivity([])];
        sources.forEach((source, index) => source.setID(`empty-source-${index}`));
        component.selectedActivities = sources;
        component.event = { isMerge: true, getActivities: () => sources } as EventInterface;
        component.ngOnChanges();
        fixture.detectChanges();

        expect(component.lapTableGroups).toEqual([]);
        const states = fixture.nativeElement.querySelectorAll('.lap-source-empty-state');
        expect(states).toHaveLength(2);
        sources.forEach((source, index) => {
            expect(states[index].querySelector('app-activity-toggle').activity).toBe(source);
            expect(states[index].textContent).toContain('No laps recorded.');
        });
    });

    it('keeps swim intervals available when a comparison source has no original laps', () => {
        const source = createSwimIntervalFixture();
        source.setID('swim-with-lengths');
        source.getLaps().splice(0);
        component.selectedActivities = [source];
        component.event = { isMerge: true, getActivities: () => [source] } as EventInterface;
        component.ngOnChanges();
        fixture.detectChanges();

        expect(component.hasSwimIntervals).toBe(true);
        expect(component.lapTableGroups).toHaveLength(1);
        expect(component.comparisonActivitiesWithoutLaps).toEqual([]);
        expect(fixture.nativeElement.querySelector('.lap-source-empty-state')).toBeNull();

        component.setOriginalLaps(true);
        fixture.detectChanges();
        expect(component.lapTableGroups).toEqual([]);
        expect(component.comparisonActivitiesWithoutLaps).toEqual([source]);
        expect(fixture.nativeElement.querySelector('.lap-source-empty-state').textContent).toContain('No laps recorded.');
    });

    it('keeps a sole final lap visible when zero distance masks a missing duration', () => {
        const activity = createHydratedActivity([{
            lapId: 1, startDate: 0, endDate: 600_000, startIndex: null, endIndex: null,
            type: LapTypes.session_end, stats: { [DataDistance.type]: 0 },
        }]);

        activity.setDistance(new DataDistance(0));
        component.selectedActivities = [activity];
        component.ngOnChanges();
        fixture.detectChanges();

        expect(component.availableLapTypes).toEqual([LapTypes.session_end]);
        expect(component.getDataSource(activity, LapTypes.session_end)?.data).toHaveLength(1);
        expect(component.lapColumnMenuGroups).toHaveLength(1);
        expect(fixture.nativeElement.querySelector('app-event-section-header')).not.toBeNull();
    });

    it('keeps a final segment separate when the sequence timing is missing', () => {
        const activity = createActivity([
            createRenderableLap(LapTypes.Manual),
            { ...createRenderableLap(LapTypes.session_end), getDuration: () => new DataDuration(480) } as LapInterface,
        ]);

        component.selectedActivities = [activity];
        component.ngOnChanges();

        expect(component.availableLapTypes).toEqual([LapTypes.Manual, LapTypes.session_end]);
        expect(component.lapTableGroups).toHaveLength(2);
        const table = component.lapTableGroups[1].tables[0];
        expect(table.dataSource.data[0].Duration).toBe('8:00.00');
        component.toggleLapSelection(table, table.dataSource.data[0]);
        expect(table.selectedCount).toBe(1);
        expect(table.selectedSummary.Duration).toContain('1/1');
    });

    it.each([
        { distanceUnits: DistanceUnits.Kilometers, speedUnits: SpeedUnits.KilometersPerHour, distance: '1.70 Km', speed: '18.00 km/h' },
        { distanceUnits: DistanceUnits.Miles, speedUnits: SpeedUnits.MilesPerHour, distance: '1.06 mi', speed: '11.19 mph' },
    ])('formats a persisted final segment using $distanceUnits and $speedUnits', ({ distanceUnits, speedUnits, distance, speed }) => {
        const activity = createHydratedActivity([
            {
                lapId: 1, startDate: 0, endDate: 120_000, startIndex: null, endIndex: null,
                type: LapTypes.Manual, stats: { [DataDuration.type]: 120, [DataDistance.type]: 300 },
            },
            {
                lapId: 2, startDate: 120_000, endDate: 600_000, startIndex: null, endIndex: null,
                type: LapTypes.session_end,
                stats: { [DataDuration.type]: 480, [DataDistance.type]: 1700, [DataSpeedAvg.type]: 5 },
            },
        ]);

        component.selectedActivities = [activity];
        component.unitSettings = { ...getDefaultUserUnitSettings(), distanceUnits, speedUnits: [speedUnits] };
        component.ngOnChanges();

        const row = component.getDataSource(activity, LapTypes.Manual)?.data.find(row => row.lap?.type === LapTypes.session_end);
        expect(row).toMatchObject({ '#': 2, isFinalLap: true, Duration: '8:00.00', [DataDistance.type]: distance, [DataSpeedAvg.type]: speed });
        expect(component.getDataSource(activity, LapTypes.session_end)).toBeUndefined();
    });

    it('renders a final segment in the same table, preserving original values, summaries and selection', () => {
        const activity = createHydratedActivity([
            { lapId: 1, startDate: 0, endDate: 120_000, startIndex: null, endIndex: null,
                type: LapTypes.Manual, stats: { [DataDuration.type]: 120, [DataDistance.type]: 300, [DataHeartRateAvg.type]: 120 } },
            { lapId: 2, startDate: 120_000, endDate: 600_000, startIndex: null, endIndex: null,
                type: LapTypes.session_end, stats: { [DataDuration.type]: 480, [DataDistance.type]: 1700, [DataHeartRateAvg.type]: 150 } },
        ]);

        component.selectedActivities = [activity];
        component.ngOnChanges();
        fixture.detectChanges();

        expect(component.availableLapTypes).toEqual([LapTypes.Manual]);
        expect(fixture.nativeElement.querySelector('mat-tab-group')).toBeNull();
        expect(fixture.nativeElement.querySelectorAll('table[mat-table]')).toHaveLength(1);
        expect(fixture.nativeElement.querySelector('.lap-final-label')?.textContent.trim()).toBe('Final lap');
        const table = component.lapTableGroups[0].tables[0];
        const rows = table.dataSource.data.filter(row => !row.isLapAverage);
        expect(rows.map(row => row['#'])).toEqual([1, 2]);
        expect(rows.map(row => row.Duration)).toEqual(['2:00.00', '8:00.00']);
        expect(table.dataSource.data[0][DataHeartRateAvg.type]).toBe('135 bpm');
        expect(haptics.selection).not.toHaveBeenCalled();

        const checkbox = fixture.nativeElement.querySelectorAll('mat-row:not(.lap-average-row) mat-checkbox input')[1] as HTMLInputElement;
        checkbox.click();
        fixture.detectChanges();
        expect(table.selectedCount).toBe(1);
        expect(table.selection.selected[0].lap).toBe(activity.getLaps()[1]);
        expect(table.selectedSummary.Duration).toBe('8:00.00 · 1/1');
        expect(haptics.selection).toHaveBeenCalledTimes(1);
        const selectionKey = rows[1].selectionKey;

        component.unitSettings = { ...getDefaultUserUnitSettings(), distanceUnits: DistanceUnits.Miles };
        component.ngOnChanges();
        fixture.detectChanges();
        const refreshed = component.lapTableGroups[0].tables[0];
        expect(refreshed.selectedCount).toBe(1);
        expect(refreshed.selection.selected[0].selectionKey).toBe(selectionKey);
        expect(refreshed.selection.selected[0][DataDistance.type]).toBe('1.06 mi');
        expect(activity.getLaps().map(lap => lap.type)).toEqual([LapTypes.Manual, LapTypes.session_end]);
        expect(haptics.selection).toHaveBeenCalledTimes(1);

        component.toggleAllLapSelections(refreshed);
        expect(refreshed.selectedCount).toBe(2);
        expect(refreshed.selectedSummary.Duration).toContain('2/2');
    });

    it('keeps final-lap selection when a second lap scheme arrives and makes the assignment ambiguous', () => {
        const activity = createHydratedActivity([
            { lapId: 1, startDate: 0, endDate: 120_000, startIndex: null, endIndex: null,
                type: LapTypes.Manual, stats: { [DataDuration.type]: 120, [DataDistance.type]: 300 } },
            { lapId: 2, startDate: 120_000, endDate: 600_000, startIndex: null, endIndex: null,
                type: LapTypes.session_end, stats: { [DataDuration.type]: 480, [DataDistance.type]: 1700 } },
        ]);

        component.selectedActivities = [activity];
        component.ngOnChanges();
        const merged = component.lapTableGroups[0].tables[0];
        component.toggleLapSelection(merged, merged.dataSource.data.find(row => row.isFinalLap)!);
        const final = activity.getLaps()[1];
        activity.addLap(EventImporterJSON.getLapFromJSON({ lapId: 3, startDate: 0, endDate: 120_000,
            startIndex: null, endIndex: null, type: LapTypes.AutoLap,
            stats: { [DataDuration.type]: 120, [DataDistance.type]: 300 } }, 0));
        component.ngOnChanges();
        fixture.detectChanges();
        expect(component.lapTableGroups).toHaveLength(3);
        expect(fixture.nativeElement.querySelector('mat-tab-group')).not.toBeNull();
        const separate = component.lapTableGroups.find(group => group.lapType === LapTypes.session_end)!.tables[0];
        expect(separate.selectedCount).toBe(1);
        expect(separate.selection.selected[0].lap).toBe(final);
        expect(separate.selection.selected[0]['#']).toBe(1);
        expect(component.lapTableGroups.find(group => group.lapType === LapTypes.Manual)!.tables[0].selectedCount).toBe(0);
        expect(haptics.selection).toHaveBeenCalledTimes(1);
    });

    it('keeps a merged swim final segment last even when the source array is out of order', () => {
        const activity = createHydratedActivity([
            { lapId: 2, startDate: 120_000, endDate: 600_000, startIndex: null, endIndex: null,
                type: LapTypes.session_end, stats: { [DataDuration.type]: 480, [DataDistance.type]: 1700 } },
            { lapId: 1, startDate: 0, endDate: 120_000, startIndex: null, endIndex: null,
                type: LapTypes.Manual, stats: { [DataDuration.type]: 120, [DataDistance.type]: 300 } },
        ]);

        activity.type = ActivityTypes.Swimming;
        component.selectedActivities = [activity];
        component.ngOnChanges();
        fixture.detectChanges();
        const rows = component.lapTableGroups[0].tables[0].dataSource.data.filter(row => !row.isLapAverage);
        expect(rows.map(row => row.lap?.type)).toEqual([LapTypes.Manual, LapTypes.session_end]);
        expect(rows.map(row => row['#'])).toEqual([1, 2]);
        expect(rows[1].isFinalLap).toBe(true);
        expect(fixture.nativeElement.querySelector('.lap-final-label')).not.toBeNull();
    });

    it('uses the same visibility rule when another activity offers the hidden lap type', () => {
        const hidden = createHydratedActivity([{
            lapId: 1, startDate: 0, endDate: 600_000, startIndex: null, endIndex: null,
            type: LapTypes.session_end,
            stats: { [DataDuration.type]: 600, [DataDistance.type]: 2000 },
        }]);

        hidden.setID('hidden');

        const visible = createActivity([
            createRenderableLap(LapTypes.Manual), createRenderableLap(LapTypes.session_end),
        ]);

        component.selectedActivities = [hidden, visible];
        component.ngOnChanges();

        expect(component.getDataSource(hidden, LapTypes.session_end)).toBeUndefined();
        expect(component.getDataSource(visible, LapTypes.session_end)?.data).toHaveLength(1);
    });

    it('should exclude laps with a missing type from the rendered lap tables', () => {
        const activity = createActivity([
            createRenderableLap(undefined),
        ]);

        component.selectedActivities = [activity];

        component.ngOnChanges();

        expect(component.availableLapTypes).toEqual([]);
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('app-event-section-header')).toBeNull();
    });

    it('should hide the section when a lap type has no table rows', () => {
        const laps = [createRenderableLap(LapTypes.Manual)];
        const activity = createActivity(laps);
        component.selectedActivities = [activity];
        component.ngOnChanges();
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('app-event-section-header')).not.toBeNull();

        laps.splice(0);
        component.ngOnChanges();
        expect(component.availableLapTypes).toEqual([]);
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('mat-divider')).toBeNull();
        expect(fixture.nativeElement.querySelector('app-event-section-header')).toBeNull();
    });

    it('selects only lap rows, updates the selected footer, and supports select all', () => {
        const activity = createActivity([120, 180].map((duration, index) => ({
            ...createRenderableLap(LapTypes.Manual),
            getDuration: () => new DataDuration(duration),
            getStat: (type: string) => type === DataHeartRateMax.type
                ? new DataHeartRateMax(index === 0 ? 160 : 180)
                : undefined,
        } as unknown as LapInterface)));

        component.selectedActivities = [activity];
        component.ngOnChanges();
        fixture.detectChanges();

        const table = component.lapTableGroups[0]?.tables[0];

        if (!table) {
            throw new Error('Expected a lap table');
        }

        const [averageRow, firstLapRow, secondLapRow] = table.dataSource.data;

        if (!averageRow || !firstLapRow || !secondLapRow) {
            throw new Error('Expected the average row and two lap rows');
        }

        component.toggleLapSelection(table, averageRow);
        expect(table.selectedCount).toBe(0);
        expect(table.selection.selected).toEqual([]);

        component.toggleLapSelection(table, firstLapRow);
        fixture.detectChanges();

        expect(table.selectedCount).toBe(1);
        expect(table.selectedSummaryLabel).toBe('Selected summary · 1');
        expect(table.selectedSummary[DataDuration.type]).toContain(' · 1/1');
        expect(table.allLapRowsSelected).toBe(false);
        expect(table.someLapRowsSelected).toBe(true);
        expect(fixture.nativeElement.querySelector('.lap-selected-summary-row')).toBeTruthy();

        component.toggleAllLapSelections(table);
        expect(table.selectedCount).toBe(2);
        expect(table.allLapRowsSelected).toBe(true);
        expect(table.someLapRowsSelected).toBe(false);

        component.toggleAllLapSelections(table);
        fixture.detectChanges();
        expect(table.selectedCount).toBe(0);
        expect(fixture.nativeElement.querySelector('.lap-selected-summary-row').getAttribute('hidden')).toBe('');
    });

    it('keeps lap selections isolated per table and preserves them across column refreshes', async () => {
        const running = createActivity([createRenderableLap(LapTypes.Manual)]);

        const cycling = {
            ...createActivity([createRenderableLap(LapTypes.Manual)]),
            getID: () => 'activity-2',
            type: 'Cycling',
        } as ActivityInterface;

        component.canCustomize = true;
        component.selectedActivities = [running, cycling];
        component.ngOnChanges();

        const runningTable = component.lapTableGroups[0]?.tables.find((table) => table.activity === running);
        const cyclingTable = component.lapTableGroups[0]?.tables.find((table) => table.activity === cycling);
        const runningLapRow = runningTable?.dataSource.data.find((row) => !row.isLapAverage);

        if (!runningTable || !cyclingTable || !runningLapRow) {
            throw new Error('Expected independent running and cycling lap tables');
        }

        component.toggleLapSelection(runningTable, runningLapRow);
        expect(runningTable.selectedCount).toBe(1);
        expect(cyclingTable.selectedCount).toBe(0);

        await component.onLapColumnSelectionChange(
            'running',
            createLapColumnSelectionChange([DataHeartRateMax.type]),
        );

        const refreshedRunningTable = component.lapTableGroups[0]?.tables.find((table) => table.activity === running);
        const refreshedCyclingTable = component.lapTableGroups[0]?.tables.find((table) => table.activity === cycling);
        expect(refreshedRunningTable?.selectedCount).toBe(1);
        expect(refreshedCyclingTable?.selectedCount).toBe(0);
    });

    it('clears a table selection once that activity or lap type no longer appears', () => {
        const activity = createActivity([createRenderableLap(LapTypes.Manual)]);
        component.selectedActivities = [activity];
        component.ngOnChanges();

        const table = component.lapTableGroups[0]?.tables[0];
        const lapRow = table?.dataSource.data.find((row) => !row.isLapAverage);

        if (!table || !lapRow) {
            throw new Error('Expected a selectable lap row');
        }

        component.toggleLapSelection(table, lapRow);
        expect(table.selectedCount).toBe(1);

        component.selectedActivities = [];
        component.ngOnChanges();
        component.selectedActivities = [activity];
        component.ngOnChanges();

        expect(component.lapTableGroups[0]?.tables[0]?.selectedCount).toBe(0);
    });

    });
});

describe('EventCardLapsComponent source contracts', () => {
    it('uses a compact number column and keeps summary widths tied to the pinned columns', () => {
        const styles = readFileSync(
            resolve(process.cwd(), 'src/app/components/event/laps/event.card.laps.component.css'),
            'utf8',
        );

        expect(styles).toContain('--lap-index-column-width: 48px;');
        expect(styles).toContain('--lap-selection-column-width: 48px;');
        expect(styles).toMatch(/\.lap-context-table\s*\{\s*--lap-index-column-width: 128px;/);
        expect(styles).toContain('calc(var(--lap-selection-column-width) + var(--lap-index-column-width))');
        expect(styles).toContain('.lap-average-row .lap-average-label,');
        expect(styles).toContain('.lap-average-index-spacer,');
        expect(styles).not.toContain('136px');
    });

    it('should keep the metric search field within the lap column dialog', () => {
        const styles = readFileSync(
            resolve(process.cwd(), 'src/app/components/event/laps/event.card.laps.component.css'),
            'utf8',
        );

        expect(styles).toContain('.lap-column-search-field');
        expect(styles).toContain('box-sizing: border-box;');
        expect(styles).toContain('width: 100%;');
        expect(styles).toContain('.lap-column-availability-summary');
        expect(styles).toContain(".lap-selected-summary-row .mat-mdc-footer-cell");
        expect(styles).toContain("font-family: var(--qs-font-numeric-face), 'Inter', sans-serif;");
    });

    it('renders checkbox-only lap selection and a sticky selected-summary footer', () => {
        const template = readFileSync(
            resolve(process.cwd(), 'src/app/components/event/laps/event.card.laps.component.html'),
            'utf8',
        );

        expect(template).toContain("column === 'selection' || column === '#'");
        expect(template).toContain("[aria-label]=\"'Select all ' + lapTable.rowNoun + 's in this table'\"");
        expect(template).toContain("[aria-label]=\"(row.members ? 'Select laps ' : 'Select ' + lapTable.rowNoun + ' ') + row['#']\"");
        expect(template).toContain("column === 'selection' && !row.isLapAverage");
        expect(template).toContain('toggleAllLapSelections(lapTable)');
        expect(template).toContain('toggleLapSelection(lapTable, row)');
        expect(template).toContain('lapTable.selectedSummaryLabel');
        expect(template).toContain('*matFooterRowDef="lapTable.columns; sticky: true"');
        expect(template).toContain('lap-selected-summary-row');
        expect(template).toContain('<app-data-type-icon [dataType]="column" [tooltip]="lapTable.columnTooltips[column]" [focusable]="true"></app-data-type-icon>');
        expect(template).toContain("[class.lap-index-cell]=\"column === '#'");
        expect(template).toContain("[class.lap-duration-cell]=\"column === 'Duration'");
        expect(template).toContain('lapColumnsDialog');
        expect(template).toContain('mat-dialog-content');
        expect(template).toContain('Selected columns · table order');
        expect(template).toContain('moveLapColumn(group.family, metric.type, -1)');
        expect(template).not.toContain('matMenuTriggerFor');
        expect(template).toContain('mat-select');
        expect(template).toContain('Lap sport family');
        expect(template).toContain('activeLapColumnMenuGroup');
        expect(template).toContain('Choose columns for {{ group.label.toLowerCase() }} laps');
        expect(template).toContain('Search metrics');
        expect(template).toContain('group.filteredMetricGroups');
        expect(template).toContain('group.selectedUnavailableMetricCount');
        expect(template).toContain('group.metricAvailability[metric.type]?.label');
        expect(template).toContain('unavailable in these laps and hidden from the table');
        expect(template).toContain('matListItemTitle');
        expect(template).toContain('No matching metrics.');
        expect(template).toContain('row.isLapAverage');
        expect(template).toContain('lap-average-row');
        expect(template).not.toContain('lap-header-averages');
        expect(template).toContain('lapTableGroup.tables');
        expect(template).toContain('lapTableGroups.length === 1');
        expect(template).toContain('*ngTemplateOutlet="lapTableGroupTables; context: { $implicit: lapTableGroup }"');
        expect(template).toContain('lap-tab-text');
        expect(template).toContain('lap-tab-icon');
        expect(template).not.toContain('getDataSource(');
        expect(template).not.toContain('getColumns(');
        expect(template).not.toContain('lapColumnMetricsMenu');
    });
});
