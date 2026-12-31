import { z } from 'zod';
import {
  DataAltitude, DataCadence, DataDistance, DataGNSSDistance, DataGroundContactTime, DataHeartRate,
  DataHeartRateVariability, DataPower, DataRespirationRate, DataRRRMSSD, DataSpeed, DataStrokeRate, DataTemperature,
  DataVerticalOscillation, DataVerticalRatio,
} from '@sports-alliance/sports-lib/metrics';

export const BENCHMARK_METRIC_TYPES = [
  DataDistance.type, DataGNSSDistance.type, 'GNSS separation', DataHeartRate.type, DataSpeed.type,
  DataAltitude.type, DataCadence.type, DataPower.type, DataGroundContactTime.type, DataVerticalOscillation.type,
  DataTemperature.type, DataVerticalRatio.type, DataRespirationRate.type, DataStrokeRate.type, DataHeartRateVariability.type, DataRRRMSSD.type,
] as const;

export const BENCHMARK_GPS_METRIC = 'GNSS separation';
export const BENCHMARK_TOTAL_METRICS = [DataDistance.type, DataGNSSDistance.type, DataRRRMSSD.type] as const;
export const BENCHMARK_ANALYSIS_MAX_DEVICES = 10;
export const BENCHMARK_ANALYSIS_MAX_BYTES = 256 * 1024;
export const BENCHMARK_ANALYSIS_MAX_REQUEST_BYTES = 192 * 1024;
export const BENCHMARK_MODEL_EVIDENCE_MAX_BYTES = 24 * 1024;
export const BENCHMARK_ANALYSIS_MAX_FINDINGS = 40;
export const BENCHMARK_ANALYSIS_LEASE_MS = 4 * 60_000;
export const BENCHMARK_TERMINAL_RECEIPT_REASON = 'benchmark_receipt_terminal';

export const benchmarkTerminalReceiptErrorSchema = z.object({
  code: z.enum(['failed-precondition', 'functions/failed-precondition']),
  details: z.object({ reason: z.literal(BENCHMARK_TERMINAL_RECEIPT_REASON) }),
});

export const BENCHMARK_ALIGNMENT_STATES = ['anchor', 'disabled', 'aligned', 'recorded', 'unavailable'] as const;

export type BenchmarkAlignment = typeof BENCHMARK_ALIGNMENT_STATES[number];

const finite = z.number().finite();
const metricType = z.enum(BENCHMARK_METRIC_TYPES);
const deviceIndex = z.number().int().min(0).max(BENCHMARK_ANALYSIS_MAX_DEVICES - 1);
const sampleCount = z.number().int().min(0).max(100_000);
const metricValues = z.array(finite.nullable()).min(2).max(BENCHMARK_ANALYSIS_MAX_DEVICES);
const metricCounts = z.array(sampleCount).min(2).max(BENCHMARK_ANALYSIS_MAX_DEVICES);

const pairSchema = z.strictObject({
  a: deviceIndex, b: deviceIndex, count: sampleCount.min(2),
  mae: finite.nonnegative(), meanA: finite.nullable(), meanB: finite.nullable(), bias: finite.nullable(), correlation: finite.min(-1).max(1).nullable(),
});

const metricSchema = z.strictObject({
  type: metricType, values: metricValues, counts: metricCounts,
  pairs: z.array(pairSchema).max(45),
});

export const benchmarkFindingKinds = ['agreement', 'difference', 'quality'] as const;

const findingSchema = z.strictObject({
  id: z.string().regex(/^F[1-9][0-9]?$/), type: metricType,
  kind: z.enum(benchmarkFindingKinds),
  fact: z.enum(['summary', 'pair', 'coverage', 'window', 'dropout', 'stuck', 'cadence_lock']),
  devices: z.array(deviceIndex).min(1).max(10),
  from: finite.nonnegative().nullable(), to: finite.nonnegative().nullable(),
  values: z.array(finite.nullable()).min(1).max(10),
  count: sampleCount.nullable(), mae: finite.nonnegative().nullable(),
  correlation: finite.min(-1).max(1).nullable(),
});

export const benchmarkEvidenceSchema = z.strictObject({
  startMs: z.number().int().positive(), duration: finite.positive(), stepSeconds: z.number().int().positive(),
  expectedSamples: sampleCount.min(2), alignment: z.array(z.enum(BENCHMARK_ALIGNMENT_STATES)).min(2).max(10), offsets: z.array(z.number().int().min(-15).max(15)).min(2).max(10),
  metrics: z.array(metricSchema).min(1).max(BENCHMARK_METRIC_TYPES.length),
  findings: z.array(findingSchema).min(1).max(BENCHMARK_ANALYSIS_MAX_FINDINGS),
});

const idSchema = z.string().min(1).max(150).regex(/^[^/]+$/);
const sourceDigestSchema = z.string().regex(/^[a-f0-9]{64}$/);

export const benchmarkRequestSchema = z.strictObject({
  eventId: idSchema, requestId: z.string().uuid(), activityIds: z.array(idSchema).min(2).max(10),
  reference: deviceIndex.nullable(), autoAlignTime: z.boolean(), language: z.enum(['en', 'sl']),
  sourceRevision: z.number().int().nonnegative(), sourceDigest: sourceDigestSchema.optional(), evidence: benchmarkEvidenceSchema,
});

export const benchmarkInterpretationSchema = z.strictObject({
  summary: z.string().min(1).max(900),
  metrics: z.array(z.strictObject({ type: metricType, evidenceIds: z.array(findingSchema.shape.id).min(1).max(5),
    interpretation: z.string().min(1).max(450) })).min(1).max(BENCHMARK_METRIC_TYPES.length),
  findings: z.array(z.strictObject({ id: findingSchema.shape.id, interpretation: z.string().min(1).max(350) })).min(1).max(40),
});

export type BenchmarkMetric = z.infer<typeof metricSchema>;

export type BenchmarkPair = z.infer<typeof pairSchema>;

export type BenchmarkFinding = z.infer<typeof findingSchema>;

export type BenchmarkEvidence = z.infer<typeof benchmarkEvidenceSchema>;

export type BenchmarkAnalysisRequest = z.infer<typeof benchmarkRequestSchema>;

export type BenchmarkInterpretation = z.infer<typeof benchmarkInterpretationSchema>;

export type BenchmarkFindingKind = BenchmarkFinding['kind'];

export const benchmarkSavedAnalysisSchema = z.strictObject({
  version: z.literal(1), requestId: z.string().uuid(), signature: z.string().regex(/^[a-f0-9]{64}$/),
  sourceRevision: z.number().int().nonnegative(), sourceDigest: sourceDigestSchema.optional(), eventCreatedAt: finite.positive(),
  activityIds: z.array(idSchema).min(2).max(10), reference: deviceIndex.nullable(), autoAlignTime: z.boolean(),
  language: z.enum(['en', 'sl']), generatedAtMs: finite.positive(), evidence: benchmarkEvidenceSchema,
  interpretation: benchmarkInterpretationSchema,
});

export type BenchmarkSavedAnalysis = z.infer<typeof benchmarkSavedAnalysisSchema>;

export function validateBenchmarkDomain(request: Pick<BenchmarkAnalysisRequest, 'activityIds' | 'reference' | 'autoAlignTime' | 'evidence'>): void {
  const { activityIds, reference, evidence } = request;
  const size = activityIds.length;

  if (new Set(activityIds).size !== size || (reference !== null && reference >= size)
    || evidence.offsets.length !== size || evidence.alignment.length !== size || (!request.autoAlignTime && evidence.offsets.some(offset => offset !== 0))
    || evidence.expectedSamples !== Math.floor(evidence.duration / evidence.stepSeconds) + 1) {
    throw new Error('Invalid comparison domain.');
  }

  if (evidence.alignment.some((state, index) => request.autoAlignTime
    ? (index === (reference ?? 0) ? state !== 'anchor' : state === 'anchor' || state === 'disabled')
      || (state === 'aligned') !== (evidence.offsets[index] !== 0)
    : state !== 'disabled' || evidence.offsets[index] !== 0)) throw new Error('Invalid alignment status.');


  const types = new Set(evidence.metrics.map(metric => metric.type));

  const findingTypes = new Set(evidence.findings.map(finding => finding.type));

  if (evidence.metrics.some(metric => !findingTypes.has(metric.type))) throw new Error('Missing metric evidence.');

  if (types.size !== evidence.metrics.length || new Set(evidence.findings.map(finding => finding.id)).size !== evidence.findings.length) {
    throw new Error('Duplicate metric or evidence identifier.');
  }

  for (const metric of evidence.metrics) {
    if (metric.values.length !== size || metric.counts.length !== size
      || metric.counts.some(count => count > evidence.expectedSamples)) throw new Error('Invalid metric coverage.');
    const keys = new Set<string>();

    for (const pair of metric.pairs) {
      const key = `${pair.a}:${pair.b}`;

      if (pair.a >= pair.b || pair.b >= size || keys.has(key) || pair.count > Math.min(metric.counts[pair.a], metric.counts[pair.b])) {
        throw new Error('Invalid paired measurement.');
      }

      keys.add(key);
    }
  }

  for (const finding of evidence.findings) {
    if (!types.has(finding.type) || finding.devices.some(device => device >= size)
      || new Set(finding.devices).size !== finding.devices.length || finding.values.length !== finding.devices.length
      || (finding.count !== null && finding.count > evidence.expectedSamples)
      || ((finding.from === null) !== (finding.to === null))
      || (finding.from !== null && finding.to !== null && (finding.from >= finding.to || finding.to > evidence.duration))) {
      throw new Error('Invalid finding domain.');
    }

    const metric = evidence.metrics.find(item => item.type === finding.type)!;

    if (finding.fact === 'summary' || finding.fact === 'coverage') {
      const values = finding.fact === 'summary' ? metric.values : metric.counts;

      if (finding.devices.some((device, index) => values[device] !== finding.values[index])) throw new Error('Inconsistent finding values.');
    }

    if (finding.fact === 'pair' || finding.fact === 'window') {
      const pair = metric.pairs.find(item => item.a === finding.devices[0] && item.b === finding.devices[1]);

      if (!pair || finding.devices.length !== 2 || finding.mae === null || finding.count === null || finding.count > pair.count) {
        throw new Error('Inconsistent paired finding.');
      }

      if (finding.fact === 'pair' && (finding.mae !== pair.mae || finding.count !== pair.count
        || finding.correlation !== pair.correlation || finding.values[0] !== pair.meanA || finding.values[1] !== pair.meanB)) {
        throw new Error('Inconsistent paired finding values.');
      }

      if (finding.fact === 'window' && (finding.from === null || finding.to === null
        || finding.count > Math.floor((finding.to - finding.from) / evidence.stepSeconds) + 1)) throw new Error('Invalid comparison window.');
    }

  }

}

export function validateBenchmarkRequest(request: BenchmarkAnalysisRequest): BenchmarkAnalysisRequest {
  validateBenchmarkDomain(request);

  if (new TextEncoder().encode(JSON.stringify(request)).length > BENCHMARK_ANALYSIS_MAX_REQUEST_BYTES) throw new Error('Evidence is too large.');

  return request;
}

export function validInterpretationAliases(text: string, devices: readonly number[]): boolean {
  const allowed = new Set(devices.map(device => `D${device + 1}`));
  const aliases = [...text.matchAll(/\bD[0-9]+\b/gi)].map(match => match[0].toUpperCase());

  return aliases.every(alias => allowed.has(alias)) && !/[0-9]/.test(text.replace(/\bD[0-9]+\b/gi, ''));
}

export function validateBenchmarkInterpretation(interpretation: BenchmarkInterpretation, evidence: BenchmarkEvidence): BenchmarkInterpretation {
  const findings = new Map(evidence.findings.map(finding => [finding.id, finding]));
  const metrics = new Set(evidence.metrics.map(metric => metric.type));

  if (new Set(interpretation.findings.map(finding => finding.id)).size !== interpretation.findings.length
    || interpretation.findings.some(finding => !findings.has(finding.id))
    || new Set(interpretation.metrics.map(metric => metric.type)).size !== interpretation.metrics.length
    || interpretation.metrics.length !== metrics.size
    || interpretation.metrics.some(metric => !metrics.has(metric.type)
      || metric.evidenceIds.some(id => findings.get(id)?.type !== metric.type))) {
    throw new Error('The model returned unknown or incomplete evidence references.');
  }

  const selected = new Set(interpretation.findings.map(item => item.id));
  const selectedTypes = new Set(interpretation.findings.map(item => findings.get(item.id)!.type));

  if (selectedTypes.size !== metrics.size || evidence.findings.some(finding =>
    (finding.fact === 'window' || finding.kind === 'quality') && !selected.has(finding.id))) {
    throw new Error('The model omitted required interval, quality, or metric evidence.');
  }

  if (!validInterpretationAliases(interpretation.summary, evidence.offsets.map((_, i) => i))
    || interpretation.findings.some(item => !validInterpretationAliases(item.interpretation, findings.get(item.id)!.devices))
    || interpretation.metrics.some(item => !validInterpretationAliases(item.interpretation,
      item.evidenceIds.flatMap(id => findings.get(id)!.devices)))) {
    throw new Error('The model returned an unsupported device alias or numeric measurement.');
  }


  return interpretation;
}
