import { z } from 'zod';
import { BENCHMARK_ANALYSIS_MAX_BYTES, benchmarkEvidenceSchema, benchmarkRequestSchema, benchmarkSavedAnalysisSchema, validateBenchmarkDomain } from './benchmark-analysis';
import { analyzeBenchmarkGroup, type BenchmarkMetricWindows, type BenchmarkRecording } from './benchmark-group-evidence';

const metricSchema = benchmarkEvidenceSchema.shape.metrics.element;

export const benchmarkPairWindowSchema = metricSchema.shape.pairs.element.extend({
  from: z.number().finite().nonnegative(), to: z.number().finite().positive(),
});

export const benchmarkMetricWindowsSchema = z.strictObject({
  type: metricSchema.shape.type, windows: z.array(benchmarkPairWindowSchema).max(45),
});

const sourceFileSchema = z.object({ path: z.string(), bucket: z.string().optional(), generation: z.string().optional() });
const sourceMetadataSchema = z.object({ originalFiles: z.array(sourceFileSchema).optional(), originalFile: sourceFileSchema.optional() });

export type BenchmarkSourceMetadata = z.input<typeof sourceMetadataSchema>;

export function benchmarkSourceManifest(event: BenchmarkSourceMetadata): string {
  const source = sourceMetadataSchema.parse(event);
  const files = source.originalFiles?.length ? source.originalFiles : source.originalFile ? [source.originalFile] : [];

  return JSON.stringify(files.map(file => [file.path, file.bucket ?? null, file.generation ?? null]));
}

export const benchmarkDeviceLabelSchema = z.string().trim().min(1).max(80).regex(/^[\p{L}\p{N} ()+.,_-]+$/u)
  .refine(label => !/[0-9]{6,}|[0-9a-f]{12,}/i.test(label));

export const benchmarkEvidenceInputSchema = benchmarkRequestSchema.pick({
  eventId: true, activityIds: true, sourceRevision: true, reference: true, autoAlignTime: true, evidence: true,
}).extend({ windows: z.array(benchmarkMetricWindowsSchema).max(16), deviceLabels: z.array(benchmarkDeviceLabelSchema.nullable()).min(2).max(10).optional() });

export function safeBenchmarkDeviceLabel(value: string | null | undefined): string | null {
  return benchmarkDeviceLabelSchema.safeParse(value).data ?? null;
}

export type BenchmarkEvidenceInput = z.infer<typeof benchmarkEvidenceInputSchema>;

export const benchmarkEvidenceSnapshotSchema = benchmarkEvidenceInputSchema.omit({ eventId: true }).extend({
  version: z.literal(1), preparedAtMs: z.number().int().positive(), eventCreatedAt: z.number().int().positive(),
  sourceDigest: z.string().regex(/^[a-f0-9]{64}$/),
  provenance: z.enum(['upload', 'app']),
});

export type BenchmarkEvidenceSnapshot = z.infer<typeof benchmarkEvidenceSnapshotSchema>;

export const benchmarkEvidenceReadinessSchema = z.strictObject({
  status: z.enum(['current', 'historical', 'needs_preparation', 'write_pending']),
  sourceRevision: z.number().int().nonnegative(), pending: z.boolean(), result: benchmarkSavedAnalysisSchema.nullable(),
  savedReportCurrent: z.boolean().optional(),
});

export type BenchmarkEvidenceReadiness = z.infer<typeof benchmarkEvidenceReadinessSchema>;


export function validateBenchmarkEvidenceInput(input: BenchmarkEvidenceInput): BenchmarkEvidenceInput {
  validateBenchmarkDomain(input);

  if (input.deviceLabels && input.deviceLabels.length !== input.activityIds.length) throw new Error('Invalid device labels.');
  const { evidence, windows } = input;

  if (new Set(windows.map(metric => metric.type)).size !== windows.length) throw new Error('Duplicate metric windows.');

  for (const metric of windows) {
    const corresponding = evidence.metrics.find(item => item.type === metric.type);

    if (!corresponding || new Set(metric.windows.map(pair => `${pair.a}:${pair.b}`)).size !== metric.windows.length) {
      throw new Error('Invalid metric windows.');
    }

    for (const window of metric.windows) {
      const pair = corresponding.pairs.find(item => item.a === window.a && item.b === window.b);

      if (!pair || window.count > pair.count || window.from >= window.to || window.to > evidence.duration
        || window.count > Math.floor((window.to - window.from) / evidence.stepSeconds) + 1) {
        throw new Error('Invalid measured window.');
      }
    }
  }

  if (new TextEncoder().encode(JSON.stringify(input)).length > BENCHMARK_ANALYSIS_MAX_BYTES - 1024) {
    throw new Error('Benchmark evidence exceeds the storage limit.');
  }

  return input;
}

export function prepareBenchmarkEvidence(options: Omit<BenchmarkEvidenceInput, 'evidence' | 'windows'>,
  recordings: readonly BenchmarkRecording[]): BenchmarkEvidenceInput {
  const windows: BenchmarkMetricWindows[] = [];
  const evidence = analyzeBenchmarkGroup(recordings, options.reference, options.autoAlignTime, metric => windows.push(metric));

  const { deviceLabels, ...selection } = options;

  const input: BenchmarkEvidenceInput = { ...selection, evidence, windows };

  if (deviceLabels) input.deviceLabels = deviceLabels;

  return validateBenchmarkEvidenceInput(benchmarkEvidenceInputSchema.parse(input));
}
