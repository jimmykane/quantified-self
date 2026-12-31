import { safeBenchmarkDeviceLabel } from '../../../shared/benchmark-evidence-snapshot';
import { z } from 'zod';
import { BENCHMARK_ALIGNMENT_STATES, BENCHMARK_METRIC_TYPES, benchmarkFindingKinds } from '../../../shared/benchmark-analysis';

export const BENCHMARK_READ_TOOLS = ['list_benchmark_comparisons', 'get_benchmark_comparison', 'get_benchmark_metric'] as const;
export const BENCHMARK_CREATE_TOOL = 'create_benchmark_comparison' as const;
export const BENCHMARK_TOOLS = [...BENCHMARK_READ_TOOLS, BENCHMARK_CREATE_TOOL] as const;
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
  get_benchmark_comparison: z.strictObject({ comparisonRef: reference, includeHistorical: z.boolean().optional(), includeSavedInterpretation: z.boolean().optional() }),
  get_benchmark_metric: z.strictObject({ comparisonRef: reference, snapshotRef: reference, metric,
    devices: z.array(alias).min(1).max(10).optional(), fromSeconds: z.number().nonnegative().optional(), toSeconds: z.number().positive().optional() }),
  create_benchmark_comparison: z.strictObject({ files: z.array(fileSchema).min(2).max(10), deviceLabels: z.array(z.string().trim().min(1).max(80).refine(label => safeBenchmarkDeviceLabel(label) !== null).nullable()).min(2).max(10).optional(), title: z.string().trim().min(1).max(120).optional() }),
} as const;

const device = z.strictObject({ alias, displayLabel: z.string().max(80).nullable(), alignment: z.enum(BENCHMARK_ALIGNMENT_STATES), offsetSeconds: z.number().int(),
  activityRef: reference.nullable(), activityOffsetSeconds: z.number().nullable() });

const reading = z.strictObject({ deviceAlias: alias, value, validSamples: count });

const metricSummary = z.strictObject({ metric, canonicalUnit: unit, measurement: z.enum(['whole_recording_statistic', 'overlap_mean', 'mean_peer_separation']),
  readings: z.array(reading).min(2).max(10), pairCount: count, referencePaired: z.boolean().nullable() });

const finding = z.strictObject({ id: z.string().regex(/^F[1-9][0-9]?$/), metric, canonicalUnit: unit, kind: z.enum(benchmarkFindingKinds),
  fact: z.enum(['summary', 'pair', 'coverage', 'window', 'dropout', 'stuck', 'cadence_lock']), devices: z.array(alias).min(1).max(10),
  values: z.array(value).min(1).max(10), fromSeconds: z.number().nonnegative().nullable(), toSeconds: z.number().nonnegative().nullable(), count: count.nullable(),
  mae: value, correlation: value });

const pair = z.strictObject({ a: alias, b: alias, count, mae: z.number().nonnegative(), meanA: value, meanB: value, bias: value, correlation: value });
const window = pair.extend(interval.shape);
const findingId = z.string().regex(/^F[1-9][0-9]?$/);

const savedInterpretation = z.strictObject({ summary: z.string().min(1).max(900),
  metrics: z.array(z.strictObject({ type: metric, evidenceIds: z.array(findingId).min(1).max(5), interpretation: z.string().min(1).max(450) })).min(1).max(16),
  findings: z.array(z.strictObject({ id: findingId, interpretation: z.string().min(1).max(350) })).min(1).max(40) });

const summary = z.strictObject({ comparisonRef: reference, startTime: instant, recordingCount: count.nullable(), sourceWritePending: z.boolean() });

export const BENCHMARK_OUTPUTS = {
  list_benchmark_comparisons: z.strictObject({ comparisons: z.array(summary).max(25), nextCursor: reference.nullable(), scanComplete: z.boolean(), includesLegacy: z.boolean() }),
  get_benchmark_comparison: z.strictObject({ comparisonRef: reference, status, snapshotRef: reference.nullable(),
    startTime: instant.nullable(), preparedAtMs: count.nullable(), reference: alias.nullable(), clock: z.strictObject({ durationSeconds: z.number().positive(), stepSeconds: count, expectedSamples: count }).nullable(),
    devices: z.array(device).max(10), metrics: z.array(metricSummary).max(16), findings: z.array(finding).max(40),
    savedInterpretation: savedInterpretation.nullable() }),
  get_benchmark_metric: z.strictObject({ comparisonRef: reference, snapshotRef: reference, status: z.enum(['current', 'historical']),
    metric: metricSummary, pairs: z.array(pair).max(45), findings: z.array(finding).max(40), strongestWindows: z.array(window).max(45),
    requestedInterval: interval.nullable(), pairStatisticsScope: z.literal('full_common_clock'), intervalEvidence: z.enum(['stored_strongest_windows', 'matching_stored_windows', 'unavailable']),
    exactCustomInterval: z.literal(false) }),
  create_benchmark_comparison: z.strictObject({ comparisonRef: reference, recordingCount: count, sourceFileCount: count, alreadyExists: z.boolean() }),
} as const;

export type BenchmarkToolName = typeof BENCHMARK_TOOLS[number];

export type BenchmarkReadResult = z.infer<typeof BENCHMARK_OUTPUTS[typeof BENCHMARK_READ_TOOLS[number]]>;

export type BenchmarkCreateResult = z.infer<typeof BENCHMARK_OUTPUTS.create_benchmark_comparison>;
