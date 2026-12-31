import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators, type ValidatorFn } from '@angular/forms';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import {
  HEALTH_METRIC_IDS,
  type HealthMetricId,
} from '@shared/health';
import {
  MANUAL_VO2_CONTEXTS,
  MANUAL_VO2_METHODS,
  MANUAL_HEALTH_VALUE_MAXIMUMS,
  manualHealthEntryMetric,
  type ManualHealthMeasurementFields,
  type ManualHealthMetricId,
  type ManualVo2Context,
  type ManualVo2Method,
} from '@shared/manual-health';
import { formatCanonicalHealthMetricSportsLibValue } from '@shared/sports-lib-health-data';
import { DataWeight, WeightUnits, type UserUnitSettingsInterface } from '@sports-alliance/sports-lib';
import { normalizeUserUnitSettings } from '@shared/unit-aware-display';
import { APP_STORAGE } from '../../services/storage/app.storage.token';
import { AppHapticsService } from '../../services/app.haptics.service';

const VO2_CONTEXT_STORAGE_KEY = 'health.manual.vo2-context';
const VO2_METHOD_STORAGE_KEY = 'health.manual.vo2-method';

// Angular's min/max validators deliberately ignore NaN. All measurement fields,
// including the optional pulse, must instead match the server's finite, positive contract.
const positiveFiniteMeasurement: ValidatorFn = control => {
  const value: unknown = control.value;

  // NumberValueAccessor maps a genuinely empty input to null, not an empty string.
  if (value === null) return null;

  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? null : { positiveFiniteMeasurement: true };
};

export type ManualHealthMeasurementDialogValue = Omit<ManualHealthMeasurementFields, 'metricId'>;

export interface ManualHealthMeasurementDialogData {
  metricId: ManualHealthMetricId;
  unitSettings: UserUnitSettingsInterface | null;
  existing?: ManualHealthMeasurementDialogValue;
}

export type ManualHealthMeasurementDialogResult = ManualHealthMeasurementFields;

@Component({
  selector: 'app-manual-health-measurement-dialog',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatDialogModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatSelectModule,
  ],
  templateUrl: './manual-health-measurement-dialog.component.html',
  styleUrls: ['./manual-health-measurement-dialog.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ManualHealthMeasurementDialogComponent {
  protected readonly haptics = inject(AppHapticsService);
  private readonly formBuilder = inject(FormBuilder);
  private readonly dialogRef = inject(MatDialogRef<
    ManualHealthMeasurementDialogComponent,
    ManualHealthMeasurementDialogResult | undefined
  >);
  private readonly storage = inject(APP_STORAGE);
  readonly data = inject<ManualHealthMeasurementDialogData>(MAT_DIALOG_DATA);
  readonly submitError = signal<string | null>(null);
  readonly metricOptions = [
    { id: HEALTH_METRIC_IDS.BodyWeight, label: 'Weight', description: 'Record a measured weight. Workout profile values are not weigh-ins.' },
    { id: HEALTH_METRIC_IDS.Vo2Max, label: 'VO₂ max', description: 'Record a VO₂ max result with its context and method.' },
    { id: HEALTH_METRIC_IDS.BloodPressureSystolic, label: 'Blood pressure', description: 'Enter both readings from the same measurement. Add pulse only if measured at the same time.' },
    { id: HEALTH_METRIC_IDS.BodyFat, label: 'Body fat', description: 'Record a measured body fat percentage.' },
    { id: HEALTH_METRIC_IDS.MuscleMass, label: 'Muscle mass', description: 'Record the muscle mass from your body-composition result, not a muscle percentage.' },
    { id: HEALTH_METRIC_IDS.BodyWater, label: 'Body water', description: 'Record the body water percentage from your body-composition result.' },
    { id: HEALTH_METRIC_IDS.BoneMass, label: 'Bone mass', description: 'Record the bone mass from your body-composition result, not a bone-density score.' },
    { id: HEALTH_METRIC_IDS.BloodOxygenSaturation, label: 'Blood oxygen (SpO₂)', description: 'Record a blood oxygen saturation reading and the time it was measured.' },
  ] as const;
  readonly selectedMetric = signal(this.data.metricId);
  private readonly weightUnits = normalizeUserUnitSettings(this.data.unitSettings).weightUnits ?? WeightUnits.Kilograms;
  private readonly selectedOption = computed(() => this.metricOptions.find(option => option.id === this.selectedMetric())!);
  readonly isVo2 = computed(() => this.selectedMetric() === HEALTH_METRIC_IDS.Vo2Max);
  readonly isBloodPressure = computed(() => this.selectedMetric() === HEALTH_METRIC_IDS.BloodPressureSystolic);
  readonly measurementLabel = computed(() => this.selectedOption().label);
  readonly title = this.data.existing ? 'Edit measurement' : 'Add measurement';
  readonly valueLabel = computed(() => this.isBloodPressure() ? 'Systolic' : this.measurementLabel());
  readonly valueUnit = computed(() => formatCanonicalHealthMetricSportsLibValue(
    this.selectedMetric(), 1, this.data.unitSettings,
  )?.unit || '');
  readonly diastolicUnit = formatCanonicalHealthMetricSportsLibValue(HEALTH_METRIC_IDS.BloodPressureDiastolic, 1, this.data.unitSettings)?.unit || '';
  readonly pulseUnit = formatCanonicalHealthMetricSportsLibValue(HEALTH_METRIC_IDS.PulseRate, 1, this.data.unitSettings)?.unit || '';
  readonly maximumValue = computed(() => MANUAL_HEALTH_VALUE_MAXIMUMS[this.selectedMetric()]);
  readonly maximumInputValue = computed(() => {
    if (this.selectedMetric() !== HEALTH_METRIC_IDS.BodyWeight) return this.maximumValue();
    const displayMaximum = this.maximumValue() / DataWeight.fromDisplayValue(1, this.weightUnits).getValue();

    // The inverse conversion can round one ULP above the canonical maximum.
    return DataWeight.fromDisplayValue(displayMaximum, this.weightUnits).getValue() <= this.maximumValue()
      ? displayMaximum
      : displayMaximum - displayMaximum * Number.EPSILON;
  });
  readonly pressureMaximum = MANUAL_HEALTH_VALUE_MAXIMUMS[HEALTH_METRIC_IDS.BloodPressureDiastolic];
  readonly pulseMaximum = MANUAL_HEALTH_VALUE_MAXIMUMS[HEALTH_METRIC_IDS.PulseRate];
  readonly valueRangeHint = computed(() => measurementRangeHint(this.selectedMetric(), this.data.unitSettings));
  readonly diastolicRangeHint = measurementRangeHint(HEALTH_METRIC_IDS.BloodPressureDiastolic, this.data.unitSettings);
  readonly pulseRangeHint = measurementRangeHint(HEALTH_METRIC_IDS.PulseRate, this.data.unitSettings);
  readonly contextText = computed(() => this.selectedOption().description);
  readonly vo2Contexts = MANUAL_VO2_CONTEXTS;
  readonly vo2Methods = MANUAL_VO2_METHODS;
  readonly todayDate = latestEditableCalendarDate(this.data.existing);
  private readonly initialObservedDate = measurementDateValue(this.data.existing);
  private readonly initialObservedTime = measurementTimeValue(this.data.existing);
  // The form control is a display-unit draft; the result remains canonical.
  private readonly initialWeightDisplayValue = this.data.existing && this.data.metricId === HEALTH_METRIC_IDS.BodyWeight
    ? this.weightUnits === WeightUnits.Kilograms
      ? this.data.existing.canonicalValue
      : this.existingWeightInPounds(this.data.existing.canonicalValue)
    : null;
  readonly form = this.formBuilder.nonNullable.group({
    canonicalValue: [
      this.initialWeightDisplayValue ?? this.data.existing?.canonicalValue ?? null as number | null,
      [Validators.required, positiveFiniteMeasurement, Validators.max(this.maximumInputValue())],
    ],
    diastolicValue: [this.data.existing?.diastolicValue ?? null as number | null,
      this.isBloodPressure() ? [Validators.required, positiveFiniteMeasurement, Validators.max(this.pressureMaximum)] : []],
    pulseValue: [this.data.existing?.pulseValue ?? null as number | null,
      [positiveFiniteMeasurement, Validators.max(this.pulseMaximum)]],
    observedDate: [
      this.initialObservedDate,
      [Validators.required, Validators.pattern(/^\d{4}-\d{2}-\d{2}$/)],
    ],
    observedTime: [
      this.initialObservedTime,
      [Validators.required, Validators.pattern(/^\d{2}:\d{2}$/)],
    ],
    vo2Context: [this.initialVo2Context()],
    vo2Method: [this.initialVo2Method()],
  });
  readonly actionLabel = computed(() => this.data.existing ? 'Save changes' : 'Add measurement');

  close(): void {
    this.haptics.selection();
    this.dialogRef.close();
  }

  selectMetric(metricId: ManualHealthMetricId): void {
    if (this.data.existing || metricId === this.selectedMetric() || !this.metricOptions.some(option => option.id === metricId)) return;
    this.haptics.selection();
    this.selectedMetric.set(metricId);
    this.submitError.set(null);
    this.form.controls.canonicalValue.setValidators([
      Validators.required, positiveFiniteMeasurement, Validators.max(this.maximumInputValue()),
    ]);
    this.form.controls.diastolicValue.setValidators(this.isBloodPressure()
      ? [Validators.required, positiveFiniteMeasurement, Validators.max(this.pressureMaximum)] : []);
    // Never carry a value entered for one metric into a different measurement type.
    this.form.controls.canonicalValue.reset(null);
    this.form.controls.diastolicValue.reset(null);
    this.form.controls.pulseValue.reset(null);
  }

  submit(): void {
    this.submitError.set(null);

    if (this.form.invalid) {
      this.form.markAllAsTouched();
      this.haptics.error();

      return;
    }

    const value = this.form.getRawValue();
    const observedDate = new Date(`${value.observedDate}T${value.observedTime}:00`);

    const timezoneOffsetSeconds = this.data.existing?.timezoneOffsetSeconds
      ?? -observedDate.getTimezoneOffset() * 60;

    const observedAtMs = this.data.existing
      && value.observedDate === this.initialObservedDate
      && value.observedTime === this.initialObservedTime
      ? this.data.existing.observedAtMs
      : this.data.existing
        ? Date.parse(`${value.observedDate}T${value.observedTime}:00.000Z`) - (timezoneOffsetSeconds * 1000)
      : observedDate.getTime();

    const calendarTimestamp = Date.parse(`${value.observedDate}T${value.observedTime}:00.000Z`);

    if (!Number.isSafeInteger(observedAtMs) || observedAtMs < Date.UTC(2000, 0, 1)
      || !Number.isFinite(calendarTimestamp)
      || new Date(calendarTimestamp).toISOString().slice(0, 16) !== `${value.observedDate}T${value.observedTime}`
      // A local Date can silently advance a nonexistent DST wall time. Require
      // the resolved instant/offset to match the entered minute, while retaining
      // existing measurements' seconds and original fixed offset on edit.
      || Math.floor((observedAtMs + timezoneOffsetSeconds * 1000) / 60_000) * 60_000 !== calendarTimestamp
      || observedAtMs > Date.now() + (5 * 60 * 1000)) {
      this.submitError.set('Choose a valid date and time from 2000 onward, not in the future.');
      this.haptics.error();

      return;
    }

    const inputValue = Number(value.canonicalValue);

    const canonicalValue = this.selectedMetric() === HEALTH_METRIC_IDS.BodyWeight
      ? this.data.existing && inputValue === this.initialWeightDisplayValue
        ? this.data.existing.canonicalValue
        : DataWeight.fromDisplayValue(inputValue, this.weightUnits).getValue()
      : inputValue;

    if (!Number.isFinite(canonicalValue) || canonicalValue <= 0 || canonicalValue > this.maximumValue()) {
      this.submitError.set(`Enter a ${this.valueLabel().toLowerCase()} within the supported range.`);
      this.haptics.error();

      return;
    }

    const result: ManualHealthMeasurementDialogResult = {
      metricId: this.selectedMetric(),
      canonicalValue,
      observedAtMs,
      timezoneOffsetSeconds,
    };

    if (this.isBloodPressure()) {
      result.diastolicValue = Number(value.diastolicValue);

      if (value.pulseValue !== null) result.pulseValue = Number(value.pulseValue);
    }

    if (this.isVo2()) {
      const vo2Context = value.vo2Context as ManualVo2Context;
      const vo2Method = value.vo2Method as ManualVo2Method;
      result.vo2Context = vo2Context;
      result.vo2Method = vo2Method;
      this.rememberVo2Choice(VO2_CONTEXT_STORAGE_KEY, vo2Context);
      this.rememberVo2Choice(VO2_METHOD_STORAGE_KEY, vo2Method);
    }

    // This only submits the draft; the workspace owns persisted success/error feedback.
    this.haptics.selection();
    this.dialogRef.close(result);
  }

  contextLabel(context: ManualVo2Context): string {
    switch (context) {
      case 'general': return 'General';
      case 'running': return 'Running';
      case 'cycling': return 'Cycling';
    }
  }

  methodLabel(method: ManualVo2Method): string {
    switch (method) {
      case 'lab_test': return 'Lab test';
      case 'field_test': return 'Field test';
      case 'other_estimate': return 'Other estimate';
    }
  }

  private existingWeightInPounds(kilograms: number): number {
    const rounded = Number(formatCanonicalHealthMetricSportsLibValue(
      HEALTH_METRIC_IDS.BodyWeight, kilograms, this.data.unitSettings,
    )?.value);

    // Sports Lib's one-decimal display can round a valid tiny reading to zero.
    return rounded > 0 ? rounded : kilograms / DataWeight.fromDisplayValue(1, WeightUnits.Pounds).getValue();
  }

  private initialVo2Context(): ManualVo2Context {
    if (this.data.existing?.vo2Context) return this.data.existing.vo2Context;

    return readRememberedChoice(this.storage, VO2_CONTEXT_STORAGE_KEY, MANUAL_VO2_CONTEXTS) || 'general';
  }

  private initialVo2Method(): ManualVo2Method {
    if (this.data.existing?.vo2Method) return this.data.existing.vo2Method;

    return readRememberedChoice(this.storage, VO2_METHOD_STORAGE_KEY, MANUAL_VO2_METHODS) || 'lab_test';
  }

  private rememberVo2Choice(key: string, value: string): void {
    try {
      this.storage.setItem(key, value);
    } catch {
      // Storage preferences are optional; the measurement remains valid without them.
    }
  }
}

function readRememberedChoice<T extends string>(
  storage: Storage,
  key: string,
  allowed: readonly T[],
): T | null {
  try {
    const value = storage.getItem(key);

    return allowed.includes(value as T) ? value as T : null;
  } catch {
    return null;
  }
}

function measurementRangeHint(
  metricId: keyof typeof MANUAL_HEALTH_VALUE_MAXIMUMS,
  unitSettings: UserUnitSettingsInterface | null,
): string {
  const lower = formatCanonicalHealthMetricSportsLibValue(metricId, 0, unitSettings);
  const upper = formatCanonicalHealthMetricSportsLibValue(metricId, MANUAL_HEALTH_VALUE_MAXIMUMS[metricId], unitSettings);

  if (!lower || !upper) return 'Enter a positive number within the supported range.';

  if (metricId === HEALTH_METRIC_IDS.BodyWeight
    && normalizeUserUnitSettings(unitSettings).weightUnits === WeightUnits.Pounds) {
    return `Enter a number above ${lower.value} and up to about ${upper.value} ${upper.unit}.`;
  }

  return `Enter a number above ${lower.value} and up to ${[upper.value, upper.unit].filter(Boolean).join(' ')}.`;
}

function measurementDateValue(value: ManualHealthMeasurementDialogValue | undefined): string {
  if (!value) return localDateInputValue(new Date());

  return offsetDate(value).toISOString().slice(0, 10);
}

function measurementTimeValue(value: ManualHealthMeasurementDialogValue | undefined): string {
  if (!value) return localTimeInputValue(new Date());

  return offsetDate(value).toISOString().slice(11, 16);
}

function offsetDate(value: ManualHealthMeasurementDialogValue): Date {
  return new Date(value.observedAtMs + value.timezoneOffsetSeconds * 1000);
}

function localDateInputValue(value: Date): string {
  const year = value.getFullYear();
  const month = `${value.getMonth() + 1}`.padStart(2, '0');
  const day = `${value.getDate()}`.padStart(2, '0');

  return `${year}-${month}-${day}`;
}

function latestEditableCalendarDate(
  value: ManualHealthMeasurementDialogValue | undefined,
): string {
  if (!value) return localDateInputValue(new Date());

  return new Date(Date.now() + value.timezoneOffsetSeconds * 1000).toISOString().slice(0, 10);
}

function localTimeInputValue(value: Date): string {
  return `${value.getHours()}`.padStart(2, '0') + ':' + `${value.getMinutes()}`.padStart(2, '0');
}

export function isManualEntryMetric(metricId: HealthMetricId | 'sleep'): metricId is ManualHealthMetricId {
  return manualHealthEntryMetric(metricId) === metricId;
}
