import { createHash } from 'node:crypto';
import * as admin from 'firebase-admin';
import { FieldPath, Timestamp } from 'firebase-admin/firestore';
import { z } from 'zod';
import { BENCHMARK_METRIC_TYPES, BENCHMARK_GPS_METRIC, BENCHMARK_TOTAL_METRICS, type BenchmarkEvidence, type BenchmarkFinding,
  type BenchmarkMetric, type BenchmarkPair } from '../../../shared/benchmark-analysis';
import { isBenchmarkAnalysisEvent } from '../../../shared/event-classification';
import { BenchmarkEvidenceReadError, readBenchmarkEvidenceContext } from '../events/benchmark-evidence-context';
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

function digest(value: BenchmarkFilter): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function invalid(message: string): never { throw new McpDataError('invalid_request', message); }

export function projectBenchmarkMetric(metric: BenchmarkMetric, reference: number | null) {
  const total = BENCHMARK_TOTAL_METRICS.includes(metric.type);

  return { metric: metric.type, canonicalUnit: unit(metric.type), measurement: total ? 'whole_recording_statistic' as const
    : metric.type === BENCHMARK_GPS_METRIC ? 'mean_peer_separation' as const : 'overlap_mean' as const,
    readings: metric.values.map((reading, index) => ({ deviceAlias: alias(index), value: reading, validSampleCount: metric.counts[index] })),
    validDevicePairCount: metric.pairs.length, referencePaired: reference === null || total ? null : metric.pairs.some(pair => pair.a === reference || pair.b === reference) };
}

export function projectBenchmarkPair({ a, b, count, ...rest }: BenchmarkPair) { return { a: alias(a), b: alias(b), pairedSampleCount: count, ...rest }; }

export function projectBenchmarkFinding(finding: BenchmarkFinding) {
  const { type, devices, from, to, count, ...rest } = finding;

  return { ...rest, metric: type, canonicalUnit: unit(type), devices: devices.map(alias), fromSeconds: from, toSeconds: to, sampleCount: count };
}

export function projectBenchmarkClock(evidence: BenchmarkEvidence) {
  return { durationSeconds: evidence.duration, stepSeconds: evidence.stepSeconds, expectedCommonClockSampleCount: evidence.expectedSamples };
}

function prioritizedFindings(evidence: BenchmarkEvidence) {
  return [...evidence.findings].sort((a, b) => {
    const priority = (item: BenchmarkFinding) => item.fact === 'window' ? 0 : item.kind === 'quality' ? 1 : 2;

    return priority(a) - priority(b);
  });
}

export type BenchmarkAccess = Pick<McpContentWriteInput, 'uid' | 'connectionId' | 'grantId' | 'scopes' | 'assistantConversationId'>;

export interface BenchmarkReadDependencies {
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

export function decodeBenchmarkEventRef(access: BenchmarkAccess, value: string) {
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

export async function readBenchmarkContext(access: BenchmarkAccess, eventId: string, deps: BenchmarkReadDependencies, includeNativeReuse = false) {
  return readBenchmarkEvidenceContext(deps.db, access.uid, eventId, () => deps.authorize(access), includeNativeReuse);
}

async function getComparison(access: BenchmarkAccess, input: z.infer<typeof BENCHMARK_INPUTS.get_benchmark_comparison>, deps: BenchmarkReadDependencies): Promise<z.infer<typeof BENCHMARK_OUTPUTS.get_benchmark_comparison>> {
  const eventId = decodeBenchmarkEventRef(access, input.comparisonRef);
  const context = await readBenchmarkContext(access, eventId, deps);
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
    clock: evidence ? projectBenchmarkClock(evidence) : null,
    metrics: candidate ? candidate.evidence.metrics.map(metric => projectBenchmarkMetric(metric, candidate.reference)) : [],
    findings: evidence ? prioritizedFindings(evidence).map(projectBenchmarkFinding) : [],
    savedInterpretation: candidate && input.includeSavedInterpretation ? context.compatibleAnalysis?.interpretation ?? candidate.interpretation : null };

  await context.assertStable();

  return result;
}

export function decodeBenchmarkSnapshotRef(access: BenchmarkAccess, eventId: string, value: string) {
  const ref = z.strictObject({ eventId: idSchema, signature: z.string().length(64), historical: z.boolean() }).safeParse(
    decodeOpaqueValue('benchmark_snapshot', value, access.uid, access.connectionId, 'evidence reference'));

  if (!ref.success || ref.data.eventId !== eventId) invalid('Invalid evidence reference.');

  return ref.data;
}

async function getMetric(access: BenchmarkAccess, input: z.infer<typeof BENCHMARK_INPUTS.get_benchmark_metric>, deps: BenchmarkReadDependencies): Promise<z.infer<typeof BENCHMARK_OUTPUTS.get_benchmark_metric>> {
  const eventId = decodeBenchmarkEventRef(access, input.comparisonRef);

  const ref = decodeBenchmarkSnapshotRef(access, eventId, input.snapshotRef);
  const context = await readBenchmarkContext(access, eventId, deps);
  const { selected, status } = context;

  if (!selected || selected.signature !== ref.signature || (status !== 'current' && !(status === 'historical' && ref.historical))) {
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
    .map(({ from, to, ...pair }) => ({ ...projectBenchmarkPair(pair), fromSeconds: from, toSeconds: to }));

  const findings = prioritizedFindings(selected.evidence).filter(finding => finding.type === metric.type && selectedDevices(finding.devices)
    && (!requestedInterval || (finding.from !== null && finding.to !== null && overlaps(finding.from, finding.to)))).map(projectBenchmarkFinding);

  await context.assertStable();

  return { comparisonRef: input.comparisonRef, snapshotRef: input.snapshotRef, status: ref.historical ? 'historical' : 'current',
    metric: projectBenchmarkMetric(metric, selected.reference), pairs: metric.pairs.filter(pair => selectedDevices([pair.a, pair.b])).map(projectBenchmarkPair),
    findings, strongestWindows, requestedInterval, exactCustomInterval: false as const, pairStatisticsScope: 'full_common_clock' as const,
    intervalEvidence: requestedInterval ? strongestWindows.length || findings.length ? 'matching_stored_windows' : 'unavailable' : strongestWindows.length ? 'stored_strongest_windows' : 'unavailable' };
}

export async function readBenchmarkTool(tool: ReadTool, access: McpContentWriteInput, deps = productionDependencies()): Promise<BenchmarkReadResult> {
  if (!access.scopes.includes(BENCHMARK_READ_SCOPE) || access.assistantConversationId) invalid('Device comparison read permission is required.');
  await deps.authorize(access);

  try {
    switch (tool) {
      case 'list_benchmark_comparisons': return await listComparisons(access, BENCHMARK_INPUTS.list_benchmark_comparisons.parse(access.arguments), deps);
      case 'get_benchmark_comparison': return await getComparison(access, BENCHMARK_INPUTS.get_benchmark_comparison.parse(access.arguments), deps);
      case 'get_benchmark_metric': return await getMetric(access, BENCHMARK_INPUTS.get_benchmark_metric.parse(access.arguments), deps);
    }
  } catch (error) {
    if (error instanceof BenchmarkEvidenceReadError) throw new McpDataError(error.reason === 'unavailable' ? 'detail_not_available' : 'invalid_request', error.message);
    throw error;
  }
}
