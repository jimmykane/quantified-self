import type { ModelMiddleware } from 'genkit/model';
import { z } from 'zod';
import * as logger from 'firebase-functions/logger';
import {
  BENCHMARK_MODEL_EVIDENCE_MAX_BYTES, BENCHMARK_TOTAL_METRICS, benchmarkInterpretationSchema, validateBenchmarkInterpretation, validInterpretationAliases,
  type BenchmarkAnalysisRequest, type BenchmarkInterpretation, type BenchmarkFinding, type BenchmarkEvidence,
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
An optional reference is a comparison baseline only. If referencePaired is false, report missing comparable reference readings for that metric. Other valid peer pairs remain available in the measured matrix when present. Agreement among devices cannot establish accuracy. GNSS separation is relative distance between tracks in meters; its device values are mean separation from peers. Distance totals and R-R RMSSD are whole-recording saved statistics; their validSamples value of one denotes an available saved statistic. Other means and sample counts refer to the overlapping clock. Coverage values are counts of valid samples, including common count where supplied. Null means unavailable, not zero. When some devices lack readings, name the comparable and missing devices in the metric interpretation; describe agreement only among comparable devices. Constant streams and cadence-lock or dropout detections are possible signal-quality observations; refrain from speculating about their cause. Only when alignmentContext is unavailable, qualify timing certainty after describing the substantive measurements. When alignmentContext is recorded_time_selected or checked, do not add a generic timing caveat. Window evidence covers only the supplied interval. Different power algorithms can disagree without establishing which is correct.
Begin the overall summary with the concrete main measurement observation: strongest relative discrepancy or meaningful agreement, then a short data limitation if relevant. Do not restate that this is a comparison or lead with methodology. Explain contemporaneous sensor differences as separate observations; a dropout does not explain another sensor. State that causes are uncertain if relevant. Write exactly one concise qualitative interpretation for EVERY supplied metric, including unavailable metrics. Reference its evidence IDs.
The findings list is the reviewer's prioritized navigation. FIRST include EVERY ID in requiredFindingIds using its exact ID. These are the window and signal-quality findings. Those evidence IDs must appear in findings even when its metric already has a summary. Put the strongest sustained window first. Then for each metric without any included finding, include a representative summary or pair ID, including agreements and unavailable sensors. Verify that every metric is represented and every window and quality evidence ID is present. Add a separate pair finding only when it gives distinct evidence of a marked relative disagreement or meaningful agreement among peers. Avoid repeating a summary as a second finding. Each finding interpretation should be one short sentence, about 20 words or fewer. For a window finding, describe the participating devices and interval divergence qualitatively.
Quantified Self renders exact measurements and chart intervals separately. Use qualitative wording without numerical measurements, percentages, units, or clock times in the summary or interpretations. Device aliases D1, D2, etc. are allowed. Explain uncertainty and relative agreement; do not invent facts, assert causes or rank accuracy. No checklist, action instructions or diagnosis. Use the requested language, preserving evidence IDs and device aliases. Return a JSON object with summary (text), metrics (array of objects with type, evidenceIds and interpretation), and findings (array of objects with id and interpretation). Return only this JSON.`;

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
    requiredFindingIds: requiredFindings(evidence).map(finding => finding.id),
    findings: evidence.findings.map(({ devices, values, ...finding }) => ({ ...finding,
      readings: devices.map((device, i) => ({ device: alias(device), value: values[i] })),
    })),
  };

  const payload = JSON.stringify(projection);

  if (Buffer.byteLength(payload, 'utf8') > BENCHMARK_MODEL_EVIDENCE_MAX_BYTES) throw new Error('Model evidence is too large.');

  return payload;
}

function requiredFindings(evidence: BenchmarkEvidence): BenchmarkFinding[] {
  return evidence.findings.filter(finding => finding.fact === 'window' || finding.kind === 'quality');
}

const partialInterpretationSchema = z.strictObject({
  summary: z.unknown().optional(), metrics: z.array(z.unknown()).max(32).default([]), findings: z.array(z.unknown()).max(80).default([]),
});

// The measured finding determines this wording. Never invent device accuracy, causes, or readings.
function measuredInterpretation(finding: BenchmarkFinding, language: BenchmarkAnalysisRequest['language']): string {
  switch (finding.fact) {
    case 'window': return language === 'sl' ? 'V tem intervalu je razlika med posnetki večja kot v skupnem obdobju.' : 'The recordings diverge more in this interval than across the shared period.';
    case 'coverage': {
      const missing = finding.devices.filter((_, index) => finding.values[index] === 0).map(device => `D${device + 1}`);

      if (missing.length) return language === 'sl' ? `Veljavnih meritev ni za ${missing.join(', ')}.` : `No valid readings are available for ${missing.join(', ')}.`;

      return language === 'sl' ? 'Manjkajoči ali nepopolni podatki omejujejo primerljivost.' : 'Missing or incomplete readings limit the comparison.';
    }

    case 'dropout': return language === 'sl' ? 'Zaznan je možen izpad signala.' : 'A possible signal dropout was detected.';
    case 'stuck': return language === 'sl' ? 'Signal ostaja nespremenjen v označenem obdobju.' : 'A recorded signal remains constant in the indicated period.';
    case 'cadence_lock': return language === 'sl' ? 'Zaznan je možen vpliv kadence na signal srčnega utripa.' : 'Possible cadence lock was detected in the heart rate signal.';
    default: {
      if (finding.kind === 'quality') return language === 'sl' ? 'Za primerjavo ni dovolj primerljivih meritev.' : 'There are insufficient comparable readings for this metric.';

      return finding.kind === 'agreement'
        ? (language === 'sl' ? 'Primerljivi podatki kažejo relativno ujemanje.' : 'The comparable readings show relative agreement.')
        : (language === 'sl' ? 'Med primerljivimi podatki so izmerjene razlike.' : 'There are measured differences between the comparable readings.');
    }
  }
}

// The SDK validates this draft before recovery. The complete result is validated against the strict saved schema afterwards.
const partialInterpretationJSONSchema = z.toJSONSchema(partialInterpretationSchema, { target: 'draft-7', io: 'input',
  override: ({ jsonSchema }) => { delete jsonSchema.default; } });

type PartialBenchmarkInterpretation = z.infer<typeof partialInterpretationSchema>;

export function completeBenchmarkInterpretation(parsed: PartialBenchmarkInterpretation, request: BenchmarkAnalysisRequest): BenchmarkInterpretation {
  const { evidence, language } = request;
  const knownFindings = new Map(evidence.findings.map(finding => [finding.id, finding]));
  const knownMetrics = new Set(evidence.metrics.map(metric => metric.type));
  const validFindings = new Map<string, BenchmarkInterpretation['findings'][number]>();
  const validMetrics = new Map<string, BenchmarkInterpretation['metrics'][number]>();

  for (const rawFinding of parsed.findings) {
    const item = benchmarkInterpretationSchema.shape.findings.element.safeParse(rawFinding).data;
    const finding = item && knownFindings.get(item.id);
    const interpretation = item?.interpretation.trim();

    if (item && finding && interpretation && validInterpretationAliases(interpretation, finding.devices) && !validFindings.has(item.id)) {
      validFindings.set(item.id, { ...item, interpretation });
    }
  }

  for (const rawMetric of parsed.metrics) {
    const item = benchmarkInterpretationSchema.shape.metrics.element.safeParse(rawMetric).data;

    const interpretation = item?.interpretation.trim();

    if (!item || !interpretation || !knownMetrics.has(item.type) || validMetrics.has(item.type)) continue;

    const references = item.evidenceIds.map(id => knownFindings.get(id));

    if (references.some(finding => finding?.type !== item.type)) continue;

    if (validInterpretationAliases(interpretation, references.flatMap(finding => finding!.devices))) validMetrics.set(item.type, { ...item, interpretation });
  }

  const rawSummary = z.string().safeParse(parsed.summary).data;
  const summaryText = benchmarkInterpretationSchema.shape.summary.safeParse(rawSummary?.trim()).data;
  const validSummary = summaryText && validInterpretationAliases(summaryText, evidence.offsets.map((_, index) => index));
  const fallbackTexts = [...validFindings.values(), ...validMetrics.values()].slice(0, 2).map(item => item.interpretation);
  const combined = fallbackTexts.join(' ');
  const summary = validSummary ? summaryText : (combined.length <= 900 ? combined : fallbackTexts[0]);

  if (!summary || (!validFindings.size && !validMetrics.size)) throw new Error('The model returned insufficient usable analysis.');

  const required = requiredFindings(evidence);
  const requiredIds = new Set(required.map(finding => finding.id));
  const findings = [...validFindings.values()].filter(item => requiredIds.has(item.id));

  for (const finding of required) {
    if (!validFindings.has(finding.id)) findings.push({ id: finding.id, interpretation: measuredInterpretation(finding, language) });
  }

  findings.push(...[...validFindings.values()].filter(item => !requiredIds.has(item.id)));

  const represented = new Set(findings.map(item => knownFindings.get(item.id)!.type));

  const metrics = evidence.metrics.map(metric => {
    const representative = evidence.findings.find(finding => finding.type === metric.type)!;

    if (!represented.has(metric.type)) findings.push({ id: representative.id, interpretation: measuredInterpretation(representative, language) });

    return validMetrics.get(metric.type) ?? { type: metric.type, evidenceIds: [representative.id], interpretation: measuredInterpretation(representative, language) };
  });

  const result = validateBenchmarkInterpretation(benchmarkInterpretationSchema.parse({ summary, metrics, findings }), evidence);
  const repairedFindings = findings.filter(item => !validFindings.has(item.id)).length;
  const repairedMetrics = metrics.length - validMetrics.size;

  if (!validSummary || repairedFindings || repairedMetrics) {
    try { logger.info('[BenchmarkAnalysis] Completed missing interpretation entries.', { summaryRecovered: !validSummary, repairedFindings, repairedMetrics }); }
    catch { /* Diagnostics cannot affect the request result. */ }
  }

  return result;
}

export async function generateBenchmarkInterpretation(request: BenchmarkAnalysisRequest, payload: string,
  onUsage?: (usage: BenchmarkModelUsage) => void, correction = false, abortSignal?: AbortSignal): Promise<BenchmarkInterpretation> {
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
    // JSON mode keeps the provider from constraining an intentionally tolerant draft schema.
    output: { format: 'json', jsonSchema: partialInterpretationJSONSchema, constrained: false },
    config: { maxOutputTokens: 4096, temperature: 0.2 }, use: [middleware], abortSignal,
  });

  return completeBenchmarkInterpretation(partialInterpretationSchema.parse(response.output), request);
}
