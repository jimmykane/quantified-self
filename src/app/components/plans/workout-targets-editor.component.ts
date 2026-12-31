import { ChangeDetectionStrategy, Component, LOCALE_ID, computed, inject, input, output } from '@angular/core';
import { ActivityTypes, type UserUnitSettingsInterface } from '@sports-alliance/sports-lib';
import { MANUAL_WORKOUT_EDITOR_CYCLING_SPORTS_V1, MANUAL_WORKOUT_EDITOR_RUNNING_SPORTS_V1,
  GARMIN_POWER_AVERAGING_SECONDS, isGarminPowerZoneSportV1, WORKOUT_STRUCTURE_MAX_TARGETS_PER_STEP, type WorkoutTargetKindV1 } from '@shared/planned-workout';
import {
  WORKOUT_EDITOR_REFERENCE_OPTIONS, changeManualEditorTargetPresentation, createManualWorkoutEditorTarget,
  manualEditorTargetHasSavedReference, manualEditorTargetPreview, workoutEditorTargetUnit, type ManualWorkoutEditorTarget,
} from '../../helpers/planned-workout-target-editor.helper';
import { SharedModule } from '../../modules/shared.module';
import { AppHapticsService } from '../../services/app.haptics.service';
import { WorkoutTimeInputComponent } from './workout-time-input.component';
import { workoutProfileMetricLabels, workoutProfileMetricOrder } from '../../helpers/workout-profile.helper';

@Component({
  selector: 'app-workout-targets-editor', standalone: true,
  imports: [SharedModule, WorkoutTimeInputComponent],
  templateUrl: './workout-targets-editor.component.html',
  styleUrls: ['./workout-targets-editor.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class WorkoutTargetsEditorComponent {
  readonly targets = input.required<ManualWorkoutEditorTarget[]>();
  readonly sport = input.required<ActivityTypes>();
  readonly unitSettings = input<UserUnitSettingsInterface | null>(null);
  readonly disabled = input(false);
  readonly targetsChange = output<ManualWorkoutEditorTarget[]>();
  private readonly haptics = inject(AppHapticsService);
  private readonly locale = inject(LOCALE_ID);
  readonly paceLabel = computed(() => workoutProfileMetricLabels(this.sport()).pace);
  readonly speedFirst = computed(() => (MANUAL_WORKOUT_EDITOR_CYCLING_SPORTS_V1 as readonly ActivityTypes[]).includes(this.sport()));
  readonly supportsCadence = computed(() => ([...MANUAL_WORKOUT_EDITOR_RUNNING_SPORTS_V1,
    ...MANUAL_WORKOUT_EDITOR_CYCLING_SPORTS_V1] as readonly ActivityTypes[]).includes(this.sport()));
  readonly kinds = computed(() => {
    const labels = workoutProfileMetricLabels(this.sport());
    const order = workoutProfileMetricOrder(this.sport()).filter(value => value !== (this.speedFirst() ? 'pace' : 'speed'));

    return order.filter(value => value !== 'cadence' || this.supportsCadence())
      .map(value => ({ value: (value === 'pace' ? 'speed' : value) as WorkoutTargetKindV1,
        label: value === 'pace' || value === 'speed' ? `${labels[value]} / ${labels[value === 'pace' ? 'speed' : 'pace']}` : labels[value] }));
  });
  readonly supportsGarminZone = computed(() => isGarminPowerZoneSportV1(this.sport()));
  readonly zones = [1, 2, 3, 4, 5, 6, 7];
  readonly canAdd = computed(() => this.targets().length < WORKOUT_STRUCTURE_MAX_TARGETS_PER_STEP);
  readonly rows = computed(() => this.targets().map(target => {
    const unit = workoutEditorTargetUnit(target, this.sport(), this.unitSettings());
    const pace = target.kind === 'speed' && target.mode === 'absolute' && target.presentation === 'pace';

    return { target, unit, pace, references: WORKOUT_EDITOR_REFERENCE_OPTIONS[target.kind],
      kinds: [...this.kinds(), ...(target.kind === 'cadence' && !this.supportsCadence() ? [{ value: 'cadence' as const, label: 'Cadence' }] : [])]
        .map(option => ({ ...option, disabled: option.value !== target.kind && this.targets().some(other => other.kind === option.value) })),
      minimumLabel: target.rangeMode === 'single' ? `Value ${target.mode === 'relative' ? '(%)' : unit}`
        : pace ? `Faster ${unit}` : `Minimum (${target.mode === 'relative' ? '%' : unit})`,
      maximumLabel: pace ? `Slower ${unit}` : `Maximum (${target.mode === 'relative' ? '%' : unit})`,
      preview: manualEditorTargetPreview(target, this.sport(), this.unitSettings(), this.locale),
      savedReference: manualEditorTargetHasSavedReference(target),
    };
  }));

  add(): void {
    if (this.disabled() || !this.canAdd()) return;
    const kind = this.kinds().find(option => !this.targets().some(target => target.kind === option.value))?.value;

    if (!kind) return;
    this.haptics.selection();
    this.targetsChange.emit([...this.targets(), this.newTarget(kind)]);
  }
  remove(index: number): void {
    if (this.disabled() || !this.targets()[index]) return;
    this.haptics.selection();
    this.targetsChange.emit(this.targets().filter((_, candidate) => candidate !== index));
  }
  move(index: number, direction: -1 | 1): void {
    const destination = index + direction;

    if (this.disabled() || !this.targets()[index] || !this.targets()[destination]) return;
    const targets = [...this.targets()];
    targets.splice(destination, 0, ...targets.splice(index, 1));
    this.haptics.selection(); this.targetsChange.emit(targets);
  }
  select(index: number, field: 'kind' | 'mode' | 'presentation' | 'rangeMode' | 'referenceKind', value: string): void {
    const target = this.targets()[index];

    if (this.disabled() || !target || target[field] === value) return;
    let changed: ManualWorkoutEditorTarget;

    if (field === 'kind') {
      if (!this.kinds().some(option => option.value === value) || this.targets().some(other => other.kind === value)) return;
      changed = this.newTarget(value as WorkoutTargetKindV1);
    } else if (field === 'presentation' && (value === 'pace' || value === 'speed')) {
      changed = changeManualEditorTargetPresentation(target, value, this.sport(), this.unitSettings());
    } else if (field === 'mode' && value === 'garmin-zone' && target.kind === 'power' && this.supportsGarminZone()) {
      changed = { ...target, mode: 'garmin-zone', rangeMode: 'single', minimum: null, maximum: null,
        referenceValue: null, source: undefined, speedSource: undefined };
    } else if (field === 'mode' && (value === 'absolute' || value === 'relative')) {
      changed = { ...target, mode: value, minimum: null, maximum: null, referenceValue: null, source: undefined, speedSource: undefined };
    } else if (field === 'rangeMode' && target.mode !== 'garmin-zone' && (value === 'single' || value === 'range')) {
      changed = { ...target, rangeMode: value, maximum: value === 'single' ? target.minimum : target.maximum };
    } else if (field === 'referenceKind') {
      const option = WORKOUT_EDITOR_REFERENCE_OPTIONS[target.kind].find(option => option.value === value);

      if (!option) return;
      changed = { ...target, referenceKind: option.value, referenceValue: null };
    } else return;
    this.haptics.selection(); this.replace(index, changed);
  }
  averaging(index: number, value: number): void {
    const target = this.targets()[index];

    if (this.disabled() || target?.kind !== 'power' || (value !== 0 && !GARMIN_POWER_AVERAGING_SECONDS.some(seconds => seconds === value))
      || (target.garminPowerAveragingSeconds ?? 0) === value) return;
    const changed = { ...target };

    if (value === 0) delete changed.garminPowerAveragingSeconds;
    else changed.garminPowerAveragingSeconds = value as 3 | 10 | 30;
    this.haptics.selection(); this.replace(index, changed);
  }
  zone(index: number, value: number): void {
    const target = this.targets()[index];

    if (this.disabled() || target?.mode !== 'garmin-zone' || !this.zones.includes(value) || target.minimum === value) return;
    this.haptics.selection(); this.number(index, 'minimum', value);
  }
  number(index: number, field: 'minimum' | 'maximum' | 'referenceValue', value: number | null): void {
    const target = this.targets()[index];

    if (this.disabled() || !target || Object.is(target[field], value)) return;
    this.replace(index, { ...target, [field]: value,
      ...(field === 'minimum' && target.rangeMode === 'single' ? { maximum: value } : {}) });
  }
  private replace(index: number, target: ManualWorkoutEditorTarget): void {
    this.targetsChange.emit(this.targets().map((original, candidate) => candidate === index ? target : original));
  }
  private newTarget(kind: WorkoutTargetKindV1): ManualWorkoutEditorTarget {
    return { ...createManualWorkoutEditorTarget(kind), presentation: this.speedFirst() ? 'speed' : 'pace' };
  }
}
