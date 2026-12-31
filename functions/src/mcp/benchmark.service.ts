import { createHash } from 'node:crypto';
import * as admin from 'firebase-admin';
import { FieldPath, Timestamp } from 'firebase-admin/firestore';
import { z } from 'zod';
import { BENCHMARK_METRIC_TYPES, BENCHMARK_GPS_METRIC, BENCHMARK_TOTAL_METRICS, benchmarkSavedAnalysisSchema,
  validateBenchmarkDomain, validateBenchmarkInterpretation, type BenchmarkEvidence, type BenchmarkFinding,
  type BenchmarkMetric, type BenchmarkPair, type BenchmarkSavedAnalysis } from '../../../shared/benchmark-analysis';
import { benchmarkEvidenceSnapshotSchema, validateBenchmarkEvidenceInput, type BenchmarkEvidenceSnapshot } from '../../../shared/benchmark-evidence-snapshot';
import type { BenchmarkMetricWindows } from '../../../shared/benchmark-group-evidence';
import { isBenchmarkAnalysisEvent } from '../../../shared/event-classification';
import { benchmarkSourceDigest } from '../events/benchmark-evidence-store';
import { decodeOpaqueValue, encodeOpaqueValue, McpDataError } from './data.service';
import { readAccessGeneration, McpContentWriteError, type McpContentWriteInput } from './content-write.service';
import { BENCHMARK_INPUTS, BENCHMARK_OUTPUTS, BENCHMARK_READ_SCOPE, type BENCHMARK_READ_TOOLS, type BenchmarkReadResult } from './benchmark.schemas';

type ReadTool = typeof BENCHMARK_READ_TOOLS[number];

const MAX_SCANNED_COMPARISONS = 100;
const idSchema = z.string().min(1).max(150).regex(/^[^/]+$/);
const alias = (index: number) => `D${index + 1}`;

const metricUnits = ['meters', 'meters', 'meters', 'beats_per_minute', 'meters_per_second', 'meters', 'revolutions_per_minute', 'watts',
  'milliseconds', 'millimeters', 'celsius', 'percent', 'breaths_per_minute', 'strokes_per_minute', 'milliseconds', 'milliseconds'] as const;

function unit(type: string) { return metricUnits[BENCHMARK_METRIC_TYPES.indexOf(type)]!; }

type BenchmarkTimestamp = number | Date | Timestamp | null | undefined;

const timestampSchema = z.union([z.number().finite(), z.date(), z.instanceof(Timestamp)]);

function timestamp(value: BenchmarkTimestamp): number | null {
  const parsed = timestampSchema.safeParse(value);

  if (!parsed.success) return null;
  const time = parsed.data;

  if (time instanceof Date) return time.getTime();

  if (time instanceof Timestamp) return time.toMillis();

  return time;
}

type BenchmarkFilter = { startTime: string | null; endTime: string | null; includesLegacy: boolean };

function digest(value: BenchmarkEvidenceSnapshot | BenchmarkSavedAnalysis | BenchmarkEvidence | BenchmarkFilter): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function unavailable(): never { throw new McpDataError('detail_not_available', 'The benchmark comparison is unavailable.'); }

function invalid(message: string): never { throw new McpDataError('invalid_request', message); }

interface EvidenceCandidate {
  preparedAtMs: number;
  eventCreatedAt: number;
  sourceRevision: number;
  activityIds: string[];
  reference: number | null;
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

function fromSaved(value: BenchmarkSavedAnalysis | undefined): EvidenceCandidate | null {
  const parsed = benchmarkSavedAnalysisSchema.safeParse(value);

  if (!parsed.success) return null;
  const saved = parsed.data;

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

  return { ...saved, preparedAtMs: saved.generatedAtMs, windows, sourceDigest: null, signature: digest(saved) };
}

export function projectBenchmarkMetric(metric: BenchmarkMetric, reference: number | null) {
  const total = BENCHMARK_TOTAL_METRICS.includes(metric.type);

  return { metric: metric.type, canonicalUnit: unit(metric.type), measurement: total ? 'whole_recording_statistic' as const
    : metric.type === BENCHMARK_GPS_METRIC ? 'mean_peer_separation' as const : 'overlap_mean' as const,
    readings: metric.values.map((reading, index) => ({ deviceAlias: alias(index), value: reading, validSamples: metric.counts[index] })),
    pairCount: metric.pairs.length, referencePaired: reference === null || total ? null : metric.pairs.some(pair => pair.a === reference || pair.b === reference) };
}

function projectPair({ a, b, ...rest }: BenchmarkPair) { return { a: alias(a), b: alias(b), ...rest }; }

function projectFinding(finding: BenchmarkFinding) {
  const { type, devices, from, to, ...rest } = finding;

  return { ...rest, metric: type, canonicalUnit: unit(type), devices: devices.map(alias), fromSeconds: from, toSeconds: to };
}

function prioritizedFindings(evidence: BenchmarkEvidence) {
  return [...evidence.findings].sort((a, b) => {
    const priority = (item: BenchmarkFinding) => item.fact === 'window' ? 0 : item.kind === 'quality' ? 1 : 2;

    return priority(a) - priority(b);
  });
}

type BenchmarkAccess = Pick<McpContentWriteInput, 'uid' | 'connectionId' | 'grantId' | 'scopes' | 'assistantConversationId'>;

interface BenchmarkReadDependencies {
  db: FirebaseFirestore.Firestore;
  authorize: (access: BenchmarkAccess) => Promise<void>;
}

function productionDependencies(): BenchmarkReadDependencies {
  const db = admin.firestore();

  return { db, authorize: async input => {
    if (input.assistantConversationId || !input.scopes.includes(BENCHMARK_READ_SCOPE)) invalid('Device comparison read permission is required.');

    try { await readAccessGeneration({ db, now: Date.now }, { ...input, arguments: {} }, [BENCHMARK_READ_SCOPE]); }
    catch (error) { if (error instanceof McpContentWriteError) invalid(error.message); throw error; }
  } };
}

function decodeEventRef(access: BenchmarkAccess, value: string) {
  const payload = decodeOpaqueValue('benchmark_ref', value, access.uid, access.connectionId, 'comparison reference');
  const id = idSchema.safeParse(payload.eventId);

  if (!id.success) invalid('Invalid comparison reference.');

  return id.data;
}

export function benchmarkComparisonRef(access: BenchmarkAccess, eventId: string) {
  return encodeOpaqueValue('benchmark_ref', { eventId }, access.uid, access.connectionId);
}

async function listComparisons(access: BenchmarkAccess, input: z.infer<typeof BENCHMARK_INPUTS.list_benchmark_comparisons>, deps: BenchmarkReadDependencies): Promise<z.infer<typeof BENCHMARK_OUTPUTS.list_benchmark_comparisons>> {
  const limit = input.limit ?? 10;
  const filter = { startTime: input.startTime ?? null, endTime: input.endTime ?? null, includesLegacy: input.includeLegacy === true };

  if (input.startTime && input.endTime && Date.parse(input.startTime) > Date.parse(input.endTime)) invalid('Invalid comparison date range.');
  let query: FirebaseFirestore.Query = deps.db.collection('users').doc(access.uid).collection('events').orderBy('startDate', 'desc').orderBy(FieldPath.documentId(), 'desc');

  if (!filter.includesLegacy) query = query.where('mergeType', '==', 'benchmark');

  if (input.startTime) query = query.where('startDate', '>=', Date.parse(input.startTime));

  if (input.endTime) query = query.where('startDate', '<=', Date.parse(input.endTime));

  if (input.cursor) {
    const cursor = decodeOpaqueValue('benchmark_cursor', input.cursor, access.uid, access.connectionId, 'comparison cursor');
    const previous = z.strictObject({ filter: z.string(), time: z.number(), id: idSchema }).safeParse(cursor);

    if (!previous.success || previous.data.filter !== digest(filter)) invalid('Invalid comparison cursor.');
    query = query.startAfter(previous.data.time, previous.data.id);
  }

  const scanLimit = filter.includesLegacy ? MAX_SCANNED_COMPARISONS : limit;
  const results = await query.select('startDate', 'mergeType', 'isMerge', 'activitiesCount', 'sourceFilesCount', 'benchmarkSourceWritePending').limit(scanLimit + 1).get();
  const comparisons: z.infer<typeof BENCHMARK_OUTPUTS.list_benchmark_comparisons>['comparisons'] = [];
  let scanned = 0;

  for (const doc of results.docs.slice(0, scanLimit)) {
    scanned++;
    const data = doc.data(), time = timestamp(data.startDate);

    if (time !== null && isBenchmarkAnalysisEvent(data)) {
      const count = z.number().int().nonnegative().safeParse(data.activitiesCount);
      comparisons.push({ comparisonRef: benchmarkComparisonRef(access, doc.id), startTime: new Date(time).toISOString(),
        recordingCount: count.success ? count.data : null, sourceWritePending: data.benchmarkSourceWritePending === true });
    }

    if (comparisons.length >= limit) break;
  }

  const last = results.docs[scanned - 1];
  const complete = scanned === results.docs.length;
  const nextCursor = !complete && last ? encodeOpaqueValue('benchmark_cursor', { filter: digest(filter), time: timestamp(last.get('startDate')), id: last.id }, access.uid, access.connectionId) : null;
  await deps.authorize(access);

  return { comparisons, nextCursor, scanComplete: complete, includesLegacy: filter.includesLegacy };
}

async function readContext(access: BenchmarkAccess, eventId: string, deps: BenchmarkReadDependencies) {
  const event = deps.db.doc(`users/${access.uid}/events/${eventId}`);
  const prepared = event.collection('metaData').doc('benchmarkEvidence');
  const analysis = event.collection('metaData').doc('benchmarkAnalysis');

  const [[parent], [preparedDoc, analysisDoc]] = await Promise.all([
    deps.db.getAll(event, { fieldMask: ['startDate', 'mergeType', 'isMerge', 'benchmarkSourceRevision', 'benchmarkSourceWritePending', 'originalFiles', 'originalFile'] }),
    deps.db.getAll(prepared, analysis),
  ]);

  const data = parent.data(), created = parent.createTime?.toMillis();

  if (!data || !created || !isBenchmarkAnalysisEvent(data)) unavailable();
  const pending = data.benchmarkSourceWritePending === true;
  let candidates: EvidenceCandidate[] = [];

  if (!pending) {
    candidates = [fromPrepared(eventId, preparedDoc.data()?.result), fromSaved(analysisDoc.data()?.result)]
      .filter((candidate): candidate is EvidenceCandidate => !!candidate && candidate.eventCreatedAt === created)
      .sort((a, b) => b.preparedAtMs - a.preparedAtMs);
  }

  let sourceDigest: string | null = null;

  try { sourceDigest = benchmarkSourceDigest(data); } catch { /* Malformed source metadata cannot establish current evidence. */ }

  const revision = data.benchmarkSourceRevision ?? 0;
  const possibleCurrent = candidates.filter(candidate => sourceDigest !== null && candidate.sourceRevision === revision && (!candidate.sourceDigest || candidate.sourceDigest === sourceDigest));
  const activityIds = [...new Set(possibleCurrent.flatMap(candidate => candidate.activityIds))];
  const activities = activityIds.length ? await deps.db.getAll(...activityIds.map(id => deps.db.doc(`users/${access.uid}/activities/${id}`)), { fieldMask: ['eventID', 'startDate'] }) : [];
  const linked = new Map(activities.filter(activity => activity.exists && activity.data()?.eventID === eventId).map(activity => [activity.id, activity]));

  const available = possibleCurrent.filter(candidate => candidate.activityIds.every(id => {
    const activity = linked.get(id);

    return !!activity && (activity.updateTime?.toMillis() ?? Infinity) <= candidate.preparedAtMs;
  }));

  const latest = available[0] ?? candidates[0] ?? null;

  const sameEvidence = (a: EvidenceCandidate, b: EvidenceCandidate) => a.sourceRevision === b.sourceRevision
    && JSON.stringify(a.activityIds) === JSON.stringify(b.activityIds) && a.reference === b.reference
    && digest(a.evidence) === digest(b.evidence);
  // Retain the fuller pair-window snapshot when an equivalent paid result exists.

  const selected = latest ? (available.length ? available : candidates).find(candidate => candidate.sourceDigest && sameEvidence(candidate, latest)) ?? latest : null;
  const current = selected && available.includes(selected) ? selected : undefined;

  const status = pending ? 'write_pending' as const : current ? 'current' as const : selected ? 'historical' as const : 'needs_preparation' as const;

  const compatibleAnalysis = candidates.find(candidate => candidate.interpretation && selected && sameEvidence(candidate, selected));

  const assertStable = async () => {
    const [afterParent, afterPrepared, afterAnalysis] = await deps.db.getAll(event, prepared, analysis, { fieldMask: [] });

    const same = (before: FirebaseFirestore.DocumentSnapshot, after: FirebaseFirestore.DocumentSnapshot) => before.exists === after.exists
      && (!before.updateTime || !after.updateTime ? before.updateTime === after.updateTime
        : before.updateTime.isEqual(after.updateTime));

    if (!same(parent, afterParent) || !same(preparedDoc, afterPrepared) || !same(analysisDoc, afterAnalysis)) invalid('The comparison changed. Read it again.');

    if (current) {
      const afterActivities = await deps.db.getAll(...current.activityIds.map(id => linked.get(id)!.ref), { fieldMask: ['eventID'] });

      if (afterActivities.some(activity => !same(linked.get(activity.id)!, activity) || activity.data()?.eventID !== eventId)) invalid('The comparison recordings changed. Read it again.');
    }

    await deps.authorize(access);
  };

  return { data, selected, status, linked, compatibleAnalysis, assertStable };
}

async function getComparison(access: BenchmarkAccess, input: z.infer<typeof BENCHMARK_INPUTS.get_benchmark_comparison>, deps: BenchmarkReadDependencies): Promise<z.infer<typeof BENCHMARK_OUTPUTS.get_benchmark_comparison>> {
  const eventId = decodeEventRef(access, input.comparisonRef);
  const context = await readContext(access, eventId, deps);
  const { selected, status, linked } = context;
  const candidate = status === 'current' || input.includeHistorical ? selected : null;
  const evidence = candidate?.evidence;
  const snapshotRef = candidate ? encodeOpaqueValue('benchmark_snapshot', { eventId, signature: candidate.signature, historical: status === 'historical' }, access.uid, access.connectionId) : null;
  const start = evidence?.startMs ?? timestamp(context.data.startDate);
  const sourceFiles = Array.isArray(context.data.originalFiles) ? context.data.originalFiles.length : context.data.originalFile ? 1 : 0;
  const allowSamples = status === 'current' && access.scopes.includes('activity-details:read') && sourceFiles >= 1 && sourceFiles <= 4;

  const devices = candidate?.activityIds.map((id, index) => {
    const activityStart = timestamp(linked.get(id)?.data()?.startDate);
    const activityRef = allowSamples && activityStart !== null ? encodeOpaqueValue('activity_ref', { eventId, activityId: id }, access.uid, access.connectionId) : null;

    return { alias: alias(index), displayLabel: candidate.deviceLabels?.[index] ?? null, alignment: candidate.evidence.alignment[index], offsetSeconds: candidate.evidence.offsets[index], activityRef,
      activityOffsetSeconds: activityRef && activityStart !== null ? (candidate.evidence.startMs - activityStart) / 1000 - candidate.evidence.offsets[index] : null };
  }) ?? [];

  const result = { comparisonRef: input.comparisonRef, status, snapshotRef, startTime: start === null ? null : new Date(start).toISOString(),
    preparedAtMs: candidate?.preparedAtMs ?? null, reference: candidate?.reference == null ? null : alias(candidate.reference), devices,
    clock: evidence ? { durationSeconds: evidence.duration, stepSeconds: evidence.stepSeconds, expectedSamples: evidence.expectedSamples } : null,
    metrics: candidate ? candidate.evidence.metrics.map(metric => projectBenchmarkMetric(metric, candidate.reference)) : [],
    findings: evidence ? prioritizedFindings(evidence).map(projectFinding) : [],
    savedInterpretation: candidate && input.includeSavedInterpretation ? context.compatibleAnalysis?.interpretation ?? candidate.interpretation : null };

  await context.assertStable();

  return result;
}

async function getMetric(access: BenchmarkAccess, input: z.infer<typeof BENCHMARK_INPUTS.get_benchmark_metric>, deps: BenchmarkReadDependencies): Promise<z.infer<typeof BENCHMARK_OUTPUTS.get_benchmark_metric>> {
  const eventId = decodeEventRef(access, input.comparisonRef);

  const ref = z.strictObject({ eventId: idSchema, signature: z.string().length(64), historical: z.boolean() }).safeParse(
    decodeOpaqueValue('benchmark_snapshot', input.snapshotRef, access.uid, access.connectionId, 'evidence reference'));

  if (!ref.success || ref.data.eventId !== eventId) invalid('Invalid evidence reference.');
  const context = await readContext(access, eventId, deps);
  const { selected, status } = context;

  if (!selected || selected.signature !== ref.data.signature || (status !== 'current' && !(status === 'historical' && ref.data.historical))) {
    invalid('The comparison evidence changed. Read the comparison again.');
  }

  const metric = selected.evidence.metrics.find(item => item.type === input.metric);

  if (!metric) throw new McpDataError('invalid_metric', 'This metric is unavailable in the comparison.');

  if (input.devices && (new Set(input.devices).size !== input.devices.length || input.devices.some(device => Number(device.slice(1)) > selected.activityIds.length))) invalid('Invalid device selection.');

  if ((input.fromSeconds === undefined) !== (input.toSeconds === undefined) || (input.fromSeconds !== undefined && input.toSeconds !== undefined
    && (input.fromSeconds >= input.toSeconds || input.toSeconds > selected.evidence.duration))) invalid('Invalid comparison interval.');
  const requestedInterval = input.fromSeconds === undefined ? null : { fromSeconds: input.fromSeconds, toSeconds: input.toSeconds! };
  const selectedDevices = (devices: number[]) => !input.devices || devices.every(device => input.devices!.includes(alias(device)));
  const overlaps = (from: number, to: number) => !requestedInterval || (from >= requestedInterval.fromSeconds && to <= requestedInterval.toSeconds);

  const strongestWindows = (selected.windows.find(item => item.type === metric.type)?.windows ?? []).filter(window => selectedDevices([window.a, window.b]) && overlaps(window.from, window.to))
    .map(({ from, to, ...pair }) => ({ ...projectPair(pair), fromSeconds: from, toSeconds: to }));

  const findings = prioritizedFindings(selected.evidence).filter(finding => finding.type === metric.type && selectedDevices(finding.devices)
    && (!requestedInterval || (finding.from !== null && finding.to !== null && overlaps(finding.from, finding.to)))).map(projectFinding);

  await context.assertStable();

  return { comparisonRef: input.comparisonRef, snapshotRef: input.snapshotRef, status: ref.data.historical ? 'historical' : 'current',
    metric: projectBenchmarkMetric(metric, selected.reference), pairs: metric.pairs.filter(pair => selectedDevices([pair.a, pair.b])).map(projectPair),
    findings, strongestWindows, requestedInterval, exactCustomInterval: false as const, pairStatisticsScope: 'full_common_clock' as const,
    intervalEvidence: requestedInterval ? strongestWindows.length || findings.length ? 'matching_stored_windows' : 'unavailable' : strongestWindows.length ? 'stored_strongest_windows' : 'unavailable' };
}

export async function readBenchmarkTool(tool: ReadTool, access: McpContentWriteInput, deps = productionDependencies()): Promise<BenchmarkReadResult> {
  if (!access.scopes.includes(BENCHMARK_READ_SCOPE) || access.assistantConversationId) invalid('Device comparison read permission is required.');
  await deps.authorize(access);

  switch (tool) {
    case 'list_benchmark_comparisons': return listComparisons(access, BENCHMARK_INPUTS[tool].parse(access.arguments), deps);
    case 'get_benchmark_comparison': return getComparison(access, BENCHMARK_INPUTS[tool].parse(access.arguments), deps);
    case 'get_benchmark_metric': return getMetric(access, BENCHMARK_INPUTS[tool].parse(access.arguments), deps);
  }
}
