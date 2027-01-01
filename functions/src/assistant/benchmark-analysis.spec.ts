import { describe, expect, it, vi } from 'vitest';
import { genkit, type GenerateResponseData } from 'genkit';
import { benchmarkInterpretationSchema, benchmarkRequestSchema, validateBenchmarkRequest, validateBenchmarkInterpretation,
  type BenchmarkAnalysisRequest, type BenchmarkInterpretation } from '../../../shared/benchmark-analysis';
import { analyzeBenchmarkGroup, benchmarkChartSamples } from '../../../shared/benchmark-group-evidence';
import fixtures from '../../../tools/model-eval/benchmark.cjs';
import evaluator from '../../../tools/model-eval/evaluate.cjs';
import { benchmarkModelProjection, completeBenchmarkInterpretation, generateBenchmarkInterpretation, type BenchmarkModelUsage } from './benchmark-analysis-model';
import { generateBenchmarkAnalysisForOwner, runGenerateBenchmarkAnalysis } from './benchmark-analysis-callable';
import { HttpsError } from 'firebase-functions/v2/https';
import { assistantGenkit } from './model';

const api = { analyzeBenchmarkGroup, validateBenchmarkRequest, validateBenchmarkInterpretation, benchmarkModelProjection };
const cases = fixtures.benchmarkCases;
const request = () => benchmarkRequestSchema.parse(fixtures.benchmarkRequest(cases[1], api));

const interpretationFor = (input: BenchmarkAnalysisRequest): BenchmarkInterpretation => benchmarkInterpretationSchema.parse({
  summary: 'Measured agreement varies across the devices.',
  metrics: input.evidence.metrics.map(metric => ({ type: metric.type, evidenceIds: [input.evidence.findings.find(item => item.type === metric.type)!.id], interpretation: 'Compare the measured values and coverage.' })),
  findings: input.evidence.findings.map(item => ({ id: item.id, interpretation: 'Inspect the measured evidence.' })),
});

function deps() {
  return {
    store: { begin: vi.fn().mockResolvedValue({ token: 'lease', eventCreatedAt: 123, fingerprint: 'a'.repeat(64) }), assertActive: vi.fn().mockResolvedValue(undefined), finish: vi.fn().mockResolvedValue(undefined) },
    legal: vi.fn().mockResolvedValue(undefined), now: () => 1_800_000_000_000,
    reserve: vi.fn().mockResolvedValue({ reservationID: 'reservation' }), release: vi.fn().mockResolvedValue(undefined),
    generate: vi.fn(async (input: BenchmarkAnalysisRequest, _projection: string, usage?: (value: BenchmarkModelUsage) => void) => {
      usage?.({ available: true, inputTokens: 100, outputTokens: 60, thoughtsTokens: 20 });

      return interpretationFor(input);
    }),
  };
}

const auth = { auth: { uid: 'synthetic-owner' }, app: { appId: 'synthetic-app-check' } };

describe('group benchmark evidence', () => {
  it.each(cases)('builds bounded evidence and exercises the production validator for $id', async testCase => {
    const input = fixtures.benchmarkRequest(testCase, api);
    expect(benchmarkRequestSchema.safeParse(input).success).toBe(true);
    expect(input.activityIds).toHaveLength(testCase.devices);
    expect(Buffer.byteLength(benchmarkModelProjection(input))).toBeLessThanOrEqual(24 * 1024);

    const row = await evaluator.runCase(testCase, { ...api,
      generateBenchmarkInterpretation: async (req: BenchmarkAnalysisRequest) => interpretationFor(req),
    });

    expect(row.verdict).toBe('pass');
  });
  it('keeps the private source manifest digest outside the model projection', () => {
    const input = request();
    const pinned = benchmarkRequestSchema.parse({ ...input, sourceDigest: 'a'.repeat(64) });

    expect(benchmarkModelProjection(pinned)).toBe(benchmarkModelProjection(input));
  });
  it('uses all six pairs on the common clock and focuses the same GNSS interval in the chart', () => {
    const input = request(), gps = input.evidence.metrics.find(metric => metric.type === 'GNSS separation')!;
    expect(gps.pairs).toHaveLength(6);
    const finding = input.evidence.findings.find(item => item.type === 'GNSS separation' && item.fact === 'window')!;
    expect(finding.devices).toContain(2);
    expect(finding.from).toBe(240);
    const chart = benchmarkChartSamples(fixtures.recordingsFor(cases[1]), input.evidence, 'GNSS separation', finding.from!, finding.to!);
    expect(chart.every(series => series.points[0].x === finding.from)).toBe(true);
    expect(chart.some(series => series.points.some(point => (point.y ?? 0) > 400))).toBe(true);
    expect(gps.counts[2]).toBeLessThan(input.evidence.expectedSamples);
  });
  it('retains a qualifying localized divergence when a different pair has a larger steady difference', () => {
    const recordings = fixtures.recordingsFor({ ...cases[0], devices: 3 });
    const hr = recordings[0].streams['Heart Rate'];

    const inputs = recordings.map((recording, index) => ({ ...recording, streams: { ...recording.streams,
      'Heart Rate': hr.map((value, i) => value + (index === 1 ? 40 : index === 2 && i >= 120 && i < 180 ? 20 : 0)) } }));

    const evidence = analyzeBenchmarkGroup(inputs, null, false);
    const divergence = evidence.findings.find(item => item.type === 'Heart Rate' && item.fact === 'window');
    expect(divergence).toMatchObject({ devices: [0, 2], from: 120, to: 180, mae: 20 });
  });
  it('reports absent reference coverage while preserving a matching non-reference pair', () => {
    const recordings = fixtures.recordingsFor({ ...cases[0], devices: 3 });
    const hr = recordings[0].streams['Heart Rate'];

    const inputs = [{ ...recordings[0], streams: { Power: recordings[0].streams.Power } },
      ...recordings.slice(1).map(recording => ({ ...recording, streams: { ...recording.streams, 'Heart Rate': hr } }))];

    const evidence = analyzeBenchmarkGroup(inputs, 0, false);
    const metric = evidence.metrics.find(item => item.type === 'Heart Rate');
    expect(metric?.pairs).toMatchObject([{ a: 1, b: 2, mae: 0 }]);
    const findings = evidence.findings.filter(item => item.type === 'Heart Rate');
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ fact: 'coverage', kind: 'quality', values: [0, evidence.expectedSamples, evidence.expectedSamples] });
    const input = validateBenchmarkRequest(benchmarkRequestSchema.parse({ ...request(), activityIds: ['device-1', 'device-2', 'device-3'], reference: 0, evidence }));
    const projected = JSON.parse(benchmarkModelProjection(input));
    expect(projected.metrics.find((item: { type: string }) => item.type === 'Heart Rate').referencePaired).toBe(false);
  });
  it('covers an hour-long sensor-rich four-device comparison with asymmetric sensor coverage', () => {
    const testCase = cases.find(item => item.id === 'benchmark-four-dense-run')!;
    const input = fixtures.benchmarkRequest(testCase, api);
    expect(input.evidence.duration).toBeGreaterThan(3600);
    expect(input.evidence.metrics.find(metric => metric.type === 'Heart Rate')?.counts.filter(count => count > 0)).toHaveLength(2);
    expect(input.evidence.findings).toHaveLength(40);
    expect(input.evidence.metrics.filter(metric => metric.counts.some(count => count > 0)).length).toBeGreaterThan(9);
    expect(() => benchmarkModelProjection(input)).not.toThrow();
  });
  it('represents all 45 pairs for ten recordings and excludes missing HR samples', () => {
    const input = fixtures.benchmarkRequest(cases[4], api);
    const altitude = input.evidence.metrics.find(metric => metric.type === 'Altitude')!;
    const hr = input.evidence.metrics.find(metric => metric.type === 'Heart Rate')!;
    expect(altitude.pairs).toHaveLength(45);
    expect(hr.counts[0]).toBe(input.evidence.expectedSamples);
    expect(hr.counts[9]).toBeLessThan(hr.counts[0]);
  });
  it('keeps constant correlation unavailable and prevents analysis of nonoverlapping recordings', () => {
    const recordings = fixtures.recordingsFor(cases[5]);
    const evidence = analyzeBenchmarkGroup(recordings, null, true);
    expect(evidence.offsets).toEqual([0, 0, 0, 0]);
    expect(evidence.alignment).toEqual(['anchor', 'unavailable', 'unavailable', 'unavailable']);
    expect(evidence.metrics.find(metric => metric.type === 'Altitude')?.pairs.every(pair => pair.correlation === null)).toBe(true);
    expect(() => analyzeBenchmarkGroup([recordings[0], { ...recordings[1], startMs: recordings[0].endMs + 5000 }], null, false)).toThrow('overlap');
  });
  it('retains valid AI text and completes omitted or invalid entries from measured evidence', () => {
    const testCase = cases.find(item => item.id === 'benchmark-four-dense-run')!;
    const input = fixtures.benchmarkRequest(testCase, api), output = interpretationFor(input);
    const good = output.findings[0];
    const missing = input.evidence.findings.find(finding => finding.kind === 'quality')!;
    output.findings = [good, { id: missing.id, interpretation: 'D99 is wrong by 50 percent.' }];
    output.metrics = output.metrics.slice(0, 1);
    output.summary = 'D99 is wrong by 50 percent.';
    const completed = completeBenchmarkInterpretation(output, input);
    expect(completed.summary).toContain(good.interpretation);
    expect(completed.findings.find(finding => finding.id === good.id)).toEqual(good);
    expect(completed.findings.find(finding => finding.id === missing.id)?.interpretation).not.toContain('D99');
    const coverage = input.evidence.findings.find(finding => finding.type === 'Heart Rate' && finding.fact === 'coverage')!;
    expect(completed.findings.find(finding => finding.id === coverage.id)?.interpretation).toBe('No valid readings are available for D2, D4.');
    expect(completed.metrics).toHaveLength(input.evidence.metrics.length);
    expect(() => validateBenchmarkInterpretation(completed, input.evidence)).not.toThrow();
  });
  it('describes a missing second saved total as insufficient comparable data', () => {
    const testCase = cases[0], recordings = fixtures.recordingsFor(testCase);
    const evidence = analyzeBenchmarkGroup([recordings[0], { ...recordings[1], totals: {} }], null, false);
    const input = validateBenchmarkRequest({ ...fixtures.benchmarkRequest(testCase, api), evidence });
    const distance = evidence.findings.find(finding => finding.type === 'Distance')!;
    expect(distance).toMatchObject({ kind: 'quality', fact: 'summary' });
    const output = interpretationFor(input);
    output.findings = output.findings.filter(finding => finding.id !== distance.id);
    output.metrics = output.metrics.filter(metric => metric.type !== 'Distance');
    const completed = completeBenchmarkInterpretation(output, input);
    const expected = 'There are insufficient comparable readings for this metric.';
    expect(completed.findings.find(finding => finding.id === distance.id)?.interpretation).toBe(expected);
    expect(completed.metrics.find(metric => metric.type === 'Distance')?.interpretation).toBe(expected);
  });
  it.each(['findings', 'metrics'] as const)('recovers an entirely empty %s section from evidence', section => {
    const input = request(), output = interpretationFor(input);
    output[section] = [];
    const completed = completeBenchmarkInterpretation(output, input);
    expect(completed.summary).toBe(output.summary);
    expect(completed.metrics).toHaveLength(input.evidence.metrics.length);
    expect(completed.findings.length).toBeGreaterThanOrEqual(input.evidence.metrics.length);
    expect(() => validateBenchmarkInterpretation(completed, input.evidence)).not.toThrow();
  });
  it('recovers missing sections and malformed rows through the actual Genkit output validation', async () => {
    const input = request(), output = interpretationFor(input);
    const ai = genkit({});

    const provider = vi.fn(async (): Promise<GenerateResponseData> => ({ finishReason: 'stop', message: { role: 'model', content: [{ text: JSON.stringify({
      summary: output.summary, metrics: [output.metrics[0], { type: 'invalid' }, null],
    }) }] }, usage: { inputTokens: 100, outputTokens: 20 } }));

    const model = ai.defineModel({ name: 'test/partial-benchmark' }, provider);
    // SAFETY: this test calls the object overload and forwards the same options through an in-memory Genkit model.
    const generate = vi.spyOn(assistantGenkit, 'generate').mockImplementation(options => ai.generate({ ...options as object, model }) as never);

    try {
      const completed = await generateBenchmarkInterpretation(input, benchmarkModelProjection(input));
      expect(provider).toHaveBeenCalledOnce();
      expect(generate).toHaveBeenCalledWith(expect.objectContaining({ output: expect.objectContaining({ format: 'json', constrained: false }) }));
      expect(completed.summary).toBe(output.summary);
      expect(completed.metrics[0]).toEqual(output.metrics[0]);
      expect(completed.metrics).toHaveLength(input.evidence.metrics.length);
      expect(() => validateBenchmarkInterpretation(completed, input.evidence)).not.toThrow();
    } finally { generate.mockRestore(); }
  });
  it('fails instead of inventing an AI analysis when no usable response is returned', () => {
    const input = request();
    expect(() => completeBenchmarkInterpretation({ summary: 'D99', metrics: [], findings: [] }, input)).toThrow('insufficient usable analysis');
  });
  it('omits private IDs and absolute start from the model projection and rejects incorrect references', () => {
    const input = request(), projection = benchmarkModelProjection(input);
    expect(projection).not.toContain(input.eventId);
    expect(projection).not.toContain(String(input.evidence.startMs));
    expect(projection).not.toContain(input.activityIds[0]);
    const invalid = interpretationFor(input);
    invalid.findings[0].id = 'F99';
    expect(() => validateBenchmarkInterpretation(invalid, input.evidence)).toThrow('evidence references');
    const window = input.evidence.findings.find(finding => finding.type === 'GNSS separation' && finding.fact === 'window')!;
    const wrongAlias = interpretationFor(input);
    wrongAlias.findings.find(item => item.id === window.id)!.interpretation = 'D2 and D0 drift apart.';
    expect(() => validateBenchmarkInterpretation(wrongAlias, input.evidence)).toThrow('device alias');
    const wrongPair = interpretationFor(input);
    const unrelated = input.activityIds.findIndex((_, index) => !window.devices.includes(index));
    wrongPair.findings.find(item => item.id === window.id)!.interpretation = `D${unrelated + 1} and D${window.devices[0] + 1} drift apart.`;
    expect(() => validateBenchmarkInterpretation(wrongPair, input.evidence)).toThrow('device alias');
    const omitted = interpretationFor(input);
    omitted.findings = omitted.findings.filter(item => item.id !== window.id);
    expect(() => validateBenchmarkInterpretation(omitted, input.evidence)).toThrow('required interval');
    expect(JSON.parse(projection).findings.find((finding: { id: string }) => finding.id === window.id).readings.map((reading: { device: string }) => reading.device)).toEqual(window.devices.map(device => `D${device + 1}`));

    expect(() => validateBenchmarkRequest({ ...input, activityIds: ['duplicate', 'duplicate'] })).toThrow();
    expect(() => validateBenchmarkRequest({ ...input, evidence: { ...input.evidence, findings: input.evidence.findings.filter(finding => finding.type !== input.evidence.metrics[0].type) } })).toThrow('Missing metric evidence');
  });
});

describe('private benchmark generation and shared allowance', () => {
  it('reserves once and atomically saves the result with its successful charge', async () => {
    const input = request(), dependencies = deps();
    const result = await runGenerateBenchmarkAnalysis(input, auth, dependencies);
    expect(dependencies.reserve).toHaveBeenCalledOnce();
    expect(dependencies.reserve).toHaveBeenCalledBefore(dependencies.generate);
    expect(dependencies.store.finish).toHaveBeenCalledAfter(dependencies.generate);
    expect(dependencies.generate).toHaveBeenCalledOnce();
    expect(result.evidence).toEqual(input.evidence);
    expect(dependencies.store.finish).toHaveBeenCalledWith(auth.auth.uid, input, 'lease', result, { reservationID: 'reservation' });
    expect(dependencies.release).not.toHaveBeenCalled();
    dependencies.store.begin.mockResolvedValueOnce({ response: result });
    expect(await runGenerateBenchmarkAnalysis(input, auth, dependencies)).toEqual(result);
    expect(dependencies.generate).toHaveBeenCalledOnce();
  });
  it('requires authentication and App Check, validates evidence before quota, and respects legal access', async () => {
    const dependencies = deps(), input = request();
    await expect(runGenerateBenchmarkAnalysis(input, {}, dependencies)).rejects.toMatchObject({ code: 'unauthenticated' });
    await expect(runGenerateBenchmarkAnalysis(input, { auth: auth.auth }, dependencies)).rejects.toMatchObject({ code: 'failed-precondition' });
    await expect(runGenerateBenchmarkAnalysis({ ...input, reference: 9 }, auth, dependencies)).rejects.toMatchObject({ code: 'invalid-argument' });
    dependencies.legal.mockRejectedValueOnce(new HttpsError('permission-denied', 'Policy approval required'));
    await expect(runGenerateBenchmarkAnalysis(input, auth, dependencies)).rejects.toMatchObject({ code: 'permission-denied' });
    expect(dependencies.reserve).not.toHaveBeenCalled();
    expect(dependencies.generate).not.toHaveBeenCalled();
  });
  it('releases pre-model reservation on a stale source and never bills a replay', async () => {
    const dependencies = deps(), input = request();
    dependencies.store.assertActive.mockRejectedValueOnce(new HttpsError('failed-precondition', 'Changed source'));
    await expect(runGenerateBenchmarkAnalysis(input, auth, dependencies)).rejects.toMatchObject({ code: 'failed-precondition' });
    expect(dependencies.release).toHaveBeenCalledOnce();
    expect(dependencies.generate).not.toHaveBeenCalled();
  });
  it('does not count whitespace-only model text with valid evidence IDs as a successful analysis', async () => {
    const dependencies = deps(), input = request(), output = interpretationFor(input);
    output.summary = '   ';
    output.findings = output.findings.map(item => ({ ...item, interpretation: '\n ' }));
    output.metrics = output.metrics.map(item => ({ ...item, interpretation: '  ' }));
    dependencies.generate.mockImplementation(async () => completeBenchmarkInterpretation(output, input));
    await expect(runGenerateBenchmarkAnalysis(input, auth, dependencies)).rejects.toMatchObject({ code: 'unavailable' });
    expect(dependencies.generate).toHaveBeenCalledTimes(2);
    expect(dependencies.release).toHaveBeenCalledExactlyOnceWith({ reservationID: 'reservation' });
    expect(dependencies.store.finish).toHaveBeenCalledExactlyOnceWith(auth.auth.uid, input, 'lease', null);
  });
  it('releases the reserved credit and does not retry or save an aborted native generation', async () => {
    const dependencies = deps(), input = request(), controller = new AbortController();
    dependencies.generate.mockImplementationOnce(async () => {
      controller.abort();
      throw controller.signal.reason;
    });
    await expect(generateBenchmarkAnalysisForOwner(auth.auth.uid, input, { abortSignal: controller.signal }, dependencies)).rejects.toMatchObject({ code: 'unavailable' });
    expect(dependencies.generate).toHaveBeenCalledOnce();
    expect(dependencies.release).toHaveBeenCalledExactlyOnceWith({ reservationID: 'reservation' });
    expect(dependencies.store.finish).toHaveBeenCalledExactlyOnceWith(auth.auth.uid, input, 'lease', null);
  });
  it('releases the reserved credit when result persistence fails', async () => {
    const dependencies = deps(), input = request();
    dependencies.store.finish.mockRejectedValueOnce(new Error('Firestore unavailable'));
    await expect(runGenerateBenchmarkAnalysis(input, auth, dependencies)).rejects.toMatchObject({ code: 'unavailable' });
    expect(dependencies.generate).toHaveBeenCalledOnce();
    expect(dependencies.release).toHaveBeenCalledExactlyOnceWith({ reservationID: 'reservation' });
    expect(dependencies.store.finish).toHaveBeenLastCalledWith(auth.auth.uid, input, 'lease', null);
  });
  it('makes at most one recovery attempt, releases failed generation and retains the prior result', async () => {
    const dependencies = deps(), input = request();
    dependencies.generate.mockRejectedValue(new Error('Invalid model result'));
    await expect(runGenerateBenchmarkAnalysis(input, auth, dependencies)).rejects.toMatchObject({ code: 'unavailable' });
    expect(dependencies.generate).toHaveBeenCalledTimes(2);
    expect(dependencies.release).toHaveBeenCalledOnce();
    expect(dependencies.store.finish).toHaveBeenCalledExactlyOnceWith(auth.auth.uid, input, 'lease', null);
  });
});
