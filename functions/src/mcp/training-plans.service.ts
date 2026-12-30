import { wahooHasFractionalMinutes, WAHOO_WHOLE_MINUTE_ISSUE } from '../../../shared/wahoo-workout-sports';
import { plannedWorkoutSportAliasV1 } from '../../../shared/planned-workout-sport-aliases';
import * as admin from 'firebase-admin';
import { analyzeWorkoutStructureV1, WorkoutAnalysisArithmeticError } from '../../../shared/planned-workout-analysis';
import { formatWorkoutAnalysisSummaryV1 } from '../../../shared/planned-workout-analysis-display';
import { FieldPath } from 'firebase-admin/firestore';
import { z } from 'zod';
import type { UserUnitSettingsInterface } from '@sports-alliance/sports-lib';
import { ActivityTypes } from '@sports-alliance/sports-lib';
import { hasGarminPowerAveragingV1, hasGarminPowerZoneTargetV1, formatWorkoutStepV1, parseWorkoutStructureV1, hasAuthoredEarlyLapV1, type WorkoutStructureV1 } from '../../../shared/planned-workout';
import { buildTrainingDeliverySummaries } from '../../../shared/training-delivery-summary';
import { assessPlannedWorkoutProviderMappingV1, PLANNED_WORKOUT_PROVIDER_IDS,
  type PlannedWorkoutProviderId } from '../../../shared/planned-workout-providers';
import { parseTrainingWorkoutCompletionV1 } from '../../../shared/training-workout-completion';
import { isStrengthWorkoutSportV1, parseStrengthWorkoutDetailsV1, strengthProjectionMatchesDetails, type StrengthWorkoutDetailsV1 } from '../../../shared/strength-workout';
import { parseWorkoutLibraryItemV1 } from '../../../shared/workout-library';
import { parseTrainingPlanPhasesV1, parseTrainingPlanRestDays, validateTrainingPlanDateRange, validateTrainingPlanPhaseRange } from '../../../shared/training-plans';
import { isUserDeletionTombstoneActive } from '../shared/user-deletion-guard';
import { TRAINING_REST_DAYS_COLLECTION, parseTrainingRestDayV1 } from '../../../shared/training-rest-days';
import { TRAINING_PLANS_SCOPE, TRAINING_READ_INPUTS, TRAINING_READ_OUTPUTS, TRAINING_RECIPE_SCHEMA,
  TRAINING_RECIPE_WITH_POOL_SCHEMA, TRAINING_RECIPE_WITH_EARLY_LAP_SCHEMA, TRAINING_RECIPE_WITH_GARMIN_ZONES_SCHEMA,
  trainingDate, type TrainingReadResult, type TrainingReadTool } from './training-plans.schemas';

export const TRAINING_READ_LIMITS = { page: 25, scan: 1000, inputBytes: 2 * 1024 * 1024,
  responseBytes: 256 * 1024, singleRecordBytes: 128 * 1024, syncRecords: 1600 } as const;

const FIRST_PARTY_ASSISTANT_CONNECTION_ID = 'first-party-assistant-v1';

const isFirstPartyAssistantConnection = (connectionId: string) => connectionId === FIRST_PARTY_ASSISTANT_CONNECTION_ID
  || connectionId.startsWith(`${FIRST_PARTY_ASSISTANT_CONNECTION_ID}:`);

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
const count = z.number().int().nonnegative().safe();

const planSchema = z.strictObject({ schemaVersion: z.literal(1), name: z.string().min(1).max(120),
  lifecycle: z.enum(['active', 'paused', 'archived']), startLocalDate: trainingDate, endLocalDate: trainingDate,
  revision: count, workoutCount: count.max(400), color: z.string().max(32).optional(), createdAtMs: count, updatedAtMs: count });

const workoutSchema = z.strictObject({ schemaVersion: z.literal(1), planId: id.nullable(), localDate: trainingDate,
  lifecycle: z.enum(['planned', 'skipped', 'deleted']), title: z.string().min(1).max(120), revision: count,
  createdAtMs: count, updatedAtMs: count });

const settingSchema = z.strictObject({ scope: z.enum(['plan', 'workout']), scopeId: id,
  provider: z.enum(PLANNED_WORKOUT_PROVIDER_IDS), enabled: z.boolean(), suppressed: z.boolean(),
  timeZone: z.string().max(100), destinationKey: z.string().max(256), associationPlanId: id.nullable(), updatedAtMs: count });

const statusSchema = z.strictObject({ workoutId: id, planId: id.nullable(), provider: z.enum(PLANNED_WORKOUT_PROVIDER_IDS),
  status: z.enum(['pending', 'delivered', 'removed', 'stopped', 'paused_plan', 'paused_pro', 'provider_unavailable',
    'reconnect_required', 'connection_repair', 'fresh_consent_required', 'outside_horizon', 'past', 'completed',
    'unsupported', 'approval_required', 'retrying', 'needs_attention', 'failed']),
  differsFromQS: z.boolean(), hasRemoteCopy: z.boolean(), timeZone: z.string().max(100),
  lastAttemptAtMs: count.nullable(), lastAcceptedAtMs: count.nullable(), updatedAtMs: count });

const completionSchema = z.strictObject({ schemaVersion: z.literal(1), workoutId: id, planId: id.nullable(),
  provider: z.enum(PLANNED_WORKOUT_PROVIDER_IDS), matchMethod: z.enum(['provider_marker', 'manual_confirmation']),
  eventId: z.string().min(1).max(1500), activityId: z.string().min(1).max(1500).nullable(),
  sourceSessionIndex: count.nullable(), activityStartAtMs: count.nullable(), scheduledLocalDate: trainingDate,
  workoutRevisionAtLink: count.positive(), timing: z.enum(['on_date', 'early', 'late', 'unknown']),
  linkedAtMs: count, updatedAtMs: count });

type Collection = 'trainingPlans' | 'scheduledWorkouts' | 'workoutLibrary' | 'trainingDeliverySettings' | 'trainingDeliveryStatuses'
  | 'trainingWorkoutCompletions';

const MASKS: Record<Collection, string[]> = { trainingPlans: Object.keys(planSchema.shape),
  scheduledWorkouts: Object.keys(workoutSchema.shape), workoutLibrary: ['schemaVersion', 'title', 'status',
    'revision', 'createdAtMs', 'updatedAtMs'], trainingDeliverySettings: Object.keys(settingSchema.shape),
  trainingDeliveryStatuses: Object.keys(statusSchema.shape), trainingWorkoutCompletions: Object.keys(completionSchema.shape) };

interface Document { id: string; data: Record<string, unknown> }

type Filter = { field: 'planId' | 'workoutId' | 'scopeId' | 'associationPlanId'; value: string | null };

interface WorkoutDateCursor { localDate: string; id: string }

interface State { revision: number; activePlanId: string | null; libraryRevision?: number; accessGeneration?: string }

export interface TrainingReadView {
  calendarRestDays?(startDate: string, endDate: string): Promise<Document[]>;
  getPlanRestDays?(id: string): Promise<Document | null>;
  getPlanPhases?(id: string): Promise<Document | null>;
  get(collection: Collection, id: string, structure?: boolean): Promise<Document | null>;
  getStrengthDetails?(workoutId: string): Promise<Document | null>;
  page(collection: Collection, after: string | null, limit: number, filter?: Filter): Promise<Document[]>;
  workoutDatePage(startDate: string, endDate: string, after: WorkoutDateCursor | null, limit: number): Promise<Document[]>;
  units(): Promise<UserUnitSettingsInterface | null>;
}

export interface TrainingReads {
  /** Fresh, masked deletion + plan-deletion fence and schedule revision. */
  state(uid: string, connectionId: string): Promise<State>;
  snapshot<T>(uid: string, read: (view: TrainingReadView) => Promise<T>): Promise<T>;
}

export interface TrainingReadCodec {
  encode(value: Record<string, unknown>, uid: string, connectionId: string): string;
  decode(value: string, uid: string, connectionId: string): Record<string, unknown>;
  encodeActivity?(value: { activityId: string; eventId: string }, uid: string, connectionId: string): string;
}

export class TrainingReadError extends Error {
  constructor(readonly code: 'invalid_request' | 'temporarily_unavailable' | 'query_too_large', message: string) { super(message); }
}

const unavailable = () => new TrainingReadError('temporarily_unavailable', 'Training records cannot be read safely. Try again later.');
const stale = () => new TrainingReadError('invalid_request', 'The schedule changed. Restart the query without a cursor.');

export function createFirestoreTrainingReads(database: () => FirebaseFirestore.Firestore = () => admin.firestore()): TrainingReads { return {
  async state(uid, connectionId) {
    const db = database();
    const user = db.collection('users').doc(uid);

    const [owner, tombstone, state] = await db.getAll(user, db.collection('userDeletionTombstones').doc(uid),
      user.collection('trainingPlanState').doc('current'), { fieldMask: ['expireAt', 'revision', 'activePlanId'] });

    const [lock, libraryState] = await Promise.all([
      user.collection('trainingPlanState').doc('current').collection('planDeletionLocks').select().limit(1).get(),
      user.collection('trainingPlanState').doc('current').collection('workoutLibraryState').doc('current').get(),
    ]);

    if (!owner.exists || (tombstone.exists && isUserDeletionTombstoneActive(tombstone.data())) || !lock.empty) throw unavailable();
    // Only the internal Assistant session uses this reserved identity. Its live generation consent is checked
    // by the callable/runtime on both sides of every tool read; public connection IDs are server-generated hashes.
    let accessGeneration: string | undefined;

    if (!isFirstPartyAssistantConnection(connectionId)) {
      const [connection] = await db.getAll(user.collection('mcpConnections').doc(connectionId),
        { fieldMask: ['scopes', 'status', 'revokedAtMs', 'grantId', 'createdAtMs'] });

      if (!connection.exists || connection.get('revokedAtMs') != null
        || ![undefined, 'active'].includes(connection.get('status'))
        || !Array.isArray(connection.get('scopes')) || !connection.get('scopes').includes(TRAINING_PLANS_SCOPE)) throw unavailable();
      accessGeneration = JSON.stringify([connection.get('grantId') ?? null, connection.get('createdAtMs') ?? null]);
    }

    return { ...(state.exists ? z.strictObject({ revision: count, activePlanId: id.nullable() }).parse(state.data())
      : { revision: 0, activePlanId: null }), libraryRevision: libraryState.exists
      ? count.parse(libraryState.get('revision')) : 0, accessGeneration };
  },
  async snapshot(uid, read) {
    const db = database();
    const user = db.collection('users').doc(uid);

    return db.runTransaction(async transaction => read({
      async calendarRestDays(startDate, endDate) {
        const result = await transaction.get(user.collection(TRAINING_REST_DAYS_COLLECTION)
          .where('localDate', '>=', startDate).where('localDate', '<=', endDate).orderBy('localDate')
          .select('schemaVersion', 'localDate', 'isRestDay', 'revision').limit(367));

        return result.docs.map(doc => ({ id: doc.id, data: doc.data() }));
      },
      async getPlanRestDays(documentId) {
        const [doc] = await transaction.getAll(user.collection('trainingPlans').doc(documentId),
          { fieldMask: [...MASKS.trainingPlans, 'restDays'] });

        return doc.exists ? { id: doc.id, data: doc.data()! } : null;
      },
      async getPlanPhases(documentId) {
        const [doc] = await transaction.getAll(user.collection('trainingPlans').doc(documentId),
          { fieldMask: [...MASKS.trainingPlans, 'phases'] });

        return doc.exists ? { id: doc.id, data: doc.data()! } : null;
      },
      async get(collection, documentId, structure = false) {
        const fields = [...MASKS[collection], ...(structure ? collection === 'workoutLibrary'
          ? ['structure', 'strength'] : ['structure'] : [])];

        const [doc] = await transaction.getAll(user.collection(collection).doc(documentId), { fieldMask: fields });

        return doc.exists ? { id: doc.id, data: doc.data()! } : null;
      },
      async getStrengthDetails(workoutId) {
        const [doc] = await transaction.getAll(user.collection('scheduledWorkouts').doc(workoutId)
          .collection('strengthDetails').doc('current'),
        { fieldMask: ['version', 'workoutId', 'revision', 'exercises'] });

        return doc.exists ? { id: doc.id, data: doc.data()! } : null;
      },
      async page(collection, after, limit, filter) {
        let query = user.collection(collection).orderBy(FieldPath.documentId()).select(...MASKS[collection]).limit(limit);

        if (filter) query = query.where(filter.field, '==', filter.value);

        if (after) query = query.startAfter(after);

        return (await transaction.get(query)).docs.map(doc => ({ id: doc.id, data: doc.data() }));
      },
      async workoutDatePage(startDate, endDate, after, limit) {
        let query = user.collection('scheduledWorkouts')
          .where('localDate', '>=', startDate).where('localDate', '<=', endDate)
          .orderBy('localDate').orderBy(FieldPath.documentId())
          .select(...MASKS.scheduledWorkouts).limit(limit);

        if (after) query = query.startAfter(after.localDate, after.id);

        return (await transaction.get(query)).docs.map(doc => ({ id: doc.id, data: doc.data() }));
      },
      async units() {
        const [owner] = await transaction.getAll(user, { fieldMask: ['settings.unitSettings'] });

        return owner.get('settings.unitSettings') ?? null;
      },
    }), { readOnly: true });
  },
}; }

export const firestoreTrainingReads = createFirestoreTrainingReads();

export interface TrainingReadInput { tool: TrainingReadTool; arguments: unknown; uid: string; connectionId: string; scopes: readonly string[] }

const refSchema = z.strictObject({ kind: z.enum(['plan', 'workout', 'saved-workout']), id, createdAtMs: count });
const cursorSchema = z.strictObject({ kind: z.literal('cursor'), query: z.string().max(4096), revision: count, after: id.nullable() });

const dateCursorSchema = z.strictObject({ kind: z.literal('date-cursor'), query: z.string().max(4096), revision: count,
  after: z.strictObject({ localDate: trainingDate, id }).nullable() });

const libraryCursorSchema = z.strictObject({ kind: z.literal('library-cursor'), query: z.string().max(4096),
  revision: count, after: id.nullable() });

const WAHOO_SCHEDULING_DURATION_ISSUE = {
  severity: 'unsupported',
  code: 'scheduling_duration_unavailable',
  path: '$.nodes',
  message: 'Wahoo delivery requires time-based steps throughout because its dated Workout record needs a total duration. Quantified Self does not estimate one from distance, work, repetitions, or manual transitions.',
};

export function assessDeliveryCompatibility(provider: PlannedWorkoutProviderId, structure: ReturnType<typeof parseWorkoutStructureV1>,
  strength?: StrengthWorkoutDetailsV1) {
  const assessment = assessPlannedWorkoutProviderMappingV1(provider, structure, strength);

  const needsWahooDuration = provider === 'wahoo' && structure.nodes.some(node =>
    (node.kind === 'step' ? [node] : node.steps).some(step => step.ending.kind !== 'time'));

  const fractional = provider === 'wahoo' && wahooHasFractionalMinutes(structure);

  const issues = [...(needsWahooDuration ? [WAHOO_SCHEDULING_DURATION_ISSUE] : fractional
    ? [{ ...WAHOO_SCHEDULING_DURATION_ISSUE, message: WAHOO_WHOLE_MINUTE_ISSUE }] : []), ...assessment.issues].slice(0, 20);

  const level = needsWahooDuration || fractional || assessment.level === 'unsupported' ? 'unsupported' as const
    : assessment.level === 'degraded' ? 'degraded' as const : 'exact' as const;

  return { provider, level, issues };
}

/** Dedicated owner-authorized projections: no mutation API, delivery worker or provider import is reachable here. */
export async function readTrainingPlans(input: TrainingReadInput, reads: TrainingReads,
  codec: TrainingReadCodec, nowMs = Date.now()): Promise<TrainingReadResult> {
  if (!input.scopes.includes(TRAINING_PLANS_SCOPE)) throw new TrainingReadError('invalid_request', 'Training plans permission is required. Reauthorize to enable it.');
  const args = TRAINING_READ_INPUTS[input.tool].safeParse(input.arguments);

  if (!args.success) throw new TrainingReadError('invalid_request', 'Invalid Training read arguments.');
  const state = await reads.state(input.uid, input.connectionId);
  const encode = (value: Record<string, unknown>) => codec.encode(value, input.uid, input.connectionId);

  const decode = (value: string) => {
    try { return codec.decode(value, input.uid, input.connectionId); }
    catch { throw new TrainingReadError('invalid_request', 'Invalid reference or cursor for this connection.'); }
  };

  let inputBytes = 0;

  const measure = (document: Document) => {
    const bytes = Buffer.byteLength(JSON.stringify(document.data));
    inputBytes += bytes;

    if (bytes > TRAINING_READ_LIMITS.singleRecordBytes || inputBytes > TRAINING_READ_LIMITS.inputBytes)
      throw new TrainingReadError('query_too_large', 'Training records exceed the safe read size. No instructions were truncated.');
  };

  const reference = (kind: 'plan' | 'workout', doc: Document) => encode({ kind, id: id.parse(doc.id), createdAtMs: count.parse(doc.data.createdAtMs) });

  const projectPlan = (doc: Document) => {
    const plan = planSchema.parse(doc.data);

    if (plan.endLocalDate < plan.startLocalDate || Date.parse(plan.endLocalDate) - Date.parse(plan.startLocalDate) > 365 * 86400000) throw unavailable();

    return { planRef: reference('plan', doc), name: plan.name, lifecycle: plan.lifecycle,
      startDate: plan.startLocalDate, endDate: plan.endLocalDate, revision: plan.revision, currentWorkoutCount: plan.workoutCount,
      color: plan.color ?? null, createdAtMs: plan.createdAtMs, updatedAtMs: plan.updatedAtMs };
  };

  const result = await reads.snapshot(input.uid, async source => {
    // Account for every selected document once, including the unused tail of a fetched page.
    // Measuring only projected results misses lookahead records and double-counts cached plans.
    const view: TrainingReadView = {
      async calendarRestDays(startDate, endDate) {
        const documents = await source.calendarRestDays?.(startDate, endDate);

        if (!documents) throw unavailable();
        documents.forEach(measure);

        return documents;
      },
      async getPlanRestDays(id) {
        const doc = await source.getPlanRestDays?.(id);

        if (doc) measure(doc);

        return doc ?? null;
      },
      async getPlanPhases(id) {
        const doc = await source.getPlanPhases?.(id);

        if (doc) measure(doc);

        return doc ?? null;
      },
      async get(collection, id, structure) {
        const doc = await source.get(collection, id, structure);

        if (doc) measure(doc);

        return doc;
      },
      async getStrengthDetails(workoutId) {
        const doc = await source.getStrengthDetails?.(workoutId);

        if (doc) measure(doc);

        return doc ?? null;
      },
      async page(collection, after, limit, filter) {
        const page = await source.page(collection, after, limit, filter);
        page.forEach(measure);

        return page;
      },
      async workoutDatePage(startDate, endDate, after, limit) {
        const page = await source.workoutDatePage(startDate, endDate, after, limit);
        page.forEach(measure);

        return page;
      },
      async units() {
        const units = await source.units();
        measure({ id: 'units', data: { units } });

        return units;
      },
    };

    const strengthForWorkout = async (doc: Document, structure: WorkoutStructureV1): Promise<StrengthWorkoutDetailsV1 | undefined> => {
      if (!isStrengthWorkoutSportV1(structure.sport)) return undefined;
      const companion = await view.getStrengthDetails?.(doc.id);

      if (!companion) {
        if (structure.sport === ActivityTypes.StrengthTraining) throw unavailable();

        return undefined;
      }

      const details = parseStrengthWorkoutDetailsV1(companion.data);

      if (details.workoutId !== doc.id || !strengthProjectionMatchesDetails(structure, details)) throw unavailable();

      return details;
    };

    const plans = new Map<string, Document>();

    const resolveSavedWorkout = async (token: string) => {
      const decoded = refSchema.safeParse(decode(token));

      if (!decoded.success || decoded.data.kind !== 'saved-workout') {
        throw new TrainingReadError('invalid_request', 'Invalid saved-workout reference.');
      }

      const document = await view.get('workoutLibrary', decoded.data.id, true);

      if (!document) throw new TrainingReadError('invalid_request', 'This saved workout is no longer available.');
      const item = parseWorkoutLibraryItemV1({ ...document.data, id: document.id });

      if (item.createdAtMs !== decoded.data.createdAtMs) throw unavailable();

      return item;
    };

    if (input.tool === 'get_saved_workout' || input.tool === 'get_saved_workout_v2' || input.tool === 'get_saved_workout_v3') {
      const a = TRAINING_READ_INPUTS[input.tool].parse(args.data);
      const item = await resolveSavedWorkout(a.savedWorkoutRef);

      if (input.tool !== 'get_saved_workout_v3' && hasGarminPowerAveragingV1(item.structure))
        throw new TrainingReadError('invalid_request', 'Read this recipe with get_saved_workout_v3 to preserve its Garmin power averaging.');

      if (input.tool !== 'get_saved_workout_v3' && hasGarminPowerZoneTargetV1(item.structure))
        throw new TrainingReadError('invalid_request', 'Read this recipe with get_saved_workout_v3 to preserve its Garmin power zone.');

      if (input.tool === 'get_saved_workout' && hasAuthoredEarlyLapV1(item.structure))
        throw new TrainingReadError('invalid_request', 'Read this recipe with get_saved_workout_v2 to preserve its early Lap setting.');

      return { libraryRevision: state.libraryRevision ?? 0, savedWorkout: {
        savedWorkoutRef: a.savedWorkoutRef, title: item.title, status: item.status,
        revision: item.revision, createdAtMs: item.createdAtMs, updatedAtMs: item.updatedAtMs,
        structure: (input.tool === 'get_saved_workout_v3' ? TRAINING_RECIPE_WITH_GARMIN_ZONES_SCHEMA : input.tool === 'get_saved_workout_v2' ? TRAINING_RECIPE_WITH_EARLY_LAP_SCHEMA : TRAINING_RECIPE_WITH_POOL_SCHEMA).parse(item.structure),
        ...(item.strength ? { strength: item.strength } : {}),
      } };
    }

    if (input.tool === 'list_saved_workouts') {
      const a = TRAINING_READ_INPUTS.list_saved_workouts.parse(args.data);
      const query = JSON.stringify({ search: a.search ?? null, status: a.status ?? null, limit: a.limit });
      let after: string | null = null;

      if (a.cursor) {
        const cursor = libraryCursorSchema.safeParse(decode(a.cursor));

        if (!cursor.success || cursor.data.query !== query || cursor.data.revision !== (state.libraryRevision ?? 0))
          throw new TrainingReadError('invalid_request', 'The library changed. Restart the query without a cursor.');
        after = cursor.data.after;
      }

      const workouts: Array<{ savedWorkoutRef: string; title: string; status: 'active' | 'archived';
        revision: number; createdAtMs: number; updatedAtMs: number }> = [];

      let scanned = 0;
      let done = false;

      outer: while (scanned < 200) {
        const page = await view.page('workoutLibrary', after, 25);

        for (const document of page) {
          const item = z.strictObject({ schemaVersion: z.literal(1), title: z.string().min(1).max(120),
            status: z.enum(['active', 'archived']), revision: count.positive(), createdAtMs: count,
            updatedAtMs: count }).parse(document.data);

          scanned += 1;

          if ((!a.search || item.title.toLocaleLowerCase('en').includes(a.search.toLocaleLowerCase('en')))
            && (!a.status || item.status === a.status)) {
            if (workouts.length === a.limit) break outer;
            workouts.push({ savedWorkoutRef: encode({ kind: 'saved-workout', id: id.parse(document.id),
              createdAtMs: item.createdAtMs }), title: item.title, status: item.status,
              revision: item.revision, createdAtMs: item.createdAtMs, updatedAtMs: item.updatedAtMs });
          }

          after = id.parse(document.id);
        }

        if (page.length < 25) { done = true; break; }
      }

      return { libraryRevision: state.libraryRevision ?? 0, scanComplete: done, recordsScanned: scanned,
        nextCursor: done ? null : encode({ kind: 'library-cursor', query,
          revision: state.libraryRevision ?? 0, after }), workouts };
    }

    const getPlan = async (planId: string) => {
      let doc = plans.get(planId);

      if (!doc) {
        doc = await view.get('trainingPlans', planId) ?? undefined;

        if (!doc) throw unavailable();

        projectPlan(doc);
        plans.set(planId, doc);
      }

      return doc;
    };

    const resolve = async (token: string, kind: 'plan' | 'workout', structure = false) => {
      const parsed = refSchema.safeParse(decode(token));

      if (!parsed.success || parsed.data.kind !== kind) throw new TrainingReadError('invalid_request', 'Invalid Training reference.');
      const doc = await view.get(kind === 'plan' ? 'trainingPlans' : 'scheduledWorkouts', parsed.data.id, structure);

      if (!doc || doc.data.createdAtMs !== parsed.data.createdAtMs || doc.data.lifecycle === 'deleted')
        throw new TrainingReadError('invalid_request', 'This Training record is no longer available. Query the current schedule again.');

      return doc;
    };

    const projectWorkout = async (doc: Document) => {
      const summary = { ...doc.data };
      delete summary.structure;
      const workout = workoutSchema.parse(summary);

      if (workout.lifecycle === 'deleted') throw unavailable();

      return { workoutRef: reference('workout', doc), planRef: workout.planId ? reference('plan', await getPlan(workout.planId)) : null,
        title: workout.title, localDate: workout.localDate, lifecycle: workout.lifecycle,
        revision: workout.revision, createdAtMs: workout.createdAtMs, updatedAtMs: workout.updatedAtMs };
    };

    const projectCompletion = async (workoutRef: string) => {
      const doc = await resolve(workoutRef, 'workout');
      const workout = workoutSchema.parse(doc.data);
      const completionDoc = await view.get('trainingWorkoutCompletions', doc.id);

      if (!completionDoc) return { workoutRef, state: 'unlinked' as const,
        provider: null, matchMethod: null, timing: null, scheduledDate: workout.localDate, workoutRevision: workout.revision,
        linkedWorkoutRevision: null, workoutChangedSinceCompletion: false, activityStartAtMs: null, linkedAtMs: null,
        activityRef: null };
      const completion = parseTrainingWorkoutCompletionV1(completionSchema.parse(completionDoc.data));

      // The completion records the plan at link time. A later revision may
      // transfer the same stable workout ID to another plan or standalone.
      if (completion.workoutId !== doc.id || completion.workoutRevisionAtLink > workout.revision
        || (completion.planId !== workout.planId && completion.workoutRevisionAtLink === workout.revision)) throw unavailable();

      const activityRef = input.scopes.includes('activity-details:read') && completion.activityId && codec.encodeActivity
        ? codec.encodeActivity({ activityId: completion.activityId, eventId: completion.eventId }, input.uid, input.connectionId)
        : null;

      return { workoutRef, state: 'linked' as const,
        provider: completion.provider, matchMethod: completion.matchMethod, timing: completion.timing,
        scheduledDate: completion.scheduledLocalDate, workoutRevision: workout.revision,
        linkedWorkoutRevision: completion.workoutRevisionAtLink,
        workoutChangedSinceCompletion: completion.workoutRevisionAtLink !== workout.revision,
        activityStartAtMs: completion.activityStartAtMs, linkedAtMs: completion.linkedAtMs, activityRef };
    };

    if (input.tool === 'get_workout_prescription_analysis') {
      const a = TRAINING_READ_INPUTS.get_workout_prescription_analysis.parse(args.data);
      let structure: WorkoutStructureV1;
      let revision: number;

      if (a.source === 'saved') {
        const item = await resolveSavedWorkout(a.reference);
        structure = item.structure;
        revision = item.revision;
      } else {
        const doc = await resolve(a.reference, 'workout', true);
        revision = (await projectWorkout(doc)).revision;
        structure = parseWorkoutStructureV1(doc.data.structure);
        await strengthForWorkout(doc, structure);
      }

      try {
        const analysis = analyzeWorkoutStructureV1(structure);
        const units = await view.units();

        return { source: a.source, reference: a.reference, revision,
          scheduleRevision: a.source === 'scheduled' ? state.revision : null,
          libraryRevision: a.source === 'saved' ? state.libraryRevision ?? 0 : null,
          sport: structure.sport, analysis,
          displaySummary: formatWorkoutAnalysisSummaryV1(analysis.summary, units, structure.sport) };
      } catch (error) {
        if (error instanceof WorkoutAnalysisArithmeticError) throw unavailable();
        throw error;
      }
    }

    if (input.tool === 'get_training_plan') {
      const a = TRAINING_READ_INPUTS.get_training_plan.parse(args.data);

      return { scheduleRevision: state.revision, plan: projectPlan(await resolve(a.planRef, 'plan')) };
    }

    if (input.tool === 'get_training_calendar_rest_days') {
      const a = TRAINING_READ_INPUTS.get_training_calendar_rest_days.parse(args.data);
      const documents = await view.calendarRestDays?.(a.startDate, a.endDate);

      if (!documents || documents.length > 366) throw unavailable();
      const records = documents.map(document => parseTrainingRestDayV1(document.data, document.id));

      if (records.some(record => record.localDate < a.startDate || record.localDate > a.endDate)) throw unavailable();

      return { ...a, scanComplete: true as const,
        restDays: records.filter(record => record.isRestDay).map(record => record.localDate).sort() };
    }

    if (input.tool === 'get_training_plan_rest_days') {
      const a = TRAINING_READ_INPUTS.get_training_plan_rest_days.parse(args.data);
      const current = await resolve(a.planRef, 'plan');
      const document = await view.getPlanRestDays?.(current.id);

      if (!document || document.data.createdAtMs !== current.data.createdAtMs || document.data.revision !== current.data.revision) throw unavailable();
      const { restDays: stored, ...metadata } = document.data;
      const plan = planSchema.parse(metadata);
      const restDays = stored === undefined ? [] : parseTrainingPlanRestDays(stored);
      validateTrainingPlanDateRange(plan.startLocalDate, plan.endLocalDate);

      if (restDays.some(date => date < plan.startLocalDate || date > plan.endLocalDate)) throw unavailable();

      return { scheduleRevision: state.revision, planRef: a.planRef, planRevision: plan.revision,
        startDate: plan.startLocalDate, endDate: plan.endLocalDate, restDays };
    }

    if (input.tool === 'get_training_plan_phases') {
      const a = TRAINING_READ_INPUTS.get_training_plan_phases.parse(args.data);
      const current = await resolve(a.planRef, 'plan');
      const document = await view.getPlanPhases?.(current.id);

      if (!document || document.data.createdAtMs !== current.data.createdAtMs || document.data.revision !== current.data.revision) throw unavailable();
      const { phases: stored, ...metadata } = document.data;
      const plan = planSchema.parse(metadata);
      validateTrainingPlanDateRange(plan.startLocalDate, plan.endLocalDate);
      const phases = stored === undefined ? { version: 1 as const, items: [] } : parseTrainingPlanPhasesV1(stored);
      validateTrainingPlanPhaseRange(phases, plan.startLocalDate, plan.endLocalDate);

      return { scheduleRevision: state.revision, planRef: a.planRef, planRevision: plan.revision,
        startDate: plan.startLocalDate, endDate: plan.endLocalDate, phases };
    }

    if (input.tool === 'get_planned_workout' || input.tool === 'get_planned_workout_v2' || input.tool === 'get_planned_workout_v3' || input.tool === 'get_planned_workout_v4') {
      const a = TRAINING_READ_INPUTS[input.tool].parse(args.data);
      const doc = await resolve(a.workoutRef, 'workout', true);
      const summary = await projectWorkout(doc);
      const canonicalStructure = parseWorkoutStructureV1(doc.data.structure);
      await strengthForWorkout(doc, canonicalStructure);

      // Existing registered clients retain the frozen v1 projection. The additive
      // wire-v2 read returns the selected physical pool length when one was authored.
      if (input.tool !== 'get_planned_workout_v4' && hasGarminPowerAveragingV1(canonicalStructure))
        throw new TrainingReadError('invalid_request', 'Read this workout with get_planned_workout_v4 to preserve its Garmin power averaging.');

      if (input.tool !== 'get_planned_workout_v4' && hasGarminPowerZoneTargetV1(canonicalStructure))
        throw new TrainingReadError('invalid_request', 'Read this workout with get_planned_workout_v4 to preserve its Garmin power zone.');

      if (!['get_planned_workout_v3', 'get_planned_workout_v4'].includes(input.tool) && hasAuthoredEarlyLapV1(canonicalStructure))
        throw new TrainingReadError('invalid_request', 'Read this workout with get_planned_workout_v3 to preserve its early Lap setting.');
      const legacyStructure = { ...canonicalStructure };
      delete legacyStructure.poolLength;

      const structure = input.tool === 'get_planned_workout_v4'
        ? TRAINING_RECIPE_WITH_GARMIN_ZONES_SCHEMA.parse(canonicalStructure)
        : input.tool === 'get_planned_workout_v3'
        ? TRAINING_RECIPE_WITH_EARLY_LAP_SCHEMA.parse(canonicalStructure)
        : input.tool === 'get_planned_workout_v2'
        ? TRAINING_RECIPE_WITH_POOL_SCHEMA.parse(canonicalStructure)
        : TRAINING_RECIPE_SCHEMA.parse(legacyStructure);

      const units = await view.units();

      const displaySteps = structure.nodes.flatMap(node => node.kind === 'step'
        ? [{ nodeId: node.id, text: formatWorkoutStepV1(node, units, undefined, canonicalStructure.sport) }]
        : [{ nodeId: node.id, text: `Repeat ${node.count} times` }, ...node.steps.map(step => ({
          nodeId: step.id, text: formatWorkoutStepV1(step, units, undefined, canonicalStructure.sport),
        }))]);

      return { scheduleRevision: state.revision, workout: { ...summary, structure, displaySteps } };
    }

    if (input.tool === 'get_strength_workout_details') {
      const a = TRAINING_READ_INPUTS.get_strength_workout_details.parse(args.data);
      const doc = await resolve(a.workoutRef, 'workout', true);
      const structure = parseWorkoutStructureV1(doc.data.structure);

      if (!isStrengthWorkoutSportV1(structure.sport)) throw new TrainingReadError('invalid_request', 'This is not a strength workout.');
      const details = await strengthForWorkout(doc, structure);

      if (!details) throw unavailable();

      return { scheduleRevision: state.revision, workoutRef: a.workoutRef,
        details: { version: details.version, revision: details.revision, exercises: details.exercises } };
    }

    if (input.tool === 'get_planned_workout_completion') {
      const a = TRAINING_READ_INPUTS.get_planned_workout_completion.parse(args.data);

      return { scheduleRevision: state.revision, ...await projectCompletion(a.workoutRef) };
    }

    if (input.tool === 'get_planned_workout_completions') {
      const a = TRAINING_READ_INPUTS.get_planned_workout_completions.parse(args.data);

      return { scheduleRevision: state.revision,
        completions: await Promise.all(a.workoutRefs.map(workoutRef => projectCompletion(workoutRef))) };
    }

    if (input.tool === 'assess_planned_workout_compatibility') {
      const a = TRAINING_READ_INPUTS.assess_planned_workout_compatibility.parse(args.data);
      const doc = await resolve(a.workoutRef, 'workout', true);
      const structure = parseWorkoutStructureV1(doc.data.structure);
      const strength = await strengthForWorkout(doc, structure);
      const providers = a.providers ?? PLANNED_WORKOUT_PROVIDER_IDS;

      return { scheduleRevision: state.revision, workoutRef: a.workoutRef,
        assessments: providers.map(provider => {
          if (strength && provider === 'suunto') {
            const native = plannedWorkoutSportAliasV1('suunto', structure.sport);
            const profile = native === ActivityTypes.StrengthTraining ? 'Gym' : native;

            return { provider, level: 'degraded' as const, issues: [{ severity: 'degraded' as const,
              code: 'strength_guide_degraded' as const, field: '$.strength',
              message: `Suunto receives a ${profile} Guide with exercise and set instructions. Repetitions require manual transitions and this is not native strength tracking. This standard limitation needs no separate mapping approval; additional mapping losses still require review.` },
              ...(native !== structure.sport ? [{ severity: 'degraded' as const, code: 'sport_profile_degraded' as const, field: '$.sport',
                message: `Suunto receives ${structure.sport} using its ${profile} profile; QS keeps the authored sport.` }] : [])] };
          }

          const assessment = assessDeliveryCompatibility(provider, structure, strength);

          return { provider: assessment.provider, level: assessment.level,
            issues: assessment.issues.map(issue => ({ severity: issue.severity, code: issue.code,
              field: issue.path, message: issue.message })) };
        }) };
    }

    if (input.tool === 'get_training_sync_status') {
      const a = TRAINING_READ_INPUTS.get_training_sync_status.parse(args.data);
      const doc = await resolve(a.reference, a.scope);
      let complete = true;

      const collect = async (collection: Collection, filter: Filter, cap: number) => {
        const documents: Document[] = []; let after: string | null = null;

        while (documents.length <= cap) {
          const size = Math.min(25, cap + 1 - documents.length);
          const page = await view.page(collection, after, size, filter);
          documents.push(...page);

          if (page.length < size) break;
          after = page[page.length - 1].id;
        }

        if (documents.length > cap) { complete = false; documents.length = cap; }

        return documents;
      };

      const plan = a.scope === 'plan' ? doc : doc.data.planId ? await getPlan(id.parse(doc.data.planId)) : null;

      if (plan) projectPlan(plan);
      const workoutDocs = a.scope === 'workout' ? [doc] : await collect('scheduledWorkouts', { field: 'planId', value: doc.id }, 1000);
      const workouts = workoutDocs.map(d => ({ id: d.id, ...workoutSchema.parse(d.data) })).filter(w => w.lifecycle !== 'deleted');

      if (workouts.length > 400) throw unavailable();
      const settingScopeId = plan?.id ?? doc.id;
      const settings = await collect('trainingDeliverySettings', { field: 'scopeId', value: settingScopeId }, 1600);

      if (a.scope === 'plan') settings.push(...await collect('trainingDeliverySettings', { field: 'associationPlanId', value: doc.id }, 1600));
      else if (plan) settings.push(...await collect('trainingDeliverySettings', { field: 'scopeId', value: doc.id }, 1600));
      const statuses = await collect('trainingDeliveryStatuses', { field: a.scope === 'plan' ? 'planId' : 'workoutId', value: doc.id }, 1600);

      const completionDocs = a.scope === 'plan'
        ? await collect('trainingWorkoutCompletions', { field: 'planId', value: doc.id }, 400)
        : [await view.get('trainingWorkoutCompletions', doc.id)].filter((item): item is Document => item !== null);

      const completions = completionDocs.map(item => parseTrainingWorkoutCompletionV1(completionSchema.parse(item.data)))
        .filter(completion => workouts.some(workout => workout.id === completion.workoutId && workout.planId === completion.planId));

      // The authored count is authoritative. Bounded historical scans must not imply full confirmation.
      if (a.scope === 'plan' && workouts.length !== planSchema.parse(doc.data).workoutCount) complete = false;

      const summaries = await buildTrainingDeliverySummaries({ uid: input.uid, scope: a.scope, id: doc.id,
        plan: plan ? planSchema.parse(plan.data) : null, workouts, complete,
        settings: settings.map(d => settingSchema.parse(d.data)), statuses: statuses.map(d => ({ id: d.id, ...statusSchema.parse(d.data) })),
        completions, nowMs });

      return { scheduleRevision: state.revision, scope: a.scope, reference: a.reference, scanComplete: complete,
        checkedAtMs: nowMs, services: summaries.map(summary => summary.projection) };
    }

    const isPlans = input.tool === 'list_training_plans';
    const isDateOrdered = input.tool === 'query_planned_workouts_by_date';

    const a = isPlans ? TRAINING_READ_INPUTS.list_training_plans.parse(args.data)
      : isDateOrdered ? TRAINING_READ_INPUTS.query_planned_workouts_by_date.parse(args.data)
        : TRAINING_READ_INPUTS.query_planned_workouts.parse(args.data);

    const queryArgs = !isPlans ? (isDateOrdered
      ? TRAINING_READ_INPUTS.query_planned_workouts_by_date.parse(a)
      : TRAINING_READ_INPUTS.query_planned_workouts.parse(a)) : null;

    let selectedPlan: string | null = null;

    if (queryArgs) {
      if (queryArgs.endDate < queryArgs.startDate || Date.parse(queryArgs.endDate) - Date.parse(queryArgs.startDate) > 365 * 86400000
        || (queryArgs.scope === 'plan') !== !!queryArgs.planRef)
        throw new TrainingReadError('invalid_request', 'Choose at most 366 inclusive days; supply planRef only for the plan scope.');

      if (queryArgs.planRef) selectedPlan = (await resolve(queryArgs.planRef, 'plan')).id;
    }

    const filters = { ...a };
    delete filters.cursor;
    const query = JSON.stringify({ tool: input.tool, ...filters });
    let after: string | null = null;
    let dateAfter: WorkoutDateCursor | null = null;

    if (a.cursor) {
      if (isDateOrdered) {
        const cursor = dateCursorSchema.safeParse(decode(a.cursor));

        if (!cursor.success || cursor.data.query !== query) throw new TrainingReadError('invalid_request', 'Repeat the original query filters with this cursor.');

        if (cursor.data.revision !== state.revision) throw stale();
        dateAfter = cursor.data.after;
      } else {
        const cursor = cursorSchema.safeParse(decode(a.cursor));

        if (!cursor.success || cursor.data.query !== query) throw new TrainingReadError('invalid_request', 'Repeat the original query filters with this cursor.');

        if (cursor.data.revision !== state.revision) throw stale();
        after = cursor.data.after;
      }
    }

    const items: unknown[] = []; let scanned = 0, done = false;
    const limits: ('limit' | 'scan' | 'bytes')[] = [];

    outer: while (scanned < TRAINING_READ_LIMITS.scan) {
      const page = isDateOrdered
        ? await view.workoutDatePage(queryArgs!.startDate, queryArgs!.endDate, dateAfter, 25)
        : await view.page(isPlans ? 'trainingPlans' : 'scheduledWorkouts', after, 25);

      for (const doc of page) {
        scanned++;
        let match = false;

        if (isPlans) {
          const p = planSchema.parse(doc.data); const f = TRAINING_READ_INPUTS.list_training_plans.parse(a);
          match = (!f.lifecycle || p.lifecycle === f.lifecycle) && (!f.search || p.name.toLocaleLowerCase('en').includes(f.search.toLocaleLowerCase('en')));
        } else {
          const w = workoutSchema.parse(doc.data), f = queryArgs!;
          match = w.lifecycle !== 'deleted' && w.localDate >= f.startDate && w.localDate <= f.endDate &&
            (f.scope === 'all' || (f.scope === 'plan' ? w.planId === selectedPlan : f.scope === 'standalone' ? w.planId === null
              : w.planId === null || w.planId === state.activePlanId));
        }

        if (match) {
          if (items.length === a.limit) { limits.push('limit'); break outer; }

          items.push(isPlans ? projectPlan(doc) : await projectWorkout(doc));
        }

        after = id.parse(doc.id);

        if (isDateOrdered) dateAfter = { localDate: trainingDate.parse(doc.data.localDate), id: after };
      }

      if (page.length < 25) { done = true; break; }
    }

    if (!done && !limits.length) limits.push('scan');

    const envelope = { scheduleRevision: state.revision, scanComplete: done, recordsScanned: scanned,
      nextCursor: done ? null : encode(isDateOrdered
        ? { kind: 'date-cursor', query, revision: state.revision, after: dateAfter }
        : { kind: 'cursor', query, revision: state.revision, after }), limitsReached: limits };

    return isPlans ? { ...envelope, plans: items } : { ...envelope, startDate: queryArgs!.startDate,
      endDate: queryArgs!.endDate, scope: queryArgs!.scope, workouts: items };
  });

  const checked = TRAINING_READ_OUTPUTS[input.tool].parse(result);

  // Count both representations and their JSON escaping, not just the structured payload.
  if (Buffer.byteLength(JSON.stringify({ structuredContent: checked, content: [{ type: 'text', text: JSON.stringify(checked) }] })) > TRAINING_READ_LIMITS.responseBytes)
    throw new TrainingReadError('query_too_large', 'Training results exceed the safe response size. Use a smaller limit. No instructions were truncated.');
  const current = await reads.state(input.uid, input.connectionId);

  if (current.revision !== state.revision || (current.libraryRevision ?? 0) !== (state.libraryRevision ?? 0)) throw stale();

  if (current.accessGeneration !== state.accessGeneration) throw unavailable();

  return checked;
}
