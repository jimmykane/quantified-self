import {
  DataAscent,
  DataDescent,
  DataDuration,
  DataTrainingStressScore,
  DataSwimDistance,
  DataSwimPace,
  DataPace,
  type DataInterface,
  DaysOfTheWeek,
  DistanceUnits,
  DynamicDataLoader,
  GradeAdjustedPaceUnits,
  GradeAdjustedSpeedUnits,
  PaceUnits,
  PaceUnitsToGradeAdjustedPaceUnits,
  SpeedUnits,
  SpeedUnitsToGradeAdjustedSpeedUnits,
  SwimPaceUnits,
  SwimDistanceUnits,
  type UserUnitSettingsInterface,
  VerticalSpeedUnits,
  WeightUnits,
  ElevationUnits,
} from '@sports-alliance/sports-lib/metrics';

const SECONDS_PER_DAY = 24 * 60 * 60;

interface AscentDescentDisplayOptions {
  locale?: string | null;
  compact?: boolean;
}

export interface UnitAwareStatDisplay {
  type: string;
  value: string;
  unit: string;
  text: string;
}

function getValidEnumValues<T extends Record<string, string | number>>(enumType: T): Array<T[keyof T]> {
  return Object.values(enumType).filter((value, index, values) => {
    if (typeof value === 'number') {
      return values.indexOf(value) === index;
    }

    return typeof value === 'string' && values.indexOf(value) === index;
  }) as Array<T[keyof T]>;
}

function normalizeEnumArray<T extends string>(
  value: unknown,
  validValues: readonly T[],
  fallback: readonly T[],
): T[] {
  if (!Array.isArray(value)) {
    return [...fallback];
  }

  const filteredValues = value.filter((entry): entry is T => validValues.includes(entry as T));

  return filteredValues.length > 0 ? filteredValues : [...fallback];
}

function normalizeEnumValue<T extends string | number>(
  value: unknown,
  validValues: readonly T[],
  fallback: T,
): T {
  return validValues.includes(value as T) ? value as T : fallback;
}

export function normalizeDistanceUnits(
  value: unknown,
  fallback: DistanceUnits = DistanceUnits.Kilometers,
): DistanceUnits {
  if (value === 'Metric') {
    return DistanceUnits.Kilometers;
  }

  if (value === 'Imperial') {
    return DistanceUnits.Miles;
  }

  return normalizeEnumValue(
    value,
    getValidEnumValues(DistanceUnits),
    fallback,
  );
}

function toDisplayText(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }

  return String(value);
}

export function stripTrailingDisplayUnit(displayValue: string, displayUnit: string): string {
  const value = displayValue.trim();
  const unit = displayUnit.trim();

  if (!value || !unit) {
    return value;
  }

  const lowerValue = value.toLowerCase();
  const lowerUnit = unit.toLowerCase();
  const spacedUnitSuffix = ` ${lowerUnit}`;

  if (lowerValue.endsWith(spacedUnitSuffix)) {
    return value.slice(0, value.length - spacedUnitSuffix.length).trim();
  }

  if (lowerValue.endsWith(lowerUnit)) {
    return value.slice(0, value.length - lowerUnit.length).trim();
  }

  return value;
}

function resolveGradeAdjustedSpeedUnits(speedUnits: SpeedUnits[]): GradeAdjustedSpeedUnits[] {
  return speedUnits.map((speedUnit) => {
    const mappedUnitKey = SpeedUnitsToGradeAdjustedSpeedUnits[
      speedUnit as keyof typeof SpeedUnitsToGradeAdjustedSpeedUnits
    ] as keyof typeof GradeAdjustedSpeedUnits;

    return GradeAdjustedSpeedUnits[mappedUnitKey];
  });
}

function resolveGradeAdjustedPaceUnits(paceUnits: PaceUnits[]): GradeAdjustedPaceUnits[] {
  return paceUnits.map((paceUnit) => {
    const mappedUnitKey = PaceUnitsToGradeAdjustedPaceUnits[
      paceUnit as keyof typeof PaceUnitsToGradeAdjustedPaceUnits
    ] as keyof typeof GradeAdjustedPaceUnits;

    return GradeAdjustedPaceUnits[mappedUnitKey];
  });
}

export function getDefaultUserUnitSettings(): UserUnitSettingsInterface {
  const paceUnits = [PaceUnits.MinutesPerKilometer];
  const speedUnits = [SpeedUnits.KilometersPerHour];

  return {
    speedUnits,
    gradeAdjustedSpeedUnits: resolveGradeAdjustedSpeedUnits(speedUnits),
    paceUnits,
    gradeAdjustedPaceUnits: resolveGradeAdjustedPaceUnits(paceUnits),
    swimPaceUnits: [SwimPaceUnits.MinutesPer100Meter],
    verticalSpeedUnits: [VerticalSpeedUnits.MetersPerSecond],
    distanceUnits: DistanceUnits.Kilometers,
    weightUnits: WeightUnits.Kilograms,
    elevationUnits: ElevationUnits.Meters,
    startOfTheWeek: DaysOfTheWeek.Monday,
  };
}

export function normalizeUserUnitSettings(raw: unknown): UserUnitSettingsInterface {
  const defaults = getDefaultUserUnitSettings();

  const rawSettings = (raw && typeof raw === 'object')
    ? raw as Partial<UserUnitSettingsInterface>
    : {};

  const speedUnits = normalizeEnumArray(
    rawSettings.speedUnits,
    getValidEnumValues(SpeedUnits),
    defaults.speedUnits,
  );

  const paceUnits = normalizeEnumArray(
    rawSettings.paceUnits,
    getValidEnumValues(PaceUnits),
    defaults.paceUnits,
  );

  const startOfTheWeekValues = getValidEnumValues(DaysOfTheWeek).filter((value): value is DaysOfTheWeek => (
    typeof value === 'number'
  ));

  const startOfTheWeek = startOfTheWeekValues.includes(rawSettings.startOfTheWeek as DaysOfTheWeek)
    ? rawSettings.startOfTheWeek as DaysOfTheWeek
    : defaults.startOfTheWeek;

  return {
    speedUnits,
    gradeAdjustedSpeedUnits: resolveGradeAdjustedSpeedUnits(speedUnits),
    paceUnits,
    gradeAdjustedPaceUnits: resolveGradeAdjustedPaceUnits(paceUnits),
    swimPaceUnits: normalizeEnumArray(
      rawSettings.swimPaceUnits,
      getValidEnumValues(SwimPaceUnits),
      defaults.swimPaceUnits,
    ),
    verticalSpeedUnits: normalizeEnumArray(
      rawSettings.verticalSpeedUnits,
      getValidEnumValues(VerticalSpeedUnits),
      defaults.verticalSpeedUnits,
    ),
    distanceUnits: normalizeDistanceUnits(
      rawSettings.distanceUnits,
      defaults.distanceUnits ?? DistanceUnits.Kilometers,
    ),
    weightUnits: normalizeEnumValue(
      rawSettings.weightUnits,
      getValidEnumValues(WeightUnits),
      WeightUnits.Kilograms,
    ),
    elevationUnits: normalizeEnumValue(rawSettings.elevationUnits, getValidEnumValues(ElevationUnits), ElevationUnits.Meters),
    startOfTheWeek,
  };
}

export interface ResolveUnitAwareDisplayOptions {
  preferredType?: string | null;
  stripRepeatedUnit?: boolean;
  compactAscentDescent?: boolean;
  compactDuration?: boolean;
  /** Preserve Sports Lib's fractional seconds for recorded length/split timing. */
  durationMilliseconds?: boolean;
  /** Keep the load editor's requested precision in the canonical Sports Lib formatter. */
  trainingStressScoreDecimals?: 0 | 1;
  /** Round configured CSS for display only, after conversion to the preferred swim-pace unit. */
  roundSwimPaceSeconds?: boolean;
  /** Round configured running threshold pace only, after conversion to the preferred pace unit. */
  roundPaceSeconds?: boolean;
  locale?: string | null;
}

/** Recorded swimming distance: the first swim-pace preference selects display units only. */
export function createSwimDistanceDisplayStat(
  meters: number,
  unitSettings?: UserUnitSettingsInterface | null,
  nominalDisplayMeters?: number | null,
): DataSwimDistance {
  const settings = normalizeUserUnitSettings(unitSettings);

  const units = settings.swimPaceUnits[0] === SwimPaceUnits.MinutesPer100Yard
    ? SwimDistanceUnits.Yards
    : SwimDistanceUnits.Meters;

  return units === SwimDistanceUnits.Yards && Number.isFinite(meters) && meters > 0
    && typeof nominalDisplayMeters === 'number' && Number.isFinite(nominalDisplayMeters) && nominalDisplayMeters > 0
    ? new NominalDisplaySwimDistance(meters, units, nominalDisplayMeters)
    : new DataSwimDistance(meters, units);
}

/** Only the Sports Lib display delegate sees the corroborated nominal amount. */
class NominalDisplaySwimDistance extends DataSwimDistance {
  private readonly displayStat: DataSwimDistance;

  constructor(meters: number, units: SwimDistanceUnits, nominalDisplayMeters: number) {
    super(meters, units);
    this.displayStat = new DataSwimDistance(nominalDisplayMeters, units);
  }

  override getDisplayValue(): string {
    return this.displayStat.getDisplayValue();
  }

  override getDisplayUnit(): string {
    return this.displayStat.getDisplayUnit();
  }
}

function resolveAscentDescentDisplayValue(
  stat: DataInterface,
  dataType: string,
  options?: ResolveUnitAwareDisplayOptions,
): string | number | undefined {
  if (dataType !== DataAscent.type && dataType !== DataDescent.type) {
    return undefined;
  }

  const getDisplayValue = stat.getDisplayValue as ((this: DataInterface, opts?: AscentDescentDisplayOptions) => unknown) | undefined;

  return getDisplayValue?.call(stat, {
    compact: options?.compactAscentDescent === true,
    locale: options?.locale,
  }) as string | number | undefined;
}

export function resolveUnitAwareDisplayStat(
  stat: DataInterface | void | null | undefined,
  unitSettings?: UserUnitSettingsInterface | null,
  options?: ResolveUnitAwareDisplayOptions,
): UnitAwareStatDisplay | null {
  if (!stat) {
    return null;
  }

  const normalizedUnitSettings = unitSettings ? normalizeUserUnitSettings(unitSettings) : null;

  const unitBasedStats = normalizedUnitSettings
    ? DynamicDataLoader.getUnitBasedDataFromDataInstance(stat, normalizedUnitSettings)
    : [];

  const preferredStat = options?.preferredType
    ? unitBasedStats.find((unitStat) => unitStat.getType?.() === options.preferredType)
    : undefined;

  const unitStat = preferredStat || unitBasedStats[0] || stat;
  const selectedType = unitStat?.getType?.();

  if (!selectedType) {
    return null;
  }

  const roundPace = options?.roundSwimPaceSeconds === true && unitStat instanceof DataSwimPace
    || options?.roundPaceSeconds === true && unitStat instanceof DataPace;

  const selectedStat = roundPace && Number.isFinite(unitStat.getValue())
    ? DynamicDataLoader.getDataInstanceFromDataType(selectedType, Math.round(unitStat.getValue())) : unitStat;

  const rawValue = typeof selectedStat.getValue === 'function' ? Number(selectedStat.getValue()) : null;
  const isDuration = selectedStat instanceof DataDuration;
  const ascentDescentDisplayValue = resolveAscentDescentDisplayValue(selectedStat, selectedType, options);

  const displayValueRaw = isDuration
    ? options?.durationMilliseconds === true
      ? selectedStat.getDisplayValue(false, true, true)
      : rawValue !== null && Number.isFinite(rawValue) && rawValue >= SECONDS_PER_DAY
      ? selectedStat.getDisplayValue(true, false)
      : options?.compactDuration === true
        ? selectedStat.getDisplayValue(false, false)
        : selectedStat.getDisplayValue()
    : selectedStat instanceof DataTrainingStressScore && options?.trainingStressScoreDecimals !== undefined
      ? selectedStat.getDisplayValue(options.trainingStressScoreDecimals)
      : ascentDescentDisplayValue ?? selectedStat.getDisplayValue?.();

  const displayUnitRaw = selectedStat.getDisplayUnit?.();
  const displayUnit = toDisplayText(displayUnitRaw).trim();

  const displayValue = options?.stripRepeatedUnit === true
    ? stripTrailingDisplayUnit(toDisplayText(displayValueRaw), displayUnit)
    : toDisplayText(displayValueRaw).trim();

  const text = displayUnit ? `${displayValue} ${displayUnit}`.trim() : displayValue;

  return {
    type: selectedType,
    value: displayValue,
    unit: displayUnit,
    text,
  };
}

export function resolveUnitAwareDisplayFromValue(
  dataType: string | undefined,
  value: unknown,
  unitSettings?: UserUnitSettingsInterface | null,
  options?: ResolveUnitAwareDisplayOptions,
): UnitAwareStatDisplay | null {
  if (!dataType) {
    return null;
  }

  const numericValue = typeof value === 'number' ? value : Number(value);

  if (!Number.isFinite(numericValue)) {
    return null;
  }

  try {
    const stat = DynamicDataLoader.getDataInstanceFromDataType(dataType, numericValue);

    return resolveUnitAwareDisplayStat(stat, unitSettings, options);
  } catch {
    return null;
  }
}

export function formatUnitAwareDataValue(
  dataType: string | undefined,
  value: unknown,
  unitSettings?: UserUnitSettingsInterface | null,
  options?: ResolveUnitAwareDisplayOptions,
): string | null {
  return resolveUnitAwareDisplayFromValue(dataType, value, unitSettings, options)?.text ?? null;
}
