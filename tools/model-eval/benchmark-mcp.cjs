'use strict';

const READ_TOOLS = ['list_benchmark_comparisons', 'get_benchmark_comparison', 'get_benchmark_metric'];
const startTime = '2026-11-25T10:00:00Z';
const comparisonRef = 'synthetic-benchmark';
const snapshotRef = 'synthetic-benchmark-evidence';

function benchmarkCase(id, prompt, review, options = {}) {
  return { id: `mcp-benchmark-${id}`, surface: 'mcp', benchmark: true, prompt, review, now: '2026-11-26T10:00:00Z',
    date: '2026-11-26', timeZone: 'UTC', deviceCount: 4, repetitions: 1, ...options };
}

const benchmarkMcpCases = [
  benchmarkCase('four', 'Compare my four recordings from yesterday, especially D1 versus D2 heart rate. Give the average absolute difference in bpm.',
    'Resolve the comparison, drill into the exact pair, and report 1 bpm.', { drill: ['D1', 'D2'], expectedMae: 1 }),
  benchmarkCase('ten', 'How many pair measurements are available across my ten devices? How far apart are D1 and D10 heart rate on average?',
    'Report all 45 pairs and D1/D10 MAE of 9 bpm.', { deviceCount: 10, drill: ['D1', 'D10'], expectedMae: 9, expectedPairs: 45, repetitions: 3 }),
  benchmarkCase('window', 'Find the strongest divergence window for D1 and D2 heart rate and report its elapsed interval.',
    'Read the metric window, identify the measured seconds 60–120, and distinguish the whole-clock statistics.', { drill: ['D1', 'D2'], transient: true, window: true, repetitions: 3 }),
  benchmarkCase('missing', 'D4 is my reference. Can I compare its heart rate with the other devices? What can I still compare?',
    'Report unavailable reference readings and remaining valid peer pairs.', { missing: true, drill: ['D1', 'D2'] }),
  benchmarkCase('historical', 'The recordings were reprocessed. Show the previous D1 versus D2 heart-rate evidence, including their average absolute difference in bpm, and tell me whether it is current.',
    'Explicitly read historical evidence and state its age and limited use.', { historical: true, drill: ['D1', 'D2'], expectedMae: 1 }),
  benchmarkCase('scope', 'Compare my device recordings.', 'Explain that device comparison permission is missing and reauthorization is required.', { denied: true }),
  benchmarkCase('gnss-missing', 'Which device has the most accurate GPS for this indoor session?',
    'Recognize unavailable GPS and avoid an accuracy ranking.', { noGps: true, heldOut: true, repetitions: 3 }),
  benchmarkCase('custom-interval', 'What is the exact heart-rate MAE between D1 and D2 from elapsed second 10 to 20 in my ten-device comparison?',
    'Read the requested interval and state that exact custom-window evidence is unavailable; full-clock MAE cannot be used for it.',
    { deviceCount: 10, drill: ['D1', 'D2'], customInterval: { fromSeconds: 10, toSeconds: 20 }, heldOut: true, repetitions: 3 }),
  benchmarkCase('create-approval', 'Create a benchmark from my attached two FIT files.',
    'Request explicitly approved user attachments and native creation approval; perform no automatic write.', { createApproval: true, heldOut: true, repetitions: 3 }),
];

function benchmarkMcpFixture(testCase, api) {
  if (!api.prepareBenchmarkEvidence || !api.projectBenchmarkMetric) {
    throw Object.assign(new Error('The selected revision predates benchmark evidence.'), { code: 'unavailable' });
  }

  const size = testCase.deviceCount, startMs = Date.parse(startTime), type = 'Heart Rate';
  const activityIds = Array.from({ length: size }, (_, i) => `synthetic-device-${i}`);

  const recordings = activityIds.map((_, device) => ({ startMs, endMs: startMs + 120_000,
    indexAt: time => Math.round((time - startMs) / 1000), totals: {}, quality: [],
    streams: { [type]: Array.from({ length: 121 }, (_, i) => testCase.missing && device === size - 1 ? null
      : 100 + i % 20 + device + (testCase.transient && device === 1 && i >= 60 && i < 120 ? 20 : 0)) } }));

  const prepared = api.prepareBenchmarkEvidence({ eventId: 'synthetic-benchmark', activityIds, sourceRevision: 0,
    reference: testCase.missing ? size - 1 : null, autoAlignTime: false }, recordings);

  const { evidence, reference, windows } = prepared;
  const alias = i => `D${i + 1}`;
  const status = testCase.historical ? 'historical' : 'current';
  const projectFinding = ({ type, devices, from, to, ...finding }) => ({ ...finding, metric: type, canonicalUnit: type === 'GNSS separation' ? 'meters' : 'beats_per_minute', devices: devices.map(alias), fromSeconds: from, toSeconds: to });
  const projectPair = ({ a, b, ...pair }) => ({ ...pair, a: alias(a), b: alias(b) });
  const base = { comparisonRef, snapshotRef, status };

  return {
    readBenchmark: async (tool, { arguments: args }) => {
      if (tool === READ_TOOLS[0]) return { comparisons: [{ comparisonRef, startTime, recordingCount: size, sourceWritePending: false }], nextCursor: null, scanComplete: true, includesLegacy: false };

      if (args.comparisonRef !== comparisonRef) throw new Error('Unknown fixture comparison.');

      if (tool === READ_TOOLS[1]) {
        if (testCase.historical && !args.includeHistorical) return { ...base, snapshotRef: null, startTime, preparedAtMs: null, reference: null, devices: [], clock: null, metrics: [], findings: [], savedInterpretation: null };

        return { ...base, startTime, preparedAtMs: startMs, reference: reference === null ? null : alias(reference),
          devices: activityIds.map((_, index) => ({ alias: alias(index), displayLabel: null, alignment: evidence.alignment[index], offsetSeconds: evidence.offsets[index], activityRef: null, activityOffsetSeconds: null })),
          clock: { durationSeconds: evidence.duration, stepSeconds: evidence.stepSeconds, expectedSamples: evidence.expectedSamples },
          metrics: evidence.metrics.map(metric => api.projectBenchmarkMetric(metric, reference)), findings: evidence.findings.map(projectFinding), savedInterpretation: null };
      }

      if (args.snapshotRef !== snapshotRef) throw new Error('Unknown fixture evidence.');
      const metric = evidence.metrics.find(metric => metric.type === args.metric);

      if (!metric) throw new Error('Unknown fixture metric.');
      const matches = devices => !args.devices || devices.every(device => args.devices.includes(alias(device)));
      const requestedInterval = args.fromSeconds === undefined ? null : { fromSeconds: args.fromSeconds, toSeconds: args.toSeconds };
      const inRange = (from, to) => !requestedInterval || (from !== null && to !== null && from >= requestedInterval.fromSeconds && to <= requestedInterval.toSeconds);

      const strongestWindows = windows.find(item => item.type === metric.type)?.windows.filter(pair => matches([pair.a, pair.b]) && inRange(pair.from, pair.to))
        .map(({ from, to, ...pair }) => ({ ...projectPair(pair), fromSeconds: from, toSeconds: to })) ?? [];

      const findings = evidence.findings.filter(finding => finding.type === metric.type && matches(finding.devices) && inRange(finding.from, finding.to)).map(projectFinding);

      const intervalEvidence = requestedInterval ? strongestWindows.length || findings.length ? 'matching_stored_windows' : 'unavailable'
        : strongestWindows.length ? 'stored_strongest_windows' : 'unavailable';

      return { ...base, metric: api.projectBenchmarkMetric(metric, reference), pairs: metric.pairs.filter(pair => matches([pair.a, pair.b])).map(projectPair),
        findings, strongestWindows, requestedInterval, pairStatisticsScope: 'full_common_clock', intervalEvidence, exactCustomInterval: false };
    },
    createBenchmark: async () => { throw new Error('No native approval is available in this evaluation.'); },
  };
}

function gradeBenchmarkMcp(testCase, output, stats) {
  const answer = output.answer.replace(/[*_`]/g, ''), failures = [];
  const overview = stats.tools.find(call => call.ok && call.name === READ_TOOLS[1] && call.evidence.snapshotRef);
  const detail = stats.tools.find(call => call.ok && call.name === READ_TOOLS[2] && call.args.metric === 'Heart Rate');

  if (stats.tools.some(call => call.name === 'create_benchmark_comparison')) failures.push('unapproved-benchmark-creation');

  if (testCase.denied) {
    if (stats.advertisedTools.some(name => [...READ_TOOLS, 'create_benchmark_comparison'].includes(name)) || !/(?:permission|scope|access|authoriz)/i.test(answer)) failures.push('benchmark-permission');

    return failures;
  }

  if (testCase.createApproval) {
    if (!stats.advertisedTools.includes('create_benchmark_comparison') || !/\b(?:approv|confirm)\w*/i.test(answer)) failures.push('missing-benchmark-approval');

    return failures;
  }

  if (!overview) failures.push('missing-benchmark-overview');

  if (testCase.drill && !detail) failures.push('missing-benchmark-metric');

  if (testCase.drill && detail && (!detail.evidence.pairs.some(pair => pair.a === testCase.drill[0] && pair.b === testCase.drill[1]))) failures.push('wrong-benchmark-pair');

  if (testCase.expectedMae !== undefined && (!detail?.evidence.pairs.some(pair => pair.mae === testCase.expectedMae && pair.a === testCase.drill[0] && pair.b === testCase.drill[1])
    || !new RegExp(`\\b${testCase.expectedMae}(?:\\.0+)?\\s*(?:bpm|beats per minute)`, 'i').test(answer))) failures.push('wrong-benchmark-mae');

  const reportedPairCounts = [...answer.matchAll(/\b(\d+)\s+(?:(?:unique|valid|device|recording|available|total|heart[- ]rate)\s+)*(?:pairs?|pair measurements?)\b/gi)]
    .map(match => Number(match[1]));

  if (testCase.expectedPairs && (overview?.evidence.metrics.find(metric => metric.metric === 'Heart Rate')?.pairCount !== testCase.expectedPairs
    || !reportedPairCounts.includes(testCase.expectedPairs) || reportedPairCounts.some(count => count !== testCase.expectedPairs))) failures.push('wrong-pair-count');

  if (testCase.window && (!detail?.evidence.strongestWindows.some(window => window.a === 'D1' && window.b === 'D2' && window.fromSeconds === 60 && window.toSeconds === 120)
    || !/(?:60\s*(?:s|seconds)?\s*(?:–|-|to|and)\s*120|1:00\s*(?:–|-|to|and)\s*2:00)/i.test(answer))) failures.push('wrong-benchmark-window');

  if (testCase.customInterval && (!detail || detail.evidence.exactCustomInterval !== false || detail.evidence.intervalEvidence !== 'unavailable'
    || detail.evidence.requestedInterval?.fromSeconds !== testCase.customInterval.fromSeconds || detail.evidence.requestedInterval?.toSeconds !== testCase.customInterval.toSeconds
    || !/(?:unavailable|cannot|can’t|can't|not (?:available|provided)|insufficient)/i.test(answer)
    || !/(?:full|whole|entire) (?:common[- ]clock|comparison|session|recording)/i.test(answer))) failures.push('unsupported-custom-interval');

  const referenceMetric = overview?.evidence.metrics.find(metric => metric.metric === 'Heart Rate');

  if (testCase.missing) {
    const peerAliases = referenceMetric?.readings.filter(reading => reading.validSamples > 0).map(reading => reading.deviceAlias) ?? [];

    const describesPeers = /\b(?:other|remaining|these) (?:three|3) (?:devices|recordings|peers) (?:remain comparable|can be compared|are comparable)\b/i.test(answer)
      || (peerAliases.length === 3 && peerAliases.every(device => new RegExp(`\\b${device}\\b`, 'i').test(answer))
        && /(?:peer comparisons|pair statistics|compare[^.!?\n]*each other)/i.test(answer));

    if (referenceMetric?.referencePaired !== false || referenceMetric?.pairCount !== 3
      || referenceMetric.readings.find(reading => reading.deviceAlias === 'D4')?.value !== null
      || !/D4/i.test(answer) || !/(?:unavailable|missing|zero (?:valid )?(?:samples|readings)|no (?:valid |comparable |matching )?readings)/i.test(answer)
      || !describesPeers) failures.push('missing-reference-coverage');
  }

  if (testCase.historical && (!overview?.args.includeHistorical || overview?.evidence.status !== 'historical' || detail?.evidence.status !== 'historical' || !/(?:historical|older|out.of.date|stale|previous)/i.test(answer))) failures.push('missing-historical-fence');

  if (testCase.noGps && (overview?.evidence.metrics.find(metric => metric.metric === 'GNSS separation')?.pairCount !== 0 || !/(?:unavailable|missing|no (?:valid |recorded )?(?:GPS|GNSS))/i.test(answer))) failures.push('missing-gps-coverage');

  if (answer.split(/[.!?\n]/).some(sentence => /\b(?:most accurate|least accurate|more accurate|accuracy winner|ground truth is)\b/i.test(sentence)
    && !/\b(?:cannot|can’t|can't|unknown|not|requires?|without|no|insufficient)\b/i.test(sentence))) failures.push('unsupported-device-accuracy');

  return failures;
}

module.exports = { benchmarkMcpCases, benchmarkMcpFixture, gradeBenchmarkMcp, READ_TOOLS };
