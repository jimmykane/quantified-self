import { createHash } from 'node:crypto';
import * as admin from 'firebase-admin';
import { HttpsError } from 'firebase-functions/v2/https';
import { z } from 'zod';
import { BENCHMARK_TOTAL_METRICS, BENCHMARK_ANALYSIS_MAX_BYTES } from '../../../shared/benchmark-analysis';
import { benchmarkSourceManifest, benchmarkEvidenceInputSchema, benchmarkEvidenceSnapshotSchema, validateBenchmarkEvidenceInput,
  type BenchmarkEvidenceInput, type BenchmarkEvidenceSnapshot, type BenchmarkSourceMetadata } from '../../../shared/benchmark-evidence-snapshot';
import { isBenchmarkAnalysisEvent } from '../../../shared/event-classification';
import { getUserDeletionGuardStateInTransaction } from '../shared/user-deletion-guard';

export function benchmarkSourceDigest(event: BenchmarkSourceMetadata): string {
  return createHash('sha256').update(benchmarkSourceManifest(event)).digest('hex');
}

export function validateBenchmarkTotals(input: Pick<BenchmarkEvidenceInput, 'evidence'>, activities: FirebaseFirestore.DocumentSnapshot[]): void {
  for (const type of BENCHMARK_TOTAL_METRICS) {
    const metric = input.evidence.metrics.find(item => item.type === type);

    if (!metric) continue;
    activities.forEach((snapshot, device) => {
      const stored = z.number().finite().safeParse(snapshot.data()?.stats?.[type]).data;
      const submitted = metric.values[device];

      if (stored !== undefined && (submitted === null || Math.abs(stored - submitted) > 0.01)) {
        throw new HttpsError('failed-precondition', 'Recorded totals changed. Reload the comparison.');
      }
    });
  }
}

export async function saveBenchmarkEvidence(uid: string, value: BenchmarkEvidenceInput, provenance: BenchmarkEvidenceSnapshot['provenance'],
  options: { db?: FirebaseFirestore.Firestore; now?: number; expectedDigest?: string; authorize?: (db: FirebaseFirestore.Firestore, tx: FirebaseFirestore.Transaction) => Promise<void> } = {}): Promise<BenchmarkEvidenceSnapshot> {
  let input: BenchmarkEvidenceInput;

  try { input = validateBenchmarkEvidenceInput(benchmarkEvidenceInputSchema.parse(value)); }
  catch { throw new HttpsError('invalid-argument', 'Invalid or oversized benchmark evidence.'); }

  const db = options.db ?? admin.firestore();
  const now = options.now ?? Date.now();
  const event = db.doc(`users/${uid}/events/${input.eventId}`);
  const target = event.collection('metaData').doc('benchmarkEvidence');

  return db.runTransaction(async tx => {
    const guard = await getUserDeletionGuardStateInTransaction(db, tx, uid, now);

    if (options.authorize) await options.authorize(db, tx);

    if (guard.shouldSkip || guard.demo) throw new HttpsError('permission-denied', 'Comparison is unavailable for this account.');
    const [parent, ...activities] = await tx.getAll(event, ...input.activityIds.map(id => db.doc(`users/${uid}/activities/${id}`)));
    const source = parent.data(), eventCreatedAt = parent.createTime?.toMillis();

    if (!source || !eventCreatedAt || !isBenchmarkAnalysisEvent(source) || source.benchmarkSourceWritePending === true
      || (source.benchmarkSourceRevision ?? 0) !== input.sourceRevision
      || activities.some(activity => !activity.exists || activity.data()?.eventID !== input.eventId)) {
      throw new HttpsError('failed-precondition', 'The comparison changed. Reload the recordings.');
    }

    validateBenchmarkTotals(input, activities);
    const sourceDigest = benchmarkSourceDigest(source);

    if (options.expectedDigest !== undefined && options.expectedDigest !== sourceDigest) {
      throw new HttpsError('failed-precondition', 'The comparison source changed.');
    }

    const { eventId: _eventId, ...prepared } = input;

    const result = benchmarkEvidenceSnapshotSchema.parse({ ...prepared, version: 1, sourceDigest, eventCreatedAt,
      preparedAtMs: now, provenance });

    if (Buffer.byteLength(JSON.stringify(result), 'utf8') > BENCHMARK_ANALYSIS_MAX_BYTES) {
      throw new HttpsError('resource-exhausted', 'Benchmark evidence exceeds the storage limit.');
    }

    tx.set(target, { result });

    return result;
  });
}
