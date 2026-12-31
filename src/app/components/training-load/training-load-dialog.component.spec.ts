import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { MatSelect } from '@angular/material/select';
import { MatCheckbox } from '@angular/material/checkbox';
import { By } from '@angular/platform-browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import { of, Subject, throwError } from 'rxjs';
import { TrainingLoadDialogComponent } from './training-load-dialog.component';
import { TrainingLoadService } from '../../services/training-load.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { defaultAppliedTrainingLoadPolicy, type TrainingLoadLeg } from '@shared/training-load-policy';
import { browserTrainingLoadSourceFingerprint } from '@shared/training-load-source';
import * as trainingLoadSource from '@shared/training-load-source';
import { ActivityTypes, DataTrainingStressScore, EventImporterJSON, TrainingStressScoreMethod, SwimPaceUnits, PaceUnits, WeightUnits,
  convertSwimPaceToSpeed, convertSwimPaceToSwimPacePer100Yard } from '@sports-alliance/sports-lib';
import { normalizeUserUnitSettings } from '@shared/unit-aware-display';

describe('Training load editor', () => {
  const save = vi.fn(); const selection = vi.fn(); const success = vi.fn(); const error = vi.fn();
  const watch = vi.fn(); const watchPolicies = vi.fn();
  const source = { startDate: 1000, endDate: 3601000, stats: { 'Training Stress Score': 87.3 } };
  let component: TrainingLoadDialogComponent;
  it.each([
    ['BANISTER', false, 'HR · Banister'], ['THRESHOLD', true, 'HR · Threshold (estimate)'],
    [undefined, false, 'HR'], ['unrecognized', false, 'HR'],
  ])('shows the recorded HR algorithm %s without inferring legacy algorithms', (hrAlgorithm, estimated, label) => {
    const candidate = { preference: 'AUTOMATIC' as const, score: 70, method: 'HR' as const,
      estimated: !!estimated, provenance: 'calculated' as const, reasons: [], ...(hrAlgorithm ? { hrAlgorithm } : {}) };

    component.metadata.set(JSON.parse(JSON.stringify({ version: 1, revision: 1, excluded: false, controls: {}, legs: { walk: {
      activityId: 'walk', identity: { startMs: 1000, endMs: 3601000, type: 'Running', duration: 3600, distance: null },
      recordedTss: 70, policy: defaultAppliedTrainingLoadPolicy('Running'), evaluations: { version: 1,
        automatic: candidate, hr: { ...candidate, preference: 'HR' }, met: { ...candidate, preference: 'MET' } },
    } } })));
    expect(component.actualMethodLabel).toBe(label);

    if (hrAlgorithm === 'THRESHOLD') expect(component.explanation).toContain('the sport supports calculated TSS');

    if (hrAlgorithm === 'BANISTER') expect(component.explanation).toContain('resting, threshold and maximum');
  });
  beforeEach(async () => {
    vi.clearAllMocks(); save.mockResolvedValue(undefined);
    watch.mockReturnValue(of(null)); watchPolicies.mockReturnValue(of([])); vi.stubGlobal('crypto', webcrypto);
    TestBed.configureTestingModule({ providers: [
      { provide: MAT_DIALOG_DATA, useValue: { user: { uid: 'u' }, event: { getID: () => 'e',
        getActivities: () => [{ getID: () => 'walk', type: 'Walking', toJSON: () => source, getStat: () => ({ getValue: () => 87.3 }) }],
        toJSON: () => source, getStat: () => ({ getValue: () => 87.3 }) } } },
      { provide: MatDialogRef, useValue: { close: vi.fn() } },
      { provide: TrainingLoadService, useValue: { save, watch, watchPolicies } },
      { provide: AppHapticsService, useValue: { selection, success, error } },
    ] });
    component = TestBed.runInInjectionContext(() => new TrainingLoadDialogComponent());
    await component.ngOnInit();
  });
  afterEach(() => vi.unstubAllGlobals());
  it.each([ActivityTypes.Running, ActivityTypes.TrailRunning, ActivityTypes.TrackAndField])('offers the existing running pace eligibility for %s', type => {
    component.activities[0].type = type;
    expect(component.runningPaceSupported).toBe(true);
  });
  it.each([ActivityTypes.Walking, ActivityTypes.Hiking, ActivityTypes.Cycling, ActivityTypes.Swimming])('does not offer running pace for %s', type => {
    component.activities[0].type = type;
    expect(component.runningPaceSupported).toBe(false);
  });
  it('explains an explicit running pace fallback without changing recorded TSS', () => {
    component.activities[0].type = ActivityTypes.Running;

    const candidate = { preference: 'AUTOMATIC' as const, score: 70, method: 'HR' as const,
      estimated: true, provenance: 'calculated' as const, reasons: [] };

    component.metadata.set({ version: 1, revision: 1, excluded: false, controls: { walk: { method: 'RUNNING_PACE' } }, legs: { walk: {
      activityId: 'walk', identity: { startMs: 1000, endMs: 3601000, type: ActivityTypes.Running, duration: 3600, distance: null },
      policy: defaultAppliedTrainingLoadPolicy(ActivityTypes.Running), recordedTss: 87.3,
      evaluations: { version: 1, automatic: candidate, hr: { ...candidate, preference: 'HR' }, met: { ...candidate, preference: 'MET' },
        runningPace: { ...candidate, preference: 'RUNNING_PACE', reasons: ['missing-pace-inputs'] } } } } });
    expect(component.legModel).toMatchObject({ method: 'HR', score: 70 });
    expect(component.reasonText).toContain('Pace calculation inputs are unavailable');
    expect(component.recorded).toBe(87.3);
  });
  it('explains saved FTP and unavailable frozen weight when MET falls back to power', () => {
    component.activities[0].type = ActivityTypes.Cycling;

    const candidate = { preference: 'AUTOMATIC' as const, score: 100, method: 'POWER' as const,
      estimated: false, provenance: 'calculated' as const, reasons: [] };

    component.metadata.set({ version: 1, revision: 1, excluded: false, controls: {}, legs: { walk: {
      activityId: 'walk', identity: { startMs: 1000, endMs: 3601000, type: ActivityTypes.Cycling, duration: 3600, distance: null },
      policy: { ...defaultAppliedTrainingLoadPolicy(ActivityTypes.Cycling), method: 'MET', functionalThresholdPower: 200 },
      calibration: { version: 2, weight: { status: 'unavailable', reason: 'conflicting' } }, recordedTss: 9,
      evaluations: { version: 1, automatic: candidate, hr: { ...candidate, preference: 'HR' },
        met: { ...candidate, preference: 'MET', reasons: ['missing-met-inputs'] } } } } });
    expect(component.explanation).toContain('saved FTP fallback');
    expect(component.reasonText).toContain('saved prior Health weight fallback');
    expect(component.savedHealthWeightLabel).toContain('conflicted when MET was prepared');
  });
  it('shows saved threshold and prior weight inputs with units without revealing private provenance', () => {
    const leg: TrainingLoadLeg = { activityId: 'walk', identity: { startMs: 10 * 86400000, endMs: 10 * 86400000 + 3600000,
      type: 'Walking', duration: 3600, distance: null }, recordedTss: 9, evaluations: null,
      policy: { ...defaultAppliedTrainingLoadPolicy('Walking'), lactateThresholdHR: 165 },
      calibration: { version: 2, weight: { status: 'available', kilograms: 70, observedAtMs: 0,
        sourceRecordId: 'PRIVATE-RECORD', sourceRevision: 'PRIVATE-REVISION' } } };

    component.metadata.set({ version: 1, revision: 1, excluded: false, controls: {}, legs: { walk: leg } });
    expect(component.savedThresholdLabels).toEqual([{ label: 'Saved threshold HR fallback', value: '165 bpm' }]);
    expect(component.savedHealthWeightLabel).toContain('70.0 kg');
    expect(component.savedHealthWeightLabel).toContain('10 days before this workout');
    component.data.unitSettings = normalizeUserUnitSettings({ weightUnits: WeightUnits.Pounds });
    expect(component.savedHealthWeightLabel).toContain('154.3'); expect(component.savedHealthWeightLabel).toContain('lb');
    expect(component.savedHealthWeightLabel).not.toContain('PRIVATE');

    for (const reason of ['missing', 'conflicting', 'scan-limit'] as const) {
      leg.calibration!.weight = { status: 'unavailable', reason };
      expect(component.savedHealthWeightLabel).toContain('Unavailable:');
      expect(component.savedHealthWeightLabel).not.toContain('PRIVATE');
    }

    delete leg.calibration;
    expect(component.savedHealthWeightLabel).toBeNull();
  });
  it.each([
    [PaceUnits.MinutesPerKilometer, '04:46 min/km'],
    [PaceUnits.MinutesPerMile, '07:40 min/m'],
  ] as const)('shows the saved Running threshold in %s without changing its canonical value', (unit, value) => {
    const leg: TrainingLoadLeg = { activityId: 'walk', identity: { startMs: 1000, endMs: 3601000,
      type: ActivityTypes.Running, duration: 3600, distance: null }, recordedTss: 87.3, evaluations: null,
      policy: { ...defaultAppliedTrainingLoadPolicy(ActivityTypes.Running), runningThresholdSpeed: 3.5 } };

    component.metadata.set({ version: 1, revision: 1, excluded: false, controls: {}, legs: { walk: leg } });
    component.data.unitSettings = normalizeUserUnitSettings({ paceUnits: [unit] });
    expect(component.savedThresholdLabels).toEqual([{ label: 'Saved running threshold pace fallback', value }]);
    expect(leg.policy.runningThresholdSpeed).toBe(3.5);
    expect(component.recorded).toBe(87.3);
  });
  it('uses one modeled score and activity wording for a single-activity workout', async () => {
    const fixture = TestBed.createComponent(TrainingLoadDialogComponent);
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance.loaded(), fixture.componentInstance.error()).toBe(true));
    fixture.detectChanges();
    const element: HTMLElement = fixture.nativeElement;
    expect(element.querySelector('.workout-load strong')?.textContent).toBe('Modeled TSS');
    expect(element.querySelector('.workout-load span')?.textContent).toContain('87.3');
    expect(element.textContent).not.toMatch(/\blegs?\b/i);
    expect(element.textContent).toContain('Include this activity in modeled load');
    expect(element.textContent).toContain('Numeric overrides stay with this activity');
    expect(element.textContent).toContain('Save activity');
    expect(element.textContent).toContain('Reset activity');
    expect([...element.querySelectorAll('dt')].map(label => label.textContent)).not.toContain('Modeled activity TSS');
    const select = fixture.debugElement.query(By.directive(MatSelect)).componentInstance as MatSelect;
    expect(select.options.some(option => option.value === 'SWIM_PACE')).toBe(false);
    expect(selection).not.toHaveBeenCalled(); expect(save).not.toHaveBeenCalled();
  });
  it('keeps differing legacy workout and activity scores explicitly labelled', async () => {
    vi.spyOn(component.data.event, 'getStat').mockReturnValue(new DataTrainingStressScore(120));
    const fixture = TestBed.createComponent(TrainingLoadDialogComponent);
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance.loaded(), fixture.componentInstance.error()).toBe(true));
    fixture.detectChanges();
    const element: HTMLElement = fixture.nativeElement;
    expect(element.querySelector('.workout-load strong')?.textContent).toBe('Total workout TSS');
    expect(element.querySelector('.workout-load span')?.textContent).toContain('120.0');
    const activityRow = [...element.querySelectorAll('dl > div')].find(row => row.querySelector('dt')?.textContent === 'Modeled activity TSS');
    expect(activityRow?.querySelector('dd')?.textContent).toContain('87.3');
  });
  it('names multisport activities by sport and disambiguates repeats without changing their selection IDs', async () => {
    const original = component.data.event.getActivities()[0];
    vi.spyOn(component.data.event, 'getActivities').mockReturnValue([
      { ...original, type: ActivityTypes.Running, getID: () => 'run-1' },
      { ...original, type: ActivityTypes.Cycling, getID: () => 'ride' },
      { ...original, type: ActivityTypes.Running, getID: () => 'run-2' },
    ]);
    const fixture = TestBed.createComponent(TrainingLoadDialogComponent);
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance.loaded(), fixture.componentInstance.error()).toBe(true));
    fixture.detectChanges();
    const element: HTMLElement = fixture.nativeElement;
    expect(element.querySelector('.workout-load strong')?.textContent).toBe('Total workout TSS');
    expect(element.textContent).toContain('Modeled activity TSS');
    expect(element.textContent).not.toMatch(/\blegs?\b/i);
    const select = fixture.debugElement.query(By.directive(MatSelect)).componentInstance as MatSelect;
    expect(select.options.map(option => [option.value, option.viewValue])).toEqual([
      ['run-1', 'Running · Activity 1'], ['ride', 'Cycling'], ['run-2', 'Running · Activity 3'],
    ]);
    await vi.waitFor(() => expect(select.triggerValue).toBe('Running · Activity 1'));
    select.selectionChange.emit({ source: select, value: 'run-2' }); fixture.detectChanges();
    expect(fixture.componentInstance.selectedId()).toBe('run-2');
    await vi.waitFor(() => expect(select.triggerValue).toBe('Running · Activity 3'));
    expect(selection).toHaveBeenCalledOnce(); expect(save).not.toHaveBeenCalled();
  });
  it('explains pending imports without displaying previous candidates as current', () => {
    component.metadata.set({ version: 1, revision: 1, excluded: false, controls: {}, sourceWritePending: true });
    expect(component.model).toMatchObject({ score: null, reasons: ['source-updating'] });
    expect(component.automatic).toBeNull();
    expect(component.explanation).toContain('Retry the import if it failed');
    component.metadata.update(value => ({ ...value!, excluded: true }));
    expect(component.model).toMatchObject({ score: 0, status: 'excluded' });
    expect(component.explanation).toContain('Excluded from modeled load');
  });
  it('keeps initialization and unchanged actions silent, and displays one decimal', async () => {
    component.selectLeg('walk'); await component.save();
    expect(selection).not.toHaveBeenCalled(); expect(success).not.toHaveBeenCalled(); expect(save).not.toHaveBeenCalled();
    expect(component.score(87.3)).toContain('87.3'); expect(component.score(0)).toContain('0.0');
  });
  it('saves zero with success feedback only after persistence and copies no override to future defaults', async () => {
    component.form.patchValue({ override: 0, future: true }); component.form.markAsDirty();
    await component.save();
    expect(save).toHaveBeenCalledWith('u', 'e', 0, { key: 'walk', control: { override: 0, method: 'AUTOMATIC', included: true } },
      { family: 'walking-hiking', expectedRevision: 0, policy: { method: 'AUTOMATIC', included: true } });
    expect(success).toHaveBeenCalledOnce(); expect(error).not.toHaveBeenCalled();
  });
  it('saves per-activity running pace without copying it into mixed-family defaults', async () => {
    component.activities[0].type = ActivityTypes.TrackAndField;
    component.form.patchValue({ method: 'RUNNING_PACE', future: true }); component.form.markAsDirty();
    await component.save();
    expect(save).toHaveBeenCalledWith('u', 'e', 0,
      { key: 'walk', control: { method: 'RUNNING_PACE', included: true } }, undefined);
  });
  it.each([
    [ActivityTypes.TrackAndField, false], [ActivityTypes.Running, true],
  ])('keeps the future-copy draft eligible when selecting running pace for %s', async (type, eligible) => {
    const candidate = { preference: 'AUTOMATIC' as const, score: 60, method: 'HR' as const,
      estimated: false, provenance: 'calculated' as const, reasons: [] };

    watch.mockReturnValue(of({ version: 1, revision: 1, excluded: false, controls: {}, legs: { walk: {
      activityId: 'walk', identity: { startMs: 1000, endMs: 3601000, type, duration: 3600, distance: null },
      policy: { ...defaultAppliedTrainingLoadPolicy(type), method: 'HR' }, recordedTss: 87.3,
      evaluations: { version: 1, automatic: candidate, hr: { ...candidate, preference: 'HR' },
        met: { ...candidate, preference: 'MET' }, runningPace: { ...candidate, preference: 'RUNNING_PACE', method: 'PACE' } },
    } } }));
    const fixture = TestBed.createComponent(TrainingLoadDialogComponent);
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance.loaded()).toBe(true));
    const instance = fixture.componentInstance;
    instance.activities[0].type = type;
    instance.form.controls.future.setValue(true); instance.form.markAsDirty(); fixture.detectChanges();
    expect(fixture.debugElement.query(By.directive(MatCheckbox)).componentInstance.checked).toBe(true);
    const select = fixture.debugElement.query(By.directive(MatSelect)).componentInstance as MatSelect;
    expect(select.options.find(option => option.value === 'RUNNING_PACE')?.disabled).toBe(false);
    instance.form.controls.method.setValue('RUNNING_PACE');
    select.selectionChange.emit({ source: select, value: 'RUNNING_PACE' }); fixture.detectChanges();
    expect(instance.form.controls.future.value).toBe(eligible);
    expect(!!fixture.debugElement.query(By.directive(MatCheckbox))).toBe(eligible);
    expect(selection).toHaveBeenCalledOnce(); expect(save).not.toHaveBeenCalled();
    await instance.save();
    expect(save.mock.calls.at(-1)?.[4]).toEqual(eligible
      ? { family: 'running', expectedRevision: 0, policy: { method: 'RUNNING_PACE', included: true } } : undefined);
    fixture.destroy();
  });
  it('keeps a distinct legacy parent score when copying neutral preferences to future workouts', async () => {
    vi.spyOn(component.data.event, 'getStat').mockReturnValue(new DataTrainingStressScore(120));
    save.mockImplementation(async (_uid, _eventId, _revision, edit) => {
      watch.mockReturnValue(of({ version: 1, revision: 1, excluded: false, controls: { [edit.key]: edit.control } }));
    });
    expect(component.recorded).toBe(87.3);
    expect(component.model.score).toBe(120);
    component.form.controls.future.setValue(true); component.form.markAsDirty();
    await component.save();
    expect(save).toHaveBeenCalledWith('u', 'e', 0,
      { key: 'walk', control: { method: 'AUTOMATIC', included: true } },
      { family: 'walking-hiking', expectedRevision: 0, policy: { method: 'AUTOMATIC', included: true } });
    expect(component.model).toMatchObject({ score: 120, method: 'RECORDED' });
    expect(component.legModel.score).toBe(87.3);
    expect(success).toHaveBeenCalledOnce(); expect(error).not.toHaveBeenCalled();
  });
  it('rejects invalid scores and preserves the draft after a conflict', async () => {
    component.form.patchValue({ override: -1 }); component.form.markAsDirty(); await component.save();
    expect(save).not.toHaveBeenCalled();
    component.form.patchValue({ override: 9 }); save.mockRejectedValueOnce(new Error('Changed elsewhere'));
    await component.save();
    expect(component.error()).toBe('Changed elsewhere'); expect(component.form.controls.override.value).toBe(9);
    expect(error).toHaveBeenCalledOnce(); expect(success).not.toHaveBeenCalled();
  });
  it.each(['metadata', 'policies'])('stops using stale editor state when %s cannot reload after a successful save', async failedRead => {
    (failedRead === 'metadata' ? watch : watchPolicies).mockReturnValue(throwError(() => new Error('Offline')));
    component.form.patchValue({ override: 0 }); component.form.markAsDirty();
    await component.save();
    expect(save).toHaveBeenCalledOnce();
    expect(component.loaded()).toBe(false); expect(component.busy()).toBe(false);
    expect(component.error()).toMatch(/saved.*could not be loaded/i);
    expect(error).toHaveBeenCalledOnce(); expect(success).not.toHaveBeenCalled();
    await component.save(); await component.resetLeg(); await component.resetWorkout();
    await component.excludeWorkout(true); await component.associate('old', 'walk'); await component.dismiss('old');
    expect(save).toHaveBeenCalledOnce();
  });
  it.each(['metadata', 'policies'])('releases the other waiting read when the %s refresh fails', async failedRead => {
    const waiting$ = new Subject();
    (failedRead === 'metadata' ? watch : watchPolicies).mockReturnValue(throwError(() => new Error('Offline')));
    (failedRead === 'metadata' ? watchPolicies : watch).mockReturnValue(waiting$);
    component.form.patchValue({ override: 0 }); component.form.markAsDirty();

    try {
      await component.save();
      expect(waiting$.observed).toBe(false);
      expect(component.loaded()).toBe(false);
    } finally { waiting$.complete(); }
  });
  it.each(['initial', 'after-save'])('releases pending %s reads when the editor is destroyed', async phase => {
    const metadata$ = new Subject<null>(); const policies$ = new Subject<[]>();
    watch.mockReturnValue(metadata$); watchPolicies.mockReturnValue(policies$);
    component.form.patchValue({ override: 9 }); component.form.markAsDirty();
    const pending = phase === 'initial' ? component.ngOnInit() : component.save();

    try {
      await vi.waitFor(() => {
        expect(metadata$.observed).toBe(true); expect(policies$.observed).toBe(true);
      });
      TestBed.resetTestingModule();
      expect(metadata$.observed).toBe(false); expect(policies$.observed).toBe(false);
      await pending;
      expect(component.loaded()).toBe(false); expect(component.error()).toBe('');
      expect(success).not.toHaveBeenCalled(); expect(error).not.toHaveBeenCalled();
    } finally {
      metadata$.next(null); metadata$.complete(); policies$.next([]); policies$.complete(); await pending;
    }
  });
  it.each(['resolve', 'reject'] as const)('keeps a closed editor silent when a pending save later %ss', async outcome => {
    let finish!: () => void;
    save.mockImplementationOnce(() => new Promise<void>((resolve, reject) => {
      finish = outcome === 'resolve' ? resolve : () => reject(new Error('Late failure'));
    }));
    component.form.patchValue({ override: 9 }); component.form.markAsDirty();
    const pending = component.save();
    TestBed.resetTestingModule(); finish(); await pending;
    expect(watch).toHaveBeenCalledOnce(); expect(watchPolicies).toHaveBeenCalledOnce();
    expect(component.form.controls.override.value).toBe(9); expect(component.error()).toBe('');
    expect(success).not.toHaveBeenCalled(); expect(error).not.toHaveBeenCalled();
  });
  it('discards source verification that finishes after the editor is destroyed', async () => {
    let finish!: (fingerprint: string) => void;

    const fingerprint = vi.spyOn(trainingLoadSource, 'browserTrainingLoadSourceFingerprint')
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));

    watch.mockReturnValue(of({ version: 1, revision: 2, excluded: false, controls: {}, parentFingerprint: 'current' }));
    const pending = component.ngOnInit();

    try {
      await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
      TestBed.resetTestingModule(); finish('current'); await pending;
      expect(component.loaded()).toBe(false); expect(component.metadata()).toBeNull();
      expect(component.error()).toBe(''); expect(error).not.toHaveBeenCalled();
    } finally { fingerprint.mockRestore(); finish?.('current'); await pending; }
  });
  it('removes an override when the number input is cleared instead of saving zero', async () => {
    // Angular's number value accessor emits null for an empty native number input.
    component.form.controls.override.setValue(null as never); component.form.markAsDirty();
    await component.save();
    expect(save.mock.calls[0][3].control).toEqual({ method: 'AUTOMATIC', included: true });
  });
  it('copies future preferences to the current sport after an explicit reassociation', async () => {
    component.metadata.set({ version: 1, revision: 2, excluded: false, controls: { old: { activityId: 'walk' } },
      legs: { old: { activityId: null, identity: { startMs: null, endMs: null, type: 'Unknown', duration: null, distance: null },
        policy: defaultAppliedTrainingLoadPolicy(null), evaluations: null, recordedTss: null } } });
    component.form.patchValue({ future: true }); component.form.markAsDirty();
    expect(component.familyLabel).toBe('Walking & Hiking');
    await component.save();
    expect(save.mock.calls[0][4]).toMatchObject({ family: 'walking-hiking' });
  });
  it.each(['parent', 'leg'])('rejects stale %s sources even when the activity ID is unchanged', async (stalePart) => {
    const fingerprint = await browserTrainingLoadSourceFingerprint(source);

    const metadata = { version: 1, revision: 2, excluded: false, controls: {},
      parentFingerprint: stalePart === 'parent' ? 'new-parent' : fingerprint,
      legs: { walk: { activityId: 'walk', sourceFingerprint: stalePart === 'leg' ? 'new-leg' : fingerprint,
        identity: { startMs: 1000, endMs: 3601000, type: 'Walking', duration: 3600, distance: null },
        policy: defaultAppliedTrainingLoadPolicy('Walking'), evaluations: null, recordedTss: 9 } } };

    watch.mockReturnValue(of(metadata)); await component.ngOnInit();
    expect(component.model).toMatchObject({ status: 'unavailable', score: null, reasons: ['source-updating'] });
    expect(component.automatic).toBeNull();
    component.form.patchValue({ override: 1 }); component.form.markAsDirty();
    await component.save(); await component.resetLeg(); await component.associate('old', 'walk');
    expect(save).not.toHaveBeenCalled();
    watch.mockReturnValue(of({ ...metadata, excluded: true })); await component.ngOnInit();
    expect(component.model).toMatchObject({ status: 'excluded', score: 0 });
  });
  it('blocks leg edits when a saved active leg is missing from the opened workout', async () => {
    const fingerprint = await browserTrainingLoadSourceFingerprint(source);

    const leg = { activityId: 'walk', sourceFingerprint: fingerprint,
      identity: { startMs: 1000, endMs: 3601000, type: 'Walking', duration: 3600, distance: null },
      policy: defaultAppliedTrainingLoadPolicy('Walking'), evaluations: null, recordedTss: 9 };

    watch.mockReturnValue(of({ version: 1, revision: 2, excluded: false, controls: {}, parentFingerprint: fingerprint,
      legs: { walk: leg, missing: { ...leg, activityId: 'missing' } } }));
    await component.ngOnInit();
    expect(component.sourceCurrent()).toBe(false);
    expect(component.model).toMatchObject({ score: null, reasons: ['source-updating'] });
    component.form.patchValue({ override: 0 }); component.form.markAsDirty(); await component.save();
    expect(save).not.toHaveBeenCalled();
  });

  it('keeps unavailable Automatic evaluations distinct from the recorded score', () => {
    const result = { preference: 'AUTOMATIC' as const, method: null, score: null, estimated: false,
      provenance: null, reasons: ['missing-met-inputs' as const] };

    component.metadata.set({ version: 1, revision: 1, excluded: false, controls: {}, legs: {
      walk: { activityId: 'walk', identity: { startMs: 1000, endMs: 3601000, type: 'Walking', duration: 3600, distance: null },
        policy: defaultAppliedTrainingLoadPolicy('Walking'), recordedTss: 87.3,
        evaluations: { version: 1, automatic: result, hr: { ...result, preference: 'HR' }, met: { ...result, preference: 'MET' } } } } });
    expect(component.automatic).toBeNull(); expect(component.recorded).toBe(87.3);
  });
  it('shows saved CSS and the explicit swim method without claiming the current settings were used', () => {
    component.activities[0].type = ActivityTypes.Swimming;

    const candidate = { preference: 'AUTOMATIC' as const, score: 60, method: 'HR' as const,
      estimated: false, provenance: 'calculated' as const, reasons: [] };

    component.metadata.set({ version: 1, revision: 1, excluded: false, controls: {}, legs: { walk: {
      activityId: 'walk', identity: { startMs: 1000, endMs: 3601000, type: ActivityTypes.Swimming, duration: 3600, distance: null },
      policy: { ...defaultAppliedTrainingLoadPolicy(ActivityTypes.Swimming), method: 'SWIM_PACE', swimThresholdSpeed: 100 / 113 },
      recordedTss: 60, evaluations: { version: 1, automatic: candidate,
        hr: { ...candidate, preference: 'HR' }, met: { ...candidate, preference: 'MET' },
        swimPace: { ...candidate, preference: 'SWIM_PACE', method: 'SWIM_PACE', score: 100 } },
    } } });
    expect(component.savedCssLabel).toContain('01:53');
    expect(component.actualMethodLabel).toBe('Swim pace (CSS)');
    expect(component.explanation).toContain('CSS saved with this workout');
    expect(component.automatic).toBe(60);
    component.data.unitSettings = normalizeUserUnitSettings({ swimPaceUnits: [SwimPaceUnits.MinutesPer100Yard] });
    component.metadata()!.legs!.walk.policy.swimThresholdSpeed = convertSwimPaceToSpeed(114 / convertSwimPaceToSwimPacePer100Yard(1));
    expect(component.savedCssLabel).toBe('01:54 min/100yd');
  });
  it('keeps a saved swim preference visible after reparse corrects the sport, with its actual fallback', async () => {
    const candidate = { preference: 'AUTOMATIC' as const, score: 60, method: 'HR' as const,
      estimated: false, provenance: 'calculated' as const, reasons: [] };

    watch.mockReturnValue(of({ version: 1, revision: 1, excluded: false, controls: {}, legs: { walk: {
      activityId: 'walk', identity: { startMs: 1000, endMs: 3601000, type: ActivityTypes.Walking, duration: 3600, distance: null },
      policy: { ...defaultAppliedTrainingLoadPolicy(ActivityTypes.Swimming), method: 'SWIM_PACE', swimThresholdSpeed: 100 / 113 },
      recordedTss: 87.3, evaluations: { version: 1, automatic: candidate,
        hr: { ...candidate, preference: 'HR' }, met: { ...candidate, preference: 'MET' },
        swimPace: { ...candidate, preference: 'SWIM_PACE', reasons: ['unsupported-sport'] } },
    } } }));
    const fixture = TestBed.createComponent(TrainingLoadDialogComponent);
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance.loaded(), fixture.componentInstance.error()).toBe(true));
    fixture.detectChanges();
    const select = fixture.debugElement.query(By.directive(MatSelect)).componentInstance as MatSelect;
    await vi.waitFor(() => expect(select.triggerValue).toBe('Swim pace (CSS)'));
    expect(select.value).toBe('SWIM_PACE');
    expect(select.options.find(option => option.value === 'SWIM_PACE')?.disabled).toBe(true);
    expect(fixture.componentInstance.legModel).toMatchObject({ score: 60, method: 'HR', reasons: ['unsupported-sport'] });
    expect(fixture.nativeElement.textContent).toContain('This calculation is not supported for this sport.');
    expect(fixture.debugElement.query(By.directive(MatCheckbox))).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('not available as a default for');
    expect(selection).not.toHaveBeenCalled(); expect(save).not.toHaveBeenCalled();
    fixture.componentInstance.form.controls.method.setValue('HR');
    fixture.changeDetectorRef.markForCheck(); fixture.detectChanges();
    const future = fixture.debugElement.query(By.directive(MatCheckbox)).componentInstance as MatCheckbox;
    expect(future.disabled).toBe(false);
    expect(select.options.some(option => option.value === 'SWIM_PACE')).toBe(false);
    expect(fixture.componentInstance.policy.method).toBe('SWIM_PACE');
    expect(fixture.componentInstance.legModel.score).toBe(60);
  });
  it('hides an Automatic comparison calculated with different CSS, including while overridden or excluded', () => {
    component.activities[0].type = ActivityTypes.Swimming;

    const candidate = { preference: 'AUTOMATIC' as const, score: 12.5, method: 'SWIM_PACE' as const,
      estimated: false, provenance: 'calculated' as const, reasons: [] };

    const current: TrainingLoadLeg = { activityId: 'walk', identity: { startMs: 1000, endMs: 3601000,
      type: ActivityTypes.Swimming, duration: 3600, distance: null },
      policy: { ...defaultAppliedTrainingLoadPolicy(ActivityTypes.Swimming), swimThresholdSpeed: 2 },
      recordedTss: 87.3, evaluations: { version: 1 as const, automatic: candidate,
        hr: { ...candidate, preference: 'HR' as const }, met: { ...candidate, preference: 'MET' as const },
        swimPace: { ...candidate, preference: 'SWIM_PACE' as const } } };

    const metadata = { version: 1 as const, revision: 1, excluded: false,
      controls: { retained: { activityId: 'walk', override: 0, included: true } },
      legs: { walk: current, retained: { ...current, activityId: null,
        policy: { ...current.policy, swimThresholdSpeed: 1 } } } };

    component.metadata.set(metadata);
    expect(component.savedCssLabel).toContain('01:40');
    expect(component.legModel.score).toBe(0);
    expect(component.automatic).toBeNull();
    expect(component.recorded).toBe(87.3);
    metadata.controls.retained.included = false;
    expect(component.legModel.status).toBe('excluded');
    expect(component.automatic).toBeNull();
    current.policy.swimThresholdSpeed = 1;
    current.evaluations = { ...current.evaluations!, automatic: { ...candidate, score: 100 } };
    expect(component.automatic).toBe(100);
    current.policy.swimThresholdSpeed = 2;
    current.evaluations = { ...current.evaluations!, automatic: { ...candidate,
      score: 0, method: 'IMPORTED', provenance: 'imported' } };
    expect(component.automatic).toBe(0);
  });
  it.each([ActivityTypes.Swimming, ActivityTypes.OpenWaterSwimming])('explains the missing threshold for %s with an unavailable or estimated fallback', async type => {
    component.activities[0].type = type;

    const result = { preference: 'AUTOMATIC' as const, method: null, score: null, estimated: false,
      provenance: null, reasons: ['missing-swim-threshold' as const, 'missing-met-inputs' as const] };

    const metadata = { version: 1, revision: 1, excluded: false, controls: {}, legs: {
      walk: { activityId: 'walk', identity: { startMs: 1000, endMs: 3601000, type, duration: 3600, distance: null },
        policy: defaultAppliedTrainingLoadPolicy(type), recordedTss: 87.3,
        evaluations: { version: 1, automatic: result, hr: { ...result, preference: 'HR' }, met: { ...result, preference: 'MET' } } } } };

    // A newer parser can persist diagnostics before this frontend upgrades its SDK.
    watch.mockReturnValue(of(metadata));
    await component.ngOnInit();
    expect(component.legModel).toMatchObject({ status: 'unavailable', score: null });
    expect(component.explanation).toContain('No eligible load calculation');
    expect(component.reasonText).toContain('No usable swim threshold is available');
    expect(component.reasonText).toContain('average pace is not used as its threshold');
    expect(component.reasonText).toContain('MET requires valid file calories, body mass and duration');

    watch.mockReturnValue(of({ ...metadata, legs: { walk: { ...metadata.legs.walk, evaluations: {
      ...metadata.legs.walk.evaluations, automatic: { ...result, score: 9, method: TrainingStressScoreMethod.MET,
        estimated: true, provenance: 'calculated', reasons: ['missing-hr-calibration', 'missing-swim-threshold'] },
    } } } }));
    await component.ngOnInit();
    expect(component.legModel).toMatchObject({ status: 'available', score: 9, method: 'MET', estimated: true });
    expect(component.explanation).toContain('Estimate from file calories and duration');
    expect(component.explanation).toContain('frozen prior Health weight');
    expect(component.reasonText).toContain('No usable swim threshold is available');
    expect(component.reasonText).not.toContain('MET requires');

    watch.mockReturnValue(of({ ...metadata, legs: { walk: { ...metadata.legs.walk, evaluations: {
      ...metadata.legs.walk.evaluations, automatic: { ...result, reasons: ['missing-pace-inputs'] },
    } } } }));
    await component.ngOnInit();
    expect(component.reasonText).toBe('Pace calculation inputs are unavailable.');
    expect(component.reasonText).not.toContain('threshold');
  });
  it.each([TrainingStressScoreMethod.HR, TrainingStressScoreMethod.MET, null])(
    'explains rejected calculations without claiming inputs are missing when the result is %s', method => {
      const result = { preference: 'AUTOMATIC' as const, method, score: method ? 9 : null,
        estimated: method === TrainingStressScoreMethod.MET, provenance: method ? 'calculated' as const : null,
        reasons: ['calculation-unavailable' as const] };

      component.metadata.set({ version: 1, revision: 1, excluded: false, controls: {}, legs: {
        walk: { activityId: 'walk', identity: { startMs: 1000, endMs: 3601000, type: 'Walking', duration: 3600, distance: null },
          policy: defaultAppliedTrainingLoadPolicy('Walking'), recordedTss: 87.3,
          evaluations: { version: 1, automatic: result, hr: { ...result, preference: 'HR' }, met: { ...result, preference: 'MET' } } } } });
      expect(component.legModel).toMatchObject({ score: method ? 9 : null, method });
      expect(component.reasonText).toBe('A calculation could not produce a valid TSS from the available inputs.');
      expect(component.explanation).not.toContain('lacked the required file inputs');
      expect(component.reasonText).not.toContain('requires');

      if (method === TrainingStressScoreMethod.HR) expect(component.explanation).toContain('next eligible Automatic method');
      else if (method === TrainingStressScoreMethod.MET) expect(component.explanation).toContain('Estimate from file calories');
      else expect(component.explanation).toContain('No eligible load calculation');
    });
  it('accepts restored power-curve zeros as the same saved leg and allows its override', async () => {
    const parent = { name: 'Ride', startDate: 1000, endDate: 3601000, stats: { 'Training Stress Score': 9 } };

    const leg = { startDate: 1000, endDate: 3601000, type: ActivityTypes.Cycling,
      creator: { name: 'Test' }, laps: [], intensityZones: [], streams: [],
      stats: { 'Training Stress Score': 9, PowerCurve: [{ duration: 1, power: 0, wattsPerKg: 0 }] } };

    const event = EventImporterJSON.getEventFromJSON({ ...parent, activities: [leg] } as any).setID('e');
    event.getActivities()[0].setID('ride');
    TestBed.inject(MAT_DIALOG_DATA).event = event;
    watch.mockReturnValue(of({ version: 1, revision: 1, excluded: false, controls: {},
      parentFingerprint: await browserTrainingLoadSourceFingerprint(parent),
      legs: { ride: { activityId: 'ride', sourceFingerprint: await browserTrainingLoadSourceFingerprint(leg),
        identity: { startMs: 1000, endMs: 3601000, type: ActivityTypes.Cycling, duration: 3600, distance: null },
        policy: defaultAppliedTrainingLoadPolicy(ActivityTypes.Cycling), evaluations: null, recordedTss: 9 } } }));
    component = TestBed.runInInjectionContext(() => new TrainingLoadDialogComponent());
    await component.ngOnInit();
    expect(component.sourceCurrent()).toBe(true);
    expect(component.model).toMatchObject({ status: 'available', score: 9 });
    component.form.patchValue({ override: 0 }); component.form.markAsDirty(); await component.save();
    expect(save).toHaveBeenCalledWith('u', 'e', 1,
      { key: 'ride', control: { method: 'AUTOMATIC', included: true, override: 0 } }, undefined);
  });
});
