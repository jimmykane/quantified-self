import type { DayWorkoutControls, DayWorkoutDraft, DayWorkoutLoadSource } from '../../../shared/day-workout';
import type { DayWorkoutValidationDiagnostic } from './day-workout-diagnostics';
import { parseWorkoutStructureV1, hasGarminPowerZoneTargetV1, type WorkoutTargetV1 } from '../../../shared/planned-workout';
import { analyzeWorkoutStructureV1 } from '../../../shared/planned-workout-analysis';
import { isStrengthWorkoutSportV1, parseStrengthWorkoutDraftV1, projectStrengthWorkoutToV1,
  type StrengthExerciseV1, type StrengthWorkoutDraftV1 } from '../../../shared/strength-workout';

// Only server-authored messages belong here; safe to use for model corrections and diagnostics.
export class DayWorkoutSuggestionValidationError extends Error {
  constructor(message: string, readonly diagnostics: DayWorkoutValidationDiagnostic[] = []) { super(message); this.name = 'DayWorkoutSuggestionValidationError'; }
}

export interface PreviousStrengthPrescription { localDate: string; strength: StrengthWorkoutDraftV1 }

export interface ValidatedDaySuggestion {
  kind: 'workout' | 'rest'; rationale: string; draft: DayWorkoutDraft | null; previousLoads: DayWorkoutLoadSource[];
}

export function normalizedExerciseName(name: string): string {
  // Equipment words remain significant: barbell and dumbbell prescriptions never match.
  return name.normalize('NFKC').trim().toLowerCase().replace(/[-_\s]+/g, ' ');
}

function prescription(exercise: StrengthExerciseV1): string {
  return JSON.stringify(exercise.sets.map(set => ({ ending: set.ending, rest: set.restAfterSeconds ?? null })));
}

export function reusePlannedLoads(draft: StrengthWorkoutDraftV1, history: readonly PreviousStrengthPrescription[], allowExternalLoads = true): DayWorkoutLoadSource[] {
  const sources: DayWorkoutLoadSource[] = [];

  for (const exercise of draft.exercises) {
    for (const set of exercise.sets) delete set.externalLoadKg;
    const key = normalizedExerciseName(exercise.name);

    const matches = history.flatMap(previous => previous.strength.exercises
      .filter(item => normalizedExerciseName(item.name) === key && prescription(item) === prescription(exercise))
      .map(item => ({ localDate: previous.localDate, exercise: item })))
      .sort((a, b) => b.localDate.localeCompare(a.localDate));

    if (!matches.length || matches.filter(item => item.localDate === matches[0].localDate).length !== 1) continue;
    const match = matches[0];
    let used = false;
    exercise.sets.forEach((set, index) => {
      const load = match.exercise.sets[index].externalLoadKg;

      if (load !== undefined && (allowExternalLoads || load === 0)) { set.externalLoadKg = load; used = true; }
    });

    if (used) sources.push({ exerciseId: exercise.id, localDate: match.localDate });
  }

  return sources;
}

export function validateDayWorkoutSuggestion(value: unknown, controls: DayWorkoutControls,
  history: readonly PreviousStrengthPrescription[] = [], references: readonly WorkoutTargetV1[] = []): ValidatedDaySuggestion {
  if (!value || typeof value !== 'object' || Array.isArray(value) || JSON.stringify(value).length > 64_000) throw new DayWorkoutSuggestionValidationError('Invalid suggestion.');
  const row = value as Record<string, unknown>;

  if (Object.keys(row).some(key => !['kind', 'rationale', 'title', 'structure', 'strength', 'estimatedMinutes'].includes(key))
    || typeof row.rationale !== 'string' || !row.rationale.trim() || row.rationale.length > 1200) throw new DayWorkoutSuggestionValidationError('Invalid explanation.');

  if (row.kind === 'rest') {
    if (Object.keys(row).some(key => !['kind', 'rationale'].includes(key))) throw new DayWorkoutSuggestionValidationError('Rest cannot include a workout.');

    return { kind: 'rest', rationale: row.rationale.trim(), draft: null, previousLoads: [] };
  }

  if (row.kind !== 'workout' || typeof row.title !== 'string' || !row.title.trim() || row.title.length > 120) throw new DayWorkoutSuggestionValidationError('Invalid workout title.');
  let strength: StrengthWorkoutDraftV1 | undefined;
  let previousLoads: DayWorkoutLoadSource[] = [];

  if (isStrengthWorkoutSportV1(controls.sport)) {
    if (row.structure !== undefined) throw new DayWorkoutSuggestionValidationError('Supply the full strength prescription only; its structure is derived.');
    strength = parseStrengthWorkoutDraftV1(row.strength);
    previousLoads = reusePlannedLoads(strength, controls.trainingContext && controls.usePreviousWeights ? history : [],
      controls.equipment.some(equipment => equipment !== 'bodyweight'));
  } else if (row.strength !== undefined || row.estimatedMinutes !== undefined) throw new DayWorkoutSuggestionValidationError('Strength fields require a strength sport.');

  const structure = strength ? projectStrengthWorkoutToV1({ ...strength, workoutId: 'draft', revision: 1 }, controls.sport)
    : parseWorkoutStructureV1(row.structure);

  if (structure.sport !== controls.sport) throw new DayWorkoutSuggestionValidationError('The requested sport must be preserved.');

  if (!strength) {
    for (const node of structure.nodes) {
      if (controls.structure === 'simple' && node.kind === 'repeat') throw new DayWorkoutSuggestionValidationError('Use a simple session without repeats.');

      for (const step of node.kind === 'step' ? [node] : node.steps) {
        if ('allowEarlyLap' in step.ending) throw new DayWorkoutSuggestionValidationError('Generation does not enable or author early Lap settings.');

        if (!['time', 'distance', 'manual'].includes(step.ending.kind)) throw new DayWorkoutSuggestionValidationError('Use editor-supported endings.');

        if ((controls.timing === 'strict' || controls.durationMode === 'auto') && step.ending.kind !== 'time') throw new DayWorkoutSuggestionValidationError('Strict timing and Auto duration require timed endurance steps throughout.');

        for (const target of step.targets) {
          if (target.kind === 'power' && target.garminPowerAveragingSeconds !== undefined) {
            throw new DayWorkoutSuggestionValidationError('Generation must leave power averaging to the explicit controls.');
          }

          if (controls.target === 'garmin-power-zone') {
            if (target.mode !== 'garmin-zone' || step.targets.indexOf(target) !== 0) {
              throw new DayWorkoutSuggestionValidationError('Use one primary Garmin power zone without a watt reference.');
            }

            continue;
          }

          if (target.mode === 'garmin-zone') throw new DayWorkoutSuggestionValidationError('Garmin power zones require the explicit target preference.');

          if (controls.target === 'none' || (controls.target !== 'auto' && controls.target !== target.kind)) throw new DayWorkoutSuggestionValidationError('Respect the selected target preference.');

          if (target.mode !== 'relative' || !references.some(ref => ref.mode === 'relative' && ref.kind === target.kind
            && JSON.stringify(ref.reference) === JSON.stringify(target.reference))) throw new DayWorkoutSuggestionValidationError('A target requires an available explicit athlete reference; otherwise use effort notes.');
        }
      }
    }
  }

  if (!strength && controls.target === 'heart-rate' && references.some(target => target.kind === 'heart-rate' && target.mode === 'relative')
    && !structure.nodes.some(node => (node.kind === 'step' ? [node] : node.steps)
      .some(step => step.targets.some(target => target.kind === 'heart-rate')))) {
    throw new DayWorkoutSuggestionValidationError('Include a heart-rate target using the supplied reference on at least one workout step.');
  }

  if (!strength && controls.target === 'garmin-power-zone' && !hasGarminPowerZoneTargetV1(structure)) {
    throw new DayWorkoutSuggestionValidationError('Include a Garmin power zone target in the requested workout.');
  }

  // The server applies the athlete's execution choice after validating the model's prescription.
  // No target is invented, and default/legacy requests remain byte-for-byte unchanged.
  if (!strength && controls.garminPowerAveragingSeconds !== undefined) {
    for (const node of structure.nodes) for (const step of node.kind === 'step' ? [node] : node.steps) {
      for (const target of step.targets) if (target.kind === 'power') target.garminPowerAveragingSeconds = controls.garminPowerAveragingSeconds;
    }
  }

  const analysis = analyzeWorkoutStructureV1(structure);
  const exactSeconds = analysis.summary.duration.completeExactSeconds;

  if (controls.timing === 'strict') {
    if (controls.minutes === undefined || exactSeconds === null) {
      throw new DayWorkoutSuggestionValidationError('Strict timing requires the full prescription to have a known timed duration.');
    }

    const maximumSeconds = controls.minutes * 60;

    if (exactSeconds > maximumSeconds) {
      throw new DayWorkoutSuggestionValidationError(
        `The full prescription exceeds the strict time budget. Its total was ${exactSeconds} seconds with repeats expanded. Use at most ${maximumSeconds} seconds including every warm-up, recovery and cooldown.`);
    }
  }

  if (controls.durationMode === 'auto' && ((!strength && exactSeconds === null)
    || exactSeconds !== null && (exactSeconds < 300 || exactSeconds > 14400))) {
    throw new DayWorkoutSuggestionValidationError('Auto duration requires a full timed workout between 5 and 240 minutes.');
  }

  let estimatedMinutes: DayWorkoutDraft['estimatedMinutes'];

  if (row.estimatedMinutes !== undefined) {
    const range = row.estimatedMinutes as Record<string, unknown>;

    if (!range || typeof range !== 'object' || Array.isArray(range) || Object.keys(range).some(key => !['minimum', 'maximum'].includes(key))
      || typeof range.minimum !== 'number' || typeof range.maximum !== 'number' || !Number.isFinite(range.minimum)
      || !Number.isFinite(range.maximum) || range.minimum < 1 || range.maximum < range.minimum || range.maximum > 480) throw new DayWorkoutSuggestionValidationError('Invalid planning time range.');
    estimatedMinutes = { minimum: range.minimum, maximum: range.maximum };
  }

  if (controls.durationMode === 'auto' && strength && (!estimatedMinutes || estimatedMinutes.minimum < 5 || estimatedMinutes.maximum > 240
    || analysis.summary.duration.exactSubtotalSeconds > estimatedMinutes.minimum * 60)) {
    throw new DayWorkoutSuggestionValidationError('Auto strength requires a planning estimate between 5 and 240 minutes with a lower bound covering all timed work and rests.');
  }

  return { kind: 'workout', rationale: row.rationale.trim(), previousLoads,
    draft: { title: row.title.trim(), structure, ...(strength ? { strength } : {}), ...(estimatedMinutes ? { estimatedMinutes } : {}) } };
}
