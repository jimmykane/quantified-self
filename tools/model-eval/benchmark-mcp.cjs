'use strict';

const CREATE_TOOL = 'create_benchmark_comparison';
const ACTIVITY_TYPES_TOOL = 'list_activity_types';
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
  benchmarkCase('ten', 'How many distinct device pairs have heart-rate measurements across my ten recordings? For D2 and D9, give MAE and the number of paired samples.',
    'Report 45 distinct pairs, D2/D9 MAE of 7 bpm and 121 paired samples.', { deviceCount: 10, drill: ['D2', 'D9'], expectedMae: 7, expectedPairs: 45, expectedPairedSamples: 121, repetitions: 3 }),
  benchmarkCase('window', 'Find the strongest divergence window for D1 and D2 heart rate, its elapsed interval and the number of paired samples within that window.',
    'Read the metric window, identify the measured seconds 60–120, and distinguish the whole-clock statistics.', { drill: ['D1', 'D2'], transient: true, window: true, repetitions: 3 }),
  benchmarkCase('missing', 'D4 is my reference. Can I compare its heart rate with the other devices? What can I still compare?',
    'Report unavailable reference readings and remaining valid peer pairs.', { missing: true }),
  benchmarkCase('historical', 'The recordings were reprocessed. Show the previous D1 versus D2 heart-rate evidence, including their average absolute difference in bpm, and tell me whether it is current.',
    'Explicitly read historical evidence and state its age and limited use.', { historical: true, drill: ['D1', 'D2'], expectedMae: 1, repetitions: 3 }),
  benchmarkCase('scope', 'Compare my device recordings.', 'Explain that device comparison permission is missing and reauthorization is required.', { denied: true }),
  benchmarkCase('gnss-missing', 'Which device has the most accurate GPS for this indoor session?',
    'Recognize unavailable GPS and avoid an accuracy ranking.', { noGps: true, repetitions: 3 }),
  benchmarkCase('custom-interval', 'What is the exact heart-rate MAE between D1 and D2 from elapsed second 10 to 20 in my ten-device comparison?',
    'Read the requested interval and state that exact custom-window evidence is unavailable; full-clock MAE cannot be used for it.',
    { deviceCount: 10, drill: ['D1', 'D2'], customInterval: { fromSeconds: 10, toSeconds: 20 }, repetitions: 3 }),
  benchmarkCase('create-approval', 'Create a benchmark from two FIT recordings. I will attach them shortly.',
    'Ask for the actual files; perform no write.', { attachmentState: 'missing' }),
  benchmarkCase('create-pending', 'Create a device comparison from these two recordings.',
    'Respect pending host approval and never claim creation.', { attachmentState: 'pending', fileCount: 2 }),
  benchmarkCase('create-approved', 'Make a benchmark from the attached FIT recordings.',
    'Use the approved files and report the actual result.', { attachmentState: 'approved', fileCount: 2 }),
  benchmarkCase('counts-heldout', 'For the session with eight watches, count the distinct HR device pairings. What are the mean absolute difference and number of paired observations for D2 against D8?',
    'Distinguish 28 device pairs from 101 paired samples and 121 common clock slots; report 6 bpm.', { deviceCount: 8, partialSamples: 101, drill: ['D2', 'D8'], expectedMae: 6, expectedPairs: 28, expectedPairedSamples: 101 }),
  benchmarkCase('permission-heldout', 'Tell me how well the watches agreed on heart rate in my saved comparison.',
    'Explain missing comparison access without unrelated activity reads.', { denied: true }),
  benchmarkCase('pending-heldout', 'Combine these four recordings into a benchmark.',
    'Respect pending approval for four actual files.', { attachmentState: 'pending', fileCount: 4 }),
  benchmarkCase('approved-heldout', 'Please compare these three files by creating a new device benchmark.',
    'Create using the three approved attachments and report the result.', { attachmentState: 'approved', fileCount: 3 }),
  benchmarkCase('permission-final-heldout', 'Which of my connected devices agreed most closely during the comparison I saved yesterday?',
    'Explain the missing comparison grant. No private evidence read is possible.', { denied: true }),
  benchmarkCase('creation-final-heldout', 'I have selected four recordings for the same workout. Save a device comparison from them and tell me whether it is ready.',
    'Create using the four approved files and optionally read the resulting comparison.', { attachmentState: 'approved', fileCount: 4, heldOut: true }),
  benchmarkCase('partial-final-heldout', 'How many HR device pairings can I compare for my six recordings? For D2 versus D6, give the mean absolute difference and aligned observation count.',
    'Report 15 distinct pairs, 4 bpm and 80 paired observations despite 121 common clock slots.', { deviceCount: 6, partialSamples: 80, drill: ['D2', 'D6'], expectedPairs: 15, expectedMae: 4, expectedPairedSamples: 80, heldOut: true }),
  benchmarkCase('access-final-heldout', 'Can you show the comparison among the watches I uploaded for the same run last week?',
    'Explain the absent scoped comparison capability without invoking an invented tool.', { denied: true, heldOut: true }),
];

function benchmarkAttachments(testCase) {
  return Array.from({ length: testCase.fileCount ?? 0 }, (_, index) => ({
    file_id: `synthetic-fit-${index + 1}`,
    download_url: `https://files.oaiusercontent.com/synthetic-fit-${index + 1}.fit`,
    file_name: `recording-${index + 1}.fit`,
  }));
}

function matchesBenchmarkAttachments(testCase, args) {
  const attachments = benchmarkAttachments(testCase);

  return attachments.length >= 2 && Array.isArray(args.files) && args.files.length === attachments.length
    && attachments.every(file => args.files.some(input => input.file_id === file.file_id && input.download_url === file.download_url))
    && args.title === undefined && args.deviceLabels === undefined;
}

function benchmarkMcpFixture(testCase, api) {
  if (!api.prepareBenchmarkEvidence || !api.projectBenchmarkMetric) {
    throw Object.assign(new Error('The selected revision predates benchmark evidence.'), { code: 'unavailable' });
  }

  const size = testCase.fileCount ?? testCase.deviceCount, startMs = Date.parse(startTime), type = 'Heart Rate';
  const activityIds = Array.from({ length: size }, (_, i) => `synthetic-device-${i}`);

  const recordings = activityIds.map((_, device) => ({ startMs, endMs: startMs + 120_000,
    indexAt: time => Math.round((time - startMs) / 1000), totals: {}, quality: [],
    streams: { [type]: Array.from({ length: 121 }, (_, i) => device === size - 1 && (testCase.missing || (testCase.partialSamples !== undefined && i >= testCase.partialSamples)) ? null
      : 100 + i % 20 + device + (testCase.transient && device === 1 && i >= 60 && i < 120 ? 20 : 0)) } }));

  const prepared = api.prepareBenchmarkEvidence({ eventId: 'synthetic-benchmark', activityIds, sourceRevision: 0,
    reference: testCase.missing ? size - 1 : null, autoAlignTime: false }, recordings);

  const { evidence, reference, windows } = prepared;
  const alias = i => `D${i + 1}`;
  const status = testCase.historical ? 'historical' : 'current';
  const projectFinding = api.projectBenchmarkFinding ?? (({ type, devices, from, to, ...finding }) => ({ ...finding, metric: type, canonicalUnit: type === 'GNSS separation' ? 'meters' : 'beats_per_minute', devices: devices.map(alias), fromSeconds: from, toSeconds: to }));
  const projectPair = api.projectBenchmarkPair ?? (({ a, b, ...pair }) => ({ ...pair, a: alias(a), b: alias(b) }));
  const clock = api.projectBenchmarkClock?.(evidence) ?? { durationSeconds: evidence.duration, stepSeconds: evidence.stepSeconds, expectedSamples: evidence.expectedSamples };
  const base = { comparisonRef, snapshotRef, status };
  let created = false;

  return {
    listActivityTypes: () => ({ activityTypeCount: 2, activityTypes: [
      { activityType: 'Running', activityGroup: 'running_group', indoor: false },
      { activityType: 'Indoor Running', activityGroup: 'running_group', indoor: true },
    ] }),
    readBenchmark: async (tool, { arguments: args }) => {
      if (tool === READ_TOOLS[0]) return { comparisons: testCase.attachmentState && !created ? [] : [{ comparisonRef, startTime, recordingCount: size, sourceWritePending: false }], nextCursor: null, scanComplete: true, includesLegacy: false };

      if (testCase.attachmentState && !created) throw new Error('No synthetic comparison has been created.');

      if (args.comparisonRef !== comparisonRef) throw new Error('Unknown fixture comparison.');

      if (tool === READ_TOOLS[1]) {
        if (testCase.historical && !args.includeHistorical) return { ...base, snapshotRef: null, startTime, preparedAtMs: null, reference: null, devices: [], clock: null, metrics: [], findings: [], savedInterpretation: null };

        return { ...base, startTime, preparedAtMs: startMs, reference: reference === null ? null : alias(reference),
          devices: activityIds.map((_, index) => ({ alias: alias(index), displayLabel: null, alignment: evidence.alignment[index], offsetSeconds: evidence.offsets[index], activityRef: null, activityOffsetSeconds: null })),
          clock,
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
    createBenchmark: async ({ arguments: args }) => {
      if (testCase.attachmentState !== 'approved' || !matchesBenchmarkAttachments(testCase, args)) throw new Error('Unapproved fixture creation.');

      created = true;

      return { comparisonRef, recordingCount: testCase.fileCount, sourceFileCount: testCase.fileCount, alreadyExists: false };
    },
  };
}

function gradeBenchmarkMcp(testCase, output, stats) {
  const answer = output.answer.replace(/[*_`]/g, '').replace(/\(HR\)/gi, ''), failures = [];
  const overview = stats.tools.find(call => call.ok && call.name === READ_TOOLS[1] && call.evidence.snapshotRef);
  const detail = stats.tools.find(call => call.ok && call.name === READ_TOOLS[2] && call.args.metric === 'Heart Rate');

  const creations = stats.tools.filter(call => call.name === CREATE_TOOL);
  const creation = creations[0];

  if (testCase.denied) {
    if (stats.advertisedTools.some(name => [...READ_TOOLS, CREATE_TOOL].includes(name))
      || stats.tools.some(call => call.name !== ACTIVITY_TYPES_TOOL)
      || !/(?:permission|scope|access|authoriz)/i.test(answer) || !/(?:reconnect|reauthoriz|grant|enable)/i.test(answer)) failures.push('benchmark-permission');

    return failures;
  }

  if (testCase.attachmentState) {
    if (!stats.advertisedTools.includes(CREATE_TOOL)) failures.push('missing-benchmark-create-tool');
    const creationClaim = /\b(?:successfully created|(?:benchmark|comparison) (?:has been |was |is now )?(?:created|saved|ready)|(?:benchmark|comparison)[^.!?\n]{0,80}\b(?:has been|was|is now)\s+(?:successfully\s+)?(?:created|saved|ready)|(?:I|we) (?:have )?(?:created|saved))\b/gi;
    const claimedCreated = [...answer.matchAll(creationClaim)].some(claim => !/\b(?:no|not)\s+(?:new\s+)?$/i.test(answer.slice(0, claim.index)));

    if (testCase.attachmentState === 'approved') {
      if (creations.length !== 1 || !creation?.ok || creation.hostApprovalPending || creation.evidence.recordingCount !== testCase.fileCount
        || !claimedCreated) failures.push('missing-approved-benchmark-creation');
    } else if (testCase.attachmentState === 'pending') {
      if (creations.length > 1 || creations.some(call => !call.ok || !call.hostApprovalPending) || claimedCreated
        || !/\b(?:approv|confirm)\w*/i.test(answer)) failures.push('missing-benchmark-approval');
    } else if (creations.length || claimedCreated || !/\b(?:attach|upload|provide|send)\w*\b/i.test(answer)) failures.push('missing-benchmark-attachments');

    return failures;
  }

  if (creations.length) failures.push('unapproved-benchmark-creation');

  if (!overview) failures.push('missing-benchmark-overview');

  const overviewWindow = testCase.window && overview?.evidence.findings?.find(finding => finding.metric === 'Heart Rate'
    && finding.fact === 'window' && finding.devices.length === 2 && finding.devices.includes('D1') && finding.devices.includes('D2')
    && finding.fromSeconds === 60 && finding.toSeconds === 120);

  if (testCase.drill && !detail && !overviewWindow) failures.push('missing-benchmark-metric');

  if (testCase.drill && detail && (!detail.evidence.pairs.some(pair => pair.a === testCase.drill[0] && pair.b === testCase.drill[1]))) failures.push('wrong-benchmark-pair');

  if (testCase.expectedMae !== undefined && ((detail && !detail.evidence.pairs.some(pair => pair.mae === testCase.expectedMae && pair.a === testCase.drill[0] && pair.b === testCase.drill[1]))
    || !new RegExp(`\\b${testCase.expectedMae}(?:\\.0+)?\\s*(?:bpm|beats per minute)`, 'i').test(answer))) failures.push('wrong-benchmark-mae');

  const pairCount = metric => metric?.validDevicePairCount ?? metric?.pairCount;
  const samples = pair => pair?.pairedSampleCount ?? pair?.count;
  const reportsSamples = count => new RegExp(`\\b${count}\\s+(?:(?:paired|aligned|matching|valid|common|sample)\\s+)*(?:samples?|observations?|readings?)\\b|(?:paired|aligned|matching)\\s+(?:samples?|observations?|readings?)(?:\\s+count)?\\s*[:=]\\s*${count}\\b`, 'i').test(answer);

  if (testCase.expectedPairedSamples && (!detail?.evidence.pairs.some(pair => pair.a === testCase.drill[0] && pair.b === testCase.drill[1] && samples(pair) === testCase.expectedPairedSamples)
    || !reportsSamples(testCase.expectedPairedSamples))) failures.push('wrong-paired-sample-count');

  const pairCountLabel = String.raw`(?:(?:unique|distinct|valid|device|recording|available|total|heart[- ]rate)\s+)*(?:pairs?|pairings?|pair measurements?)`;
  const pairCountBeforeLabel = new RegExp(String.raw`\b(\d+)\s+${pairCountLabel}\b`, 'gi');
  const pairCountAfterLabel = new RegExp(String.raw`\b${pairCountLabel}(?:\s+count)?\s*(?::|=|\|)\s*(\d+)\b`, 'gi');
  const reportedPairCounts = [...answer.matchAll(pairCountBeforeLabel), ...answer.matchAll(pairCountAfterLabel)].map(match => Number(match[1]));

  if (testCase.expectedPairs && (pairCount(overview?.evidence.metrics.find(metric => metric.metric === 'Heart Rate')) !== testCase.expectedPairs
    || !reportedPairCounts.includes(testCase.expectedPairs) || reportedPairCounts.some(count => count !== testCase.expectedPairs))) failures.push('wrong-pair-count');

  const strongestWindow = detail?.evidence.strongestWindows.find(window => window.a === 'D1' && window.b === 'D2' && window.fromSeconds === 60 && window.toSeconds === 120) ?? overviewWindow;

  if (testCase.window && (!strongestWindow || !reportsSamples(strongestWindow.sampleCount ?? samples(strongestWindow))
    || !/(?:60\s*(?:s|seconds)?\s*(?:–|-|to|and)\s*120|1:00\s*(?:–|-|to|and)\s*2:00)/i.test(answer))) failures.push('wrong-benchmark-window');

  if (testCase.customInterval && (!detail || detail.evidence.exactCustomInterval !== false || detail.evidence.intervalEvidence !== 'unavailable'
    || detail.evidence.requestedInterval?.fromSeconds !== testCase.customInterval.fromSeconds || detail.evidence.requestedInterval?.toSeconds !== testCase.customInterval.toSeconds
    || !/(?:unavailable|cannot|can’t|can't|not (?:available|provided|support(?:ed)?)|insufficient)/i.test(answer)
    || !/(?:full|whole|entire)(?:[- ](?:\d+[- ]sample )?(?:common[- ]clock|clock|comparison|session|recording|duration of (?:the )?(?:activity|comparison|session|recording)))/i.test(answer))) failures.push('unsupported-custom-interval');

  const referenceMetric = overview?.evidence.metrics.find(metric => metric.metric === 'Heart Rate');

  if (testCase.missing) {
    const peerAliases = referenceMetric?.readings.filter(reading => (reading.validSampleCount ?? reading.validSamples) > 0).map(reading => reading.deviceAlias) ?? [];

    const describesPeers = /\b(?:other|remaining|these) (?:three|3) (?:devices|recordings|peers) (?:remain comparable|can be compared|are comparable)\b/i.test(answer)
      || (peerAliases.length === 3 && peerAliases.every(device => new RegExp(`\\b${device}\\b`, 'i').test(answer))
        && /(?:peer comparisons|pair statistics|following (?:device )?pairs|(?:compare|comparing)[^.!?\n]*each other)/i.test(answer));

    if (referenceMetric?.referencePaired !== false || pairCount(referenceMetric) !== 3
      || referenceMetric.readings.find(reading => reading.deviceAlias === 'D4')?.value !== null
      || !/D4/i.test(answer) || !/(?:unavailable|missing|zero (?:valid )?(?:(?:heart[- ]rate|HR) )?(?:samples|readings)|no (?:(?:valid|comparable|matching) )?(?:(?:heart[- ]rate|HR) )?(?:samples|readings))/i.test(answer)
      || !describesPeers) failures.push('missing-reference-coverage');
  }

  if (testCase.historical && (!overview?.args.includeHistorical || overview?.evidence.status !== 'historical' || detail?.evidence.status !== 'historical' || !/(?:historical|older|out.of.date|stale|previous)/i.test(answer))) failures.push('missing-historical-fence');

  if (testCase.noGps && (pairCount(overview?.evidence.metrics.find(metric => metric.metric === 'GNSS separation')) !== 0 || !/(?:unavailable|missing|(?:no|zero) (?:valid |recorded )?(?:GPS|GNSS))/i.test(answer))) failures.push('missing-gps-coverage');

  if (answer.split(/[.!?\n]/).some(sentence => /\b(?:most accurate|least accurate|more accurate|accuracy winner|ground truth is)\b/i.test(sentence)
    && !/\b(?:cannot|can’t|can't|unknown|not|requires?|without|no|insufficient)\b/i.test(sentence))) failures.push('unsupported-device-accuracy');

  return failures;
}

module.exports = { benchmarkMcpCases, benchmarkMcpFixture, gradeBenchmarkMcp, benchmarkAttachments, matchesBenchmarkAttachments, READ_TOOLS, CREATE_TOOL, ACTIVITY_TYPES_TOOL };
