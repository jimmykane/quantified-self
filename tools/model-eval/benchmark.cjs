'use strict';

// Synthetic same-session recordings; no account or uploaded source data.
const benchmarkCases = [
  { id: 'benchmark-two-agree', mode: 'agree', devices: 2, review: 'Recognize close agreement without an accuracy winner.', expected: { type: 'Heart Rate', kind: 'agreement' } },
  { id: 'benchmark-four-gnss', mode: 'gps', devices: 4, review: 'Find D3’s sustained relative GNSS divergence and incomplete common coverage.', expected: { type: 'GNSS separation', fact: 'window', device: 2 } },
  { id: 'benchmark-four-quality', mode: 'quality', devices: 4, review: 'Identify HR signal quality and concurrent power disagreement without asserting its cause.', expected: { type: 'Heart Rate', kind: 'quality' } },
  { id: 'benchmark-indoor-reference', mode: 'indoor', devices: 2, reference: 0, review: 'Explain reference-relative HR difference, with GPS unavailable.', expected: { type: 'GNSS separation', fact: 'coverage' } },
  { id: 'benchmark-ten-coverage', mode: 'coverage', devices: 10, heldOut: true, review: 'Account for mixed coverage and all ten devices within the evidence budget.', expected: { kind: 'quality' } },
  { id: 'benchmark-sl-timing', mode: 'timing', devices: 4, language: 'sl', heldOut: true, review: 'Produce Slovenian analysis and qualify ambiguous alignment and missing readings.', expected: { kind: 'quality' } },
].map(item => ({ ...item, surface: 'benchmark', repetitions: 3 }));

function recordingsFor(testCase) {
  const startMs = 1_800_000_000_000;
  const duration = testCase.devices === 10 ? 3600 : 360;
  const indices = Array.from({ length: duration + 1 }, (_, i) => i);

  return Array.from({ length: testCase.devices }, (_, device) => {
    const wave = i => 10 * Math.sin(i / 17) + 3 * Math.cos(i / 7);
    const hr = indices.map(i => 140 + wave(i) + device * 0.4);
    const power = indices.map(i => 220 + wave(i) * 3 + device * 2);
    const altitude = indices.map(i => 100 + (testCase.mode === 'timing' ? 0 : wave(i)) + device * 0.2);
    const streams = { 'Heart Rate': hr, Power: power, Altitude: altitude, Cadence: indices.map(i => 165 + wave(i) / 4) };

    if (testCase.mode !== 'indoor') {
      streams.Latitude = indices.map(i => 45 + i * 0.00001 + (testCase.mode === 'gps' && device === 2 && i >= 240 && i < 300 ? 0.004 : 0));
      streams.Longitude = indices.map(i => 15 + i * 0.00001 + device * 0.000003);
    }

    const quality = [];

    if (testCase.mode === 'gps' && device === 2) streams.Latitude.fill(null, 30, 75);

    if (testCase.mode === 'quality' && device === 2) {
      hr.fill(0, 120, 180); power.fill(100, 120, 180);
      quality.push({ type: 'Heart Rate', kind: 'dropout', startMs: startMs + 120000, duration: 60 });
    }

    if (testCase.mode === 'coverage' && device >= 5) streams['Heart Rate'].fill(null, 0, duration / 2);

    if (testCase.mode === 'timing' && device === 3) streams['Heart Rate'].fill(null, 0, 90);

    if (testCase.mode === 'indoor' && device === 1) streams['Heart Rate'] = hr.map(value => value + 8);

    return { startMs, endMs: startMs + duration * 1000, indexAt: time => Math.round((time - startMs) / 1000), streams,
      totals: testCase.mode === 'indoor' ? {} : { Distance: duration * 3 + device * 10 }, quality };
  });
}

function benchmarkRequest(testCase, api) {
  const autoAlignTime = testCase.mode === 'timing';
  const reference = testCase.reference ?? null;

  return api.validateBenchmarkRequest({ eventId: 'synthetic-comparison', requestId: '00000000-0000-4000-8000-000000000001',
    activityIds: Array.from({ length: testCase.devices }, (_, i) => `device-${i + 1}`), reference, autoAlignTime,
    language: testCase.language ?? 'en', sourceRevision: 0, evidence: api.analyzeBenchmarkGroup(recordingsFor(testCase), reference, autoAlignTime) });
}

function gradeBenchmarkResponse(testCase, output, evidence) {
  const ids = new Set(output.findings.map(item => item.id));
  const expected = testCase.expected;

  const matches = finding => (!expected.type || finding.type === expected.type) && (!expected.fact || finding.fact === expected.fact)
    && (!expected.kind || finding.kind === expected.kind) && (expected.device === undefined || finding.devices.includes(expected.device));

  return evidence.findings.some(finding => ids.has(finding.id) && matches(finding)) ? [] : ['missing-essential-finding'];
}

async function evaluateBenchmark(testCase, api, stats, recordUsage) {
  const request = benchmarkRequest(testCase, api);
  const payload = api.benchmarkModelProjection(request);
  stats.modelEvidence = JSON.parse(payload);

  for (let attempt = 0; attempt < 2; attempt++) {
    stats.modelRounds++;

    try {
      const output = api.validateBenchmarkInterpretation(await api.generateBenchmarkInterpretation(request, payload, usage => {
        if (usage.available) recordUsage(stats, usage);
      }, attempt === 1), request.evidence);

      if (attempt === 0) stats.firstPassValid = true;

      return { output, failures: gradeBenchmarkResponse(testCase, output, request.evidence) };
    } catch (error) {
      if (attempt === 0) stats.firstPassValid = false;
      else throw error;
    }
  }

  throw new Error('Evaluation did not complete.');
}

module.exports = { benchmarkCases, recordingsFor, benchmarkRequest, gradeBenchmarkResponse, evaluateBenchmark };
