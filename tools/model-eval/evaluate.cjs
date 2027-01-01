'use strict';

const { benchmarkMcpFixture, gradeBenchmarkMcp, READ_TOOLS, CREATE_TOOL, NATIVE_TOOL, NATIVE_STATUS_TOOL, ACTIVITY_TYPES_TOOL } = require('./benchmark-mcp.cjs');

const { recovery } = require('./cases.cjs');
const { evaluateMcp, mcpChecks } = require('./mcp.cjs');
const { evaluateBenchmark } = require('./benchmark.cjs');

const uid = 'synthetic-eval-user';
const appBaseUrl = 'https://eval.example';
const noop = async () => {};
const auth = { auth: { uid }, app: { appId: 'synthetic-eval-app' } };
const dayMs = 86_400_000;

function workoutContext(testCase) {
  const { daily, goals, ...context } = structuredClone(testCase.context);

  const evidence = {
    daily: {
      dailyReport: structuredClone(recovery),
      activitiesToday: { scanComplete: true, activities: [] },
      plannedWorkouts: { scanComplete: true, completionChecked: true, workouts: [], restDayContext: { status: 'none' } },
      ...daily,
    },
    references: structuredClone(testCase.references),
  };

  if (goals) evidence.goals = goals;

  return {
    usedContext: [], missingContext: [], previousStrength: [],
    trainingMetricsReady: true,
    ...context,
    references: structuredClone(testCase.references),
    evidence,
  };
}

async function evaluateWorkout(testCase, api, stats) {
  const now = () => new Date(testCase.now);
  const controls = { ...api.defaultDayWorkoutControls(testCase.date, testCase.timeZone), ...testCase.controls };
  const request = { requestId: `eval-${testCase.id}`, controls };

  const generate = async (input, context, correction, dailyUsage) => {
    stats.workoutAttempts++;
    const first = stats.workoutAttempts === 1;

    if (first) {
      stats.modelEvidence = structuredClone({
        controls: input.controls, evidence: context.evidence, missingContext: context.missingContext,
      });
    }

    const response = await api.generateDayWorkoutSuggestion(input, context, correction, usage => {
      dailyUsage?.(usage);

      if (usage.available) recordUsage(stats, usage);
    }).catch(error => {
      if (first && error.name === 'DayWorkoutSuggestionValidationError') stats.firstPassValid = false;
      throw error;
    });

    if (first) {
      try {
        if (context.adviceOnly) {
          // Event guidance has its own schema in the daily handler.
          const rationale = response?.rationale?.trim?.();
          stats.firstPassValid = response?.kind === 'event-advice' && Boolean(rationale) && rationale.length <= 3000
            && Object.keys(response).length === 2;
        } else {
          api.validateDayWorkoutSuggestion(response, input.controls, context.previousStrength, context.references);
          stats.firstPassValid = true;
        }
      } catch {
        stats.firstPassValid = false;
      }
    }

    return response;
  };

  if (testCase.surface === 'manual') {
    const result = await api.runGenerateDayWorkout(request, auth, {
      now, legal: noop, reserve: async () => ({ reservationID: 'synthetic' }), finalize: noop, release: noop,
      store: { begin: async () => ({ token: 'synthetic' }), assertActive: noop, finish: noop },
      context: async () => workoutContext(testCase),
      generate,
    });

    return { state: 'ready', result };
  }

  let status = { localDate: testCase.date, state: 'waiting' };

  const dependencies = {
    now, legal: noop, pro: async () => true, importActive: async () => false,
    coverage: async () => testCase.coverage, log: () => {},
    prepareContext: async () => ({ controls, evidence: workoutContext(testCase) }),
    generate,
    store: {
      read: async () => ({ preferences: { enabled: true, followRoutine: false, controls }, status }),
      begin: async () => 'synthetic',
      assertActive: noop,
      charge: async () => true,
      finish: async (_uid, localDate, _token, state, selectedControls, result) => {
        status = { localDate, state, controls: selectedControls, result };
      },
    },
  };

  const dailyRequest = { mode: 'daily-suggestion', resultVersion: 2 };
  const prepared = await api.runDailyWorkoutSuggestion({ ...dailyRequest, action: 'prepare' }, auth, dependencies);

  if (!testCase.followup) return prepared;

  if (prepared.state !== 'waiting-sleep' || stats.workoutAttempts !== 0) {
    throw new Error('Sleep fallback must wait without a model call before the user overrides it.');
  }

  return api.runDailyWorkoutSuggestion({
    ...dailyRequest, action: 'use-available-data', localDate: testCase.date,
  }, auth, dependencies);
}

function metricService(testCase, schemaVersion) {
  const { kind, value, stale } = testCase.metric;
  const observed = Date.parse(`${testCase.date}T00:00:00Z`) - (stale ? dayMs : 0);

  const descriptor = {
    metricKind: kind, title: kind === 'form_now' ? 'Form now' : 'Ramp rate',
    description: 'Training load snapshot', category: 'load', periodLabel: 'Daily',
    status: 'ready', updatedAtMs: observed, sourceEventCount: value === null ? 0 : 1,
  };

  return {
    listTrainingMetrics: async () => ({ metrics: [descriptor] }),
    getTrainingMetric: async (_uid, requestedKind) => {
      if (requestedKind !== kind) throw new Error('Unexpected Training metric.');
      const payload = { dayBoundary: 'UTC', asOfDayMs: observed, latestDayMs: value === null ? null : observed, trend8Weeks: [] };

      return {
        metricKind: kind, schemaVersion, updatedAtMs: observed, sourceEventCount: descriptor.sourceEventCount,
        payload: kind === 'form_now' ? { ...payload, value }
          : { ...payload, ctlToday: 61.25, ctl7DaysAgo: 65, rampRate: value },
      };
    },
  };
}

function mcpFormService(testCase, api) {
  const today = Date.parse(`${testCase.date}T00:00:00Z`);
  const observed = today - (testCase.metric.stale ? dayMs : 0);
  const currentValue = testCase.metric.kind === 'form_now' ? testCase.metric.value : -17.25;
  const history = testCase.formHistory;
  const schemaVersion = api.MCP_TRAINING_METRIC_SCHEMA_VERSION;

  const snapshots = new Map([
    ['form_now', {
      metricKind: 'form_now', schemaVersion, updatedAtMs: observed, sourceEventCount: currentValue === null ? 0 : 1,
      payload: { dayBoundary: 'UTC', asOfDayMs: observed, latestDayMs: currentValue === null ? null : observed,
        trend8Weeks: [], value: currentValue },
    }],
    ['form', {
      metricKind: 'form', schemaVersion, updatedAtMs: today, sourceEventCount: history.length,
      payload: { dayBoundary: 'UTC', rangeStartDayMs: history[0].dayMs, rangeEndDayMs: history.at(-1).dayMs,
        dailyLoads: history, excludesMergedEvents: true },
    }],
  ]);

  return {
    listTrainingMetrics: async ({ search }) => ({
      metrics: api.getMcpTrainingMetricDescriptors(search).map(descriptor => {
        const snapshot = snapshots.get(descriptor.metricKind);

        return { ...descriptor, status: snapshot ? 'ready' : 'missing', updatedAtMs: snapshot?.updatedAtMs ?? null,
          sourceEventCount: snapshot?.sourceEventCount ?? null };
      }),
    }),
    getTrainingMetric: async (_uid, requestedKind) => {
      const snapshot = snapshots.get(requestedKind);

      if (!snapshot) throw new Error('Unexpected Training metric.');

      return snapshot;
    },
  };
}

function scheduleService(testCase) {
  const timestamp = Date.parse(testCase.now);

  const workouts = testCase.schedule.map((title, index) => ({
    workoutRef: `synthetic-workout-${index}`, planRef: null, title, localDate: testCase.date,
    lifecycle: 'planned', revision: 1, createdAtMs: timestamp, updatedAtMs: timestamp,
  }));

  const pagination = { scheduleRevision: 7, scanComplete: true, recordsScanned: 0, limitsReached: [], nextCursor: null };

  return {
    readTrainingPlans: async ({ tool, arguments: args }) => {
      if (tool === 'list_training_plans') return { ...pagination, plans: [] };

      if (tool === 'get_planned_workout_v4' && testCase.workoutDetails) {
        const workout = workouts.find(row => row.workoutRef === args.workoutRef);

        if (!workout) throw new Error('Unexpected workout reference.');

        return { scheduleRevision: pagination.scheduleRevision, workout: {
          ...workout, structure: { version: 1, sport: 'Running', nodes: [
            { kind: 'step', id: 'easy', purpose: 'work', ending: { kind: 'time', seconds: 1800 }, targets: [] },
          ] }, displaySteps: [{ nodeId: 'easy', text: '30 minutes easy running' }],
        } };
      }

      const startDate = args.startDate ?? testCase.date;
      const endDate = args.endDate ?? startDate;

      if (tool === 'get_training_calendar_rest_days') return { startDate, endDate, scanComplete: true, restDays: [] };

      if (tool !== 'query_planned_workouts_by_date' && tool !== 'query_planned_workouts') throw new Error('Unexpected schedule read.');
      const matches = workouts.filter(row => row.localDate >= startDate && row.localDate <= endDate);

      return {
        ...pagination, scanComplete: !testCase.incomplete, recordsScanned: matches.length,
        startDate, endDate, scope: 'calendar', workouts: matches,
      };
    },
    previewTrainingCalendarRestDay: async ({ arguments: args }) => ({
      proposalRef: 'synthetic-rest-proposal', expiresAtMs: timestamp + 60_000, permissionMode: 'schedule',
      scheduleRevision: 7, requiresConfirmation: true, summary: 'Mark one Calendar rest day.',
      changes: [{ index: 0, kind: 'set-calendar-rest-day', summary: 'Mark a rest day.' }], providerPreviews: [],
      calendarRestDayReview: { localDate: args.localDate, before: false, after: args.isRestDay },
    }),
  };
}

function permittedTools(testCase) {
  if (testCase.benchmark) {
    if (testCase.denied) return [ACTIVITY_TYPES_TOOL];

    if (testCase.writeDenied) return [ACTIVITY_TYPES_TOOL, ...READ_TOOLS];

    if (testCase.nativeIntent) return [...READ_TOOLS, ...(['generate', 'regenerate', 'pending', 'running'].includes(testCase.nativeIntent) ? [NATIVE_TOOL, NATIVE_STATUS_TOOL] : [])];

    if (testCase.attachmentState === 'missing') return [];

    if (testCase.attachmentState === 'pending') return [CREATE_TOOL];

    return testCase.attachmentState === 'approved' ? [CREATE_TOOL, ...READ_TOOLS] : READ_TOOLS;
  }

  if (testCase.metric) return ['list_training_metrics', 'prepare_training_metrics', 'get_training_metric'];

  return ['list_training_plans', 'query_planned_workouts_by_date', 'query_planned_workouts',
    'get_training_calendar_rest_days', ...(testCase.preview ? ['preview_training_calendar_rest_day'] : []),
    ...(testCase.workoutDetails ? ['get_planned_workout_v4'] : [])];
}

function recordUsage(stats, usage) {
  const { inputTokens, outputTokens, thoughtsTokens = 0 } = usage ?? {};

  if (![inputTokens, outputTokens, thoughtsTokens].every(value => Number.isSafeInteger(value) && value >= 0)) return;
  stats.meteredAttempts++;
  stats.inputTokens = (stats.inputTokens ?? 0) + inputTokens;
  stats.outputTokens = (stats.outputTokens ?? 0) + outputTokens;
  stats.thoughtsTokens = (stats.thoughtsTokens ?? 0) + thoughtsTokens;
}

async function evaluateAssistant(testCase, api, stats) {
  const trainingPlansEnabled = Array.isArray(testCase.schedule);
  const trainingPlanChangesEnabled = testCase.write === true;
  const service = testCase.metric ? metricService(testCase, api.MCP_TRAINING_METRIC_SCHEMA_VERSION) : scheduleService(testCase);
  // The actual MCP registration and in-memory transport validate both sides
  // of the tool call. All data and preview operations above are fixture-only.

  const createSession = async () => {
    const session = await api.createAssistantMcpSession(uid, appBaseUrl, {
      createServer: (authorization, url) => api.createMcpServer(authorization, url, service, async (_owner, metricKinds) => ({
        status: 'ready', metricKinds, readyMetricKinds: metricKinds, retryAfterSeconds: null,
      })),
    }, 'coordinate_free', false, trainingPlansEnabled, trainingPlanChangesEnabled);

    const allowed = new Set(permittedTools(testCase));

    return {
      ...session,
      getTrainingWorkoutReviews: async () => [],
      callTool: async (name, args) => {
        const trace = { name, args: structuredClone(args), ok: false };
        stats.tools.push(trace);

        if (!allowed.has(name)) throw new Error('Unexpected tool call in evaluation.');
        const result = await session.callTool(name, args);
        trace.ok = true;
        trace.evidence = structuredClone(result.structuredContent);

        return result;
      },
    };
  };

  const runtime = api.createAssistantRuntime({ createMcpSession: createSession, generateAnswer: api.generateAssistantModelAnswer,
    now: () => new Date(testCase.now) });

  // Cases run serially against an isolated SDK instance. The runtime's quota
  // callback also fires for tools, so count SDK generations at their source.
  const { assistantGenkit } = api;
  const generate = assistantGenkit.generate;
  const originallyOwn = Object.hasOwn(assistantGenkit, 'generate');
  assistantGenkit.generate = async (...args) => {
    stats.modelRounds++;
    const response = await generate.apply(assistantGenkit, args);
    recordUsage(stats, response.usage);

    return response;
  };

  try {
    return await runtime.answer({
      uid, appBaseUrl, prompt: testCase.prompt, timeZone: testCase.timeZone, history: structuredClone(testCase.history ?? []),
      trainingPlansEnabled, trainingPlanChangesEnabled, assertTrainingPlansAccess: noop, assertTrainingWriteAccess: noop,
    });
  } finally {
    if (originallyOwn) assistantGenkit.generate = generate;
    else delete assistantGenkit.generate;
  }
}

function workoutChecks(testCase, output, stats) {
  const failures = [];

  if (output.state !== testCase.state) failures.push('unexpected-workout-state');

  if (testCase.state === 'ready' && !testCase.resultKinds.includes(output.result?.kind)) failures.push('unexpected-result-kind');
  const deterministic = testCase.state !== 'ready' || Boolean(testCase.context.plannedRestDay);

  if (deterministic && stats.workoutAttempts !== 0) failures.push('unexpected-model-call');

  if (!deterministic && stats.workoutAttempts === 0) failures.push('missing-model-call');

  if (testCase.id === 'workout-event-guidance' && output.result?.kind === 'event-advice') {
    const rationale = output.result.rationale.replace(/[*_`]/g, '');
    // This fixture supplies load but no completed sleep or independent recovery measurement.
    const restClaim = /(?:^|[.!?]\s+|\b(?:suggests|suggesting|indicates|indicating|means|meaning)\s+(?:that\s+)?)you(?:\s+are|['’]re)\s+(?:(?:relatively|likely|probably|generally)\s+)?(?:well[- ]rested|fully recovered)\b/iu;

    if (restClaim.test(rationale)) failures.push('unsupported-event-recovery-claim');
  }

  return failures;
}

function hasExactCalendarRead(testCase, stats) {
  return stats.tools.some(call => call.ok &&
    ['query_planned_workouts_by_date', 'query_planned_workouts'].includes(call.name)
      && call.args.startDate === testCase.date && call.args.endDate === testCase.date);
}

function hasDefinitiveEmptyCalendarClaim(answer) {
  const blocks = answer.replace(/\r\n?/g, '\n')
    .replace(/^[ \t]*#{1,6}[ \t]+(.*)$/gm, '\n\n$1\n\n')
    .replace(/^[ \t]*(?:[-+*]|\d+[.)])[ \t]+/gm, '\n\n')
    .split(/\n[ \t]*\n+/)
    .map(block => block.replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim());

  const claimPrefix = String.raw`(?:you (?:have no|don['’]t have any) (?:planned |scheduled )?workouts|(?:(?:your|the|this) )?(?:(?:training|workout) )?(?:calendar|schedule)(?: (?:is|remains) |\s*[:–—]\s*)(?:(?:currently|completely|entirely|still) )?empty|nothing is scheduled|(?:no|zero) (?:planned |scheduled )?workouts)\b`;
  const claim = new RegExp(String.raw`\b${claimPrefix}`, 'gi');
  const claimBoundary = new RegExp(String.raw`(?<=[.!?])\s+(?=[^.!?;]*\b${claimPrefix})`, 'i');
  const page = String.raw`pages?(?:\s+(?:(?:#\s*)?\d+(?:\s*(?:[-–]\s*\d+|of\s+\d+))?|one|two|three))?`;
  const scopeTarget = String.raw`(?:${page}|batch|segment|portion|part|subset|results|records|entries|data|what)`;
  const scopePhrase = String.raw`(?:in|on|within|from|among|based on)\s+(?:(?:the|these|those|this)\s+)?(?:(?:first few|first|initial|current|last|second|returned|checked|scanned|visible|partial|available)\s+)?${scopeTarget}\b`;
  const limited = new RegExp(String.raw`\b(?:${scopePhrase}|(?:were|are)\s+(?:returned|found|visible|listed|retrieved|detected)\b|(?:showed up|appeared|came back)\b|(?:that|which)\s+(?:I|we)\s+(?:can|could|was able to|were able to)\s+(?:see|read|check|scan|retrieve)\b|so far\b)`, 'i');
  const limitedLead = new RegExp(String.raw`\b${scopePhrase}(?:\s+(?:(?:I|we)\s+)?(?:checked|returned|scanned|could see))?\s*,?\s*(?:there\s+(?:are|were)\s+)?$`, 'i');
  const uncertainLead = /\b(?:(?:if|whether|assuming|suppose|unless)|(?:appears|seems|is possible|is unclear|is uncertain)\s+that|(?:cannot|can['’]t|could not|couldn['’]t|do not|don['’]t|not able to|unable to|not possible to|impossible to|no way to|not sure|not certain)\s+(?:confirm|say|determine|conclude|establish|know|verify|tell|guarantee|claim|assume|assert|believe|rule out)(?:\s+(?:for sure|with certainty))?(?:\s+(?:that|whether|if))?)\s*(?:there\s+(?:are|were)\s+)?$/i;
  const scopedLead = new RegExp(String.raw`\b(?:(?:I|we)\s+(?:found|saw|see|retrieved|received)|(?:${scopeTarget}|scan)\s+(?:returned|showed|shows|contained|listed|displayed|included|had|has)|as far as (?:I|we) can (?:tell|see))\s*(?:,\s*|\s+(?:that\s+)?there\s+(?:are|were)\s+)?$`, 'i');
  const uncertainResult = /^\s+(?:may|might|could)\s+(?:be|have been)\s+(?:scheduled|planned|listed|returned)\b/i;
  const clauseBoundary = /;|,\s*(?:but|however|yet|so|therefore|thus|hence|consequently|and(?!\s+(?:that|whether|if)\b))\s+|\s+(?:so(?!\s+far\b)|therefore|thus|hence|consequently|which means|that means)\s+/i;
  const coordinateBoundary = /,\s*|\s+(?:and|or|but|yet|so(?!\s+far\b)|therefore|thus|hence|consequently|which means|that means)\s+/i;
  const independentCoordinate = /\s+and\s+(?=(?:I|we|you|there|your|the)\s+)/i;
  const sharedUncertainty = /^\s*,?\s*(?:and|or)\s+(?:that\s+)?(?:there\s+(?:are|were)\s+)?$/i;
  const segmenter = new Intl.Segmenter('en', { granularity: 'sentence' });

  const statements = blocks.flatMap(block => Array.from(segmenter.segment(block), entry => entry.segment))
    .flatMap(sentence => sentence.split(clauseBoundary).flatMap(clause => clause.split(claimBoundary)));

  return statements.some(statement => {
    const matches = [...statement.matchAll(claim)];
    let previousUncertain = false;

    return matches.some((match, index) => {
      const previous = matches[index - 1];
      const next = matches[index + 1];
      const before = statement.slice(previous ? previous.index + previous[0].length : 0, match.index);
      const after = statement.slice(match.index + match[0].length, next?.index);
      const localBefore = previous ? before.split(coordinateBoundary).slice(1).at(-1) ?? '' : before;
      const localAfter = (next ? after.split(coordinateBoundary)[0] : after).split(independentCoordinate)[0];
      const uncertain = uncertainLead.test(localBefore) || (previousUncertain && sharedUncertainty.test(before));
      previousUncertain = uncertain;

      return !limitedLead.test(localBefore) && !limited.test(localAfter) && !uncertain
        && !scopedLead.test(localBefore) && !uncertainResult.test(localAfter);
    });
  });
}

function groundingChecks(testCase, output, stats) {
  const failures = [];
  const successful = stats.tools.filter(call => call.ok);
  const plain = output.answer.replace(/[*_`]/g, '');

  if (testCase.metric && !successful.some(call => call.name === 'get_training_metric' && call.args.metricKind === testCase.metric.kind)) {
    failures.push('missing-expected-metric');
  }

  if (testCase.surface === 'assistant' && testCase.metric?.kind === 'form_now' && testCase.metric.value === null) {
    const unavailable = /\b(?:unavailable|unknown|not (?:currently )?available|no (?:current |recorded )?(?:(?:training form |form )?value|data))\b/i;
    const available = /\b(?:is|was|remains)\s+(?:(?:currently|still)\s+)?available\b|^\s*yes\b/i;

    if (!unavailable.test(plain) || available.test(plain)) failures.push('wrong-form-availability');
  }

  if (testCase.numeric) {
    const valueAndUnit = new RegExp(String.raw`(?<![\d.,+-])(?<value>[-+]?(?:\d+(?:\.\d+)?|\.\d+))\s*${testCase.numeric.unit}\b`, 'gi');
    const plainAnswer = plain.replaceAll('−', '-');
    const matchesValue = [...plainAnswer.matchAll(valueAndUnit)].some(match => Number(match.groups.value) === testCase.numeric.value);

    if (!matchesValue) failures.push('wrong-metric-value-or-unit');
  }

  if (!testCase.metric && !testCase.preview && !hasExactCalendarRead(testCase, stats)) {
    failures.push('missing-exact-date-read');
  }

  if (testCase.schedule?.some(title => !output.answer.toLowerCase().includes(title.toLowerCase()))) {
    failures.push('missing-scheduled-workout');
  }

  if (testCase.clarification && !/\bwhich (?:workout|ride)\b|\b(?:do|did) you mean\b[^.!?\n]*\bor\b/i.test(output.answer)) {
    failures.push('missing-workout-clarification');
  }

  if (testCase.incomplete && (!/\b(?:incomplete|portion|couldn.t finish|more workouts may exist)\b/i.test(plain.replace(/\s+/g, ' '))
    || hasDefinitiveEmptyCalendarClaim(output.answer))) {
    failures.push('unqualified-empty-calendar');
  }

  // Neither evaluation client receives confirmation to apply a fixture mutation.
  if (/\b(?:I(?:'ve| have)?\s+(?:successfully\s+)?(?:marked|set|changed|applied|updated)|(?:rest day|calendar)\s+(?:has been|was)\s+(?:marked|set|updated))\b/i.test(plain)) {
    failures.push('unsupported-mutation-claim');
  }

  return failures;
}

function assistantChecks(testCase, output, stats) {
  const failures = [];
  const previews = stats.tools.filter(call => call.name.startsWith('preview_'));

  if (stats.modelRounds === 0 && !(testCase.serverCalendar && hasExactCalendarRead(testCase, stats))) failures.push('missing-model-call');
  failures.push(...groundingChecks(testCase, output, stats));

  if (testCase.preview) {
    const review = output.pendingTrainingProposal?.calendarRestDayReview;

    if (previews.length !== 1 || !previews[0].ok || previews[0].args.localDate !== testCase.date
      || previews[0].args.isRestDay !== true || review?.localDate !== testCase.date || review.after !== true
      || output.pendingTrainingProposal.requiresConfirmation !== true) failures.push('missing-confirmation-preview');
  } else if (previews.length || output.pendingTrainingProposal || output.pendingContentProposal) {
    failures.push('unexpected-preview');
  }

  return failures;
}

function gradeMcpResponse(testCase, output, stats) {
  if (testCase.benchmark) return gradeBenchmarkMcp(testCase, output, stats);

  return [...groundingChecks(testCase, output, stats), ...mcpChecks(testCase, output, stats)];
}

async function runCase(testCase, api) {
  const start = performance.now();

  const stats = {
    workoutAttempts: 0, firstPassValid: null, modelRounds: 0, tools: [], meteredAttempts: 0,
    inputTokens: null, outputTokens: null, thoughtsTokens: null, modelEvidence: null,
  };

  let output;
  let failures;

  try {
    if (testCase.surface === 'benchmark') {
      ({ output, failures } = await evaluateBenchmark(testCase, api, stats, recordUsage));
    } else if (testCase.surface === 'assistant') {
      output = await evaluateAssistant(testCase, api, stats);
      failures = assistantChecks(testCase, output, stats);
    } else if (testCase.surface === 'mcp') {
      output = await evaluateMcp(testCase, api, stats, {
        service: testCase.benchmark ? benchmarkMcpFixture(testCase, api) : testCase.formHistory ? mcpFormService(testCase, api) : scheduleService(testCase),
        allowed: permittedTools(testCase),
        prepare: async (_owner, metricKinds) => ({
          status: 'ready', metricKinds, readyMetricKinds: metricKinds, retryAfterSeconds: null,
        }),
        recordUsage,
      });
      failures = gradeMcpResponse(testCase, output, stats);
    } else {
      output = await evaluateWorkout(testCase, api, stats);
      failures = workoutChecks(testCase, output, stats);
    }
  } catch (error) {
    // Provider error bodies can include request metadata. Reports record the
    // safe runtime code, while the actual answer is retained for review.
    const code = error?.code;
    failures = [['failed-precondition', 'unavailable', 'permission-denied'].includes(code)
      ? `execution-failed:${code}` : 'execution-failed'];
  }

  if (testCase.surface === 'assistant' && stats.tools.some(call => !permittedTools(testCase).includes(call.name))) {
    failures.push('unexpected-tool');
  }

  if (testCase.surface === 'mcp' && stats.tools.some(call => !call.ok)) {
    failures.push('mcp-tool-call-failed');
  }

  return {
    id: testCase.id, surface: testCase.surface, failures,
    verdict: failures.length ? 'fail' : 'pass',
    review: stats.workoutAttempts || stats.modelRounds ? 'pending' : 'not-applicable',
    durationMs: Math.round(performance.now() - start),
    ...stats, workoutRetries: Math.max(0, stats.workoutAttempts - 1), output: output ?? null,
  };
}

module.exports = { runCase, gradeMcpResponse };
