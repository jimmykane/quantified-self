import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import * as admin from 'firebase-admin';
import { Timestamp } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import {
  BENCHMARK_ANALYSIS_LEASE_MS, BENCHMARK_ANALYSIS_MAX_BYTES, BENCHMARK_TERMINAL_RECEIPT_REASON, benchmarkRequestSchema, benchmarkSavedAnalysisSchema, type BenchmarkAnalysisRequest, type BenchmarkSavedAnalysis,
} from '../../../shared/benchmark-analysis';
import { isBenchmarkAnalysisEvent } from '../../../shared/event-classification';
import { benchmarkSourceDigest, validateBenchmarkTotals } from '../events/benchmark-evidence-store';
import { getUserDeletionGuardStateInTransaction } from '../shared/user-deletion-guard';
import { finalizeAssistantQuotaReservationInTransaction, type AssistantQuotaReservation } from './quota';

const RECEIPT_RETENTION_MS = 7 * 86_400_000;

interface Receipt { id: string; fingerprint: string; createdAtMs: number; status: 'running' | 'done' | 'failed'; }

const receiptSchema = z.strictObject({ id: z.string(), fingerprint: z.string(), createdAtMs: z.number(), status: z.enum(['running', 'done', 'failed']) });
// Older app callables strictly parse and overwrite benchmarkAnalysis. Keep MCP-only reuse receipts in a separate leaf.

const reuseReceiptSchema = z.strictObject({ id: z.string(), fingerprint: z.string(), createdAtMs: z.number(), reportSignature: z.string().regex(/^[a-f0-9]{64}$/) });
const reuseStateSchema = z.object({ eventCreatedAt: z.number(), receipts: z.array(reuseReceiptSchema).max(128) });

type ReuseReceipt = z.infer<typeof reuseReceiptSchema>;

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

function reportSignature(saved: BenchmarkSavedAnalysis | null): string | null {
  return saved ? createHash('sha256').update(JSON.stringify(saved)).digest('hex') : null;
}

export function classifyBenchmarkAnalysisOperation(value: FirebaseFirestore.DocumentData | undefined, reuseValue: FirebaseFirestore.DocumentData | undefined,
  eventCreatedAt: number, requestId: string, now: number) {
  const state = stateSchema.safeParse(value);
  const reuseState = reuseStateSchema.safeParse(reuseValue);
  const result = state.success && state.data.eventCreatedAt === eventCreatedAt ? state.data.result : null;

  const reused = reuseState.success && reuseState.data.eventCreatedAt === eventCreatedAt
    ? reuseState.data.receipts.find(item => item.id === requestId && item.createdAtMs > now - RECEIPT_RETENTION_MS) : undefined;

  if (reused) return { status: 'reused' as const, savedReportAvailable: reportSignature(result) === reused.reportSignature };

  if (!state.success || state.data.eventCreatedAt !== eventCreatedAt) return { status: 'not_found' as const, savedReportAvailable: false };
  const receipt = state.data.receipts.find(item => item.id === requestId && item.createdAtMs > now - RECEIPT_RETENTION_MS);

  if (!receipt) return { status: 'not_found' as const, savedReportAvailable: false };

  if (receipt.status === 'done') return { status: 'saved' as const, savedReportAvailable: result?.requestId === requestId };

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

function reusableReport(saved: BenchmarkSavedAnalysis | null, request: BenchmarkAnalysisRequest, activityUpdateMs: number, fence?: BenchmarkAnalysisFence): saved is BenchmarkSavedAnalysis {
  return !!fence?.reuseExisting && !!saved && saved.generatedAtMs >= activityUpdateMs
    && saved.sourceDigest === request.sourceDigest && saved.sourceRevision === request.sourceRevision && saved.language === request.language
    && saved.reference === request.reference && saved.autoAlignTime === request.autoAlignTime
    && JSON.stringify(saved.activityIds) === JSON.stringify(request.activityIds) && JSON.stringify(saved.evidence) === JSON.stringify(request.evidence);
}

function appendReuseReceipt(receipts: ReuseReceipt[], request: BenchmarkAnalysisRequest, fingerprint: string, now: number, saved: BenchmarkSavedAnalysis): void {
  if (receipts.length >= 128) throw new HttpsError('resource-exhausted', 'Too many recent reuse operations. Try again later.');
  receipts.push({ id: request.requestId, fingerprint, createdAtMs: now, reportSignature: createHash('sha256').update(JSON.stringify(saved)).digest('hex') });
}

export function createBenchmarkAnalysisStore(db: () => FirebaseFirestore.Firestore = () => admin.firestore(), clock = Date.now,
  fence?: BenchmarkAnalysisFence): BenchmarkAnalysisStore & { recordReuse(uid: string, request: BenchmarkAnalysisRequest): Promise<void> } {
  async function transaction<T>(uid: string, request: BenchmarkAnalysisRequest,
    action: (state: State, reuseReceipts: ReuseReceipt[], eventCreatedAt: number, now: number, sourceDigest: string, activityUpdateMs: number) => { value: T; write?: boolean; writeReuse?: boolean },
    beforeWrite?: (database: FirebaseFirestore.Firestore, tx: FirebaseFirestore.Transaction) => Promise<void>,
    snapshotCheck: 'strict' | 'allow-reuse' = 'strict'): Promise<T> {
    const database = db();
    const event = database.doc(`users/${uid}/events/${request.eventId}`);
    const metadata = event.collection('metaData').doc('benchmarkAnalysis');
    const reuseMetadata = event.collection('metaData').doc('benchmarkNativeReuse');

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

      const activityUpdateMs = Math.max(...activities.map(activity => activity.updateTime?.toMillis() ?? Infinity));

      if (fence && (eventCreatedAt !== fence.eventCreatedAt || activityUpdateMs > fence.measuredAtMs)) {
        throw new HttpsError('failed-precondition', 'The comparison evidence changed. Read the comparison again.');
      }

      validateBenchmarkTotals(request, activities);
      const previous = stateSnapshot.exists ? stateSchema.parse(stateSnapshot.data()) : undefined;

      const state: State = previous?.eventCreatedAt === eventCreatedAt ? {
        result: previous.result, pending: previous.pending, receipts: previous.receipts.filter(item => item.createdAtMs > now - RECEIPT_RETENTION_MS),
      } : { result: null, pending: null, receipts: [] };

      let reuseReceipts: ReuseReceipt[] = [];

      if (fence) {
        const [prepared] = await tx.getAll(event.collection('metaData').doc('benchmarkEvidence'), { fieldMask: [] });
        const reuseSnapshot = await tx.get(reuseMetadata);
        const previousReuse = reuseSnapshot.exists ? reuseStateSchema.parse(reuseSnapshot.data()) : undefined;
        reuseReceipts = previousReuse?.eventCreatedAt === eventCreatedAt ? previousReuse.receipts.filter(item => item.createdAtMs > now - RECEIPT_RETENTION_MS) : [];
        const preparedVersion = prepared.updateTime ?? null;
        const samePrepared = preparedVersion === null ? fence.preparedUpdateTime === null : fence.preparedUpdateTime?.isEqual(preparedVersion) === true;
        const savedSignature = reportSignature(state.result);
        const reusable = snapshotCheck === 'allow-reuse' && reusableReport(state.result, request, activityUpdateMs, fence);

        if (!samePrepared || (savedSignature !== fence.savedResultSignature && !reusable)) {
          throw new HttpsError('failed-precondition', 'The approved comparison evidence changed. Read the comparison again.');
        }
      }

      const result = action(state, reuseReceipts, eventCreatedAt, now, sourceDigest, activityUpdateMs);

      if (result.write) {
        const value = { ...state, eventCreatedAt, updatedAt: Timestamp.fromMillis(now) };

        if (Buffer.byteLength(JSON.stringify(value), 'utf8') > BENCHMARK_ANALYSIS_MAX_BYTES) {
          throw new HttpsError('resource-exhausted', 'The comparison analysis is too large. Choose fewer recordings.');
        }

        await beforeWrite?.(database, tx);
        tx.set(metadata, value);
      }

      if (result.writeReuse) tx.set(reuseMetadata, { eventCreatedAt, receipts: reuseReceipts, updatedAt: Timestamp.fromMillis(now) });

      return result.value;
    });
  }

  async function settleFailure(uid: string, request: BenchmarkAnalysisRequest, token: string): Promise<void> {
    const database = db();
    const event = database.doc(`users/${uid}/events/${request.eventId}`);
    const metadata = event.collection('metaData').doc('benchmarkAnalysis');

    await database.runTransaction(async tx => {
      const now = clock();
      const guard = await getUserDeletionGuardStateInTransaction(database, tx, uid, now);

      if (guard.shouldSkip) return;
      const [eventSnapshot, stateSnapshot] = await tx.getAll(event, metadata);
      const eventCreatedAt = eventSnapshot.createTime?.toMillis();
      const source = eventSnapshot.data();
      const state = stateSchema.safeParse(stateSnapshot.data());

      if (!source || eventCreatedAt === undefined || !isBenchmarkAnalysisEvent(source)
        || !state.success || state.data.eventCreatedAt !== eventCreatedAt) return;
      const pending = state.data.pending;
      const receipt = state.data.receipts.find(item => item.id === request.requestId && item.status === 'running');

      // A revoked grant or changed source cannot save a report, but the original lease owner can settle its failed attempt.
      if (!receipt || pending?.id !== request.requestId || pending.token !== token || pending.eventCreatedAt !== eventCreatedAt) return;
      receipt.status = 'failed';
      tx.update(metadata, { pending: null, receipts: state.data.receipts, updatedAt: Timestamp.fromMillis(now) });
    });
  }

  return {
    recordReuse: (uid, request) => transaction(uid, request, (state, reuseReceipts, _eventCreatedAt, now, _sourceDigest, activityUpdateMs) => {
      if (state.receipts.some(item => item.id === request.requestId) || reuseReceipts.some(item => item.id === request.requestId)) return { value: undefined };
      const saved = state.result;

      if (!reusableReport(saved, request, activityUpdateMs, fence)) throw new HttpsError('failed-precondition', 'The saved comparison report changed. Read the comparison again.');
      appendReuseReceipt(reuseReceipts, request, createHash('sha256').update(JSON.stringify(benchmarkRequestSchema.parse(request))).digest('hex'), now, saved);

      return { value: undefined, writeReuse: true };
    }, undefined, 'allow-reuse'),
    begin: (uid, request) => transaction<{ token: string; eventCreatedAt: number; fingerprint: string } | { response: BenchmarkSavedAnalysis }>(uid, request, (state, reuseReceipts, eventCreatedAt, now, sourceDigest, activityUpdateMs) => {
      const fingerprint = createHash('sha256').update(JSON.stringify(request)).digest('hex');
      const reused = reuseReceipts.find(item => item.id === request.requestId);

      if (reused) {
        if (reused.fingerprint !== fingerprint) throw new HttpsError('invalid-argument', 'This request belongs to different evidence.');

        if (state.result && reportSignature(state.result) === reused.reportSignature) return { value: { response: state.result } };

        throw new HttpsError('failed-precondition', 'This request cannot be replayed. Generate again for a new analysis.', { reason: BENCHMARK_TERMINAL_RECEIPT_REASON });
      }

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

      if (reusableReport(saved, request, activityUpdateMs, fence)) {
        appendReuseReceipt(reuseReceipts, request, fingerprint, now, saved);

        return { value: { response: saved }, writeReuse: true };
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
    assertActive: (uid, request, token) => transaction(uid, request, (state, _reuseReceipts, eventCreatedAt, now, sourceDigest) => {
      requireActive(state, request, token, eventCreatedAt, now, sourceDigest);

      return { value: undefined };
    }),
    finish: (uid, request, token, response, reservation?: AssistantQuotaReservation) => response === null
      ? settleFailure(uid, request, token) : transaction(uid, request, (state, _reuseReceipts, eventCreatedAt, now, sourceDigest) => {
        if (!reservation || reservation.userID !== uid) throw new HttpsError('internal', 'Analysis allowance is unavailable.');

        requireActive(state, request, token, eventCreatedAt, now, sourceDigest);

        if (response.sourceDigest !== request.sourceDigest) throw new HttpsError('internal', 'Analysis source verification is unavailable.');

        const receipt = state.receipts.find(item => item.id === request.requestId);

        if (!receipt) throw new HttpsError('aborted', 'Analysis expired.');
        receipt.status = 'done';
        state.result = response;
        state.pending = null;

        return { value: undefined, write: true };
      }, reservation ? async (database, tx) => {
        await finalizeAssistantQuotaReservationInTransaction(database, tx, reservation);
      } : undefined),
  };
}
