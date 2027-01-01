import type { Firestore } from 'firebase-admin/firestore';
import { afterEach, vi } from 'vitest';
import { ActivityTypes, WeightUnits } from '@sports-alliance/sports-lib';
import { PLANNED_WORKOUT_PROVIDER_IDS } from '../../../../shared/planned-workout-providers';
import type { ScheduledWorkoutV1 } from '../../../../shared/training-plans';
import { projectStrengthWorkoutToV1, type StrengthWorkoutDetailsV1 } from '../../../../shared/strength-workout';
import { productionDeliveryRuntime } from './runtime';
import { SuuntoGuideTransport } from './suunto/transport';
import { authorizeSuuntoGuideRequest } from './suunto/authorization';
import { readGuideArchive } from './suunto/archive';
import { assessSuuntoGuideV2ForRecovery, assessSuuntoGuideV3ForRecovery, assessSuuntoGuideV4ForRecovery, assessSuuntoGuideV5ForRecovery,
  assessSuuntoGuideV6ForRecovery, assessSuuntoGuideV7ForRecovery, guideExternalId } from './suunto/mapping';
import type { DeliveryOperation } from './contracts';
import type { InspectionRequest } from './verification-contracts';

vi.mock('./suunto/authorization', () => ({ authorizeSuuntoGuideRequest: vi.fn() }));

describe('Production Training delivery rollout', () => {
  const runtime = productionDeliveryRuntime({} as Firestore);
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  const inspection: InspectionRequest = {
    destinationKey: 'fixture-destination', connectionGeneration: 'fixture-generation',
    artifact: { ids: { guide: 'fixture-guide', externalId: 'fixture-external', owner: 'Quantified Self' },
      localDate: '2026-09-17', completed: false },
    timeZone: 'Europe/Helsinki', cursor: null,
  };

  const strength: StrengthWorkoutDetailsV1 = {
    version: 1, workoutId: 'fixture-strength-workout', revision: 1, exercises: [
      { id: 'squat', name: 'Squat', sets: [
        { id: 'squat-1', ending: { kind: 'repetitions', repetitions: 8 }, externalLoadKg: 50, restAfterSeconds: 60 },
        { id: 'squat-2', ending: { kind: 'repetitions', repetitions: 8 }, externalLoadKg: 50, restAfterSeconds: 60 },
      ] },
      { id: 'plank', name: 'Plank', sets: [
        { id: 'plank-1', ending: { kind: 'time', seconds: 30 }, restAfterSeconds: 30 },
      ] },
    ],
  };

  const strengthWorkout: ScheduledWorkoutV1 = {
    schemaVersion: 1, id: strength.workoutId, planId: null, title: 'Strength session', localDate: '2026-09-17',
    lifecycle: 'planned', revision: 1, createdAtMs: 1, updatedAtMs: 1,
    structure: projectStrengthWorkoutToV1(strength),
  };

  it('preserves the complete strength prescription through the production Suunto assessment without provider I/O', () => {
    vi.stubEnv('SUUNTOAPP_GUIDE_OWNER', 'Fixture application');
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const transport = runtime.transport('suunto', 'owner')!;
    const policy = new SuuntoGuideTransport(async () => { throw new Error('No provider I/O allowed'); }, 'Fixture application');
    const assessment = transport.assess(strengthWorkout, inspection.destinationKey, inspection.timeZone, strength);
    expect(assessment).toEqual(policy.assess(strengthWorkout, inspection.destinationKey, inspection.timeZone, strength));
    expect(assessment.level).toBe('degraded');
    expect(assessment.requiresApproval).toBe(false);
    const pounds = transport.assess(strengthWorkout, inspection.destinationKey, inspection.timeZone, strength, WeightUnits.Pounds);
    expect(pounds).toEqual(policy.assess(strengthWorkout, inspection.destinationKey, inspection.timeZone, strength, WeightUnits.Pounds));
    expect(pounds.digest).not.toBe(assessment.digest);
    expect(assessment.issues).not.toContain('The complete strength prescription is unavailable or mismatched.');
    // Load is absent from the v1 projection, but must still change the delivery digest.
    const changedLoad = structuredClone(strength);
    changedLoad.exercises[0].sets[0].externalLoadKg = 55;
    const changedAssessment = transport.assess(strengthWorkout, inspection.destinationKey, inspection.timeZone, changedLoad);
    expect(changedAssessment.level).toBe('degraded');
    expect(changedAssessment.requiresApproval).toBe(false);
    expect(changedAssessment.digest).not.toBe(assessment.digest);
    expect(authorizeSuuntoGuideRequest).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('binds exact current/legacy Suunto diagnostic classification without credentials or provider I/O', () => {
    const owner = 'Fixture application';
    vi.stubEnv('SUUNTOAPP_GUIDE_OWNER', owner);

    for (const key of ['SUUNTOAPP_CLIENT_ID', 'SUUNTOAPP_CLIENT_SECRET', 'SUUNTOAPP_SUBSCRIPTION_KEY']) vi.stubEnv(key, undefined);
    const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
    const transport = runtime.transport('suunto', 'owner')!;

    const operation: DeliveryOperation = { id: 'fixture-attempt', kind: 'upsert', deliveryId: 'fixture-delivery', generation: 1,
      destinationKey: inspection.destinationKey, connectionGeneration: inspection.connectionGeneration, timeZone: inspection.timeZone,
      workout: strengthWorkout, strength, suuntoWeightUnits: WeightUnits.Pounds, artifact: null, progress: null, contentDigest: 'fixture-content',
      digest: transport.assess(strengthWorkout, inspection.destinationKey, inspection.timeZone, strength, WeightUnits.Pounds).digest };

    expect(transport.diagnosticMappingVersion?.(operation)).toBe('suunto-guides-v16');
    operation.digest = assessSuuntoGuideV7ForRecovery(strengthWorkout, inspection.destinationKey, inspection.timeZone, owner, strength).digest;
    expect(transport.diagnosticMappingVersion?.(operation)).toBe('suunto-guides-v7');
    operation.digest = assessSuuntoGuideV6ForRecovery(strengthWorkout, inspection.destinationKey, inspection.timeZone, owner, strength).digest;
    expect(transport.diagnosticMappingVersion?.(operation)).toBe('suunto-guides-v6');
    operation.digest = assessSuuntoGuideV5ForRecovery(strengthWorkout, inspection.destinationKey, inspection.timeZone, owner, strength).digest;
    expect(transport.diagnosticMappingVersion?.(operation)).toBe('suunto-guides-v5');
    operation.digest = assessSuuntoGuideV4ForRecovery(strengthWorkout, inspection.destinationKey, inspection.timeZone, owner, strength).digest;
    expect(transport.diagnosticMappingVersion?.(operation)).toBe('suunto-guides-v4');
    operation.digest = assessSuuntoGuideV3ForRecovery(strengthWorkout, inspection.destinationKey, inspection.timeZone, owner, strength).digest;
    expect(transport.diagnosticMappingVersion?.(operation)).toBe('suunto-guides-v3');
    operation.digest = assessSuuntoGuideV2ForRecovery(strengthWorkout, inspection.destinationKey, inspection.timeZone, owner, strength).digest;
    expect(transport.diagnosticMappingVersion?.(operation)).toBe('suunto-guides-v2');
    expect(transport.diagnosticMappingVersion?.({ ...operation, digest: 'unrecognized' })).toBeNull();
    const changed = structuredClone(strength); changed.exercises[0].sets[0].externalLoadKg = 55;
    expect(transport.diagnosticMappingVersion?.({ ...operation, strength: changed })).toBeNull();
    expect(authorizeSuuntoGuideRequest).not.toHaveBeenCalled(); expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    ['missing', undefined], ['null', null], ['foreign workout', { ...strength, workoutId: 'another-workout' }],
    ['mismatched projection', { ...strength, exercises: [{ ...strength.exercises[0], name: 'Different exercise' }] }],
  ] as const)('keeps %s strength details unsupported through the production wrapper', (_name, details) => {
    vi.stubEnv('SUUNTOAPP_GUIDE_OWNER', 'Fixture application');
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    expect(runtime.transport('suunto', 'owner')!.assess(strengthWorkout, inspection.destinationKey, inspection.timeZone, details))
      .toMatchObject({ level: 'unsupported', issues: ['The complete strength prescription is unavailable or mismatched.'] });
    expect(authorizeSuuntoGuideRequest).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('assesses complete COROS strength prescriptions without calling the provider', () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const transport = runtime.transport('coros', 'owner')!;
    expect(transport.assess(strengthWorkout, inspection.destinationKey, inspection.timeZone, strength))
      .toMatchObject({ level: 'exact', issues: [] });
    expect(transport.assess(strengthWorkout, inspection.destinationKey, inspection.timeZone).level).toBe('unsupported');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('preserves full Garmin strength assessment and load-only changes through the production wrapper without I/O', () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const transport = runtime.transport('garmin', 'owner')!;
    const assessment = transport.assess(strengthWorkout, inspection.destinationKey, inspection.timeZone, strength);
    expect(assessment).toMatchObject({ level: 'exact', issues: [] });
    expect(assessment.requiresApproval).not.toBe(true);
    const changedLoad = structuredClone(strength);
    changedLoad.exercises[0].sets[0].externalLoadKg = 55;
    expect(transport.assess(strengthWorkout, inspection.destinationKey, inspection.timeZone, changedLoad).digest)
      .not.toBe(assessment.digest);
    expect(transport.assess(strengthWorkout, inspection.destinationKey, inspection.timeZone).level).toBe('unsupported');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each(['wahoo'] as const)('does not approve strength delivery to unsupported %s', provider => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    expect(runtime.transport(provider, 'owner')!.assess(strengthWorkout, inspection.destinationKey, inspection.timeZone, strength).level)
      .toBe('unsupported');
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('preserves the full timed Wahoo companion and instruction-only load changes through the production wrapper without I/O', () => {
    const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
    const timed = { ...strength, exercises: [strength.exercises[1]] };
    const workout = { ...strengthWorkout, structure: projectStrengthWorkoutToV1(timed) };
    const transport = runtime.transport('wahoo', 'owner')!;
    const assessment = transport.assess(workout, inspection.destinationKey, inspection.timeZone, timed);
    expect(assessment).toMatchObject({ level: 'degraded', requiresApproval: false });
    const changed = structuredClone(timed); changed.exercises[0].sets[0].externalLoadKg = 2.5;
    expect(transport.assess(workout, inspection.destinationKey, inspection.timeZone, changed).digest).not.toBe(assessment.digest);

    for (const invalid of [undefined, null, { ...timed, workoutId: 'foreign' },
      { ...timed, exercises: [{ ...timed.exercises[0], name: 'Changed' }] }]) {
      expect(transport.assess(workout, inspection.destinationKey, inspection.timeZone, invalid).level).toBe('unsupported');
    }

    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each(PLANNED_WORKOUT_PROVIDER_IDS.filter(provider => provider !== 'coros'))('preserves %s removal opt-in while protecting past and completed copies by default', provider => {
    vi.stubEnv('SUUNTOAPP_GUIDE_OWNER', 'Fixture application');
    const transport = runtime.transport(provider, 'owner')!;
    const artifact = { ...inspection.artifact, localDate: '2026-09-16' };
    expect(transport.canRemove(artifact, '2026-09-17')).toBe(false);
    expect(transport.canRemove(artifact, '2026-09-17', false)).toBe(false);
    expect(transport.canRemove(artifact, '2026-09-17', true)).toBe(true);
    expect(transport.canRemove({ ...artifact, completed: true }, '2026-09-17', true)).toBe(false);
    expect(transport.canRemove({ ...artifact, localDate: '2026-09-18' }, '2026-09-17')).toBe(true);
  });

  it.each([undefined, 'unused-legacy-key'])('uses the existing API key and user OAuth token regardless of legacy Guides configuration: %s', async legacyKey => {
    vi.stubEnv('SUUNTOAPP_GUIDE_OWNER', 'Quantified Self');
    vi.stubEnv('SUUNTOAPP_SUBSCRIPTION_KEY', 'fixture-existing-api-key');
    vi.stubEnv('SUUNTOAPP_GUIDES_SUBSCRIPTION_KEY', legacyKey);
    vi.mocked(authorizeSuuntoGuideRequest).mockResolvedValue({ accessToken: 'fixture-user-token', account: 'fixture-account' });

    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: null, payload: [] }), { status: 200 }));

    vi.stubGlobal('fetch', fetcher);
    const guard = vi.fn(async () => {});
    const transport = runtime.transport('suunto', 'owner')!;

    expect(await transport.inspection!.inspect(inspection, guard)).toMatchObject({
      artifacts: [{ key: 'guide', state: 'unknown', authoritative: false }],
    });
    expect(fetcher).toHaveBeenCalledTimes(2);

    for (const path of ['/v2/guides/files/fixture-guide', '/v2/guides/items?offset=0&limit=50']) {
      expect(fetcher).toHaveBeenCalledWith(`https://cloudapi.suunto.com${path}`, expect.objectContaining({
        redirect: 'error', headers: expect.objectContaining({
          Authorization: 'Bearer fixture-user-token', 'Ocp-Apim-Subscription-Key': 'fixture-existing-api-key',
        }),
      }));
    }

    expect(authorizeSuuntoGuideRequest).toHaveBeenCalledWith(runtime.db, 'owner', inspection, false);
    expect(guard).toHaveBeenCalled();
  });

  it.each([undefined, ''])('fails closed before OAuth or HTTP when the existing subscription key is missing: %s', async key => {
    vi.stubEnv('SUUNTOAPP_GUIDE_OWNER', 'Quantified Self');
    vi.stubEnv('SUUNTOAPP_SUBSCRIPTION_KEY', key);
    vi.stubEnv('SUUNTOAPP_GUIDES_SUBSCRIPTION_KEY', 'unused-legacy-key');
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const transport = runtime.transport('suunto', 'owner')!;
    await expect(transport.inspection!.inspect(inspection, vi.fn(async () => {})))
      .rejects.toMatchObject({ kind: 'terminal', rejected: true });
    expect(authorizeSuuntoGuideRequest).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('binds Suunto with the configured application name without reading API credentials or making requests', () => {
    vi.stubEnv('SUUNTOAPP_GUIDE_OWNER', 'Fixture application');

    for (const key of ['SUUNTOAPP_CLIENT_ID', 'SUUNTOAPP_CLIENT_SECRET', 'SUUNTOAPP_SUBSCRIPTION_KEY']) vi.stubEnv(key, undefined);
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const transport = runtime.transport('suunto', 'owner');
    expect(transport).toMatchObject({ horizonDays: 6, withdrawOutsideHorizon: true });
    expect(transport?.inspection?.policy).toMatchObject({ mode: 'unavailable', authoritativeAbsenceKeys: [], repairReadyKeys: [] });
    expect(runtime.transport('suunto', 'other')).toMatchObject({ horizonDays: 6, withdrawOutsideHorizon: true });
    expect(authorizeSuuntoGuideRequest).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([undefined, '', ' Application ', 'Application\n', 'x'.repeat(65)])('keeps Suunto unavailable for a missing/invalid owner without blocking Garmin: %s', owner => {
    vi.stubEnv('SUUNTOAPP_GUIDE_OWNER', owner);
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    expect(runtime.transport('suunto', 'owner')).toBeNull();
    expect(runtime.transport('garmin', 'owner')?.mappingVersion).toBeTruthy();
    expect(authorizeSuuntoGuideRequest).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each(['Quantified Self', 'Fixture application'])('uses configured owner %s in Guide JSON and acceptance evidence', async owner => {
    vi.stubEnv('SUUNTOAPP_GUIDE_OWNER', owner);
    vi.stubEnv('SUUNTOAPP_SUBSCRIPTION_KEY', 'fixture-existing-api-key');
    vi.mocked(authorizeSuuntoGuideRequest).mockResolvedValue({ accessToken: 'fixture-user-token', account: 'fixture-account' });
    const now = Date.parse('2026-09-16T12:00:00Z');
    vi.spyOn(Date, 'now').mockReturnValue(now);

    const workout: ScheduledWorkoutV1 = {
      schemaVersion: 1, id: 'fixture-workout', planId: null, title: 'Easy run', localDate: '2026-09-17',
      lifecycle: 'planned', revision: 1, createdAtMs: now, updatedAtMs: now,
      structure: { version: 1, sport: ActivityTypes.Running, nodes: [
        { kind: 'step', id: 'run', purpose: 'work', ending: { kind: 'time', seconds: 600 }, targets: [] },
      ] },
    };

    const externalId = guideExternalId(inspection.destinationKey, workout.id);

    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: null, payload: {
      id: 'fixture-guide', username: 'fixture-account', owner,
      externalId, localDate: workout.localDate, pinned: false,
    } }), { status: 201 }));

    vi.stubGlobal('fetch', fetcher);
    const transport = runtime.transport('suunto', 'owner')!;
    const assessment = transport.assess(workout, inspection.destinationKey, inspection.timeZone);
    expect(assessment.level).toBe('exact');

    const operation: DeliveryOperation = {
      id: 'fixture-attempt', kind: 'upsert', deliveryId: 'fixture-delivery', generation: 1,
      destinationKey: inspection.destinationKey, connectionGeneration: inspection.connectionGeneration,
      timeZone: inspection.timeZone, workout, artifact: null, progress: null,
      contentDigest: 'fixture-content', digest: assessment.digest,
    };

    const checkpoint = vi.fn(async () => {});
    const artifact = await transport.execute(operation, checkpoint, vi.fn(async () => {}));
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith('https://cloudapi.suunto.com/v2/guides/files', expect.objectContaining({ method: 'POST' }));
    const body = fetcher.mock.calls[0][1].body;
    expect(body).toBeInstanceOf(Uint8Array);
    expect(await readGuideArchive(Buffer.from(body))).toMatchObject({ owner, externalId });
    expect(artifact?.ids).toEqual({ guide: 'fixture-guide', owner, externalId });
    expect(checkpoint).toHaveBeenLastCalledWith(artifact, { version: 1, step: 'finished', state: 'accepted' });
  });

  it('constructs every admitted adapter for an authenticated owner', () => {
    vi.stubEnv('SUUNTOAPP_GUIDE_OWNER', 'Fixture application');

    for (const provider of PLANNED_WORKOUT_PROVIDER_IDS) {
      const transport = runtime.transport(provider, 'owner');
      expect(transport?.mappingVersion).toBeTruthy();
    }
  });

  it('binds COROS batch delivery with the one-year horizon and without inspection', () => {
    const transport = runtime.transport('coros', 'owner');
    expect(transport).toMatchObject({ horizonDays: 365, batch: { maxSize: 30 } });
    expect(transport?.inspection).toBeUndefined();
    expect(transport?.canRemove({ ...inspection.artifact, localDate: '2026-09-16' }, '2026-09-17', true)).toBe(false);
  });
  it('binds Wahoo publicly with the seven-day horizon and independent positive-only inspection', () => {
    const transport = runtime.transport('wahoo', 'owner');
    expect(transport).toMatchObject({ horizonDays: 6, withdrawOutsideHorizon: true });
    expect(transport?.inspection?.policy).toMatchObject({ required: ['plan', 'workout', 'association'], authoritativeAbsenceKeys: [], repairReadyKeys: [] });
    expect(runtime.transport('wahoo', 'other')).toMatchObject({ horizonDays: 6, withdrawOutsideHorizon: true });
  });

  it('never binds any transport without an authenticated owner identity', () => {
      vi.stubEnv('SUUNTOAPP_GUIDE_OWNER', 'Fixture application');

      for (const provider of PLANNED_WORKOUT_PROVIDER_IDS) expect(runtime.transport(provider, '')).toBeNull();
  });

  it.each(['another-user', ' owner', 'owner '])(
    'binds every admitted provider transport for another authenticated identity %s', uid => {
      vi.stubEnv('SUUNTOAPP_GUIDE_OWNER', 'Fixture application');

      for (const provider of PLANNED_WORKOUT_PROVIDER_IDS) {
        expect(runtime.transport(provider, uid)).not.toBeNull();
      }
    });
});
