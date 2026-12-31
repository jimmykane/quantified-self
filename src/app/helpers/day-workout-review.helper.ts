import { DataDuration, type UserUnitSettingsInterface } from '@sports-alliance/sports-lib';
import type { DayWorkoutDraft, DayWorkoutLoadSource } from '@shared/day-workout';
import { formatWorkoutEndingV1, formatWorkoutStepV1 } from '@shared/planned-workout';
import { formatWorkoutPrescriptionSummaryV1 } from '@shared/planned-workout-analysis-display';
import { formatStrengthLoadKg } from '@shared/strength-workout';
import { resolveUnitAwareDisplayFromValue } from '@shared/unit-aware-display';

export function dayWorkoutReviewTiming(draft: DayWorkoutDraft, units?: UserUnitSettingsInterface | null) {
  const prescription = formatWorkoutPrescriptionSummaryV1(draft.structure, units, draft.structure.sport);
  const duration = (minutes: number) => resolveUnitAwareDisplayFromValue(DataDuration.type, minutes * 60, units)?.text ?? '';

  const estimate = draft.estimatedMinutes
    ? `AI planning estimate: ${duration(draft.estimatedMinutes.minimum)}–${duration(draft.estimatedMinutes.maximum)}` : null;

  const hasRepetitions = draft.strength?.exercises.some(exercise => exercise.sets.some(set => set.ending.kind === 'repetitions'));

  return hasRepetitions ? {
    summary: estimate ?? 'Total session duration unknown',
    timingDetails: `Timing breakdown: ${prescription}. Rep-based sets and transitions add time.`,
  } : { summary: prescription, timingDetails: estimate };
}

export function dayWorkoutReview(draft: DayWorkoutDraft, units?: UserUnitSettingsInterface | null, previousLoads: DayWorkoutLoadSource[] = []) {
  const duration = (seconds: number) => resolveUnitAwareDisplayFromValue(DataDuration.type, seconds, units)?.text ?? '';

  return {
    ...dayWorkoutReviewTiming(draft, units),
    exercises: draft.strength?.exercises.map(exercise => ({ id: exercise.id, name: exercise.name,
      previouslyPlannedOn: previousLoads.find(source => source.exerciseId === exercise.id)?.localDate ?? null,
      sets: exercise.sets.map((set, index) => `Set ${index + 1}: ${formatWorkoutEndingV1(set.ending, units, undefined, draft.structure.sport)}`
        + (set.externalLoadKg === undefined ? ' · load unspecified' : ` · ${formatStrengthLoadKg(set.externalLoadKg, units)}`)
        + (set.restAfterSeconds === undefined ? '' : ` · rest ${duration(set.restAfterSeconds)}`)),
    })) ?? [],
    intervals: draft.strength ? [] : draft.structure.nodes.map(node => ({ id: node.id,
      repeat: node.kind === 'repeat' ? `${node.count} passes` : null,
      steps: (node.kind === 'step' ? [node] : node.steps).map(step => formatWorkoutStepV1(step, units, undefined, draft.structure.sport)
        + (step.note ? ` · ${step.note}` : '')),
    })),
  };
}
