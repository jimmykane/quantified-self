import { z } from 'zod';
import { WORKOUT_PRESCRIPTION_ANALYSIS_SCHEMA } from './workout-prescription-analysis.schemas';
import { ActivityTypesHelper } from '@sports-alliance/sports-lib';
import { RefinedTrainingActivityTypes } from '../../../shared/activity-type-compatibility';
import {
  WORKOUT_STEP_PURPOSES,
  WORKOUT_STRUCTURE_MAX_NODES,
  WORKOUT_STRUCTURE_MAX_REPEAT_COUNT,
  WORKOUT_STRUCTURE_MAX_TARGETS_PER_STEP,
  WORKOUT_STRUCTURE_VERSION,
  WORKOUT_POOL_LENGTH_MIN_METERS,
  WORKOUT_POOL_LENGTH_MAX_METERS,
  parseWorkoutStructureV1,
  type WorkoutEndingKindV1,
  type WorkoutEndingV1,
  type WorkoutNodeV1,
  type WorkoutSpeedPresentationV1,
  type WorkoutStepPurposeV1,
  type WorkoutStructureV1,
  type WorkoutTargetModeV1,
  type WorkoutTargetV1,
} from '../../../shared/planned-workout';
import { normalizeTrainingLocalDate, TRAINING_PLAN_COLORS, TRAINING_PLAN_MAX_PHASES, parseTrainingPlanPhasesV1, parseTrainingPlanPhaseReviewV1,
  TRAINING_PLAN_MAX_DAYS, parseTrainingPlanRestDays, parseTrainingPlanRestDayReview } from '../../../shared/training-plans';
import { TRAINING_SYNC_OUTCOMES } from '../../../shared/training-delivery-summary';
import { PLANNED_WORKOUT_PROVIDER_IDS } from '../../../shared/planned-workout-providers';
import { STRENGTH_WORKOUT_VERSION, parseStrengthWorkoutDraftV1 } from '../../../shared/strength-workout';
import { validateTrainingRestDayRange } from '../../../shared/training-rest-days';

export const TRAINING_PLANS_SCOPE = 'training-plans:read';
export const TRAINING_PLANS_WRITE_SCOPE = 'training-plans:write';
export const TRAINING_DELIVERY_WRITE_SCOPE = 'training-delivery:write';

export const TRAINING_READ_EXTENSION_TOOLS = ['get_training_calendar_rest_days', 'get_training_plan_rest_days', 'get_training_plan_phases', 'query_planned_workouts_by_date',
  'get_planned_workout_completions', 'assess_planned_workout_compatibility', 'get_strength_workout_details',
  'get_planned_workout_v2', 'get_planned_workout_v3', 'get_planned_workout_v4', 'list_saved_workouts', 'get_saved_workout', 'get_saved_workout_v2', 'get_saved_workout_v3', 'get_workout_prescription_analysis'] as const;

export const TRAINING_READ_TOOLS = ['list_training_plans', 'get_training_plan', 'query_planned_workouts',
  'get_planned_workout', 'get_training_sync_status', 'get_planned_workout_completion',
  ...TRAINING_READ_EXTENSION_TOOLS] as const;

export type TrainingReadTool = typeof TRAINING_READ_TOOLS[number];

export const TRAINING_PREVIEW_TOOLS = ['preview_training_calendar_rest_day', 'preview_training_rest_days', 'preview_training_plan_phases', 'preview_create_planned_workout', 'preview_training_changes',
  'preview_strength_workout_change', 'preview_planned_workout_v2_change', 'preview_planned_workout_v3_change', 'preview_planned_workout_v4_change', 'preview_planned_workout_v3_changes', 'preview_planned_workout_v4_changes', 'preview_saved_workout_change', 'preview_saved_workout_v2_change', 'preview_saved_workout_v3_change',
  'preview_training_deletion', 'preview_garmin_workout_replacement'] as const;

export const TRAINING_WRITE_TOOLS = [...TRAINING_PREVIEW_TOOLS, 'apply_training_changes', 'apply_saved_workout_change'] as const;

export const TRAINING_WRITE_EXTENSION_TOOLS = ['preview_training_calendar_rest_day', 'preview_training_rest_days', 'preview_training_plan_phases', 'preview_strength_workout_change', 'preview_planned_workout_v2_change', 'preview_planned_workout_v3_change', 'preview_planned_workout_v4_change', 'preview_planned_workout_v3_changes', 'preview_planned_workout_v4_changes',
  'preview_saved_workout_change', 'preview_saved_workout_v2_change', 'preview_saved_workout_v3_change', 'apply_saved_workout_change', 'preview_training_deletion', 'preview_garmin_workout_replacement'] as const;

export type TrainingWriteTool = typeof TRAINING_WRITE_TOOLS[number];

export const trainingDate = z.string().length(10).refine(value => {
  try { return normalizeTrainingLocalDate(value) === value; } catch { return false; }
}).meta({ format: 'date' });

const ref = z.string().min(1).max(2048);
const count = z.number().int().nonnegative().safe();
const positive = z.number().positive();
const nodeId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);

export const TRAINING_REST_DAYS_SCHEMA = z.array(trainingDate).max(TRAINING_PLAN_MAX_DAYS).superRefine((value, context) => {
  try { parseTrainingPlanRestDays(value); } catch { context.addIssue({ code: 'custom', message: 'Rest dates must be unique valid calendar dates.' }); }
});

export const TRAINING_REST_DAYS_CHANGE_SCHEMA = z.strictObject({ kind: z.literal('set-plan-rest-days'),
  plan: z.strictObject({ ref }), expectedPlanRevision: count.positive(), restDays: TRAINING_REST_DAYS_SCHEMA });

const restDayReview = z.strictObject({ planName: z.string().min(1).max(120), startDate: trainingDate, endDate: trainingDate,
  before: TRAINING_REST_DAYS_SCHEMA, after: TRAINING_REST_DAYS_SCHEMA }).superRefine((value, context) => {
    try { parseTrainingPlanRestDayReview(value); } catch { context.addIssue({ code: 'custom', message: 'Invalid rest-day review.' }); }
  });

export const TRAINING_PLAN_PHASES_SCHEMA = z.strictObject({ version: z.literal(1), items: z.array(z.strictObject({
  id: nodeId, name: z.string().trim().min(1).max(80), startLocalDate: trainingDate, endLocalDate: trainingDate,
  description: z.string().trim().min(1).max(1000).optional(), color: z.enum(TRAINING_PLAN_COLORS).optional(),
})).max(TRAINING_PLAN_MAX_PHASES) }).superRefine((value, context) => {
  try { parseTrainingPlanPhasesV1(value); } catch { context.addIssue({ code: 'custom', message: 'Invalid phase dates, overlap, IDs, text or byte limit.' }); }
});

export const TRAINING_PLAN_PHASE_CHANGE_SCHEMA = z.strictObject({ kind: z.literal('set-plan-phases'),
  plan: z.strictObject({ ref }), expectedPlanRevision: count.positive(), phases: TRAINING_PLAN_PHASES_SCHEMA,
  startDate: trainingDate, endDate: trainingDate, confirmPlanRangeExtension: z.boolean() });

const phaseReview = z.strictObject({ planName: z.string().min(1).max(120), previousStartDate: trainingDate,
  previousEndDate: trainingDate, startDate: trainingDate, endDate: trainingDate,
  before: TRAINING_PLAN_PHASES_SCHEMA, after: TRAINING_PLAN_PHASES_SCHEMA }).superRefine((value, context) => {
  try { parseTrainingPlanPhaseReviewV1(value); } catch { context.addIssue({ code: 'custom', message: 'Invalid phase review.' }); }
});

const lifecycle = z.enum(['active', 'paused', 'archived']);
const pagination = { limit: z.number().int().min(1).max(100).default(25), cursor: z.string().min(1).max(8192).optional() };

const workoutQuery = { startDate: trainingDate, endDate: trainingDate,
  scope: z.enum(['calendar', 'standalone', 'plan', 'all']).default('calendar'), planRef: ref.optional(), ...pagination };

const workoutRefs = z.array(ref).min(1).max(25)
  .refine(values => new Set(values).size === values.length, 'Workout references must be unique.');

const selectedProviders = z.array(z.enum(PLANNED_WORKOUT_PROVIDER_IDS)).min(1).max(PLANNED_WORKOUT_PROVIDER_IDS.length)
  .refine(values => new Set(values).size === values.length, 'Providers must be unique.');

export const TRAINING_READ_INPUTS = {
  list_training_plans: z.strictObject({ search: z.string().max(120).optional(), lifecycle: lifecycle.optional(), ...pagination }),
  get_training_plan: z.strictObject({ planRef: ref }),
  get_training_plan_rest_days: z.strictObject({ planRef: ref }),
  get_training_calendar_rest_days: z.strictObject({ startDate: trainingDate, endDate: trainingDate }).superRefine((value, context) => {
    try { validateTrainingRestDayRange(value.startDate, value.endDate); }
    catch { context.addIssue({ code: 'custom', message: 'Choose at most 366 calendar dates.' }); }
  }),
  get_training_plan_phases: z.strictObject({ planRef: ref }),
  query_planned_workouts: z.strictObject(workoutQuery),
  query_planned_workouts_by_date: z.strictObject(workoutQuery),
  get_planned_workout: z.strictObject({ workoutRef: ref }),
  get_planned_workout_v2: z.strictObject({ workoutRef: ref }),
  get_planned_workout_v3: z.strictObject({ workoutRef: ref }),
  get_planned_workout_v4: z.strictObject({ workoutRef: ref }),
  get_strength_workout_details: z.strictObject({ workoutRef: ref }),
  get_training_sync_status: z.strictObject({ scope: z.enum(['plan', 'workout']), reference: ref }),
  get_planned_workout_completion: z.strictObject({ workoutRef: ref }),
  get_planned_workout_completions: z.strictObject({ workoutRefs }),
  assess_planned_workout_compatibility: z.strictObject({ workoutRef: ref, providers: selectedProviders.optional() }),
  list_saved_workouts: z.strictObject({ search: z.string().max(120).optional(),
    status: z.enum(['active', 'archived']).optional(), limit: z.number().int().min(1).max(25).default(25),
    cursor: z.string().min(1).max(8192).optional() }),
  get_saved_workout: z.strictObject({ savedWorkoutRef: ref }),
  get_saved_workout_v2: z.strictObject({ savedWorkoutRef: ref }),
  get_saved_workout_v3: z.strictObject({ savedWorkoutRef: ref }),
  get_workout_prescription_analysis: z.strictObject({ source: z.enum(['scheduled', 'saved']), reference: ref }),
};

type WorkoutTargetVariantKey<T extends WorkoutTargetV1 = WorkoutTargetV1> = T extends WorkoutTargetV1
  ? `${T['kind']}:${T['mode']}`
  : never;

type RelativeWorkoutTargetV1 = Extract<WorkoutTargetV1, { mode: 'relative' }>;

type WorkoutTargetReferenceKey<T extends RelativeWorkoutTargetV1 = RelativeWorkoutTargetV1> =
  T extends RelativeWorkoutTargetV1
    ? T['reference'] extends { kind: infer ReferenceKind extends string }
      ? `${T['kind']}:${ReferenceKind}`
      : never
    : never;

/**
 * Compile-time review gate for every shared recipe discriminant that MCP mirrors manually.
 * Adding a shared variant fails the Functions build until the public schema and fixtures are
 * deliberately extended; this map must never be used to expose stored fields automatically.
 */
export const MCP_WORKOUT_RECIPE_VARIANT_COVERAGE = {
  version: 1 satisfies typeof WORKOUT_STRUCTURE_VERSION,
  nodes: {
    step: true,
    repeat: true,
  } satisfies Record<WorkoutNodeV1['kind'], true>,
  stepPurposes: {
    warmup: true,
    work: true,
    recovery: true,
    cooldown: true,
    rest: true,
    other: true,
  } satisfies Record<WorkoutStepPurposeV1, true>,
  endings: {
    time: true,
    distance: true,
    kilojoules: true,
    repetitions: true,
    manual: true,
  } satisfies Record<WorkoutEndingKindV1, true>,
  endingFields: {
    time: { kind: true, seconds: true, allowEarlyLap: true },
    distance: { kind: true, meters: true, allowEarlyLap: true },
    kilojoules: { kind: true, kilojoules: true },
    repetitions: { kind: true, repetitions: true },
    manual: { kind: true },
  } satisfies { [K in WorkoutEndingV1['kind']]: Record<keyof Extract<WorkoutEndingV1, { kind: K }>, true> },
  targetModes: {
    absolute: true,
    relative: true,
    'garmin-zone': true,
  } satisfies Record<WorkoutTargetModeV1, true>,
  targetVariants: {
    'heart-rate:absolute': true,
    'heart-rate:relative': true,
    'power:absolute': true,
    'power:relative': true,
    'power:garmin-zone': true,
    'speed:absolute': true,
    'speed:relative': true,
    'cadence:absolute': true,
    'cadence:relative': true,
  } satisfies Record<WorkoutTargetVariantKey, true>,
  targetReferences: {
    'heart-rate:max-heart-rate': true,
    'heart-rate:threshold-heart-rate': true,
    'power:functional-threshold-power': true,
    'power:critical-power': true,
    'speed:threshold-speed': true,
    'cadence:preferred-cadence': true,
  } satisfies Record<WorkoutTargetReferenceKey, true>,
  speedPresentations: {
    pace: true,
    speed: true,
  } satisfies Record<WorkoutSpeedPresentationV1, true>,
  // Keep this explicit review gate even though the registered v1 schema cannot be widened.
  additiveStructureFields: {
    poolLength: true,
  } satisfies Record<Exclude<keyof WorkoutStructureV1, 'version' | 'sport' | 'nodes'>, true>,
} as const;

const ending = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('time'), seconds: positive }),
  z.strictObject({ kind: z.literal('distance'), meters: positive }),
  z.strictObject({ kind: z.literal('kilojoules'), kilojoules: positive }),
  z.strictObject({ kind: z.literal('repetitions'), repetitions: positive.int() }),
  z.strictObject({ kind: z.literal('manual') }),
]);

const percent = { mode: z.literal('relative'), minimumPercent: z.number().nonnegative(), maximumPercent: z.number().nonnegative() };
const presentation = z.enum(['pace', 'speed']);

const target = z.union([
  z.strictObject({ kind: z.literal('heart-rate'), mode: z.literal('absolute'), minimumBpm: z.number().nonnegative(), maximumBpm: z.number().nonnegative() }),
  z.strictObject({ kind: z.literal('heart-rate'), ...percent, reference: z.strictObject({
    kind: z.enum(['max-heart-rate', 'threshold-heart-rate']), bpm: positive }) }),
  z.strictObject({ kind: z.literal('power'), mode: z.literal('absolute'), minimumWatts: z.number().nonnegative(), maximumWatts: z.number().nonnegative() }),
  z.strictObject({ kind: z.literal('power'), ...percent, reference: z.strictObject({
    kind: z.enum(['functional-threshold-power', 'critical-power']), watts: positive }) }),
  z.strictObject({ kind: z.literal('speed'), mode: z.literal('absolute'), presentation, minimumMetersPerSecond: z.number().nonnegative(), maximumMetersPerSecond: z.number().nonnegative() }),
  z.strictObject({ kind: z.literal('speed'), ...percent, presentation, reference: z.strictObject({
    kind: z.literal('threshold-speed'), metersPerSecond: positive }) }),
  z.strictObject({ kind: z.literal('cadence'), mode: z.literal('absolute'), minimumRpm: z.number().nonnegative(), maximumRpm: z.number().nonnegative() }),
  z.strictObject({ kind: z.literal('cadence'), ...percent, reference: z.strictObject({ kind: z.literal('preferred-cadence'), rpm: positive }) }),
]);

const step = z.strictObject({ kind: z.literal('step'), id: nodeId, purpose: z.enum(WORKOUT_STEP_PURPOSES),
  ending, targets: z.array(target).max(WORKOUT_STRUCTURE_MAX_TARGETS_PER_STEP), note: z.string().max(500).optional() });

/** Explicit public contract. New stored fields must never appear here implicitly. */
// These tools are additive pending contracts. Keep every published canonical
// value and the explicitly approved bridge names; never accept arbitrary labels.
// Recorded-only analysis approvals must not widen this pending recipe contract.
// The catalog's unknown placeholder is already rejected by recipe validation.
const recipeSport = z.enum([...new Set([
  ...ActivityTypesHelper.getActivityTypesAsUniqueArray(),
  ...Object.values(RefinedTrainingActivityTypes),
])].filter(sport => sport !== 'Unknown Sport'));

const recipeFields = { version: z.literal(WORKOUT_STRUCTURE_VERSION), sport: recipeSport,
  nodes: z.array(z.union([step, z.strictObject({ kind: z.literal('repeat'), id: nodeId,
    count: z.number().int().min(1).max(WORKOUT_STRUCTURE_MAX_REPEAT_COUNT),
    steps: z.array(step).min(1).max(WORKOUT_STRUCTURE_MAX_NODES) })])).min(1).max(WORKOUT_STRUCTURE_MAX_NODES),
};

export const TRAINING_RECIPE_SCHEMA = z.strictObject(recipeFields)
  .refine(value => {
    try {
      parseWorkoutStructureV1(value);

      return true;
    } catch {
      return false;
    }
  });

/** Additive wire v2: the stored workout structure remains canonical WorkoutStructureV1. */
export const TRAINING_RECIPE_WITH_POOL_SCHEMA = z.strictObject({ ...recipeFields,
  poolLength: z.strictObject({ meters: z.number().finite().min(WORKOUT_POOL_LENGTH_MIN_METERS)
    .max(WORKOUT_POOL_LENGTH_MAX_METERS), presentation: z.enum(['meters', 'yards']) }).optional(),
}).refine(value => {
  try {
    parseWorkoutStructureV1(value);

    return true;
  } catch {
    return false;
  }
});

const earlyLapEnding = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('time'), seconds: positive, allowEarlyLap: z.boolean().optional() }),
  z.strictObject({ kind: z.literal('distance'), meters: positive, allowEarlyLap: z.boolean().optional() }),
  ...ending.options.slice(2),
]);

const earlyLapStep = step.extend({ ending: earlyLapEnding });

/** Deliberately additive: older advertised recipe shapes remain unchanged. */
export const TRAINING_RECIPE_WITH_EARLY_LAP_SCHEMA = z.strictObject({ ...TRAINING_RECIPE_WITH_POOL_SCHEMA.shape,
  nodes: z.array(z.union([earlyLapStep, z.strictObject({ kind: z.literal('repeat'), id: nodeId,
    count: z.number().int().min(1).max(WORKOUT_STRUCTURE_MAX_REPEAT_COUNT),
    steps: z.array(earlyLapStep).min(1).max(WORKOUT_STRUCTURE_MAX_NODES) })])).min(1).max(WORKOUT_STRUCTURE_MAX_NODES),
}).refine(value => {
  try {
    parseWorkoutStructureV1(value);

    return true;
  } catch {
    return false;
  }
});

/** Pending wire v4: explicit Garmin zone identity and optional execution averaging. Legacy schemas stay frozen. */
const garminAveraging = { garminPowerAveragingSeconds: z.union([z.literal(3), z.literal(10), z.literal(30)]).optional() };

export const TRAINING_GARMIN_POWER_ZONE_TARGET_SCHEMA = z.strictObject({ kind: z.literal('power'), mode: z.literal('garmin-zone'),
  zone: z.number().int().min(1).max(7), ...garminAveraging });

const garminZoneStep = earlyLapStep.extend({ targets: z.array(z.union([target.options[0], target.options[1], target.options[2].extend(garminAveraging),
  target.options[3].extend(garminAveraging), ...target.options.slice(4), TRAINING_GARMIN_POWER_ZONE_TARGET_SCHEMA]))
  .max(WORKOUT_STRUCTURE_MAX_TARGETS_PER_STEP) });

export const TRAINING_RECIPE_WITH_GARMIN_ZONES_SCHEMA = z.strictObject({ ...TRAINING_RECIPE_WITH_POOL_SCHEMA.shape,
  nodes: z.array(z.union([garminZoneStep, z.strictObject({ kind: z.literal('repeat'), id: nodeId,
    count: z.number().int().min(1).max(WORKOUT_STRUCTURE_MAX_REPEAT_COUNT),
    steps: z.array(garminZoneStep).min(1).max(WORKOUT_STRUCTURE_MAX_NODES) })])).min(1).max(WORKOUT_STRUCTURE_MAX_NODES),
}).refine(value => {
  try {
    parseWorkoutStructureV1(value);

    return true;
  } catch {
    return false;
  }
});

const plan = z.strictObject({ planRef: ref, name: z.string().min(1).max(120), lifecycle,
  startDate: trainingDate, endDate: trainingDate, revision: count, currentWorkoutCount: count.max(400),
  color: z.string().max(32).nullable(), createdAtMs: count, updatedAtMs: count });

const workout = z.strictObject({ workoutRef: ref, planRef: ref.nullable(), title: z.string().min(1).max(120),
  localDate: trainingDate, lifecycle: z.enum(['planned', 'skipped']), revision: count, createdAtMs: count, updatedAtMs: count });

const envelope = { scheduleRevision: count, scanComplete: z.boolean(), recordsScanned: count.max(1000),
  nextCursor: z.string().max(8192).nullable(), limitsReached: z.array(z.enum(['limit', 'scan', 'bytes'])).max(3) };

const completion = z.strictObject({
  workoutRef: ref,
  state: z.enum(['linked', 'unlinked']),
  provider: z.enum(PLANNED_WORKOUT_PROVIDER_IDS).nullable(),
  matchMethod: z.enum(['provider_marker', 'manual_confirmation']).nullable(),
  timing: z.enum(['on_date', 'early', 'late', 'unknown']).nullable(),
  scheduledDate: trainingDate,
  workoutRevision: count,
  linkedWorkoutRevision: count.nullable(),
  workoutChangedSinceCompletion: z.boolean(),
  activityStartAtMs: count.nullable(),
  linkedAtMs: count.nullable(),
  activityRef: ref.nullable(),
});

const compatibilityIssueCode = z.enum([
  'provider_contract_unavailable', 'unsupported_sport', 'sport_profile_degraded', 'unsupported_ending',
  'unsupported_target', 'purpose_degraded', 'multiple_targets_degraded', 'relative_target_degraded',
  'relative_reference_conflict', 'relative_target_device_support_limited', 'scheduling_duration_unavailable',
  'strength_guide_degraded',
]);

const strengthSet = z.strictObject({ id: nodeId,
  ending: z.union([z.strictObject({ kind: z.literal('repetitions'), repetitions: positive.int() }),
    z.strictObject({ kind: z.literal('time'), seconds: positive.int() })]),
  externalLoadKg: z.number().nonnegative().finite().optional(), restAfterSeconds: positive.int().optional() });

export const TRAINING_STRENGTH_DETAILS_SCHEMA = z.strictObject({ version: z.literal(STRENGTH_WORKOUT_VERSION),
  workoutId: nodeId, revision: count.positive(), exercises: z.array(z.strictObject({ id: nodeId,
    name: z.string().min(1).max(80), sets: z.array(strengthSet).min(1).max(50) })).min(1).max(50) });

export const TRAINING_STRENGTH_DRAFT_SCHEMA = TRAINING_STRENGTH_DETAILS_SCHEMA.omit({ workoutId: true, revision: true })
  .refine(value => {
    try {
      parseStrengthWorkoutDraftV1(value);

      return true;
    } catch {
      return false;
    }
  });

export const TRAINING_READ_OUTPUTS = {
  get_training_plan_rest_days: z.strictObject({ scheduleRevision: count, planRef: ref, planRevision: count.positive(),
    startDate: trainingDate, endDate: trainingDate, restDays: TRAINING_REST_DAYS_SCHEMA }),
  get_training_calendar_rest_days: z.strictObject({ startDate: trainingDate, endDate: trainingDate,
    scanComplete: z.literal(true), restDays: TRAINING_REST_DAYS_SCHEMA }),
  get_training_plan_phases: z.strictObject({ scheduleRevision: count, planRef: ref, planRevision: count.positive(),
    startDate: trainingDate, endDate: trainingDate, phases: TRAINING_PLAN_PHASES_SCHEMA }),
  get_workout_prescription_analysis: z.strictObject({ source: z.enum(['scheduled', 'saved']), reference: ref,
    revision: count, scheduleRevision: count.nullable(), libraryRevision: count.nullable(),
    sport: recipeSport,
    analysis: WORKOUT_PRESCRIPTION_ANALYSIS_SCHEMA, displaySummary: z.string().max(2000) }),
  list_training_plans: z.strictObject({ ...envelope, plans: z.array(plan).max(100) }),
  list_saved_workouts: z.strictObject({ libraryRevision: count, scanComplete: z.boolean(),
    recordsScanned: count.max(200), nextCursor: ref.nullable(),
    workouts: z.array(z.strictObject({ savedWorkoutRef: ref, title: z.string().min(1).max(120),
      status: z.enum(['active', 'archived']), revision: count.positive(), createdAtMs: count,
      updatedAtMs: count })).max(25) }),
  get_saved_workout: z.strictObject({ libraryRevision: count, savedWorkout: z.strictObject({
    savedWorkoutRef: ref, title: z.string().min(1).max(120), status: z.enum(['active', 'archived']),
    revision: count.positive(), createdAtMs: count, updatedAtMs: count,
    structure: TRAINING_RECIPE_WITH_POOL_SCHEMA, strength: TRAINING_STRENGTH_DRAFT_SCHEMA.optional(),
  }) }),
  get_saved_workout_v2: z.strictObject({ libraryRevision: count, savedWorkout: z.strictObject({
    savedWorkoutRef: ref, title: z.string().min(1).max(120), status: z.enum(['active', 'archived']),
    revision: count.positive(), createdAtMs: count, updatedAtMs: count,
    structure: TRAINING_RECIPE_WITH_EARLY_LAP_SCHEMA, strength: TRAINING_STRENGTH_DRAFT_SCHEMA.optional(),
  }) }),
  get_saved_workout_v3: z.strictObject({ libraryRevision: count, savedWorkout: z.strictObject({
    savedWorkoutRef: ref, title: z.string().min(1).max(120), status: z.enum(['active', 'archived']),
    revision: count.positive(), createdAtMs: count, updatedAtMs: count,
    structure: TRAINING_RECIPE_WITH_GARMIN_ZONES_SCHEMA, strength: TRAINING_STRENGTH_DRAFT_SCHEMA.optional(),
  }) }),
  get_training_plan: z.strictObject({ scheduleRevision: count, plan }),
  query_planned_workouts: z.strictObject({ ...envelope, startDate: trainingDate, endDate: trainingDate,
    scope: z.enum(['calendar', 'standalone', 'plan', 'all']), workouts: z.array(workout).max(100) }),
  query_planned_workouts_by_date: z.strictObject({ ...envelope, startDate: trainingDate, endDate: trainingDate,
    scope: z.enum(['calendar', 'standalone', 'plan', 'all']), workouts: z.array(workout).max(100) }),
  get_planned_workout: z.strictObject({ scheduleRevision: count, workout: workout.extend({
    structure: TRAINING_RECIPE_SCHEMA, displaySteps: z.array(z.strictObject({ nodeId,
      text: z.string().max(2000) })).max(100) }) }),
  get_planned_workout_v2: z.strictObject({ scheduleRevision: count, workout: workout.extend({
    structure: TRAINING_RECIPE_WITH_POOL_SCHEMA, displaySteps: z.array(z.strictObject({ nodeId,
      text: z.string().max(2000) })).max(100) }) }),
  get_planned_workout_v3: z.strictObject({ scheduleRevision: count, workout: workout.extend({
    structure: TRAINING_RECIPE_WITH_EARLY_LAP_SCHEMA, displaySteps: z.array(z.strictObject({ nodeId,
      text: z.string().max(2000) })).max(100) }) }),
  get_planned_workout_v4: z.strictObject({ scheduleRevision: count, workout: workout.extend({
    structure: TRAINING_RECIPE_WITH_GARMIN_ZONES_SCHEMA, displaySteps: z.array(z.strictObject({ nodeId,
      text: z.string().max(2000) })).max(100) }) }),
  get_strength_workout_details: z.strictObject({ scheduleRevision: count, workoutRef: ref,
    details: TRAINING_STRENGTH_DETAILS_SCHEMA.omit({ workoutId: true }) }),
  get_training_sync_status: z.strictObject({ scheduleRevision: count, scope: z.enum(['plan', 'workout']),
    reference: ref, scanComplete: z.boolean(), checkedAtMs: count,
    services: z.array(z.strictObject({ provider: z.enum(PLANNED_WORKOUT_PROVIDER_IDS),
      state: z.enum(['current', 'history', 'inactive', 'off', 'empty', 'incomplete']),
      timeZone: z.string().max(100).nullable(), totalWorkouts: count.max(400).nullable(), syncedWorkouts: count.max(400).nullable(),
      outcomes: z.array(z.strictObject({ status: z.enum(TRAINING_SYNC_OUTCOMES), count: count.max(400) })).max(TRAINING_SYNC_OUTCOMES.length),
      hasRemoteCopy: z.boolean(), differsFromQS: z.boolean().nullable(), retainedCopies: count.max(1600).nullable(),
      lastAttemptAtMs: count.nullable(), lastAcceptedAtMs: count.nullable(), updatedAtMs: count.nullable(),
    })).max(4) }),
  get_planned_workout_completion: z.strictObject({ scheduleRevision: count, ...completion.shape }),
  get_planned_workout_completions: z.strictObject({ scheduleRevision: count,
    completions: z.array(completion).min(1).max(25) }),
  assess_planned_workout_compatibility: z.strictObject({ scheduleRevision: count, workoutRef: ref,
    assessments: z.array(z.strictObject({ provider: z.enum(PLANNED_WORKOUT_PROVIDER_IDS),
      level: z.enum(['exact', 'degraded', 'unsupported']),
      issues: z.array(z.strictObject({ severity: z.enum(['degraded', 'unsupported']), code: compatibilityIssueCode,
        field: z.string().min(1).max(500), message: z.string().min(1).max(1000) })).max(20),
    })).min(1).max(PLANNED_WORKOUT_PROVIDER_IDS.length) }),
};

export type TrainingReadResult = z.infer<typeof TRAINING_READ_OUTPUTS[TrainingReadTool]>;

const localKey = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/);

const entityTarget = z.union([
  z.strictObject({ ref }),
  z.strictObject({ localKey }),
]);

const optionalPlanTarget = z.union([entityTarget, z.null()]);

const providers = z.union([
  z.literal('all_connected'),
  z.array(z.enum(PLANNED_WORKOUT_PROVIDER_IDS)).min(1).max(PLANNED_WORKOUT_PROVIDER_IDS.length)
    .refine(values => new Set(values).size === values.length, 'Providers must be unique.'),
]);

export const TRAINING_CHANGE_SCHEMA = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('create-plan'), localKey, name: z.string().trim().min(1).max(120),
    color: z.enum(TRAINING_PLAN_COLORS).optional(), startDate: trainingDate, endDate: trainingDate,
    activate: z.boolean().default(false) }),
  z.strictObject({ kind: z.literal('rename-plan'), plan: entityTarget, name: z.string().trim().min(1).max(120) }),
  z.strictObject({ kind: z.literal('set-plan-color'), plan: entityTarget, color: z.enum(TRAINING_PLAN_COLORS) }),
  z.strictObject({ kind: z.literal('set-plan-lifecycle'), plan: entityTarget,
    lifecycle: z.enum(['active', 'paused', 'archived']) }),
  z.strictObject({ kind: z.literal('shift-plan'), plan: entityTarget, days: z.number().int().min(-366).max(366).refine(days => days !== 0) }),
  z.strictObject({ kind: z.literal('delete-plan'), plan: entityTarget,
    workoutDisposition: z.enum(['convert-to-standalone', 'delete-workouts']) }),
  z.strictObject({ kind: z.literal('create-workout'), localKey, plan: optionalPlanTarget.default(null),
    localDate: trainingDate, title: z.string().trim().min(1).max(120), structure: TRAINING_RECIPE_SCHEMA }),
  z.strictObject({ kind: z.literal('update-workout'), workout: entityTarget, plan: optionalPlanTarget,
    localDate: trainingDate, title: z.string().trim().min(1).max(120), structure: TRAINING_RECIPE_SCHEMA }),
  z.strictObject({ kind: z.literal('move-workout'), workout: entityTarget, plan: optionalPlanTarget,
    localDate: trainingDate }),
  z.strictObject({ kind: z.literal('copy-workout'), sourceWorkout: entityTarget, localKey,
    plan: optionalPlanTarget, localDate: trainingDate }),
  z.strictObject({ kind: z.literal('set-workout-lifecycle'), workout: entityTarget,
    lifecycle: z.enum(['planned', 'skipped']) }),
  z.strictObject({ kind: z.literal('delete-workout'), workout: entityTarget }),
  z.strictObject({ kind: z.literal('provider-delivery'), targetType: z.enum(['plan', 'workout']), target: entityTarget,
    providers, action: z.enum(['enable', 'send', 'resume', 'stop', 'retry', 'check', 'approve']),
    timeZone: z.string().min(1).max(100).optional() }),
]);

/** Additive deletion choice; the registered batch schema must remain frozen. */
export const TRAINING_DELETION_CHANGE_SCHEMA = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('delete-workout'), workout: z.strictObject({ ref }),
    removePastProviderCopies: z.boolean() }),
  z.strictObject({ kind: z.literal('delete-plan'), plan: z.strictObject({ ref }),
    workoutDisposition: z.enum(['convert-to-standalone', 'delete-workouts']),
    removePastProviderCopies: z.boolean() }),
]);

const proposedChange = z.strictObject({ index: count.max(24), kind: z.string().min(1).max(64), summary: z.string().min(1).max(500) });

const providerPreview = z.strictObject({ index: count.max(24), provider: z.enum(PLANNED_WORKOUT_PROVIDER_IDS),
  targetType: z.enum(['plan', 'workout']), action: z.enum(['enable', 'send', 'resume', 'stop', 'retry', 'check', 'approve']),
  availability: z.enum(['ready', 'unavailable', 'reconnect_required', 'connection_repair', 'pro_required']),
  timeZone: z.string().max(100).nullable(), eligibleCount: count.max(400), warningCount: count.max(400),
  summary: z.string().min(1).max(500) });

const appliedChange = z.strictObject({ index: count.max(24), kind: z.string().min(1).max(64),
  status: z.enum(['applied', 'already_applied', 'failed']), message: z.string().min(1).max(500) });

const providerResult = z.strictObject({ index: count.max(24), provider: z.enum(PLANNED_WORKOUT_PROVIDER_IDS),
  status: z.enum(['queued', 'applied', 'already_applied', 'blocked', 'failed']), message: z.string().min(1).max(500) });

const focusedWorkoutPreviewInput = {
  expectedScheduleRevision: count,
  planRef: ref.nullable().default(null),
  localDate: trainingDate,
  title: z.string().trim().min(1).max(120),
  structure: TRAINING_RECIPE_SCHEMA,
};

const strengthCreate = z.strictObject({ kind: z.literal('create-workout'), localKey,
  plan: optionalPlanTarget.default(null), localDate: trainingDate,
  title: z.string().trim().min(1).max(120), strength: TRAINING_STRENGTH_DRAFT_SCHEMA });

const strengthUpdate = z.strictObject({ kind: z.literal('update-workout'), workout: entityTarget,
  plan: optionalPlanTarget, localDate: trainingDate,
  title: z.string().trim().min(1).max(120), strength: TRAINING_STRENGTH_DRAFT_SCHEMA });

export const TRAINING_STRENGTH_CHANGE_SCHEMA = z.discriminatedUnion('kind', [strengthCreate, strengthUpdate]);

export const TRAINING_STRENGTH_INTERNAL_CHANGE_SCHEMA = z.discriminatedUnion('kind', [
  strengthCreate.extend({ structure: TRAINING_RECIPE_SCHEMA }),
  strengthUpdate.extend({ structure: TRAINING_RECIPE_SCHEMA }),
]);

const workoutV2Create = z.strictObject({ kind: z.literal('create-workout'), localKey,
  plan: optionalPlanTarget.default(null), localDate: trainingDate,
  title: z.string().trim().min(1).max(120), structure: TRAINING_RECIPE_WITH_POOL_SCHEMA });

const workoutV2Update = z.strictObject({ kind: z.literal('update-workout'), workout: entityTarget,
  plan: optionalPlanTarget, localDate: trainingDate,
  title: z.string().trim().min(1).max(120), structure: TRAINING_RECIPE_WITH_POOL_SCHEMA });

export const TRAINING_WORKOUT_V2_CHANGE_SCHEMA = z.discriminatedUnion('kind', [workoutV2Create, workoutV2Update]);

export const TRAINING_WORKOUT_V3_CHANGE_SCHEMA = z.discriminatedUnion('kind', [
  workoutV2Create.extend({ structure: TRAINING_RECIPE_WITH_EARLY_LAP_SCHEMA }),
  workoutV2Update.extend({ structure: TRAINING_RECIPE_WITH_EARLY_LAP_SCHEMA }),
]);

export const TRAINING_WORKOUT_V4_CHANGE_SCHEMA = z.discriminatedUnion('kind', [
  workoutV2Create.extend({ structure: TRAINING_RECIPE_WITH_GARMIN_ZONES_SCHEMA }),
  workoutV2Update.extend({ structure: TRAINING_RECIPE_WITH_GARMIN_ZONES_SCHEMA }),
]);

export const TRAINING_CREATE_WORKOUT_INPUT_WITHOUT_DELIVERY = z.strictObject(focusedWorkoutPreviewInput);

const savedWorkoutChangeWithRecipe = (recipe: typeof TRAINING_RECIPE_WITH_POOL_SCHEMA | typeof TRAINING_RECIPE_WITH_EARLY_LAP_SCHEMA | typeof TRAINING_RECIPE_WITH_GARMIN_ZONES_SCHEMA) => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('create'), title: z.string().trim().min(1).max(120),
    structure: recipe, strength: TRAINING_STRENGTH_DRAFT_SCHEMA.optional() }),
  z.strictObject({ kind: z.literal('save-workout'), workoutRef: ref, expectedWorkoutRevision: count.positive() }),
  z.strictObject({ kind: z.literal('copy'), savedWorkoutRef: ref, expectedRevision: count.positive() }),
  z.strictObject({ kind: z.literal('update'), savedWorkoutRef: ref, expectedRevision: count.positive(),
    title: z.string().trim().min(1).max(120), structure: recipe,
    strength: TRAINING_STRENGTH_DRAFT_SCHEMA.optional() }),
  z.strictObject({ kind: z.literal('set-status'), savedWorkoutRef: ref, expectedRevision: count.positive(),
    status: z.enum(['active', 'archived']) }),
  z.strictObject({ kind: z.literal('delete'), savedWorkoutRef: ref, expectedRevision: count.positive(),
    confirmDeletion: z.literal(true) }),
  z.strictObject({ kind: z.literal('place'), savedWorkoutRef: ref, expectedRevision: count.positive(),
    planRef: ref.nullable(), expectedPlanRevision: count.positive().nullable(),
    dates: z.array(trainingDate).min(1).max(100).refine(values =>
      values.every((value, index) => index === 0 || value > values[index - 1]), 'Dates must be unique and sorted.'),
    confirmPlanRangeExtension: z.boolean() }),
]);

const savedWorkoutChange = savedWorkoutChangeWithRecipe(TRAINING_RECIPE_WITH_POOL_SCHEMA);
const savedWorkoutV2Change = savedWorkoutChangeWithRecipe(TRAINING_RECIPE_WITH_EARLY_LAP_SCHEMA);
const savedWorkoutV3Change = savedWorkoutChangeWithRecipe(TRAINING_RECIPE_WITH_GARMIN_ZONES_SCHEMA);

// Keep the two revision parameters explicit in the advertised schema, even
// when reusable recipe definitions are emitted as local references.
const savedWorkoutRevision = () => z.number().int().safe().nonnegative();

export const TRAINING_WRITE_INPUTS = {
  preview_training_calendar_rest_day: z.strictObject({ localDate: trainingDate, isRestDay: z.boolean() }),
  preview_training_plan_phases: z.strictObject({ expectedScheduleRevision: count, change: TRAINING_PLAN_PHASE_CHANGE_SCHEMA }),
  preview_training_rest_days: z.strictObject({ expectedScheduleRevision: count, change: TRAINING_REST_DAYS_CHANGE_SCHEMA }),
  preview_garmin_workout_replacement: z.strictObject({ workoutRef: ref,
    expectedScheduleRevision: count, expectedWorkoutRevision: count.positive() }),
  preview_training_deletion: z.strictObject({ expectedScheduleRevision: count,
    change: TRAINING_DELETION_CHANGE_SCHEMA }),
  // Registration generates draft-07 references directly; pre-generated 2020-12
  // metadata would duplicate the focused tool's definitions.
  preview_create_planned_workout: z.strictObject({
    ...focusedWorkoutPreviewInput,
    delivery: z.strictObject({
      providers,
      timeZone: z.string().min(1).max(100),
    }).optional(),
  }),
  preview_training_changes: z.strictObject({
    expectedScheduleRevision: count,
    changes: z.array(TRAINING_CHANGE_SCHEMA).min(1).max(25),
  }),
  preview_strength_workout_change: z.strictObject({ expectedScheduleRevision: count,
    change: TRAINING_STRENGTH_CHANGE_SCHEMA }),
  preview_planned_workout_v2_change: z.strictObject({ expectedScheduleRevision: count,
    change: TRAINING_WORKOUT_V2_CHANGE_SCHEMA }),
  preview_planned_workout_v3_change: z.strictObject({ expectedScheduleRevision: count,
    change: TRAINING_WORKOUT_V3_CHANGE_SCHEMA }),
  preview_planned_workout_v4_change: z.strictObject({ expectedScheduleRevision: count,
    change: TRAINING_WORKOUT_V4_CHANGE_SCHEMA }),
  preview_planned_workout_v3_changes: z.strictObject({ expectedScheduleRevision: count,
    changes: z.array(TRAINING_WORKOUT_V3_CHANGE_SCHEMA).min(1).max(25) }),
  preview_planned_workout_v4_changes: z.strictObject({ expectedScheduleRevision: count,
    changes: z.array(TRAINING_WORKOUT_V4_CHANGE_SCHEMA).min(1).max(25) }),
  preview_saved_workout_v2_change: z.strictObject({ expectedScheduleRevision: savedWorkoutRevision(),
    expectedLibraryRevision: savedWorkoutRevision(), change: savedWorkoutV2Change }),
  preview_saved_workout_v3_change: z.strictObject({ expectedScheduleRevision: savedWorkoutRevision(),
    expectedLibraryRevision: savedWorkoutRevision(), change: savedWorkoutV3Change }),
  preview_saved_workout_change: z.strictObject({ expectedScheduleRevision: savedWorkoutRevision(),
    expectedLibraryRevision: savedWorkoutRevision(), change: savedWorkoutChange }),
  apply_training_changes: z.strictObject({ proposalRef: ref,
    permissionMode: z.enum(['schedule', 'delivery', 'combined']) }),
  apply_saved_workout_change: z.strictObject({ proposalRef: ref, permissionMode: z.literal('schedule') }),
};

/** Keep the pending core discovery budget without weakening recipe validation. */
function withReusableRecipeDefinitions<T extends z.ZodType>(schema: T): T {
  const definition = z.toJSONSchema(schema, {
    target: 'draft-2020-12', io: 'input', reused: 'ref',
  });

  delete definition.$schema;

  // Zod remains responsible for runtime validation. Its equivalent generated
  // schema reuses local definitions instead of repeating complete recipes.
  return schema.meta(definition);
}

TRAINING_WRITE_INPUTS.preview_training_changes = withReusableRecipeDefinitions(
  TRAINING_WRITE_INPUTS.preview_training_changes,
);

const trainingPreviewOutput = z.strictObject({ proposalRef: ref, expiresAtMs: count,
    permissionMode: z.enum(['schedule', 'delivery', 'combined']),
    scheduleRevision: count, summary: z.string().min(1).max(1000), requiresConfirmation: z.literal(true),
    changes: z.array(proposedChange).min(1).max(25), providerPreviews: z.array(providerPreview).max(100) });

export const TRAINING_WRITE_OUTPUTS = {
  preview_training_calendar_rest_day: trainingPreviewOutput.extend({ permissionMode: z.literal('schedule'),
    calendarRestDayReview: z.strictObject({ localDate: trainingDate, before: z.boolean(), after: z.boolean() }),
    changes: z.array(proposedChange.extend({ index: z.literal(0), kind: z.literal('set-calendar-rest-day') })).length(1),
    providerPreviews: z.array(providerPreview).length(0) }),
  preview_training_rest_days: trainingPreviewOutput.extend({ permissionMode: z.literal('schedule'), restDayReview,
    changes: z.array(proposedChange.extend({ index: z.literal(0), kind: z.literal('set-plan-rest-days') })).length(1),
    providerPreviews: z.array(providerPreview).length(0) }),
  preview_training_plan_phases: trainingPreviewOutput.extend({ permissionMode: z.literal('schedule'), phaseReview,
    changes: z.array(proposedChange.extend({ index: z.literal(0), kind: z.literal('set-plan-phases') })).length(1),
    providerPreviews: z.array(providerPreview).length(0) }),
  preview_garmin_workout_replacement: trainingPreviewOutput.extend({
    permissionMode: z.literal('delivery'),
    changes: z.array(proposedChange.extend({ index: z.literal(0), kind: z.literal('garmin-workout-replacement') })).length(1),
    providerPreviews: z.array(providerPreview.extend({ index: z.literal(0), provider: z.literal('garmin'),
      targetType: z.literal('workout'), action: z.literal('replace'), availability: z.literal('ready') })).length(1),
  }),
  preview_training_deletion: trainingPreviewOutput,
  preview_create_planned_workout: trainingPreviewOutput,
  preview_training_changes: trainingPreviewOutput,
  preview_strength_workout_change: trainingPreviewOutput,
  preview_planned_workout_v2_change: trainingPreviewOutput,
  preview_saved_workout_change: trainingPreviewOutput,
  preview_saved_workout_v2_change: trainingPreviewOutput,
  preview_saved_workout_v3_change: trainingPreviewOutput,
  preview_planned_workout_v3_change: trainingPreviewOutput,
  preview_planned_workout_v4_change: trainingPreviewOutput,
  preview_planned_workout_v3_changes: trainingPreviewOutput,
  preview_planned_workout_v4_changes: trainingPreviewOutput,
  apply_training_changes: z.strictObject({ proposalRef: ref,
    status: z.enum(['applied', 'partially_applied']), scheduleRevision: count,
    changes: z.array(appliedChange).max(25), providers: z.array(providerResult).max(100),
    createdReferences: z.array(z.strictObject({ localKey, kind: z.enum(['plan', 'workout']), reference: ref })).max(25) }),
  apply_saved_workout_change: z.strictObject({ proposalRef: ref, status: z.literal('applied'),
    kind: z.enum(['create', 'save-workout', 'copy', 'update', 'set-status', 'delete', 'place']),
    libraryRevision: count, scheduleRevision: count, savedWorkoutRef: ref.nullable(),
    workoutRefs: z.array(ref).max(100) }),
};

/** First-party review only; never widen the registered batch preview schema. */
export const TRAINING_ASSISTANT_PREVIEW_OUTPUT = z.union([
  TRAINING_WRITE_OUTPUTS.preview_training_changes,
  TRAINING_WRITE_OUTPUTS.preview_garmin_workout_replacement,
  TRAINING_WRITE_OUTPUTS.preview_training_plan_phases,
  TRAINING_WRITE_OUTPUTS.preview_training_rest_days,
  TRAINING_WRITE_OUTPUTS.preview_training_calendar_rest_day,
]).superRefine((value, context) => {
  if (value.changes.some(change => change.kind === 'set-calendar-rest-day')
    && !TRAINING_WRITE_OUTPUTS.preview_training_calendar_rest_day.safeParse(value).success) {
    context.addIssue({ code: 'custom', message: 'Calendar rest requires its dedicated before/after review.' });
  }

  if (value.changes.some(change => change.kind === 'set-plan-rest-days')
    && !TRAINING_WRITE_OUTPUTS.preview_training_rest_days.safeParse(value).success) {
    context.addIssue({ code: 'custom', message: 'Rest days require their complete dedicated before/after review.' });
  }

  if (value.changes.some(change => change.kind === 'set-plan-phases')
    && !TRAINING_WRITE_OUTPUTS.preview_training_plan_phases.safeParse(value).success) {
    context.addIssue({ code: 'custom', message: 'Phase edits require their complete dedicated before/after review.' });
  }

  if ((value.changes.some(change => change.kind === 'garmin-workout-replacement')
    || value.providerPreviews.some(preview => preview.action === 'replace'))
    && !TRAINING_WRITE_OUTPUTS.preview_garmin_workout_replacement.safeParse(value).success) {
    context.addIssue({ code: 'custom', message: 'A Garmin replacement requires its dedicated unmixed review.' });
  }
});

/** Additive recovery read; registered preview/apply contracts remain unchanged. */
export const TRAINING_CHANGE_STATUS_INPUT = TRAINING_WRITE_INPUTS.apply_training_changes;

export const TRAINING_CHANGE_STATUS_OUTPUT = z.strictObject({
  proposalRef: ref,
  state: z.enum(['not_started', 'applying', 'interrupted', 'applied', 'partially_applied', 'cancelled', 'expired']),
  recordedChangeCount: count.max(25),
  recordedProviderCount: count.max(100),
  retryAfterSeconds: count.max(120).nullable(),
  result: TRAINING_WRITE_OUTPUTS.apply_training_changes.nullable(),
});
