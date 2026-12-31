import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { BehaviorSubject } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DistanceUnits, ElevationUnits, type User } from '@sports-alliance/sports-lib';
import { normalizeUserUnitSettings } from '@shared/unit-aware-display';
import { ActivityAscentEditorComponent } from './activity-ascent-editor.component';
import { ActivityAscentService, type ActivityAscentRow } from '../../services/activity-ascent.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { AppAuthService } from '../../authentication/app.auth.service';

describe('ActivityAscentEditorComponent', () => {
  const row: ActivityAscentRow = { id: 'hike', label: 'Activity 1 · Hiking', value: 75,
    correction: { value: 75, sourceValue: 250 }, fingerprint: 'a'.repeat(64) };

  let load: ReturnType<typeof vi.fn>, save: ReturnType<typeof vi.fn>;
  let haptics: { selection: ReturnType<typeof vi.fn>; success: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };
  let ref: { close: ReturnType<typeof vi.fn>; disableClose: boolean };
  let user$: BehaviorSubject<User | null>;
  beforeEach(() => {
    load = vi.fn().mockResolvedValue([row]); save = vi.fn().mockResolvedValue(undefined);
    haptics = { selection: vi.fn(), success: vi.fn(), error: vi.fn() };
    ref = { close: vi.fn(), disableClose: false };
  });

  async function render(distanceUnits = DistanceUnits.Kilometers, elevationUnits = ElevationUnits.Meters) {
    const user = { uid: 'owner', settings: { unitSettings: normalizeUserUnitSettings({ distanceUnits, elevationUnits }) } } as User;
    user$ = new BehaviorSubject(user);
    await TestBed.configureTestingModule({ imports: [ActivityAscentEditorComponent], providers: [
      { provide: MAT_DIALOG_DATA, useValue: { user, eventId: 'event' } },
      { provide: MatDialogRef, useValue: ref }, { provide: AppAuthService, useValue: { user$ } },
      { provide: ActivityAscentService, useValue: { load, save } }, { provide: AppHapticsService, useValue: haptics },
    ] }).compileComponents();
    const fixture = TestBed.createComponent(ActivityAscentEditorComponent);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();

    return fixture;
  }

  it.each([DistanceUnits.Kilometers, DistanceUnits.Miles])('renders edited/imported ascent using Sports Lib units with %s preferences', async units => {
    const fixture = await render(units);
    expect(fixture.nativeElement.textContent).toContain('Edited');
    expect(fixture.nativeElement.textContent).toContain('250 m');
    expect(fixture.componentInstance.unit()).toBe('m');
    expect(fixture.nativeElement.querySelector('input').value).toBe('75');
    expect(haptics.selection).not.toHaveBeenCalled(); expect(haptics.success).not.toHaveBeenCalled();
  });
  it.each(['ascent', 'descent'] as const)('edits %s in feet but submits canonical metres and keeps unchanged data unsaved', async metric => {
    const fixture = await render(DistanceUnits.Kilometers, ElevationUnits.Feet), component = fixture.componentInstance;

    if (metric === 'descent') { component.selectMetric(metric); fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges(); }

    expect(component.unit()).toBe('ft');
    expect(component.value()).toBeCloseTo(246.062992126, 8);
    expect(component.canSave()).toBe(false);
    expect(save).not.toHaveBeenCalled();
    component.edit(NaN); expect(component.canSave()).toBe(false);
    component.edit(500); await component.save();
    expect(save).toHaveBeenCalledWith('owner', 'event', row, 152.4, metric);
    expect(row.value).toBe(75);
  });
  it('rejects negative/empty input and saves zero with one selection and success feedback', async () => {
    const saved = { activityId: 'hike', metric: 'ascent', value: 0, eventValue: 0, correction: { value: 0, sourceValue: 250 } };
    save.mockResolvedValueOnce(saved);
    const fixture = await render(), component = fixture.componentInstance;
    component.edit(-1); expect(component.canSave()).toBe(false);
    component.edit(null); expect(component.canSave()).toBe(false);
    component.edit(0); expect(haptics.selection).not.toHaveBeenCalled();
    await component.save();
    expect(save).toHaveBeenCalledWith('owner', 'event', row, 0, 'ascent');
    expect(haptics.selection).toHaveBeenCalledOnce(); expect(haptics.success).toHaveBeenCalledOnce();
    expect(ref.close).toHaveBeenCalledWith(saved);
  });
  it.each([ElevationUnits.Meters, ElevationUnits.Feet])('reviews reset in %s and restores the imported value only after Save', async units => {
    const component = (await render(DistanceUnits.Kilometers, units)).componentInstance;
    component.restore();
    expect(component.value()).toBeCloseTo(units === ElevationUnits.Feet ? 250 / 0.3048 : 250);
    expect(save).not.toHaveBeenCalled();
    await component.save();
    expect(save).toHaveBeenCalledWith('owner', 'event', row, null, 'ascent');
  });
  it('keeps the editor open with the entered value when a stale save fails', async () => {
    save.mockRejectedValue(new Error('The activity changed. Reload it before saving ascent.'));
    const fixture = await render(), component = fixture.componentInstance;
    component.edit(100); await component.save(); fixture.detectChanges();
    expect(component.value()).toBe(100); expect(component.busy()).toBe(false);
    expect(ref.close).not.toHaveBeenCalled(); expect(haptics.error).toHaveBeenCalledOnce();
    expect(fixture.nativeElement.querySelector('[role=alert]').textContent).toContain('Reload');
  });
  it('keeps the selected activity when reloading a multi-activity recording', async () => {
    const second = { ...row, id: 'walk', label: 'Activity 2 · Walking', value: 100 };
    load.mockResolvedValue([row, second]);
    const fixture = await render(), component = fixture.componentInstance;
    component.select('walk'); component.edit(150);
    load.mockResolvedValueOnce([row, { ...second, value: 110 }]);
    await component.load(); fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(component.selectedId()).toBe('walk');
    expect(fixture.nativeElement.querySelector('input').value).toBe('110');
    expect(component.canSave()).toBe(false);
  });
  it('disables stale saves if a reload fails, then restores the selected activity on retry', async () => {
    const second = { ...row, id: 'walk', label: 'Activity 2 · Walking', value: 100 };
    load.mockResolvedValue([row, second]);
    const component = (await render()).componentInstance;
    component.select('walk'); component.edit(150);
    load.mockRejectedValueOnce(new Error('Offline'));
    await component.load();
    expect(component.error()).toBe('Offline');
    expect(component.canSave()).toBe(false);
    await component.save(); expect(save).not.toHaveBeenCalled();
    await component.load();
    expect(component.selectedId()).toBe('walk'); expect(component.value()).toBe(100);
  });
  it('does not submit twice or report success after the owner changes during a save', async () => {
    let finish!: () => void;
    save.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
    const component = (await render()).componentInstance;
    component.edit(100); const pending = component.save(); await component.save();
    expect(save).toHaveBeenCalledOnce(); expect(ref.disableClose).toBe(true);
    user$.next(null); finish(); await pending;
    expect(component.rows()).toEqual([]); expect(haptics.success).not.toHaveBeenCalled();
    expect(ref.close).toHaveBeenCalledWith();
  });
  it.each([DistanceUnits.Kilometers, DistanceUnits.Miles])('loads and resets descent independently with %s preferences', async units => {
    const descent = { ...row, value: 80, correction: { value: 80, sourceValue: 300 } };
    const fixture = await render(units), component = fixture.componentInstance;
    load.mockResolvedValueOnce([descent]);
    component.selectMetric('descent'); fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(load).toHaveBeenLastCalledWith('owner', 'event', 'descent');
    expect(component.value()).toBe(80); expect(component.unit()).toBe('m');
    expect(fixture.nativeElement.querySelector('input').getAttribute('aria-label')).toBe('Descent');
    expect(fixture.nativeElement.textContent).toContain('300 m');
    expect(haptics.selection).toHaveBeenCalledOnce();
    component.restore(); expect(component.value()).toBe(300);
    await component.save(); expect(save).toHaveBeenCalledWith('owner', 'event', descent, null, 'descent');
  });
  it('clears unsaved ascent when changing metrics and blocks switching during a pending save', async () => {
    const fixture = await render(), component = fixture.componentInstance;
    component.edit(50);
    load.mockResolvedValueOnce([{ ...row, value: 300, correction: null }]);
    component.selectMetric('descent'); fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(component.value()).toBe(300); expect(component.canSave()).toBe(false);
    let finish!: () => void;
    save.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    component.edit(0); const pending = component.save();
    component.selectMetric('ascent'); expect(component.metric()).toBe('descent');
    finish(); await pending;
    expect(save).toHaveBeenCalledWith('owner', 'event', expect.objectContaining({ value: 300 }), 0, 'descent');
  });

});
