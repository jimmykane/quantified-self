import { ActivityTypes } from '@sports-alliance/sports-lib';
import { describe, expect, it } from 'vitest';
import type { ScheduledWorkoutV1, TrainingPlanV1 } from '@shared/training-plans';
import { buildPlannedWorkoutCalendarOverlay } from './planned-workout-calendar.helper';
import { STANDALONE_WORKOUT_COLOR, trainingPlanAppearance } from './training-plan-appearance.helper';

const STRUCTURE = {
  version: 1 as const,
  sport: ActivityTypes.Running,
  nodes: [{
    kind: 'step' as const,
    id: 'steady',
    purpose: 'work' as const,
    ending: { kind: 'time' as const, seconds: 1800 },
    targets: [],
  }],
};

function workout(id: string, lifecycle: ScheduledWorkoutV1['lifecycle'] = 'planned'): ScheduledWorkoutV1 {
  return {
    schemaVersion: 1,
    id,
    planId: id === 'standalone' ? null : 'plan-1',
    localDate: '2026-09-02',
    lifecycle,
    title: id,
    structure: STRUCTURE,
    revision: 1,
    createdAtMs: 1,
    updatedAtMs: 1,
    ...(lifecycle === 'deleted' ? { deletedAtMs: 2 } : {}),
  };
}

const PLAN: TrainingPlanV1 = {
  schemaVersion: 1,
  id: 'plan-1',
  name: 'Autumn build',
  lifecycle: 'active',
  startLocalDate: '2026-09-01',
  endLocalDate: '2026-09-30',
  revision: 1,
  lastCheckpointRevision: 1,
  workoutCount: 2,
  createdAtMs: 1,
  updatedAtMs: 1,
};

describe('planned workout calendar overlay', () => {
  it('shows standalone rest intent without a plan, preserves workouts and ignores removed markers', () => {
    const source = workout('standalone');

    const result = buildPlannedWorkoutCalendarOverlay([source], [], null, [], true, [
      { schemaVersion: 1, localDate: source.localDate, isRestDay: true, revision: 1 },
      { schemaVersion: 1, localDate: '2026-09-03', isRestDay: false, revision: 2 },
    ]);

    expect(result[source.localDate].restDay).toEqual({ planId: null, planName: 'Calendar', color: STANDALONE_WORKOUT_COLOR });
    expect(result[source.localDate].entries.map(entry => entry.workout)).toEqual([source]);
    expect(result[source.localDate].ariaLabel).toContain('Rest day, Calendar');
    expect(result['2026-09-03']).toBeUndefined();
  });
  it('shows active-plan rest days independently of workouts and preserves standalone entries', () => {
    const active = { ...PLAN, restDays: ['2026-09-01', '2026-09-02'] };
    const overlay = buildPlannedWorkoutCalendarOverlay([workout('standalone')], [active], active.id);
    expect(overlay['2026-09-01']).toMatchObject({ entries: [], visibleEntries: [], restDay: { planId: PLAN.id, planName: PLAN.name } });
    expect(overlay['2026-09-01'].ariaLabel).toContain('Planned rest day');
    expect(overlay['2026-09-02'].entries.map(entry => entry.workout.id)).toEqual(['standalone']);
    expect(buildPlannedWorkoutCalendarOverlay([], [active], null)).toEqual({});
  });
  it('keeps observed links but labels unlinked entries unknown when completion coverage is unavailable', () => {
    const day = buildPlannedWorkoutCalendarOverlay([workout('tempo'), workout('standalone')], [PLAN], PLAN.id, ['tempo'], false)['2026-09-02'];
    expect(day.entries.find(entry => entry.workout.id === 'tempo')).toMatchObject({ completed: true });
    expect(day.entries.find(entry => entry.workout.id === 'standalone')).toMatchObject({ completed: false, completionKnown: false });
    expect(day.ariaLabel).toContain('Completion coverage unknown');
  });
  it('derives plan colors live, keeps standalone neutral, and reserves a marker for both scopes', () => {
    const entries = [workout('standalone'), { ...workout('standalone'), id: 'standalone-2' }, workout('tempo', 'skipped')];
    const colored = { ...PLAN, color: 'purple' as const };
    const day = buildPlannedWorkoutCalendarOverlay(entries, [colored])['2026-09-02'];
    expect(day.visibleEntries.map(entry => entry.workout.id)).toEqual(['standalone', 'tempo']);
    expect(day.visibleEntries.map(entry => entry.color)).toEqual([STANDALONE_WORKOUT_COLOR, trainingPlanAppearance(colored).color]);
    expect(day.overflowCount).toBe(1);
    expect(day.entries.find(entry => entry.workout.id === 'tempo')?.workout.lifecycle).toBe('skipped');
    const recolored = buildPlannedWorkoutCalendarOverlay(entries, [{ ...colored, color: 'green' }])['2026-09-02'];
    expect(recolored.visibleEntries[1].color).toBe(trainingPlanAppearance({ color: 'green' }).color);
    expect(recolored.entries.map(entry => entry.workout)).toEqual(day.entries.map(entry => entry.workout));
    const detached = buildPlannedWorkoutCalendarOverlay([{ ...workout('tempo'), planId: null }], [colored]);
    expect(detached['2026-09-02'].entries[0].color).toBe(STANDALONE_WORKOUT_COLOR);
    expect(buildPlannedWorkoutCalendarOverlay([workout('tempo')], [PLAN])['2026-09-02'].entries[0].color)
      .toBe(trainingPlanAppearance(PLAN).color);
  });

  it('groups plan and standalone workouts separately from deleted history', () => {
    const overlay = buildPlannedWorkoutCalendarOverlay([
      workout('tempo'),
      workout('standalone'),
      workout('recovery', 'skipped'),
      workout('deleted', 'deleted'),
    ], [PLAN]);

    expect(overlay['2026-09-02'].entries.map(entry => entry.workout.id))
      .toEqual(['standalone', 'tempo', 'recovery']);
    expect(overlay['2026-09-02'].entries.map(entry => entry.planName))
      .toEqual([null, 'Autumn build', 'Autumn build']);
    expect(overlay['2026-09-02']).toMatchObject({
      overflowCount: 1,
      hasSkipped: true,
      ariaLabel: '2 planned workouts, 1 skipped workout',
    });
  });

  it('keeps paused and archived plan workouts out of calendar overlays', () => {
    const pausedPlan = { ...PLAN, id: 'paused-plan', lifecycle: 'paused' as const };
    const archivedPlan = { ...PLAN, id: 'archived-plan', lifecycle: 'archived' as const };
    const pausedWorkout = { ...workout('paused-workout'), planId: pausedPlan.id };
    const archivedWorkout = { ...workout('archived-workout'), planId: archivedPlan.id };

    const overlay = buildPlannedWorkoutCalendarOverlay([
      workout('tempo'),
      workout('standalone'),
      pausedWorkout,
      archivedWorkout,
    ], [PLAN, pausedPlan, archivedPlan]);

    expect(overlay['2026-09-02'].entries.map(entry => entry.workout.id))
      .toEqual(['standalone', 'tempo']);
  });

  it('uses the authoritative active-plan state while lifecycle listeners catch up', () => {
    const stalePlan = { ...PLAN, lifecycle: 'paused' as const };

    const overlay = buildPlannedWorkoutCalendarOverlay(
      [workout('tempo'), workout('standalone')],
      [stalePlan],
      stalePlan.id,
    );

    expect(overlay['2026-09-02'].entries.map(entry => entry.workout.id))
      .toEqual(['standalone', 'tempo']);
  });

  it('projects exact completion links without changing the authored workout lifecycle', () => {
    const authored = workout('tempo');
    const day = buildPlannedWorkoutCalendarOverlay([authored], [PLAN], PLAN.id, [authored.id])['2026-09-02'];

    expect(day.entries[0]).toMatchObject({ completed: true, workout: { id: 'tempo', lifecycle: 'planned' } });
    expect(day.ariaLabel).toBe('1 completed workout, activity linked');
  });
});
