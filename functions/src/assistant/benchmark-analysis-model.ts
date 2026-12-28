import type { ModelMiddleware } from 'genkit/model';
import {
  BENCHMARK_MODEL_EVIDENCE_MAX_BYTES, BENCHMARK_TOTAL_METRICS, benchmarkInterpretationJSONSchema, benchmarkInterpretationSchema, validateBenchmarkInterpretation,
  type BenchmarkAnalysisRequest, type BenchmarkInterpretation,
} from '../../../shared/benchmark-analysis';
import { assistantGenkit } from './model';

export interface BenchmarkModelUsage {
  inputTokens: number;
  outputTokens: number;
  thoughtsTokens: number;
  available: boolean;
}

const SYSTEM = `You interpret measurements from a same-session sports-device comparison for a hardware reviewer.
The JSON evidence was calculated by Quantified Self. Device labels are explicit aliases such as D1, D2, D3. Use exactly the alias labels present in the evidence; never infer or renumber a device. Each reading and finding lists the relevant aliases. In a finding interpretation, mention only aliases in that finding; in a metric interpretation, mention only aliases in its cited findings.
An optional reference is a comparison baseline only. If referencePaired is false, report missing comparable reference readings for that metric. Other valid peer pairs remain available in the measured matrix when present. Agreement among devices cannot establish accuracy. GNSS separation is relative distance between tracks in meters; its device values are mean separation from peers. Distance totals and R-R RMSSD are whole-recording saved statistics; their validSamples value of one denotes an available saved statistic. Other means and sample counts refer to the overlapping clock. Coverage values are counts of valid samples, including common count where supplied. Null means unavailable, not zero. Constant streams and cadence-lock or dropout detections are possible signal-quality observations; refrain from speculating about their cause. Only when alignmentContext is unavailable, qualify timing certainty after describing the substantive measurements. When alignmentContext is recorded_time_selected or checked, do not add a generic timing caveat. Window evidence covers only the supplied interval. Different power algorithms can disagree without establishing which is correct.
Begin the overall summary with the concrete main measurement observation: strongest relative discrepancy or meaningful agreement, then a short data limitation if relevant. Do not restate that this is a comparison or lead with methodology. Explain contemporaneous sensor differences as separate observations; a dropout does not explain another sensor. State that causes are uncertain if relevant. Write exactly one concise qualitative interpretation for EVERY supplied metric, including unavailable metrics. Reference its evidence IDs.
The findings list is the reviewer's prioritized navigation. FIRST include EVERY supplied finding whose fact is window, coverage, dropout, stuck, or cadence_lock, using its exact ID. Those evidence IDs must appear in findings even when its metric already has a summary. Put the strongest sustained window first. Then for each metric without any included finding, include a representative summary or pair ID, including agreements and unavailable sensors. Verify that every metric is represented and every window and quality evidence ID is present. Add a separate pair finding only when it gives distinct evidence of a marked relative disagreement or meaningful agreement among peers. Avoid repeating a summary as a second finding. Each finding interpretation should be one short sentence, about 20 words or fewer. For a window finding, describe the participating devices and interval divergence qualitatively.
Quantified Self renders exact measurements and chart intervals separately. Use qualitative wording without numerical measurements, percentages, units, or clock times in the summary or interpretations. Device aliases D1, D2, etc. are allowed. Explain uncertainty and relative agreement; do not invent facts, assert causes or rank accuracy. No checklist, action instructions or diagnosis. Use the requested language, preserving evidence IDs and device aliases. Return only structured JSON.`;

export function benchmarkModelProjection(request: BenchmarkAnalysisRequest): string {
  const { evidence, reference, language, autoAlignTime } = request;

  const alias = (index: number) => `D${index + 1}`;

  const projection = {
    language, reference: reference === null ? null : alias(reference), autoAlignTime,
    alignmentContext: !autoAlignTime ? 'recorded_time_selected' : evidence.alignment.includes('unavailable') ? 'unavailable' : 'checked',
    durationSeconds: evidence.duration,
    stepSeconds: evidence.stepSeconds, expectedSamples: evidence.expectedSamples,
    devices: evidence.offsets.map((offsetSeconds, i) => ({ alias: alias(i), offsetSeconds, alignment: evidence.alignment[i] })),
    metrics: evidence.metrics.map(metric => ({ type: metric.type,
      referencePaired: reference === null || BENCHMARK_TOTAL_METRICS.includes(metric.type) ? null : metric.pairs.some(pair => pair.a === reference || pair.b === reference),
      readings: metric.values.map((value, i) => ({
      device: alias(i), value, validSamples: metric.counts[i],
    })) })),
    findings: evidence.findings.map(({ devices, values, ...finding }) => ({ ...finding,
      readings: devices.map((device, i) => ({ device: alias(device), value: values[i] })),
    })),
  };

  const payload = JSON.stringify(projection);

  if (Buffer.byteLength(payload, 'utf8') > BENCHMARK_MODEL_EVIDENCE_MAX_BYTES) throw new Error('Model evidence is too large.');

  return payload;
}

export async function generateBenchmarkInterpretation(request: BenchmarkAnalysisRequest, payload: string,
  onUsage?: (usage: BenchmarkModelUsage) => void, correction = false): Promise<BenchmarkInterpretation> {
  const middleware: ModelMiddleware = async (input, next) => {
    const response = await next(input);
    const usage = response.usage;
    const valid = (value: number | undefined): value is number => value !== undefined && Number.isFinite(value) && value >= 0;

    try {
      onUsage?.({ available: valid(usage?.inputTokens) && valid(usage?.outputTokens)
        && (usage?.thoughtsTokens === undefined || valid(usage.thoughtsTokens)),
      inputTokens: valid(usage?.inputTokens) ? usage.inputTokens : 0,
      outputTokens: valid(usage?.outputTokens) ? usage.outputTokens : 0,
      thoughtsTokens: valid(usage?.thoughtsTokens) ? usage.thoughtsTokens : 0 });
    } catch { /* Observability cannot change generation success. */ }

    return response;
  };

  const response = await assistantGenkit.generate({
    system: correction ? `${SYSTEM}\nThe previous response was invalid. Include every window and quality finding, one metric entry per metric, use exact supplied evidence IDs and aliases, and omit numeric measurements.` : SYSTEM,
    prompt: payload,
    output: { format: 'json', jsonSchema: benchmarkInterpretationJSONSchema() },
    config: { maxOutputTokens: 4096, temperature: 0.2 }, use: [middleware],
  });

  return validateBenchmarkInterpretation(benchmarkInterpretationSchema.parse(response.output), request.evidence);
}
