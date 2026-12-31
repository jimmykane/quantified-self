import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { OverlayContainer } from '@angular/cdk/overlay';
import { FormControl, FormGroup, Validators } from '@angular/forms';
import { DateAdapter } from '@angular/material/core';
import { MatDateRangePicker } from '@angular/material/datepicker';
import { MatTooltip } from '@angular/material/tooltip';
import dayjs, { type Dayjs } from 'dayjs';
import { describe, expect, it, vi } from 'vitest';
import { MaterialModule } from '../../../modules/material.module';
import { AppHapticsService } from '../../../services/app.haptics.service';
import { TableDateFilterComponent } from './table-date-filter.component';
import { requireTestElement } from '../../../test-support/dom-elements';

async function setup() {
  const haptics = { selection: vi.fn() };
  TestBed.configureTestingModule({ imports: [TableDateFilterComponent, MaterialModule, NoopAnimationsModule], providers: [
    { provide: AppHapticsService, useValue: haptics },
  ] });
  const fixture = TestBed.createComponent(TableDateFilterComponent);
  const form = new FormGroup({ start: new FormControl<Dayjs | null>(null, Validators.required), end: new FormControl<Dayjs | null>(null, Validators.required) });
  fixture.componentRef.setInput('options', [{ value: 'month', label: '30 days' }, { value: 'week', label: '7 days' },
    { value: 'calendar-week', label: 'Week' }, { value: 'quarter', label: '90 days' },
    { value: 'calendar-month', label: 'Month' }, { value: 'year', label: 'Year' },
    { value: 'custom', label: 'Custom dates' }, { value: 'all', label: 'All dates' }]);
  fixture.componentRef.setInput('value', 'month'); fixture.componentRef.setInput('customValue', 'custom'); fixture.componentRef.setInput('allValue', 'all');
  fixture.componentRef.setInput('rangeForm', form);
  const selected = vi.fn(); const applied = vi.fn(); const cancelled = vi.fn(); const cleared = vi.fn(); const opened = vi.fn();
  fixture.componentInstance.selectionChange.subscribe(selected); fixture.componentInstance.applied.subscribe(applied);
  fixture.componentInstance.cancelled.subscribe(cancelled); fixture.componentInstance.cleared.subscribe(cleared); fixture.componentInstance.calendarOpened.subscribe(opened);
  const settle = async () => { fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges(); };

  await settle();
  const overlay = TestBed.inject(OverlayContainer).getContainerElement();
  const trigger = requireTestElement(fixture.nativeElement.querySelector('button[aria-label^="Date range:"]'), HTMLButtonElement);

  const chooseCustom = async () => {
    trigger.click(); await settle();
    [...overlay.querySelectorAll<HTMLButtonElement>('button[role="menuitemradio"]')].find(button => button.textContent?.includes('Custom dates'))!.click();
    await settle();
  };

  return { fixture, form, haptics, selected, applied, cancelled, cleared, opened, trigger, overlay, settle, chooseCustom };
}

describe('TableDateFilterComponent', () => {
  it('opens chart-style presets without changing the range, marks the selection and keeps All dates last with a warning', async () => {
    const c = await setup(); expect(c.haptics.selection).not.toHaveBeenCalled();
    expect(c.trigger.textContent).toContain('30 days'); expect(c.fixture.nativeElement.querySelector('mat-form-field')).toBeNull();
    c.fixture.componentInstance.open(); await c.settle(); c.fixture.componentInstance.open();
    expect(c.haptics.selection).toHaveBeenCalledOnce(); expect(c.selected).not.toHaveBeenCalled();
    const choices = [...c.overlay.querySelectorAll<HTMLButtonElement>('button[role="menuitemradio"]')];
    expect(choices[0].getAttribute('aria-checked')).toBe('true');
    expect(choices.at(-1)?.textContent).toContain('All dates'); expect(choices.at(-1)?.textContent).toContain('May load a large history');
    choices[1].click(); await c.settle(); expect(c.selected).toHaveBeenCalledExactlyOnceWith('week');
    expect(c.applied).not.toHaveBeenCalled(); expect(c.haptics.selection).toHaveBeenCalledOnce();
  });

  it.each(['disable', 'destroy'])('discards a queued preset when the owner chooses to %s before the menu handoff', async action => {
    const c = await setup();
    c.trigger.click(); await c.settle();
    const week = [...c.overlay.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find(button => button.textContent?.includes('7 days'))!;
    week.click();
    expect(c.selected).not.toHaveBeenCalled();

    if (action === 'destroy') c.fixture.destroy();
    else c.fixture.componentRef.setInput('disabled', true);
    await c.settle();
    expect(c.selected).not.toHaveBeenCalled();
    expect(c.opened).not.toHaveBeenCalled();
  });

  it('shows calendar-week navigation in the date control and delegates feedback to its owner', async () => {
    const c = await setup();
    c.fixture.componentRef.setInput('navigation', true);
    c.fixture.componentRef.setInput('currentPeriod', false);
    c.fixture.componentRef.setInput('startDate', '2026-11-02');
    c.fixture.componentRef.setInput('endDate', '2026-11-08');
    const shift = vi.fn(); const current = vi.fn();
    c.fixture.componentInstance.rangeShift.subscribe(shift);
    c.fixture.componentInstance.currentPeriodRequested.subscribe(current);
    await c.settle();
    expect(c.trigger.textContent).toContain('2–8 Nov 2026');
    c.fixture.nativeElement.querySelector('[aria-label="Previous period"]').click();
    c.fixture.nativeElement.querySelector('[aria-label="Next period"]').click();
    expect(c.fixture.nativeElement.querySelector('.table-date-current-period')).toBeNull();
    c.trigger.click(); await c.settle();
    c.overlay.querySelector<HTMLButtonElement>('.table-date-current-period')!.click(); await c.settle();
    expect(shift.mock.calls).toEqual([[-1], [1]]);
    expect(current).toHaveBeenCalledOnce();
    expect(c.haptics.selection).toHaveBeenCalledOnce(); // Opening the menu; the owner handles accepted range changes.
    c.fixture.componentRef.setInput('disabled', true); await c.settle();
    c.fixture.nativeElement.querySelector('[aria-label="Previous period"]').click();
    expect(shift).toHaveBeenCalledTimes(2);
  });

  it.each([['week', '7 days'], ['month', '30 days'], ['quarter', '90 days'],
    ['calendar-week', 'Week'], ['calendar-month', 'Month'], ['year', 'Year']])(
    'shows the current %s preset name, dates while browsing, and the name again on return', async (value, label) => {
      const c = await setup();
      c.fixture.componentRef.setInput('value', value);
      c.fixture.componentRef.setInput('navigation', true);
      c.fixture.componentRef.setInput('currentPeriod', true);
      c.fixture.componentRef.setInput('startDate', '2026-11-04');
      c.fixture.componentRef.setInput('endDate', '2026-11-10'); await c.settle();
      const tooltip = c.fixture.debugElement.query(By.css('.table-date-filter-button')).injector.get(MatTooltip);
      expect(c.trigger.textContent).toContain(label);
      expect(c.trigger.textContent).not.toContain('4–10 Nov 2026');
      expect(c.trigger.getAttribute('aria-label')).toBe(`Date range: ${label}, 4–10 Nov 2026`);
      expect(tooltip.message).toBe('4–10 Nov 2026'); expect(tooltip.disabled).toBe(false);
      c.fixture.componentRef.setInput('currentPeriod', false); await c.settle();
      expect(c.trigger.textContent).toContain('4–10 Nov 2026'); expect(tooltip.disabled).toBe(true);
      c.fixture.componentRef.setInput('currentPeriod', true); await c.settle();
      expect(c.trigger.textContent).toContain(label);
      expect(c.haptics.selection).not.toHaveBeenCalled(); expect(c.selected).not.toHaveBeenCalled();
    });

  it.each(['current', 'fixed-current-or-future'])('keeps older navigation available but ignores Next for a %s window', async kind => {
    const c = await setup();
    c.fixture.componentRef.setInput('navigation', true);
    c.fixture.componentRef.setInput('currentPeriod', kind === 'current');
    c.fixture.componentRef.setInput('nextPeriodEnabled', kind === 'current');
    await c.settle();
    const shift = vi.fn(); c.fixture.componentInstance.rangeShift.subscribe(shift);
    expect(c.fixture.nativeElement.querySelector('[aria-label="Next period"]').disabled).toBe(true);
    c.fixture.nativeElement.querySelector('[aria-label="Next period"]').click();
    c.fixture.componentInstance.shiftRange(1);
    expect(shift).not.toHaveBeenCalled();
    c.fixture.nativeElement.querySelector('[aria-label="Previous period"]').click();
    expect(shift).toHaveBeenCalledExactlyOnceWith(-1);
    expect(c.haptics.selection).not.toHaveBeenCalled();
  });

  it('keeps the date menu available while disabling navigation for an unbounded range', async () => {
    const c = await setup();
    c.fixture.componentRef.setInput('navigation', true);
    c.fixture.componentRef.setInput('navigationEnabled', false);
    c.fixture.componentRef.setInput('value', 'all'); await c.settle();
    const shift = vi.fn(); c.fixture.componentInstance.rangeShift.subscribe(shift);
    expect(c.fixture.nativeElement.querySelector('[aria-label="Previous period"]').disabled).toBe(true);
    expect(c.fixture.nativeElement.querySelector('[aria-label="Next period"]').disabled).toBe(true);
    expect(c.trigger.disabled).toBe(false);
    c.fixture.componentInstance.shiftRange(-1); expect(shift).not.toHaveBeenCalled();
    c.trigger.click(); await c.settle(); expect(c.overlay.querySelector('[role="menu"]')).toBeTruthy();
    expect(c.overlay.querySelector<HTMLButtonElement>('.table-date-current-period')!.disabled).toBe(true);
  });

  it('keeps the Current period action in the date menu and disables it on the current window', async () => {
    const c = await setup();
    c.fixture.componentRef.setInput('navigation', true);
    c.fixture.componentRef.setInput('currentPeriod', true); await c.settle();
    const current = vi.fn(); c.fixture.componentInstance.currentPeriodRequested.subscribe(current);
    c.trigger.click(); await c.settle();
    const action = c.overlay.querySelector<HTMLButtonElement>('.table-date-current-period')!;
    expect(action.textContent).toContain('Current period'); expect(action.disabled).toBe(true);
    action.click(); c.fixture.componentInstance.showCurrentPeriod();
    expect(current).not.toHaveBeenCalled();
    expect(c.haptics.selection).toHaveBeenCalledOnce();
  });

  it('uses the native range calendar, stages both dates until Apply and restores the date button focus', async () => {
    const c = await setup();
    const picker = c.fixture.debugElement.query(By.directive(MatDateRangePicker)).componentInstance as MatDateRangePicker<Dayjs>;
    picker.startAt = dayjs('2026-09-01');
    await c.chooseCustom();
    expect(c.selected).toHaveBeenCalledExactlyOnceWith('custom'); expect(c.opened).toHaveBeenCalledOnce();
    expect(c.overlay.querySelector('mat-calendar')).toBeTruthy(); expect(picker.touchUi).toBe(true);
    const adapter = TestBed.inject(DateAdapter) as DateAdapter<Dayjs>;

    for (const date of ['2026-09-03', '2026-09-04']) {
      const label = adapter.format(dayjs(date), 'LL');
      [...c.overlay.querySelectorAll<HTMLElement>('[aria-label]')].find(element => element.getAttribute('aria-label') === label)!.click(); await c.settle();
      expect(c.form.controls.start.value).toBeNull(); expect(c.applied).not.toHaveBeenCalled();
    }

    c.overlay.querySelector<HTMLButtonElement>('button[matDateRangePickerApply]')!.click(); await c.settle();
    expect(c.form.controls.start.value?.format('YYYY-MM-DD')).toBe('2026-09-03');
    expect(c.form.controls.end.value?.format('YYYY-MM-DD')).toBe('2026-09-04'); expect(c.applied).toHaveBeenCalledOnce();
    expect(c.cancelled).not.toHaveBeenCalled(); expect(document.activeElement).toBe(c.trigger);
  });

  it('shows applied dates with a separate clear action and cancels without applying draft changes', async () => {
    const c = await setup();
    c.fixture.componentRef.setInput('navigation', true); c.fixture.componentRef.setInput('currentPeriod', true);
    c.fixture.componentRef.setInput('value', 'custom'); c.fixture.componentRef.setInput('startDate', '2026-10-01'); c.fixture.componentRef.setInput('endDate', '2026-10-29');
    c.form.setValue({ start: dayjs('2026-10-01'), end: dayjs('2026-10-29') }); await c.settle();
    expect(c.trigger.textContent).toContain('1–29 Oct 2026');
    await c.chooseCustom(); c.overlay.querySelector<HTMLButtonElement>('button[matDateRangePickerCancel]')!.click(); await c.settle();
    expect(c.cancelled).toHaveBeenCalledOnce(); expect(c.applied).not.toHaveBeenCalled(); expect(document.activeElement).toBe(c.trigger);
    requireTestElement(c.fixture.nativeElement.querySelector('button[aria-label="Clear custom dates and show date presets"]'), HTMLButtonElement).click(); await c.settle();
    expect(c.cleared).toHaveBeenCalledOnce(); expect(document.activeElement).toBe(c.trigger);
  });

  it('ignores disabled actions and rejects an incomplete range without emitting Apply', async () => {
    const c = await setup(); c.fixture.componentRef.setInput('disabled', true); await c.settle();
    c.fixture.componentInstance.open(); c.fixture.componentInstance.clear(); c.fixture.componentInstance.choose('all');
    expect(c.trigger.disabled).toBe(true); expect(c.selected).not.toHaveBeenCalled(); expect(c.cleared).not.toHaveBeenCalled();
    expect(c.haptics.selection).not.toHaveBeenCalled();
    c.fixture.componentRef.setInput('disabled', false); await c.settle(); c.fixture.componentInstance.apply(); await c.settle();
    expect(c.applied).not.toHaveBeenCalled(); expect(c.fixture.nativeElement.querySelector('[role="alert"]')?.textContent).toContain('valid start and end dates');
  });
});
