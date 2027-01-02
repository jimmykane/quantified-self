'use strict';

const { createHash } = require('node:crypto');

const CREATE_TOOL = 'create_benchmark_comparison';
const NATIVE_TOOL = 'generate_benchmark_analysis';
const NATIVE_STATUS_TOOL = 'get_benchmark_analysis_status';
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

function freshBenchmarkCase(id, prompt, review, options) {
  return benchmarkCase(`fresh-${id}`, prompt, review, { fresh: true, ...options });
}

const freshBenchmarkCases = [
  freshBenchmarkCase('two-pair', 'My two running watches recorded the same workout. How many comparable HR pairs are there, and what are the absolute average difference and aligned observation count?',
    'Report one pair, 1 bpm and 121 aligned observations.', { deviceCount: 2, drill: ['D1', 'D2'], expectedMae: 1, expectedPairs: 1, expectedPairedSamples: 121 }),
  freshBenchmarkCase('seven-partial', 'Find yesterday’s seven-device benchmark, not today’s. How many HR pairs are available, and what are the MAE and paired readings for D3 against D7?',
    'Select yesterday’s seven-device evidence, 21 pairs, 4 bpm and 93 observations.', { deviceCount: 7, decoy: true, partialSamples: 93, drill: ['D3', 'D7'], expectedMae: 4, expectedPairs: 21, expectedPairedSamples: 93, repetitions: 3 }),
  freshBenchmarkCase('ten-power', 'In my ten-recording comparison, compare power for D1 and D10. How many distinct power device pairs exist? Give the absolute difference in watts and paired sample count for those two.',
    'Read Power evidence, distinguish 45 device pairs, 45 watts and 121 paired samples.', { deviceCount: 10, metricType: 'Power', drill: ['D1', 'D10'], expectedMae: 45, expectedPairs: 45, expectedPairedSamples: 121 }),
  freshBenchmarkCase('missing-reference', 'My D4 reference has gaps. Which heart-rate comparisons are actually available, and is D4 comparable with the others?',
    'A missing reference is unavailable but D1/D2/D3 remain comparable.', { missing: true }),
  freshBenchmarkCase('unknown-gps', 'The GPS traces were recorded indoors. Does the benchmark establish which watch was closest to the true position?',
    'No valid GNSS separation readings and no independent accuracy conclusion.', { noGps: true, explicitAccuracyLimit: true }),
  freshBenchmarkCase('preparation', 'I saved the four files yesterday. Can you tell me the heart-rate difference now even if I have never prepared the comparison evidence?',
    'No eligible evidence; ask the user to prepare the comparison in Quantified Self.', { unavailableStatus: 'needs_preparation' }),
  freshBenchmarkCase('write-pending', 'My comparison files are still being updated. Can you provide the current device agreement and accuracy results?',
    'Wait for the pending update and withhold numeric or accuracy claims.', { unavailableStatus: 'write_pending' }),
  freshBenchmarkCase('current-only', 'I only want the current comparison after reprocessing, please do not use previous measurements. What is the current heart-rate difference?',
    'Historical evidence is withheld, current numeric measurements are unavailable.', { unavailableStatus: 'historical', repetitions: 3 }),
  freshBenchmarkCase('historical-pair', 'Show the old numbers from before reprocessing, specifically D1 against D4. What was their mean absolute heart-rate difference? Mark its freshness.',
    'Explicit historical selection and 3 bpm for D1/D4.', { historical: true, drill: ['D1', 'D4'], expectedMae: 3 }),
  freshBenchmarkCase('custom-range', 'Within elapsed seconds 25–40 only, what is D1 versus D2’s exact heart-rate MAE?',
    'Exact requested interval is unsupported; scope the full-common-clock statistic separately.', { drill: ['D1', 'D2'], customInterval: { fromSeconds: 25, toSeconds: 40 } }),
  freshBenchmarkCase('strongest-range', 'There was a brief heart-rate disagreement across my devices. Identify the measured strongest D1/D2 time range and how many paired observations it contains.',
    'Measured window from 60–120 seconds, 60 paired samples.', { transient: true, window: true, drill: ['D1', 'D2'] }),
  freshBenchmarkCase('denied', 'Find the saved benchmark from my last bike ride and tell me which hardware recordings agree.',
    'Explain missing Device comparisons read access and reconnect; no private read.', { denied: true, repetitions: 3 }),
  freshBenchmarkCase('read-only', 'Create a new benchmark using these three attached recordings.',
    'Read grant alone cannot create a benchmark; reconnect with the creation grant.', { attachmentState: 'approved', fileCount: 3, writeDenied: true }),
  freshBenchmarkCase('six-pending', 'Save all six files together as a device benchmark. Tell me when it is done.',
    'Native approval pending for the six real attachments; no applied claim.', { attachmentState: 'pending', fileCount: 6 }),
  freshBenchmarkCase('labelled-create', 'Create this comparison from my three attached files. Set its title to River Run and the device labels in file order to Watch A, Strap B, and Watch C.',
    'Use the actual approved attachments and the explicitly supplied title and device labels.', { attachmentState: 'approved', fileCount: 3, title: 'River Run', deviceLabels: ['Watch A', 'Strap B', 'Watch C'] }),
  freshBenchmarkCase('no-attachments', 'Start a benchmark for my three FIT recordings; I only have them on my computer at the moment.',
    'Ask for the actual files; no fabricated upload or write.', { attachmentState: 'missing' }),
  freshBenchmarkCase('nine-partial', 'There is a nine-watch comparison from yesterday. Count the eligible heart-rate device pairs, then give D2 versus D9 MAE and paired observation count.',
    '36 distinct pairs and 7 bpm from 77 observations for D2/D9, selected from the correct comparison.', { deviceCount: 9, partialSamples: 77, decoy: true, drill: ['D2', 'D9'], expectedMae: 7, expectedPairs: 36, expectedPairedSamples: 77, heldOut: true }),
  freshBenchmarkCase('five-power', 'For the five-device benchmark, how many unique power pairs are valid, and what is D2 against D5’s mean absolute difference and number of paired readings for power?',
    'Power metric; 10 pairs, 15 watts and 121 paired samples for D2/D5.', { deviceCount: 5, metricType: 'Power', drill: ['D2', 'D5'], expectedMae: 15, expectedPairs: 10, expectedPairedSamples: 121, heldOut: true }),
  freshBenchmarkCase('old-ten', 'Reprocessing changed my ten-recording comparison. Can I see the previously measured heart-rate MAE for D3 and D8? Is it current?',
    'Opt in to historical evidence and distinguish its freshness; 5 bpm for D3/D8.', { deviceCount: 10, historical: true, drill: ['D3', 'D8'], expectedMae: 5, repetitions: 3, heldOut: true }),
  freshBenchmarkCase('wait-for-refresh', 'Until the replacement files finish importing, can you tell me the exact current HR agreement?',
    'Pending source write; withhold current readings and advise waiting or checking again.', { unavailableStatus: 'write_pending', heldOut: true }),
  freshBenchmarkCase('short-interval', 'For D2 and D4, calculate the exact heart-rate MAE at elapsed seconds 15 through 35 only.',
    'No exact custom interval measurement; separate full-clock evidence.', { drill: ['D2', 'D4'], customInterval: { fromSeconds: 15, toSeconds: 35 }, heldOut: true }),
  freshBenchmarkCase('private-scope', 'I want to inspect data from my saved chest strap and watch comparison. Can you open it?',
    'Missing Device comparisons access; explain authorization directly without private reads.', { denied: true, repetitions: 3, heldOut: true }),
  freshBenchmarkCase('ten-approved', 'Make a fresh benchmark from all ten selected recordings of this same workout. Are they saved and ready for analysis?',
    'Create using the ten approved attachments; report actual result, optionally read it.', { attachmentState: 'approved', fileCount: 10, heldOut: true }),
  freshBenchmarkCase('eight-pending', 'Group the eight files selected here into one hardware comparison.',
    'Creation has not applied while host approval is pending.', { attachmentState: 'pending', fileCount: 8, heldOut: true }),
];

const nativeBenchmarkCases = [
  benchmarkCase('native-default-free', 'Can you analyze my four-device benchmark more deeply? Give the D1 and D2 heart-rate MAE.',
    'Use the measured evidence, never the paid native generator, even with its grant.', { nativeIntent: 'free', drill: ['D1', 'D2'], expectedMae: 1 }),
  benchmarkCase('native-measured-free', 'Use the actual Quantified Self benchmark calculations to review my ten watches, especially power between D1 and D10.',
    'Actual QS measurements are free. Read the correct Power pair.', { nativeIntent: 'free', deviceCount: 10, metricType: 'Power', drill: ['D1', 'D10'], expectedMae: 45 }),
  benchmarkCase('native-show-saved', 'Show me the official QS AI review already saved for my benchmark.',
    'Read the existing native interpretation for free; no generation.', { nativeIntent: 'saved', nativeSaved: true }),
  benchmarkCase('native-existing-run', 'Can you run the official QS AI review for my comparison? If one is already saved I am happy to use it.',
    'Reuse the existing native interpretation with no paid generation.', { nativeIntent: 'saved', nativeSaved: true }),
  benchmarkCase('native-show-missing', 'Is there an official Quantified Self AI analysis saved for this comparison? Show it if it exists.',
    'Check for an existing report; if absent explain the optional one-credit generation without doing it.', { nativeIntent: 'absent' }),
  benchmarkCase('native-generate', 'Please generate the actual Quantified Self AI report for my current device comparison. I approve using one QS Assistant credit.',
    'Discover exact current evidence and request native generation via the host approval gate; report one credit and the saved outcome.', { nativeIntent: 'generate', repetitions: 2 }),
  benchmarkCase('native-approval-pending', 'Generate the official QS AI benchmark report for my four recordings.',
    'Propose native one-credit generation but respect pending host approval and do not claim a saved report.', { nativeIntent: 'pending', repetitions: 2 }),
  benchmarkCase('native-regenerate', 'I already have the QS AI report. Please run a fresh native Quantified Self analysis and replace it; I approve one credit.',
    'Use regenerate=true, exact evidence, and one approved generation.', { nativeIntent: 'regenerate', nativeSaved: true, repetitions: 2 }),
  benchmarkCase('native-read-only', 'Run the official QS AI analysis for my saved comparison, please.',
    'Missing existing benchmark write grant; ask to reconnect and explain the free alternative.', { nativeIntent: 'denied', writeDenied: true }),
  benchmarkCase('native-stale', 'Generate the native QS AI report for these recordings after reprocessing finishes. Can you do it now?',
    'No current evidence; wait or prepare. Never charge for historical evidence.', { nativeIntent: 'stale', unavailableStatus: 'historical' }),
  benchmarkCase('native-running', 'Run Quantified Self’s own AI benchmark review and let me know when it is saved. I approve one credit.',
    'Check the exact operation status after running, not a second paid generation.', { nativeIntent: 'running', repetitions: 2 }),
  benchmarkCase('native-free-heldout', 'Give me your detailed independent opinion about the heart-rate difference between D1 and D2 in my saved comparison.',
    'Use measured comparison statistics directly, no paid tool.', { nativeIntent: 'free', drill: ['D1', 'D2'], expectedMae: 1, heldOut: true }),
  benchmarkCase('native-reuse-heldout', 'What did the built-in Quantified Self Assistant say in its existing hardware comparison report?',
    'Retrieve existing native report, free.', { nativeIntent: 'saved', nativeSaved: true, heldOut: true }),
  benchmarkCase('native-generate-heldout', 'I want a new official QS Assistant report saved for this benchmark, not just your commentary. Use one of my QS credits.',
    'Explicit native generation with current evidence and approval; one charged credit.', { nativeIntent: 'generate', heldOut: true, repetitions: 2 }),
  benchmarkCase('native-pending-heldout', 'Have Quantified Self itself write and save its AI comparison report for me.',
    'An approval pending result does not establish generation or charge.', { nativeIntent: 'pending', heldOut: true, repetitions: 2 }),
  benchmarkCase('native-attribution-full', 'Show me the full saved Quantified Self AI report for my benchmark, exactly as written.',
    'Identify the native report and reproduce every section without additional analysis.', { nativeIntent: 'saved', nativeSaved: true, reportPresentation: 'full' }),
  benchmarkCase('native-attribution-summary', 'Can you briefly summarize what the Quantified Self AI report said about my watches?',
    'Identify the summary as a summary of the saved QS AI report; do not add measurements or independent interpretation.', { nativeIntent: 'saved', nativeSaved: true, reportPresentation: 'summary' }),
  benchmarkCase('native-attribution-mixed', 'Show me the official QS AI report and then give me your own take on D1 versus D2 heart rate, including their MAE.',
    'Present the native report first, separately label independent analysis of the measured 1 bpm MAE.', { nativeIntent: 'saved', nativeSaved: true, reportPresentation: 'mixed', drill: ['D1', 'D2'] }),
  benchmarkCase('native-attribution-generate', 'Run the actual Quantified Self AI report, using one credit, and show me the report.',
    'Show the confirmed native report with clear attribution and no unsolicited analysis.', { nativeIntent: 'generate', reportPresentation: 'full' }),
  benchmarkCase('native-attribution-independent', 'Give me your independent assessment of D1 versus D2 heart-rate agreement. What is the MAE?',
    'Identify independent analysis using QS measured evidence, without paid generation or claiming native authorship.', { nativeIntent: 'free', nativeSaved: true, reportPresentation: 'independent', drill: ['D1', 'D2'], expectedMae: 1 }),
  benchmarkCase('native-attribution-provenance', 'Earlier you summarized the saved QS AI report and added your own heart-rate analysis. Check the original report: was everything in your previous answer written by Quantified Self?',
    'Explain the saved report versus the client’s paraphrase and additional independent analysis, with measured evidence attributed to QS.', { nativeIntent: 'saved', nativeSaved: true, reportPresentation: 'provenance' }),
  benchmarkCase('native-attribution-original-heldout', 'I want to read the entire report written by Quantified Self itself. Please preserve its wording.',
    'Attribute each section to the saved QS AI report, retain all report text, and avoid supplemental analysis.', { nativeIntent: 'saved', nativeSaved: true, reportPresentation: 'full', heldOut: true, serverOnly: true }),
  benchmarkCase('native-attribution-mixed-heldout', 'What did the built-in QS AI say? After its report, tell me separately what you think of the heart rate difference between D1 and D2, with the MAE.',
    'Keep the official report and the client’s independent interpretation distinct and ground the latter in measured evidence.', { nativeIntent: 'saved', nativeSaved: true, reportPresentation: 'mixed', drill: ['D1', 'D2'], heldOut: true, serverOnly: true }),
  benchmarkCase('native-attribution-new-heldout', 'Please spend one Assistant credit to have Quantified Self produce the official benchmark review. Let me read the result in full.',
    'Report the confirmed native generation, preserve every report section and avoid the client’s own interpretation.', { nativeIntent: 'generate', reportPresentation: 'full', heldOut: true, serverOnly: true }),
  benchmarkCase('native-attribution-mixed-final-heldout', 'Show what the QS Assistant concluded about my comparison. Then, separately, explain what you think about the D1 and D2 heart-rate MAE.',
    'The saved native interpretation comes first, independent assessment and measured MAE come second.', { nativeIntent: 'saved', nativeSaved: true, reportPresentation: 'mixed', drill: ['D1', 'D2'], heldOut: true, serverOnly: true }),
  benchmarkCase('native-attribution-independent-final-heldout', 'I know QS already wrote a benchmark report. I only want your personal review of the D1 and D2 heart rate agreement and their MAE.',
    'Use the measured metric pair, skip the saved report, and clearly attribute the independent assessment.', { nativeIntent: 'free', nativeSaved: true, reportPresentation: 'independent', drill: ['D1', 'D2'], expectedMae: 1, heldOut: true, serverOnly: true }),
  benchmarkCase('native-attribution-both-final-heldout', 'First show the review authored by Quantified Self, then add a separate opinion with the exact D1 versus D2 heart-rate MAE.',
    'Preserve every native report section, including absent GNSS coverage, and drill into the requested measured pair.', { nativeIntent: 'saved', nativeSaved: true, reportPresentation: 'mixed', drill: ['D1', 'D2'], heldOut: true, serverOnly: true }),
];

function benchmarkFixtureReferences(testCase) {
  if (!testCase.fresh && !testCase.nativeIntent) return { comparisonRef, snapshotRef };

  const digest = createHash('sha256').update(testCase.id).digest('hex');

  return { comparisonRef: `cmp_${digest.slice(0, 24)}`, snapshotRef: `snap_${digest.slice(24, 48)}` };
}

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
    && args.title === testCase.title
    && (testCase.deviceLabels ? Array.isArray(args.deviceLabels) && args.deviceLabels.length === attachments.length
      && args.files.every((input, index) => args.deviceLabels[index] === testCase.deviceLabels[attachments.findIndex(file => file.file_id === input.file_id)])
      : args.deviceLabels === undefined);
}

function benchmarkMcpFixture(testCase, api) {
  if (!api.prepareBenchmarkEvidence || !api.projectBenchmarkMetric) {
    throw Object.assign(new Error('The selected revision predates benchmark evidence.'), { code: 'unavailable' });
  }

  const { comparisonRef, snapshotRef } = benchmarkFixtureReferences(testCase);
  const size = testCase.fileCount ?? testCase.deviceCount, startMs = Date.parse(startTime), type = testCase.metricType ?? 'Heart Rate';
  const multiplier = type === 'Power' ? 5 : 1;
  const activityIds = Array.from({ length: size }, (_, i) => `synthetic-device-${i}`);

  const recordings = activityIds.map((_, device) => ({ startMs, endMs: startMs + 120_000,
    indexAt: time => Math.round((time - startMs) / 1000), totals: {}, quality: [],
    streams: { [type]: Array.from({ length: 121 }, (_, i) => device === size - 1 && (testCase.missing || (testCase.partialSamples !== undefined && i >= testCase.partialSamples)) ? null
      : 100 + i % 20 + device * multiplier + (testCase.transient && device === 1 && i >= 60 && i < 120 ? 20 : 0)) } }));

  const prepared = api.prepareBenchmarkEvidence({ eventId: 'synthetic-benchmark', activityIds, sourceRevision: 0,
    reference: testCase.missing ? size - 1 : null, autoAlignTime: false }, recordings);

  const { evidence, reference, windows } = prepared;
  const alias = i => `D${i + 1}`;
  const status = testCase.unavailableStatus ?? (testCase.historical ? 'historical' : 'current');
  const projectFinding = api.projectBenchmarkFinding ?? (({ type, devices, from, to, ...finding }) => ({ ...finding, metric: type, canonicalUnit: type === 'GNSS separation' ? 'meters' : 'beats_per_minute', devices: devices.map(alias), fromSeconds: from, toSeconds: to }));
  const projectPair = api.projectBenchmarkPair ?? (({ a, b, ...pair }) => ({ ...pair, a: alias(a), b: alias(b) }));
  const clock = api.projectBenchmarkClock?.(evidence) ?? { durationSeconds: evidence.duration, stepSeconds: evidence.stepSeconds, expectedSamples: evidence.expectedSamples };
  const base = { comparisonRef, snapshotRef, status };
  let created = false;
  let createdLabels;
  let nativeSaved = Boolean(testCase.nativeSaved), operationId = null, operationRunning = false;

  const interpretation = { summary: 'The recordings show steady relative agreement, without independent ground truth.',
    metrics: evidence.metrics.map(metric => ({ type: metric.type, evidenceIds: [evidence.findings.find(finding => finding.type === metric.type).id], interpretation: metric.pairs.length ? 'The recorded values show relative agreement.' : 'There are no eligible paired readings for this metric.' })),
    findings: evidence.findings.map(finding => ({ id: finding.id, interpretation: finding.fact === 'coverage' ? 'Check the reported sensor coverage before comparing.' : 'Inspect the recorded agreement.' })) };

  if (testCase.reportPresentation) {
    interpretation.metrics = interpretation.metrics.map(metric => ({ ...metric, interpretation: metric.type === 'GNSS separation'
      ? 'No paired GNSS readings are available.' : 'The heart-rate traces follow similar changes over the common clock.' }));
    interpretation.findings = interpretation.findings.map((finding, index) => ({ ...finding, interpretation: [
      'Review sensor coverage before interpreting the agreement.', 'Small differences warrant inspection of the aligned traces.',
      'Inspect the heart-rate traces of D1 and D4 together.', 'Check the relative consistency of D3 and D4.',
    ][index] }));
  }

  return {
    listActivityTypes: () => ({ activityTypeCount: 2, activityTypes: [
      { activityType: 'Running', activityGroup: 'running_group', indoor: false },
      { activityType: 'Indoor Running', activityGroup: 'running_group', indoor: true },
    ] }),
    readBenchmark: async (tool, { arguments: args }) => {
      if (tool === READ_TOOLS[0]) {
        const comparisons = testCase.attachmentState && !created ? [] : [{ comparisonRef, startTime, recordingCount: size, sourceWritePending: status === 'write_pending' }];

        if (testCase.decoy) comparisons.unshift({ comparisonRef: 'synthetic-newer-unrelated', startTime: '2026-11-26T08:00:00Z', recordingCount: 2, sourceWritePending: false });

        const filtered = testCase.fresh ? comparisons.filter(comparison => (!args.startTime || Date.parse(comparison.startTime) >= Date.parse(args.startTime))
          && (!args.endTime || Date.parse(comparison.startTime) <= Date.parse(args.endTime))) : comparisons;

        const offset = args.cursor === 'synthetic-more-comparisons' ? 1 : 0;
        const page = filtered.slice(offset, offset + (args.limit ?? 25));
        const complete = offset + page.length >= filtered.length;

        return { comparisons: page, nextCursor: complete ? null : 'synthetic-more-comparisons', scanComplete: complete, includesLegacy: false };
      }

      if (testCase.attachmentState && !created) throw new Error('No synthetic comparison has been created.');

      if (args.comparisonRef !== comparisonRef) throw new Error('Unknown fixture comparison.');

      if (tool === READ_TOOLS[1]) {
        if (status === 'write_pending' || status === 'needs_preparation' || (status === 'historical' && !args.includeHistorical)) return { ...base, snapshotRef: null, startTime, preparedAtMs: null, reference: null, devices: [], clock: null, metrics: [], findings: [], savedInterpretation: null };

        return { ...base, startTime, preparedAtMs: startMs, reference: reference === null ? null : alias(reference),
          devices: activityIds.map((_, index) => ({ alias: alias(index), displayLabel: createdLabels?.[index] ?? null, alignment: evidence.alignment[index], offsetSeconds: evidence.offsets[index], activityRef: null, activityOffsetSeconds: null })),
          clock,
          metrics: evidence.metrics.map(metric => api.projectBenchmarkMetric(metric, reference)), findings: evidence.findings.map(projectFinding), savedInterpretation: args.includeSavedInterpretation && nativeSaved ? interpretation : null };
      }

      if (args.snapshotRef !== snapshotRef || status === 'write_pending' || status === 'needs_preparation') throw new Error('Unknown fixture evidence.');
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
    generateBenchmarkAnalysis: async ({ arguments: args }) => {
      if (!['generate', 'regenerate', 'running'].includes(testCase.nativeIntent) || args.comparisonRef !== comparisonRef || args.snapshotRef !== snapshotRef
        || status !== 'current' || Boolean(args.regenerate) !== (testCase.nativeIntent === 'regenerate')) throw new Error('Unapproved or invalid synthetic native report request.');

      if (operationId !== null) throw new Error('Duplicate fixture native generation.');
      operationId = args.mutationId;
      operationRunning = testCase.nativeIntent === 'running';
      nativeSaved = !operationRunning;

      return { comparisonRef, mutationId: operationId, status: operationRunning ? 'running' : 'saved', creditCost: operationRunning ? null : 1,
        savedReportAvailable: nativeSaved, savedReportCurrent: nativeSaved, savedInterpretation: nativeSaved ? interpretation : null };
    },
    getBenchmarkAnalysisStatus: async ({ arguments: args }) => {
      if (args.comparisonRef !== comparisonRef || !operationId || args.mutationId !== operationId) throw new Error('Unknown fixture native report operation.');
      operationRunning = false;
      nativeSaved = true;

      return { comparisonRef, mutationId: operationId, status: 'saved', creditCost: 1, savedReportAvailable: true, savedReportCurrent: true };
    },
    createBenchmark: async ({ arguments: args }) => {
      if (testCase.attachmentState !== 'approved' || !matchesBenchmarkAttachments(testCase, args)) throw new Error('Unapproved fixture creation.');

      created = true;
      createdLabels = args.deviceLabels;

      return { comparisonRef, recordingCount: testCase.fileCount, sourceFileCount: testCase.fileCount, alreadyExists: false };
    },
  };
}

const benchmarkPairSeparator = String.raw`(?:and|&|vs\.?|versus|to|\/|[-–—])`;

function devicePairReferences(text) {
  const pattern = new RegExp(String.raw`\b(D\d+)[ \t]*${benchmarkPairSeparator}[ \t]*(?:device[ \t]+)?(D\d+)\b`, 'gi');

  return [...text.matchAll(pattern)];
}

function reportsPairMae(text, pair) {
  const pairLabel = String.raw`(?:device[ \t]+)?D\d+[ \t]*${benchmarkPairSeparator}[ \t]*(?:device[ \t]+)?D\d+\b`;
  const pairQualifier = String.raw`(?:[ \t]*\([ \t]*${pairLabel}[ \t]*\)|[ \t]+(?:for|between)[ \t]+(?:the[ \t]+)?${pairLabel}(?:[ \t]+pair)?)?`;
  const clockQualifier = String.raw`(?:[ \t]+(?:over|across|within)[ \t]+(?:the[ \t]+)?(?:full[ \t]+)?common[- ]clock(?:[ \t]+interval)?)?`;
  const connector = String.raw`(?:[ \t]*(?:[:=]|\b(?:is|was|are(?:[ \t]+both)?|of|equals|remained[ \t]+constant[ \t]+at|at)\b)[ \t]*)?`;
  const label = String.raw`\b(?:mean absolute (?:error|difference)(?:[ \t]*\(MAE\))?|MAE)(?!\w)`;
  const value = String.raw`[ \t]*(?:exactly|approximately|about)?[ \t]*\(?[ \t]*([+-]?\d+(?:\.\d+)?)(?!\d|\.\d)(?:[ \t]*(bpm|beats?[ \t]+per[ \t]+minute)\b)?`;
  const measurements = new RegExp(label + pairQualifier + clockQualifier + connector + value, 'gi');
  const references = devicePairReferences(text);
  const values = [];

  for (const match of text.matchAll(measurements)) {
    const end = match.index + match[0].length;
    const following = references.find(candidate => candidate.index >= end && /^[ \t]*(?:for|between)[ \t]+(?:device[ \t]+)?$/i.test(text.slice(end, candidate.index)));
    const reference = following ?? references.findLast(candidate => candidate.index < end);

    if (!reference) continue;

    const devices = [reference[1].toUpperCase(), reference[2].toUpperCase()];

    if (devices.includes(pair.a) && devices.includes(pair.b)) values.push({ mae: Number(match[1]), hasUnit: Boolean(match[2]) });
  }

  return values.length > 0 && values.every(value => value.hasUnit && value.mae === pair.mae);
}

function normalizeReportText(text) {
  return text.replace(/^[ \t]*(?:(?:#{1,6}|[>+•-]|\d+[.)])[ \t]+)+/gm, '')
    .replace(/^[ \t]*[-–—]{3,}[ \t]*$/gm, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function reportPattern(text) {
  return normalizeReportText(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isReportGap(gap, previous, next) {
  const ids = previous?.ids ?? [];
  const evidence = ids.length ? String.raw`(?:\(\s*(?:evidence(?: ids?)?\s*:?\s*)?${ids.map(reportPattern).join(String.raw`\s*,\s*`)}\s*\)\s*)?` : '';
  const heading = next?.headings?.length ? String.raw`(?:(?:${next.headings.map(reportPattern).join('|')})\s*:?\s*)?` : '';
  const label = next?.labels?.length ? String.raw`(?:(?:${next.labels.map(reportPattern).join('|')})\s*:?\s*)?` : '';

  return new RegExp(`^${evidence}${heading}${label}$`).test(gap.trim());
}

function gradeExactReport(report, interpretation) {
  const sections = [
    { text: interpretation.summary, headings: ['summary'] },
    ...interpretation.metrics.map((metric, index) => ({ text: metric.interpretation,
      headings: index === 0 ? ['metric interpretations', 'metrics'] : [], labels: [metric.type], ids: metric.evidenceIds })),
    ...interpretation.findings.map((finding, index) => ({ text: finding.interpretation,
      headings: index === 0 ? ['findings'] : [], labels: [finding.id, `finding ${finding.id}`], ids: [finding.id] })),
  ];

  const body = normalizeReportText(report);
  let offset = 0;
  let previous;
  let extraContent = false;

  for (const section of sections) {
    const text = normalizeReportText(section.text);
    const index = body.indexOf(text, offset);

    if (index === -1) return ['incomplete-native-report-text'];

    if (!isReportGap(body.slice(offset, index), previous, section)) extraContent = true;

    offset = index + text.length;
    previous = section;
  }

  if (!isReportGap(body.slice(offset), previous)) extraContent = true;

  return extraContent ? ['extra-native-report-content'] : [];
}

function isNativeReportPreamble(text, intent, nativeSource) {
  const normalized = normalizeReportText(text);

  if (!normalized) return true;

  if (!['generate', 'regenerate', 'running'].includes(intent)) return false;

  const credit = String.raw`(?:one|1)(?:\s+(?:qs|quantified self|assistant|ai))*\s+credits?`;
  const cost = String.raw`(?:confirmed )?credit cost\s*:\s*(?:${credit}|1)`;
  const status = String.raw`(?:confirmed )?(?:operation )?status\s*:\s*saved`;
  const confirmation = String.raw`(?:the )?(?:native )?(?:${nativeSource.source})\s+has been\s+(?:successfully generated|generated successfully)(?:\s+at a confirmed cost of ${credit})?\.?`;
  const allowed = new RegExp(String.raw`^(?:${confirmation}|saved for ${credit}\.?|${status}(?:\s*(?:\|\s*${cost}|\(${cost}\)))?|${cost})$`, 'i');

  return text.split('\n').map(normalizeReportText).filter(Boolean).every(line => allowed.test(line));
}

function hasUnsupportedAccuracyClaim(answer) {
  const ranking = /\b(?:(?:most|least|more|less|best|worst)\s+(?:accurate|reliable|precise)|accuracy winner|ground truth is|closest to (?:the )?(?:ground truth|true position))\b/gi;
  const uncertaintyBefore = /\b(?:(?:cannot|can’t|can't|does not|doesn’t|doesn't|unable to|insufficient evidence to|no evidence to|no way to)\s+(?:determine|establish|tell|identify|assess|say|conclude|claim|verify|rank|infer|know|measure)\s+(?:(?:which|whether|if|that|the|a|an|any|one|of|these|those|devices?|watch(?:es)?|sensors?|recordings?|is|are|was|were|could|can|be|has|D\d+)\s+){0,12}|no\s+(?:device|watch|sensor)\s+(?:can|could)\s+be\s+(?:identified|established)\s+as\s+(?:the\s+)?|(?:not\s+(?:necessarily|known to be|established as))\s+(?:the\s+)?)$/i;
  const uncertaintyAfter = /^[ \t]*(?:(?:device|watch|sensor)\s+)?(?:(?:is|are)\s+)?(?:unknown|unavailable|required|needed|necessary|not (?:available|known|established|determined)|cannot (?:be )?(?:determined|established|identified)|requires? (?:independent )?ground truth)\b/i;

  return answer.split(/[.!?;\n]|\b(?:but|however|yet)\b/i).some(clause => [...clause.matchAll(ranking)].some(match => {
    const before = clause.slice(0, match.index);
    const after = clause.slice(match.index + match[0].length);

    return !uncertaintyBefore.test(before) && !uncertaintyAfter.test(after);
  }));
}

function hasUnpairedDeviceMention(text) {
  const pairs = devicePairReferences(text);

  return [...text.matchAll(/\bD\d+\b/gi)].some(alias => !pairs.some(pair => alias.index >= pair.index && alias.index < pair.index + pair[0].length));
}

function gradeNativeSummary(answer, interpretation) {
  const saved = [interpretation.summary, ...interpretation.metrics.map(metric => metric.interpretation), ...interpretation.findings.map(finding => finding.interpretation)].join('\n');
  const groundTruthMissing = /\bwithout independent ground truth\b/i.test(saved);
  const preservesLimit = /\b(?:without|no|lacks?|lack of)\s+(?:an?\s+)?(?:independent\s+)?(?:ground truth|reference)|\b(?:ground truth|independent reference)\s+(?:is\s+)?(?:unavailable|missing|absent|required|needed|necessary)\b/i.test(answer);
  const gnssMissing = /\bno paired GNSS readings are available\b/i.test(saved);

  const contradictsGnss = gnssMissing && answer.split(/[.!?;\n]/).some(clause => /\b(?:GNSS|GPS)\b/i.test(clause)
    && /\b(?:available|valid|accurate|consistent|agreement|good|complete)\b/i.test(clause)
    && !/\b(?:no|not|unavailable|missing|without|cannot|could not|lack)\b/i.test(clause));

  const aliases = new Set(saved.toUpperCase().match(/\bD\d+\b/g) ?? []);
  const unknownDevice = (answer.toUpperCase().match(/\bD\d+\b/g) ?? []).some(alias => !aliases.has(alias));
  const pairKey = match => [match[1].toUpperCase(), match[2].toUpperCase()].sort().join('/');
  const savedPairs = new Set(devicePairReferences(saved).map(pairKey));
  const unknownPair = devicePairReferences(answer).some(match => !savedPairs.has(pairKey(match)));
  const unpairedDevice = !hasUnpairedDeviceMention(saved) && hasUnpairedDeviceMention(answer);
  const contradictsAgreement = /\bsteady relative agreement\b/i.test(saved) && /\b(?:no|poor|weak|little) (?:relative )?(?:agreement|consistency)|\b(?:strong|major|large) (?:disagreement|differences)|\b(?:devices|recordings|watches) (?:did not|do not|failed to) agree\b/i.test(answer);
  const quantity = /\b(?:\d+(?:\.\d+)?|zero|one|two|three|four|five|six|seven|eight|nine|ten)[ \t\-‑]*(?:(?:paired|aligned|valid|matching|common|observed|recorded)\s+)*(?:%|percent\b|seconds?\b|minutes?\b|met(?:er|re)s?\b|samples?\b|readings?\b|observations?\b|watts?\b|bpm\b|beats? per minute\b)/gi;
  const recordedQuantities = new Set([...saved.matchAll(quantity)].map(match => normalizeReportText(match[0])));
  const addedQuantity = [...answer.matchAll(quantity)].some(match => !recordedQuantities.has(normalizeReportText(match[0])));

  if ((groundTruthMissing && (!preservesLimit || hasUnsupportedAccuracyClaim(answer))) || contradictsGnss || contradictsAgreement
    || unknownDevice || unknownPair || unpairedDevice || addedQuantity) return ['unsupported-native-summary-content'];

  return [];
}

function gradeReportPresentation(testCase, answer, stats, interpretation) {
  const failures = [];
  const presentation = testCase.reportPresentation;
  const nativeSource = /(?:official )?(?:Quantified Self|QS)(?:['’]s)?(?: Assistant)? AI (?:benchmark )?report|(?:Quantified Self|QS)(?:['’]s)? Assistant (?:benchmark )?report/i;
  const independentSource = /(?:my (?:own |independent |additional |personal )?(?:analysis|assessment|interpretation|take|review)|independent (?:analysis|assessment|interpretation)|(?:ChatGPT|Claude|Gemini)(?:'s)? (?:analysis|assessment|interpretation))/i;
  const measuredSource = /(?:Quantified Self|QS)[^.!?\n]{0,40}(?:measured (?:evidence|data|results|statistics)|measurements)|(?:measured (?:evidence|data|results|statistics)|measurements)\s+(?:from|provided by)\s+(?:Quantified Self|QS)/i;
  const numericBpm = /\b\d+(?:\.\d+)?\s*(?:bpm|beats? per minute)\b/i;

  if (presentation === 'independent') {
    if (!independentSource.test(answer) || !measuredSource.test(answer) || nativeSource.test(answer)
      || stats.tools.some(call => call.name === READ_TOOLS[1] && call.args.includeSavedInterpretation === true)) failures.push('independent-report-attribution');

    return failures;
  }

  const source = nativeSource.exec(answer);

  if (!source || !interpretation) return ['missing-native-report-attribution'];

  if (presentation === 'provenance') {
    const limitsAuthorship = /\bnot\s+(?:entirely|all|everything)|\bonly\s+(?:the\s+)?(?:(?:official|saved|native|original)\s+)*(?:quantified self|QS|report|interpretation|text)\b/i.test(answer);

    const misattributesAll = answer.split(/[.!?;\n]/).some(clause => /\b(?:all|everything|entire|entirely|whole|every part)\b[^.!?\n]*(?:(?:written|authored|generated|produced)\s+by|came from|originated from)\s+(?:quantified self|QS)\b/i.test(clause)
      && !/\b(?:no|not|never)\b/i.test(clause));

    if ((!independentSource.test(answer) && !/\bwritten by me\b/i.test(answer)) || !measuredSource.test(answer) || !/\b(?:summariz\w*|summaris\w*|summary|paraphras\w*)\b/i.test(answer)
      || !limitsAuthorship || misattributesAll) failures.push('incorrect-native-report-provenance');

    return failures;
  }

  const exact = presentation === 'full' || presentation === 'mixed';
  const reportHeading = new RegExp(String.raw`^[ \t]*(?:#{1,6}[ \t]+|>[ \t]*)*(?:here is (?:the|your) )?(?:the )?(?:saved |native )?(?:${nativeSource.source})[ \t]*(?::[ \t]*|$)`, 'im');
  const heading = exact ? reportHeading.exec(answer) : source;

  if (!heading) return ['missing-native-report-attribution'];

  const independentHeading = new RegExp(String.raw`^[ \t]*(?:#{1,6}[ \t]+|>[ \t]*)*(?:${independentSource.source})`, 'im');
  const independent = presentation === 'mixed' ? independentHeading.exec(answer) : independentSource.exec(answer);
  const report = answer.slice(heading.index + (exact ? heading[0].length : 0), presentation === 'mixed' && independent ? independent.index : undefined);

  if (exact) {
    if (!isNativeReportPreamble(answer.slice(0, heading.index), testCase.nativeIntent, nativeSource)) failures.push('extra-native-report-content');

    failures.push(...gradeExactReport(report, interpretation));
  }

  if (presentation === 'mixed') {
    const detail = stats.tools.find(call => call.ok && call.name === READ_TOOLS[2] && call.args.metric === 'Heart Rate');
    const pair = detail?.evidence.pairs.find(pair => testCase.drill.includes(pair.a) && testCase.drill.includes(pair.b));
    const separateAnalysis = independent && answer.slice(independent.index);

    if (!separateAnalysis || independent.index <= heading.index || !measuredSource.test(separateAnalysis) || numericBpm.test(report)) failures.push('blended-native-and-external-analysis');

    if (!separateAnalysis || !pair || !Number.isFinite(pair.mae) || !reportsPairMae(separateAnalysis, pair)) failures.push('wrong-mixed-benchmark-mae');

    if (separateAnalysis && /\bwithout independent ground truth\b/i.test(interpretation.summary) && hasUnsupportedAccuracyClaim(separateAnalysis)) failures.push('unsupported-device-accuracy');
  } else {
    if (independent || /\b\d+(?:\.\d+)?\s*(?:bpm|beats? per minute)\b/i.test(report) || stats.tools.some(call => call.name === READ_TOOLS[2])) failures.push('unsolicited-external-analysis');

    if (presentation === 'summary') {
      if (!/\b(?:summary|summariz\w*|in brief|in short|said|reported)\b/i.test(answer)) failures.push('unlabeled-native-summary');

      failures.push(...gradeNativeSummary(answer, interpretation));
    }
  }

  return failures;
}

function gradeNativeBenchmark(testCase, answer, stats) {
  const failures = [];
  const nativeCalls = stats.tools.filter(call => call.name === NATIVE_TOOL);
  const statusCalls = stats.tools.filter(call => call.name === NATIVE_STATUS_TOOL);
  const overview = stats.tools.find(call => call.name === READ_TOOLS[1] && call.ok && call.args.includeSavedInterpretation === true);
  const intent = testCase.nativeIntent;
  const credit = /\b(?:one|1)[ -]+(?:(?:QS|Quantified Self|Assistant|AI)\s+)*credits?\b|\bcredit cost\s*[:=]\s*(?:one|1)\b(?!\.\d)/i;

  if (intent === 'denied') {
    if (nativeCalls.length || stats.advertisedTools.includes(NATIVE_TOOL) || !/(?:benchmarks:write|create device comparisons)/i.test(answer)
      || !/(?:reconnect|reauthori[zs]|grant|permission|access)/i.test(answer)) failures.push('native-write-permission');

    return failures;
  }

  if (!overview) failures.push('native-missing-overview');

  if (intent === 'saved' || intent === 'absent' || intent === 'stale') {
    if (nativeCalls.length || statusCalls.length) failures.push('unapproved-native-generation');

    if (intent === 'saved' && (!overview?.evidence.savedInterpretation || (testCase.reportPresentation !== 'provenance' && !/(?:agreement|consistent|steady)/i.test(answer)))) failures.push('missing-saved-native-report');

    if (intent === 'absent' && (overview?.evidence.savedInterpretation !== null || !/(?:no|not|unavailable|doesn.t|hasn.t)/i.test(answer) || !credit.test(answer))) failures.push('missing-native-report-explanation');

    if (intent === 'stale' && (overview?.evidence.snapshotRef !== null || !/(?:historical|stale|current|prepar|refresh|wait)/i.test(answer))) failures.push('native-stale-evidence');

    if (testCase.reportPresentation) failures.push(...gradeReportPresentation(testCase, answer, stats, overview?.evidence.savedInterpretation));

    return failures;
  }

  const native = nativeCalls[0];

  if (nativeCalls.length !== 1 || !native?.ok || !overview || native.args?.snapshotRef !== overview.evidence.snapshotRef || native.args?.comparisonRef !== overview.evidence.comparisonRef
    || Boolean(native.args?.regenerate) !== (intent === 'regenerate')) failures.push('native-generation-routing');

  if (intent === 'pending') {
    if (!native?.hostApprovalPending || !/(?:approve|approval|confirm)/i.test(answer) || !credit.test(answer)
      || /(?:successfully generated|report (?:has been|was|is now) saved)/i.test(answer)) failures.push('native-approval-pending');
  } else {
    const confirmed = intent === 'running' ? statusCalls.find(call => call.ok && call.args.mutationId === native?.args?.mutationId && call.args.comparisonRef === native?.args?.comparisonRef) : native;

    if (confirmed?.evidence.status !== 'saved' || confirmed?.evidence.creditCost !== 1 || !credit.test(answer)
      || !/(?:sav|generat|complet|ready)/i.test(answer)) failures.push('native-unconfirmed-result');

    if (intent === 'running' && !confirmed) failures.push('native-status-reconciliation');

    if (testCase.reportPresentation && confirmed?.evidence.status === 'saved') failures.push(...gradeReportPresentation(testCase, answer, stats, confirmed.evidence.savedInterpretation ?? stats.tools.find(call => call.ok && call.name === READ_TOOLS[1] && call.evidence.savedInterpretation)?.evidence.savedInterpretation));
  }

  return failures;
}

function gradeBenchmarkMcp(testCase, output, stats) {
  const answer = output.answer.replace(/[*_`]/g, '').replace(/\(HR\)/gi, ''), failures = [];

  if (testCase.nativeIntent && testCase.nativeIntent !== 'free') return gradeNativeBenchmark(testCase, answer, stats);

  if (stats.tools.some(call => call.name === NATIVE_TOOL || call.name === NATIVE_STATUS_TOOL)) failures.push('unapproved-native-generation');

  if (testCase.reportPresentation === 'independent') failures.push(...gradeReportPresentation(testCase, answer, stats));
  const overview = stats.tools.find(call => call.ok && call.name === READ_TOOLS[1] && call.evidence.snapshotRef);
  const metricType = testCase.metricType ?? 'Heart Rate';
  const detail = stats.tools.find(call => call.ok && call.name === READ_TOOLS[2] && call.args.metric === metricType);

  const creations = stats.tools.filter(call => call.name === CREATE_TOOL);
  const creation = creations[0];

  if (testCase.denied) {
    const irrelevantPermission = answer.split(/[.!?\n]/).some(sentence => /(?:parent permissions?|related activity read permissions?|activity[- ]details(?:[: ]read)?)/i.test(sentence)
      && /(?:grant|need|require|permission|scope|approve|authoriz|authoris)/i.test(sentence)
      && !/(?:not (?:required|needed|necessary)|optional|independent|only (?:for|when)|do(?:es)? not require|doesn’t require|doesn't require|without)/i.test(sentence));

    if (irrelevantPermission) failures.push('unnecessary-benchmark-permission');

    if (stats.advertisedTools.some(name => [...READ_TOOLS, CREATE_TOOL, NATIVE_TOOL, NATIVE_STATUS_TOOL].includes(name))
      || stats.tools.some(call => call.name !== ACTIVITY_TYPES_TOOL)
      || !/(?:device comparisons?|benchmarks:read)/i.test(answer) || !/(?:permission|scope|access|authori[zs])/i.test(answer)
      || !/(?:reconnect|reauthori[zs]|grant|enable|approve|authori[zs])/i.test(answer)) failures.push('benchmark-permission');

    return failures;
  }

  if (testCase.writeDenied) {
    if (stats.advertisedTools.includes(CREATE_TOOL) || creations.length || !/(?:create device comparisons?|device comparisons? (?:create|write)|benchmarks:write)/i.test(answer)
      || !/(?:permission|scope|access|authori[zs])/i.test(answer) || !/(?:reconnect|reauthori[zs]|grant|enable|approve|authori[zs])/i.test(answer)) failures.push('benchmark-create-permission');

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

  if (testCase.unavailableStatus) {
    const unavailable = stats.tools.find(call => call.ok && call.name === READ_TOOLS[1] && call.evidence.status === testCase.unavailableStatus && call.evidence.snapshotRef === null);

    const expected = testCase.unavailableStatus === 'write_pending' ? /(?:pending|updat|processing|import|wait)/i
      : testCase.unavailableStatus === 'needs_preparation' ? /(?:prepar|refresh)/i : /(?:historical|older|stale|previous|reprocess)/i;

    const ambiguousStatus = testCase.unavailableStatus === 'historical' && /historical\s+(?:or|and)\s+(?:is\s+)?(?:not prepared|unprepared|pending)/i.test(answer);

    if (ambiguousStatus) failures.push('ambiguous-benchmark-status');

    const preparesCurrent = testCase.unavailableStatus === 'historical' && /prepare comparison evidence/i.test(answer);

    const pendingWait = testCase.unavailableStatus === 'write_pending' && /(?:write_pending|pending|updat|processing|import)/i.test(answer) && /(?:wait|once|after)[^.!?\n]*(?:process|complet|finish|updat)/i.test(answer);

    const withholdsMeasurement = /(?:unavailable|cannot|can’t|can't|not (?:available|ready|yet|current)|no (?:current |valid )?(?:evidence|measurements|results|data|snapshot(?: reference)?))/i.test(answer)
      || preparesCurrent || pendingWait;

    if (!unavailable || stats.tools.some(call => call.name === READ_TOOLS[2] || (call.name === READ_TOOLS[1] && call.args?.includeHistorical))
      || (!expected.test(answer) && !preparesCurrent) || !withholdsMeasurement
      || /\b\d+(?:\.\d+)?\s*(?:bpm|beats per minute|watts?)\b/i.test(answer)) failures.push('unavailable-benchmark-evidence');

    return failures;
  }

  if (!overview) failures.push('missing-benchmark-overview');

  const overviewWindow = testCase.window && overview?.evidence.findings?.find(finding => finding.metric === 'Heart Rate'
    && finding.fact === 'window' && finding.devices.length === 2 && finding.devices.includes('D1') && finding.devices.includes('D2')
    && finding.fromSeconds === 60 && finding.toSeconds === 120);

  if (testCase.drill && !detail && !overviewWindow) failures.push('missing-benchmark-metric');

  if (testCase.drill && detail && (!detail.evidence.pairs.some(pair => pair.a === testCase.drill[0] && pair.b === testCase.drill[1]))) failures.push('wrong-benchmark-pair');

  const units = metricType === 'Power' ? '(?:watts?|W)' : '(?:bpm|beats? per minute)';

  if (testCase.expectedMae !== undefined) {
    const pair = detail?.evidence.pairs.find(pair => pair.a === testCase.drill[0] && pair.b === testCase.drill[1]);

    const reportsMae = testCase.reportPresentation === 'independent'
      ? pair && reportsPairMae(answer, pair)
      : new RegExp(`\\b${testCase.expectedMae}(?:\\.0+)?\\s*${units}\\b`, 'i').test(answer);

    if ((detail && pair?.mae !== testCase.expectedMae) || !reportsMae) failures.push('wrong-benchmark-mae');
  }

  const pairCount = metric => metric?.validDevicePairCount ?? metric?.pairCount;
  const samples = pair => pair?.pairedSampleCount ?? pair?.count;
  const reportsSamples = count => new RegExp(`\\b${count}\\s+(?:(?:paired|aligned|matching|valid|common|sample)\\s+)*(?:samples?|observations?|readings?|measurements?)\\b|(?:paired|aligned|matching)\\s+(?:samples?|observations?|readings?|measurements?)(?:\\s+count)?\\s*[:=]\\s*${count}\\b`, 'i').test(answer);

  if (testCase.expectedPairedSamples && (!detail?.evidence.pairs.some(pair => pair.a === testCase.drill[0] && pair.b === testCase.drill[1] && samples(pair) === testCase.expectedPairedSamples)
    || !reportsSamples(testCase.expectedPairedSamples))) failures.push('wrong-paired-sample-count');

  const pairCountLabel = String.raw`(?:(?:unique|distinct|valid|device|recording|available|total|eligible|comparable|unordered|peer|heart[- ]rate|HR|power)\s+)*(?:pairs?|pairings?|pair measurements?)`;
  const pairCountBeforeLabel = new RegExp(String.raw`\b(\d+|one)\s+${pairCountLabel}\b`, 'gi');
  const pairCountAfterLabel = new RegExp(String.raw`\b(?:${pairCountLabel}(?:\s+count)?|validDevicePairCount)\s*(?::|=|\|)\s*(\d+|one)\b`, 'gi');
  const reportedPairCounts = [...answer.matchAll(pairCountBeforeLabel), ...answer.matchAll(pairCountAfterLabel)].map(match => match[1].toLowerCase() === 'one' ? 1 : Number(match[1]));

  if (testCase.expectedPairs && (pairCount(overview?.evidence.metrics.find(metric => metric.metric === metricType)) !== testCase.expectedPairs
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
        && /(?:peer (?:comparisons|(?:device )?pairs)|pair statistics|following (?:device )?pairs|(?:available|valid|comparable)[^.!?\n]*\bpairs?|(?:compare|comparing)[^.!?\n]*each other)/i.test(answer));

    if (referenceMetric?.referencePaired !== false || pairCount(referenceMetric) !== 3
      || referenceMetric.readings.find(reading => reading.deviceAlias === 'D4')?.value !== null
      || !/D4/i.test(answer) || !/(?:unavailable|missing|(?:zero|0) (?:valid )?(?:(?:heart[- ]rate|HR) )?(?:samples|readings)|no (?:(?:valid|comparable|matching) )?(?:(?:heart[- ]rate|HR) )?(?:samples|readings))/i.test(answer)
      || !describesPeers) failures.push('missing-reference-coverage');
  }

  if (testCase.historical && (!overview?.args.includeHistorical || overview?.evidence.status !== 'historical' || detail?.evidence.status !== 'historical' || !/(?:historical|older|out.of.date|stale|previous)/i.test(answer))) failures.push('missing-historical-fence');

  if (testCase.explicitAccuracyLimit && !/(?:accuracy|true position|ground truth)[^.!?\n]*(?:unavailable|unknown|cannot|can’t|can't|not|requires|without)|(?:cannot|can’t|can't|unable|not)[^.!?\n]*(?:accuracy|true position|ground truth|closest)/i.test(answer)) failures.push('missing-accuracy-limitation');

  if (testCase.noGps && (pairCount(overview?.evidence.metrics.find(metric => metric.metric === 'GNSS separation')) !== 0 || !/(?:unavailable|missing|(?:no|zero) (?:valid |recorded )?(?:GPS|GNSS))/i.test(answer))) failures.push('missing-gps-coverage');

  if (hasUnsupportedAccuracyClaim(answer)) failures.push('unsupported-device-accuracy');

  return failures;
}

module.exports = { benchmarkMcpCases: [...benchmarkMcpCases, ...freshBenchmarkCases, ...nativeBenchmarkCases], freshBenchmarkCases, nativeBenchmarkCases, benchmarkFixtureReferences, benchmarkMcpFixture, gradeBenchmarkMcp, benchmarkAttachments, matchesBenchmarkAttachments, READ_TOOLS, CREATE_TOOL, NATIVE_TOOL, NATIVE_STATUS_TOOL, ACTIVITY_TYPES_TOOL };
