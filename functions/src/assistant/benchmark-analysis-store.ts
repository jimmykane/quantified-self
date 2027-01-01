import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import * as admin from 'firebase-admin';
import { Timestamp } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import {
  BENCHMARK_ANALYSIS_LEASE_MS, BENCHMARK_ANALYSIS_MAX_BYTES, BENCHMARK_TERMINAL_RECEIPT_REASON, benchmarkSavedAnalysisSchema, type BenchmarkAnalysisRequest, type BenchmarkSavedAnalysis,
} from '../../../shared/benchmark-analysis';
import { isBenchmarkAnalysisEvent } from '../../../shared/event-classification';
import { benchmarkSourceDigest, validateBenchmarkTotals } from '../events/benchmark-evidence-store';
import { getUserDeletionGuardStateInTransaction } from '../shared/user-deletion-guard';
import { finalizeAssistantQuotaReservationInTransaction, type AssistantQuotaReservation } from './quota';

const RECEIPT_RETENTION_MS = 7 * 86_400_000;

interface Receipt { id: string; fingerprint: string; createdAtMs: number; status: 'running' | 'done' | 'failed'; }

const receiptSchema = z.strictObject({ id: z.string(), fingerprint: z.string(), createdAtMs: z.number(), status: z.enum(['running', 'done', 'failed']) });

const pendingSchema = z.strictObject({ id: z.string(), token: z.string(), startedAtMs: z.number(), eventCreatedAt: z.number(), sourceRevision: z.number().int().nonnegative(),
  sourceDigest: z.string().regex(/^[a-f0-9]{64}$/).optional() });

const stateSchema = z.object({ result: benchmarkSavedAnalysisSchema.nullable(), pending: pendingSchema.nullable(), receipts: z.array(receiptSchema), eventCreatedAt: z.number() });

interface State {
  result: BenchmarkSavedAnalysis | null;
  pending: z.infer<typeof pendingSchema> | null;
  receipts: Receipt[];
}

export interface BenchmarkAnalysisStore {
  begin(uid: string, request: BenchmarkAnalysisRequest): Promise<{ token: string; eventCreatedAt: number; fingerprint: string } | { response: BenchmarkSavedAnalysis }>;
  assertActive(uid: string, request: BenchmarkAnalysisRequest, token: string): Promise<void>;
  finish(uid: string, request: BenchmarkAnalysisRequest, token: string, response: BenchmarkSavedAnalysis, reservation: AssistantQuotaReservation): Promise<void>;
  finish(uid: string, request: BenchmarkAnalysisRequest, token: string, response: null): Promise<void>;
}

export function classifyBenchmarkAnalysisOperation(value: FirebaseFirestore.DocumentData | undefined, eventCreatedAt: number, requestId: string, now: number) {
  const state = stateSchema.safeParse(value);

  if (!state.success || state.data.eventCreatedAt !== eventCreatedAt) return { status: 'not_found' as const, savedReportAvailable: false };
  const receipt = state.data.receipts.find(item => item.id === requestId && item.createdAtMs > now - RECEIPT_RETENTION_MS);

  if (!receipt) return { status: 'not_found' as const, savedReportAvailable: false };

  if (receipt.status === 'done') return { status: 'saved' as const, savedReportAvailable: state.data.result?.requestId === requestId };

  if (receipt.status === 'failed') return { status: 'failed' as const, savedReportAvailable: false };
  const pending = state.data.pending;
  const active = pending?.id === requestId && now - pending.startedAtMs < BENCHMARK_ANALYSIS_LEASE_MS;

  return { status: active ? 'running' as const : 'expired' as const, savedReportAvailable: false };
}

function requireActive(state: State, request: BenchmarkAnalysisRequest, token: string, eventCreatedAt: number, now: number, sourceDigest: string): void {
  if (state.pending?.id !== request.requestId || state.pending.token !== token || state.pending.eventCreatedAt !== eventCreatedAt || state.pending.sourceRevision !== request.sourceRevision
    || (state.pending.sourceDigest !== undefined && state.pending.sourceDigest !== sourceDigest)
    || now - state.pending.startedAtMs >= BENCHMARK_ANALYSIS_LEASE_MS) throw new HttpsError('aborted', 'Analysis expired. Generate again.');
}

export interface BenchmarkAnalysisFence {
  eventCreatedAt: number;
  measuredAtMs: number;
  preparedUpdateTime: FirebaseFirestore.Timestamp | null;
  savedResultSignature: string | null;
  reuseExisting: boolean;
  authorize: (db: FirebaseFirestore.Firestore, tx: FirebaseFirestore.Transaction) => Promise<void>;
}

function reusableReport(saved: BenchmarkSavedAnalysis | null, request: BenchmarkAnalysisRequest, fence?: BenchmarkAnalysisFence): saved is BenchmarkSavedAnalysis {
  return !!fence?.reuseExisting && !!saved && saved.generatedAtMs >= fence.measuredAtMs
    && saved.sourceDigest === request.sourceDigest && saved.sourceRevision === request.sourceRevision && saved.language === request.language
    && saved.reference === request.reference && saved.autoAlignTime === request.autoAlignTime
    && JSON.stringify(saved.activityIds) === JSON.stringify(request.activityIds) && JSON.stringify(saved.evidence) === JSON.stringify(request.evidence);
}

export function createBenchmarkAnalysisStore(db: () => FirebaseFirestore.Firestore = () => admin.firestore(), clock = Date.now,
  fence?: BenchmarkAnalysisFence): BenchmarkAnalysisStore {
  async function transaction<T>(uid: string, request: BenchmarkAnalysisRequest,
    action: (state: State, eventCreatedAt: number, now: number, sourceDigest: string) => { value: T; write?: boolean },
    beforeWrite?: (database: FirebaseFirestore.Firestore, tx: FirebaseFirestore.Transaction) => Promise<void>,
    snapshotCheck: 'strict' | 'allow-reuse' | 'cleanup' = 'strict'): Promise<T> {
    const database = db();
    const event = database.doc(`users/${uid}/events/${request.eventId}`);
    const metadata = event.collection('metaData').doc('benchmarkAnalysis');

    return database.runTransaction(async tx => {
      const now = clock();
      const guard = await getUserDeletionGuardStateInTransaction(database, tx, uid, now);

      if (guard.shouldSkip) throw new HttpsError('permission-denied', 'Analysis is unavailable for this account.');

      if (fence) await fence.authorize(database, tx);

      const [eventSnapshot, stateSnapshot, ...activities] = await tx.getAll(event, metadata,
        ...request.activityIds.map(id => database.doc(`users/${uid}/activities/${id}`)));

      const source = eventSnapshot.data();
      const eventCreatedAt = eventSnapshot.createTime?.toMillis();

      if (!source || eventCreatedAt === undefined || !isBenchmarkAnalysisEvent(source)
        || source.benchmarkSourceWritePending === true || (source.benchmarkSourceRevision ?? 0) !== request.sourceRevision
        || activities.some(snapshot => !snapshot.exists || snapshot.data()?.eventID !== request.eventId)) {
        throw new HttpsError('failed-precondition', 'The selected comparison changed or is unavailable. Reload the recordings.');
      }

      let sourceDigest: string;

      try { sourceDigest = benchmarkSourceDigest(source); }
      catch { throw new HttpsError('failed-precondition', 'The comparison source cannot be verified. Reload the recordings.'); }

      if (request.sourceDigest !== undefined && request.sourceDigest !== sourceDigest) {
        throw new HttpsError('failed-precondition', 'The comparison source changed. Reload the recordings.');
      }

      if (fence && (eventCreatedAt !== fence.eventCreatedAt || activities.some(activity => (activity.updateTime?.toMillis() ?? Infinity) > fence.measuredAtMs))) {
        throw new HttpsError('failed-precondition', 'The comparison evidence changed. Read the comparison again.');
      }

      validateBenchmarkTotals(request, activities);
      const previous = stateSnapshot.exists ? stateSchema.parse(stateSnapshot.data()) : undefined;

      const state: State = previous?.eventCreatedAt === eventCreatedAt ? {
        result: previous.result, pending: previous.pending, receipts: previous.receipts.filter(item => item.createdAtMs > now - RECEIPT_RETENTION_MS),
      } : { result: null, pending: null, receipts: [] };

      // Failed attempts can clear their active lease after the approved evidence is replaced.
      if (fence && snapshotCheck !== 'cleanup') {
        const [prepared] = await tx.getAll(event.collection('metaData').doc('benchmarkEvidence'), { fieldMask: [] });
        const preparedVersion = prepared.updateTime ?? null;
        const samePrepared = preparedVersion === null ? fence.preparedUpdateTime === null : fence.preparedUpdateTime?.isEqual(preparedVersion) === true;
        const savedSignature = state.result ? createHash('sha256').update(JSON.stringify(state.result)).digest('hex') : null;
        const reusable = snapshotCheck === 'allow-reuse' && reusableReport(state.result, request, fence);

        if (!samePrepared || (savedSignature !== fence.savedResultSignature && !reusable)) {
          throw new HttpsError('failed-precondition', 'The approved comparison evidence changed. Read the comparison again.');
        }
      }

      const result = action(state, eventCreatedAt, now, sourceDigest);

      if (result.write) {
        const value = { ...state, eventCreatedAt, updatedAt: Timestamp.fromMillis(now) };

        if (Buffer.byteLength(JSON.stringify(value), 'utf8') > BENCHMARK_ANALYSIS_MAX_BYTES) {
          throw new HttpsError('resource-exhausted', 'The comparison analysis is too large. Choose fewer recordings.');
        }

        await beforeWrite?.(database, tx);
        tx.set(metadata, value);
      }

      return result.value;
    });
  }

  return {
    begin: (uid, request) => transaction<{ token: string; eventCreatedAt: number; fingerprint: string } | { response: BenchmarkSavedAnalysis }>(uid, request, (state, eventCreatedAt, now, sourceDigest) => {
      const fingerprint = createHash('sha256').update(JSON.stringify(request)).digest('hex');
      const receipt = state.receipts.find(item => item.id === request.requestId);

      if (receipt) {
        if (receipt.fingerprint !== fingerprint) throw new HttpsError('invalid-argument', 'This request belongs to different evidence.');

        if (state.result?.requestId === request.requestId) return { value: { response: state.result } };

        if (state.pending?.id === request.requestId && now - state.pending.startedAtMs < BENCHMARK_ANALYSIS_LEASE_MS) {
          throw new HttpsError('aborted', 'The analysis is still running. Check its status again shortly.');
        }

        throw new HttpsError('failed-precondition', 'This request cannot be replayed. Generate again for a new analysis.',
          { reason: BENCHMARK_TERMINAL_RECEIPT_REASON });
      }

      const saved = state.result;

      if (reusableReport(saved, request, fence)) {
        return { value: { response: saved } };
      }

      if (state.pending && state.pending.sourceRevision === request.sourceRevision
        && (state.pending.sourceDigest === undefined || state.pending.sourceDigest === sourceDigest)
        && now - state.pending.startedAtMs < BENCHMARK_ANALYSIS_LEASE_MS) throw new HttpsError('aborted', 'Another analysis is generating.');

      if (state.receipts.length >= 128) throw new HttpsError('resource-exhausted', 'Too many recent analyses. Try again later.');
      const token = randomUUID();
      state.pending = { id: request.requestId, token, startedAtMs: now, eventCreatedAt, sourceRevision: request.sourceRevision, sourceDigest };
      state.receipts.push({ id: request.requestId, fingerprint, createdAtMs: now, status: 'running' });

      return { value: { token, eventCreatedAt, fingerprint }, write: true };
    }, undefined, 'allow-reuse'),
    assertActive: (uid, request, token) => transaction(uid, request, (state, eventCreatedAt, now, sourceDigest) => {
      requireActive(state, request, token, eventCreatedAt, now, sourceDigest);

      return { value: undefined };
    }),
    finish: (uid, request, token, response, reservation?: AssistantQuotaReservation) => transaction(uid, request, (state, eventCreatedAt, now, sourceDigest) => {
      if (response && (!reservation || reservation.userID !== uid)) throw new HttpsError('internal', 'Analysis allowance is unavailable.');

      requireActive(state, request, token, eventCreatedAt, now, sourceDigest);

      if (response && response.sourceDigest !== request.sourceDigest) throw new HttpsError('internal', 'Analysis source verification is unavailable.');

      const receipt = state.receipts.find(item => item.id === request.requestId);

      if (!receipt) throw new HttpsError('aborted', 'Analysis expired.');
      receipt.status = response ? 'done' : 'failed';

      if (response) state.result = response;
      state.pending = null;

      return { value: undefined, write: true };
    }, reservation && response ? async (database, tx) => {
      await finalizeAssistantQuotaReservationInTransaction(database, tx, reservation);
    } : undefined, response ? 'strict' : 'cleanup'),
  };
}
