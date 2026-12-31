import { TestBed } from '@angular/core/testing';
import { MatDialog, MatDialogRef, MAT_DIALOG_DATA } from '@angular/material/dialog';
import { signal } from '@angular/core';
import { By } from '@angular/platform-browser';
import { MatCheckbox } from '@angular/material/checkbox';
import { MatDatepickerInput } from '@angular/material/datepicker';
import { DateAdapter } from '@angular/material/core';
import { MatSelect } from '@angular/material/select';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TimelineNotesDialogComponent } from './timeline-notes-dialog.component';
import { AppTimelineNotesService } from '../../services/app.timeline-notes.service';
import { BrowserCompatibilityService } from '../../services/browser.compatibility.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { TimelineNoteDateAdapter, timelineNoteDateInput, timelineNoteDateLabel } from './timeline-note-date-adapter';
import { TimelineNoteComparisonNavigationService } from '../../services/timeline-note-comparison-navigation.service';
import { requireTestElement } from '../../test-support/dom-elements';

describe('Timeline notes editor', () => {
  const note = { id: 'a'.repeat(64), category: 'sickness' as const, title: 'Sickness', startDate: '2026-01-01', endDate: null, timeZone: 'Europe/Helsinki', revision: 1, createdAtMs: 1, updatedAtMs: 1 };
  const service = { uid: signal('owner'), showOnCharts: signal(true), setShowOnCharts: vi.fn(), list: vi.fn(), save: vi.fn(), remove: vi.fn(), get: vi.fn(), isOwner: () => true };
  let component: TimelineNotesDialogComponent;
  const haptics = { selection: vi.fn(), success: vi.fn(), error: vi.fn() };
  const navigation = { compare: vi.fn() };
  const ref = { close: vi.fn(), afterClosed: () => of(undefined) };
  beforeEach(() => {
    service.showOnCharts.set(true);
    vi.clearAllMocks(); service.list.mockResolvedValue({ notes: [note], cursor: null }); service.save.mockResolvedValue(note);
    navigation.compare.mockResolvedValue(true);
    TestBed.configureTestingModule({ providers: [
      { provide: DateAdapter, useFactory: () => new TimelineNoteDateAdapter('en-US') },
      { provide: MAT_DIALOG_DATA, useValue: { uid: 'owner', notes: [note] } },
      { provide: AppHapticsService, useValue: haptics },
      { provide: MatDialogRef, useValue: ref }, { provide: MatDialog, useValue: { open: () => ({ afterClosed: () => of(true) }) } },
      { provide: TimelineNoteComparisonNavigationService, useValue: navigation },
      { provide: AppTimelineNotesService, useValue: service }, { provide: BrowserCompatibilityService, useValue: { createRandomUUID: () => '123e4567-e89b-42d3-a456-426614174000' } },
    ] });
    component = TestBed.runInInjectionContext(() => new TimelineNotesDialogComponent());
  });
  it('compares only saved notes and leaves draft edits, visibility and persistence untouched', async () => {
    component.form.markAsDirty(); await component.compare(note);
    expect(navigation.compare).not.toHaveBeenCalled();
    component.form.markAsPristine(); component.mode.set('single'); await component.compare(note);
    expect(component.comparisonHasDraft).toBe(true); expect(navigation.compare).not.toHaveBeenCalled();
    component.mode.set('ongoing'); await component.compare({ ...note, showOnCharts: false });
    expect(ref.close).toHaveBeenCalledOnce();
    expect(navigation.compare).toHaveBeenCalledExactlyOnceWith('owner', note.id, { page: 0, cursors: [null] });
    expect(service.save).not.toHaveBeenCalled(); expect(service.setShowOnCharts).not.toHaveBeenCalled();
    expect(haptics.selection).not.toHaveBeenCalled();
  });
  it('reopens the notes manager with a visible failure if comparison navigation is rejected', async () => {
    navigation.compare.mockResolvedValueOnce(false);
    const open = vi.spyOn(TestBed.inject(MatDialog), 'open');
    await component.compare(note);
    expect(open).toHaveBeenCalledWith(TimelineNotesDialogComponent, expect.objectContaining({ data: {
      uid: 'owner', restoreList: { page: 0, cursors: [null] }, comparisonFailed: true,
    } }));
    expect(haptics.error).toHaveBeenCalledOnce(); expect(service.save).not.toHaveBeenCalled();
  });
  it('uses the edited note zone for the Material calendar, date limit, and End today', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-09-08T12:30:00Z'));

    try {
      const fixture = TestBed.createComponent(TimelineNotesDialogComponent);
      fixture.componentInstance.edit({ ...note, timeZone: 'Pacific/Kiritimati' });
      fixture.detectChanges();
      const adapter = fixture.debugElement.injector.get(DateAdapter) as TimelineNoteDateAdapter;
      expect(timelineNoteDateLabel(adapter.today())).toBe('2026-09-09');
      expect(timelineNoteDateLabel(fixture.debugElement.query(By.directive(MatDatepickerInput)).injector.get(MatDatepickerInput).max)).toBe('2026-09-09');
      await fixture.componentInstance.endToday();
      expect(service.save).toHaveBeenCalledWith('owner', expect.objectContaining({ timeZone: 'Pacific/Kiritimati', endDate: '2026-09-09' }));
    } finally { vi.useRealTimers(); }
  });
  it('offers Material category icons and named colors, persisting only the saved choice', async () => {
    const fixture = TestBed.createComponent(TimelineNotesDialogComponent);
    fixture.componentInstance.edit({ ...note, color: 'purple' });
    fixture.detectChanges();
    const category = fixture.debugElement.queryAll(By.directive(MatSelect))[0].componentInstance as MatSelect;
    expect(category.options.map(option => option._getHostElement().querySelector('mat-icon')?.textContent))
      .toEqual(['sick', 'healing', 'beach_access', 'flight', 'psychology', 'event_note']);
    const color = fixture.debugElement.queryAll(By.directive(MatSelect))[1].componentInstance as MatSelect;
    expect(color.options.map(option => option.value)).toEqual(['default', 'blue', 'purple', 'pink', 'orange', 'red', 'green']);
    expect(color.value).toBe('purple');
    fixture.componentInstance.form.controls.color.setValue('blue');
    service.save.mockRejectedValueOnce(new Error('offline'));
    await fixture.componentInstance.save();
    expect(fixture.componentInstance.form.controls.color.value).toBe('blue');
    expect(fixture.componentInstance.view()).toBe('edit');
    await fixture.componentInstance.save();
    expect(service.save).toHaveBeenLastCalledWith('owner', expect.objectContaining({ color: 'blue', timeZone: note.timeZone }));
    fixture.componentInstance.edit(null);
    expect(fixture.componentInstance.form.controls.color.value).toBe('default');
    fixture.detectChanges();
    const defaultIcons = [...fixture.nativeElement.querySelectorAll('mat-select-trigger mat-icon')];
    expect(defaultIcons).toHaveLength(2);
    expect(defaultIcons.every(icon => icon.style.color === 'rgb(125, 125, 125)')).toBe(true);
  });
  it('uses Material date inputs, rejects impossible dates, and saves inclusive labels in the captured zone', async () => {
    const fixture = TestBed.createComponent(TimelineNotesDialogComponent);
    fixture.componentInstance.mode.set('range'); fixture.detectChanges();
    const dates = fixture.debugElement.queryAll(By.directive(MatDatepickerInput));
    expect(dates).toHaveLength(2);
    expect(fixture.nativeElement.querySelector('input[type="date"]')).toBeNull();

    const typeDate = (index: number, value: string) => {
      const input = dates[index].nativeElement as HTMLInputElement;
      input.value = value; input.dispatchEvent(new Event('input')); input.dispatchEvent(new Event('blur'));
      fixture.detectChanges();
    };

    typeDate(0, '02/29/2023');
    expect(fixture.componentInstance.form.controls.startDate.hasError('matDatepickerParse')).toBe(true);
    await fixture.componentInstance.save();
    expect(service.save).not.toHaveBeenCalled();
    typeDate(0, '03/28/2027'); typeDate(1, '03/27/2027');
    expect(fixture.componentInstance.form.controls.endDate.hasError('matDatepickerMin')).toBe(true);
    typeDate(1, '03/29/2027');
    expect(fixture.componentInstance.form.valid).toBe(true);
    await fixture.componentInstance.save();
    expect(service.save).toHaveBeenCalledWith('owner', expect.objectContaining({ startDate: '2027-03-28', endDate: '2027-03-29', timeZone: 'Europe/Helsinki' }));
  });
  it.each(['single', 'ongoing'] as const)('ignores hidden range errors in %s mode and restores validation on return', async mode => {
    const fixture = TestBed.createComponent(TimelineNotesDialogComponent);
    fixture.componentInstance.mode.set('range'); fixture.detectChanges();
    const end = requireTestElement(fixture.nativeElement.querySelector('input[formControlName="endDate"]'), HTMLInputElement);
    end.value = 'not a date'; end.dispatchEvent(new Event('input')); fixture.detectChanges();
    expect(fixture.componentInstance.form.invalid).toBe(true);
    fixture.componentInstance.mode.set(mode); fixture.detectChanges();
    expect(fixture.componentInstance.form.valid).toBe(true);
    expect(fixture.componentInstance.form.controls.endDate.disabled).toBe(true);
    fixture.componentInstance.mode.set('range'); fixture.detectChanges();
    expect(fixture.componentInstance.form.controls.endDate.enabled).toBe(true);
    expect(fixture.componentInstance.form.invalid).toBe(true);
    fixture.componentInstance.mode.set(mode); fixture.detectChanges();
    service.save.mockRejectedValueOnce(new Error('offline'));
    await fixture.componentInstance.save(); fixture.detectChanges();
    expect(fixture.componentInstance.form.valid).toBe(true);
    expect(fixture.componentInstance.form.controls.endDate.disabled).toBe(true);
    await fixture.componentInstance.save();
    expect(service.save).toHaveBeenCalledWith('owner', expect.objectContaining({ startDate: note.startDate, endDate: mode === 'single' ? note.startDate : null }));
  });
  it('defaults new and legacy notes to visible and saves an individual choice only on Save', async () => {
    const fixture = TestBed.createComponent(TimelineNotesDialogComponent);
    fixture.detectChanges();
    expect(fixture.componentInstance.form.controls.showOnCharts.value).toBe(true);
    const checkbox = fixture.debugElement.query(By.directive(MatCheckbox));
    expect(checkbox.nativeElement.textContent).toContain('Show this note on charts and calendar');
    expect(checkbox.nativeElement.closest('.note-visibility')?.querySelector('#note-visibility-hint')).toBeTruthy();
    expect(checkbox.nativeElement.querySelector('input').getAttribute('aria-describedby')).toContain('note-visibility-hint');
    checkbox.nativeElement.querySelector('input').click();
    expect(fixture.componentInstance.form.controls.showOnCharts.value).toBe(false);
    expect(haptics.selection).toHaveBeenCalledOnce();
    expect(service.save).not.toHaveBeenCalled();
    expect(service.setShowOnCharts).not.toHaveBeenCalled();
    await fixture.componentInstance.save();
    expect(service.save).toHaveBeenCalledWith('owner', expect.objectContaining({ showOnCharts: false, mode: 'update', expectedRevision: 1 }));
    fixture.componentInstance.edit(null);
    expect(fixture.componentInstance.form.controls.showOnCharts.value).toBe(true);
  });
  it('keeps hidden notes editable in the manager and explains the global override', async () => {
    service.showOnCharts.set(false);
    service.list.mockResolvedValueOnce({ notes: [{ ...note, showOnCharts: false }], cursor: null });
    const fixture = TestBed.createComponent(TimelineNotesDialogComponent);
    await fixture.componentInstance.showList(); fixture.detectChanges();
    const row = requireTestElement(fixture.nativeElement.querySelector('.note-row'), HTMLButtonElement);
    expect(row.textContent).toContain('Hidden');
    row.click(); fixture.detectChanges();
    expect(fixture.componentInstance.form.controls.showOnCharts.value).toBe(false);
    expect(fixture.nativeElement.querySelector('#note-visibility-hint').textContent).toContain('global setting');
    expect(fixture.debugElement.query(By.directive(MatCheckbox)).componentInstance.disabled).toBe(false);
    fixture.componentInstance.busy.set(true); fixture.detectChanges();
    expect(fixture.debugElement.query(By.directive(MatCheckbox)).componentInstance.disabled).toBe(true);
  });
  it('preserves an unsaved visibility choice after failure and restores it on conflict reload', async () => {
    component.form.controls.showOnCharts.setValue(false);
    service.save.mockRejectedValueOnce({ code: 'functions/aborted' });
    await component.save();
    expect(component.form.controls.showOnCharts.value).toBe(false);
    expect(component.conflict()).toBe(true);
    service.get.mockResolvedValueOnce({ ...note, revision: 2, showOnCharts: true });
    await component.reloadNote();
    expect(component.form.controls.showOnCharts.value).toBe(true);
    component.edit({ ...note, showOnCharts: false });
    await component.endToday();
    expect(service.save).toHaveBeenLastCalledWith('owner', expect.objectContaining({ showOnCharts: false, endDate: expect.any(String) }));
  });
  it('opens a selected note, preserves its timezone, and closes an ongoing period', async () => {
    expect(component.view()).toBe('edit'); expect(component.mode()).toBe('ongoing');
    expect(haptics.selection).not.toHaveBeenCalled();
    expect(haptics.success).not.toHaveBeenCalled();
    await component.endToday();
    expect(service.save).toHaveBeenCalledWith('owner', expect.objectContaining({ mode: 'update', timeZone: 'Europe/Helsinki', expectedRevision: 1, endDate: expect.any(String) }));
    expect(haptics.selection).toHaveBeenCalledOnce();
    expect(haptics.success).toHaveBeenCalledOnce();
  });
  it('preserves unsaved input and supports explicit conflict reload', async () => {
    component.form.controls.title.setValue('My draft');
    service.save.mockRejectedValueOnce({ code: 'functions/aborted' });
    await component.save();
    expect(haptics.error).toHaveBeenCalledOnce();
    expect(haptics.success).not.toHaveBeenCalled();
    expect(component.form.controls.title.value).toBe('My draft'); expect(component.conflict()).toBe(true);
    service.get.mockResolvedValueOnce({ ...note, title: 'Remote edit', revision: 2 });
    await component.reloadNote();
    expect(component.form.controls.title.value).toBe('Remote edit'); expect(component.existing()?.revision).toBe(2);
  });
  it('creates a future single day and only prefills unchanged category titles', async () => {
    component.edit(null); component.form.controls.category.setValue('vacation'); component.categoryChanged('vacation');
    expect(component.form.controls.title.value).toBe('Vacation');
    component.form.patchValue({ title: 'Summer trip', startDate: timelineNoteDateInput('2027-06-01') }); component.categoryChanged('travel');
    expect(component.form.controls.title.value).toBe('Summer trip');
    await component.save();
    expect(service.save).toHaveBeenCalledWith('owner', expect.objectContaining({ mode: 'create', startDate: '2027-06-01', endDate: '2027-06-01' }));
  });
  it('uses a confirmed revision-checked delete', async () => {
    await component.remove(); expect(service.remove).toHaveBeenCalledWith('owner', { noteId: note.id, expectedRevision: 1 });
    expect(haptics.success).toHaveBeenCalledOnce();
  });
  it('gives date feedback only for accepted changed dates, never invalid, unchanged or busy input', () => {
    component.dateChanged('startDate', timelineNoteDateInput(note.startDate));
    component.dateChanged('startDate', null);
    expect(haptics.selection).not.toHaveBeenCalled();
    component.form.controls.startDate.setValue(timelineNoteDateInput('2026-01-02'));
    component.dateChanged('startDate', component.form.controls.startDate.value);
    expect(haptics.selection).toHaveBeenCalledOnce();
    component.dateChanged('startDate', component.form.controls.startDate.value);
    component.busy.set(true);
    component.dateChanged('startDate', timelineNoteDateInput('2026-01-03'));
    component.busy.set(false);
    component.form.controls.startDate.setErrors({ matDatepickerMax: true });
    component.dateChanged('startDate', timelineNoteDateInput('2030-01-01'));
    expect(haptics.selection).toHaveBeenCalledOnce();
  });
  it('keeps busy submissions silent and uses only error feedback for invalid date ranges', async () => {
    component.busy.set(true);
    await component.save();
    expect(haptics.selection).not.toHaveBeenCalled();
    expect(haptics.error).not.toHaveBeenCalled();
    component.busy.set(false);
    component.mode.set('range');
    component.form.controls.endDate.setValue(timelineNoteDateInput('2025-12-31'));
    await component.save();
    expect(service.save).not.toHaveBeenCalled();
    expect(haptics.selection).not.toHaveBeenCalled();
    expect(haptics.success).not.toHaveBeenCalled();
    expect(haptics.error).toHaveBeenCalledOnce();
  });
  it('restores the Material checkbox when saving chart visibility fails', async () => {
    service.setShowOnCharts.mockRejectedValueOnce(new Error('offline'));
    const fixture = TestBed.createComponent(TimelineNotesDialogComponent);
    await fixture.componentInstance.showList(); fixture.detectChanges();
    const checkbox = fixture.debugElement.query(By.directive(MatCheckbox));
    checkbox.nativeElement.querySelector('input').click();
    await fixture.whenStable(); fixture.detectChanges();
    expect(service.setShowOnCharts).toHaveBeenCalledWith('owner', false);
    expect(checkbox.componentInstance.checked).toBe(true);
    expect(fixture.componentInstance.error()).toContain('Could not save chart visibility');
  });
  it('retries the failed history page rather than silently returning to the previous page', async () => {
    const cursor = {};
    service.list.mockResolvedValueOnce({ notes: [note], cursor });
    const fixture = TestBed.createComponent(TimelineNotesDialogComponent);
    await fixture.componentInstance.showList(); fixture.detectChanges();
    service.list.mockRejectedValueOnce(new Error('offline'));
    await fixture.componentInstance.loadPage(1); fixture.detectChanges();

    const retry = Array.from(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>)
      .find(button => button.textContent?.trim() === 'Retry')!;

    retry.click(); await fixture.whenStable();
    expect(service.list).toHaveBeenLastCalledWith('owner', cursor);
  });
});
