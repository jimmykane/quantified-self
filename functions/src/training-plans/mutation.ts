import {
    TRAINING_PLAN_MAX_CURRENT_WORKOUTS,
    TRAINING_PLAN_SCHEMA_VERSION,
    addDaysToTrainingLocalDate,
    extendTrainingPlanRangeToDate,
    isTrainingLocalDateWithinPlan,
    parseScheduledWorkoutV1,
    parseTrainingPlanStateV1,
    parseTrainingPlanV1,
    parseTrainingPlanRestDays,
    shouldCheckpointTrainingPlanRevision,
    type ExpectedTrainingScheduleRevision,
    type MutateTrainingScheduleRequestV1,
    type MutateTrainingScheduleResponseV1,
    type ScheduledWorkoutV1,
    type TrainingPlanStateV1,
    type TrainingPlanV1,
} from '../../../shared/training-plans';
import { ActivityTypes } from '@sports-alliance/sports-lib';
import {
    parseStrengthWorkoutDetailsV1,
    projectStrengthWorkoutToV1,
    isStrengthWorkoutSportV1, strengthProjectionMatchesDetails,
    type StrengthWorkoutDetailsV1,
    type StrengthWorkoutDraftV1,
} from '../../../shared/strength-workout';

export type TrainingScheduleMutationErrorCode =
    | 'not-found'
    | 'already-exists'
    | 'revision-conflict'
    | 'failed-precondition'
    | 'range-extension-required'
    | 'limit-exceeded';

export class TrainingScheduleMutationError extends Error {
    constructor(
        public readonly code: TrainingScheduleMutationErrorCode,
        message: string,
    ) {
        super(message);
        this.name = 'TrainingScheduleMutationError';
    }
}

export interface TrainingScheduleSnapshotV1 {
    state: TrainingPlanStateV1;
    plans: Map<string, TrainingPlanV1>;
    workouts: Map<string, ScheduledWorkoutV1>;
    /** Omitted only by pre-strength test fixtures; production snapshots always populate this map. */
    strengthDetails?: Map<string, StrengthWorkoutDetailsV1>;
}

export interface AppliedTrainingScheduleMutationV1 {
    response: MutateTrainingScheduleResponseV1;
    before: TrainingScheduleSnapshotV1;
    after: TrainingScheduleSnapshotV1;
    affectedPlanIds: string[];
    changedWorkoutIds: string[];
    permanentlyDeletedWorkoutIds: string[];
    bulkOperation: boolean;
}

export function createEmptyTrainingPlanState(nowMs = 0): TrainingPlanStateV1 {
    return {
        schemaVersion: TRAINING_PLAN_SCHEMA_VERSION,
        activePlanId: null,
        revision: 0,
        currentWorkoutCount: 0,
        updatedAtMs: nowMs,
    };
}

function cloneValue<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
}

export function cloneTrainingScheduleSnapshot(snapshot: TrainingScheduleSnapshotV1): TrainingScheduleSnapshotV1 {
    return {
        state: cloneValue(snapshot.state),
        plans: new Map([...snapshot.plans].map(([id, plan]) => [id, cloneValue(plan)])),
        workouts: new Map([...snapshot.workouts].map(([id, workout]) => [id, cloneValue(workout)])),
        strengthDetails: new Map([...(snapshot.strengthDetails ?? new Map())].map(([id, details]) => [id, cloneValue(details)])),
    };
}

function expectedRevisionMap(expected: readonly ExpectedTrainingScheduleRevision[]): Map<string, number> {
    return new Map(expected.map(item => [`${item.scope}:${item.id}`, item.revision]));
}

function requireExpectedRevision(
    expected: Map<string, number>,
    scope: ExpectedTrainingScheduleRevision['scope'],
    id: string,
    actualRevision: number,
): void {
    const key = `${scope}:${id}`;

    if (!expected.has(key)) {
        throw new TrainingScheduleMutationError(
            'revision-conflict',
            `The current ${scope} revision is required before changing ${id}.`,
        );
    }

    if (expected.get(key) !== actualRevision) {
        throw new TrainingScheduleMutationError(
            'revision-conflict',
            `${scope} ${id} changed from revision ${expected.get(key)} to ${actualRevision}.`,
        );
    }
}

function currentWorkoutCount(workouts: Map<string, ScheduledWorkoutV1>): number {
    return [...workouts.values()].filter(workout => workout.lifecycle !== 'deleted').length;
}

function planWorkoutCount(workouts: Map<string, ScheduledWorkoutV1>, planId: string): number {
    return [...workouts.values()].filter(workout => (
        workout.planId === planId && workout.lifecycle !== 'deleted'
    )).length;
}

function getPlan(plans: Map<string, TrainingPlanV1>, planId: string): TrainingPlanV1 {
    const plan = plans.get(planId);

    if (!plan) throw new TrainingScheduleMutationError('not-found', `Training plan ${planId} was not found.`);

    return plan;
}

function getWorkout(workouts: Map<string, ScheduledWorkoutV1>, workoutId: string): ScheduledWorkoutV1 {
    const workout = workouts.get(workoutId);

    if (!workout) throw new TrainingScheduleMutationError('not-found', `Scheduled workout ${workoutId} was not found.`);

    return workout;
}

function requireCurrentWorkout(workouts: Map<string, ScheduledWorkoutV1>, workoutId: string): ScheduledWorkoutV1 {
    const workout = getWorkout(workouts, workoutId);

    if (workout.lifecycle === 'deleted') {
        throw new TrainingScheduleMutationError('failed-precondition', 'Restore the workout before changing it.');
    }

    return workout;
}

function enforceDestinationRange(
    plan: TrainingPlanV1,
    localDate: string,
    confirmed: boolean,
): void {
    if (isTrainingLocalDateWithinPlan(localDate, plan)) return;

    if (!confirmed) {
        throw new TrainingScheduleMutationError(
            'range-extension-required',
            `Moving this workout requires extending ${plan.name} to include ${localDate}.`,
        );
    }

    Object.assign(plan, extendTrainingPlanRangeToDate(plan, localDate));
}

function sortPlans(plans: TrainingPlanV1[]): TrainingPlanV1[] {
    return [...plans].sort((left, right) => (
        left.startLocalDate.localeCompare(right.startLocalDate)
        || left.name.localeCompare(right.name)
        || left.id.localeCompare(right.id)
    ));
}

function sortWorkouts(workouts: ScheduledWorkoutV1[]): ScheduledWorkoutV1[] {
    return [...workouts].sort((left, right) => (
        left.localDate.localeCompare(right.localDate)
        || left.title.localeCompare(right.title)
        || left.id.localeCompare(right.id)
    ));
}

export function applyTrainingScheduleMutation(
    snapshotInput: TrainingScheduleSnapshotV1,
    request: MutateTrainingScheduleRequestV1,
    nowMs: number,
): AppliedTrainingScheduleMutationV1 {
    if (!Number.isSafeInteger(nowMs) || nowMs < 0) {
        throw new TypeError('nowMs must be a non-negative safe integer.');
    }

    const before = cloneTrainingScheduleSnapshot(snapshotInput);
    const after = cloneTrainingScheduleSnapshot(snapshotInput);
    const expected = expectedRevisionMap(request.expectedRevisions);
    const affectedPlanIds = new Set<string>();
    const changedWorkoutIds = new Set<string>();
    const permanentlyDeletedWorkoutIds = new Set<string>();
    let bulkOperation = false;

    requireExpectedRevision(expected, 'state', 'current', before.state.revision);

    const expectPlan = (planId: string): TrainingPlanV1 => {
        const plan = getPlan(after.plans, planId);
        requireExpectedRevision(expected, 'plan', planId, before.plans.get(planId)!.revision);

        return plan;
    };

    const expectWorkout = (workoutId: string, allowDeleted = false): ScheduledWorkoutV1 => {
        const workout = allowDeleted
            ? getWorkout(after.workouts, workoutId)
            : requireCurrentWorkout(after.workouts, workoutId);

        requireExpectedRevision(expected, 'workout', workoutId, before.workouts.get(workoutId)!.revision);

        return workout;
    };

    const affectPlan = (planId: string | null): void => {
        if (planId) affectedPlanIds.add(planId);
    };

    const changeWorkout = (workoutId: string): void => {
        changedWorkoutIds.add(workoutId);
    };

    const activatePlan = (planId: string): void => {
        const target = expectPlan(planId);

        if (after.state.activePlanId && after.state.activePlanId !== planId) {
            const previous = expectPlan(after.state.activePlanId);
            previous.lifecycle = 'paused';
            affectedPlanIds.add(previous.id);
        }

        target.lifecycle = 'active';
        after.state.activePlanId = planId;
        affectedPlanIds.add(planId);
    };

    const operation = request.operation;

    const draftDetails = (workoutId: string, revision: number, draft: StrengthWorkoutDraftV1): StrengthWorkoutDetailsV1 => (
        parseStrengthWorkoutDetailsV1({ version: draft.version, workoutId, revision, exercises: draft.exercises })
    );

    const validateStrengthInput = (
        workoutId: string,
        revision: number,
        structure: ScheduledWorkoutV1['structure'],
        draft: StrengthWorkoutDraftV1 | undefined,
    ): StrengthWorkoutDetailsV1 | null => {
        if (!isStrengthWorkoutSportV1(structure.sport)) {
            if (draft !== undefined) throw new TrainingScheduleMutationError('failed-precondition', 'Strength details require Strength Training.');

            return null;
        }

        if (!draft) {
            if (structure.sport === ActivityTypes.StrengthTraining) throw new TrainingScheduleMutationError('failed-precondition', 'Strength Training requires its complete exercise prescription.');

            return null;
        }

        const details = draftDetails(workoutId, revision, draft);

        if (!strengthProjectionMatchesDetails(structure, details)) {
            throw new TrainingScheduleMutationError('failed-precondition', 'Strength projection does not match its exercise prescription.');
        }

        return details;
    };

    switch (operation.kind) {
        case 'create-plan': {
            if (after.plans.has(operation.planId)) {
                throw new TrainingScheduleMutationError('already-exists', `Training plan ${operation.planId} already exists.`);
            }

            if (operation.activate && after.state.activePlanId) {
                const previous = expectPlan(after.state.activePlanId);
                previous.lifecycle = 'paused';
                affectedPlanIds.add(previous.id);
            }

            const plan: TrainingPlanV1 = {
                schemaVersion: TRAINING_PLAN_SCHEMA_VERSION,
                id: operation.planId,
                name: operation.name,
                ...(operation.color === undefined ? {} : { color: operation.color }),
                lifecycle: operation.activate ? 'active' : 'paused',
                startLocalDate: operation.startLocalDate,
                endLocalDate: operation.endLocalDate,
                revision: 1,
                lastCheckpointRevision: 1,
                workoutCount: 0,
                createdAtMs: nowMs,
                updatedAtMs: nowMs,
            };

            if (operation.enrollment) {
                const { sessions, restDays, phases } = operation.enrollment;

                if (operation.activate || currentWorkoutCount(after.workouts) + sessions.length > TRAINING_PLAN_MAX_CURRENT_WORKOUTS) {
                    throw new TrainingScheduleMutationError('limit-exceeded', 'The full plan must fit in the training schedule.');
                }

                plan.restDays = restDays;
                plan.phases = phases;

                for (const session of sessions) {
                    if (after.workouts.has(session.workoutId)) throw new TrainingScheduleMutationError('already-exists', 'Workout already exists.');
                    enforceDestinationRange(plan, session.localDate, false);
                    const strength = validateStrengthInput(session.workoutId, 1, session.structure, session.strength);
                    after.workouts.set(session.workoutId, { schemaVersion: 1, id: session.workoutId, planId: plan.id,
                        localDate: session.localDate, title: session.title, structure: session.structure, lifecycle: 'planned',
                        revision: 1, createdAtMs: nowMs, updatedAtMs: nowMs });

                    if (strength) after.strengthDetails!.set(session.workoutId, strength);
                    changeWorkout(session.workoutId);
                }

                bulkOperation = true;
            }

            after.plans.set(plan.id, plan);
            affectedPlanIds.add(plan.id);

            if (operation.activate) after.state.activePlanId = plan.id;
            break;
        }

        case 'rename-plan': {
            const plan = expectPlan(operation.planId);
            plan.name = operation.name;
            affectedPlanIds.add(plan.id);
            break;
        }

        case 'set-plan-color': {
            const plan = expectPlan(operation.planId);
            plan.color = operation.color;
            affectedPlanIds.add(plan.id);
            break;
        }

        case 'set-plan-lifecycle': {
            if (operation.lifecycle === 'active') {
                activatePlan(operation.planId);
                break;
            }

            const plan = expectPlan(operation.planId);
            plan.lifecycle = operation.lifecycle;
            affectedPlanIds.add(plan.id);

            if (after.state.activePlanId === plan.id) after.state.activePlanId = null;
            break;
        }

        case 'set-plan-rest-days': {
            const plan = expectPlan(operation.planId);
            const restDays = parseTrainingPlanRestDays(operation.restDays);

            if (restDays.some(date => date < plan.startLocalDate || date > plan.endLocalDate)) {
                throw new TrainingScheduleMutationError('failed-precondition', 'Rest days must be inside the plan dates.');
            }

            if (restDays.length) plan.restDays = restDays;
            else delete plan.restDays;
            affectedPlanIds.add(plan.id);
            break;
        }

        case 'set-plan-phases': {
            const plan = expectPlan(operation.planId);

            if ((operation.startLocalDate < plan.startLocalDate || operation.endLocalDate > plan.endLocalDate)
                && !operation.confirmPlanRangeExtension) {
                throw new TrainingScheduleMutationError('range-extension-required', `Saving phases requires extending the plan range to ${operation.startLocalDate} through ${operation.endLocalDate}.`);
            }

            if ([...after.workouts.values()].some(workout => workout.planId === plan.id && workout.lifecycle !== 'deleted'
                && (workout.localDate < operation.startLocalDate || workout.localDate > operation.endLocalDate))) {
                throw new TrainingScheduleMutationError('failed-precondition', 'The plan range must contain every current workout. Move or remove excluded workouts first.');
            }

            plan.startLocalDate = operation.startLocalDate;
            plan.endLocalDate = operation.endLocalDate;

            if (operation.phases.items.length) plan.phases = cloneValue(operation.phases);
            else delete plan.phases;
            affectedPlanIds.add(plan.id);
            break;
        }

        case 'shift-plan': {
            const plan = expectPlan(operation.planId);
            plan.startLocalDate = addDaysToTrainingLocalDate(plan.startLocalDate, operation.days);
            plan.endLocalDate = addDaysToTrainingLocalDate(plan.endLocalDate, operation.days);

            if (plan.phases) plan.phases.items = plan.phases.items.map(phase => ({ ...phase,
                startLocalDate: addDaysToTrainingLocalDate(phase.startLocalDate, operation.days),
                endLocalDate: addDaysToTrainingLocalDate(phase.endLocalDate, operation.days) }));

            if (plan.restDays) plan.restDays = plan.restDays.map(date => addDaysToTrainingLocalDate(date, operation.days));
            affectedPlanIds.add(plan.id);

            for (const workout of after.workouts.values()) {
                if (workout.planId !== plan.id || workout.lifecycle === 'deleted') continue;
                workout.localDate = addDaysToTrainingLocalDate(workout.localDate, operation.days);
                changeWorkout(workout.id);
            }

            bulkOperation = true;
            break;
        }

        case 'create-workout': {
            if (after.workouts.has(operation.workoutId)) {
                throw new TrainingScheduleMutationError('already-exists', `Scheduled workout ${operation.workoutId} already exists.`);
            }

            if (currentWorkoutCount(after.workouts) >= TRAINING_PLAN_MAX_CURRENT_WORKOUTS) {
                throw new TrainingScheduleMutationError(
                    'limit-exceeded',
                    `An account may contain at most ${TRAINING_PLAN_MAX_CURRENT_WORKOUTS} current workouts.`,
                );
            }

            if (operation.planId) {
                const plan = expectPlan(operation.planId);
                enforceDestinationRange(plan, operation.localDate, operation.confirmPlanRangeExtension);
                affectedPlanIds.add(plan.id);
            }

            const strength = validateStrengthInput(operation.workoutId, 1, operation.structure, operation.strength);
            after.workouts.set(operation.workoutId, {
                schemaVersion: TRAINING_PLAN_SCHEMA_VERSION,
                id: operation.workoutId,
                planId: operation.planId,
                localDate: operation.localDate,
                lifecycle: 'planned',
                title: operation.title,
                structure: strength ? projectStrengthWorkoutToV1(strength, operation.structure.sport) : cloneValue(operation.structure),
                revision: 1,
                createdAtMs: nowMs,
                updatedAtMs: nowMs,
            });

            if (strength) after.strengthDetails!.set(operation.workoutId, strength);
            changeWorkout(operation.workoutId);
            break;
        }

        case 'bulk-create-workouts': {
            if (currentWorkoutCount(after.workouts) + operation.placements.length > TRAINING_PLAN_MAX_CURRENT_WORKOUTS) {
                throw new TrainingScheduleMutationError('limit-exceeded',
                    `An account may contain at most ${TRAINING_PLAN_MAX_CURRENT_WORKOUTS} current workouts.`);
            }

            const plan = operation.planId ? expectPlan(operation.planId) : null;

            for (const placement of operation.placements) {
                if (after.workouts.has(placement.workoutId)) {
                    throw new TrainingScheduleMutationError('already-exists', `Scheduled workout ${placement.workoutId} already exists.`);
                }

                if (plan) enforceDestinationRange(plan, placement.localDate, operation.confirmPlanRangeExtension);
                const strength = validateStrengthInput(placement.workoutId, 1, operation.structure, operation.strength);
                after.workouts.set(placement.workoutId, {
                    schemaVersion: TRAINING_PLAN_SCHEMA_VERSION,
                    id: placement.workoutId,
                    planId: operation.planId,
                    localDate: placement.localDate,
                    lifecycle: 'planned',
                    title: operation.title,
                    structure: strength ? projectStrengthWorkoutToV1(strength, operation.structure.sport) : cloneValue(operation.structure),
                    revision: 1,
                    createdAtMs: nowMs,
                    updatedAtMs: nowMs,
                    templateOrigin: cloneValue(operation.templateOrigin),
                });

                if (strength) after.strengthDetails!.set(placement.workoutId, strength);
                changeWorkout(placement.workoutId);
            }

            if (plan) affectedPlanIds.add(plan.id);
            bulkOperation = true;
            break;
        }

        case 'update-workout': {
            const workout = expectWorkout(operation.workoutId);
            const previousStrength = after.strengthDetails!.get(workout.id);

            const unchangedStrength = previousStrength && operation.strength
                && JSON.stringify(previousStrength.exercises) === JSON.stringify(operation.strength.exercises);

            const strength = validateStrengthInput(workout.id,
                unchangedStrength ? previousStrength!.revision : (previousStrength?.revision ?? 0) + 1,
                operation.structure, operation.strength);

            if (previousStrength && !strength) {
                throw new TrainingScheduleMutationError('failed-precondition', 'This workout requires its complete exercise prescription.');
            }

            if ((workout.structure.sport === ActivityTypes.StrengthTraining || Boolean(previousStrength)) !== Boolean(strength)) {
                throw new TrainingScheduleMutationError('failed-precondition', 'Changing between Strength Training and another sport requires a new workout.');
            }

            if (workout.structure.sport === ActivityTypes.StrengthTraining && !after.strengthDetails!.has(workout.id)) {
                throw new TrainingScheduleMutationError('failed-precondition', 'Strength details are missing; the workout cannot be edited safely.');
            }

            const sourcePlanId = workout.planId;

            if (sourcePlanId) expectPlan(sourcePlanId);

            if (operation.planId) {
                const destination = expectPlan(operation.planId);
                enforceDestinationRange(destination, operation.localDate, operation.confirmPlanRangeExtension);
            }

            workout.planId = operation.planId;
            workout.localDate = operation.localDate;
            workout.title = operation.title;
            workout.structure = strength ? projectStrengthWorkoutToV1(strength, operation.structure.sport) : cloneValue(operation.structure);

            if (strength) after.strengthDetails!.set(workout.id, strength);
            affectPlan(sourcePlanId);
            affectPlan(operation.planId);
            changeWorkout(workout.id);
            break;
        }

        case 'move-workout': {
            const workout = expectWorkout(operation.workoutId);
            const sourcePlanId = workout.planId;

            if (sourcePlanId) expectPlan(sourcePlanId);

            if (operation.planId && operation.planId !== sourcePlanId) {
                const destination = expectPlan(operation.planId);
                enforceDestinationRange(destination, operation.localDate, operation.confirmPlanRangeExtension);
            } else if (operation.planId) {
                const destination = getPlan(after.plans, operation.planId);
                enforceDestinationRange(destination, operation.localDate, operation.confirmPlanRangeExtension);
            }

            workout.planId = operation.planId;
            workout.localDate = operation.localDate;
            affectPlan(sourcePlanId);
            affectPlan(operation.planId);
            changeWorkout(workout.id);
            break;
        }

        case 'copy-workout': {
            const source = expectWorkout(operation.sourceWorkoutId);

            if (source.structure.sport === ActivityTypes.StrengthTraining || after.strengthDetails!.has(source.id)) {
                const sourceDetails = after.strengthDetails!.get(source.id);

                if (!sourceDetails || !strengthProjectionMatchesDetails(source.structure, sourceDetails)) {
                    throw new TrainingScheduleMutationError('failed-precondition', 'Strength details are missing or mismatched; the workout cannot be copied.');
                }

                after.strengthDetails!.set(operation.workoutId, parseStrengthWorkoutDetailsV1({
                    ...sourceDetails, workoutId: operation.workoutId, revision: 1,
                }));
            }

            if (after.workouts.has(operation.workoutId)) {
                throw new TrainingScheduleMutationError('already-exists', `Scheduled workout ${operation.workoutId} already exists.`);
            }

            if (currentWorkoutCount(after.workouts) >= TRAINING_PLAN_MAX_CURRENT_WORKOUTS) {
                throw new TrainingScheduleMutationError(
                    'limit-exceeded',
                    `An account may contain at most ${TRAINING_PLAN_MAX_CURRENT_WORKOUTS} current workouts.`,
                );
            }

            if (operation.planId) {
                const plan = expectPlan(operation.planId);
                enforceDestinationRange(plan, operation.localDate, operation.confirmPlanRangeExtension);
                affectPlan(plan.id);
            }

            after.workouts.set(operation.workoutId, {
                ...cloneValue(source),
                id: operation.workoutId,
                planId: operation.planId,
                localDate: operation.localDate,
                lifecycle: 'planned',
                revision: 1,
                createdAtMs: nowMs,
                updatedAtMs: nowMs,
            });
            changeWorkout(operation.workoutId);
            break;
        }

        case 'set-workout-lifecycle': {
            const workout = expectWorkout(operation.workoutId);
            workout.lifecycle = operation.lifecycle;

            if (workout.planId) expectPlan(workout.planId);
            affectPlan(workout.planId);
            changeWorkout(workout.id);
            break;
        }

        case 'delete-workout': {
            const workout = expectWorkout(operation.workoutId);
            workout.lifecycle = 'deleted';
            workout.deletedAtMs = nowMs;

            if (workout.planId) expectPlan(workout.planId);
            affectPlan(workout.planId);
            changeWorkout(workout.id);
            break;
        }

        case 'permanently-delete-workout': {
            const workout = expectWorkout(operation.workoutId, true);

            if (workout.lifecycle !== 'deleted') {
                throw new TrainingScheduleMutationError(
                    'failed-precondition',
                    'Delete the workout before permanently deleting its history.',
                );
            }

            if (workout.planId) expectPlan(workout.planId);
            affectPlan(workout.planId);
            // Plan history must record that this retained root became
            // unavailable. The persisted plan delta keeps the before snapshot
            // and an explicit null after value, while the root and its nested
            // standalone history are removed below.
            changeWorkout(workout.id);
            after.workouts.delete(workout.id);
            after.strengthDetails!.delete(workout.id);
            permanentlyDeletedWorkoutIds.add(workout.id);
            break;
        }
    }

    for (const workoutId of changedWorkoutIds) {
        const workout = after.workouts.get(workoutId);
        const previous = before.workouts.get(workoutId);

        if (!workout) continue;

        if (previous) {
            workout.revision = previous.revision + 1;
            workout.createdAtMs = previous.createdAtMs;
        }

        if (workout.structure.sport === ActivityTypes.StrengthTraining || after.strengthDetails!.has(workout.id)) {
            const details = after.strengthDetails!.get(workout.id);

            if (!details || !strengthProjectionMatchesDetails(workout.structure, details)) {
                throw new TrainingScheduleMutationError('failed-precondition', 'Strength details are missing or mismatched.');
            }
        }

        workout.updatedAtMs = nowMs;
        after.workouts.set(workout.id, parseScheduledWorkoutV1(workout));
    }

    for (const planId of affectedPlanIds) {
        const plan = getPlan(after.plans, planId);
        assertTrainingPlanRestDaysAvailable(plan, after.workouts.values());
        const previous = before.plans.get(planId);

        if (previous) {
            plan.revision = previous.revision + 1;
            plan.createdAtMs = previous.createdAtMs;
        }

        plan.workoutCount = planWorkoutCount(after.workouts, planId);
        plan.updatedAtMs = nowMs;

        if (shouldCheckpointTrainingPlanRevision(plan.revision, bulkOperation)) {
            plan.lastCheckpointRevision = plan.revision;
        } else if (previous) {
            plan.lastCheckpointRevision = previous.lastCheckpointRevision;
        }

        after.plans.set(plan.id, parseTrainingPlanV1(plan));
    }

    after.state = parseTrainingPlanStateV1({
        ...after.state,
        schemaVersion: TRAINING_PLAN_SCHEMA_VERSION,
        revision: before.state.revision + 1,
        currentWorkoutCount: currentWorkoutCount(after.workouts),
        updatedAtMs: nowMs,
    });

    const changedPlans = [...affectedPlanIds].map(planId => cloneValue(getPlan(after.plans, planId)));

    // Bulk operations are observed through the current-data listeners. Keeping
    // hundreds of full workout structures out of the callable response also
    // keeps the idempotency receipt safely below Firestore's document limit.
    const changedWorkouts = bulkOperation
        ? []
        : [...changedWorkoutIds]
            .map(workoutId => after.workouts.get(workoutId))
            .filter((workout): workout is ScheduledWorkoutV1 => Boolean(workout))
            .map(cloneValue);

    const permanentlyDeleted = [...permanentlyDeletedWorkoutIds];

    return {
        response: {
            mutationId: request.mutationId,
            state: cloneValue(after.state),
            plans: sortPlans(changedPlans),
            workouts: sortWorkouts(changedWorkouts),
            removedPlanIds: [],
            permanentlyDeletedWorkoutIds: permanentlyDeleted,
        },
        before,
        after,
        affectedPlanIds: [...affectedPlanIds],
        changedWorkoutIds: [...changedWorkoutIds],
        permanentlyDeletedWorkoutIds: permanentlyDeleted,
        bulkOperation,
    };
}

/** Shared by ordinary mutations and history restores; a skipped session is not scheduled training. */
export function assertTrainingPlanRestDaysAvailable(plan: TrainingPlanV1, workouts: Iterable<ScheduledWorkoutV1>): void {
    const dates = new Set(plan.restDays ?? []);

    if (!dates.size) return;

    for (const workout of workouts) {
        if (workout.planId === plan.id && workout.lifecycle === 'planned' && dates.has(workout.localDate)) {
            throw new TrainingScheduleMutationError('failed-precondition', 'This plan date is a rest day. Remove the rest day or move, skip or remove the planned workout first.');
        }
    }
}
