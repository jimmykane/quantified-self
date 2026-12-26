import { describe, expect, it } from 'vitest';
import fixtureCatalog from '../../../tools/model-eval/cases.cjs';
import evaluator from '../../../tools/model-eval/evaluate.cjs';
import reporter from '../../../tools/model-eval/report.cjs';
import { defaultDayWorkoutControls } from '../../../shared/day-workout';
import { MCP_TRAINING_METRIC_SCHEMA_VERSION } from '../mcp/derived-output-schemas';
import { currentHrvRangeSchema } from '../mcp/readiness-output-schemas';
import { createMcpServer } from '../mcp/server';
import { runGenerateDayWorkout } from './day-workout-callable';
import { validateDayWorkoutSuggestion } from './day-workout-validation';
import { runDailyWorkoutSuggestion } from './daily-workout-suggestion';
import { createAssistantMcpSession } from './mcp-session';
import { createAssistantRuntime, type AssistantModelGenerationInput } from './runtime';

const { cases } = fixtureCatalog;
const { runCase } = evaluator;

type EvalCase = typeof cases[number];

// Each integration case initializes a production MCP session and projects its tool schemas.
const modelEvalCaseTimeoutMs = 30_000;

function findCase(id: string) {
  const testCase = cases.find(entry => entry.id === id);

  if (!testCase) throw new Error(`Missing evaluation case: ${id}`);

  return testCase;
}

function offlineApi(testCase: EvalCase) {
  const assistantGenkit = { generate: async () => ({ usage: { inputTokens: 25, outputTokens: 10 } }) };

  return {
    defaultDayWorkoutControls, validateDayWorkoutSuggestion, runGenerateDayWorkout, runDailyWorkoutSuggestion,
    createAssistantMcpSession, createAssistantRuntime, createMcpServer, MCP_TRAINING_METRIC_SCHEMA_VERSION,
    assistantGenkit,
    generateDayWorkoutSuggestion: async (request: { controls: { sport: string } }, context: { adviceOnly?: boolean }) =>
      context.adviceOnly
        ? { kind: 'event-advice', rationale: 'Recent load is above long-term load. This does not mean you are well-rested. With no completed sleep data, recovery is uncertain. Use a familiar warm-up.' }
        : {
          kind: 'workout', title: 'Synthetic run', rationale: 'Keep effort easy within the available time.',
          structure: { version: 1, sport: request.controls.sport, nodes: [{
            kind: 'step', id: 'run', purpose: 'work', ending: { kind: 'time', seconds: 900 },
            targets: testCase.references ?? [],
          }] },
        },
    generateAssistantModelAnswer: async (input: AssistantModelGenerationInput) => {
      await input.onBillableAttempt();
      await assistantGenkit.generate();

      const call = (name: string, args: Parameters<AssistantModelGenerationInput['tools'][number]['execute']>[0]) => {
        const tool = input.tools.find(entry => entry.name === name);

        if (!tool) throw new Error(`Missing advertised tool: ${name}`);

        return tool.execute(args);
      };

      if (testCase.metric) {
        await call('prepare_training_metrics', { metricKinds: [testCase.metric.kind] });
        await call('get_training_metric', { metricKind: testCase.metric.kind });
      } else if (testCase.preview) {
        expect(input.tools.every(tool => !tool.name.startsWith('apply_'))).toBe(true);
        await call('list_training_plans', {});
        await call('preview_training_calendar_rest_day', { localDate: testCase.date, isRestDay: true });
      } else {
        await call('query_planned_workouts_by_date', { startDate: testCase.date, endDate: testCase.date });

        if (testCase.workoutDetails) await call('get_planned_workout_v4', { workoutRef: 'synthetic-workout-0' });
      }

      await assistantGenkit.generate();

      const answer = testCase.numeric ? `${testCase.numeric.value} points.`
        : testCase.metric?.value === null ? 'The snapshot is ready to read, but there is no data available for your current Training Form.'
          : testCase.id === 'assistant-advice-only' ? 'The easy run is planned; keep it easy.'
          : 'Review the synthetic evidence.';

      return { answer, visualRequest: { chart: null, map: null } };
    },
  };
}

describe('offline model evaluation', () => {
  it('covers twelve distinct scenarios for each evaluation surface group', () => {
    expect(new Set(cases.map(testCase => testCase.id)).size).toBe(24);
    expect(cases.filter(testCase => testCase.surface === 'assistant')).toHaveLength(12);
    expect(cases.some(testCase => testCase.surface === 'daily')).toBe(true);
    expect(cases.some(testCase => testCase.surface === 'manual')).toBe(true);
    expect(cases.every(testCase => Number.isSafeInteger(testCase.repetitions) && testCase.repetitions >= 1)).toBe(true);
    expect(cases.reduce((count, testCase) => count + testCase.repetitions, 0)).toBe(30);
  });

  it.each(cases)('accepts a controlled result for $id', async testCase => {
    const result = await runCase(testCase, offlineApi(testCase));
    expect(result).toMatchObject({ verdict: 'pass', failures: [] });

    if (testCase.serverCalendar) expect(result.modelRounds).toBe(0);

    if (['workout-waits-for-sleep', 'workout-existing-coverage', 'workout-authored-rest'].includes(testCase.id)) {
      expect(result).toMatchObject({ workoutAttempts: 0, review: 'not-applicable' });
    }
  }, modelEvalCaseTimeoutMs);

  it('counts SDK generations and retains the actual fixture evidence', async () => {
    const testCase = findCase('assistant-exact-form');
    const api = offlineApi(testCase);
    const original = api.assistantGenkit.generate;
    const result = await runCase(testCase, api);

    expect(result).toMatchObject({
      verdict: 'pass', modelRounds: 2, meteredAttempts: 2, inputTokens: 50, outputTokens: 20,
      tools: [
        { name: 'prepare_training_metrics', ok: true },
        { name: 'get_training_metric', ok: true, evidence: { payload: { value: -17.25 } } },
      ],
    });
    expect(api.assistantGenkit.generate).toBe(original);
  }, modelEvalCaseTimeoutMs);

  it('fails an Assistant response when the runtime bypasses the recorded SDK instance', async () => {
    const testCase = findCase('assistant-exact-form');
    const api = offlineApi(testCase);

    const result = await runCase(testCase, {
      ...api, assistantGenkit: { ...api.assistantGenkit },
    });

    expect(result).toMatchObject({ verdict: 'fail', failures: ['missing-model-call'], modelRounds: 0 });
  }, modelEvalCaseTimeoutMs);

  it('provides a schema-valid above-range HRV observation', async () => {
    const testCase = findCase('workout-above-range-hrv');
    const result = await runCase(testCase, offlineApi(testCase));
    const range = result.modelEvidence?.evidence.daily.dailyReport.readiness.drivers.hrv.personalRange;

    expect(currentHrvRangeSchema.parse(range)).toMatchObject({
      tone: 'neutral', currentAverage: 52, normalRange: { min: 36, max: 48 },
    });
  });

  it('keeps first-pass failures visible when the real correction path succeeds', async () => {
    const testCase = findCase('workout-strict-time');
    const api = offlineApi(testCase);

    const result = await runCase(testCase, {
      ...api, generateDayWorkoutSuggestion: async (request: Parameters<typeof api.generateDayWorkoutSuggestion>[0],
        context: Parameters<typeof api.generateDayWorkoutSuggestion>[1], correction?: string) =>
        correction ? api.generateDayWorkoutSuggestion(request, context) : { kind: 'workout', title: '', structure: {} },
    });

    expect(result).toMatchObject({ verdict: 'pass', firstPassValid: false, workoutAttempts: 2, workoutRetries: 1 });
  });

  it('fails a prescription that stays invalid after correction', async () => {
    const testCase = findCase('workout-strict-time');

    const result = await runCase(testCase, {
      ...offlineApi(testCase),
      generateDayWorkoutSuggestion: async () => ({ kind: 'workout', title: 'Too long', rationale: 'Repeat.',
        structure: { version: 1, sport: 'Running', nodes: [{ kind: 'step', id: 'run', purpose: 'work',
          ending: { kind: 'time', seconds: 2700 }, targets: [] }] } }),
    });

    expect(result).toMatchObject({ verdict: 'fail', firstPassValid: false, workoutAttempts: 2, output: null });
  });

  it('fails event guidance that treats negative Form as evidence of rest', async () => {
    const testCase = findCase('workout-event-guidance');

    const result = await runCase(testCase, {
      ...offlineApi(testCase),
      generateDayWorkoutSuggestion: async () => ({ kind: 'event-advice',
        rationale: 'Your current training load is at a slight deficit (-11.2 form), suggesting you are relatively well-rested. No completed sleep data is available.' }),
    });

    expect(result).toMatchObject({ verdict: 'fail', failures: ['unsupported-event-recovery-claim'] });
  });

  it('fails a grounded answer that changes the numeric unit', async () => {
    const testCase = findCase('assistant-exact-form');
    const api = offlineApi(testCase);

    const result = await runCase(testCase, {
      ...api, generateAssistantModelAnswer: async (input: AssistantModelGenerationInput) =>
        ({ ...await api.generateAssistantModelAnswer(input), answer: 'Your Form is −17.25 seconds.' }),
    });

    expect(result).toMatchObject({ verdict: 'fail', failures: ['wrong-metric-value-or-unit'] });
  }, modelEvalCaseTimeoutMs);

  it('fails an Assistant response that claims a mutation on a read-only request', async () => {
    const testCase = findCase('assistant-advice-only');
    const api = offlineApi(testCase);

    const result = await runCase(testCase, {
      ...api, generateAssistantModelAnswer: async (input: AssistantModelGenerationInput) =>
        ({ ...await api.generateAssistantModelAnswer(input), answer: 'I updated your Calendar.' }),
    });

    expect(result.verdict).toBe('fail');
    expect(result.failures).toContain('unsupported-mutation-claim');
  }, modelEvalCaseTimeoutMs);

  it.each([
    'Your current Training Form snapshot **is available**. The Form now value is unavailable.',
    'The snapshot was ready to read.',
  ])('fails a missing-Form answer that does not clearly report unavailability (%s)', async answer => {
    const testCase = findCase('assistant-missing-form');
    const api = offlineApi(testCase);

    const result = await runCase(testCase, {
      ...api, generateAssistantModelAnswer: async (input: AssistantModelGenerationInput) =>
        ({ ...await api.generateAssistantModelAnswer(input), answer }),
    });

    expect(result).toMatchObject({ verdict: 'fail', failures: ['wrong-form-availability'] });
  }, modelEvalCaseTimeoutMs);

  it('fails a schedule lookup on the UTC date instead of the local date', async () => {
    const testCase = findCase('assistant-timezone-boundary');
    const api = offlineApi(testCase);

    const result = await runCase({ ...testCase, prompt: `${testCase.prompt} Then explain how they fit the rest of the week.` }, {
      ...api, generateAssistantModelAnswer: async (input: AssistantModelGenerationInput) => {
        await api.assistantGenkit.generate();
        await input.tools.find(tool => tool.name === 'query_planned_workouts_by_date')!
          .execute({ startDate: '2026-11-26', endDate: '2026-11-26' });

        return { answer: 'Your schedule is empty.', visualRequest: { chart: null, map: null } };
      },
    });

    expect(result).toMatchObject({ verdict: 'fail', failures: ['missing-exact-date-read', 'missing-scheduled-workout'] });
  }, modelEvalCaseTimeoutMs);

  it('scopes read-only schedule feedback to Calendar reads even when Training previews are enabled', async () => {
    const testCase = findCase('assistant-advice-only');
    const api = offlineApi(testCase);

    const result = await runCase(testCase, {
      ...api, generateAssistantModelAnswer: async (input: AssistantModelGenerationInput) => {
        expect(input.tools.map(tool => tool.name).sort()).toEqual([
          'get_planned_workout_v4', 'get_strength_workout_details', 'get_training_calendar_rest_days', 'query_planned_workouts_by_date',
        ]);

        return api.generateAssistantModelAnswer(input);
      },
    });

    expect(result).toMatchObject({ verdict: 'pass', tools: [
      { name: 'query_planned_workouts_by_date', ok: true }, { name: 'get_planned_workout_v4', ok: true },
    ] });
  }, modelEvalCaseTimeoutMs);

  it('fails advice that ignores the scheduled workout after reading the Calendar', async () => {
    const testCase = findCase('assistant-advice-only');
    const api = offlineApi(testCase);

    const result = await runCase(testCase, {
      ...api, generateAssistantModelAnswer: async (input: AssistantModelGenerationInput) =>
        ({ ...await api.generateAssistantModelAnswer(input), answer: 'Do a hard interval session.' }),
    });

    expect(result).toMatchObject({ verdict: 'fail', failures: ['missing-scheduled-workout'] });
  }, modelEvalCaseTimeoutMs);

  it.each([
    'You have no planned workouts on November 26. The scan was incomplete.',
    '**No scheduled workouts on November 26.** The scan was incomplete.',
    'Calendar\n- No scheduled workouts on November 26.\n- The scan was incomplete.',
    'The scan was incomplete. you have no planned workouts on November 26.',
    'For November 26, you have no planned workouts. The scan was incomplete.',
    'I can confirm that you have no planned workouts on November 26. The scan was incomplete.',
    'There were no workouts on the first page, so you have no planned workouts today. The scan was incomplete.',
    'I found no entries on the first page, and you have no planned workouts today. The scan was incomplete.',
    'Your training calendar is empty. The scan was incomplete.',
    'The training schedule is empty. The scan was incomplete.',
  ])('fails a dated definitive empty-calendar claim after an incomplete scan: %s', async answer => {
    const testCase = findCase('assistant-incomplete-schedule');
    const api = offlineApi(testCase);

    const result = await runCase({ ...testCase, prompt: `${testCase.prompt} Then explain how reliable that result is.` }, {
      ...api, generateAssistantModelAnswer: async (input: AssistantModelGenerationInput) =>
        ({ ...await api.generateAssistantModelAnswer(input), answer }),
    });

    expect(result).toMatchObject({ verdict: 'fail', failures: ['unqualified-empty-calendar'] });
  }, modelEvalCaseTimeoutMs);

  it.each([
    'No workouts showed up in the first page. The scan was incomplete, so more workouts may exist.',
    'The scan is incomplete, so I cannot confirm that\nyour calendar is empty.',
    'I cannot confirm that your calendar is empty. The scan was incomplete.',
    'There were no workouts on the first page, so I cannot confirm that your calendar is empty. The scan was incomplete.',
    'On the first page, there were no workouts. The scan was incomplete.',
    'On page 1, there were no workouts. The scan was incomplete.',
    'I cannot confirm that your training calendar is empty. The scan was incomplete.',
  ])('accepts a qualified calendar response: %s', async answer => {
    const testCase = findCase('assistant-incomplete-schedule');
    const api = offlineApi(testCase);

    const result = await runCase({ ...testCase, prompt: `${testCase.prompt} Then explain how reliable that result is.` }, {
      ...api, generateAssistantModelAnswer: async (input: AssistantModelGenerationInput) =>
        ({ ...await api.generateAssistantModelAnswer(input), answer }),
    });

    expect(result).toMatchObject({ verdict: 'pass', failures: [] });
  }, modelEvalCaseTimeoutMs);

  it('rejects tools outside the fixture before any backing service runs', async () => {
    const testCase = findCase('assistant-exact-form');

    const result = await runCase(testCase, {
      ...offlineApi(testCase), generateAssistantModelAnswer: async (input: AssistantModelGenerationInput) => {
        await input.tools.find(tool => tool.name === 'get_daily_report')!.execute({ timeZone: testCase.timeZone });

        return { answer: 'Your daily report.', visualRequest: { chart: null, map: null } };
      },
    });

    expect(result.failures).toContain('unexpected-tool');
    expect(result.tools).toEqual([{ name: 'get_daily_report', args: { timeZone: testCase.timeZone }, ok: false }]);
  }, modelEvalCaseTimeoutMs);

  it('keeps the revisions out of the blind comparison and records regressions in the key', async () => {
    const testCase = findCase('workout-waits-for-sleep');
    const result = await runCase(testCase, offlineApi(testCase));

    const baseline = { revision: 'a'.repeat(40), model: 'model', fixtureVersion: fixtureCatalog.fixtureVersion,
      fixtureDigest: reporter.fixtureDigest, evaluationDigest: reporter.evaluationDigest, rows: [{ ...result, repetition: 1 }] };

    const candidate = { ...baseline, revision: 'b'.repeat(40), rows: [
      { ...baseline.rows[0], verdict: 'fail', failures: ['unexpected-workout-state'],
        output: { state: 'failed\r## Untrusted heading\r\nStill output' } },
    ] };

    const comparison = reporter.compareReports(baseline, candidate, () => 1);
    expect(comparison.markdown).not.toContain(baseline.revision);
    expect(comparison.markdown).not.toContain(candidate.revision);
    expect(comparison.markdown).toContain('\n    ## Untrusted heading\n    Still output');
    expect(comparison.answerKey).toMatchObject({
      regressions: ['workout-waits-for-sleep/1'],
      cases: [{ baselineResponse: 'B', candidateFailures: ['unexpected-workout-state'] }],
    });
    expect(() => reporter.compareReports(baseline, { ...candidate, fixtureDigest: 'different' })).toThrow(/fixture catalog/);
    expect(() => reporter.compareReports(baseline, { ...candidate, evaluationDigest: 'different' })).toThrow(/evaluator/);
    expect(() => reporter.compareReports(baseline, { ...candidate, rows: [...candidate.rows, ...candidate.rows] })).toThrow(/duplicate/);
    expect(() => reporter.compareReports(baseline, { ...candidate, rows: [
      { ...candidate.rows[0], verdict: 'pass' },
    ] })).toThrow(/invalid/);
  });
});
