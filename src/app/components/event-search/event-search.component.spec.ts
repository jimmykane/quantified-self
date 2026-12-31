import { AppEventColorService } from '../../services/color/app.event.color.service';
import { By } from '@angular/platform-browser';
import { OverlayContainer } from '@angular/cdk/overlay';
import { DateAdapter } from '@angular/material/core';
import { MatDateRangeInput, MatDateRangePicker } from '@angular/material/datepicker';
import type { Dayjs } from 'dayjs';
import { MatSelect } from '@angular/material/select';
import dayjs from 'dayjs';
import { ActivityFilterPickerComponent } from '../shared/activity-filter-picker/activity-filter-picker.component';
import { TableDateFilterComponent } from '../shared/table-date-filter/table-date-filter.component';
import { ConfirmationDialogComponent } from '../confirmation-dialog/confirmation-dialog.component';
import { MergedActivitiesToggleComponent } from '../shared/merged-activities-toggle/merged-activities-toggle.component';
import { ChangeDetectorRef, Component, SimpleChange } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { CommonModule } from '@angular/common';
import { ReactiveFormsModule } from '@angular/forms';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ActivityTypes, DateRanges, DaysOfTheWeek } from '@sports-alliance/sports-lib';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { of } from 'rxjs';
import { getDatesForDateRange } from '../../helpers/date-range-helper';
import { EventSearchComponent, Search } from './event-search.component';
import { ActivityTypesMultiSelectComponent } from '../activity-types-multi-select/activity-types-multi-select.component';
import { MaterialModule } from '../../modules/material.module';
import { AppChartSharedModule } from '../../modules/app-chart-shared.module';
import { AppHapticsService } from '../../services/app.haptics.service';
import { requireTestElement } from '../../test-support/dom-elements';

@Component({
  selector: 'app-merged-filter-test-host',
  standalone: false,
  template: `<app-event-search class="table-toolbar-layout compact-filter-layout"
    [compact]="true" [toolbarRangeLayout]="toolbar" [selectedDateRange]="range" [dateSelection]="selection" [isLoading]="loading"
    [startOfTheWeek]="weekStart" [selectedActivityTypes]="sports" [availableActivityTypes]="availableSports" [showMergedEventsToggle]="true"
    [includeMergedEvents]="includeMerged" [mergedEventsToggleDisabled]="disabled"
    (searchChange)="onSearch($event)"></app-event-search>`,
})
class MergedFilterTestHost {
  toolbar = true;
  loading = false;
  sports: ActivityTypes[] | null | undefined = [];
  availableSports?: ActivityTypes[];
  range = DateRanges.thisWeek;
  weekStart = DaysOfTheWeek.Monday;
  includeMerged = true;
  disabled = false;
  acceptSearch = false;
  requests: Search[] = [];
  selection: EventSearchComponent['dateSelection'];
  rejectDateSearch = false;

  onSearch(search: Search): void {
    this.requests.push(search);

    if (this.rejectDateSearch) this.selection = { ...this.selection! };

    if (this.acceptSearch) {
      this.includeMerged = search.includeMergedEvents !== false;
    }
  }
}

describe('Merged toolbar filter rendering', () => {
  const haptics = { selection: vi.fn(), warning: vi.fn() };

  beforeEach(async () => {
    haptics.selection.mockClear();
    haptics.warning.mockClear();
    await TestBed.configureTestingModule({
      declarations: [MergedFilterTestHost, EventSearchComponent, ActivityTypesMultiSelectComponent, ConfirmationDialogComponent],
      imports: [TableDateFilterComponent, ActivityFilterPickerComponent, MergedActivitiesToggleComponent, CommonModule, ReactiveFormsModule, NoopAnimationsModule, MaterialModule, AppChartSharedModule],
      providers: [{ provide: AppHapticsService, useValue: haptics },
        { provide: AppEventColorService, useValue: { getColorForActivityTypeByActivityTypeGroup: () => '#123456' } }],
    }).compileComponents();
  });

  it('restores the controlled date selection after a synchronous save rejection', async () => {
    const fixture = TestBed.createComponent(MergedFilterTestHost);
    const host = fixture.componentInstance;
    host.selection = { searchTerm: null, dateRange: DateRanges.thisWeek, startDate: null, endDate: null,
      activityTypes: [], includeMergedEvents: true, rangeNavigation: { preset: 'calendar-week', anchor: null } };
    host.rejectDateSearch = true;
    fixture.detectChanges(); await fixture.whenStable();
    const search = fixture.debugElement.query(By.directive(EventSearchComponent)).componentInstance as EventSearchComponent;
    const original = search.toolbarRangeStart?.getTime();
    fixture.nativeElement.querySelector('[aria-label="Previous period"]').click();
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(host.requests.at(-1)?.rangeNavigation?.anchor).toBeTruthy();
    expect(search.toolbarRangeStart?.getTime()).toBe(original);
    expect(search.rangeNavigation?.anchor).toBeNull();
    const dateFilter = fixture.debugElement.query(By.directive(TableDateFilterComponent)).componentInstance as TableDateFilterComponent;
    expect(dateFilter.currentPeriod()).toBe(true);
  });

  it('navigates full calendar weeks through the shared date control with one haptic per accepted change', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 10, 4, 12));

    try {
      const fixture = TestBed.createComponent(MergedFilterTestHost);
      fixture.detectChanges(); await fixture.whenStable();
      const search = fixture.debugElement.query(By.directive(EventSearchComponent)).componentInstance as EventSearchComponent;
      const previous = requireTestElement(fixture.nativeElement.querySelector('[aria-label="Previous period"]'), HTMLButtonElement);
      expect(previous).toBeTruthy();
      expect(fixture.nativeElement.querySelector('.table-date-filter-button').textContent).toContain('Week');
      expect(fixture.nativeElement.querySelector('[aria-label="Next period"]').disabled).toBe(true);
      await search.shiftToolbarRange(1);
      expect(fixture.componentInstance.requests).toEqual([]);
      expect(haptics.selection).not.toHaveBeenCalled();
      previous.click(); fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('.table-date-filter-button').textContent).toContain('26 Oct – 1 Nov 2026');
      expect(fixture.componentInstance.requests.at(-1)).toMatchObject({ dateRange: DateRanges.custom,
        startDate: new Date(2026, 9, 26), endDate: new Date(2026, 10, 1, 23, 59, 59, 999) });
      expect(search.toolbarNavigationEnabled).toBe(true);
      expect(fixture.nativeElement.querySelector('[aria-label="Next period"]').disabled).toBe(false);
      expect(haptics.selection).toHaveBeenCalledOnce();
      fixture.nativeElement.querySelector('.table-date-filter-button').click();
      fixture.detectChanges(); await fixture.whenStable();
      expect(haptics.selection).toHaveBeenCalledTimes(2); // Previous period and menu opening.
      TestBed.inject(OverlayContainer).getContainerElement().querySelector<HTMLButtonElement>('.table-date-current-period')!.click();
      fixture.detectChanges(); await fixture.whenStable();
      expect(fixture.componentInstance.requests.at(-1)?.dateRange).toBe(DateRanges.thisWeek);
      expect(fixture.nativeElement.querySelector('.table-date-filter-button').textContent).toContain('Week');
      expect(fixture.nativeElement.querySelector('[aria-label="Next period"]').disabled).toBe(true);
      expect(haptics.selection).toHaveBeenCalledTimes(3);
      await search.onToolbarDateRangeChange(DateRanges.lastSevenDays);
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('[aria-label="Previous period"]').disabled).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it('keeps week navigation available for Last week with the legacy second-precision end bound', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 10, 4, 12));

    try {
      const fixture = TestBed.createComponent(MergedFilterTestHost);
      fixture.componentInstance.range = DateRanges.lastWeek;
      fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
      const previous = requireTestElement(fixture.nativeElement.querySelector('[aria-label="Previous period"]'), HTMLButtonElement);
      expect(previous).toBeTruthy();
      expect(haptics.selection).not.toHaveBeenCalled();
      previous.click(); fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
      expect(fixture.componentInstance.requests).toEqual([expect.objectContaining({
        dateRange: DateRanges.custom,
        startDate: new Date(2026, 9, 19), endDate: new Date(2026, 9, 25, 23, 59, 59, 999),
      })]);
      expect(haptics.selection).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });

  it('keeps the merged checkmark aligned when the parent rejects a filter change', async () => {
    const fixture = TestBed.createComponent(MergedFilterTestHost);
    fixture.detectChanges();
    const button = requireTestElement(fixture.nativeElement.querySelector('.merged-events-button'), HTMLButtonElement);

    button.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.componentInstance.requests).toEqual([
      expect.objectContaining({ includeMergedEvents: false }),
    ]);
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(button.textContent).toContain('check_box');
    expect(button.textContent).not.toContain('check_box_outline_blank');
    expect(haptics.selection).toHaveBeenCalledTimes(1);
  });

  it('disables the merged control during loading without adding a hint unless merged activities are explicitly unavailable', () => {
    const fixture = TestBed.createComponent(MergedFilterTestHost);
    fixture.componentInstance.includeMerged = false;
    fixture.componentInstance.loading = true;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.merged-events-button').disabled).toBe(true);
    expect(fixture.nativeElement.querySelector('.merge-toggle-hint')).toBeNull();
    fixture.componentInstance.disabled = true;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.merge-toggle-hint').textContent).toContain('Merged activities are excluded');
    expect(fixture.componentInstance.requests).toEqual([]);
    expect(haptics.selection).not.toHaveBeenCalled();
  });

  it('opens the date menu without a search or repeated feedback, then opens the native calendar from Custom dates', async () => {
    const fixture = TestBed.createComponent(MergedFilterTestHost);
    const settle = async () => { fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges(); };

    await settle();
    const search = fixture.debugElement.query(By.directive(EventSearchComponent)).componentInstance as EventSearchComponent;
    const trigger = requireTestElement(fixture.nativeElement.querySelector('.table-date-filter-button'), HTMLButtonElement);
    const overlay = TestBed.inject(OverlayContainer).getContainerElement();
    expect(haptics.selection).not.toHaveBeenCalled();
    search.openToolbarDateFilter(); await settle(); search.openToolbarDateFilter();
    expect(overlay.querySelector('[role="menu"]')).toBeTruthy(); expect(haptics.selection).toHaveBeenCalledOnce();
    [...overlay.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(option => option.textContent?.includes('Custom dates'))!.click(); await settle();
    const picker = fixture.debugElement.query(By.directive(MatDateRangePicker)).componentInstance as MatDateRangePicker<Dayjs>;
    expect(picker.opened).toBe(true); expect(haptics.selection).toHaveBeenCalledTimes(2);
    search.openToolbarDateFilter(); await settle(); expect(haptics.selection).toHaveBeenCalledTimes(2);
    expect(fixture.componentInstance.requests).toEqual([]); picker.close(); await settle();
    expect(document.activeElement).toBe(trigger); expect(fixture.componentInstance.requests).toEqual([]);
    haptics.selection.mockClear(); fixture.componentInstance.loading = true; await settle(); search.openToolbarDateFilter(); await settle();
    expect(trigger.disabled).toBe(true); expect(trigger.getAttribute('aria-expanded')).toBe('false'); expect(haptics.selection).not.toHaveBeenCalled();
  });

  it('shows selected dates in the text button and applies native calendar selections once', async () => {
    const fixture = TestBed.createComponent(MergedFilterTestHost);
    fixture.componentInstance.range = DateRanges.thisMonth;
    const render = async () => { fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges(); };

    await render();
    const search = fixture.debugElement.query(By.directive(EventSearchComponent)).componentInstance as EventSearchComponent;
    const picker = fixture.debugElement.query(By.directive(MatDateRangePicker)).componentInstance as MatDateRangePicker<Dayjs>;
    picker.startAt = dayjs('2026-09-01');
    search.openToolbarDateFilter(); await render();
    const overlay = TestBed.inject(OverlayContainer).getContainerElement();
    [...overlay.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(option => option.textContent?.includes('Custom dates'))!.click(); await render();
    const now = new Date(); const presetEnd = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    expect(search.endDateControl.value?.getTime()).toBe(presetEnd.getTime() - 1);
    expect(fixture.nativeElement.querySelector('mat-form-field')).toBeNull();
    const adapter = fixture.debugElement.query(By.directive(MatDateRangeInput)).injector.get(DateAdapter) as DateAdapter<Dayjs>;

    for (const date of ['2026-09-03', '2026-09-04']) {
      const label = adapter.format(dayjs(date), 'LL');
      [...overlay.querySelectorAll<HTMLElement>('[aria-label]')].find(element => element.getAttribute('aria-label') === label)!.click(); await render();
      expect(fixture.componentInstance.requests).toEqual([]);
    }

    overlay.querySelector<HTMLButtonElement>('button[matDateRangePickerApply]')!.click(); await render();
    expect(fixture.componentInstance.requests).toEqual([expect.objectContaining({
      dateRange: DateRanges.custom, startDate: new Date(2026, 8, 3), endDate: new Date(2026, 8, 4, 23, 59, 59, 999),
    })]);
    expect(fixture.nativeElement.querySelector('.table-date-filter-button').textContent).toContain('3–4 Sep 2026');
    expect(haptics.selection).toHaveBeenCalledTimes(3);
    fixture.nativeElement.querySelector('button[aria-label="Clear custom dates and show date presets"]').click(); await render();
    expect(fixture.componentInstance.requests).toHaveLength(2); expect(fixture.componentInstance.requests[1].dateRange).toBe(DateRanges.lastThirtyDays);
    expect(document.activeElement?.classList.contains('table-date-filter-button')).toBe(true);
  });

  it.each(['Cancel', 'OK'])('restores date-button focus after closing the real All dates warning with %s', async action => {
    const fixture = TestBed.createComponent(MergedFilterTestHost);
    const settle = async () => { fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges(); };

    await settle();
    const trigger = requireTestElement(fixture.nativeElement.querySelector('.table-date-filter-button'), HTMLButtonElement);
    trigger.focus(); trigger.click(); await settle();
    const overlay = TestBed.inject(OverlayContainer).getContainerElement();
    const allDates = [...overlay.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find(button => button.textContent?.includes('All dates'))!;
    allDates.focus(); allDates.click(); await settle();
    const dialog = overlay.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog).toBeTruthy();
    expect(dialog.contains(document.activeElement)).toBe(true);
    [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === action)!.click(); await settle();
    await vi.waitFor(() => expect(fixture.componentInstance.requests).toEqual(action === 'Cancel' ? [] : [expect.objectContaining({ dateRange: DateRanges.all })]));
    expect(haptics.selection).toHaveBeenCalledTimes(action === 'Cancel' ? 3 : 2);
    expect(haptics.warning).toHaveBeenCalledTimes(action === 'Cancel' ? 0 : 1);
    expect(document.activeElement).toBe(trigger);
  });

  it('explains the existing five-year date limit without submitting an invalid range', async () => {
    const fixture = TestBed.createComponent(MergedFilterTestHost);
    fixture.detectChanges();
    const search = fixture.debugElement.query(By.directive(EventSearchComponent)).componentInstance as EventSearchComponent;
    search.searchFormGroup.patchValue({ startDate: dayjs('2019-01-01'), endDate: dayjs('2026-01-01') });
    expect(search.searchFormGroup.hasError('dateRange')).toBe(true);
    const dateFilter = fixture.debugElement.query(By.directive(TableDateFilterComponent)).componentInstance as TableDateFilterComponent;
    dateFilter.apply();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="alert"]')?.textContent).toContain('up to 5 years');
    expect(fixture.componentInstance.requests).toEqual([]);
    expect(haptics.selection).not.toHaveBeenCalled();
  });

  it('uses the same sport picker in the My Tracks layout and preserves available and selected no-match sports', async () => {
    const fixture = TestBed.createComponent(MergedFilterTestHost);
    const host = fixture.componentInstance; host.toolbar = false;
    host.sports = [ActivityTypes.Running]; host.availableSports = [ActivityTypes.Cycling];
    const settle = async () => { fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges(); };

    await settle();
    const trigger = requireTestElement(fixture.nativeElement.querySelector('button[aria-label="Sports: Running"]'), HTMLButtonElement);
    expect(trigger).toBeTruthy(); trigger.click(); await settle();
    const overlay = TestBed.inject(OverlayContainer).getContainerElement();
    expect([...overlay.querySelectorAll('mat-list-option')].map(option => option.getAttribute('aria-label'))).toEqual(['Cycling', 'Running']);
    expect(host.requests).toEqual([]); expect(haptics.selection).toHaveBeenCalledOnce();
    requireTestElement(overlay.querySelector('[aria-label="Cycling"]'), HTMLElement).click(); await settle();
    expect(host.requests).toEqual([expect.objectContaining({ activityTypes: [ActivityTypes.Running, ActivityTypes.Cycling], dateRange: DateRanges.thisWeek })]);
    expect(haptics.selection).toHaveBeenCalledTimes(2);
    [...overlay.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Done')!.click(); await settle();
    expect(host.requests).toHaveLength(1);
  });

  it('keeps the accepted My Tracks dates when a rejected calendar range is followed by a sport selection', async () => {
    const fixture = TestBed.createComponent(MergedFilterTestHost);
    const host = fixture.componentInstance;
    host.toolbar = false;
    host.availableSports = [ActivityTypes.Cycling];
    const render = async () => { fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges(); };

    await render();
    const accepted = getDatesForDateRange(host.range, host.weekStart);
    const picker = fixture.debugElement.query(By.directive(MatDateRangePicker)).injector.get(MatDateRangePicker);
    picker.startAt = dayjs('2019-01-01');
    const overlay = TestBed.inject(OverlayContainer).getContainerElement();
    const adapter = fixture.debugElement.query(By.directive(MatDateRangeInput)).injector.get<DateAdapter<Dayjs>>(DateAdapter);
    const element: HTMLElement = fixture.nativeElement;
    const trigger = element.querySelector<HTMLButtonElement>('.table-date-filter-button')!;
    trigger.click(); await render();
    [...overlay.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(option => option.textContent?.includes('Custom dates'))!.click(); await render();

    const clickDay = async (date: string) => {
      const label = adapter.format(dayjs(date), 'LL');
      [...overlay.querySelectorAll<HTMLElement>('[aria-label]')].find(element => element.getAttribute('aria-label') === label)!.click();
      await render();
    };

    await clickDay('2019-01-01');
    overlay.querySelector<HTMLButtonElement>('.mat-calendar-period-button')!.click(); await render();
    [...overlay.querySelectorAll<HTMLButtonElement>('mat-multi-year-view .mat-calendar-body-cell')].find(button => button.textContent?.trim() === '2026')!.click(); await render();
    overlay.querySelector<HTMLButtonElement>('mat-year-view .mat-calendar-body-cell')!.click(); await render();
    await clickDay('2026-01-01');
    overlay.querySelector<HTMLButtonElement>('button[matDateRangePickerApply]')!.click(); await render();
    expect(fixture.nativeElement.querySelector('[role="alert"]')?.textContent).toContain('up to 5 years');
    expect(host.requests).toEqual([]);
    expect(trigger.textContent).toContain('This week');

    fixture.nativeElement.querySelector('button[aria-label="Sports: All sports"]').click(); await render();
    overlay.querySelector<HTMLElement>('mat-list-option[aria-label="Cycling"]')!.click(); await render();
    expect(host.requests).toEqual([expect.objectContaining({
      activityTypes: [ActivityTypes.Cycling], dateRange: host.range,
      startDate: accepted.startDate, endDate: accepted.endDate,
    })]);
  });

  it.each([undefined, null])('handles a missing My Tracks sport filter (%s) and later hydration without searching', async savedSports => {
    const fixture = TestBed.createComponent(MergedFilterTestHost);
    const host = fixture.componentInstance;
    host.toolbar = false; host.sports = savedSports; host.availableSports = [ActivityTypes.Cycling];
    const settle = async () => { fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges(); };

    await settle();
    const trigger = requireTestElement(fixture.nativeElement.querySelector('button[aria-label="Sports: All sports"]'), HTMLButtonElement);
    expect(trigger.textContent).toContain('All sports');
    expect(host.requests).toEqual([]); expect(haptics.selection).not.toHaveBeenCalled();
    trigger.focus(); trigger.click(); await settle();
    const overlay = TestBed.inject(OverlayContainer).getContainerElement();
    host.sports = [ActivityTypes.Running]; await settle();
    expect(trigger.textContent).toContain('Running');
    expect(overlay.querySelector('[aria-label="Running"]')?.getAttribute('aria-selected')).toBe('true');
    host.sports = savedSports; await settle();
    expect(trigger.textContent).toContain('All sports');
    expect(overlay.querySelector('[aria-label="Running"]')).toBeNull();
    expect(host.requests).toEqual([]); expect(haptics.selection).toHaveBeenCalledOnce();
    const cycling = overlay.querySelector<HTMLElement>('mat-list-option[aria-label="Cycling"]')!;
    cycling.focus(); cycling.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', keyCode: 32, bubbles: true })); await settle();
    expect(host.requests).toEqual([expect.objectContaining({ activityTypes: [ActivityTypes.Cycling] })]);
    expect(trigger.textContent).toContain('Cycling'); expect(haptics.selection).toHaveBeenCalledTimes(2);
    [...overlay.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Done')!.click(); await settle();
    expect(document.activeElement).toBe(trigger);
  });

  it('follows parent preferences silently and accepts one action after being enabled', async () => {
    const fixture = TestBed.createComponent(MergedFilterTestHost);
    fixture.detectChanges();
    const host = fixture.componentInstance;
    const button = requireTestElement(fixture.nativeElement.querySelector('.merged-events-button'), HTMLButtonElement);

    host.includeMerged = false;
    host.disabled = true;
    fixture.detectChanges();
    expect(button.getAttribute('aria-pressed')).toBe('false');
    expect(button.disabled).toBe(true);
    button.click();
    expect(host.requests).toEqual([]);
    expect(haptics.selection).not.toHaveBeenCalled();

    host.disabled = false;
    host.acceptSearch = true;
    fixture.detectChanges();
    button.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(host.requests).toEqual([expect.objectContaining({ includeMergedEvents: true })]);
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(haptics.selection).toHaveBeenCalledTimes(1);
  });
});

describe('EventSearchComponent', () => {
  const createComponent = (
    dialog?: { open: ReturnType<typeof vi.fn> },
    configure?: (component: EventSearchComponent) => void,
  ) => {
    const changeDetectorRef = {
      markForCheck: vi.fn(),
      detectChanges: vi.fn(),
    } as unknown as ChangeDetectorRef;

    const hapticsService = {
      selection: vi.fn(),
    };

    const component = new EventSearchComponent(changeDetectorRef, dialog as any, hapticsService as any);
    component.selectedDateRange = DateRanges.thisWeek;
    component.selectedStartDate = new Date('2025-01-01T00:00:00.000Z');
    component.selectedEndDate = new Date('2025-01-31T23:59:59.999Z');
    component.startOfTheWeek = DaysOfTheWeek.Monday;
    component.selectedActivityTypes = [];
    configure?.(component);
    component.ngOnInit();

    return { component, hapticsService };
  };

  it.each([
    { end: new Date(2026, 10, 8) },
    { end: new Date(2026, 10, 8, 23, 59, 59) },
    { end: new Date(2026, 10, 9) },
  ])('keeps the inclusive custom end date navigable: $end', ({ end }) => {
    const { component, hapticsService } = createComponent(undefined, search => {
      search.selectedDateRange = DateRanges.custom;
      search.selectedStartDate = new Date(2026, 10, 2);
      search.selectedEndDate = end;
    });

    expect(component.toolbarNavigationEnabled).toBe(true);
    expect(component.toolbarRangeEnd?.getDate()).toBe(end.getDate());
    expect(hapticsService.selection).not.toHaveBeenCalled();
  });

  it.each(['week', 'month', 'quarter', 'calendar-week', 'calendar-month', 'year', 'custom'] as const)('preserves the selected %s navigation kind through a saved-filter round trip', async preset => {
    const { component, hapticsService } = createComponent(undefined, c => { c.toolbarRangeLayout = true; });

    if (preset === 'custom') {
      await component.onToolbarDateRangeChange('custom');
      component.searchFormGroup.patchValue({ startDate: dayjs('2026-10-30'), endDate: dayjs('2026-11-02') });
      await component.applyToolbarCustomRange();
    } else await component.onToolbarDateRangeChange(preset);
    const emit = vi.spyOn(component.searchChange, 'emit');
    hapticsService.selection.mockClear();
    await component.shiftToolbarRange(-1);
    const saved = emit.mock.lastCall[0];
    expect(saved.rangeNavigation?.preset).toBe(preset);

    const restored = createComponent(undefined, c => {
      c.toolbarRangeLayout = true; c.selectedDateRange = saved.dateRange; c.rangeNavigation = saved.rangeNavigation;
      c.selectedStartDate = saved.startDate; c.selectedEndDate = saved.endDate;
    }).component;

    expect(restored.toolbarRangeStart).toEqual(component.toolbarRangeStart);
    expect(restored.toolbarRangeEnd).toEqual(component.toolbarRangeEnd);
    expect(restored.toolbarRangePreset).toBe(preset);
    expect(hapticsService.selection).toHaveBeenCalledOnce();
    await component.showToolbarCurrentPeriod();
    expect(component.toolbarIsCurrentPeriod).toBe(true);
    expect(component.toolbarNextPeriodEnabled).toBe(false);
    const requestCount = emit.mock.calls.length;
    await component.shiftToolbarRange(1);
    expect(emit).toHaveBeenCalledTimes(requestCount);
    expect(hapticsService.selection).toHaveBeenCalledTimes(2);
  });

  it.each(['week', 'custom'] as const)('caps a saved off-cycle %s range at today and keeps blocked navigation silent', async preset => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 10, 10, 12));

    try {
      const { component, hapticsService } = createComponent(undefined, c => {
        c.toolbarRangeLayout = true; c.selectedDateRange = DateRanges.custom;
        c.rangeNavigation = { preset, anchor: preset === 'custom' ? null : '2026-11-09',
          ...(preset === 'custom' ? { customDates: { startDate: '2026-11-03', endDate: '2026-11-09' } } : {}) };
      });

      const emit = vi.spyOn(component.searchChange, 'emit');
      expect(component.toolbarNextPeriodEnabled).toBe(true);
      await component.shiftToolbarRange(1);
      expect(component.toolbarRangeStart).toEqual(new Date(2026, 10, 4));
      expect(component.toolbarRangeEnd).toEqual(new Date(2026, 10, 10, 23, 59, 59, 999));
      expect(component.rangeNavigation?.anchor).toBeNull();
      expect(component.toolbarNextPeriodEnabled).toBe(false);
      await component.shiftToolbarRange(1);
      expect(emit).toHaveBeenCalledOnce(); expect(hapticsService.selection).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });

  it.each([
    [DateRanges.lastWeek, 'calendar-week', '2026-11-02'],
    [DateRanges.lastMonth, 'calendar-month', '2026-10-01'],
    [DateRanges.lastYear, 'year', '2025-01-01'],
  ] as const)('saves legacy previous-period selection %s with compatible fixed navigation metadata', async (legacy, preset, anchor) => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 10, 10, 12));

    try {
      const { component } = createComponent(undefined, c => { c.toolbarRangeLayout = true; c.selectedDateRange = legacy; });
      const emit = vi.spyOn(component.searchChange, 'emit');
      await component.search();
      expect(emit).toHaveBeenCalledWith(expect.objectContaining({ dateRange: DateRanges.custom,
        rangeNavigation: { preset, anchor } }));
    } finally { vi.useRealTimers(); }
  });

  it('clears an explicit anchor when returning a matching current calendar year to live navigation', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 10, 10));

    try {
      const { component, hapticsService } = createComponent(undefined, c => {
        c.toolbarRangeLayout = true; c.selectedDateRange = DateRanges.custom;
        c.rangeNavigation = { preset: 'year', anchor: '2026-01-01' };
      });

      expect(component.toolbarIsCurrentPeriod).toBe(false);
      await component.showToolbarCurrentPeriod();
      expect(component.rangeNavigation).toEqual({ preset: 'year', anchor: null });
      expect(component.toolbarIsCurrentPeriod).toBe(true);
      expect(hapticsService.selection).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });

  it('can turn a 90-day preset into custom dates without changing its bounds', async () => {
    const { component } = createComponent(undefined, c => { c.toolbarRangeLayout = true; });
    await component.onToolbarDateRangeChange('quarter');
    const start = component.selectedStartDate, end = component.selectedEndDate;
    await component.onToolbarDateRangeChange('custom');
    await component.applyToolbarCustomRange();
    expect(component.toolbarRangePreset).toBe('custom');
    expect(component.selectedStartDate).toEqual(start); expect(component.selectedEndDate).toEqual(end);
    expect(component.rangeNavigation?.customDates).toBeTruthy();
  });

  it('updates current-period availability at midnight without replacing a custom editor draft', () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 10, 10, 12));

    try {
      const { component, hapticsService } = createComponent(undefined, c => {
        c.toolbarRangeLayout = true; c.selectedDateRange = DateRanges.custom;
        c.selectedStartDate = new Date(2026, 10, 8); c.selectedEndDate = new Date(2026, 10, 10, 23, 59, 59, 999);
      });

      expect(component.toolbarIsCurrentPeriod).toBe(true);
      component.searchFormGroup.patchValue({ startDate: dayjs('2026-09-01'), endDate: null });
      const emit = vi.spyOn(component.searchChange, 'emit');
      vi.setSystemTime(new Date(2026, 10, 11, 12));
      component.ngOnChanges({ dateContext: new SimpleChange('old', 'new', false) });
      expect(component.toolbarIsCurrentPeriod).toBe(false);
      expect(component.startDateControl.value.format('YYYY-MM-DD')).toBe('2026-09-01');
      expect(component.endDateControl.value).toBeNull();
      expect(emit).not.toHaveBeenCalled(); expect(hapticsService.selection).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it('should update selected range and trigger search when a date toggle is selected', async () => {
    const { component, hapticsService } = createComponent();
    const searchSpy = vi.spyOn(component, 'search').mockResolvedValue(undefined);

    const event = {
      source: { value: DateRanges.lastWeek },
    } as any;

    await component.dateToggleChange(event);

    expect(searchSpy).toHaveBeenCalledTimes(1);
    expect(component.selectedDateRange).toBe(DateRanges.lastWeek);
    expect(hapticsService.selection).toHaveBeenCalledTimes(1);
  });

  it('retains the compact map date choices and only applies a valid custom selection', async () => {
    const { component } = createComponent(undefined, c => { c.compact = true; c.toolbarRangeLayout = false; });
    const emit = vi.spyOn(component.searchChange, 'emit');
    expect(component.compactDateRangeOptions.map(option => option.value)).toEqual(expect.arrayContaining([
      DateRanges.thisWeek, DateRanges.lastWeek, DateRanges.lastSevenDays, DateRanges.thisMonth, DateRanges.lastMonth,
      DateRanges.lastThirtyDays, DateRanges.thisYear, DateRanges.lastYear, DateRanges.custom, DateRanges.all,
    ]));
    await component.onCompactDateRangeChange(DateRanges.lastWeek);
    expect(emit).toHaveBeenCalledOnce();
    const previousStart = component.selectedStartDate;
    await component.onCompactDateRangeChange(DateRanges.custom);
    component.compactRangeForm.patchValue({ startDate: dayjs('2026-09-01'), endDate: dayjs('2026-09-02') });
    expect(component.startDateControl.value).toEqual(previousStart);
    expect(emit).toHaveBeenCalledOnce();
    await component.onCompactDateRangeChange(DateRanges.custom);
    expect(component.compactRangeForm.get('startDate')?.value).toEqual(previousStart);
    component.compactRangeForm.patchValue({ startDate: dayjs('2026-09-01'), endDate: dayjs('2026-09-02') });
    await component.applyCompactCustomRange();
    expect(emit).toHaveBeenCalledTimes(2);
    expect(emit).toHaveBeenLastCalledWith(expect.objectContaining({ dateRange: DateRanges.custom }));
  });

  it('accepts activity filter changes without duplicating the selector feedback', async () => {
    const { component, hapticsService } = createComponent();
    const searchSpy = vi.spyOn(component, 'search').mockResolvedValue(undefined);
    const activityTypes = [ActivityTypes.Running];

    await component.onActivityTypesChange(activityTypes);

    expect(component.selectedActivityTypes).toEqual(activityTypes);
    expect(searchSpy).toHaveBeenCalledTimes(1);
    expect(hapticsService.selection).not.toHaveBeenCalled();
  });

  it('offers full date preset labels, with Custom dates and All dates last', () => {
    const { component } = createComponent(undefined, c => { c.toolbarRangeLayout = true; c.compact = true; });
    expect(component.toolbarDateRangeOptions[0].label).toBe('30 days');
    expect(component.toolbarDateRangeOptions.slice(-2).map(option => option.label)).toEqual(['Custom dates', 'All dates']);
  });

  it('uses activity language for merged rows and long-range loading', () => {
    const { component } = createComponent();

    expect(component.mergedEventsToggleLabel).toBe('Merged activities');
    expect(component.mergedEventsToggleHint).toBe('Merged activities are excluded');
  });

  it('uses wrapping field controls for the table toolbar', () => {
    const styles = readFileSync(
      resolve(process.cwd(), 'src/app/components/event-search/event-search.component.scss'),
      'utf8',
    );

    expect(styles).toContain(':host(.table-toolbar-layout) .toolbar-controls');
    expect(styles).toContain('flex-wrap: wrap;');
    expect(styles).not.toContain('.toolbar-range-group');
  });

  it('cancels All dates from the preset selector without querying or changing the displayed range', async () => {
    const dialog = { open: vi.fn().mockReturnValue({ afterClosed: () => of(false) }) };
    const { component } = createComponent(dialog, c => { c.toolbarRangeLayout = true; });
    const source = { value: DateRanges.all } as MatSelect;
    const search = vi.spyOn(component, 'search');
    await component.onToolbarDateRangeChange(DateRanges.all, source);
    expect(dialog.open).toHaveBeenCalledOnce();
    expect(search).not.toHaveBeenCalled();
    expect(source.value).toBe(DateRanges.thisWeek);
    expect(component.selectedDateRange).toBe(DateRanges.thisWeek);
  });

  it('stages custom dates and only searches on valid Apply or clearing an applied range', async () => {
    const { component, hapticsService } = createComponent();
    const emit = vi.spyOn(component.searchChange, 'emit');
    await component.onToolbarDateRangeChange(DateRanges.custom);
    expect(component.customRangeOpen).toBe(true);
    expect(component.selectedDateRange).toBe(DateRanges.thisWeek);
    component.startDateControl.setValue(dayjs('2026-09-01'));
    component.endDateControl.setValue(dayjs('2026-09-03'));
    expect(emit).not.toHaveBeenCalled();
    await component.applyToolbarCustomRange();
    expect(emit).toHaveBeenCalledTimes(1);
    expect(component.selectedStartDate?.getHours()).toBe(0);
    expect(component.selectedEndDate?.getHours()).toBe(23);
    expect(component.selectedEndDate?.getDate()).toBe(3);
    await component.applyToolbarCustomRange();
    expect(emit).toHaveBeenCalledTimes(1);
    component.startDateControl.setValue(null);
    await component.applyToolbarCustomRange();
    expect(emit).toHaveBeenCalledTimes(1);
    component.cancelToolbarCustomRange();
    expect(component.startDateControl.value?.getTime()).toBe(component.selectedStartDate?.getTime());
    await component.clearToolbarCustomRange();
    expect(component.selectedDateRange).toBe(DateRanges.lastThirtyDays);
    expect(emit).toHaveBeenCalledTimes(2);
    expect(hapticsService.selection).toHaveBeenCalledTimes(3);
  });

  it('cancels an unapplied custom editor without querying and accepts only changed sport checkboxes', async () => {
    const { component, hapticsService } = createComponent();
    const search = vi.spyOn(component, 'search').mockResolvedValue(undefined);
    await component.onToolbarDateRangeChange(DateRanges.custom);
    await component.clearToolbarCustomRange();
    expect(component.selectedDateRange).toBe(DateRanges.thisWeek);
    expect(component.customRangeOpen).toBe(false);
    expect(search).not.toHaveBeenCalled();
    hapticsService.selection.mockClear();
    await component.onToolbarSportsChange(['Running', 'Cycling']);
    expect(component.toolbarSelectedSports).toEqual(['Running', 'Cycling']);
    await component.onToolbarSportsChange(['Cycling', 'Run']);
    expect(search).toHaveBeenCalledTimes(1);
    expect(hapticsService.selection).toHaveBeenCalledTimes(1);
    expect(component.toolbarDateRangeOptions.at(-1)?.label).toBe('All dates');
  });

  it('keeps draft dates out of sport and merged filter requests', async () => {
    const { component } = createComponent(undefined, c => { c.toolbarRangeLayout = true; });
    const emit = vi.spyOn(component.searchChange, 'emit');
    const committed = getDatesForDateRange(DateRanges.thisWeek, DaysOfTheWeek.Monday);
    await component.onToolbarDateRangeChange(DateRanges.custom);
    component.startDateControl.setValue(dayjs('2020-01-01'));
    component.endDateControl.setValue(null);
    await component.onToolbarSportsChange(['Running']);
    await component.onMergedEventsChange(false);
    expect(emit).toHaveBeenCalledTimes(2);

    for (const [request] of emit.mock.calls) {
      expect(request.dateRange).toBe(DateRanges.thisWeek);
      expect(request.startDate?.getTime()).toBe(committed.startDate?.getTime());
      expect(request.endDate?.getTime()).toBe(committed.endDate?.getTime());
    }
  });

  it('should auto-search when a valid custom date change occurs', async () => {
    const { component, hapticsService } = createComponent();
    const searchSpy = vi.spyOn(component, 'search').mockResolvedValue(undefined);

    await component.onDateChange({ value: new Date('2025-02-05T00:00:00.000Z') } as any);

    expect(component.selectedDateRange).toBe(DateRanges.custom);
    expect(searchSpy).toHaveBeenCalledTimes(1);
    expect(hapticsService.selection).toHaveBeenCalledTimes(1);
  });

  it('should not auto-search when one side of the range is missing', async () => {
    const { component, hapticsService } = createComponent();
    component.endDateControl.setValue(null);
    const searchSpy = vi.spyOn(component, 'search').mockResolvedValue(undefined);

    await component.onDateChange({ value: new Date('2025-02-05T00:00:00.000Z') } as any);

    expect(searchSpy).not.toHaveBeenCalled();
    expect(hapticsService.selection).not.toHaveBeenCalled();
  });

  it('should not auto-search when end date input is invalid', async () => {
    const { component, hapticsService } = createComponent();
    const searchSpy = vi.spyOn(component, 'search').mockResolvedValue(undefined);
    component.endDateControl.setErrors({ matEndDateInvalid: true });

    await component.onDateChange({ value: new Date('2025-02-05T00:00:00.000Z') } as any);

    expect(searchSpy).not.toHaveBeenCalled();
    expect(hapticsService.selection).not.toHaveBeenCalled();
  });

  it('should set selected date range to custom when clicking date input area', () => {
    const { component, hapticsService } = createComponent();
    component.selectedDateRange = DateRanges.lastThirtyDays;

    component.setCustomDateRange();

    expect(component.selectedDateRange).toBe(DateRanges.custom);
    expect(hapticsService.selection).toHaveBeenCalledTimes(1);
  });

  it('should block submit when end date is before start date', async () => {
    const { component } = createComponent();
    const emitSpy = vi.spyOn(component.searchChange, 'emit');
    component.selectedDateRange = DateRanges.custom;
    component.startDateControl.setValue(new Date('2025-02-10T00:00:00.000Z'));
    component.endDateControl.setValue(new Date('2025-02-01T00:00:00.000Z'));
    component.searchFormGroup.updateValueAndValidity();

    await component.search();

    expect(component.searchFormGroup.hasError('endDateSmallerThanStartDate')).toBe(true);
    expect(emitSpy).not.toHaveBeenCalled();
  });

  it('should keep the helper end date for preset ranges', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-29T12:00:00.000Z'));

    try {
      const { component } = createComponent();
      const emitSpy = vi.spyOn(component.searchChange, 'emit');

      const event = {
        source: { value: DateRanges.lastSevenDays },
      } as any;

      await component.dateToggleChange(event);

      const expected = getDatesForDateRange(DateRanges.lastSevenDays, DaysOfTheWeek.Monday);
      expect(emitSpy).toHaveBeenCalledTimes(1);
      expect(emitSpy.mock.calls[0][0].startDate?.getTime()).toBe(expected.startDate?.getTime());
      expect(emitSpy.mock.calls[0][0].endDate?.getTime()).toBe(expected.endDate?.getTime());
    } finally {
      vi.useRealTimers();
    }
  });

  it('requests merged activities without overwriting the parent-owned filter', async () => {
    const { component, hapticsService } = createComponent();
    component.includeMergedEvents = false;
    const searchSpy = vi.spyOn(component, 'search').mockResolvedValue(undefined);

    const event = {
      value: ['merged'],
    } as any;

    await component.onMergedEventsToggleChange(event);

    expect(searchSpy).toHaveBeenCalledTimes(1);
    expect(searchSpy).toHaveBeenCalledWith(true);
    expect(component.includeMergedEvents).toBe(false);
    expect(hapticsService.selection).toHaveBeenCalledTimes(1);
  });

  it('toggles merged activities through the toolbar button without changing the date range', async () => {
    const { component, hapticsService } = createComponent(undefined, searchComponent => {
      searchComponent.compact = true;
      searchComponent.toolbarRangeLayout = true;
    });

    const emitSpy = vi.spyOn(component.searchChange, 'emit');
    const initialRange = component.selectedDateRange;

    await component.onMergedEventsChange(false);
    expect(emitSpy).toHaveBeenLastCalledWith(expect.objectContaining({
      includeMergedEvents: false,
      dateRange: initialRange,
    }));

    // Acknowledge the requested value as the parent does after accepting a search.
    component.includeMergedEvents = false;
    await component.onMergedEventsChange(true);
    expect(emitSpy).toHaveBeenLastCalledWith(expect.objectContaining({
      includeMergedEvents: true,
      dateRange: initialRange,
    }));
    expect(emitSpy).toHaveBeenCalledTimes(2);
    expect(hapticsService.selection).toHaveBeenCalledTimes(2);
  });

  it('does not repeat search or haptics for an unchanged merged filter', async () => {
    const { component, hapticsService } = createComponent();
    const searchSpy = vi.spyOn(component, 'search').mockResolvedValue(undefined);

    await component.onMergedEventsChange(true);

    expect(searchSpy).not.toHaveBeenCalled();
    expect(hapticsService.selection).not.toHaveBeenCalled();
  });

  it('does not toggle a disabled merged toolbar button', async () => {
    const { component, hapticsService } = createComponent();
    component.mergedEventsToggleDisabled = true;
    const searchSpy = vi.spyOn(component, 'search').mockResolvedValue(undefined);

    await component.onMergedEventsChange(false);

    expect(component.includeMergedEvents).toBe(true);
    expect(searchSpy).not.toHaveBeenCalled();
    expect(hapticsService.selection).not.toHaveBeenCalled();
  });

  it('should not search when merged toggle is disabled', async () => {
    const { component, hapticsService } = createComponent();
    component.mergedEventsToggleDisabled = true;
    const searchSpy = vi.spyOn(component, 'search').mockResolvedValue(undefined);

    const event = {
      value: [],
    } as any;

    await component.onMergedEventsToggleChange(event);

    expect(searchSpy).not.toHaveBeenCalled();
    expect(hapticsService.selection).not.toHaveBeenCalled();
  });

  it('should show a performance warning dialog when selecting all date range and continue on confirm', async () => {
    const dialog = {
      open: vi.fn().mockReturnValue({
        afterClosed: () => of(true),
      }),
    };

    const { component, hapticsService } = createComponent(dialog);
    const searchSpy = vi.spyOn(component, 'search').mockResolvedValue(undefined);

    await component.dateToggleChange({
      source: { value: DateRanges.all },
    } as any);

    expect(dialog.open).toHaveBeenCalledTimes(1);
    expect(dialog.open).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      data: expect.objectContaining({
        title: 'Load all activities?',
        message: expect.stringContaining('every activity'),
      }),
    }));
    expect(searchSpy).toHaveBeenCalledTimes(1);
    expect(component.selectedDateRange).toBe(DateRanges.all);
    expect(hapticsService.selection).toHaveBeenCalledTimes(1);
  });

  it('should keep previous date range and skip search when all date range warning is cancelled', async () => {
    const dialog = {
      open: vi.fn().mockReturnValue({
        afterClosed: () => of(false),
      }),
    };

    const { component, hapticsService } = createComponent(dialog);
    const searchSpy = vi.spyOn(component, 'search').mockResolvedValue(undefined);
    const previousRange = component.selectedDateRange;
    const previousStartMs = component.startDateControl.value?.getTime?.();
    const previousEndMs = component.endDateControl.value?.getTime?.();

    await component.dateToggleChange({
      source: { value: DateRanges.all },
    } as any);

    expect(dialog.open).toHaveBeenCalledTimes(1);
    expect(searchSpy).not.toHaveBeenCalled();
    expect(component.selectedDateRange).toBe(previousRange);
    expect(component.startDateControl.value?.getTime?.()).toBe(previousStartMs);
    expect(component.endDateControl.value?.getTime?.()).toBe(previousEndMs);
    expect(hapticsService.selection).toHaveBeenCalledTimes(1);
  });

  it('should keep custom start/end dates when all date range warning is cancelled', async () => {
    const dialog = {
      open: vi.fn().mockReturnValue({
        afterClosed: () => of(false),
      }),
    };

    const { component, hapticsService } = createComponent(dialog);
    component.selectedDateRange = DateRanges.custom;
    component.selectedStartDate = new Date('2025-02-01T00:00:00.000Z');
    component.selectedEndDate = new Date('2025-02-28T23:59:59.999Z');
    component.startDateControl.setValue(component.selectedStartDate);
    component.endDateControl.setValue(component.selectedEndDate);
    const searchSpy = vi.spyOn(component, 'search').mockResolvedValue(undefined);

    await component.dateToggleChange({
      source: { value: DateRanges.all },
    } as any);

    expect(dialog.open).toHaveBeenCalledTimes(1);
    expect(searchSpy).not.toHaveBeenCalled();
    expect(component.selectedDateRange).toBe(DateRanges.custom);
    expect(component.startDateControl.value?.getTime?.()).toBe(component.selectedStartDate.getTime());
    expect(component.endDateControl.value?.getTime?.()).toBe(component.selectedEndDate.getTime());
    expect(hapticsService.selection).toHaveBeenCalledTimes(1);
  });
});
