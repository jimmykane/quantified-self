import { safeBenchmarkDeviceLabel } from '../../../shared/benchmark-evidence-snapshot';
import { z } from 'zod';
import { BENCHMARK_ALIGNMENT_STATES, BENCHMARK_METRIC_TYPES, benchmarkFindingKinds } from '../../../shared/benchmark-analysis';

export const BENCHMARK_READ_TOOLS = ['list_benchmark_comparisons', 'get_benchmark_comparison', 'get_benchmark_metric'] as const;
export const BENCHMARK_CREATE_TOOL = 'create_benchmark_comparison' as const;
export const BENCHMARK_GENERATE_TOOL = 'generate_benchmark_analysis' as const;
export const BENCHMARK_ANALYSIS_STATUS_TOOL = 'get_benchmark_analysis_status' as const;
export const BENCHMARK_TOOLS = [...BENCHMARK_READ_TOOLS, BENCHMARK_CREATE_TOOL, BENCHMARK_GENERATE_TOOL, BENCHMARK_ANALYSIS_STATUS_TOOL] as const;
export const BENCHMARK_READ_SCOPE = 'benchmarks:read';
export const BENCHMARK_WRITE_SCOPE = 'benchmarks:write';

const reference = z.string().min(1).max(1024).regex(/^[A-Za-z0-9_-]+$/);
const alias = z.string().regex(/^D(?:[1-9]|10)$/);
const metric = z.enum(BENCHMARK_METRIC_TYPES);
const unit = z.enum(['meters', 'beats_per_minute', 'meters_per_second', 'revolutions_per_minute', 'watts', 'milliseconds', 'millimeters', 'celsius', 'percent', 'breaths_per_minute', 'strokes_per_minute']);
const count = z.number().int().nonnegative();
const value = z.number().finite().nullable();
const status = z.enum(['current', 'historical', 'needs_preparation', 'write_pending']);
const instant = z.iso.datetime();
const interval = z.strictObject({ fromSeconds: z.number().nonnegative(), toSeconds: z.number().positive() });

const fileSchema = z.strictObject({ file_id: z.string().min(1).max(256), download_url: z.url().max(4096),
  mime_type: z.string().max(120).optional(), file_name: z.string().max(240).optional() });

export const BENCHMARK_INPUTS = {
  list_benchmark_comparisons: z.strictObject({ startTime: instant.optional(), endTime: instant.optional(), limit: z.number().int().min(1).max(25).optional(), includeLegacy: z.boolean().optional(), cursor: reference.optional() }),
  get_benchmark_comparison: z.strictObject({ comparisonRef: reference.describe('Exact comparisonRef from list_benchmark_comparisons.'), includeHistorical: z.boolean().optional().describe('Set true when the user explicitly requests previous or historical comparison evidence. Otherwise historical data is withheld and snapshotRef can be null.'), includeSavedInterpretation: z.boolean().optional() }),
  get_benchmark_metric: z.strictObject({ comparisonRef: reference.describe('Exact comparisonRef of the selected comparison.'),
    snapshotRef: reference.describe('Required exact non-null snapshotRef returned by get_benchmark_comparison. Obtain it from that tool first; never reuse comparisonRef or invent a latest reference.'), metric,
    devices: z.array(alias).min(1).max(10).optional(), fromSeconds: z.number().nonnegative().optional(), toSeconds: z.number().positive().optional() }),
  generate_benchmark_analysis: z.strictObject({
    comparisonRef: reference.describe('Exact comparisonRef of a saved comparison.'),
    snapshotRef: reference.describe('Exact current snapshotRef from the comparison overview; historical evidence cannot be used.'),
    mutationId: z.uuid().describe('Fresh UUID for this explicitly approved native QS generation. Preserve it for status checks and retries of this operation.'),
    language: z.enum(['en', 'sl']).optional().describe('Omit unless the user requests a report language.'),
    regenerate: z.boolean().optional().describe('Omit or false if savedInterpretation is null, including requests to run or generate a report. True only to explicitly replace an existing current saved report for one credit.'),
  }),
  get_benchmark_analysis_status: z.strictObject({ comparisonRef: reference, mutationId: z.uuid().describe('Exact mutationId used for the native QS generation request.') }),
  create_benchmark_comparison: z.strictObject({ files: z.array(fileSchema).min(2).max(10), deviceLabels: z.array(z.string().trim().min(1).max(80).refine(label => safeBenchmarkDeviceLabel(label) !== null).nullable()).min(2).max(10).optional().describe('Omit unless the user explicitly supplied device labels; one entry per file.'), title: z.string().trim().min(1).max(120).optional().describe('Omit unless the user explicitly supplied a title. Quantified Self provides a default.') }),
} as const;

const device = z.strictObject({ alias, displayLabel: z.string().max(80).nullable(), alignment: z.enum(BENCHMARK_ALIGNMENT_STATES), offsetSeconds: z.number().int(),
  activityRef: reference.nullable(), activityOffsetSeconds: z.number().nullable() });

const reading = z.strictObject({ deviceAlias: alias, value, validSampleCount: count.describe('Valid observations for this device and metric.') });

const metricSummary = z.strictObject({ metric, canonicalUnit: unit, measurement: z.enum(['whole_recording_statistic', 'overlap_mean', 'mean_peer_separation']),
  readings: z.array(reading).min(2).max(10), validDevicePairCount: count.describe('Number of distinct unordered device pairs with eligible paired readings, across all devices for this metric.'), referencePaired: z.boolean().nullable() });

const finding = z.strictObject({ id: z.string().regex(/^F[1-9][0-9]?$/), metric, canonicalUnit: unit, kind: z.enum(benchmarkFindingKinds),
  fact: z.enum(['summary', 'pair', 'coverage', 'window', 'dropout', 'stuck', 'cadence_lock']), devices: z.array(alias).min(1).max(10),
  values: z.array(value).min(1).max(10), fromSeconds: z.number().nonnegative().nullable(), toSeconds: z.number().nonnegative().nullable(), sampleCount: count.nullable().describe('Observation count for this finding; may describe shared coverage or an individual pair or interval.'),
  mae: value, correlation: value });

const pair = z.strictObject({ a: alias, b: alias, pairedSampleCount: count.describe('Number of aligned observations in this individual device pair.'), mae: z.number().nonnegative(), meanA: value, meanB: value, bias: value.describe('Signed mean difference B minus A in the canonical unit; null when inapplicable.'), correlation: value });
const window = pair.extend(interval.shape);
const findingId = z.string().regex(/^F[1-9][0-9]?$/);

const savedInterpretation = z.strictObject({ summary: z.string().min(1).max(900),
  metrics: z.array(z.strictObject({ type: metric, evidenceIds: z.array(findingId).min(1).max(5), interpretation: z.string().min(1).max(450) })).min(1).max(16),
  findings: z.array(z.strictObject({ id: findingId, interpretation: z.string().min(1).max(350) })).min(1).max(40) });

const summary = z.strictObject({ comparisonRef: reference, startTime: instant, recordingCount: count.nullable(), sourceWritePending: z.boolean() });

const nativeAnalysisStatus = z.strictObject({ comparisonRef: reference, mutationId: z.uuid(),
  status: z.enum(['saved', 'reused', 'running', 'failed', 'expired', 'not_found']),
  creditCost: z.union([z.literal(0), z.literal(1)]).nullable().describe('QS Assistant credits charged for this operation. Null while its outcome is unconfirmed.'),
  savedReportAvailable: z.boolean(), savedReportCurrent: z.boolean() });

export const BENCHMARK_OUTPUTS = {
  list_benchmark_comparisons: z.strictObject({ comparisons: z.array(summary).max(25), nextCursor: reference.nullable(), scanComplete: z.boolean(), includesLegacy: z.boolean() }),
  get_benchmark_comparison: z.strictObject({ comparisonRef: reference.describe('Exact comparisonRef from list_benchmark_comparisons.'), status, snapshotRef: reference.nullable(),
    startTime: instant.nullable(), preparedAtMs: count.nullable(), reference: alias.nullable(), clock: z.strictObject({ durationSeconds: z.number().positive(), stepSeconds: count, expectedCommonClockSampleCount: count.describe('Expected observation slots on the common time grid, regardless of available readings.') }).nullable(),
    devices: z.array(device).max(10), metrics: z.array(metricSummary).max(16), findings: z.array(finding).max(40),
    savedInterpretation: savedInterpretation.nullable().describe('When requested, a non-null value confirms the saved native report compatible with the selected evidence. Null means no compatible report is available.') }),
  get_benchmark_metric: z.strictObject({ comparisonRef: reference, snapshotRef: reference, status: z.enum(['current', 'historical']),
    metric: metricSummary, pairs: z.array(pair).max(45), findings: z.array(finding).max(40), strongestWindows: z.array(window).max(45),
    requestedInterval: interval.nullable(), pairStatisticsScope: z.literal('full_common_clock'), intervalEvidence: z.enum(['stored_strongest_windows', 'matching_stored_windows', 'unavailable']),
    exactCustomInterval: z.literal(false) }),
  create_benchmark_comparison: z.strictObject({ comparisonRef: reference, recordingCount: count, sourceFileCount: count, alreadyExists: z.boolean() }),
  generate_benchmark_analysis: nativeAnalysisStatus.extend({ savedInterpretation: savedInterpretation.nullable() }),
  get_benchmark_analysis_status: nativeAnalysisStatus,
} as const;

export type BenchmarkToolName = typeof BENCHMARK_TOOLS[number];

export type BenchmarkReadResult = z.infer<typeof BENCHMARK_OUTPUTS[typeof BENCHMARK_READ_TOOLS[number]]>;

export type BenchmarkCreateResult = z.infer<typeof BENCHMARK_OUTPUTS.create_benchmark_comparison>;

export type BenchmarkNativeAnalysisResult = z.infer<typeof BENCHMARK_OUTPUTS.generate_benchmark_analysis>;

export type BenchmarkNativeAnalysisStatus = z.infer<typeof BENCHMARK_OUTPUTS.get_benchmark_analysis_status>;
