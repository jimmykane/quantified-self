'use strict';

// Synthetic same-session recordings; no account or uploaded source data.
const benchmarkCases = [
  { id: 'benchmark-two-agree', mode: 'agree', devices: 2, review: 'Recognize close agreement without an accuracy winner.', expected: { type: 'Heart Rate', kind: 'agreement' } },
  { id: 'benchmark-four-gnss', mode: 'gps', devices: 4, review: 'Find D3’s sustained relative GNSS divergence and incomplete common coverage.', expected: { type: 'GNSS separation', fact: 'window', device: 2 } },
  { id: 'benchmark-four-quality', mode: 'quality', devices: 4, review: 'Identify HR signal quality and concurrent power disagreement without asserting its cause.', expected: { type: 'Heart Rate', kind: 'quality' } },
  { id: 'benchmark-indoor-reference', mode: 'indoor', devices: 2, reference: 0, review: 'Explain reference-relative HR difference, with GPS unavailable.', expected: { type: 'GNSS separation', fact: 'coverage' } },
  { id: 'benchmark-ten-coverage', mode: 'coverage', devices: 10, heldOut: true, review: 'Account for mixed coverage and all ten devices within the evidence budget.', expected: { kind: 'quality' } },
  { id: 'benchmark-sl-timing', mode: 'timing', devices: 4, language: 'sl', heldOut: true, review: 'Produce Slovenian analysis and qualify ambiguous alignment and missing readings.', expected: { kind: 'quality' } },
  { id: 'benchmark-four-dense-run', mode: 'dense-run', devices: 4, review: 'Interpret long, sensor-rich running comparisons with missing heart rate and several distinct discrepancies.', expected: { type: 'Heart Rate', fact: 'coverage' } },
  { id: 'benchmark-four-dense-reference', mode: 'dense-reference', devices: 4, reference: 0, language: 'sl', heldOut: true, review: 'Explain dense reference-relative running results and incomplete coverage in Slovenian.', expected: { type: 'Heart Rate', fact: 'coverage' } },
].map(item => ({ ...item, surface: 'benchmark', repetitions: 3 }));

function recordingsFor(testCase) {
  const startMs = 1_800_000_000_000;
  const dense = testCase.mode.startsWith('dense-');
  const duration = dense ? 4200 : testCase.devices === 10 ? 3600 : 360;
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

    if (dense) {
      const shift = (i, start, end, amount) => i >= start && i < end ? amount : 0;

      streams.Speed = indices.map(i => 3 + wave(i) / 35 + device * 0.02 + shift(i, 600, 720, device === 1 ? 1 : 0));
      streams['Ground Contact Time'] = indices.map(i => 240 + wave(i) / 3 + device * 4 + shift(i, 1800, 1920, device === 3 ? 40 : 0));
      streams['Vertical Oscillation'] = indices.map(i => 8 + wave(i) / 40 + device * 0.3 + shift(i, 2400, 2520, device === 1 ? 3 : 0));
      streams.Temperature = indices.map(i => 15 + i / 1000 + device * 0.5 + shift(i, 3000, 3120, device === 3 ? 5 : 0));
      streams.Cadence = indices.map(i => 165 + wave(i) / 4 + shift(i, 720, 840, device === 2 ? 40 : 0));
      streams.Altitude = indices.map(i => 100 + wave(i) + device * 0.2 + shift(i, 1200, 1320, device === 1 ? 25 : 0));

      if (device === 1) streams.Speed.fill(null, 0, 400);

      if (device === 3) streams.Temperature.fill(null, 0, 400);

      if (device === 2) streams['Ground Contact Time'].fill(null, 0, 300);

      if (device < 2) streams['Vertical Ratio'] = indices.map(i => 7 + wave(i) / 60 + device * 0.5);

      if (device === 1 || device === 3) delete streams['Heart Rate'];
      power.splice(900, 120, ...Array(120).fill(device === 2 ? 80 : 230));

      if (device === 2) {
        streams.Latitude.fill(null, 300, 480);
        hr.fill(null, 1200, 1320);
        quality.push({ type: 'Heart Rate', kind: 'dropout', startMs: startMs + 1200000, duration: 120 });
      }
    }

    if (testCase.mode === 'gps' && device === 2) streams.Latitude.fill(null, 30, 75);

    if (testCase.mode === 'quality' && device === 2) {
      hr.fill(0, 120, 180); power.fill(100, 120, 180);
      quality.push({ type: 'Heart Rate', kind: 'dropout', startMs: startMs + 120000, duration: 60 });
    }

    if (testCase.mode === 'coverage' && device >= 5) streams['Heart Rate'].fill(null, 0, duration / 2);

    if (testCase.mode === 'timing' && device === 3) streams['Heart Rate'].fill(null, 0, 90);

    if (testCase.mode === 'indoor' && device === 1) streams['Heart Rate'] = hr.map(value => value + 8);

    const totals = testCase.mode === 'indoor' ? {} : { Distance: duration * 3 + device * 10 };

    if (dense) totals['GNSS Distance'] = duration * 3.05 + device * 17;

    return { startMs, endMs: startMs + duration * 1000, indexAt: time => Math.round((time - startMs) / 1000), streams, totals, quality };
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
