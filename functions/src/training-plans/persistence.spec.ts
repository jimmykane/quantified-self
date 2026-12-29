import { createHash } from 'node:crypto';
import { ActivityTypes } from '@sports-alliance/sports-lib';
import { gunzipSync } from 'node:zlib';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
    MutateTrainingScheduleRequestV1,
    ScheduledWorkoutV1,
    TrainingPlanV1,
} from '../../../shared/training-plans';
import {
    applyTrainingScheduleMutation,
    createEmptyTrainingPlanState,
    type TrainingScheduleSnapshotV1,
} from './mutation';

const guard = vi.hoisted(() => ({
    result: { shouldSkip: false },
    getUserDeletionGuardStateInTransaction: vi.fn(),
}));

vi.mock('../shared/user-deletion-guard', () => ({
    getUserDeletionGuardStateInTransaction: guard.getUserDeletionGuardStateInTransaction,
}));

import {
    TrainingScheduleBatchWriteLimitError,
    buildTrainingScheduleRevisionWrites,
    hashTrainingScheduleMutationRequest,
    mutateTrainingScheduleBatchForUser,
    mutateTrainingScheduleForUser,
    trainingScheduleDeletionTombstoneDocumentId,
} from './persistence';
import { trainingCleanupJobRef } from './cleanup-job-contract';

const NOW_MS = Date.UTC(2026, 8, 2, 10);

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

interface FakeDocumentData {
    [key: string]: unknown;
}

class FakeDocumentSnapshot {
    constructor(
        readonly ref: FakeDocumentReference,
        private readonly stored: FakeDocumentData | undefined,
    ) {}

    get id(): string { return this.ref.id; }
    get exists(): boolean { return this.stored !== undefined; }
    data(): FakeDocumentData | undefined {
        return this.stored === undefined
            ? undefined
            : JSON.parse(JSON.stringify(this.stored)) as FakeDocumentData;
    }
}

class FakeQuery {
    constructor(
        readonly collectionRef: FakeCollectionReference,
        readonly filter?: { field: string; operator: string; value: unknown },
        readonly limitCount?: number,
    ) {}

    limit(count: number): FakeQuery {
        return new FakeQuery(this.collectionRef, this.filter, count);
    }

    async get(): Promise<{ empty: boolean; docs: FakeDocumentSnapshot[] }> {
        const docs = this.collectionRef.db.querySnapshots(this);

        return { empty: docs.length === 0, docs };
    }
}

class FakeDocumentReference {
    readonly kind = 'document';

    constructor(
        readonly db: FakeFirestore,
        readonly path: string,
    ) {}

    get id(): string { return this.path.split('/').at(-1) ?? ''; }
    collection(id: string): FakeCollectionReference {
        return new FakeCollectionReference(this.db, `${this.path}/${id}`);
    }
}

class FakeCollectionReference extends FakeQuery {
    readonly kind = 'collection';

    constructor(
        readonly db: FakeFirestore,
        readonly path: string,
    ) {
        super(undefined as never);
        this.collectionRef = this;
    }

    override collectionRef: FakeCollectionReference;
    get id(): string { return this.path.split('/').at(-1) ?? ''; }
    doc(id: string): FakeDocumentReference {
        return new FakeDocumentReference(this.db, `${this.path}/${id}`);
    }
    where(field: string, operator: string, value: unknown): FakeQuery {
        return new FakeQuery(this, { field, operator, value });
    }
}

class FakeTransaction {
    constructor(private readonly db: FakeFirestore) {}

    async get(ref: FakeDocumentReference | FakeQuery): Promise<FakeDocumentSnapshot | { docs: FakeDocumentSnapshot[] }> {
        if (ref instanceof FakeDocumentReference) return this.db.documentSnapshot(ref);

        return { docs: this.db.querySnapshots(ref) };
    }

    set(ref: FakeDocumentReference, value: unknown): void {
        this.db.documents.set(ref.path, JSON.parse(JSON.stringify(value)) as FakeDocumentData);
    }

    update(ref: FakeDocumentReference, value: unknown): void {
        const current = this.db.documents.get(ref.path);

        if (!current) throw new Error(`Document does not exist: ${ref.path}`);
        this.db.updatedPaths.push(ref.path);
        this.set(ref, { ...current, ...(value as FakeDocumentData) });
    }

    create(ref: FakeDocumentReference, value: unknown): void {
        if (this.db.documents.has(ref.path)) throw new Error(`Document already exists: ${ref.path}`);
        this.set(ref, value);
    }

    delete(ref: FakeDocumentReference): void {
        this.db.documents.delete(ref.path);
    }
}

class FakeFirestore {
    readonly documents = new Map<string, FakeDocumentData>();
    readonly updatedPaths: string[] = [];
    transactionCount = 0;
    readonly recursiveDelete = vi.fn(async (ref: FakeDocumentReference) => {
        for (const path of [...this.documents.keys()]) {
            if (path === ref.path || path.startsWith(`${ref.path}/`)) this.documents.delete(path);
        }
    });

    collection(id: string): FakeCollectionReference {
        return new FakeCollectionReference(this, id);
    }

    async runTransaction<T>(handler: (transaction: FakeTransaction) => Promise<T>): Promise<T> {
        this.transactionCount += 1;

        return handler(new FakeTransaction(this));
    }

    documentSnapshot(ref: FakeDocumentReference): FakeDocumentSnapshot {
        return new FakeDocumentSnapshot(ref, this.documents.get(ref.path));
    }

    querySnapshots(query: FakeQuery): FakeDocumentSnapshot[] {
        const prefix = `${query.collectionRef.path}/`;

        return [...this.documents.entries()]
            .filter(([path]) => path.startsWith(prefix) && !path.slice(prefix.length).includes('/'))
            .filter(([, value]) => {
                if (!query.filter) return true;

                if (query.filter.operator === 'in' && Array.isArray(query.filter.value)) {
                    return query.filter.value.includes(value[query.filter.field]);
                }

                if (query.filter.operator === '==') return value[query.filter.field] === query.filter.value;

                return false;
            })
            .slice(0, query.limitCount)
            .map(([path, value]) => new FakeDocumentSnapshot(new FakeDocumentReference(this, path), value));
    }

    seed(path: string, value: unknown): void {
        this.documents.set(path, JSON.parse(JSON.stringify(value)) as FakeDocumentData);
    }

    read(path: string): FakeDocumentData | undefined {
        return this.documents.get(path);
    }
}

function plan(overrides: Partial<TrainingPlanV1> = {}): TrainingPlanV1 {
    return {
        schemaVersion: 1,
        id: 'plan-1',
        name: 'Plan one',
        lifecycle: 'active',
        startLocalDate: '2026-09-01',
        endLocalDate: '2026-09-30',
        revision: 3,
        lastCheckpointRevision: 1,
        workoutCount: 1,
        createdAtMs: 1,
        updatedAtMs: 2,
        ...overrides,
    };
}

function workout(overrides: Partial<ScheduledWorkoutV1> = {}): ScheduledWorkoutV1 {
    return {
        schemaVersion: 1,
        id: 'workout-1',
        planId: null,
        localDate: '2026-09-02',
        lifecycle: 'planned',
        title: 'Steady run',
        structure: STRUCTURE,
        revision: 2,
        createdAtMs: 1,
        updatedAtMs: 2,
        ...overrides,
    };
}

function request(
    operation: MutateTrainingScheduleRequestV1['operation'],
    expectedRevisions: MutateTrainingScheduleRequestV1['expectedRevisions'] = [],
    mutationId = `mutation-${operation.kind}`,
): MutateTrainingScheduleRequestV1 {
    return {
        mutationId,
        expectedRevisions: [
            { scope: 'state', id: 'current', revision: 0 },
            ...expectedRevisions,
        ],
        operation,
    };
}

describe('training schedule revision writes', () => {
    it('creates complete standalone snapshots for both sides of a scope transfer', () => {
        const sourcePlan = plan();
        const scheduled = workout({ planId: sourcePlan.id });

        const snapshot: TrainingScheduleSnapshotV1 = {
            state: {
                ...createEmptyTrainingPlanState(),
                activePlanId: sourcePlan.id,
                revision: 1,
                currentWorkoutCount: 1,
            },
            plans: new Map([[sourcePlan.id, sourcePlan]]),
            workouts: new Map([[scheduled.id, scheduled]]),
        };

        const moveRequest: MutateTrainingScheduleRequestV1 = {
            mutationId: 'detach',
            expectedRevisions: [
                { scope: 'state', id: 'current', revision: 1 },
                { scope: 'plan', id: sourcePlan.id, revision: sourcePlan.revision },
                { scope: 'workout', id: scheduled.id, revision: scheduled.revision },
            ],
            operation: {
                kind: 'move-workout',
                workoutId: scheduled.id,
                planId: null,
                localDate: '2026-09-03',
                confirmPlanRangeExtension: false,
            },
        };

        const applied = applyTrainingScheduleMutation(snapshot, moveRequest, NOW_MS);
        const revisions = buildTrainingScheduleRevisionWrites(applied, moveRequest, NOW_MS);

        expect(revisions.planRevisions.get(sourcePlan.id)?.delta).toMatchObject({
            workoutCount: 1,
            workoutChunkCount: 1,
            workoutEncoding: 'gzip-json-base64-v1',
        });

        const encodedDelta = (revisions.planRevisionChunks.get(sourcePlan.id) ?? [])
            .filter(chunk => chunk.kind === 'delta-workouts')
            .map(chunk => chunk.payloadBase64)
            .join('');

        const workoutDeltas = JSON.parse(
            gunzipSync(Buffer.from(encodedDelta, 'base64')).toString('utf8'),
        ) as unknown[];

        expect(workoutDeltas).toEqual([expect.objectContaining({
            workoutId: scheduled.id,
            before: expect.objectContaining({ planId: sourcePlan.id }),
            after: expect.objectContaining({ planId: null }),
        })]);
        expect(revisions.standaloneWorkoutRevisions.get(scheduled.id)?.snapshot).toMatchObject({
            id: scheduled.id,
            planId: null,
        });
    });

    it('writes the complete plan state in first and bulk checkpoints', () => {
        const newPlanRequest = request({
            kind: 'create-plan',
            planId: 'plan-new',
            name: 'New plan',
            startLocalDate: '2026-09-01',
            endLocalDate: '2026-09-30',
            activate: false,
        });

        const snapshot: TrainingScheduleSnapshotV1 = {
            state: createEmptyTrainingPlanState(),
            plans: new Map(),
            workouts: new Map(),
        };

        const applied = applyTrainingScheduleMutation(snapshot, newPlanRequest, NOW_MS);

        const revision = buildTrainingScheduleRevisionWrites(applied, newPlanRequest, NOW_MS)
            .planRevisions.get('plan-new');

        expect(revision).toMatchObject({
            revision: 1,
            checkpointRevision: 1,
            checkpoint: {
                plan: { id: 'plan-new' },
                workoutCount: 0,
                workoutChunkCount: 0,
                workoutEncoding: 'gzip-json-base64-v1',
            },
        });

        const existingPlan = plan();
        const scheduled = workout({ planId: existingPlan.id });

        const bulkSnapshot: TrainingScheduleSnapshotV1 = {
            state: {
                ...createEmptyTrainingPlanState(),
                activePlanId: existingPlan.id,
                revision: 1,
                currentWorkoutCount: 1,
            },
            plans: new Map([[existingPlan.id, existingPlan]]),
            workouts: new Map([[scheduled.id, scheduled]]),
        };

        const shiftRequest: MutateTrainingScheduleRequestV1 = {
            mutationId: 'bulk-shift',
            expectedRevisions: [
                { scope: 'state', id: 'current', revision: 1 },
                { scope: 'plan', id: existingPlan.id, revision: existingPlan.revision },
            ],
            operation: { kind: 'shift-plan', planId: existingPlan.id, days: 1 },
        };

        const shifted = applyTrainingScheduleMutation(bulkSnapshot, shiftRequest, NOW_MS);
        const shiftedWrites = buildTrainingScheduleRevisionWrites(shifted, shiftRequest, NOW_MS);
        expect(shiftedWrites.planRevisions.get(existingPlan.id)?.checkpoint).toMatchObject({
            workoutCount: 1,
            workoutChunkCount: 1,
        });

        const checkpointPayload = shiftedWrites.planRevisionChunks.get(existingPlan.id)
            ?.filter(chunk => chunk.kind === 'checkpoint-workouts')
            .map(chunk => chunk.payloadBase64)
            .join('') ?? '';

        expect(JSON.parse(
            gunzipSync(Buffer.from(checkpointPayload, 'base64')).toString('utf8'),
        )).toEqual([expect.objectContaining({ id: scheduled.id, localDate: '2026-09-03' })]);
    });

    it('hashes canonical request content independently of object key order', () => {
        const first = request({
            kind: 'rename-plan', planId: 'plan-1', name: 'Updated',
        }, [{ scope: 'plan', id: 'plan-1', revision: 1 }]);

        const second = {
            operation: { name: 'Updated', planId: 'plan-1', kind: 'rename-plan' as const },
            expectedRevisions: first.expectedRevisions.map(item => ({
                revision: item.revision, id: item.id, scope: item.scope,
            })),
            mutationId: first.mutationId,
        };

        expect(hashTrainingScheduleMutationRequest(first)).toBe(hashTrainingScheduleMutationRequest(second));
    });
});

describe('mutateTrainingScheduleForUser persistence', () => {
    let db: FakeFirestore;

    beforeEach(() => {
        vi.clearAllMocks();
        db = new FakeFirestore();
        guard.result = { shouldSkip: false };
        guard.getUserDeletionGuardStateInTransaction.mockImplementation(async () => guard.result);
    });

    it('shifts 400 structured workouts with scalar patches and one canonical revision', async () => {
        const largeStructure = { ...STRUCTURE, nodes: Array.from({ length: 100 }, (_, index) => ({
            kind: 'step' as const, id: `step-${index}`, purpose: 'work' as const,
            ending: { kind: 'time' as const, seconds: 30 }, targets: [],
            note: 'High-complexity workout segment. '.repeat(14).slice(0, 490),
        })) };

        db.seed('users/user-1/trainingPlanState/current', {
            ...createEmptyTrainingPlanState(), activePlanId: 'plan-1', revision: 1, currentWorkoutCount: 400,
        });
        db.seed('users/user-1/trainingPlans/plan-1', plan({ workoutCount: 400 }));

        for (let index = 0; index < 400; index += 1) {
            const id = `workout-${`${index}`.padStart(3, '0')}`;
            db.seed(`users/user-1/scheduledWorkouts/${id}`, workout({ id, planId: 'plan-1', structure: largeStructure }));
        }

        const shift: MutateTrainingScheduleRequestV1 = {
            mutationId: 'shift-400',
            expectedRevisions: [
                { scope: 'state', id: 'current', revision: 1 },
                { scope: 'plan', id: 'plan-1', revision: 3 },
            ],
            operation: { kind: 'shift-plan', planId: 'plan-1', days: 1 },
        };

        const first = await mutateTrainingScheduleForUser('user-1', shift, { db: db as never, nowMs: NOW_MS });
        const retry = await mutateTrainingScheduleForUser('user-1', shift, { db: db as never, nowMs: NOW_MS + 1 });
        expect(retry).toEqual(first);
        expect(first.state.revision).toBe(2);
        expect(db.updatedPaths.filter(path => /^users\/user-1\/scheduledWorkouts\/workout-/.test(path))).toHaveLength(400);
        expect(db.read('users/user-1/scheduledWorkouts/workout-399')).toMatchObject({ localDate: '2026-09-03', revision: 3 });
    });

    it('stages high-entropy shift history before one current-schedule commit', async () => {
        db.seed('users/user-1/trainingPlanState/current', {
            ...createEmptyTrainingPlanState(), activePlanId: 'plan-1', revision: 1, currentWorkoutCount: 400,
        });
        db.seed('users/user-1/trainingPlans/plan-1', plan({ workoutCount: 400 }));

        for (let index = 0; index < 400; index += 1) {
            const id = `workout-${`${index}`.padStart(3, '0')}`;

            const structure = { ...STRUCTURE, nodes: Array.from({ length: 100 }, (_, step) => ({
                kind: 'step' as const, id: `step-${step}`, purpose: 'work' as const,
                ending: { kind: 'time' as const, seconds: 30 }, targets: [],
                note: Array.from({ length: 3 }, (_, part) => createHash('sha256')
                    .update(`${index}:${step}:${part}`).digest('hex')).join(''),
            })) };

            db.seed(`users/user-1/scheduledWorkouts/${id}`, workout({ id, planId: 'plan-1', structure }));
        }

        const shift: MutateTrainingScheduleRequestV1 = {
            mutationId: 'oversized-shift',
            expectedRevisions: [
                { scope: 'state', id: 'current', revision: 1 },
                { scope: 'plan', id: 'plan-1', revision: 3 },
            ],
            operation: { kind: 'shift-plan', planId: 'plan-1', days: 1 },
        };

        const batchError = await mutateTrainingScheduleBatchForUser('user-1', [shift, {
            mutationId: 'rename-after-oversized-shift',
            expectedRevisions: [
                { scope: 'state', id: 'current', revision: 2 },
                { scope: 'plan', id: 'plan-1', revision: 4 },
            ],
            operation: { kind: 'rename-plan', planId: 'plan-1', name: 'Shifted plan' },
        }], { db: db as never, nowMs: NOW_MS }).catch(error => error);

        expect(batchError).toBeInstanceOf(TrainingScheduleBatchWriteLimitError);
        expect(db.read('users/user-1/trainingPlanState/current')).toMatchObject({ revision: 1 });
        expect(db.read('users/user-1/trainingPlans/plan-1')).toMatchObject({ revision: 3 });
        expect(db.read('users/user-1/scheduledWorkouts/workout-399')).toMatchObject({ localDate: '2026-09-02' });
        expect(db.updatedPaths).toEqual([]);
        expect(db.read('users/user-1/trainingPlans/plan-1/revisions/0000000004')).toBeUndefined();

        const shifted = await mutateTrainingScheduleForUser('user-1', shift, { db: db as never, nowMs: NOW_MS });
        expect(shifted.state.revision).toBe(2);
        expect(db.read('users/user-1/scheduledWorkouts/workout-399'))
            .toMatchObject({ localDate: '2026-09-03', revision: 3 });
        expect(db.read('users/user-1/trainingPlans/plan-1/revisions/0000000004'))
            .toMatchObject({ mutationId: shift.mutationId, revision: 4 });
        expect(db.read('users/user-1/trainingPlanState/current/planDeletionLocks/_bulk_shift')).toBeUndefined();
        expect(await mutateTrainingScheduleForUser('user-1', shift, { db: db as never, nowMs: NOW_MS + 1 }))
            .toEqual(shifted);
    }, 20_000);

    it('persists colors in current plans, history and exact retry receipts without touching workouts', async () => {
        const created = await mutateTrainingScheduleForUser('user-1', request({
            kind: 'create-plan', planId: 'plan-1', name: 'Colored plan', color: 'blue',
            startLocalDate: '2026-09-01', endLocalDate: '2026-09-30', activate: false,
        }), { db: db as never, nowMs: NOW_MS });

        expect(created.plans[0].color).toBe('blue');

        const change = { ...request({ kind: 'set-plan-color', planId: 'plan-1', color: 'purple' }),
            expectedRevisions: [{ scope: 'state' as const, id: 'current', revision: 1 },
                { scope: 'plan' as const, id: 'plan-1', revision: 1 }] };

        const first = await mutateTrainingScheduleForUser('user-1', change, { db: db as never, nowMs: NOW_MS + 1 });
        const retry = await mutateTrainingScheduleForUser('user-1', change, { db: db as never, nowMs: NOW_MS + 2 });
        expect(retry).toEqual(first);
        expect(db.read('users/user-1/trainingPlans/plan-1')).toMatchObject({ color: 'purple', revision: 2 });
        expect(db.read('users/user-1/trainingPlans/plan-1/revisions/0000000002')).toMatchObject({
            operationKind: 'set-plan-color', delta: { planBefore: { color: 'blue' }, planAfter: { color: 'purple' } },
        });
        expect(first.workouts).toEqual([]);
        expect([...db.documents.keys()].some(path => path.includes('/scheduledWorkouts/'))).toBe(false);
    });

    it('persists chained schedule changes and proposal progress in one transaction', async () => {
        db.seed('users/user-1/trainingMcpProposals/proposal-1', { status: 'applying' });

        const create = request({
            kind: 'create-plan',
            planId: 'plan-batch',
            name: 'Original name',
            startLocalDate: '2026-09-01',
            endLocalDate: '2026-09-30',
            activate: false,
        }, [], 'batch-create');

        const rename: MutateTrainingScheduleRequestV1 = {
            mutationId: 'batch-rename',
            expectedRevisions: [
                { scope: 'state', id: 'current', revision: 1 },
                { scope: 'plan', id: 'plan-batch', revision: 1 },
            ],
            operation: { kind: 'rename-plan', planId: 'plan-batch', name: 'Final name' },
        };

        const responses = await mutateTrainingScheduleBatchForUser('user-1', [create, rename], {
            db: db as never,
            nowMs: NOW_MS,
            additionalWriteBudget: 1,
            transactionPostcondition: transaction => {
                transaction.update(
                    db.collection('users').doc('user-1').collection('trainingMcpProposals').doc('proposal-1') as never,
                    { status: 'batched' },
                );
            },
        });

        expect(db.transactionCount).toBe(1);
        expect(responses).toHaveLength(2);
        expect(db.read('users/user-1/trainingPlanState/current')).toMatchObject({ revision: 2 });
        expect(db.read('users/user-1/trainingPlans/plan-batch')).toMatchObject({ name: 'Final name', revision: 2 });
        expect(db.read('users/user-1/trainingPlans/plan-batch/revisions/0000000001')).toMatchObject({
            operationKind: 'create-plan',
        });
        expect(db.read('users/user-1/trainingPlans/plan-batch/revisions/0000000002')).toMatchObject({
            operationKind: 'rename-plan',
        });
        expect(db.read('users/user-1/trainingMcpProposals/proposal-1')).toMatchObject({ status: 'batched' });
    });

    it('persists current state, a standalone snapshot, and an internal idempotency receipt', async () => {
        const mutation = request({
            kind: 'create-workout',
            workoutId: 'standalone-1',
            planId: null,
            localDate: '2026-09-03',
            title: 'Standalone run',
            structure: STRUCTURE,
            confirmPlanRangeExtension: false,
        });

        const response = await mutateTrainingScheduleForUser('user-1', mutation, {
            db: db as never,
            nowMs: NOW_MS,
        });

        expect(response.workouts).toEqual([expect.objectContaining({ id: 'standalone-1', planId: null })]);
        expect(db.read('users/user-1/trainingPlanState/current')).toMatchObject({
            revision: 1,
            currentWorkoutCount: 1,
        });
        expect(db.read('users/user-1/scheduledWorkouts/standalone-1')).toMatchObject({ revision: 1 });
        expect(db.read('users/user-1/scheduledWorkouts/standalone-1/revisions/0000000001')).toMatchObject({
            operationKind: 'create-workout',
            snapshot: { id: 'standalone-1' },
        });
        expect(db.read('users/user-1/trainingPlanState/current/mutationReceipts/mutation-create-workout'))
            .toMatchObject({ requestHash: hashTrainingScheduleMutationRequest(mutation) });
    });

    it('keeps a 25 m Swimming workout on a paused test plan without activating it', async () => {
        await mutateTrainingScheduleForUser('user-1', request({
            kind: 'create-plan', planId: 'pool-test', name: 'Pool test',
            startLocalDate: '2026-09-24', endLocalDate: '2026-10-01', activate: false,
        }), { db: db as never, nowMs: NOW_MS });

        const mutation: MutateTrainingScheduleRequestV1 = {
            ...request({
                kind: 'create-workout', workoutId: 'pool-25m', planId: 'pool-test',
                localDate: '2026-09-24', title: 'Pool swim QA — 25 m step',
                structure: { version: 1, sport: ActivityTypes.Swimming, nodes: [{
                    kind: 'step', id: 'length', purpose: 'work',
                    ending: { kind: 'distance', meters: 25 }, targets: [],
                }] },
                confirmPlanRangeExtension: false,
            }),
            expectedRevisions: [
                { scope: 'state', id: 'current', revision: 1 },
                { scope: 'plan', id: 'pool-test', revision: 1 },
            ],
        };

        await mutateTrainingScheduleForUser('user-1', mutation, { db: db as never, nowMs: NOW_MS + 1 });

        expect(db.read('users/user-1/trainingPlans/pool-test')).toMatchObject({ lifecycle: 'paused', workoutCount: 1 });
        expect(db.read('users/user-1/trainingPlanState/current')).toMatchObject({ activePlanId: null });
        expect(db.read('users/user-1/scheduledWorkouts/pool-25m')).toMatchObject({
            planId: 'pool-test', structure: { sport: ActivityTypes.Swimming,
                nodes: [{ ending: { kind: 'distance', meters: 25 } }] },
        });
    });

    it('returns the stored response for exact retries without creating another revision', async () => {
        const mutation = request({
            kind: 'create-workout',
            workoutId: 'standalone-1',
            planId: null,
            localDate: '2026-09-03',
            title: 'Standalone run',
            structure: STRUCTURE,
            confirmPlanRangeExtension: false,
        });

        const first = await mutateTrainingScheduleForUser('user-1', mutation, { db: db as never, nowMs: NOW_MS });
        const second = await mutateTrainingScheduleForUser('user-1', mutation, { db: db as never, nowMs: NOW_MS + 100 });

        expect(second).toEqual(first);
        expect(db.read('users/user-1/trainingPlanState/current')).toMatchObject({ revision: 1 });
        expect([...db.documents.keys()].filter(path => path.includes('/revisions/'))).toHaveLength(1);
    });

    it('rejects mutation-ID reuse with different content', async () => {
        const first = request({
            kind: 'create-plan',
            planId: 'plan-1',
            name: 'First',
            startLocalDate: '2026-09-01',
            endLocalDate: '2026-09-30',
            activate: false,
        }, [], 'same-id');

        await mutateTrainingScheduleForUser('user-1', first, { db: db as never, nowMs: NOW_MS });

        const reused = {
            ...first,
            operation: { ...first.operation, name: 'Different' },
        } as MutateTrainingScheduleRequestV1;

        await expect(mutateTrainingScheduleForUser('user-1', reused, { db: db as never, nowMs: NOW_MS + 1 }))
            .rejects.toMatchObject({ code: 'failed-precondition' });
    });

    it('rechecks account deletion inside the transaction before every write', async () => {
        guard.result = { shouldSkip: true };

        const mutation = request({
            kind: 'create-plan',
            planId: 'plan-1',
            name: 'Blocked',
            startLocalDate: '2026-09-01',
            endLocalDate: '2026-09-30',
            activate: false,
        });

        await expect(mutateTrainingScheduleForUser('user-1', mutation, { db: db as never, nowMs: NOW_MS }))
            .rejects.toMatchObject({ code: 'failed-precondition' });
        expect(db.documents.size).toBe(0);
    });

    it('runs caller authority inside the same transaction before writing or replaying a receipt', async () => {
        let authorized = false;

        const transactionPrecondition = vi.fn(async () => {
            if (!authorized) throw new Error('grant revoked');
        });

        const mutation = request({
            kind: 'create-plan',
            planId: 'plan-1',
            name: 'Blocked',
            startLocalDate: '2026-09-01',
            endLocalDate: '2026-09-30',
            activate: false,
        });

        await expect(mutateTrainingScheduleForUser('user-1', mutation, {
            db: db as never,
            nowMs: NOW_MS,
            transactionPrecondition,
        })).rejects.toThrow('grant revoked');
        expect(transactionPrecondition).toHaveBeenCalledTimes(1);
        expect(db.documents.size).toBe(0);

        authorized = true;
        await mutateTrainingScheduleForUser('user-1', mutation, {
            db: db as never,
            nowMs: NOW_MS,
            transactionPrecondition,
        });
        authorized = false;
        await expect(mutateTrainingScheduleForUser('user-1', mutation, {
            db: db as never,
            nowMs: NOW_MS + 1,
            transactionPrecondition,
        })).rejects.toThrow('grant revoked');
        expect(transactionPrecondition).toHaveBeenCalledTimes(3);
    });

    it('fences all schedule mutations while a resumable plan deletion is active', async () => {
        db.seed('users/user-1/trainingPlanState/current/planDeletionLocks/plan-1', {
            schemaVersion: 1,
            mutationId: 'delete-plan-1',
        });

        const mutation = request({
            kind: 'create-workout',
            workoutId: 'standalone-1',
            planId: null,
            localDate: '2026-09-03',
            title: 'Blocked standalone run',
            structure: STRUCTURE,
            confirmPlanRangeExtension: false,
        });

        await expect(mutateTrainingScheduleForUser('user-1', mutation, { db: db as never, nowMs: NOW_MS }))
            .rejects.toThrow('plan deletion is in progress');
        expect(db.read('users/user-1/scheduledWorkouts/standalone-1')).toBeUndefined();
    });

    it('recursively removes a permanently deleted workout history after the atomic receipt', async () => {
        const deletedWorkout = workout({ lifecycle: 'deleted', deletedAtMs: NOW_MS - 1 });
        db.seed('users/user-1/trainingPlanState/current', {
            ...createEmptyTrainingPlanState(), revision: 2,
        });
        db.seed(`users/user-1/scheduledWorkouts/${deletedWorkout.id}`, deletedWorkout);
        db.seed(`users/user-1/scheduledWorkouts/${deletedWorkout.id}/revisions/0000000002`, {
            revision: 2,
        });
        db.seed(`users/user-1/trainingWorkoutCompletions/${deletedWorkout.id}`, {
            schemaVersion: 1,
            workoutId: deletedWorkout.id,
        });
        db.seed(`users/user-1/trainingWorkoutCompletions/${deletedWorkout.id}/evidence/provider`, {
            privateMarker: true,
        });
        db.seed('users/user-1/trainingActivityCompletionLinks/activity-link', {
            workoutId: deletedWorkout.id,
        });

        const mutation: MutateTrainingScheduleRequestV1 = {
            mutationId: 'permanent-delete',
            expectedRevisions: [
                { scope: 'state', id: 'current', revision: 2 },
                { scope: 'workout', id: deletedWorkout.id, revision: deletedWorkout.revision },
            ],
            operation: {
                kind: 'permanently-delete-workout',
                workoutId: deletedWorkout.id,
                confirmPermanentDeletion: true,
            },
        };

        await mutateTrainingScheduleForUser('user-1', mutation, { db: db as never, nowMs: NOW_MS });

        expect(db.recursiveDelete).toHaveBeenCalledWith(expect.objectContaining({
            path: `users/user-1/scheduledWorkouts/${deletedWorkout.id}`,
        }));
        expect(db.recursiveDelete).toHaveBeenCalledWith(expect.objectContaining({
            path: `users/user-1/trainingWorkoutCompletions/${deletedWorkout.id}`,
        }));
        expect(db.read(`users/user-1/scheduledWorkouts/${deletedWorkout.id}`)).toBeUndefined();
        expect(db.read(`users/user-1/scheduledWorkouts/${deletedWorkout.id}/revisions/0000000002`)).toBeUndefined();
        expect(db.read(`users/user-1/trainingWorkoutCompletions/${deletedWorkout.id}`)).toBeUndefined();
        expect(db.read(`users/user-1/trainingWorkoutCompletions/${deletedWorkout.id}/evidence/provider`)).toBeUndefined();
        expect(db.read('users/user-1/trainingActivityCompletionLinks/activity-link')).toBeUndefined();
        expect(db.recursiveDelete).toHaveBeenCalledWith(expect.objectContaining({
            path: 'users/user-1/trainingActivityCompletionLinks/activity-link',
        }));
        const tombstoneId = trainingScheduleDeletionTombstoneDocumentId('workout', deletedWorkout.id);
        expect(db.read(`users/user-1/trainingPlanState/current/deletionTombstones/${tombstoneId}`)).toMatchObject({
            entityKind: 'workout',
            entityIdHash: tombstoneId,
            mutationId: mutation.mutationId,
        });

        const recreate = request({
            kind: 'create-workout',
            workoutId: deletedWorkout.id,
            planId: null,
            localDate: '2026-09-04',
            title: 'Must not be recreated',
            structure: STRUCTURE,
            confirmPlanRangeExtension: false,
        });

        recreate.expectedRevisions[0].revision = 3;
        await expect(mutateTrainingScheduleForUser('user-1', recreate, {
            db: db as never,
            nowMs: NOW_MS + 1,
        })).rejects.toMatchObject({ code: 'already-exists' });
    });

    it('keeps a durable workout cleanup job after a post-commit recursive failure', async () => {
        const deletedWorkout = workout({ lifecycle: 'deleted', deletedAtMs: NOW_MS - 1 });
        db.seed('users/user-1/trainingPlanState/current', { ...createEmptyTrainingPlanState(), revision: 2 });
        db.seed(`users/user-1/scheduledWorkouts/${deletedWorkout.id}`, deletedWorkout);
        db.seed(`users/user-1/scheduledWorkouts/${deletedWorkout.id}/revisions/0000000002`, { revision: 2 });

        const mutation: MutateTrainingScheduleRequestV1 = {
            mutationId: 'cleanup-retry',
            expectedRevisions: [
                { scope: 'state', id: 'current', revision: 2 },
                { scope: 'workout', id: deletedWorkout.id, revision: deletedWorkout.revision },
            ],
            operation: { kind: 'permanently-delete-workout', workoutId: deletedWorkout.id, confirmPermanentDeletion: true },
        };

        db.recursiveDelete.mockRejectedValueOnce(new Error('temporary cleanup failure'));
        await expect(mutateTrainingScheduleForUser('user-1', mutation, { db: db as never, nowMs: NOW_MS }))
            .rejects.toThrow('temporary cleanup failure');
        const jobPath = trainingCleanupJobRef(db as never, 'user-1', 'workout', deletedWorkout.id).path;
        expect(db.read(jobPath)).toMatchObject({ mutationId: mutation.mutationId, kind: 'workout' });
        expect(db.read(`users/user-1/scheduledWorkouts/${deletedWorkout.id}/revisions/0000000002`)).toBeDefined();
        expect(db.read('users/user-1/trainingPlanState/current/mutationReceipts/cleanup-retry')).toBeDefined();
        await expect(mutateTrainingScheduleForUser('user-1', mutation, { db: db as never, nowMs: NOW_MS + 1 }))
            .resolves.toMatchObject({ mutationId: mutation.mutationId });
        expect(db.read(jobPath)).toBeUndefined();
    });
});
