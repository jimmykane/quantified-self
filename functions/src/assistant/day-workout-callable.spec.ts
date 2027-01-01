import { describe, expect, it, vi } from 'vitest';
import * as logger from 'firebase-functions/logger';
import { ActivityTypes } from '@sports-alliance/sports-lib';
import { GenkitError, genkit, type GenerateResponseData } from 'genkit';
import { ValidationError } from 'genkit/schema';
import { HttpsError } from 'firebase-functions/v2/https';
import { assistantGenkit } from './model';
import { defaultDayWorkoutControls, parseGenerateDayWorkoutRequest } from '../../../shared/day-workout';
import { DAY_WORKOUT_SYSTEM, generateDayWorkout, generateDayWorkoutSuggestion, runGenerateDayWorkout, type DayWorkoutDependencies } from './day-workout-callable';
import { runDailyWorkoutSuggestion } from './daily-workout-suggestion';
import { DayWorkoutSuggestionValidationError } from './day-workout-validation';
import type { AssistantQuotaReservation } from './quota';

vi.mock('../utils', () => ({ ALLOWED_CORS_ORIGINS: [], enforceAppCheck: (context: { app?: unknown }) => {
  if (!context.app) throw new Error('App Check required');
} }));

vi.mock('./model', () => ({ assistantGenkit: { generate: vi.fn() } }));

vi.mock('./mcp-session', () => ({ createAssistantMcpSession: vi.fn() }));

vi.mock('./daily-workout-suggestion', () => ({ runDailyWorkoutSuggestion: vi.fn() }));

vi.mock('./quota', () => ({ reserveAssistantQuotaForRequest: vi.fn(), finalizeAssistantQuotaReservation: vi.fn(), releaseAssistantQuotaReservation: vi.fn() }));

function dependencies(): DayWorkoutDependencies {
  return { now: () => new Date('2026-10-28T12:00:00Z'), legal: vi.fn().mockResolvedValue(undefined),
    store: { begin: vi.fn().mockResolvedValue({ token: 'lease' }), assertActive: vi.fn().mockResolvedValue(undefined), finish: vi.fn().mockResolvedValue(undefined) },
    reserve: vi.fn().mockResolvedValue({ reservationID: 'quota' } as AssistantQuotaReservation),
    finalize: vi.fn().mockResolvedValue({}), release: vi.fn().mockResolvedValue({}),
    context: vi.fn().mockResolvedValue({ evidence: {}, usedContext: [], missingContext: [], previousStrength: [], references: [] }),
    generate: vi.fn().mockResolvedValue({ kind: 'rest', rationale: 'Take a recovery day.' }),
  };
}

function mockSdkOutputs(...outputs: (string | Error)[]) {
  const ai = genkit({});
  let attempt = 0;

  const provider = vi.fn(async (): Promise<GenerateResponseData> => {
    const output = outputs[attempt++];

    if (output instanceof Error) throw output;

    return { usage: { inputTokens: 123, outputTokens: 17, thoughtsTokens: 9 }, finishReason: 'stop' as const, message: { role: 'model' as const, content: [{ text: output }] } };
  });

  const model = ai.defineModel({ name: 'test/day-workout-output-correction' }, provider);
  const generate = vi.mocked(assistantGenkit.generate).mockReset();
  generate.mockImplementation(options => ai.generate({ ...options as object, model }) as never);

  return { provider, generate };
}

const request = { requestId: 'day-workout:71f1e982-b718-4c5b-a3c7-c45eebdefc84', controls: { ...defaultDayWorkoutControls('2026-10-28', 'UTC'), durationMode: 'manual' as const, minutes: 30 } };
const auth = { auth: { uid: 'owner' }, app: {} };

describe('generateDayWorkout callable', () => {
  it.each(['UNAVAILABLE', 'RESOURCE_EXHAUSTED', 'DEADLINE_EXCEEDED'] as const)('recovers a transient %s inside one quota reservation and two model attempts', async status => {
    const { provider, generate } = mockSdkOutputs(new GenkitError({ status, message: 'PRIVATE_REPLY' }),
      JSON.stringify({ kind: 'rest', rationale: 'Take it easy.' }));

    const deps = dependencies(); deps.generate = generateDayWorkoutSuggestion;

    try {
      expect((await runGenerateDayWorkout(request, auth, deps)).kind).toBe('rest');
      expect(provider).toHaveBeenCalledTimes(2);
      expect(deps.reserve).toHaveBeenCalledOnce(); expect(deps.finalize).toHaveBeenCalledOnce();
      expect(logger.info).toHaveBeenCalledWith('[DayWorkout] Generation completed.', {
        outcome: 'completed', attempts: 2, durationMs: expect.any(Number),
      });
    } finally { generate.mockReset(); }
  });
  it.each(['transport-first', 'schema-first', 'two-outages'])('never exceeds two total attempts with %s', async order => {
    const outage = new GenkitError({ status: 'UNAVAILABLE', message: 'PRIVATE_REPLY' });
    const invalid = JSON.stringify({ kind: 'rest', rationale: 123 });
    const outputs = order === 'transport-first' ? [outage, invalid] : order === 'schema-first' ? [invalid, outage] : [outage, outage];
    const { provider, generate } = mockSdkOutputs(...outputs, JSON.stringify({ kind: 'rest', rationale: 'Unreachable' }));
    const deps = dependencies(); deps.generate = generateDayWorkoutSuggestion;

    try {
      await expect(runGenerateDayWorkout(request, auth, deps)).rejects.toThrow();
      expect(provider).toHaveBeenCalledTimes(2); expect(deps.reserve).toHaveBeenCalledOnce();
    } finally { generate.mockReset(); }
  });
  it.each([false, true])('rechecks the active request before spending the transport retry (revoked during backoff: %s)', async duringBackoff => {
    const { provider, generate } = mockSdkOutputs(new GenkitError({ status: 'UNAVAILABLE', message: 'PRIVATE_REPLY' }),
      JSON.stringify({ kind: 'rest', rationale: 'Unreachable' }));

    const deps = dependencies(); deps.generate = generateDayWorkoutSuggestion;
    provider.mockImplementationOnce(async () => {
      vi.mocked(deps.store.assertActive).mockRejectedValue(new HttpsError('aborted', 'Request changed'));

      if (duringBackoff) vi.mocked(deps.store.assertActive).mockResolvedValueOnce(undefined);
      throw new GenkitError({ status: 'UNAVAILABLE', message: 'PRIVATE_REPLY' });
    });

    try {
      await expect(runGenerateDayWorkout(request, auth, deps)).rejects.toThrow();
      expect(provider).toHaveBeenCalledOnce();
    } finally { generate.mockReset(); }
  });
  it('corrects an effort-only workout when Heart rate is selected and a reference is available', async () => {
    const reference = { kind: 'heart-rate', mode: 'relative', minimumPercent: 60, maximumPercent: 80,
      reference: { kind: 'threshold-heart-rate', bpm: 170 } } as const;

    const step = { kind: 'step', id: 'work', purpose: 'work', ending: { kind: 'time', seconds: 600 } };

    const reply = (targets: unknown[]) => JSON.stringify({ kind: 'workout', title: 'Easy run', rationale: 'Keep it easy.',
      structure: { version: 1, sport: request.controls.sport, nodes: [{ ...step, targets }] } });

    const { provider, generate } = mockSdkOutputs(reply([]), reply([reference]));
    const deps = dependencies(); deps.generate = generateDayWorkoutSuggestion;
    const evidence = await deps.context('owner', request, new Date());
    vi.mocked(deps.context).mockResolvedValue({ ...evidence, references: [reference] });

    try {
      const result = await runGenerateDayWorkout({ ...request, controls: { ...request.controls, target: 'heart-rate' } }, auth, deps);
      expect(result.draft?.structure.nodes).toEqual([{ ...step, targets: [reference] }]);
      expect(JSON.parse((generate.mock.calls[1][0] as { prompt: string }).prompt).correction).toContain('Include a heart-rate target');
      expect(provider).toHaveBeenCalledTimes(2);
      expect(deps.reserve).toHaveBeenCalledOnce();
    } finally { generate.mockReset(); }
  });
  it.each(['override', 'shared', 'imported'] as const)('returns the original %s snapshot and replays it without rereading changed settings', async origin => {
    const deps = dependencies();

    const powerReference = origin === 'imported' ? { kind: 'imported-ftp' as const, sport: request.controls.sport, family: 'running' as const,
      source: 'Imported device', lastSeenAtMs: Date.parse('2026-10-25T12:00Z'), reference: { kind: 'functional-threshold-power' as const, watts: 205 } }
      : origin === 'shared' ? { kind: 'training-ftp' as const, sport: request.controls.sport, family: 'running' as const,
      revision: 3, effectiveAtMs: Date.parse('2026-10-25T12:00Z'), reference: { kind: 'functional-threshold-power' as const, watts: 280 } }
      : { sport: request.controls.sport, provider: 'suunto' as const, source: 'Watch power',
        reference: { kind: 'critical-power' as const, watts: 250 }, referenceDate: '2026-10-25', zoneUpperBoundsWatts: [150, 200] };

    vi.mocked(deps.context).mockResolvedValue({ evidence: {}, usedContext: [], missingContext: [], previousStrength: [],
      powerReference, references: [{ kind: 'power', mode: 'relative', minimumPercent: 100, maximumPercent: 100, reference: powerReference.reference }] });
    vi.mocked(deps.generate).mockResolvedValue({ kind: 'workout', title: 'Power run', rationale: 'Use the confirmed reference.',
      structure: { version: 1, sport: request.controls.sport, nodes: [{ kind: 'step', id: 'work', purpose: 'work',
        ending: { kind: 'time', seconds: 600 }, targets: [{ kind: 'power', mode: 'relative', minimumPercent: 60, maximumPercent: 80, reference: powerReference.reference }] }] } });
    const result = await runGenerateDayWorkout(request, auth, deps);
    expect(result.powerReference).toEqual(powerReference);
    expect(JSON.stringify(result.draft)).not.toContain('suunto');
    vi.mocked(deps.store.begin).mockResolvedValueOnce({ response: structuredClone(result) });
    vi.mocked(deps.context).mockRejectedValue(Error('Settings changed'));
    expect(await runGenerateDayWorkout(request, auth, deps)).toEqual(result);
    expect(deps.context).toHaveBeenCalledOnce(); expect(deps.generate).toHaveBeenCalledOnce();
  });

  it.each(['effort-only', 'heart-rate'] as const)('does not attribute an unused power source to an %s generated workout', async preference => {
    const deps = dependencies();

    const powerReference = { sport: request.controls.sport, provider: 'suunto' as const, source: 'Watch power',
      reference: { kind: 'critical-power' as const, watts: 250 }, referenceDate: '2026-10-25', zoneUpperBoundsWatts: [] };

    const heartRate = { kind: 'heart-rate', mode: 'relative', minimumPercent: 60, maximumPercent: 80, reference: { kind: 'max-heart-rate', bpm: 180 } } as const;
    vi.mocked(deps.context).mockResolvedValue({ evidence: {}, usedContext: [], missingContext: [], previousStrength: [], powerReference, references: [heartRate] });
    vi.mocked(deps.generate).mockResolvedValue({ kind: 'workout', title: 'Easy effort', rationale: 'Keep it easy.', structure: { version: 1,
      sport: request.controls.sport, nodes: [{ kind: 'step', id: 'work', purpose: 'work', ending: { kind: 'time', seconds: 600 }, targets: preference === 'heart-rate' ? [heartRate] : [] }] } });
    const result = await runGenerateDayWorkout(request, auth, deps);
    expect(result.kind).toBe('workout'); expect(result).not.toHaveProperty('powerReference');
  });

  it('accepts only bounded replacement identity and revision with Training context', () => {
    expect(parseGenerateDayWorkoutRequest({ ...request, replaceWorkout: { id: 'workout', revision: 2 } }, new Date('2026-10-28T12:00Z')))
      .toMatchObject({ replaceWorkout: { id: 'workout', revision: 2 } });

    for (const replaceWorkout of [{ id: '../other', revision: 2 }, { id: 'workout', revision: 0 }, { id: 'workout', revision: 2, uid: 'other' }]) {
      expect(() => parseGenerateDayWorkoutRequest({ ...request, replaceWorkout }, new Date('2026-10-28T12:00Z'))).toThrow();
    }

    expect(() => parseGenerateDayWorkoutRequest({ ...request, controls: { ...request.controls, trainingContext: false },
      replaceWorkout: { id: 'workout', revision: 2 } }, new Date('2026-10-28T12:00Z'))).toThrow();
    expect(DAY_WORKOUT_SYSTEM).toContain('unless evidence.replacement');
  });
  it('dispatches the first-party daily-suggestion mode through the existing callable', async () => {
    const input = { mode: 'daily-suggestion', action: 'status' };
    const status = { localDate: '2026-10-28', state: 'waiting' as const };
    vi.mocked(runDailyWorkoutSuggestion).mockResolvedValueOnce(status);
    const callableRequest = { data: input, ...auth };
    expect(await generateDayWorkout.run(callableRequest as Parameters<typeof generateDayWorkout.run>[0])).toEqual(status);
    expect(runDailyWorkoutSuggestion).toHaveBeenCalledExactlyOnceWith(input, callableRequest);
  });
  it('meters the real provider response before Genkit rejects malformed JSON', async () => {
    const evidence = await dependencies().context('owner', request, new Date());
    mockSdkOutputs('{"kind":'); const usage = vi.fn();
    await expect(generateDayWorkoutSuggestion(request, evidence, undefined, usage)).rejects.toBeInstanceOf(DayWorkoutSuggestionValidationError);
    expect(usage).toHaveBeenCalledWith({ available: true, inputTokens: 123, outputTokens: 17, thoughtsTokens: 9 });
  });
  it('keeps telemetry failures separate from successful model output', async () => {
    const evidence = await dependencies().context('owner', request, new Date());
    const { provider } = mockSdkOutputs(JSON.stringify({ kind: 'rest', rationale: 'Take it easy.' }));
    await expect(generateDayWorkoutSuggestion(request, evidence, undefined, () => { throw new SyntaxError('Telemetry failed'); }))
      .resolves.toEqual({ kind: 'rest', rationale: 'Take it easy.' });
    expect(provider).toHaveBeenCalledOnce();
  });
  it('flags invalid token metadata as unknown instead of measuring a zero-cost attempt', async () => {
    const evidence = await dependencies().context('owner', request, new Date());
    const { provider } = mockSdkOutputs('unused'); const usage = vi.fn();
    provider.mockResolvedValueOnce({ finishReason: 'stop', usage: { inputTokens: 100, outputTokens: -1, thoughtsTokens: 9 },
      message: { role: 'model', content: [{ text: JSON.stringify({ kind: 'rest', rationale: 'Take it easy.' }) }] } });
    await generateDayWorkoutSuggestion(request, evidence, undefined, usage);
    expect(usage).toHaveBeenCalledWith({ available: false, inputTokens: 100, outputTokens: 0, thoughtsTokens: 9 });
  });
  it.each(['plan', 'calendar'] as const)('honors an authored %s rest day without a model request or quota charge and replays it', async source => {
    const deps = dependencies();
    vi.mocked(deps.context).mockResolvedValue({ evidence: {}, usedContext: ['Authored rest day'], missingContext: [],
      previousStrength: [], references: [], plannedRestDay: { localDate: request.controls.localDate, planName: 'Autumn', source } });
    const response = await runGenerateDayWorkout({ ...request, controls: { ...request.controls, trainingContext: true } }, auth, deps);
    expect(response.kind).toBe('rest');
    expect(response.rationale).toContain(source === 'calendar' ? 'calendar rest day' : 'planned rest day in Autumn');
    expect(deps.generate).not.toHaveBeenCalled();
    expect(deps.finalize).not.toHaveBeenCalled();
    expect(deps.release).toHaveBeenCalledTimes(1);
    vi.mocked(deps.store.begin).mockResolvedValue({ response });
    await expect(runGenerateDayWorkout(request, auth, deps)).resolves.toEqual(response);
    expect(deps.context).toHaveBeenCalledTimes(1);
  });
  it.each([ActivityTypes.Running, ActivityTypes.StrengthTraining])('constrains model output to the %s prescription schema', async sport => {
    vi.mocked(assistantGenkit.generate, { partial: true }).mockResolvedValueOnce({ output: { kind: 'rest', rationale: 'Rest.' } });
    const evidence = await dependencies().context('owner', request, new Date());
    await expect(generateDayWorkoutSuggestion({ ...request, controls: { ...request.controls, sport } }, evidence))
      .resolves.toEqual({ kind: 'rest', rationale: 'Rest.' });

    const input = vi.mocked(assistantGenkit.generate).mock.calls.at(-1)![0] as {
      output: { jsonSchema: { anyOf: { properties: Record<string, unknown>; additionalProperties: boolean }[] } };
    };

    const alternatives = input.output.jsonSchema.anyOf;
    expect(Object.keys(alternatives[0].properties)).toEqual(['kind', 'rationale']);
    expect(Object.keys(alternatives[1].properties)).toEqual(sport === ActivityTypes.Running
      ? ['kind', 'title', 'rationale', 'structure'] : ['kind', 'title', 'rationale', 'strength', 'estimatedMinutes']);
    expect(alternatives.every(value => value.additionalProperties === false)).toBe(true);
    expect(JSON.stringify(input.output.jsonSchema)).not.toContain('"const":');
    expect(JSON.stringify(input.output.jsonSchema)).toContain('"enum":["workout"]');
    expect(JSON.stringify(input.output.jsonSchema)).toContain('"enum":[1]');
    expect(JSON.stringify(input.output.jsonSchema)).not.toMatch(/"maxItems":[1-9]/);
    expect(JSON.stringify(input.output.jsonSchema)).not.toContain('"pattern":');

    if (sport === ActivityTypes.Running) {
      expect(JSON.stringify(input.output.jsonSchema)).not.toContain('"repetitions"');
      expect(JSON.stringify(input.output.jsonSchema)).not.toContain('"kilojoules"');
    } else {
      expect(JSON.stringify(input.output.jsonSchema)).toContain('"repetitions"');
    }
  });
  it.each([
    { kind: 'repetitions', repetitions: 10 },
    { kind: 'kilojoules', kilojoules: 50 },
  ])('rejects unsupported endurance ending $kind in the real Genkit schema, including repeats', async ending => {
    const evidence = await dependencies().context('owner', request, new Date());
    const step = { kind: 'step', id: 'work', purpose: 'work', ending, targets: [] };

    for (const node of [step, { kind: 'repeat', id: 'repeat', count: 2, steps: [step] }]) {
      const { provider, generate } = mockSdkOutputs(JSON.stringify({ kind: 'workout', title: 'Easy run', rationale: 'Keep it easy.',
        structure: { version: 1, sport: request.controls.sport, nodes: [node] } }));

      try {
        await expect(generateDayWorkoutSuggestion(request, evidence)).rejects.toBeInstanceOf(DayWorkoutSuggestionValidationError);
        expect(provider).toHaveBeenCalledOnce();
      } finally { generate.mockReset(); }
    }
  });
  it.each([
    { kind: 'time', seconds: 300 },
    { kind: 'distance', meters: 100 },
    { kind: 'manual' },
  ])('preserves supported endurance ending $kind, pool length and repeats through real Genkit and validation', async ending => {
    const step = { kind: 'step', id: 'work', purpose: 'work', ending, targets: [] };

    const reply = { kind: 'workout', title: 'Easy swim', rationale: 'Keep it easy.', structure: {
      version: 1, sport: ActivityTypes.Swimming, poolLength: { meters: 25, presentation: 'meters' },
      nodes: [step, { kind: 'repeat', id: 'repeat', count: 2, steps: [{ ...step, id: 'repeated-work' }] }],
    } };

    const { provider, generate } = mockSdkOutputs(JSON.stringify(reply));
    const deps = dependencies(); deps.generate = generateDayWorkoutSuggestion;

    try {
      const response = await runGenerateDayWorkout({ ...request, controls: { ...request.controls, sport: ActivityTypes.Swimming } }, auth, deps);
      expect(response.draft?.structure).toEqual(reply.structure);
      expect(provider).toHaveBeenCalledOnce();
      expect(deps.finalize).toHaveBeenCalledOnce();
    } finally { generate.mockReset(); }
  });
  it.each([
    { durationMode: 'manual', seconds: 0, repeated: false },
    { durationMode: 'manual', seconds: -1, repeated: true },
    { durationMode: 'auto', seconds: 0, repeated: true },
    { durationMode: 'auto', seconds: 0.5, repeated: false },
  ] as const)('rejects $seconds seconds in $durationMode mode (repeat: $repeated) before saving a prescription', async ({ durationMode, seconds, repeated }) => {
    const step = { kind: 'step', id: 'work', purpose: 'work', ending: { kind: 'time', seconds: 300 }, targets: [] };
    const invalidStep = { ...step, ending: { ...step.ending, seconds } };

    const reply = (work: typeof step) => JSON.stringify({ kind: 'workout', title: 'Easy run', rationale: 'Keep it easy.', structure: {
      version: 1, sport: request.controls.sport, nodes: [repeated ? { kind: 'repeat', id: 'repeat', count: 2, steps: [work] } : work],
    } });

    const controls = durationMode === 'auto'
      ? defaultDayWorkoutControls(request.controls.localDate, request.controls.timeZone, request.controls.sport)
      : request.controls;

    const { provider, generate } = mockSdkOutputs(reply(invalidStep), reply(step));
    const deps = dependencies(); deps.generate = generateDayWorkoutSuggestion;

    try {
      const response = await runGenerateDayWorkout({ ...request, controls }, auth, deps);
      expect(response.draft?.structure).toEqual(JSON.parse(reply(step)).structure);
      const correction = JSON.parse((generate.mock.calls[1][0] as { prompt: string }).prompt).correction;
      expect(correction).toContain('Invalid prescription schema.');
      expect(correction).toContain(repeated ? '$.structure.nodes[].steps[].ending.seconds' : '$.structure.nodes[].ending.seconds');
      expect(provider).toHaveBeenCalledTimes(2);
      expect(deps.reserve).toHaveBeenCalledOnce();
      expect(deps.finalize).toHaveBeenCalledOnce();
    } finally { generate.mockReset(); }
  });

  it('corrects an endurance ending rejected by the decoder without a second quota charge', async () => {
    vi.mocked(logger.info).mockClear();
    vi.mocked(logger.warn).mockClear();

    const reply = { kind: 'workout', title: 'Easy run', rationale: 'Keep it easy.', structure: { version: 1,
      sport: request.controls.sport, nodes: [{ kind: 'step', id: 'work', purpose: 'work', ending: { kind: 'time', seconds: 600 }, targets: [] }] } };

    const invalid = structuredClone(reply);
    Object.assign(invalid.structure.nodes[0], { ending: { kind: 'repetitions', repetitions: 10 } });
    const { provider, generate } = mockSdkOutputs(JSON.stringify(invalid), JSON.stringify(reply));
    const deps = dependencies(); deps.generate = generateDayWorkoutSuggestion;

    try {
      const response = await runGenerateDayWorkout(request, auth, deps);
      expect(response.draft?.structure).toEqual(reply.structure);
      expect(JSON.parse((generate.mock.calls[1][0] as { prompt: string }).prompt).correction).toContain('Invalid prescription schema.');
      const correction = JSON.parse((generate.mock.calls[1][0] as { prompt: string }).prompt).correction;
      expect(correction).toContain('$.structure.nodes[].ending');
      expect(correction).not.toContain('Easy run'); expect(correction).not.toContain('Keep it easy.');
      expect(provider).toHaveBeenCalledTimes(2);
      expect(deps.reserve).toHaveBeenCalledOnce();
      expect(deps.finalize).toHaveBeenCalledOnce();
      expect(logger.warn).toHaveBeenCalledWith('[DayWorkout] Invalid model prescription.', expect.objectContaining({
        issueCodes: expect.arrayContaining(['unknown_field']),
      }));
      expect(logger.info).toHaveBeenCalledWith('[DayWorkout] Generation completed.', {
        outcome: 'completed_after_correction', attempts: 2, durationMs: expect.any(Number),
      });
    } finally { generate.mockReset(); }
  });

  it.each(['auto', 'heart-rate', 'power', 'speed', 'none'] as const)('constrains target formats, exact references and repeated steps for %s', async target => {
    const evidence = await dependencies().context('owner', request, new Date());

    const heartRate = { kind: 'heart-rate', mode: 'relative', minimumPercent: 60, maximumPercent: 80,
      reference: { kind: 'max-heart-rate', bpm: 180 } } as const;

    const power = { kind: 'power', mode: 'relative', minimumPercent: 60, maximumPercent: 80,
      reference: { kind: 'functional-threshold-power', watts: 250 } } as const;

    const speed = { kind: 'speed', mode: 'relative', presentation: 'pace', minimumPercent: 60, maximumPercent: 80,
      reference: { kind: 'threshold-speed', metersPerSecond: 3.5 } } as const;

    const cadence = { kind: 'cadence', mode: 'relative', minimumPercent: 60, maximumPercent: 80,
      reference: { kind: 'preferred-cadence', rpm: 90 } } as const;

    evidence.references = [heartRate, power, speed, cadence];

    const step = { kind: 'step', id: 'work', purpose: 'work', ending: { kind: 'time', seconds: 300 },
      targets: target === 'none' ? [] : target === 'power' ? [power] : target === 'speed' ? [speed]
        : target === 'auto' ? [heartRate, cadence] : [heartRate] };

    const reply = { kind: 'workout', title: 'Easy run', rationale: 'Keep it easy.', structure: { version: 1,
      sport: request.controls.sport, nodes: [step, { kind: 'repeat', id: 'repeat', count: 2, steps: [{ ...step, id: 'repeated' }] }] } };

    const { generate } = mockSdkOutputs(JSON.stringify(reply));

    try {
      await expect(generateDayWorkoutSuggestion({ ...request, controls: { ...request.controls, target } }, evidence))
        .resolves.toEqual(reply);
      const schema = JSON.stringify((generate.mock.calls[0][0] as { output: { jsonSchema: object } }).output.jsonSchema);
      expect(schema).not.toContain('"const":');
      expect(schema).not.toContain('"absolute"');

      if (target === 'none') expect(schema).toContain('"maxItems":0');
      else {
        expect(schema.includes('"enum":[180]')).toBe(target === 'auto' || target === 'heart-rate');
        expect(schema.includes('"enum":[250]')).toBe(target === 'auto' || target === 'power');
        expect(schema.includes('"enum":[3.5]')).toBe(target === 'auto' || target === 'speed');
        expect(schema.includes('"enum":[90]')).toBe(target === 'auto');
      }
    } finally { generate.mockReset(); }
  });

  it.each(['unavailable', 'disabled', 'absolute', 'changed-reference', 'wrong-kind'] as const)('rejects %s targets in the real decoder for standalone and repeated steps', async scenario => {
    const evidence = await dependencies().context('owner', request, new Date());

    const reference = { kind: 'heart-rate', mode: 'relative', minimumPercent: 60, maximumPercent: 80,
      reference: { kind: 'max-heart-rate', bpm: 180 } } as const;

    const power = { kind: 'power', mode: 'relative', minimumPercent: 60, maximumPercent: 80,
      reference: { kind: 'functional-threshold-power', watts: 250 } } as const;

    evidence.references = scenario === 'unavailable' ? [] : [reference, power];

    const target = scenario === 'absolute' ? { kind: 'heart-rate', mode: 'absolute', minimumBpm: 100, maximumBpm: 120 }
      : scenario === 'changed-reference' ? { ...reference, reference: { kind: 'max-heart-rate', bpm: 190 } }
        : scenario === 'wrong-kind' ? power : reference;

    const step = { kind: 'step', id: 'work', purpose: 'work', ending: { kind: 'time', seconds: 300 }, targets: [target] };

    for (const node of [step, { kind: 'repeat', id: 'repeat', count: 2, steps: [step] }]) {
      const reply = { kind: 'workout', title: 'Easy run', rationale: 'Keep it easy.', structure: {
        version: 1, sport: request.controls.sport, nodes: [node] } };

      const { generate } = mockSdkOutputs(JSON.stringify(reply));

      try {
        await expect(generateDayWorkoutSuggestion({ ...request, controls: { ...request.controls, target: scenario === 'disabled' ? 'none' : 'heart-rate' } }, evidence))
          .rejects.toBeInstanceOf(DayWorkoutSuggestionValidationError);
      } finally { generate.mockReset(); }
    }
  });

  it('logs completed generation only after persistence and without private data', async () => {
    const deps = dependencies();
    const info = vi.mocked(logger.info); info.mockClear();
    vi.mocked(deps.generate).mockResolvedValue({ kind: 'rest', rationale: 'PRIVATE_RATIONALE' });
    vi.mocked(deps.store.finish).mockImplementation(async () => {
      expect(info).not.toHaveBeenCalledWith('[DayWorkout] Generation completed.', expect.anything());
    });
    await runGenerateDayWorkout(request, auth, deps);
    expect(info).toHaveBeenCalledWith('[DayWorkout] Generation completed.', {
      outcome: 'completed', attempts: 1, durationMs: expect.any(Number),
    });
    expect(JSON.stringify(info.mock.calls)).not.toContain('PRIVATE_RATIONALE');
    expect(JSON.stringify(info.mock.calls)).not.toContain(request.requestId);
  });

  it('does not log success when saving the result fails', async () => {
    const deps = dependencies(); vi.mocked(logger.info).mockClear();
    vi.mocked(deps.store.finish).mockRejectedValue(new Error('Save failed'));
    await expect(runGenerateDayWorkout(request, auth, deps)).rejects.toThrow();
    expect(logger.info).not.toHaveBeenCalledWith('[DayWorkout] Generation completed.', expect.anything());
  });

  it('keeps a saved generation successful if completion logging fails', async () => {
    const deps = dependencies();
    const info = vi.spyOn(logger, 'info').mockImplementation(() => { throw new Error('Telemetry failed'); });

    try {
      await expect(runGenerateDayWorkout(request, auth, deps)).resolves.toMatchObject({ kind: 'rest' });
      expect(deps.store.finish).toHaveBeenCalledOnce();
      expect(deps.generate).toHaveBeenCalledOnce();
    } finally { info.mockRestore(); }
  });
  it.each([false, true])('passes neutral HRV guidance to the actual model request (event advice=%s)', async adviceOnly => {
    vi.mocked(assistantGenkit.generate, { partial: true }).mockResolvedValueOnce({ output: { kind: 'rest', rationale: 'Rest.' } });
    const context = await dependencies().context('owner', request, new Date());
    await generateDayWorkoutSuggestion(request, { ...context, adviceOnly });
    const options = vi.mocked(assistantGenkit.generate).mock.calls.at(-1)![0] as { system: string };
    expect(options.system).toContain('Above-range HRV is informational');
    expect(options.system).toContain('Do not reduce workout intensity or recommend rest solely because HRV is higher');
  });
  it('distinguishes load metrics from current recovery in the event advice request', async () => {
    const { generate } = mockSdkOutputs(JSON.stringify({ kind: 'event-advice', rationale: 'Follow your practiced routine.' }));
    const context = await dependencies().context('owner', request, new Date());

    try {
      await generateDayWorkoutSuggestion(request, { ...context, adviceOnly: true });

      for (const instruction of ['Negative Form means recent load is higher than longer-term load',
        'even a falling ramp can coincide with negative Form',
        'A load-only snapshot cannot establish whether the athlete is rested or fatigued',
        'say that current recovery is uncertain']) {
        expect(generate).toHaveBeenCalledWith(expect.objectContaining({ system: expect.stringContaining(instruction) }));
      }
    } finally { generate.mockReset(); }
  });
  it('instructs generation to use automatic recovery evidence without treating missing or future signals as known', () => {
    for (const signal of ['freshness (Form)', 'ramp rate', 'sleep duration/quality', 'HRV personalRange',
      'overnightHeartRate', 'readiness score/confidence', 'activities already completed today']) {
      expect(DAY_WORKOUT_SYSTEM).toContain(signal);
    }

    expect(DAY_WORKOUT_SYSTEM).toContain('even when optional Training-plan or Timeline context is off');
    expect(DAY_WORKOUT_SYSTEM).toContain('never assume higher is always better');
    expect(DAY_WORKOUT_SYSTEM).toContain('Above-range HRV is informational');
    expect(DAY_WORKOUT_SYSTEM).toContain('Do not reduce workout intensity or recommend rest solely because HRV is higher');
    expect(DAY_WORKOUT_SYSTEM).toContain('explicitly describe it as informational in a separate sentence');
    expect(DAY_WORKOUT_SYSTEM).toContain('leave the actual duration and any typical-session figures to the server');
    expect(DAY_WORKOUT_SYSTEM).toContain('The seven-day ramp is the change in chronic training load (CTL) over a week');
    expect(DAY_WORKOUT_SYSTEM).toContain('A negative ramp alone is not evidence of recent fatigue and must never justify a recovery workout or rest');
    expect(DAY_WORKOUT_SYSTEM).toContain('If evidence.daily.recentLoad is present');
    expect(DAY_WORKOUT_SYSTEM).toContain('time budget, not a requirement to fill it');
    expect(DAY_WORKOUT_SYSTEM).toContain('conditional on rechecking recovery');
    expect(DAY_WORKOUT_SYSTEM).toContain('do not claim an unavailable signal');
  });
  it('advertises only supported native-zone generation fields without widening the ordinary decoder', async () => {
    const evidence = await dependencies().context('owner', request, new Date());

    for (const target of ['garmin-power-zone', 'auto'] as const) {
      vi.mocked(assistantGenkit.generate).mockReset().mockResolvedValueOnce({ output: { kind: 'rest', rationale: 'Rest.' } } as never);
      await generateDayWorkoutSuggestion({ ...request, controls: { ...request.controls, target } }, evidence);
      const options = vi.mocked(assistantGenkit.generate).mock.calls.at(-1)![0] as { output: { jsonSchema: object } };
      const schema = JSON.stringify(options.output.jsonSchema);
      expect(schema).not.toContain('"const":');

      if (target === 'garmin-power-zone') {
        expect(schema).toContain('garmin-zone');

        for (const forbidden of ['minimumWatts', 'minimumPercent', 'reference', 'allowEarlyLap', 'kilojoules', 'repetitions', 'poolLength']) {
          expect(schema).not.toContain(`"${forbidden}"`);
        }
      } else {
        expect(schema).not.toContain('garmin-zone');
        expect(schema).toContain('minimumPercent');
      }
    }
  });
  it.each([undefined, 3, 10, 30] as const)('corrects a native-zone reply and replays the selected averaging (%s) without another charge', async seconds => {
    const reply = { kind: 'workout', title: 'Garmin zone run', rationale: 'Use your Garmin sport zones.',
      structure: { version: 1, sport: ActivityTypes.Running, nodes: [{ kind: 'repeat', id: 'set', count: 2,
        steps: [{ kind: 'step', id: 'work', purpose: 'work', ending: { kind: 'time', seconds: 300 },
          targets: [{ kind: 'power', mode: 'garmin-zone', zone: 2 }] }] }] } };

    const invalid = structuredClone(reply); invalid.structure.nodes[0].steps[0].targets[0].zone = 8;
    const { provider, generate } = mockSdkOutputs(JSON.stringify(invalid), JSON.stringify(reply));
    const deps = dependencies(); deps.generate = generateDayWorkoutSuggestion;
    const generationRequest = { ...request, controls: { ...request.controls, target: 'garmin-power-zone' as const, ...(seconds === undefined ? {} : { garminPowerAveragingSeconds: seconds }) } };

    try {
      const response = await runGenerateDayWorkout(generationRequest, auth, deps);
      const correction = JSON.parse((generate.mock.calls[1][0] as { prompt: string }).prompt).correction;
      expect(correction).not.toContain('omit targets without available references');
      expect(correction).toContain('one primary Garmin power zone from 1 to 7');
      expect(correction).toContain('no athlete reference');
      const expected = structuredClone(reply.structure);

      if (seconds !== undefined) Object.assign(expected.nodes[0].steps[0].targets[0], { garminPowerAveragingSeconds: seconds });
      expect(response.draft?.structure).toEqual(expected);
      expect(response).not.toHaveProperty('powerReference');
      expect(provider).toHaveBeenCalledTimes(2);
      expect(deps.finalize).toHaveBeenCalledOnce();
      expect(deps.release).not.toHaveBeenCalled();
      vi.mocked(deps.store.begin).mockResolvedValue({ response });
      await expect(runGenerateDayWorkout(generationRequest, auth, deps)).resolves.toEqual(response);
      expect(provider).toHaveBeenCalledTimes(2);
    } finally { generate.mockReset(); }
  });
  it('checks authentication, App Check and legal acceptance before any context/model call', async () => {
    const deps = dependencies();
    await expect(runGenerateDayWorkout(request, {}, deps)).rejects.toThrow(/Sign in/);
    await expect(runGenerateDayWorkout(request, { auth: auth.auth }, deps)).rejects.toThrow(/App Check/);
    vi.mocked(deps.legal).mockRejectedValue(new Error('Legal acceptance missing'));
    await expect(runGenerateDayWorkout(request, auth, deps)).rejects.toThrow(/Legal/);
    expect(deps.store.begin).not.toHaveBeenCalled(); expect(deps.generate).not.toHaveBeenCalled();
  });
  it('replays an existing result without another quota reservation or model request', async () => {
    const deps = dependencies();
    const response = await runGenerateDayWorkout(request, auth, deps);
    vi.mocked(deps.store.begin).mockResolvedValue({ response });
    await expect(runGenerateDayWorkout(request, auth, deps)).resolves.toEqual(response);
    expect(deps.reserve).toHaveBeenCalledTimes(1); expect(deps.generate).toHaveBeenCalledTimes(1);
    expect(deps.finalize).toHaveBeenCalledTimes(1); expect(deps.release).not.toHaveBeenCalled();
  });
  it('releases unspent quota on failed context and never invokes the model', async () => {
    const deps = dependencies(); vi.mocked(deps.context).mockRejectedValue(new Error('Schedule failed'));
    await expect(runGenerateDayWorkout(request, auth, deps)).rejects.toThrow(/context/);
    expect(deps.release).toHaveBeenCalledTimes(1); expect(deps.finalize).not.toHaveBeenCalled();
    expect(deps.generate).not.toHaveBeenCalled();
  });
  it('permits only one bounded correction and charges model failures once', async () => {
    const deps = dependencies(); vi.mocked(deps.generate).mockResolvedValue({ kind: 'invalid' });
    await expect(runGenerateDayWorkout(request, auth, deps)).rejects.toThrow(/valid prescription/);
    expect(deps.generate).toHaveBeenCalledTimes(2);
    expect(vi.mocked(deps.generate).mock.calls[1][2]).toContain('Invalid explanation.');
    expect(deps.finalize).toHaveBeenCalledTimes(1);
    expect(deps.release).not.toHaveBeenCalled();
  });
  it.each(['schema', 'JSON syntax'])('corrects a strength reply rejected by real Genkit %s validation', async kind => {
    const deps = dependencies();

    const reply = { kind: 'workout', title: 'Bodyweight session', rationale: 'A gentle session.', estimatedMinutes: { minimum: 10, maximum: 20 },
      strength: { version: 1, exercises: [{ id: 'squat', name: 'Bodyweight squat',
        sets: [{ id: 'set1', ending: { kind: 'repetitions', repetitions: 10 } }] }] } };

    const malformed = kind === 'schema' ? JSON.stringify({ ...reply,
      strength: { version: 1, exercises: [{ id: 'squat', name: 'Bodyweight squat',
        sets: [{ id: 'set1', ending: { kind: 'repetitions', reps: 10 } }] }] },
    }) : '{"kind":"workout","rationale":PRIVATE_MODEL_REPLY}';

    const { provider, generate } = mockSdkOutputs(malformed, JSON.stringify(reply));
    deps.generate = generateDayWorkoutSuggestion;
    const generationRequest = { ...request, controls: defaultDayWorkoutControls('2026-10-28', 'UTC', ActivityTypes.StrengthTraining) };

    try {
      const response = await runGenerateDayWorkout(generationRequest, auth, deps);
      expect(response.draft?.strength).toEqual(reply.strength);
      expect(provider).toHaveBeenCalledTimes(2);
      expect(JSON.parse((generate.mock.calls[1][0] as { prompt: string }).prompt).correction)
        .toContain('Invalid prescription schema.');
      expect(deps.finalize).toHaveBeenCalledTimes(1);
      expect(deps.release).not.toHaveBeenCalled();
      vi.mocked(deps.store.begin).mockResolvedValue({ response });
      await expect(runGenerateDayWorkout(generationRequest, auth, deps)).resolves.toEqual(response);
      expect(provider).toHaveBeenCalledTimes(2);
      expect(deps.finalize).toHaveBeenCalledTimes(1);
    } finally { generate.mockReset(); }
  });
  it.each([true, false])('provides safe field guidance for canonical failures, recovering=%s within the existing retry budget', async recover => {
    const reply = { kind: 'workout', title: 'Easy run', rationale: 'Keep it easy.', structure: { version: 1,
      sport: request.controls.sport, nodes: [{ kind: 'step', id: 'work', purpose: 'work', ending: { kind: 'time', seconds: 600 }, targets: [] }] } };

    const invalid = { ...reply, title: 'PRIVATE_TITLE', rationale: 'PRIVATE_RATIONALE',
      structure: { ...reply.structure, poolLength: { meters: 25, presentation: 'meters' } } };

    const { provider, generate } = mockSdkOutputs(JSON.stringify(invalid), JSON.stringify(recover ? reply : invalid));
    const deps = dependencies(); deps.generate = generateDayWorkoutSuggestion;
    const warning = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    try {
      if (recover) expect((await runGenerateDayWorkout(request, auth, deps)).draft?.structure).toEqual(reply.structure);
      else await expect(runGenerateDayWorkout(request, auth, deps)).rejects.toMatchObject({ code: 'failed-precondition' });
      expect(warning).toHaveBeenCalledWith('[DayWorkout] Invalid model prescription.', expect.objectContaining({
        issueCodes: ['invalid_value'], validationIssues: [{ code: 'invalid_value', field: '$.structure.poolLength',
          reason: 'Pool length is only valid for pool swimming.' }],
      }));
      const correction = JSON.parse((generate.mock.calls[1][0] as { prompt: string }).prompt).correction;
      expect(correction).toContain('$.structure.poolLength: Pool length is only valid for pool swimming.');
      expect(JSON.stringify([warning.mock.calls, correction])).not.toContain('PRIVATE_');
      expect(provider).toHaveBeenCalledTimes(2);
      expect(deps.reserve).toHaveBeenCalledOnce(); expect(deps.finalize).toHaveBeenCalledOnce();
      expect(deps.release).not.toHaveBeenCalled();
    } finally { warning.mockRestore(); generate.mockReset(); }
  });
  it.each(['schema', 'JSON syntax'])('stops after two %s failures without exposing raw output or charging twice', async kind => {
    const deps = dependencies();

    const malformed = kind === 'schema' ? JSON.stringify({ kind: 'rest', rationale: 'PRIVATE_MODEL_REPLY', PRIVATE_VALIDATION_DETAIL: true })
      : '{"kind":"rest","rationale":PRIVATE_MODEL_REPLY}';

    const { provider, generate } = mockSdkOutputs(malformed, malformed);
    deps.generate = generateDayWorkoutSuggestion;
    const warning = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const failure = vi.spyOn(logger, 'error').mockImplementation(() => undefined);

    try {
      await expect(runGenerateDayWorkout(request, auth, deps)).rejects.toMatchObject({ code: 'failed-precondition' });
      expect(provider).toHaveBeenCalledTimes(2);
      expect(deps.finalize).toHaveBeenCalledTimes(1);
      expect(deps.release).not.toHaveBeenCalled();
      expect(deps.store.finish).toHaveBeenCalledWith('owner', request.requestId, 'lease', null);
      const diagnostics = JSON.stringify([warning.mock.calls, failure.mock.calls, generate.mock.calls]);
      expect(diagnostics).not.toContain('PRIVATE_MODEL_REPLY');
      expect(diagnostics).not.toContain('PRIVATE_VALIDATION_DETAIL');
    } finally { warning.mockRestore(); failure.mockRestore(); generate.mockReset(); }
  });
  it.each([
    { kind: 'request schema', error: new ValidationError({ data: null, schema: {}, errors: [] }) },
    { kind: 'provider parsing', error: new SyntaxError('PRIVATE_PROVIDER_RESPONSE') },
  ])('does not correct $kind failures before the provider returns a response', async ({ error }) => {
    const deps = dependencies();
    const { provider, generate } = mockSdkOutputs(error, JSON.stringify({ kind: 'rest', rationale: 'Rest.' }));
    deps.generate = generateDayWorkoutSuggestion;

    try {
      await expect(runGenerateDayWorkout(request, auth, deps)).rejects.toMatchObject({ code: 'unavailable' });
      expect(provider).toHaveBeenCalledTimes(1);
      expect(deps.finalize).toHaveBeenCalledTimes(1);
      expect(deps.release).not.toHaveBeenCalled();
    } finally { generate.mockReset(); }
  });
  it('shares one correction budget across JSON parsing and canonical prescription failures', async () => {
    const deps = dependencies();

    const { provider, generate } = mockSdkOutputs('{"kind":"rest","rationale":INVALID}',
      JSON.stringify({ kind: 'rest', rationale: '' }));

    deps.generate = generateDayWorkoutSuggestion;

    try {
      await expect(runGenerateDayWorkout(request, auth, deps)).rejects.toMatchObject({ code: 'failed-precondition' });
      expect(provider).toHaveBeenCalledTimes(2);
      expect(deps.finalize).toHaveBeenCalledTimes(1);
      expect(deps.release).not.toHaveBeenCalled();
    } finally { generate.mockReset(); }
  });
  it('does not retry a safety-blocked model response or log its private reason', async () => {
    const deps = dependencies();
    const { provider, generate } = mockSdkOutputs();
    provider.mockResolvedValueOnce({ finishReason: 'blocked', finishMessage: 'PRIVATE_BLOCK_REASON' });
    deps.generate = generateDayWorkoutSuggestion;
    const failure = vi.spyOn(logger, 'error').mockImplementation(() => undefined);

    try {
      await expect(runGenerateDayWorkout(request, auth, deps)).rejects.toMatchObject({ code: 'unavailable' });
      expect(provider).toHaveBeenCalledTimes(1);
      expect(deps.finalize).toHaveBeenCalledTimes(1);
      expect(deps.release).not.toHaveBeenCalled();
      expect(JSON.stringify(failure.mock.calls)).not.toContain('PRIVATE_BLOCK_REASON');
    } finally { failure.mockRestore(); generate.mockReset(); }
  });
  it.each(['UNAVAILABLE', 'UNAUTHENTICATED', 'PERMISSION_DENIED', 'INVALID_ARGUMENT'] as const)(
    'does not treat a provider %s failure as correctable model output', async status => {
      const deps = dependencies();
      vi.mocked(deps.generate).mockRejectedValue(new GenkitError({ status, message: 'Schema validation failed.' }));
      await expect(runGenerateDayWorkout(request, auth, deps)).rejects.toMatchObject({ code: 'unavailable' });
      expect(deps.generate).toHaveBeenCalledTimes(1);
      expect(deps.finalize).toHaveBeenCalledTimes(1);
      expect(deps.release).not.toHaveBeenCalled();
    });
  it('rechecks the request lease before correcting a rejected schema', async () => {
    const deps = dependencies();
    vi.mocked(deps.generate).mockRejectedValueOnce(new DayWorkoutSuggestionValidationError('Invalid prescription schema.'));
    vi.mocked(deps.store.assertActive).mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new HttpsError('aborted', 'Draft replaced.'));
    await expect(runGenerateDayWorkout(request, auth, deps)).rejects.toMatchObject({ code: 'aborted' });
    expect(deps.generate).toHaveBeenCalledTimes(1);
    expect(deps.finalize).toHaveBeenCalledTimes(1);
  });
  it.each([ActivityTypes.Running, ActivityTypes.StrengthTraining])('still corrects canonical %s prescription failures', async sport => {
    const deps = dependencies();
    vi.mocked(deps.generate).mockResolvedValueOnce({ kind: 'workout', title: 'Session', rationale: 'A gentle session.',
      ...(sport === ActivityTypes.Running ? { structure: { version: 1, sport, nodes: [] } }
        : { strength: { version: 1, exercises: [] } }) });
    await expect(runGenerateDayWorkout({ ...request, controls: defaultDayWorkoutControls('2026-10-28', 'UTC', sport) }, auth, deps))
      .resolves.toMatchObject({ kind: 'rest' });
    expect(deps.generate).toHaveBeenCalledTimes(2);
    expect(deps.finalize).toHaveBeenCalledTimes(1);
  });
  it('logs the failure stage without private evidence or raw model errors', async () => {
    const deps = dependencies();
    const log = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    vi.mocked(deps.generate).mockRejectedValueOnce(new Error('private response and health evidence'));
    await expect(runGenerateDayWorkout(request, auth, deps)).rejects.toThrow(/generation/);
    expect(log).toHaveBeenCalledWith('[DayWorkout] Generation failed.', {
      stage: 'model', billable: true, errorName: 'Error', errorStatus: 'unknown',
    });
    expect(JSON.stringify(log.mock.calls)).not.toContain('private response');
    log.mockRestore();
  });
  it('releases an unused reservation if quota finalization fails before the model starts', async () => {
    const deps = dependencies(); vi.mocked(deps.finalize).mockRejectedValue(new Error('Quota write failed'));
    await expect(runGenerateDayWorkout(request, auth, deps)).rejects.toThrow();
    expect(deps.generate).not.toHaveBeenCalled();
    expect(deps.finalize).toHaveBeenCalledTimes(1);
    expect(deps.release).toHaveBeenCalledWith({ reservationID: 'quota' });
    expect(deps.store.finish).toHaveBeenCalledWith('owner', request.requestId, 'lease', null);
  });
  it('counts separate generations and failed model attempts, but not a rejected quota reservation', async () => {
    const deps = dependencies();
    await runGenerateDayWorkout(request, auth, deps);
    vi.mocked(deps.generate).mockRejectedValueOnce(new Error('Model unavailable'));
    await expect(runGenerateDayWorkout({ ...request, requestId: 'new-request-1234' }, auth, deps)).rejects.toThrow();
    expect(deps.finalize).toHaveBeenCalledTimes(2);
    expect(deps.release).not.toHaveBeenCalled();
    vi.mocked(deps.reserve).mockRejectedValueOnce(new Error('Quota exhausted'));
    await expect(runGenerateDayWorkout({ ...request, requestId: 'blocked-request' }, auth, deps)).rejects.toThrow();
    expect(deps.generate).toHaveBeenCalledTimes(2);
    expect(deps.finalize).toHaveBeenCalledTimes(2);
  });
});


it('sends Auto without a numeric budget or timing anchor and constrains its endurance decoder', async () => {
  const autoRequest = { ...request, controls: defaultDayWorkoutControls('2026-10-28', 'UTC') };
  const evidence = await dependencies().context('owner', autoRequest, new Date());
  const mock = vi.mocked(assistantGenkit.generate).mockReset().mockResolvedValue({ output: { kind: 'rest', rationale: 'Rest.' } } as never);

  try {
    await generateDayWorkoutSuggestion(autoRequest, evidence);
    const options = mock.mock.calls[0][0] as { prompt: string; output: { jsonSchema: object } };
    expect(JSON.parse(options.prompt).controls).toMatchObject({ durationMode: 'auto' });
    expect(JSON.parse(options.prompt).controls).not.toHaveProperty('minutes');
    expect(JSON.parse(options.prompt).controls).not.toHaveProperty('timing');
    const schema = JSON.stringify(options.output.jsonSchema);
    expect(schema).toContain('"time"'); expect(schema).not.toContain('"manual"'); expect(schema).not.toContain('"distance"');
  } finally { mock.mockReset(); }
});

it('gives a strict timed workout its numeric cap and retries with the expanded overage', async () => {
  const strictRequest = { ...request, controls: { ...request.controls, minutes: 20, timing: 'strict' as const } };

  const timed = (seconds: number) => JSON.stringify({
    kind: 'workout', title: 'Easy run', rationale: 'Keep an easy effort.',
    structure: { version: 1, sport: strictRequest.controls.sport, nodes: [
      { kind: 'repeat', id: 'group', count: 2, steps: [
        { kind: 'step', id: 'easy', purpose: 'work', ending: { kind: 'time', seconds }, targets: [] },
      ] },
    ] },
  });

  const { generate, provider } = mockSdkOutputs(timed(750), timed(600));
  const deps = dependencies();
  deps.generate = generateDayWorkoutSuggestion;

  try {
    const result = await runGenerateDayWorkout(strictRequest, auth, deps);
    // SAFETY: this mock receives the prompt and decoder supplied by generateDayWorkoutSuggestion.
    const [first, retry] = generate.mock.calls.map(([options]) => options as { prompt: string; output: { jsonSchema: object } });
    expect(JSON.parse(first.prompt).strictTiming.maximumTotalSeconds).toBe(1200);
    expect(JSON.stringify(first.output.jsonSchema)).not.toContain('"distance"');
    expect(JSON.parse(retry.prompt).correction).toContain('1500 seconds with repeats expanded');
    expect(JSON.parse(retry.prompt).correction).toContain('1200 seconds');
    expect(result.kind).toBe('workout');
    expect(provider).toHaveBeenCalledTimes(2);
  } finally { generate.mockReset(); }
});

it.each([
  [null, 'Usual duration is unknown for this sport.'],
  [{ source: 'weekday', typicalDurationSeconds: 2400 }, 'Recorded sessions on this weekday typically last 40 min.'],
])('grounds Auto timing in the recipe and recorded routine (%j)', async (durationBaseline, expected) => {
  const deps = dependencies();
  const autoRequest = { ...request, controls: defaultDayWorkoutControls('2026-10-28', 'UTC') };
  vi.mocked(deps.context).mockResolvedValue({
    evidence: { daily: { trainingRoutine: { durationBaseline } } },
    usedContext: [], missingContext: [], previousStrength: [], references: [],
  });
  vi.mocked(deps.generate).mockResolvedValue({
    kind: 'workout', title: 'Easy run',
    rationale: 'Keep an easy effort. HRV above its usual range is informational. This workout is 30 minutes based on your typical routine.',
    structure: { version: 1, sport: autoRequest.controls.sport, nodes: [
      { kind: 'repeat', id: 'group', count: 2, steps: [
        { kind: 'step', id: 'easy', purpose: 'work', ending: { kind: 'time', seconds: 1500 }, targets: [] },
      ] },
    ] },
  });

  const result = await runGenerateDayWorkout(autoRequest, auth, deps);

  expect(result.rationale).toBe(`Keep an easy effort. HRV above its usual range is informational. Planned duration is 50 min. ${expected}`);
});
