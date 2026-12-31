import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { MatDialogRef, MAT_DIALOG_DATA } from '@angular/material/dialog';
import { MatCheckbox } from '@angular/material/checkbox';
import { OverlayContainer } from '@angular/cdk/overlay';
import { MAT_FORM_FIELD_DEFAULT_OPTIONS } from '@angular/material/form-field';
import { MatIconTestingModule } from '@angular/material/icon/testing';
import { provideRouter } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { Auth } from 'app/firebase/auth';
import type { TrainingGoalV1 } from '@shared/training-goals';
import type { AssistantQuotaStatus } from '@shared/assistant.types';
import { AppUserService } from '../../services/app.user.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { AppEventColorService } from '../../services/color/app.event.color.service';
import { AssistantQuotaService } from '../../services/assistant-quota.service';
import { TrainingGoalsService, type TrainingGoalsState } from '../../services/training-goals.service';
import { PlanGenerationDialogComponent } from './plan-generation-dialog.component';
import { ActivityFilterPickerComponent } from '../shared/activity-filter-picker/activity-filter-picker.component';
import { requireTestElement } from '../../test-support/dom-elements';

const sdk = vi.hoisted(() => ({ authState: vi.fn() }));

vi.mock('app/firebase/auth', original => original<typeof import('app/firebase/auth')>().then(module => Object.assign({}, module, { authState: sdk.authState })));

const goal: TrainingGoalV1 = { id: 'race', name: 'Spring race', schemaVersion: 1, revision: 1, kind: 'event', lifecycle: 'active',
  priority: 'high', startLocalDate: '2026-11-04', targetLocalDate: '2027-03-01', sportScope: 'all', sport: null, objective: '',
  planId: null, weeklyTarget: null, createdAtMs: 1, updatedAtMs: 1 };

async function setup(goals: TrainingGoalV1[] = [], remaining = 88, notes = true,
  loadQuotaStatus = vi.fn().mockResolvedValue({ remainingCount: remaining, limit: 100, isEligible: true })) {
  const auth = { currentUser: { uid: 'owner' } }, changes = new BehaviorSubject(auth.currentUser); sdk.authState.mockReturnValue(changes);
  const state = new BehaviorSubject<TrainingGoalsState>({ status: 'ready', goals });
  const watch = vi.fn(() => state);
  const close = vi.fn(), open = vi.fn().mockResolvedValue(undefined), haptics = { selection: vi.fn(), success: vi.fn(), error: vi.fn() };
  await TestBed.configureTestingModule({ imports: [PlanGenerationDialogComponent, MatIconTestingModule], providers: [provideRouter([]),
    { provide: MAT_FORM_FIELD_DEFAULT_OPTIONS, useValue: { appearance: 'outline' } },
    { provide: Auth, useValue: auth }, { provide: MAT_DIALOG_DATA, useValue: { uid: 'owner' } }, { provide: MatDialogRef, useValue: { close } },
    { provide: AppUserService, useValue: { user: signal({ uid: 'owner', settings: { appSettings: { dailyWorkoutSuggestion: { controls: { timelineContext: notes } } } } }) } },
    { provide: TrainingGoalsService, useValue: { watch, open } }, { provide: AppHapticsService, useValue: haptics },
    { provide: AppEventColorService, useValue: { getColorForActivityTypeByActivityTypeGroup: () => '' } },
    { provide: AssistantQuotaService, useValue: { loadQuotaStatus } },
  ] }).compileComponents();
  const fixture = TestBed.createComponent(PlanGenerationDialogComponent); fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();

  return { fixture, component: fixture.componentInstance, close, open, watch, state, haptics, auth, changes };
}

describe('PlanGenerationDialogComponent', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-11-04T12:00:00Z')); });
  afterEach(() => vi.useRealTimers());
  it('uses shared sport selection and routine defaults, with optional goal creation and an editable handoff', async () => {
    const { fixture, component, open, close, haptics } = await setup();
    component.selectGoals([]); component.update('sport', null, true);
    expect(haptics.selection).not.toHaveBeenCalled();
    expect(fixture.debugElement.query(By.directive(ActivityFilterPickerComponent)).componentInstance.multiple()).toBe(false);
    expect(component.options()).toMatchObject({ startLocalDate: '2026-11-09', weeks: 4, sport: null, days: null, minutes: null, timelineNotesEnabled: true });
    expect(fixture.nativeElement.textContent).toContain('88 of 100 remaining');
    const create: HTMLButtonElement = [...fixture.nativeElement.querySelectorAll('button')].find((button: HTMLButtonElement) => button.textContent?.trim() === 'Create goal');
    create.click(); await fixture.whenStable();
    expect(open).toHaveBeenCalledWith('owner', '2026-11-09'); expect(close).not.toHaveBeenCalled();
    component.continue();
    expect(close).toHaveBeenCalledWith(expect.objectContaining({ timelineNotesEnabled: true, prompt: expect.stringContaining('Goal focus: none.') }));
    expect(close.mock.lastCall[0].prompt).toContain('2026-12-06');
  });
  it('supports several live goals without reselecting intentionally cleared goals', async () => {
    const { component, state, close } = await setup([goal]);
    expect(component.goalIds()).toEqual(['race']);
    const second = { ...goal, id: 'strength', name: 'Strength consistency', priority: 'normal' as const };
    state.next({ status: 'ready', goals: [goal, second] }); component.selectGoals(['race', 'strength']);
    component.continue(); expect(close.mock.lastCall[0].prompt).toContain('"Spring race", "Strength consistency"');
    component.selectGoals([]); state.next({ status: 'ready', goals: [goal, second] });
    expect(component.goalIds()).toEqual([]);
    component.selectGoals(['race']); state.next({ status: 'error', goals: [] });
    expect(component.canContinue()).toBe(false);
  });
  it('lets the shared sport picker return to automatic selection without closing setup', async () => {
    const { fixture, component, close, haptics } = await setup([goal]);
    const picker = fixture.debugElement.query(By.directive(ActivityFilterPickerComponent)).componentInstance as ActivityFilterPickerComponent;

    const choose = async (label: string, changesSelection = true) => {
      picker.openPicker(); fixture.detectChanges(); await fixture.whenStable();

      const option = [...TestBed.inject(OverlayContainer).getContainerElement().querySelectorAll('mat-list-option')]
        .find(element => element.getAttribute('aria-label') === label) as HTMLElement | undefined;

      expect(option, `Sport option: ${label}`).toBeDefined();
      option!.click(); fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
      expect(picker.pickerOpen(), label).toBe(!changesSelection);
      expect(close).not.toHaveBeenCalled();
    };

    await choose('Running');
    expect(component.options().sport).toBe('Running');
    await choose('Suggest from goals & routine');
    expect(component.options().sport).toBeNull();
    expect(component.validation().request?.prompt).toContain('Sport: suggest from my selected goals and recorded routine.');
    expect(haptics.selection).toHaveBeenCalledTimes(4); // One opening and one accepted change per choice.
    await choose('Suggest from goals & routine', false);
    expect(haptics.selection).toHaveBeenCalledTimes(5); // Reopening gives feedback; an unchanged choice does not.
    picker.closePicker(); await fixture.whenStable();
    component.selectGoals([]); fixture.detectChanges();
    expect(picker.summary()).toBe('Suggest from recorded routine');
  });
  it('validates manual days and respects the Timeline notes choice', async () => {
    const { fixture, component, close } = await setup([], 88, false);
    const routine = fixture.debugElement.queryAll(By.directive(MatCheckbox))[0].componentInstance as MatCheckbox;
    routine.change.emit({ source: routine, checked: false }); fixture.detectChanges();
    expect(component.canContinue()).toBe(false);
    component.toggleDay(1, true); component.update('minutes', 45); component.continue();
    expect(close.mock.lastCall[0]).toEqual({ timelineNotesEnabled: false, prompt: expect.stringContaining('Training days: Mon.') });
    expect(close.mock.lastCall[0].prompt).toContain('Session limit: 45 minutes.');
    expect(close.mock.lastCall[0].prompt).toContain('Do not use Timeline notes.');
  });
  it('keeps manual duration selected while its numeric input is cleared and retyped', async () => {
    const { fixture, component, close } = await setup();
    const checkbox = fixture.debugElement.queryAll(By.directive(MatCheckbox))[1].componentInstance as MatCheckbox;
    checkbox.change.emit({ source: checkbox, checked: false }); fixture.detectChanges(); await fixture.whenStable();
    const input = requireTestElement(fixture.nativeElement.querySelector('input[type="number"]'), HTMLInputElement);
    input.value = ''; input.dispatchEvent(new Event('input')); fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('input[type="number"]')).not.toBeNull();
    expect(checkbox.checked).toBe(false); expect(component.canContinue()).toBe(false);
    input.value = '45'; input.dispatchEvent(new Event('input')); fixture.detectChanges(); await fixture.whenStable();
    component.continue(); expect(close.mock.lastCall[0].prompt).toContain('Session limit: 45 minutes.');
  });
  it('retries goals in place without losing setup choices or reselecting a cleared goal', async () => {
    const { fixture, component, state, watch, haptics } = await setup([goal]);
    component.selectGoals([]); component.changeMinutes(45); component.update('weeks', 6);
    component.update('instructions', 'Dumbbells only'); haptics.selection.mockClear();
    state.next({ status: 'error', goals: [] }); fixture.detectChanges();
    const retry = [...fixture.nativeElement.querySelectorAll('button')].find((button: HTMLButtonElement) => button.textContent?.trim() === 'Retry goals') as HTMLButtonElement;
    retry.click(); expect(watch).toHaveBeenCalledTimes(2); expect(haptics.selection).toHaveBeenCalledOnce();
    state.next({ status: 'ready', goals: [goal] }); fixture.detectChanges();
    expect(component.goalIds()).toEqual([]);
    expect(component.options()).toMatchObject({ weeks: 6, minutes: 45, instructions: 'Dumbbells only' });
    component.retryGoals(); expect(watch).toHaveBeenCalledTimes(2);
  });
  it('remembers custom weekdays when comparing them with the recorded routine', async () => {
    const { component, haptics } = await setup();
    component.useRoutine(false); component.toggleDay(1, true); component.toggleDay(4, true);
    component.useRoutine(true); expect(component.options().days).toBeNull();
    component.useRoutine(false); expect(component.options().days).toEqual([1, 4]);
    haptics.selection.mockClear(); component.useRoutine(false); expect(haptics.selection).not.toHaveBeenCalled();
  });
  it.each([
    { remaining: 88, refreshed: 0 }, { remaining: 0, refreshed: 88 },
    { remaining: 88, refreshed: null }, { remaining: 0, refreshed: null },
  ])(
    'keeps the known $remaining-request allowance in control during a delayed focus refresh', async ({ remaining, refreshed }) => {
      const { fixture, component } = await setup([], remaining);
      const previous = component.quota()!;
      const loadQuotaStatus = vi.mocked(TestBed.inject(AssistantQuotaService).loadQuotaStatus);
      let complete!: (quota: AssistantQuotaStatus | null) => void;
      loadQuotaStatus.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));

      const root: HTMLElement = fixture.nativeElement;

      const button = [...root.querySelectorAll<HTMLButtonElement>('mat-dialog-actions button')]
        .find(element => element.textContent?.trim() === 'Open Assistant');

      if (!button) throw new Error('Open Assistant button not found');

      window.dispatchEvent(new Event('focus'));
      fixture.detectChanges();
      expect(loadQuotaStatus).toHaveBeenCalledTimes(2);
      expect(component.quotaLoading()).toBe(false);
      expect(component.quotaText()).toContain(`${remaining} of 100 remaining`);
      expect(button.disabled).toBe(remaining === 0);
      complete(refreshed === null ? null : { ...previous, remainingCount: refreshed });
      await fixture.whenStable();
      fixture.detectChanges();
      const expected = refreshed ?? remaining;

      expect(component.quotaText()).toContain(`${expected} of 100 remaining`);
      expect(button.disabled).toBe(expected === 0);
    },
  );
  it('retries an unavailable initial allowance and applies the exhausted balance without reopening', async () => {
    const loadQuotaStatus = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ remainingCount: 0, limit: 100, isEligible: true });
    const { fixture, component, close } = await setup([], 88, true, loadQuotaStatus);
    const root: HTMLElement = fixture.nativeElement;

    const button = [...root.querySelectorAll<HTMLButtonElement>('mat-dialog-actions button')]
      .find(element => element.textContent?.trim() === 'Open Assistant');

    expect(loadQuotaStatus).toHaveBeenCalledTimes(2);
    expect(component.quotaText()).toContain('0 of 100 remaining');
    expect(button?.disabled).toBe(true);
    expect(component.canContinue()).toBe(false);
    component.continue();
    expect(close).not.toHaveBeenCalled();
  });
  it('blocks depleted allowance and closes without a draft on account changes', async () => {
    const { component, close, auth, changes } = await setup([], 0);
    component.continue(); expect(close).not.toHaveBeenCalled();
    auth.currentUser = { uid: 'other' }; changes.next(auth.currentUser);
    expect(close).toHaveBeenCalledWith();
    component.continue(); expect(close).toHaveBeenCalledTimes(1);
  });
});
