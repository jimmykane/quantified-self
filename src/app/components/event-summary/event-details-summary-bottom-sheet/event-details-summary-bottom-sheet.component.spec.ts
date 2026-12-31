import { TestBed } from '@angular/core/testing';
import { MAT_BOTTOM_SHEET_DATA, MatBottomSheetRef } from '@angular/material/bottom-sheet';
import { MatSnackBar } from '@angular/material/snack-bar';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { Subject } from 'rxjs';
import { DataFeeling, DataRPE, DistanceUnits } from '@sports-alliance/sports-lib';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SharedModule } from '../../../modules/shared.module';
import { AppAuthService } from '../../../authentication/app.auth.service';
import { AppHapticsService } from '../../../services/app.haptics.service';
import { EventDetailsService } from '../../../services/event-details.service';
import { EventDetailsSummaryBottomSheetComponent } from './event-details-summary-bottom-sheet.component';

describe('Combined event details and post-workout feedback', () => {
  const haptics = { selection: vi.fn(), success: vi.fn(), error: vi.fn() };
  const service = { saveEventDetails: vi.fn() };
  const ref = { dismiss: vi.fn(), disableClose: false };
  const snackBar = { open: vi.fn() };
  const auth$ = new Subject<{ uid: string }>();
  const getStat = vi.fn();
  const addStat = vi.fn();
  let component: EventDetailsSummaryBottomSheetComponent;
  let fixture: ReturnType<typeof TestBed.createComponent<EventDetailsSummaryBottomSheetComponent>>;

  async function create() {
    fixture = TestBed.createComponent(EventDetailsSummaryBottomSheetComponent);
    component = fixture.componentInstance; fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
  }

  beforeEach(async () => {
    vi.clearAllMocks(); ref.disableClose = false;
    getStat.mockReturnValue(null);
    service.saveEventDetails.mockResolvedValue(undefined);
    TestBed.configureTestingModule({ declarations: [EventDetailsSummaryBottomSheetComponent], imports: [SharedModule, NoopAnimationsModule], providers: [
      { provide: MAT_BOTTOM_SHEET_DATA, useValue: { user: { uid: 'owner', settings: { unitSettings: { distanceUnits: [DistanceUnits.Miles] } } },
        event: { name: 'Run', description: 'Original', getID: () => 'event', getStat, addStat, getActivities: () => [
          { getID: () => 'run', type: 'Running' }, { getID: () => 'bike', type: 'Cycling' } ] } } },
      { provide: MatBottomSheetRef, useValue: ref }, { provide: MatSnackBar, useValue: snackBar },
      { provide: AppHapticsService, useValue: haptics }, { provide: EventDetailsService, useValue: service },
      { provide: AppAuthService, useValue: { user$: auth$ } },
    ] });
    await create();
  });
  it('hydrates one form silently and has exactly one RPE selector and one Save action', async () => {
    expect(fixture.nativeElement.querySelectorAll('mat-select')).toHaveLength(2);
    expect(fixture.nativeElement.querySelectorAll('button[mat-flat-button]')).toHaveLength(1);
    expect(fixture.nativeElement.textContent).toContain('Post-workout feedback');
    expect(fixture.nativeElement.textContent).not.toContain('Private reflection');
    expect(component.canSave()).toBe(false); await component.save();
    expect(haptics.selection).not.toHaveBeenCalled(); expect(service.saveEventDetails).not.toHaveBeenCalled();
  });
  it('stages name, description, Feeling and RPE, then saves everything once', async () => {
    component.name.set('Updated'); component.description.set('Description');
    component.setRating('feeling', 4); component.setRating('rpe', 0);
    expect(component.data.event.name).toBe('Run'); expect(addStat).not.toHaveBeenCalled();
    expect(service.saveEventDetails).not.toHaveBeenCalled();
    await component.save();
    expect(service.saveEventDetails).toHaveBeenCalledWith('owner', 'event', {
      name: { before: 'Run', after: 'Updated' }, description: { before: 'Original', after: 'Description' },
      feeling: { before: null, after: 4 }, rpe: { before: null, after: 0 },
    });
    expect(component.data.event.name).toBe('Updated'); expect(addStat).toHaveBeenCalledWith(expect.any(DataRPE));
    expect(haptics.selection).toHaveBeenCalledTimes(3); expect(haptics.success).toHaveBeenCalledOnce();
    expect(ref.dismiss).toHaveBeenCalledWith(true);
  });
  it('Cancel discards every staged field without mutating the recording', () => {
    component.name.set('Draft'); component.setRating('rpe', 7); component.close();
    expect(component.data.event.name).toBe('Run'); expect(addStat).not.toHaveBeenCalled();
    expect(service.saveEventDetails).not.toHaveBeenCalled(); expect(ref.dismiss).toHaveBeenCalled();
  });
  it('a description-only edit saves just the description', async () => {
    component.description.set('new description'); await component.save();
    expect(service.saveEventDetails).toHaveBeenCalledWith('owner', 'event', { description: { before: 'Original', after: 'new description' } });
  });
  it.each([0, 0.5, 2.5, 10])('preserves imported RPE %s without silently rounding or saving it', async value => {
    fixture.destroy(); getStat.mockImplementation(type => type === DataRPE.type ? new DataRPE(value) : new DataFeeling(3));
    await create();
    expect(component.rpe()).toBe(value); expect(component.rpeOptions.some(option => option.value === value)).toBe(true);
    expect(component.canSave()).toBe(false); expect(haptics.selection).not.toHaveBeenCalled();
    component.name.set('Renamed'); await component.save();
    expect(service.saveEventDetails.mock.calls[0][2]).toEqual({ name: { before: 'Run', after: 'Renamed' } }); expect(addStat).not.toHaveBeenCalled();
  });
  it('keeps the failed draft and retries the same changes', async () => {
    service.saveEventDetails.mockRejectedValueOnce(new Error('offline'));
    component.name.set('new name'); component.setRating('rpe', 5);
    await component.save(); expect(component.data.event.name).toBe('Run'); expect(addStat).not.toHaveBeenCalled();
    expect(component.rpe()).toBe(5); expect(ref.dismiss).not.toHaveBeenCalled();
    await component.save();
    expect(service.saveEventDetails.mock.calls[0]).toEqual(service.saveEventDetails.mock.calls[1]);
    expect(haptics.error).toHaveBeenCalledOnce();
  });
  it('ignores delayed saves and clears private text on account change', async () => {
    let fail!: (error: Error) => void;
    service.saveEventDetails.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    component.name.set('draft'); const pending = component.save();
    auth$.next({ uid: 'other' }); fail(new Error('old conflict')); await pending;
    expect(component.error()).toBe(''); expect(component.data.event.name).toBe('Run');
    expect(haptics.success).not.toHaveBeenCalled(); expect(haptics.error).not.toHaveBeenCalled();
  });
  it('locks controls and dismissal during a save, with feedback only after completion', async () => {
    let finish!: () => void;
    service.saveEventDetails.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    component.name.set('draft'); const pending = component.save(); fixture.detectChanges();
    expect(ref.disableClose).toBe(true); expect(component.canSave()).toBe(false);
    component.close(); component.setRating('rpe', 8);
    expect(ref.dismiss).not.toHaveBeenCalled(); expect(component.rpe()).toBeNull();
    expect(haptics.success).not.toHaveBeenCalled(); finish(); await pending; expect(haptics.success).toHaveBeenCalledOnce();
  });
  it('does not read or expose reflections for benchmark events', async () => {
    fixture.destroy(); Object.assign(TestBed.inject(MAT_BOTTOM_SHEET_DATA).event, { mergeType: 'benchmark' });
    await create();
    expect(fixture.nativeElement.textContent).not.toContain('Private reflection');
    component.name.set('Benchmark'); await component.save();
    expect(service.saveEventDetails).toHaveBeenCalledWith('owner', 'event', expect.any(Object));
  });
  it('unchanged rating and typing are silent', async () => {
    component.name.set('typing');
    component.setRating('rpe', component.rpe()); expect(haptics.selection).not.toHaveBeenCalled();
  });
});
