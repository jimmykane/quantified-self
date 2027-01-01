import { createHash } from 'node:crypto';
import * as admin from 'firebase-admin';
import { HttpsError } from 'firebase-functions/v2/https';
import { benchmarkSavedAnalysisSchema, validateBenchmarkDomain, validateBenchmarkInterpretation,
  type BenchmarkEvidence, type BenchmarkSavedAnalysis } from '../../../shared/benchmark-analysis';
import { benchmarkEvidenceReadinessSchema, benchmarkEvidenceSnapshotSchema, validateBenchmarkEvidenceInput, type BenchmarkEvidenceSnapshot } from '../../../shared/benchmark-evidence-snapshot';
import type { BenchmarkMetricWindows } from '../../../shared/benchmark-group-evidence';
import { isBenchmarkAnalysisEvent } from '../../../shared/event-classification';
import { benchmarkSourceDigest } from './benchmark-evidence-store';
import { getUserDeletionGuardState } from '../shared/user-deletion-guard';

export class BenchmarkEvidenceReadError extends Error {
  constructor(public readonly reason: 'unavailable' | 'changed', message: string) { super(message); }
}

function digest(value: BenchmarkEvidenceSnapshot | BenchmarkSavedAnalysis | BenchmarkEvidence): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

interface EvidenceCandidate {
  preparedAtMs: number;
  eventCreatedAt: number;
  sourceRevision: number;
  activityIds: string[];
  reference: number | null;
  autoAlignTime: boolean;
  evidence: BenchmarkEvidence;
  windows: BenchmarkMetricWindows[];
  sourceDigest: string | null;
  deviceLabels?: (string | null)[];
  signature: string;
  interpretation: BenchmarkSavedAnalysis['interpretation'] | null;
}

function fromPrepared(eventId: string, value: BenchmarkEvidenceSnapshot | undefined): EvidenceCandidate | null {
  const parsed = benchmarkEvidenceSnapshotSchema.safeParse(value);

  if (!parsed.success) return null;
  const snapshot = parsed.data;

  try { validateBenchmarkEvidenceInput({ eventId, ...snapshot }); } catch { return null; }

  return { ...snapshot, signature: digest(snapshot), interpretation: null };
}

function fromSaved(saved: BenchmarkSavedAnalysis | null): (EvidenceCandidate & { savedAnalysis: BenchmarkSavedAnalysis }) | null {
  if (!saved) return null;

  try { validateBenchmarkDomain(saved); validateBenchmarkInterpretation(saved.interpretation, saved.evidence); } catch { return null; }

  const windows = saved.evidence.metrics.map(metric => ({ type: metric.type,
    windows: saved.evidence.findings.flatMap(finding => {
      if (finding.type !== metric.type || finding.fact !== 'window' || finding.from === null || finding.to === null
        || finding.mae === null || finding.count === null) return [];
      const [a, b] = finding.devices;

      return [{ a, b, count: finding.count, mae: finding.mae, meanA: finding.values[0], meanB: finding.values[1],
        bias: finding.values[0] === null || finding.values[1] === null ? null : finding.values[1] - finding.values[0],
        correlation: finding.correlation, from: finding.from, to: finding.to }];
    }) }));

  return { ...saved, preparedAtMs: saved.generatedAtMs, windows, sourceDigest: saved.sourceDigest ?? null, signature: digest(saved), savedAnalysis: saved };
}

export async function readBenchmarkEvidenceContext(db: FirebaseFirestore.Firestore, uid: string, eventId: string, authorize: () => Promise<void>, includeNativeReuse = false) {
  const event = db.doc(`users/${uid}/events/${eventId}`);
  const prepared = event.collection('metaData').doc('benchmarkEvidence');
  const analysis = event.collection('metaData').doc('benchmarkAnalysis');
  const reuseRefs = includeNativeReuse ? [event.collection('metaData').doc('benchmarkNativeReuse')] : [];

  const [[parent], [preparedDoc, analysisDoc, reuseDoc]] = await Promise.all([
    db.getAll(event, { fieldMask: ['startDate', 'mergeType', 'isMerge', 'benchmarkSourceRevision', 'benchmarkSourceWritePending', 'originalFiles', 'originalFile'] }),
    db.getAll(prepared, analysis, ...reuseRefs),
  ]);

  const data = parent.data(), created = parent.createTime?.toMillis();

  if (!data || !created || !isBenchmarkAnalysisEvent(data)) throw new BenchmarkEvidenceReadError('unavailable', 'The benchmark comparison is unavailable.');
  const pending = data.benchmarkSourceWritePending === true;
  let candidates: EvidenceCandidate[] = [];
  const storedSaved = benchmarkSavedAnalysisSchema.safeParse(analysisDoc.data()?.result).data ?? null;
  const saved = fromSaved(storedSaved);
  const preparedCandidate = fromPrepared(eventId, preparedDoc.data()?.result);

  if (!pending) {
    candidates = [preparedCandidate, saved]
      .filter((candidate): candidate is EvidenceCandidate => !!candidate && candidate.eventCreatedAt === created)
      .sort((a, b) => b.preparedAtMs - a.preparedAtMs);
  }

  let sourceDigest: string | null = null;

  try { sourceDigest = benchmarkSourceDigest(data); } catch { /* Malformed source metadata cannot establish current evidence. */ }

  const revision = data.benchmarkSourceRevision ?? 0;

  const possibleCurrent = candidates.filter(candidate => sourceDigest !== null && candidate.sourceRevision === revision
    && candidate.sourceDigest === sourceDigest);

  const activityIds = [...new Set(possibleCurrent.flatMap(candidate => candidate.activityIds))];
  const activities = activityIds.length ? await db.getAll(...activityIds.map(id => db.doc(`users/${uid}/activities/${id}`)), { fieldMask: ['eventID', 'startDate'] }) : [];
  const linked = new Map(activities.filter(activity => activity.exists && activity.data()?.eventID === eventId).map(activity => [activity.id, activity]));

  const available = possibleCurrent.filter(candidate => candidate.activityIds.every(id => {
    const activity = linked.get(id);

    return !!activity && (activity.updateTime?.toMillis() ?? Infinity) <= candidate.preparedAtMs;
  }));

  const eligible = available.length ? available : candidates;
  const latest = eligible[0] ?? null;

  const sameEvidence = (a: EvidenceCandidate, b: EvidenceCandidate) => a.sourceRevision === b.sourceRevision && a.sourceDigest === b.sourceDigest
    && JSON.stringify(a.activityIds) === JSON.stringify(b.activityIds) && a.reference === b.reference
    && a.autoAlignTime === b.autoAlignTime && digest(a.evidence) === digest(b.evidence);
  // Retain the fuller pair-window snapshot when an equivalent paid result exists.

  const selected = latest && preparedCandidate && eligible.includes(preparedCandidate)
    && sameEvidence(preparedCandidate, latest) ? preparedCandidate : latest;

  const current = selected && available.includes(selected) ? selected : undefined;

  const status = pending ? 'write_pending' as const : current ? 'current' as const : selected ? 'historical' as const : 'needs_preparation' as const;

  const compatibleAnalysis = eligible.find(candidate => candidate.interpretation && selected && sameEvidence(candidate, selected));
  const savedReportCurrent = !!saved && available.includes(saved);

  const assertStable = async (includeSavedReport = false) => {
    const [afterParent, afterPrepared, afterAnalysis, afterReuse] = await db.getAll(event, prepared, analysis, ...reuseRefs, { fieldMask: [] });

    const same = (before: FirebaseFirestore.DocumentSnapshot, after: FirebaseFirestore.DocumentSnapshot) => before.exists === after.exists
      && (!before.updateTime || !after.updateTime ? before.updateTime === after.updateTime
        : before.updateTime.isEqual(after.updateTime));

    if (!same(parent, afterParent) || !same(preparedDoc, afterPrepared) || !same(analysisDoc, afterAnalysis)
      || (reuseDoc && (!afterReuse || !same(reuseDoc, afterReuse)))) throw new BenchmarkEvidenceReadError('changed', 'The comparison changed. Read it again.');

    const currentActivityIds = [...(current?.activityIds ?? [])];

    if (includeSavedReport && saved && savedReportCurrent) currentActivityIds.push(...saved.activityIds);

    if (currentActivityIds.length) {
      const afterActivities = await db.getAll(...[...new Set(currentActivityIds)].map(id => linked.get(id)!.ref), { fieldMask: ['eventID'] });

      if (afterActivities.some(activity => !same(linked.get(activity.id)!, activity) || activity.data()?.eventID !== eventId)) throw new BenchmarkEvidenceReadError('changed', 'The comparison recordings changed. Read it again.');
    }

    await authorize();
  };

  return { data, selected, status, linked, compatibleAnalysis, savedReportCurrent, eventCreatedAt: created, analysisState: analysisDoc.data(),
    preparedUpdateTime: preparedDoc.updateTime ?? null, nativeReuseState: reuseDoc?.data(),
    savedResultSignature: storedSaved?.eventCreatedAt === created ? saved?.signature ?? digest(storedSaved) : null,
    savedAnalysis: saved?.eventCreatedAt === created ? saved.savedAnalysis : null, assertStable };
}

export async function readOwnerBenchmarkEvidenceState(uid: string, eventId: string, db = admin.firestore()) {
  const authorize = async () => {
    if ((await getUserDeletionGuardState(db, uid)).shouldSkip) throw new HttpsError('permission-denied', 'Comparison is unavailable for this account.');
  };

  await authorize();

  try {
    const context = await readBenchmarkEvidenceContext(db, uid, eventId, authorize);
    await context.assertStable(true);

    return benchmarkEvidenceReadinessSchema.parse({ status: context.status, sourceRevision: context.data.benchmarkSourceRevision ?? 0,
      pending: context.data.benchmarkSourceWritePending === true, result: context.savedAnalysis, savedReportCurrent: context.savedReportCurrent });
  } catch (error) {
    if (error instanceof BenchmarkEvidenceReadError) throw new HttpsError(error.reason === 'unavailable' ? 'not-found' : 'failed-precondition', error.message);
    throw error;
  }
}
