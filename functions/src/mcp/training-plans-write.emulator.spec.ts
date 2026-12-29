import { createHash, randomUUID } from 'node:crypto';
import { Firestore } from 'firebase-admin/firestore';
import { ActivityTypes, DistanceUnits, WeightUnits } from '@sports-alliance/sports-lib';
import { GARMIN_GENERIC_WORKOUT_SPORTS_V1 } from '../../../shared/planned-workout-providers';
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { DeliveryRuntime } from '../training-plans/delivery/contracts';
import { FakeTrainingTransport } from '../training-plans/delivery/test-support/fake-transport';
import { SuuntoHttpFixture } from '../training-plans/delivery/test-support/suunto-http-fixture';
import { SuuntoGuideTransport } from '../training-plans/delivery/suunto/transport';
import { productionDeliveryRuntime } from '../training-plans/delivery/runtime';
import { WahooHttpFixture } from '../training-plans/delivery/test-support/wahoo-http-fixture';
import { WahooTrainingTransport } from '../training-plans/delivery/wahoo/transport';
import { WAHOO_SPORT_FIXTURES } from '../training-plans/delivery/test-support/wahoo-sport-fixtures';
import { CorosTrainingTransport } from '../training-plans/delivery/coros/transport';
import { reserveCorosIntegerIdentities } from '../training-plans/delivery/coros/identities';
import { GarminTrainingTransport } from '../training-plans/delivery/garmin/transport';
import { GarminHttpFixture } from '../training-plans/delivery/test-support/garmin-http-fixture';
import { reconcileTrainingDeliveryPage } from '../training-plans/delivery/store';
import { processTrainingDelivery } from '../training-plans/delivery/worker';
import { processTrainingVerification } from '../training-plans/delivery/verification-worker';
import { trainingDeliveryCommand } from '../training-plans/delivery/commands';
import { STRENGTH_WORKOUT_SPORT_ALIASES_V1, parseStrengthWorkoutDetailsV1, projectStrengthWorkoutToV1 } from '../../../shared/strength-workout';
import { parseWorkoutStructureV1 } from '../../../shared/planned-workout';
import { decodeOpaqueValue, encodeOpaqueValue } from './data.service';
import { createFirestoreTrainingReads, readTrainingPlans } from './training-plans.service';
import { processTrainingBulkShift, reconcileTrainingBulkShifts } from '../training-plans/bulk-shift-worker';
import { mutateTrainingScheduleForUser } from '../training-plans/persistence';
import { BULK_SHIFT_LEASE_MS } from '../training-plans/staged-shift';
import { applyTrainingChanges, getTrainingChangeStatus, previewCreatePlannedWorkout, previewTrainingChanges,
  previewStrengthWorkoutChange, previewPlannedWorkoutV2Change, previewPlannedWorkoutV3Change, previewPlannedWorkoutV3Changes, previewPlannedWorkoutV4Change, previewPlannedWorkoutV4Changes, previewTrainingDeletion,
  previewGarminWorkoutReplacement, loadAssistantTrainingWorkoutReviews,
  type TrainingWriteDependencies } from './training-plans-write.service';
import { TRAINING_CHANGE_STATUS_OUTPUT, TRAINING_DELIVERY_WRITE_SCOPE, TRAINING_PLANS_SCOPE,
  TRAINING_PLANS_WRITE_SCOPE } from './training-plans.schemas';
import { createAssistantConversationStore } from '../assistant/conversation-store';
import { runApplyAssistantTrainingProposal } from '../assistant/callable';

describe.skipIf(!process.env.FIRESTORE_EMULATOR_HOST)('Training MCP write proposals with real Firestore transactions', { timeout: 30_000 }, () => {
  const host = process.env.FIRESTORE_EMULATOR_HOST;

  if (host && !/^(127\.0\.0\.1|localhost):\d+$/.test(host)) throw new Error('Loopback emulator required.');
  const db = new Firestore({ projectId: 'demo-mcp-training-writes' });
  const scopes = [TRAINING_PLANS_SCOPE, TRAINING_PLANS_WRITE_SCOPE, TRAINING_DELIVERY_WRITE_SCOPE];

  const structure = { version: 1 as const, sport: ActivityTypes.Running, nodes: [{ id: 'work', kind: 'step' as const,
    purpose: 'work' as const, ending: { kind: 'time' as const, seconds: 1800 }, targets: [] }] };

  let uid: string;
  let sequence: number;
  let transport: FakeTrainingTransport | null;
  let deps: TrainingWriteDependencies;

  beforeEach(async () => {
    uid = `mcp-training-write-${randomUUID()}`;
    sequence = 0;
    transport = new FakeTrainingTransport();

    const runtime: DeliveryRuntime = {
      db,
      now: () => Date.parse('2026-09-17T12:00:00Z'),
      hasPro: async () => true,
      connection: async () => ({ state: 'connected', destinationKey: 'fixture-account', generation: 'connection-1', epoch: 0 }),
      transport: provider => provider === 'garmin' ? transport : null,
    };

    deps = { db, runtime, now: runtime.now, randomId: () => `id-${++sequence}` };
    const user = db.collection('users').doc(uid);
    await user.set({ test: true });
    await user.collection('trainingPlanState').doc('current').set({ schemaVersion: 1, revision: 1,
      activePlanId: null, currentWorkoutCount: 0, updatedAtMs: 1 });
    await user.collection('mcpConnections').doc('connection').set({ status: 'active', scopes,
      grantId: 'grant-1', createdAtMs: 1, revokedAtMs: null });
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    // Bound cleanup to this synthetic owner instead of accumulating large staged histories until teardown.
    await db.recursiveDelete(db.collection('users').doc(uid));
  }, 30_000);
  afterAll(async () => {
    await db.terminate();
  });

  const previewCreateAndSend = () => previewTrainingChanges({ uid, connectionId: 'connection', scopes,
    arguments: { expectedScheduleRevision: 1, changes: [
      { kind: 'create-workout', localKey: 'run', plan: null, localDate: '2026-09-18', title: 'Easy run', structure },
      { kind: 'provider-delivery', targetType: 'workout', target: { localKey: 'run' },
        providers: 'all_connected', action: 'send', timeZone: 'Europe/Helsinki' },
    ] } }, deps);

  const statusInput = (proposalRef: string) => ({ uid, connectionId: 'connection', scopes,
    arguments: { proposalRef, permissionMode: 'combined' } });

  it.each(['external', 'assistant'])('retargets 18 complete quality runs through %s without losing early Lap or renewing Suunto consent', async client => {
    const user = db.collection('users').doc(uid);
    const suunto = new SuuntoHttpFixture();
    deps.runtime.transport = provider => provider === 'suunto' ? new SuuntoGuideTransport(suunto.request, 'Quantified Self', deps.now) : null;

    const setup = await previewTrainingChanges({ uid, connectionId: 'connection', scopes, arguments: {
      expectedScheduleRevision: 1, changes: [
        { kind: 'create-plan', localKey: 'plan', name: 'Synthetic quality plan', startDate: '2026-09-18', endDate: '2027-01-30', activate: true },
        { kind: 'create-workout', localKey: 'untouched', plan: { localKey: 'plan' }, localDate: '2027-01-30', title: 'Easy run', structure },
        { kind: 'provider-delivery', targetType: 'plan', target: { localKey: 'plan' }, providers: ['suunto'], action: 'enable', timeZone: 'America/New_York' },
      ] } }, deps);

    const setupResult = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: setup.proposalRef, permissionMode: 'combined' } }, deps);

    const untouched = (await user.collection('scheduledWorkouts').get()).docs[0];
    const untouchedBefore = untouched.data();
    const store = createAssistantConversationStore({ db: () => db, now: () => new Date(deps.now()), createId: () => 'bulk-review' });
    const chat = client === 'assistant' ? await store.resetConversation(uid, 'coordinate_free', false, null, true, true, false) : null;

    const input = { uid, connectionId: chat ? `first-party-assistant-v1:${chat.conversationId}` : 'connection',
      scopes: [TRAINING_PLANS_SCOPE, TRAINING_PLANS_WRITE_SCOPE] };

    const applyReviewed = async (preview: Awaited<ReturnType<typeof previewPlannedWorkoutV3Changes>>) => {
      if (!chat) return applyTrainingChanges({ ...input, arguments: { proposalRef: preview.proposalRef, permissionMode: 'schedule' } }, deps);
      const begun = await store.beginTurn(uid, chat.conversationId, undefined, undefined, 'coordinate_free', false, true, true, false);

      if (begun.kind !== 'started') throw new Error('Expected an Assistant turn.');
      const createdAt = new Date(deps.now()).toISOString();
      const workoutReviews = await loadAssistantTrainingWorkoutReviews({ ...input, proposalRef: preview.proposalRef }, deps);
      await store.completeTurn(uid, begun, { id: `question-${++sequence}`, role: 'user', createdAt, text: 'Review the complete fixture recipes.' },
        { id: `answer-${++sequence}`, role: 'assistant', createdAt, text: 'Nothing changes before Apply.' }, { ...preview, workoutReviews });
      const appApply = vi.fn(value => applyTrainingChanges(value, deps));

      const confirmed = await runApplyAssistantTrainingProposal({ proposalRef: preview.proposalRef, permissionMode: 'schedule',
        conversationId: chat.conversationId, confirm: true }, { auth: { uid }, app: { appId: 'synthetic-emulator-app' } }, store, appApply);

      expect(confirmed.status).toBe('applied');
      expect(appApply).toHaveBeenCalledTimes(1);

      return appApply.mock.results[0].value;
    };

    // Read-reference bindings differ between the external connection and the
    // Assistant conversation; project the same authoritative plan for each.
    const plan = (await user.collection('trainingPlans').get()).docs[0];
    const planRef = encodeOpaqueValue('training_read', { kind: 'plan', id: plan.id, createdAtMs: plan.get('createdAtMs') }, uid, input.connectionId);

    const recipe = parseWorkoutStructureV1({ version: 1, sport: ActivityTypes.Running, nodes: [
      { kind: 'step', id: 'warmup', purpose: 'warmup', ending: { kind: 'time', seconds: 1200, allowEarlyLap: true }, targets: [] },
      { kind: 'repeat', id: 'quality', count: 5, steps: [
        { kind: 'step', id: 'effort', purpose: 'work', ending: { kind: 'time', seconds: 180 },
          targets: [{ kind: 'heart-rate', mode: 'absolute', minimumBpm: 148, maximumBpm: 156 }], note: 'Steady — controlled' },
        { kind: 'step', id: 'recovery', purpose: 'recovery', ending: { kind: 'manual' }, targets: [] },
      ] },
    ] });

    const creations = Array.from({ length: 18 }, (_, index) => ({ kind: 'create-workout', localKey: `quality-${index}`,
      plan: { ref: planRef }, title: `Quality ${index + 1}`, structure: recipe,
      localDate: new Date(Date.parse('2026-09-18T00:00:00Z') + index * 7 * 86400000).toISOString().slice(0, 10) }));

    const createdPreview = await previewPlannedWorkoutV3Changes({ ...input,
      arguments: { expectedScheduleRevision: setupResult.scheduleRevision, changes: creations } }, deps);

    const created = await applyReviewed(createdPreview);
    const drain = async () => { for (let page = 0; page < 25 && await reconcileTrainingDeliveryPage(deps.runtime, uid); page += 1) { /* bounded synthetic scan */ } };

    await drain();
    // Resolve the exact first fixture workout, not an arbitrary provider record.
    const firstId = (decodeOpaqueValue('training_read', created.createdReferences[0].reference, uid, input.connectionId, 'Training reference') as { id: string }).id;
    const firstLedger = (await user.collection('trainingDeliveryLedger').where('workoutId', '==', firstId).get()).docs[0];
    expect(firstLedger).toBeDefined();
    await processTrainingDelivery(deps.runtime, uid, firstLedger.id);
    expect(suunto.guides.size).toBe(1);
    const guideId = [...suunto.guides.keys()][0];
    const settingsBefore = (await user.collection('trainingDeliverySettings').get()).docs.map(doc => [doc.id, doc.data()]);
    const workoutsBefore = (await user.collection('scheduledWorkouts').get()).docs.map(doc => [doc.id, doc.data()]);

    const editedRecipe = parseWorkoutStructureV1({ ...recipe, nodes: recipe.nodes.map(node => node.kind === 'repeat'
      ? { ...node, steps: node.steps.map(step => step.id === 'effort' ? { ...step,
        targets: [{ kind: 'heart-rate', mode: 'absolute', minimumBpm: 142, maximumBpm: 150 }] } : step) } : node) });

    const updates = created.createdReferences.map((item, index) => ({ kind: 'update-workout', workout: { ref: item.reference },
      plan: { ref: planRef }, localDate: creations[index].localDate, title: creations[index].title, structure: editedRecipe }));

    const updateInput = { ...input, arguments: { expectedScheduleRevision: created.scheduleRevision, changes: updates } };
    await expect(previewPlannedWorkoutV3Changes({ ...updateInput, scopes: [TRAINING_PLANS_SCOPE] }, deps)).rejects.toThrow();
    await expect(previewPlannedWorkoutV3Changes({ ...updateInput, arguments: { ...updateInput.arguments, expectedScheduleRevision: 1 } }, deps)).rejects.toThrow('schedule changed');
    await expect(previewTrainingChanges({ ...updateInput, arguments: { ...updateInput.arguments, changes: updates.map(change => ({ ...change,
      structure: { ...editedRecipe, nodes: editedRecipe.nodes.map(node => node.kind === 'step'
        ? { ...node, ending: { kind: 'time', seconds: 1200 } } : node) } })) } }, deps)).rejects.toThrow('early Lap');
    const callCount = suunto.calls.length;
    const updatePreview = await previewPlannedWorkoutV3Changes(updateInput, deps);
    expect(updatePreview.permissionMode).toBe('schedule');
    expect(updatePreview.providerPreviews).toEqual([]);
    expect(updatePreview.changes).toHaveLength(18);
    expect((await user.collection('scheduledWorkouts').get()).docs.map(doc => [doc.id, doc.data()])).toEqual(workoutsBefore);
    expect(suunto.calls).toHaveLength(callCount);

    if (client === 'assistant') {
      const reviews = await loadAssistantTrainingWorkoutReviews({ ...input, proposalRef: updatePreview.proposalRef }, deps);
      expect(reviews).toHaveLength(18);

      for (const review of reviews) { expect(review.before!.structure).toEqual(recipe); expect(review.after!.structure).toEqual(editedRecipe); }
    }

    const result = await applyReviewed(updatePreview);
    expect(result.status).toBe('applied');
    expect(result.changes).toHaveLength(18);

    if (chat) {
      const replay = vi.fn(value => applyTrainingChanges(value, deps));
      await expect(runApplyAssistantTrainingProposal({ proposalRef: updatePreview.proposalRef, permissionMode: 'schedule',
        conversationId: chat.conversationId, confirm: true }, { auth: { uid }, app: { appId: 'synthetic-emulator-app' } }, store, replay))
        .rejects.toThrow('Review the proposal again');
      expect(replay).not.toHaveBeenCalled();
    } else {
      await expect(applyTrainingChanges({ ...input, arguments: { proposalRef: updatePreview.proposalRef, permissionMode: 'schedule' } }, deps)).resolves.toEqual(result);
    }

    for (const doc of (await user.collection('scheduledWorkouts').get()).docs) {
      if (doc.id === untouched.id) { expect(doc.data()).toEqual(untouchedBefore); continue; }

      expect(doc.get('structure')).toEqual(editedRecipe);
      expect(doc.get('revision')).toBe(2);
    }

    const codec = {
      encode: (value: Record<string, unknown>, owner: string, connection: string) => encodeOpaqueValue('training_read', value, owner, connection),
      decode: (value: string, owner: string, connection: string) => decodeOpaqueValue('training_read', value, owner, connection, 'Training reference'),
    };

    const reads = createFirestoreTrainingReads(() => db);

    for (const [index, item] of created.createdReferences.entries()) {
      const saved = await readTrainingPlans({ ...input, tool: 'get_planned_workout_v3', arguments: { workoutRef: item.reference } }, reads, codec, deps.now());
      expect(saved).toMatchObject({ scheduleRevision: result.scheduleRevision, workout: { structure: editedRecipe,
        revision: 2, planRef: expect.any(String), localDate: creations[index].localDate, title: creations[index].title, lifecycle: 'planned' } });
    }

    expect((await user.collection('trainingDeliverySettings').get()).docs.map(doc => [doc.id, doc.data()])).toEqual(settingsBefore);
    expect((await user.collection('trainingWorkoutCompletions').get()).empty).toBe(true);
    await drain();
    await processTrainingDelivery(deps.runtime, uid, firstLedger.id);
    expect([...suunto.guides.keys()]).toEqual([guideId]);
    expect(suunto.calls.filter(call => call.method === 'POST')).toHaveLength(1);
    expect(suunto.calls.filter(call => call.method === 'PUT')).toHaveLength(1);

    const uploadedTargets = suunto.guides.get(guideId)!.guide.steps.flatMap(step => step.type === 'repeat'
      ? step.steps.flatMap(child => child.fields) : step.fields).filter(field => field.type === 'targetHeartRate');

    expect(uploadedTargets.length).toBeGreaterThan(0);

    for (const target of uploadedTargets) expect(target).toMatchObject({ min: 142, max: 150 });
    expect((await user.collection('trainingDeliveryStatuses').doc(firstLedger.id).get()).data()).toMatchObject({ status: 'delivered', hasRemoteCopy: true });
  }, 90_000);

  it.each(['external', 'assistant'])('rejects contradictory batches and reads back exact approved recipes through %s', async client => {
    let connectionId = 'connection';

    const store = createAssistantConversationStore({ db: () => db, now: () => new Date(deps.now()),
      createId: () => `assistant-${++sequence}` });

    const chat = client === 'assistant'
      ? await store.resetConversation(uid, 'coordinate_free', false, null, true, true, true) : null;

    if (chat) connectionId = `first-party-assistant-v1:${chat.conversationId}`;

    const intervals = { ...structure, nodes: [{ kind: 'repeat' as const, id: 'intervals', count: 5, steps: [
      { ...structure.nodes[0], id: 'work', ending: { kind: 'time' as const, seconds: 180 }, targets: [
        { kind: 'heart-rate' as const, mode: 'absolute' as const, minimumBpm: 148, maximumBpm: 156 },
      ] },
      { ...structure.nodes[0], id: 'recovery', purpose: 'recovery' as const, ending: { kind: 'time' as const, seconds: 120 } },
    ] }] };

    const collapsed = { ...structure, nodes: [{ ...structure.nodes[0], ending: { kind: 'distance' as const, meters: 8046.72 },
      note: '5 x 3 mins steady, 148–156 bpm. This prose is not a structured prescription.' }] };

    const changes = [
        { kind: 'create-plan', localKey: 'plan', name: 'Synthetic intervals', startDate: '2026-09-18', endDate: '2026-10-18' },
        { kind: 'create-workout', localKey: 'intervals', plan: { localKey: 'plan' }, localDate: '2026-09-18', title: '5 x 3 mins steady', structure: intervals },
        { kind: 'create-workout', localKey: 'collapsed', plan: { localKey: 'plan' }, localDate: '2026-09-19', title: '5 x 3 mins steady', structure: collapsed },
    ];

    await expect(previewTrainingChanges({ uid, connectionId, scopes,
      arguments: { expectedScheduleRevision: 1, changes } }, deps)).rejects.toThrow('Prescription conflict');
    const user = db.collection('users').doc(uid);
    expect((await user.collection('trainingMcpProposals').get()).empty).toBe(true);
    expect((await user.collection('trainingPlans').get()).empty).toBe(true);
    expect((await user.collection('scheduledWorkouts').get()).empty).toBe(true);
    expect((await user.collection('trainingPlanState').doc('current').get()).get('revision')).toBe(1);

    const preview = await previewTrainingChanges({ uid, connectionId, scopes, arguments: {
      expectedScheduleRevision: 1, changes: changes.map(change => change.localKey === 'collapsed'
        ? { ...change, title: 'Easy run' } : change),
    } }, deps);

    expect(preview.changes[0].summary).toContain('as paused (not active; no plan delivery)');
    expect(preview.changes[1].summary).toContain('2 defined steps, 1 repeat block ×5; time endings; targets HR');
    expect(preview.changes[1].summary).toContain('5× [Work');
    expect(preview.changes[1].summary).toContain('148–156 bpm');
    expect(preview.changes[2].summary).toContain('1 defined step, 0 repeat blocks; distance endings; targets none');
    expect((await db.collection('users').doc(uid).collection('scheduledWorkouts').get()).empty).toBe(true);

    const apply = () => applyTrainingChanges({ uid, connectionId, scopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: 'schedule' } }, deps);

    expect(preview.permissionMode).toBe('schedule');
    let result: Awaited<ReturnType<typeof applyTrainingChanges>>;

    if (chat) {
      const begun = await store.beginTurn(uid, chat.conversationId, undefined, undefined,
        'coordinate_free', false, true, true, true);

      if (begun.kind !== 'started') throw new Error('Expected an Assistant turn.');
      const createdAt = new Date(deps.now()).toISOString();
      await store.completeTurn(uid, begun, { id: 'question', role: 'user', createdAt, text: 'Save these two supplied workouts.' },
        { id: 'proposal', role: 'assistant', createdAt, text: 'Review the actual interval and easy-run prescriptions.' }, preview);
      const appApply = vi.fn(input => applyTrainingChanges(input, deps));

      const confirmed = await runApplyAssistantTrainingProposal({ proposalRef: preview.proposalRef, permissionMode: 'schedule',
        conversationId: chat.conversationId, confirm: true }, { auth: { uid }, app: { appId: 'synthetic-emulator-app' } },
      store, appApply);

      expect(confirmed.status).toBe('applied');
      expect(appApply).toHaveBeenCalledTimes(1);
      result = await appApply.mock.results[0].value;
      expect((await store.getActiveConversationState(uid)).pendingTrainingProposal).toBeUndefined();
    } else {
      result = await apply();
      await expect(apply()).resolves.toEqual(result);
    }

    const codec = {
      encode: (value: Record<string, unknown>, owner: string, connection: string) => encodeOpaqueValue('training_read', value, owner, connection),
      decode: (value: string, owner: string, connection: string) => decodeOpaqueValue('training_read', value, owner, connection, 'Training reference'),
    };

    const reads = createFirestoreTrainingReads(() => db);

    for (const [localKey, recipe] of [['intervals', intervals], ['collapsed', collapsed]] as const) {
      const reference = result.createdReferences.find(item => item.localKey === localKey)!.reference;

      const saved = await readTrainingPlans({ uid, connectionId, scopes, tool: 'get_planned_workout_v3',
        arguments: { workoutRef: reference } }, reads, codec, deps.now());

      expect(saved).toMatchObject({ workout: { structure: JSON.parse(JSON.stringify(recipe)) } });
    }

    expect((await db.collection('users').doc(uid).collection('trainingPlanState').doc('current').get()).get('activePlanId')).toBeNull();
    expect((await db.collection('users').doc(uid).collection('trainingDeliverySettings').get()).empty).toBe(true);
    expect(transport!.calls).toHaveLength(0);
  });

  it.each([
    { title: '25 km race', recipe: { ...structure, nodes: [{ ...structure.nodes[0], ending: { kind: 'distance', meters: 40233.6 } }] } },
    { title: '5 x 3 mins, HR 148–156 bpm', recipe: { ...structure, nodes: [{ kind: 'repeat', id: 'set', count: 5,
      steps: [{ ...structure.nodes[0], ending: { kind: 'time', seconds: 180 } }] }] } },
  ])('focused create rejects $title without persisting a proposal or requesting delivery', async ({ title, recipe }) => {
    await expect(previewCreatePlannedWorkout({ uid, connectionId: 'connection', scopes, arguments: {
      expectedScheduleRevision: 1, planRef: null, localDate: '2026-09-18', title, structure: recipe,
      delivery: { providers: ['garmin'], timeZone: 'Europe/Helsinki' },
    } }, deps)).rejects.toThrow('Prescription conflict');
    const user = db.collection('users').doc(uid);
    expect((await user.collection('trainingMcpProposals').get()).empty).toBe(true);
    expect((await user.collection('trainingDeliverySettings').get()).empty).toBe(true);
    expect(transport!.calls).toHaveLength(0);
  });

  it('rejects replaced contradictory recipes but permits unchanged legacy date edits and copies', async () => {
    const recipe = { ...structure, nodes: [{ ...structure.nodes[0], ending: { kind: 'distance' as const, meters: 8046.72 } }] };

    const preview = await previewCreatePlannedWorkout({ uid, connectionId: 'connection', scopes, arguments: {
      expectedScheduleRevision: 1, planRef: null, localDate: '2026-09-18', title: 'Easy run', structure: recipe,
    } }, deps);

    const applied = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: 'schedule' } }, deps);

    const user = db.collection('users').doc(uid);
    const doc = (await user.collection('scheduledWorkouts').get()).docs[0];
    // Seed pre-safeguard data in this synthetic account; never rewrite a production user's recipe.
    await doc.ref.update({ title: '5 x 3 mins steady' });
    const workoutRef = applied.createdReferences[0].reference;

    const change = { kind: 'update-workout', workout: { ref: workoutRef }, plan: null, localDate: '2026-09-19',
      title: '5 x 3 mins steady', structure: recipe };

    await expect(previewPlannedWorkoutV3Change({ uid, connectionId: 'connection', scopes, arguments: {
      expectedScheduleRevision: applied.scheduleRevision, change: { ...change,
        structure: { ...recipe, nodes: [{ ...recipe.nodes[0], ending: { kind: 'distance', meters: 1000 } }] } },
    } }, deps)).rejects.toThrow('Prescription conflict');
    expect((await doc.ref.get()).get('structure')).toEqual(recipe);

    const moved = await previewPlannedWorkoutV3Change({ uid, connectionId: 'connection', scopes, arguments: {
      expectedScheduleRevision: applied.scheduleRevision, change,
    } }, deps);

    const edited = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: moved.proposalRef, permissionMode: 'schedule' } }, deps);

    const copied = await previewTrainingChanges({ uid, connectionId: 'connection', scopes, arguments: {
      expectedScheduleRevision: edited.scheduleRevision, changes: [{ kind: 'copy-workout',
        sourceWorkout: { ref: workoutRef }, localKey: 'duplicate', plan: null, localDate: '2026-09-20' }],
    } }, deps);

    await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: copied.proposalRef, permissionMode: 'schedule' } }, deps);
    expect((await user.collection('scheduledWorkouts').get()).docs.map(item => item.get('structure'))).toEqual([recipe, recipe]);
    expect(transport!.calls).toHaveLength(0);
  });

  it('retains recipe, date extension, pool and early-Lap review within the frozen summary bound', async () => {
    const variants = [
      { kind: 'step', id: 'time', purpose: 'work', ending: { kind: 'time', seconds: 180, allowEarlyLap: true }, targets: [
        { kind: 'heart-rate', mode: 'absolute', minimumBpm: 148, maximumBpm: 156 },
        { kind: 'power', mode: 'absolute', minimumWatts: 100, maximumWatts: 200 },
      ] },
      { kind: 'step', id: 'distance', purpose: 'work', ending: { kind: 'distance', meters: 100, allowEarlyLap: true }, targets: [
        { kind: 'speed', mode: 'absolute', minimumMetersPerSecond: 2, maximumMetersPerSecond: 3, presentation: 'pace' },
        { kind: 'cadence', mode: 'absolute', minimumRpm: 80, maximumRpm: 90 },
      ] },
      { kind: 'step', id: 'energy', purpose: 'work', ending: { kind: 'kilojoules', kilojoules: 1 }, targets: [] },
      { kind: 'step', id: 'reps', purpose: 'work', ending: { kind: 'repetitions', repetitions: 5 }, targets: [] },
      { kind: 'step', id: 'manual', purpose: 'recovery', ending: { kind: 'manual' }, targets: [] },
    ];

    const recipe = parseWorkoutStructureV1({ version: 1, sport: ActivityTypes.Swimming,
      poolLength: { meters: 123.456789, presentation: 'yards' }, nodes: Array.from({ length: 100 }, (_, index) =>
        ({ ...variants[index % variants.length], id: `step-${index}` })) });

    const title = '界'.repeat(120);

    const setup = await previewPlannedWorkoutV3Change({ uid, connectionId: 'connection', scopes, arguments: {
      expectedScheduleRevision: 1, change: { kind: 'create-workout', localKey: 'swim', plan: null,
        localDate: '2026-09-18', title, structure: recipe },
    } }, deps);

    expect(setup.changes[0].summary.length).toBeLessThanOrEqual(500);

    const created = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: setup.proposalRef, permissionMode: 'schedule' } }, deps);

    const planPreview = await previewTrainingChanges({ uid, connectionId: 'connection', scopes, arguments: {
      expectedScheduleRevision: created.scheduleRevision, changes: [{ kind: 'create-plan', localKey: 'plan',
        name: 'Synthetic bound', startDate: '2026-09-18', endDate: '2026-09-19' }],
    } }, deps);

    const plan = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: planPreview.proposalRef, permissionMode: 'schedule' } }, deps);

    const edited = parseWorkoutStructureV1({ ...recipe, nodes: recipe.nodes.map((node, index) => {
      if (node.kind !== 'step' || !['time', 'distance'].includes(node.ending.kind)) return node;

      return { ...node, ending: { ...node.ending, allowEarlyLap: index === 0 } };
    }) });

    const preview = await previewPlannedWorkoutV3Change({ uid, connectionId: 'connection', scopes, arguments: {
      expectedScheduleRevision: plan.scheduleRevision, change: { kind: 'update-workout',
        workout: { ref: created.createdReferences[0].reference }, plan: { ref: plan.createdReferences[0].reference },
        localDate: '2026-09-20', title, structure: edited },
    } }, deps);

    const summary = preview.changes[0].summary;
    expect(summary.length).toBeLessThanOrEqual(500);
    expect(summary).toContain(title);
    expect(summary).toContain('100 defined steps, 0 repeat blocks');
    expect(summary).toContain('time/distance/energy/reps/Lap endings; targets HR/power/pace/speed/cadence');
    expect(summary).toContain('Extend plan range: 2026-09-18 to 2026-09-20');
    expect(summary).toContain('Selected pool length:');
    expect(summary).toContain('(yards presentation)');
    expect(summary).toContain('Early Lap: enabled on 1 timed/distance step. Removed from 39 previously enabled steps.');
    expect(transport!.calls).toHaveLength(0);
  });

  it('persists exact mixed target snapshots and their order through approved create/update and idempotent replay', async () => {
    const recipe = { ...structure, sport: ActivityTypes.Cycling, nodes: [{ kind: 'repeat', id: 'block', count: 3,
      steps: [{ ...structure.nodes[0], ending: { kind: 'time', seconds: 61.1234567890123 }, targets: [
        { kind: 'speed', mode: 'relative', presentation: 'pace', minimumPercent: 0, maximumPercent: 130.123456789,
          reference: { kind: 'threshold-speed', metersPerSecond: 3.1234567890123 } },
        { kind: 'cadence', mode: 'absolute', minimumRpm: 80.123456789, maximumRpm: 90.123456789 },
      ] }] }] };

    const preview = await previewTrainingChanges({ uid, connectionId: 'connection', scopes, arguments: {
      expectedScheduleRevision: 1, changes: [{ kind: 'create-workout', localKey: 'mixed', plan: null,
        localDate: '2026-09-18', title: 'Mixed targets', structure: recipe }] } }, deps);

    expect((await db.collection('users').doc(uid).collection('scheduledWorkouts').get()).empty).toBe(true);

    const scheduleInput = (proposalRef: string) => ({ ...statusInput(proposalRef),
      arguments: { proposalRef, permissionMode: 'schedule' } });

    const input = scheduleInput(preview.proposalRef);
    const created = await applyTrainingChanges(input, deps);
    expect(created.status).toBe('applied');
    expect(await applyTrainingChanges(input, deps)).toEqual(created);
    const user = db.collection('users').doc(uid);
    const saved = (await user.collection('scheduledWorkouts').get()).docs[0];
    expect(saved.get('structure')).toEqual(recipe);
    const step = recipe.nodes[0].steps[0];

    const edited = { ...recipe, nodes: [{ ...recipe.nodes[0], steps: [{ ...step, targets: [step.targets[1],
      { ...step.targets[0], minimumPercent: 90.123456789 }] }] }] };

    const update = await previewTrainingChanges({ uid, connectionId: 'connection', scopes, arguments: {
      expectedScheduleRevision: (await user.collection('trainingPlanState').doc('current').get()).get('revision'),
      changes: [{ kind: 'update-workout', workout: { ref: created.createdReferences[0].reference }, plan: null,
        localDate: '2026-09-18', title: 'Mixed targets edited', structure: edited }] } }, deps);

    expect((await saved.ref.get()).get('structure')).toEqual(recipe);
    expect((await applyTrainingChanges(scheduleInput(update.proposalRef), deps)).status).toBe('applied');
    expect((await saved.ref.get()).get('structure')).toEqual(edited);
    expect((await saved.ref.collection('revisions').get()).docs.map(doc => doc.get('snapshot.structure'))).toContainEqual(recipe);
    expect(JSON.stringify((await saved.ref.get()).get('structure'))).not.toMatch(/source|rangeMode|referenceValue/);
  });

  const missingGarminReplacementFixture = async () => {
    const garmin = new GarminHttpFixture();
    const synthetic = new GarminTrainingTransport(garmin.request, () => deps.now());
    const policy = productionDeliveryRuntime(db).transport('garmin', uid)!;
    deps.runtime.transport = provider => provider !== 'garmin' ? null : { ...policy,
      inspection: synthetic.inspection, execute: synthetic.execute.bind(synthetic), recover: synthetic.recover.bind(synthetic) };
    const created = await previewCreateAndSend();
    const applied = await applyTrainingChanges(statusInput(created.proposalRef), deps);
    const user = db.collection('users').doc(uid);

    const drain = async () => {
      for (let page = 0; page < 20; page++) if (!await reconcileTrainingDeliveryPage(deps.runtime, uid)) return;
      throw new Error('Unbounded fixture scan');
    };

    await drain();
    const ledger = (await user.collection('trainingDeliveryLedger').get()).docs[0].ref;
    await processTrainingDelivery(deps.runtime, uid, ledger.id); await drain();
    const original = (await ledger.get()).get('actual');
    expect(original).not.toBeNull();
    garmin.workouts.delete(original.ids.workout); garmin.schedules.delete(original.ids.schedule);
    const workout = (await user.collection('scheduledWorkouts').get()).docs[0].ref;
    const setting = (await user.collection('trainingDeliverySettings').get()).docs[0].ref;
    await trainingDeliveryCommand(deps.runtime, uid, { schemaVersion: 1, mutationId: randomUUID(), scope: 'workout',
      scopeId: workout.id, provider: 'garmin', action: 'check', expectedScheduleRevision: applied.scheduleRevision,
      expectedScopeRevision: 1, expectedSettingsRevision: (await setting.get()).get('revision') }, false);
    await drain(); await processTrainingVerification(deps.runtime, uid, ledger.id);
    expect((await ledger.get()).get('status')).toBe('needs_attention');

    const input = { uid, connectionId: 'connection', scopes: [TRAINING_PLANS_SCOPE, TRAINING_DELIVERY_WRITE_SCOPE], arguments: {
      workoutRef: applied.createdReferences.find(item => item.kind === 'workout')!.reference,
      expectedScheduleRevision: applied.scheduleRevision, expectedWorkoutRevision: 1 } };

    return { garmin, user, workout, setting, ledger, original, input, drain };
  };

  it('previews explicit Garmin replacement without HTTP, replays lost Apply replies, and creates only one replacement pair', async () => {
    const fixture = await missingGarminReplacementFixture();
    const before = fixture.garmin.calls.length;
    const originalWorkout = (await fixture.workout.get()).data();
    const preview = await previewGarminWorkoutReplacement(fixture.input, deps);
    expect(preview).toMatchObject({ permissionMode: 'delivery', requiresConfirmation: true,
      providerPreviews: [{ provider: 'garmin', action: 'replace', availability: 'ready' }] });
    expect(preview.summary).toContain('duplicate');
    expect(JSON.stringify(preview)).not.toContain(fixture.original.ids.workout);
    expect(JSON.stringify(preview)).not.toContain('fixture-account');
    expect(fixture.garmin.calls).toHaveLength(before);
    const applyInput = { ...fixture.input, arguments: { proposalRef: preview.proposalRef, permissionMode: 'delivery' } };
    // Discard the first reply, then recover through the public status tool.
    await applyTrainingChanges(applyInput, deps);
    const recovered = await getTrainingChangeStatus(applyInput, deps);
    expect(recovered).toMatchObject({ state: 'applied', result: { changes: [], providers: [{ provider: 'garmin', status: 'applied' }] } });
    await expect(applyTrainingChanges(applyInput, deps)).resolves.toEqual(recovered.result);
    expect(fixture.garmin.calls).toHaveLength(before);
    await fixture.drain();
    await Promise.all([processTrainingDelivery(deps.runtime, uid, fixture.ledger.id), processTrainingDelivery(deps.runtime, uid, fixture.ledger.id)]);
    await fixture.drain();
    expect(fixture.garmin.calls.filter(call => call.method === 'POST' && call.path.includes('workout'))).toHaveLength(2);
    expect(fixture.garmin.workouts.size).toBe(1); expect(fixture.garmin.schedules.size).toBe(1);
    expect((await fixture.workout.get()).data()).toEqual(originalWorkout);
    expect((await fixture.ledger.get()).get('status')).toBe('delivered');
  });

  it.each([true, false])('keeps Assistant replacement %s app-confirmed with delivery-only permission and no HTTP', async confirm => {
    const fixture = await missingGarminReplacementFixture();

    const store = createAssistantConversationStore({ db: () => db, now: () => new Date(deps.now()),
      createId: () => `assistant-${++sequence}` });

    const chat = await store.resetConversation(uid, 'coordinate_free', false, null, true, false, true);

    const begun = await store.beginTurn(uid, chat.conversationId, undefined, undefined,
      'coordinate_free', false, true, false, true);

    if (begun.kind !== 'started') throw new Error('Expected an Assistant turn.');
    const connectionId = `first-party-assistant-v1:${chat.conversationId}`;

    const preview = await previewGarminWorkoutReplacement({ ...fixture.input, connectionId, arguments: {
      ...fixture.input.arguments, workoutRef: encodeOpaqueValue('training_read', { kind: 'workout',
        id: fixture.workout.id, createdAtMs: (await fixture.workout.get()).get('createdAtMs') }, uid, connectionId) } }, deps);

    const createdAt = new Date(deps.now()).toISOString();
    await store.completeTurn(uid, begun, { id: 'request', role: 'user', createdAt,
      text: 'Create a replacement Garmin copy for my missing workout.' },
    { id: 'preview', role: 'assistant', createdAt, text: 'Review possible duplicates before confirming.' }, preview);
    const before = fixture.garmin.calls.length;
    const apply = vi.fn(input => applyTrainingChanges(input, deps));

    const result = await runApplyAssistantTrainingProposal({ proposalRef: preview.proposalRef,
      permissionMode: 'delivery', conversationId: chat.conversationId, confirm },
    { auth: { uid }, app: { appId: 'synthetic-emulator-app' } }, store, apply);

    expect(result.status).toBe(confirm ? 'applied' : 'dismissed');
    expect(apply).toHaveBeenCalledTimes(confirm ? 1 : 0);
    expect(fixture.garmin.calls).toHaveLength(before);
    expect((await fixture.ledger.get()).get('repair.manualReplacement')).toBe(confirm ? true : undefined);
  });

  it('cannot authorize two replacements from competing reviews of the same evidence', async () => {
    const fixture = await missingGarminReplacementFixture();
    const first = await previewGarminWorkoutReplacement(fixture.input, deps);
    const second = await previewGarminWorkoutReplacement(fixture.input, deps);

    const apply = (proposalRef: string) => applyTrainingChanges({ ...fixture.input,
      arguments: { proposalRef, permissionMode: 'delivery' } }, deps);

    expect((await apply(first.proposalRef)).providers[0].status).toBe('applied');
    expect((await apply(second.proposalRef)).providers[0].status).toBe('blocked');
    await fixture.drain(); await processTrainingDelivery(deps.runtime, uid, fixture.ledger.id);
    expect(fixture.garmin.calls.filter(call => call.method === 'POST' && call.path.includes('workout'))).toHaveLength(2);
  });

  it('does not preview expired Check evidence or a past workout', async () => {
    const fixture = await missingGarminReplacementFixture();
    const later = deps.now() + 2 * 86_400_000; deps.now = deps.runtime.now = () => later;
    const before = fixture.garmin.calls.length;
    await expect(previewGarminWorkoutReplacement(fixture.input, deps)).rejects.toThrow();
    expect(fixture.garmin.calls).toHaveLength(before);
  });

  it.each(['owner', 'connection', 'read-grant', 'delivery-grant', 'schedule-revision', 'workout-revision'] as const)(
    'rejects replacement preview with mismatched %s authority', async changed => {
      const fixture = await missingGarminReplacementFixture();
      const input = { ...fixture.input, arguments: { ...fixture.input.arguments } };

      if (changed === 'owner') input.uid = 'another-synthetic-owner';

      if (changed === 'connection') input.connectionId = 'another-connection';

      if (changed === 'read-grant') input.scopes = [TRAINING_DELIVERY_WRITE_SCOPE];

      if (changed === 'delivery-grant') input.scopes = [TRAINING_PLANS_SCOPE];

      if (changed === 'schedule-revision') input.arguments.expectedScheduleRevision++;

      if (changed === 'workout-revision') input.arguments.expectedWorkoutRevision++;
      const before = fixture.garmin.calls.length;
      await expect(previewGarminWorkoutReplacement(input, deps)).rejects.toThrow();
      expect(fixture.garmin.calls).toHaveLength(before);
    });

  it.each(['grant', 'evidence', 'account', 'epoch', 'generation', 'expired', 'stop', 'completion', 'restore', 'pro'] as const)(
    'rejects stale replacement Apply when %s changes after review without HTTP', async changed => {
      const fixture = await missingGarminReplacementFixture();
      const preview = await previewGarminWorkoutReplacement(fixture.input, deps);

      if (changed === 'grant') await fixture.user.collection('mcpConnections').doc('connection').update({ grantId: 'changed-grant' });

      if (changed === 'evidence') await fixture.ledger.update({ 'verification.checkedAtMs': deps.now() + 1 });

      if (['account', 'epoch', 'generation'].includes(changed)) deps.runtime.connection = async () => ({ state: 'connected',
        destinationKey: changed === 'account' ? 'new-account' : 'fixture-account', epoch: changed === 'epoch' ? 1 : 0,
        generation: changed === 'generation' ? 'new-generation' : 'connection-1' });

      if (changed === 'expired') { const later = deps.now() + 16 * 60_000; deps.now = deps.runtime.now = () => later; }

      if (changed === 'stop') await trainingDeliveryCommand(deps.runtime, uid, { schemaVersion: 1, mutationId: randomUUID(),
        scope: 'workout', scopeId: fixture.workout.id, provider: 'garmin', action: 'stop',
        expectedScheduleRevision: fixture.input.arguments.expectedScheduleRevision, expectedScopeRevision: 1,
        expectedSettingsRevision: (await fixture.setting.get()).get('revision') }, false);

      if (changed === 'completion') await fixture.workout.update({ lifecycle: 'completed' });

      if (changed === 'restore') await fixture.user.collection('trainingPlanState').doc('current')
        .collection('planDeletionLocks').doc('synthetic-lock').set({ test: true });

      if (changed === 'pro') deps.runtime.hasPro = async () => false;
      const before = fixture.garmin.calls.length;

      const outcome = await applyTrainingChanges({ ...fixture.input,
        arguments: { proposalRef: preview.proposalRef, permissionMode: 'delivery' } }, deps)
        .then(result => ({ result, error: null }), error => ({ result: null, error }));

      if (outcome.result) expect(outcome.result.providers[0]?.status).toBe('blocked');
      else expect(outcome.error).toBeInstanceOf(Error);
      expect(fixture.garmin.calls).toHaveLength(before);
      expect((await fixture.ledger.get()).get('repair.manualReplacement')).toBeUndefined();
    });

  it.each([true, false])('retains the confirmed %s Assistant outcome through a concurrent follow-up without transport calls', async confirm => {
    const store = createAssistantConversationStore({ db: () => db, now: () => new Date(deps.now()),
      createId: () => `assistant-${++sequence}` });

    const chat = await store.resetConversation(uid, 'coordinate_free', false, null, true, true, true);
    const connectionId = `first-party-assistant-v1:${chat.conversationId}`;

    const begun = await store.beginTurn(uid, chat.conversationId, undefined, undefined,
      'coordinate_free', false, true, true, true);

    if (begun.kind !== 'started') throw new Error('Expected an Assistant turn.');

    const preview = await previewCreatePlannedWorkout({ uid, connectionId, scopes, arguments: {
      expectedScheduleRevision: 1, planRef: null, localDate: '2026-09-18', title: 'Tomorrow recovery run', structure,
      delivery: { providers: ['garmin'], timeZone: 'Europe/Helsinki' },
    } }, deps);

    const createdAt = new Date(deps.now()).toISOString();
    await store.completeTurn(uid, begun, { id: 'question', role: 'user', createdAt,
      text: 'Create a workout for tomorrow and send it to Garmin.' },
    { id: 'proposal', role: 'assistant', createdAt, text: 'Review the proposal before adding it.' }, preview);

    const following = await store.beginTurn(uid, chat.conversationId, undefined, undefined,
      'coordinate_free', false, true, true, true);

    if (following.kind !== 'started') throw new Error('Expected a follow-up turn.');
    const apply = vi.fn(input => applyTrainingChanges(input, deps));

    const result = await runApplyAssistantTrainingProposal({ proposalRef: preview.proposalRef,
      permissionMode: preview.permissionMode, conversationId: chat.conversationId, confirm },
    { auth: { uid }, app: { appId: 'synthetic-emulator-app' } }, store, apply);

    expect(result.status).toBe(confirm ? 'applied' : 'dismissed');
    expect(apply).toHaveBeenCalledTimes(confirm ? 1 : 0);
    expect((await db.collection('users').doc(uid).collection('scheduledWorkouts').get()).size).toBe(confirm ? 1 : 0);
    expect(transport?.calls).toEqual([]);
    await store.completeTurn(uid, following, { id: 'follow-up', role: 'user', createdAt, text: 'What about tomorrow?' },
      { id: 'answer', role: 'assistant', createdAt, text: 'Use the current schedule and readiness.' });
    const state = await store.getActiveConversationState(uid);
    expect(state.pendingTrainingProposal).toBeUndefined();
    const confirmation = state.conversation?.messages[1].evidence?.[0];
    expect(confirmation).toMatchObject({ toolName: 'assistant_training_confirmation', summary: confirm
      ? 'Confirmed Training change: applied.' : 'Dismissed. Nothing was applied.' });
    expect(confirmation?.facts).toContainEqual({ label: 'Service requests', value: confirm ? 'garmin: applied (1)' : 'None' });
    expect(JSON.stringify(confirmation)).not.toContain(preview.proposalRef);
    expect(state.conversation?.expiresAt).toBe(chat.expiresAt);
  });

  it('recovers a lost final response for all 25 changes without repeating source, intent or provider creates', async () => {
    const wahoo = new WahooHttpFixture();
    deps.runtime.transport = provider => provider === 'wahoo' ? new WahooTrainingTransport(wahoo.request, deps.now) : null;
    const connection = deps.runtime.connection;
    deps.runtime.connection = async (...args) => {
      await new Promise(resolve => setTimeout(resolve, 5));

      return connection(...args);
    };

    const creates = Array.from({ length: 13 }, (_, index) => ({ kind: 'create-workout', localKey: `run-${index}`,
      plan: null, localDate: '2026-09-18', title: `Synthetic response-loss ${index}`, structure }));

    const sends = Array.from({ length: 12 }, (_, index) => ({ kind: 'provider-delivery', targetType: 'workout',
      target: { localKey: `run-${index}` }, providers: ['wahoo'], action: 'send', timeZone: 'Europe/Helsinki' }));

    const preview = await previewTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: 1, changes: [...creates, ...sends] } }, deps);

    const input = statusInput(preview.proposalRef);
    const user = db.collection('users').doc(uid);
    await expect(getTrainingChangeStatus(input, deps)).resolves.toMatchObject({ state: 'not_started', result: null });
    let responseLost = false;

    const interruptedDb = {
      collection: (id: string) => db.collection(id), getAll: db.getAll.bind(db),
      runTransaction: async (handler: (transaction: FirebaseFirestore.Transaction) => Promise<unknown>,
        options?: FirebaseFirestore.ReadOnlyTransactionOptions) => {
        const result = await db.runTransaction(handler, options);
        if (options?.readOnly && !responseLost) {
          responseLost = true;
          throw new Error('synthetic post-commit response loss');
        }
        return result;
      },
    } as unknown as Firestore;

    await expect(applyTrainingChanges(input, { ...deps, db: interruptedDb })).rejects.toThrow('post-commit response loss');
    const recovered = await getTrainingChangeStatus(input, deps);
    expect(recovered).toMatchObject({ state: 'applied', recordedChangeCount: 13, recordedProviderCount: 12,
      retryAfterSeconds: null, result: { status: 'applied', changes: expect.any(Array), providers: expect.any(Array) } });
    expect(recovered.result!.createdReferences).toHaveLength(13);
    // Opaque encrypted references can contain "uid" by chance. The strict schema checks actual fields recursively.
    expect(TRAINING_CHANGE_STATUS_OUTPUT.parse(recovered)).toEqual(recovered);
    const proposal = (await user.collection('trainingMcpProposals').get()).docs[0];
    const beforeStatusRead = proposal.data();
    await expect(getTrainingChangeStatus(input, deps)).resolves.toEqual(recovered);
    expect((await proposal.ref.get()).data()).toEqual(beforeStatusRead);
    await expect(applyTrainingChanges(input, deps)).resolves.toEqual(recovered.result);
    expect((await user.collection('scheduledWorkouts').get()).size).toBe(13);
    expect((await user.collection('trainingDeliverySettings').get()).size).toBe(12);
    expect(wahoo.calls).toHaveLength(0); // Apply records intents; provider HTTP belongs to workers.

    for (let page = 0; page < 20 && await reconcileTrainingDeliveryPage(deps.runtime, uid); page++) { /* drain */ }

    const ledgers = (await user.collection('trainingDeliveryLedger').get()).docs;
    expect(ledgers).toHaveLength(12);

    for (const ledger of ledgers) {
      await processTrainingDelivery(deps.runtime, uid, ledger.id);
      await processTrainingDelivery(deps.runtime, uid, ledger.id);
    }

    expect(wahoo.calls.filter(call => call.method === 'POST')).toHaveLength(24);
  }, 60_000);

  it('reports independent partial acceptance without retrying a blocked destination', async () => {
    const preview = await previewTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: 1, changes: [
        { kind: 'create-workout', localKey: 'run', plan: null, localDate: '2026-09-18', title: 'Partial run', structure },
        { kind: 'provider-delivery', targetType: 'workout', target: { localKey: 'run' },
          providers: ['garmin', 'wahoo'], action: 'send', timeZone: 'Europe/Helsinki' },
      ] } }, deps);

    const input = statusInput(preview.proposalRef);
    const result = await applyTrainingChanges(input, deps);
    expect(result.status).toBe('partially_applied');
    await expect(getTrainingChangeStatus(input, deps)).resolves.toMatchObject({ state: 'partially_applied', result });
    expect((await db.collection('users').doc(uid).collection('trainingDeliverySettings').get()).size).toBe(1);
  });

  it('serializes concurrent apply attempts and lets status reads observe progress without taking the lease', async () => {
    const preview = await previewCreateAndSend();
    const input = statusInput(preview.proposalRef);
    const connection = deps.runtime.connection;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let started!: () => void;
    const entered = new Promise<void>(resolve => { started = resolve; });
    deps.runtime.connection = async (...args) => {
      started();
      await gate;

      return connection(...args);
    };

    const first = applyTrainingChanges(input, deps);

    try {
      await entered;
      await expect(getTrainingChangeStatus(input, deps)).resolves.toMatchObject({ state: 'applying',
        recordedChangeCount: 1, recordedProviderCount: 0, result: null });
      await expect(applyTrainingChanges(input, deps)).rejects.toThrow('already being applied');
    } finally { release(); }

    const result = await first;
    await expect(getTrainingChangeStatus(input, deps)).resolves.toMatchObject({ state: 'applied', result });
    await expect(applyTrainingChanges(input, deps)).resolves.toEqual(result);
    const user = db.collection('users').doc(uid);
    expect((await user.collection('scheduledWorkouts').get()).size).toBe(1);
    expect((await user.collection('trainingDeliverySettings').get()).size).toBe(1);
    expect(transport!.calls).toHaveLength(0);
  });

  it('fails closed for malformed checkpoints and expired terminal receipts', async () => {
    const preview = await previewCreateAndSend();
    const input = statusInput(preview.proposalRef);
    const proposal = (await db.collection('users').doc(uid).collection('trainingMcpProposals').get()).docs[0];
    const original = proposal.data();

    for (const patch of [{ leaseUntilMs: 'not-an-instant' }, { nextScheduleOperation: -1 },
      { requiredScopes: [TRAINING_PLANS_SCOPE] }, { status: 'applied' }, { changeResults: [null] },
      { providerResults: [{ provider: 'private-invalid-field' }] }]) {
      await proposal.ref.set({ ...original, ...patch });
      await expect(getTrainingChangeStatus(input, deps)).rejects.toThrow();
    }

    await proposal.ref.set(original);
    await applyTrainingChanges(input, deps);
    const terminal = (await proposal.ref.get()).data()!;
    await proposal.ref.update({ result: { ...terminal.result, proposalRef: 'another-proposal' } });
    await expect(getTrainingChangeStatus(input, deps)).rejects.toThrow('safely');
    await proposal.ref.set(terminal);
    deps.now = () => terminal.expireAt.toMillis();
    await expect(getTrainingChangeStatus(input, deps)).rejects.toThrow('unavailable');
  });

  it('does not interpret an active or abandoned apply checkpoint as an unapplied proposal', async () => {
    const preview = await previewCreateAndSend();
    const input = statusInput(preview.proposalRef);
    const proposal = (await db.collection('users').doc(uid).collection('trainingMcpProposals').get()).docs[0];
    await proposal.ref.update({ status: 'applying', approvedAtMs: deps.now(), leaseUntilMs: deps.now() + 60_000 });
    await expect(getTrainingChangeStatus(input, deps)).resolves.toMatchObject({ state: 'applying', result: null,
      recordedChangeCount: 0, recordedProviderCount: 0, retryAfterSeconds: 60 });
    await expect(applyTrainingChanges(input, deps)).rejects.toThrow('already being applied');
    await proposal.ref.update({ leaseUntilMs: deps.now() - 1 });
    await expect(getTrainingChangeStatus(input, deps)).resolves.toMatchObject({ state: 'interrupted', result: null });
    await proposal.ref.update({ cancelledAtMs: deps.now(), leaseUntilMs: deps.now() + 60_000 });
    await expect(getTrainingChangeStatus(input, deps)).resolves.toMatchObject({ state: 'cancelled',
      result: null, retryAfterSeconds: null });
    await expect(applyTrainingChanges(input, deps)).rejects.toThrow('cancelled');
    expect((await db.collection('users').doc(uid).collection('scheduledWorkouts').get()).empty).toBe(true);
  });

  it('fences recovery reads by owner, exact connection, original grants and account deletion', async () => {
    const preview = await previewCreateAndSend();
    const input = statusInput(preview.proposalRef);
    const user = db.collection('users').doc(uid);
    await expect(getTrainingChangeStatus({ ...input, uid: 'another-owner' }, deps)).rejects.toThrow();
    await expect(getTrainingChangeStatus({ ...input, connectionId: 'another-connection' }, deps)).rejects.toThrow();
    await expect(getTrainingChangeStatus({ ...input, scopes: [TRAINING_PLANS_SCOPE] }, deps)).rejects.toThrow();
    await expect(getTrainingChangeStatus({ ...input, arguments: { ...input.arguments, permissionMode: 'schedule' } }, deps))
      .rejects.toThrow('permission mode');
    await user.collection('mcpConnections').doc('connection').update({ grantId: 'replacement-grant' });
    await expect(getTrainingChangeStatus(input, deps)).rejects.toThrow('grant changed');
    await user.collection('mcpConnections').doc('connection').update({ grantId: 'grant-1', revokedAtMs: deps.now() });
    await expect(getTrainingChangeStatus(input, deps)).rejects.toThrow('no longer');
    await user.collection('mcpConnections').doc('connection').update({ revokedAtMs: null });
    const proposal = (await user.collection('trainingMcpProposals').get()).docs[0];
    await proposal.ref.update({ expiresAtMs: deps.now() - 1 });
    await expect(getTrainingChangeStatus(input, deps)).resolves.toMatchObject({ state: 'expired', result: null });
    await expect(applyTrainingChanges(input, deps)).rejects.toThrow('expired');
    await user.delete(); // Synthetic emulator-only owner; child records cannot authorize reads.
    await expect(getTrainingChangeStatus(input, deps)).rejects.toThrow('unavailable or being deleted');
  });

  it('does not preview a mixed schedule while a full-prescription restore is staged', async () => {
    await db.collection('users').doc(uid).collection('trainingPlanState').doc('current')
      .collection('planDeletionLocks').doc('_bulk_restore').set({ phase: 'applying' });
    await expect(previewTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: 1, changes: [
        { kind: 'create-workout', localKey: 'deferred', plan: null, localDate: '2026-09-18',
          title: 'Deferred run', structure },
      ] } }, deps))
      .rejects.toMatchObject({ code: 'failed-precondition' });
  });

  const prepareOversizedShift = async (connectionId = 'connection', grantedScopes = scopes,
    includeRename = false) => {
    const user = db.collection('users').doc(uid);
    await user.collection('trainingPlanState').doc('current').update({ activePlanId: 'bulk-plan',
      currentWorkoutCount: 400 });
    const planRef = user.collection('trainingPlans').doc('bulk-plan');
    await planRef.set({ schemaVersion: 1, id: 'bulk-plan', name: 'Approved bulk shift', lifecycle: 'active',
      startLocalDate: '2026-10-01', endLocalDate: '2026-10-31', revision: 1, lastCheckpointRevision: 1,
      workoutCount: 400, createdAtMs: 1, updatedAtMs: 1 });

    for (let offset = 0; offset < 400; offset += 100) {
      const batch = db.batch();

      for (let index = offset; index < offset + 100; index += 1) {
        const id = `bulk-${`${index}`.padStart(3, '0')}`;

        const nodes = Array.from({ length: 100 }, (_, step) => ({ kind: 'step', id: `step-${step}`,
          purpose: 'work', ending: { kind: 'time', seconds: 30 }, targets: [],
          note: Array.from({ length: 3 }, (_, part) => createHash('sha256')
            .update(`${index}:${step}:${part}`).digest('hex')).join(''),
        }));

        batch.set(user.collection('scheduledWorkouts').doc(id), { schemaVersion: 1, id, planId: 'bulk-plan',
          localDate: '2026-10-02', lifecycle: 'planned', title: `Bulk workout ${index}`,
          structure: { version: 1, sport: ActivityTypes.Running, nodes },
          revision: 1, createdAtMs: 1, updatedAtMs: 1 });
      }

      await batch.commit();
    }

    const plan = encodeOpaqueValue('training_read', { kind: 'plan', id: 'bulk-plan', createdAtMs: 1 }, uid, connectionId);

    const preview = await previewTrainingChanges({ uid, connectionId, scopes: grantedScopes,
      arguments: { expectedScheduleRevision: 1, changes: [
        { kind: 'shift-plan', plan: { ref: plan }, days: 1 },
        ...(includeRename ? [{ kind: 'rename-plan', plan: { ref: plan }, name: 'After staged shift' }] : []),
      ] } }, deps);

    if (connectionId.startsWith('first-party-assistant-v1:')) {
      await user.collection('assistantConversations').doc('active').update({ pendingTrainingProposal: preview });
    }

    return { user, planRef, preview };
  };

  const interruptOversizedShift = async (planRef: FirebaseFirestore.DocumentReference, proposalRef: string,
    connectionId = 'connection', grantedScopes = scopes) => {
    const revisionRef = planRef.collection('revisions').doc('0000000002');
    let interrupted = false;

    const interruptedDb = {
      collection: (id: string) => db.collection(id),
      runTransaction: async (handler: (transaction: FirebaseFirestore.Transaction) => Promise<unknown>) => {
        const result = await db.runTransaction(handler);
        if (!interrupted && !(await revisionRef.collection('chunks').limit(1).get()).empty
          && !(await revisionRef.get()).exists) {
          interrupted = true;
          throw new Error('synthetic lost MCP shift stage response');
        }
        return result;
      },
    } as unknown as Firestore;

    await expect(applyTrainingChanges({ uid, connectionId, scopes: grantedScopes,
      arguments: { proposalRef, permissionMode: 'schedule' } },
    { ...deps, db: interruptedDb })).rejects.toThrow('Retry the same approved change');
    expect(interrupted).toBe(true);

    return revisionRef;
  };

  it('applies an approved oversized plan shift without losing the proposal authority boundary', async () => {
    const { user, planRef, preview } = await prepareOversizedShift();

    const result = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: 'schedule' } }, deps);

    expect(result.status).toBe('applied');
    expect((await planRef.get()).data()).toMatchObject({ revision: 2, startLocalDate: '2026-10-02' });
    expect((await user.collection('scheduledWorkouts').doc('bulk-399').get()).data())
      .toMatchObject({ revision: 2, localDate: '2026-10-03' });
  }, 120_000);

  it('starts the recovery lease at approval time, not at the older preview timestamp', async () => {
    const { user, preview } = await prepareOversizedShift();

    const lockRef = user.collection('trainingPlanState').doc('current')
      .collection('planDeletionLocks').doc('_bulk_shift');

    let acquired: { createdAtMs: number; nextAttemptAtMs: number } | null = null;

    const interruptedDb = {
      collection: (id: string) => db.collection(id),
      runTransaction: async (handler: (transaction: FirebaseFirestore.Transaction) => Promise<unknown>) => {
        const result = await db.runTransaction(handler);
        const lock = await lockRef.get();
        if (!acquired && lock.exists) {
          acquired = { createdAtMs: lock.get('createdAtMs'), nextAttemptAtMs: lock.get('nextAttemptAtMs') };
          throw new Error('synthetic lost lock response');
        }
        return result;
      },
    } as unknown as Firestore;

    await expect(applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: 'schedule' } },
    { ...deps, db: interruptedDb })).rejects.toThrow('Retry the same approved change');
    expect(acquired).not.toBeNull();
    expect(acquired!.createdAtMs).toBe(deps.now());
    expect(acquired!.nextAttemptAtMs).toBeGreaterThan(Date.now() + BULK_SHIFT_LEASE_MS - 60_000);
    expect(await processTrainingBulkShift(db, lockRef, acquired!.nextAttemptAtMs + 1)).toBe(true);
    expect((await lockRef.get()).exists).toBe(false);
  }, 120_000);

  it('cancels unpublished MCP shift staging after the connection grant is revoked', async () => {
    const { user, planRef, preview } = await prepareOversizedShift();
    const revisionRef = await interruptOversizedShift(planRef, preview.proposalRef);
    expect((await planRef.get()).get('revision')).toBe(1);

    const lockRef = user.collection('trainingPlanState').doc('current')
      .collection('planDeletionLocks').doc('_bulk_shift');

    const dueAtMs = (await lockRef.get()).get('nextAttemptAtMs') as number;
    await user.collection('mcpConnections').doc('connection').update({ revokedAtMs: dueAtMs });
    expect(await reconcileTrainingBulkShifts(db, dueAtMs + 1)).toEqual({ scanned: 1, completed: 0, failed: 0 });
    expect((await lockRef.get()).exists).toBe(false);
    expect((await revisionRef.get()).exists).toBe(false);
    expect((await revisionRef.collection('chunks').limit(1).get()).empty).toBe(true);
    expect((await planRef.get()).data()).toMatchObject({ revision: 1, startLocalDate: '2026-10-01' });
    expect((await user.collection('scheduledWorkouts').doc('bulk-399').get()).data())
      .toMatchObject({ revision: 1, localDate: '2026-10-02' });
    await user.collection('mcpConnections').doc('connection').update({ revokedAtMs: null });
    await expect(applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: 'schedule' } }, deps))
      .rejects.toThrow('cancelled');
  }, 120_000);

  it('cancels unpublished MCP shift staging when its approved proposal expires', async () => {
    const { user, planRef, preview } = await prepareOversizedShift();
    const revisionRef = await interruptOversizedShift(planRef, preview.proposalRef);

    const lockRef = user.collection('trainingPlanState').doc('current')
      .collection('planDeletionLocks').doc('_bulk_shift');

    const dueAtMs = (await lockRef.get()).get('nextAttemptAtMs') as number;
    const proposals = await user.collection('trainingMcpProposals').get();
    expect(proposals.size).toBe(1);
    await proposals.docs[0].ref.update({ expiresAtMs: dueAtMs });
    expect(await reconcileTrainingBulkShifts(db, dueAtMs + 1)).toEqual({ scanned: 1, completed: 0, failed: 0 });
    expect((await lockRef.get()).exists).toBe(false);
    expect((await revisionRef.collection('chunks').limit(1).get()).empty).toBe(true);
    expect((await planRef.get()).get('revision')).toBe(1);
  }, 120_000);

  it('does not revive an expired staged approval on a late direct retry', async () => {
    const { user, planRef, preview } = await prepareOversizedShift();
    const revisionRef = await interruptOversizedShift(planRef, preview.proposalRef);
    const proposal = (await user.collection('trainingMcpProposals').get()).docs[0];
    const approvedAtMs = deps.now();
    await proposal.ref.update({ status: 'applying', leaseUntilMs: approvedAtMs + 30_000,
      expiresAtMs: approvedAtMs + 60_000 });
    deps = { ...deps, now: () => approvedAtMs + 120_000 };

    const lockRef = user.collection('trainingPlanState').doc('current')
      .collection('planDeletionLocks').doc('_bulk_shift');

    await expect(applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: 'schedule' } }, deps))
      .rejects.toThrow('lost its permission or expired');
    expect((await lockRef.get()).exists).toBe(false);
    expect((await revisionRef.collection('chunks').limit(1).get()).empty).toBe(true);
    expect((await planRef.get()).get('revision')).toBe(1);
    expect((await proposal.ref.get()).get('cancelledAtMs')).toBeTypeOf('number');
  }, 120_000);

  it('cancels unpublished MCP shift staging when its stored proposal is malformed', async () => {
    const { user, planRef, preview } = await prepareOversizedShift();
    const revisionRef = await interruptOversizedShift(planRef, preview.proposalRef);

    const lockRef = user.collection('trainingPlanState').doc('current')
      .collection('planDeletionLocks').doc('_bulk_shift');

    const dueAtMs = (await lockRef.get()).get('nextAttemptAtMs') as number;
    const proposals = await user.collection('trainingMcpProposals').get();
    expect(proposals.size).toBe(1);
    await proposals.docs[0].ref.update({ scheduleRequests: [{ index: 0, request: null }] });
    expect(await reconcileTrainingBulkShifts(db, dueAtMs + 1)).toEqual({ scanned: 1, completed: 0, failed: 0 });
    expect((await lockRef.get()).exists).toBe(false);
    expect((await revisionRef.collection('chunks').limit(1).get()).empty).toBe(true);
    expect((await planRef.get()).get('revision')).toBe(1);
  }, 120_000);

  it('cancels an unpublished Assistant shift when its in-app confirmation changes', async () => {
    const user = db.collection('users').doc(uid);
    await user.collection('assistantConversations').doc('active').set({ conversationId: 'chat-1',
      trainingPlansEnabled: true, trainingPlanChangesEnabled: true, trainingDeliveryEnabled: false });
    const assistantScopes = [TRAINING_PLANS_SCOPE, TRAINING_PLANS_WRITE_SCOPE];
    const connectionId = 'first-party-assistant-v1:chat-1';
    const { planRef, preview } = await prepareOversizedShift(connectionId, assistantScopes);
    const revisionRef = await interruptOversizedShift(planRef, preview.proposalRef, connectionId, assistantScopes);

    const lockRef = user.collection('trainingPlanState').doc('current')
      .collection('planDeletionLocks').doc('_bulk_shift');

    const dueAtMs = (await lockRef.get()).get('nextAttemptAtMs') as number;
    await user.collection('assistantConversations').doc('active')
      .update({ pendingTrainingProposal: { proposalRef: 'newer-proposal' } });
    expect(await reconcileTrainingBulkShifts(db, dueAtMs + 1)).toEqual({ scanned: 1, completed: 0, failed: 0 });
    expect((await lockRef.get()).exists).toBe(false);
    expect((await revisionRef.collection('chunks').limit(1).get()).empty).toBe(true);
    expect((await planRef.get()).get('revision')).toBe(1);
    await user.collection('assistantConversations').doc('active')
      .update({ pendingTrainingProposal: preview });
    await expect(applyTrainingChanges({ uid, connectionId, scopes: assistantScopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: 'schedule' } }, deps))
      .rejects.toThrow('cancelled');
  }, 120_000);

  it('resumes an interrupted approved MCP shift once and replays its result', async () => {
    const { user, planRef, preview } = await prepareOversizedShift();
    const revisionRef = await interruptOversizedShift(planRef, preview.proposalRef);

    const lockRef = user.collection('trainingPlanState').doc('current')
      .collection('planDeletionLocks').doc('_bulk_shift');

    const dueAtMs = (await lockRef.get()).get('nextAttemptAtMs') as number;
    expect(await reconcileTrainingBulkShifts(db, dueAtMs + 1)).toEqual({ scanned: 1, completed: 1, failed: 0 });
    expect((await lockRef.get()).exists).toBe(false);
    expect((await revisionRef.get()).exists).toBe(true);

    const result = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: 'schedule' } }, deps);

    expect(result.status).toBe('applied');
    expect((await planRef.get()).data()).toMatchObject({ revision: 2, startLocalDate: '2026-10-02' });
    expect((await user.collection('scheduledWorkouts').doc('bulk-399').get()).data())
      .toMatchObject({ revision: 2, localDate: '2026-10-03' });
    expect((await revisionRef.collection('chunks').get()).empty).toBe(false);
    expect((await planRef.collection('revisions').get()).size).toBe(1);
  }, 120_000);

  it('resumes its own staged lock on a direct approved retry before the worker runs', async () => {
    const { user, planRef, preview } = await prepareOversizedShift('connection', scopes, true);

    const otherPreview = await previewTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: 1, changes: [{ kind: 'rename-plan',
        plan: { ref: encodeOpaqueValue('training_read', { kind: 'plan', id: 'bulk-plan', createdAtMs: 1 },
          uid, 'connection') }, name: 'Unrelated proposal' }] } }, deps);

    const revisionRef = await interruptOversizedShift(planRef, preview.proposalRef);

    const lockRef = user.collection('trainingPlanState').doc('current')
      .collection('planDeletionLocks').doc('_bulk_shift');

    await expect(applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: otherPreview.proposalRef, permissionMode: 'schedule' } }, deps))
      .rejects.toThrow('in progress');
    expect((await planRef.get()).get('name')).toBe('Approved bulk shift');

    const result = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: 'schedule' } }, deps);

    expect(result.status).toBe('applied');
    expect(result.changes.map(change => change.kind)).toEqual(['shift-plan', 'rename-plan']);
    expect((await lockRef.get()).exists).toBe(false);
    expect((await revisionRef.get()).exists).toBe(true);
    expect((await planRef.get()).data()).toMatchObject({ revision: 3,
      name: 'After staged shift', startLocalDate: '2026-10-02' });
    expect((await planRef.collection('revisions').get()).size).toBe(2);
  }, 120_000);

  it('continues later approved proposal changes after the worker finishes a staged shift', async () => {
    const { user, planRef, preview } = await prepareOversizedShift('connection', scopes, true);
    await interruptOversizedShift(planRef, preview.proposalRef);

    const lockRef = user.collection('trainingPlanState').doc('current')
      .collection('planDeletionLocks').doc('_bulk_shift');

    const dueAtMs = (await lockRef.get()).get('nextAttemptAtMs') as number;
    expect(await reconcileTrainingBulkShifts(db, dueAtMs + 1)).toEqual({ scanned: 1, completed: 1, failed: 0 });
    expect((await planRef.get()).data()).toMatchObject({ revision: 2,
      name: 'Approved bulk shift', startLocalDate: '2026-10-02' });

    const result = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: 'schedule' } }, deps);

    expect(result.status).toBe('applied');
    expect(result.changes).toEqual([
      expect.objectContaining({ kind: 'shift-plan', status: 'applied' }),
      expect.objectContaining({ kind: 'rename-plan', status: 'applied' }),
    ]);
    expect((await planRef.get()).data()).toMatchObject({ revision: 3,
      name: 'After staged shift', startLocalDate: '2026-10-02' });
    expect((await planRef.collection('revisions').get()).size).toBe(2);
  }, 120_000);

  it('fences a conflicting edit and lets only one worker publish an approved MCP shift', async () => {
    const { user, planRef, preview } = await prepareOversizedShift();
    await interruptOversizedShift(planRef, preview.proposalRef);
    await expect(mutateTrainingScheduleForUser(uid, {
      mutationId: 'conflicting-mcp-shift-rename',
      expectedRevisions: [{ scope: 'state', id: 'current', revision: 1 },
        { scope: 'plan', id: 'bulk-plan', revision: 1 }],
      operation: { kind: 'rename-plan', planId: 'bulk-plan', name: 'Must wait for shift' },
    }, { db, nowMs: deps.now() })).rejects.toMatchObject({ code: 'failed-precondition' });

    const lockRef = user.collection('trainingPlanState').doc('current')
      .collection('planDeletionLocks').doc('_bulk_shift');

    const dueAtMs = (await lockRef.get()).get('nextAttemptAtMs') as number;

    const outcomes = await Promise.all([
      processTrainingBulkShift(db, lockRef, dueAtMs + 1),
      processTrainingBulkShift(db, lockRef, dueAtMs + 1),
    ]);

    expect(outcomes.sort()).toEqual([false, true]);
    expect((await planRef.get()).data()).toMatchObject({ revision: 2,
      name: 'Approved bulk shift', startLocalDate: '2026-10-02' });
    expect((await planRef.collection('revisions').get()).size).toBe(1);
    expect((await lockRef.get()).exists).toBe(false);
  }, 120_000);

  it('creates a focused standalone-workout proposal without a client operation kind or local key', async () => {
    const preview = await previewCreatePlannedWorkout({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: 1, localDate: '2026-09-18', title: 'Focused easy run', structure } }, deps);

    expect(preview).toMatchObject({
      permissionMode: 'schedule',
      requiresConfirmation: true,
      changes: [{ index: 0, kind: 'create-workout' }],
      providerPreviews: [],
    });

    const applied = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: 'schedule' } }, deps);

    expect(applied.createdReferences).toEqual([
      expect.objectContaining({ localKey: 'created_workout', kind: 'workout' }),
    ]);
    const workouts = await db.collection('users').doc(uid).collection('scheduledWorkouts').get();
    expect(workouts.docs.map(doc => doc.data())).toEqual([
      expect.objectContaining({ title: 'Focused easy run', planId: null, lifecycle: 'planned' }),
    ]);
  });

  it.each([ActivityTypes.StrengthTraining, ...STRENGTH_WORKOUT_SPORT_ALIASES_V1])('edits complete %s through the existing strength contract and keeps its authored sport', async sport => {
    const strength = { version: 1 as const, exercises: [{ id: 'squat', name: 'Back squat', sets: [{
      id: 'set-one', ending: { kind: 'repetitions' as const, repetitions: 5 }, externalLoadKg: 80,
      restAfterSeconds: 120,
    }] }] };

    const preview = await previewStrengthWorkoutChange({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: 1, change: { kind: 'create-workout', localKey: 'lift', plan: null,
        localDate: '2026-09-18', title: 'Strength day', strength } } }, deps);

    expect(preview).toMatchObject({ permissionMode: 'schedule', requiresConfirmation: true,
      changes: [{ kind: 'create-workout' }] });

    const applied = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: 'schedule' } }, deps);

    const workout = (await db.collection('users').doc(uid).collection('scheduledWorkouts').get()).docs[0];
    expect(workout.data().structure.sport).toBe(ActivityTypes.StrengthTraining);
    const companion = await workout.ref.collection('strengthDetails').doc('current').get();
    expect(parseStrengthWorkoutDetailsV1(companion.data()).exercises[0].sets[0])
      .toMatchObject({ externalLoadKg: 80, restAfterSeconds: 120 });
    await workout.ref.update({ structure: projectStrengthWorkoutToV1({ ...strength, workoutId: workout.id, revision: 1 }, sport) });
    const edited = { ...strength, exercises: [{ ...strength.exercises[0], sets: [{ ...strength.exercises[0].sets[0], externalLoadKg: 85 }] }] };

    const update = await previewStrengthWorkoutChange({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: applied.scheduleRevision, change: { kind: 'update-workout',
        workout: { ref: applied.createdReferences[0].reference }, plan: null, localDate: '2026-09-18',
        title: 'Edited strength', strength: edited } } }, deps);

    await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: update.proposalRef, permissionMode: 'schedule' } }, deps);
    expect((await workout.ref.get()).get('structure.sport')).toBe(sport);
    expect((await companion.ref.get()).get('exercises')[0].sets[0].externalLoadKg).toBe(85);
    expect(applied.createdReferences).toEqual([expect.objectContaining({ localKey: 'lift', kind: 'workout' })]);
    await expect(applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: 'schedule' } }, deps)).resolves.toEqual(applied);
  });

  it('creates and edits a selected pool length through v2 without a v1 edit silently clearing it', async () => {
    const swim = { version: 1 as const, sport: ActivityTypes.Swimming,
      poolLength: { meters: 25, presentation: 'meters' as const },
      nodes: [{ id: 'length', kind: 'step' as const, purpose: 'work' as const,
        ending: { kind: 'distance' as const, meters: 100 }, targets: [] }] };

    const createdPreview = await previewPlannedWorkoutV2Change({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: 1, change: { kind: 'create-workout', localKey: 'swim', plan: null,
        localDate: '2026-09-18', title: '25 m pool', structure: swim } } }, deps);

    expect(createdPreview.changes[0].summary).toContain('Selected pool length: 25 m (meters presentation).');

    const created = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: createdPreview.proposalRef, permissionMode: 'schedule' } }, deps);

    const workout = (await db.collection('users').doc(uid).collection('scheduledWorkouts').get()).docs[0];
    expect(workout.get('structure.poolLength')).toEqual(swim.poolLength);
    const workoutRef = created.createdReferences[0].reference;
    const { poolLength: selectedPoolLength, ...legacySwim } = swim;
    expect(selectedPoolLength).toEqual({ meters: 25, presentation: 'meters' });
    await expect(previewTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: created.scheduleRevision, changes: [{ kind: 'update-workout',
        workout: { ref: workoutRef }, plan: null, localDate: '2026-09-18', title: 'Legacy edit',
        structure: legacySwim }] } }, deps)).rejects.toThrow('without silently clearing');

    const updateInput = { uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: created.scheduleRevision, change: { kind: 'update-workout',
        workout: { ref: workoutRef }, plan: null, localDate: '2026-09-19', title: '25 yd pool',
        structure: { ...swim, poolLength: { meters: 22.86, presentation: 'yards' } } } } };

    const updatedPreview = await previewPlannedWorkoutV2Change(updateInput, deps);
    expect(updatedPreview.changes[0].summary).toContain('Selected pool length: 22.86 m (yards presentation).');

    const updated = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: updatedPreview.proposalRef, permissionMode: 'schedule' } }, deps);

    expect((await workout.ref.get()).get('structure.poolLength')).toEqual({ meters: 22.86, presentation: 'yards' });
    await expect(applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: updatedPreview.proposalRef, permissionMode: 'schedule' } }, deps)).resolves.toEqual(updated);

    const removalPreview = await previewPlannedWorkoutV2Change({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: updated.scheduleRevision, change: { kind: 'update-workout',
        workout: { ref: workoutRef }, plan: null, localDate: '2026-09-19', title: 'Unspecified pool',
        structure: legacySwim } } }, deps);

    expect(removalPreview.changes[0].summary).toContain('The selected pool length will be removed.');
    await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: removalPreview.proposalRef, permissionMode: 'schedule' } }, deps);
    expect((await workout.ref.get()).get('structure.poolLength')).toBeUndefined();
    await expect(previewPlannedWorkoutV2Change(updateInput, deps)).rejects.toThrow('schedule changed');
    await expect(previewPlannedWorkoutV2Change({ ...updateInput,
      scopes: [TRAINING_PLANS_SCOPE] }, deps)).rejects.toThrow('permission');
  });

  it('applies compatible authored changes together while preserving each revision', async () => {
    const preview = await previewTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: 1, changes: [
        { kind: 'create-plan', localKey: 'plan', name: 'Batch plan', startDate: '2026-09-18',
          endDate: '2026-09-30', activate: false },
        { kind: 'rename-plan', plan: { localKey: 'plan' }, name: 'Renamed batch plan' },
        { kind: 'create-workout', localKey: 'run', plan: { localKey: 'plan' }, localDate: '2026-09-20',
          title: 'Batch run', structure },
      ] } }, deps);

    const applied = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: 'schedule' } }, deps);

    expect(applied.status).toBe('applied');
    expect(applied.changes).toHaveLength(3);
    const plan = (await db.collection('users').doc(uid).collection('trainingPlans').get()).docs[0];
    expect(plan.data()).toMatchObject({ name: 'Renamed batch plan', revision: 3, workoutCount: 1 });
    const revisions = await plan.ref.collection('revisions').get();
    expect(revisions.docs.map(doc => doc.id)).toEqual(['0000000001', '0000000002', '0000000003']);
    expect((await db.collection('users').doc(uid).collection('trainingPlanState').doc('current').get()).get('revision')).toBe(4);
  });

  it('previews and applies plan deletion only with an explicit workout disposition', async () => {
    const createPreview = await previewTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: 1, changes: [
        { kind: 'create-plan', localKey: 'plan', name: 'Temporary plan', startDate: '2026-09-18',
          endDate: '2026-09-30', activate: false },
        { kind: 'create-workout', localKey: 'run', plan: { localKey: 'plan' }, localDate: '2026-09-20',
          title: 'Keep this run', structure },
      ] } }, deps);

    const created = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: createPreview.proposalRef, permissionMode: 'schedule' } }, deps);

    const planRef = created.createdReferences.find(reference => reference.kind === 'plan')!.reference;
    const planId = (await db.collection('users').doc(uid).collection('trainingPlans').get()).docs[0].id;

    await expect(previewTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: created.scheduleRevision, changes: [
        { kind: 'delete-plan', plan: { ref: planRef }, workoutDisposition: 'convert-to-standalone' },
        { kind: 'create-plan', localKey: 'other', name: 'Not allowed together', startDate: '2026-10-01',
          endDate: '2026-10-02', activate: false },
      ] } }, deps)).rejects.toThrow('only change');

    const deletionPreview = await previewTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: created.scheduleRevision, changes: [
        { kind: 'delete-plan', plan: { ref: planRef }, workoutDisposition: 'convert-to-standalone' },
      ] } }, deps);

    expect(deletionPreview.changes[0]).toMatchObject({ kind: 'delete-plan' });
    expect(deletionPreview.changes[0].summary).toContain('revision history');
    expect(deletionPreview.changes[0].summary).toContain('will become standalone');
    expect(deletionPreview.changes[0].summary).toContain('past provider copies remain');

    const deleted = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: deletionPreview.proposalRef, permissionMode: 'schedule' } }, deps);

    expect(deleted).toMatchObject({ status: 'applied', changes: [{ kind: 'delete-plan', status: 'applied' }] });
    expect((await db.collection('users').doc(uid).collection('trainingPlans').get()).empty).toBe(true);
    expect((await db.collection('users').doc(uid).collection('scheduledWorkouts').get()).docs[0].data())
      .toMatchObject({ title: 'Keep this run', planId: null });
    expect((await db.collection('users').doc(uid).collection('trainingDeliveryState').doc('current')
      .collection('pastCleanup').doc(`plan_${planId}`).get()).exists).toBe(false);
  });

  it('keeps MCP workout deletion recoverable without opting into past provider cleanup', async () => {
    const user = db.collection('users').doc(uid);

    const create = await previewCreatePlannedWorkout({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: 1, localDate: '2026-09-18', title: 'MCP deletion check', structure } }, deps);

    const created = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: create.proposalRef, permissionMode: 'schedule' } }, deps);

    const workoutRef = created.createdReferences[0].reference;
    const workoutId = (await user.collection('scheduledWorkouts').get()).docs[0].id;

    const deletion = await previewTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: created.scheduleRevision,
        changes: [{ kind: 'delete-workout', workout: { ref: workoutRef } }] } }, deps);

    expect(deletion.changes[0].summary).toContain('recoverable history');
    expect(deletion.changes[0].summary).toContain('past provider copies remain');

    const input = { uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: deletion.proposalRef, permissionMode: 'schedule' as const } };

    const applied = await applyTrainingChanges(input, deps);
    expect(applied.changes).toEqual([expect.objectContaining({ kind: 'delete-workout', status: 'applied' })]);
    expect((await user.collection('scheduledWorkouts').doc(workoutId).get()).data()?.lifecycle).toBe('deleted');
    expect((await user.collection('trainingDeliveryState').doc('current').collection('pastCleanup')
      .doc(`workout_${workoutId}`).get()).data()).toMatchObject({ enabled: false, scope: 'workout', scopeId: workoutId });
    expect(transport?.calls).toHaveLength(0);
    await expect(applyTrainingChanges(input, deps)).resolves.toEqual(applied);
  });

  it.each([false, true])('binds the explicit older-copy cleanup choice (%s) to an approved workout deletion', async removePastProviderCopies => {
    const user = db.collection('users').doc(uid);
    const create = await previewCreateAndSend();
    const created = await applyTrainingChanges(statusInput(create.proposalRef), deps);
    const workoutRef = created.createdReferences[0].reference;
    const workout = (await user.collection('scheduledWorkouts').get()).docs[0];
    await reconcileTrainingDeliveryPage(deps.runtime, uid);
    const ledger = (await user.collection('trainingDeliveryLedger').get()).docs[0];
    await processTrainingDelivery(deps.runtime, uid, ledger.id);
    expect(transport!.calls).toHaveLength(1);
    deps.now = deps.runtime.now = () => Date.parse('2026-09-20T12:00:00Z');
    deps.runtime.hasPro = async () => false; // Cleanup is not a paid create/update action.

    const deletionArgs = { expectedScheduleRevision: created.scheduleRevision,
      change: { kind: 'delete-workout', workout: { ref: workoutRef }, removePastProviderCopies } };

    const deletion = await previewTrainingDeletion({ uid, connectionId: 'connection', scopes, arguments: deletionArgs }, deps);
    expect(deletion.permissionMode).toBe('combined');
    expect(deletion.changes[0].summary).toContain(removePastProviderCopies
      ? 'including older uncompleted copies' : 'past provider copies remain');
    expect(deletion.changes[0].summary).toContain('“Easy run” on 2026-09-18');
    expect(transport!.calls).toHaveLength(1); // No provider I/O in preview or apply.
    expect((await user.collection('trainingDeliveryState').doc('current').collection('pastCleanup')
      .doc(`workout_${workout.id}`).get()).exists).toBe(false);
    const apply = statusInput(deletion.proposalRef);
    await expect(applyTrainingChanges({ ...apply, arguments: { ...apply.arguments, permissionMode: 'schedule' } }, deps))
      .rejects.toThrow('permission mode');
    const result = await applyTrainingChanges(apply, deps);
    expect(result.status).toBe('applied');
    expect(result.changes[0].message).toContain('The workout was moved to recoverable history');
    expect(result.changes[0].message).toContain('removal is not yet confirmed');
    expect(result.changes[0].message).toContain('Completed activities were not changed');
    expect(result.changes[0].message.includes('older copies remain')).toBe(!removePastProviderCopies);
    expect((await workout.ref.get()).get('lifecycle')).toBe('deleted');
    expect((await user.collection('trainingDeliveryState').doc('current').collection('pastCleanup')
      .doc(`workout_${workout.id}`).get()).get('enabled')).toBe(removePastProviderCopies);
    expect(transport!.calls).toHaveLength(1);
    await expect(applyTrainingChanges(apply, deps)).resolves.toEqual(result);
    await reconcileTrainingDeliveryPage(deps.runtime, uid);
    await processTrainingDelivery(deps.runtime, uid, ledger.id);
    expect(transport!.calls.filter(call => call.kind === 'remove')).toHaveLength(removePastProviderCopies ? 1 : 0);
  });

  it.each([
    { workoutDisposition: 'convert-to-standalone', removePastProviderCopies: true },
    { workoutDisposition: 'convert-to-standalone', removePastProviderCopies: false },
    { workoutDisposition: 'delete-workouts', removePastProviderCopies: true },
    { workoutDisposition: 'delete-workouts', removePastProviderCopies: false },
  ] as const)('preserves plan deletion disposition $workoutDisposition with older-copy cleanup $removePastProviderCopies', async ({ workoutDisposition, removePastProviderCopies }) => {
    const user = db.collection('users').doc(uid);

    const create = await previewTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: 1, changes: [
        { kind: 'create-plan', localKey: 'plan', name: 'P'.repeat(120), startDate: '2026-09-18', endDate: '2026-09-30', activate: true },
        { kind: 'create-workout', localKey: 'run', plan: { localKey: 'plan' }, localDate: '2026-09-18', title: 'Run', structure },
        { kind: 'provider-delivery', targetType: 'plan', target: { localKey: 'plan' },
          providers: ['garmin'], action: 'enable', timeZone: 'Europe/Helsinki' },
      ] } }, deps);

    const created = await applyTrainingChanges(statusInput(create.proposalRef), deps);
    const plan = (await user.collection('trainingPlans').get()).docs[0];
    const workout = (await user.collection('scheduledWorkouts').get()).docs[0];
    await reconcileTrainingDeliveryPage(deps.runtime, uid);
    const ledger = (await user.collection('trainingDeliveryLedger').get()).docs[0];
    await processTrainingDelivery(deps.runtime, uid, ledger.id);
    expect(transport!.calls).toHaveLength(1);
    deps.now = deps.runtime.now = () => Date.parse('2026-09-20T12:00:00Z');

    const deletion = await previewTrainingDeletion({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: created.scheduleRevision, change: { kind: 'delete-plan',
        plan: { ref: created.createdReferences.find(item => item.kind === 'plan')!.reference },
        workoutDisposition, removePastProviderCopies } } }, deps);

    expect(deletion.changes[0].summary).toContain(removePastProviderCopies
      ? 'including older uncompleted copies' : 'past provider copies remain');
    const input = statusInput(deletion.proposalRef);
    const result = await applyTrainingChanges(input, deps);
    expect(result.changes[0].message).toContain('removal is not yet confirmed');
    expect(result.changes[0].message.includes('older copies remain')).toBe(!removePastProviderCopies);
    expect((await plan.ref.get()).exists).toBe(false);
    const workouts = await user.collection('scheduledWorkouts').get();

    if (workoutDisposition === 'delete-workouts') expect(workouts.empty).toBe(true);
    else expect(workouts.docs[0].get('planId')).toBeNull();

    const cleanup = await user.collection('trainingDeliveryState').doc('current').collection('pastCleanup')
      .doc(`plan_${plan.id}`).get();

    if (removePastProviderCopies) {
      expect(cleanup.data()).toMatchObject({ schemaVersion: 1, scope: 'plan', scopeId: plan.id, workoutIds: [workout.id] });
    } else expect(cleanup.exists).toBe(false);
    await expect(applyTrainingChanges(input, deps)).resolves.toEqual(result);
    expect(transport!.calls).toHaveLength(1); // Only the background worker removes a service copy.
    await reconcileTrainingDeliveryPage(deps.runtime, uid);
    await processTrainingDelivery(deps.runtime, uid, ledger.id);
    expect(transport!.calls.filter(call => call.kind === 'remove')).toHaveLength(removePastProviderCopies ? 1 : 0);
  });

  it('fences service-copy cleanup after grant revocation and preserves completed copies', async () => {
    const user = db.collection('users').doc(uid);
    const create = await previewCreateAndSend();
    const created = await applyTrainingChanges(statusInput(create.proposalRef), deps);
    await reconcileTrainingDeliveryPage(deps.runtime, uid);
    const ledger = (await user.collection('trainingDeliveryLedger').get()).docs[0];
    await processTrainingDelivery(deps.runtime, uid, ledger.id);
    await ledger.ref.update({ 'actual.completed': true });

    const arguments_ = { expectedScheduleRevision: created.scheduleRevision, change: {
      kind: 'delete-workout', workout: { ref: created.createdReferences[0].reference }, removePastProviderCopies: true } };

    await expect(previewTrainingDeletion({ uid, connectionId: 'connection',
      scopes: [TRAINING_PLANS_SCOPE, TRAINING_PLANS_WRITE_SCOPE], arguments: arguments_ }, deps)).rejects.toThrow('permission');
    await expect(previewTrainingDeletion({ uid, connectionId: 'other', scopes, arguments: arguments_ }, deps)).rejects.toThrow();
    await expect(previewTrainingDeletion({ uid, connectionId: 'connection', scopes,
      arguments: { ...arguments_, expectedScheduleRevision: 1 } }, deps)).rejects.toThrow('schedule changed');
    const deletion = await previewTrainingDeletion({ uid, connectionId: 'connection', scopes, arguments: arguments_ }, deps);
    await user.collection('mcpConnections').doc('connection').update({ scopes: [TRAINING_PLANS_SCOPE, TRAINING_PLANS_WRITE_SCOPE] });
    await expect(applyTrainingChanges(statusInput(deletion.proposalRef), deps)).rejects.toThrow();
    expect((await user.collection('scheduledWorkouts').get()).docs[0].get('lifecycle')).toBe('planned');
    await user.collection('mcpConnections').doc('connection').update({ scopes });
    await applyTrainingChanges(statusInput(deletion.proposalRef), deps);
    await reconcileTrainingDeliveryPage(deps.runtime, uid);
    await processTrainingDelivery(deps.runtime, uid, ledger.id);
    expect(transport!.calls.filter(call => call.kind === 'remove')).toHaveLength(0);
    expect((await ledger.ref.get()).get('status')).toBe('completed');
  });

  it('permanently deletes plan workouts and replays the approved deletion idempotently', async () => {
    const user = db.collection('users').doc(uid);

    const createPreview = await previewTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: 1, changes: [
        { kind: 'create-plan', localKey: 'plan', name: 'Disposable plan', startDate: '2026-09-18',
          endDate: '2026-09-30', activate: false },
        { kind: 'create-workout', localKey: 'run', plan: { localKey: 'plan' }, localDate: '2026-09-20',
          title: 'Disposable run', structure },
      ] } }, deps);

    const created = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: createPreview.proposalRef, permissionMode: 'schedule' } }, deps);

    const planRef = created.createdReferences.find(reference => reference.kind === 'plan')!.reference;
    const workouts = await user.collection('scheduledWorkouts').get();
    const workoutId = workouts.docs[0].id;
    await user.collection('trainingWorkoutCompletions').doc(workoutId).set({
      schemaVersion: 1,
      workoutId,
      status: 'unmatched',
    });

    const deletionPreview = await previewTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: created.scheduleRevision, changes: [
        { kind: 'delete-plan', plan: { ref: planRef }, workoutDisposition: 'delete-workouts' },
      ] } }, deps);

    expect(deletionPreview.changes[0].summary).toContain('permanently deleted');
    expect(deletionPreview.changes[0].summary).toContain('past provider copies remain');

    const deletionInput = { uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: deletionPreview.proposalRef, permissionMode: 'schedule' as const } };

    const deleted = await applyTrainingChanges(deletionInput, deps);

    expect(deleted).toMatchObject({ status: 'applied', changes: [{ kind: 'delete-plan', status: 'applied' }] });
    expect((await user.collection('trainingPlans').get()).empty).toBe(true);
    expect((await user.collection('scheduledWorkouts').get()).empty).toBe(true);
    expect((await user.collection('trainingWorkoutCompletions').get()).empty).toBe(true);
    await expect(applyTrainingChanges(deletionInput, deps)).resolves.toEqual(deleted);
  });

  it('previews focused standalone creation and provider delivery atomically', async () => {
    const preview = await previewCreatePlannedWorkout({
      uid,
      connectionId: 'connection',
      scopes,
      arguments: {
        expectedScheduleRevision: 1,
        localDate: '2026-09-18',
        title: 'Focused delivered run',
        structure,
        delivery: { providers: ['garmin'], timeZone: 'Europe/Helsinki' },
      },
    }, deps);

    expect(preview).toMatchObject({
      permissionMode: 'combined',
      requiresConfirmation: true,
      changes: [
        { index: 0, kind: 'create-workout' },
        { index: 1, kind: 'provider-delivery' },
      ],
      providerPreviews: [{ index: 1, provider: 'garmin', availability: 'ready' }],
    });

    const applied = await applyTrainingChanges({
      uid,
      connectionId: 'connection',
      scopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: 'combined' },
    }, deps);

    expect(applied.createdReferences).toEqual([
      expect.objectContaining({ localKey: 'created_workout', kind: 'workout' }),
    ]);
    expect(applied.providers).toEqual([
      expect.objectContaining({ provider: 'garmin', status: 'applied' }),
    ]);
  });

  it('discloses supported adjustments while preserving the native first-Send confirmation', async () => {
    transport!.level = 'degraded';

    const preview = await previewCreatePlannedWorkout({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: 1, localDate: '2026-09-18', title: 'Mountain ride',
        structure: { ...structure, sport: ActivityTypes.MountainBiking },
        delivery: { providers: ['garmin'], timeZone: 'Europe/Helsinki' } } }, deps);

    expect(preview.providerPreviews).toEqual([expect.objectContaining({ provider: 'garmin',
      warningCount: 1, summary: expect.stringContaining('Test target mapping warning') })]);
    expect(preview.providerPreviews[0].summary).toContain('No separate mapping approval is needed');

    const applied = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: 'combined' } }, deps);

    expect(applied.status).toBe('applied');
    expect(applied.providers).toEqual([expect.objectContaining({ provider: 'garmin', status: 'applied',
      message: expect.stringContaining('reconciliation was queued') })]);
    const user = db.collection('users').doc(uid);
    const workouts = await user.collection('scheduledWorkouts').get();
    expect(workouts.size).toBe(1);
    const setting = user.collection('trainingDeliverySettings').doc(`workout_${workouts.docs[0].id}_garmin`);
    expect((await setting.get()).data()).toMatchObject({ enabled: true });
    expect((await setting.get()).get('approvedDigest')).toBeNull();
    expect((await user.collection('scheduledWorkouts').get()).size).toBe(1);
  });

  it('previews the actual Suunto text loss once, then delivers through the synthetic Guide transport', async () => {
    const suunto = new SuuntoHttpFixture();
    const guideTransport = new SuuntoGuideTransport(suunto.request, 'Quantified Self', deps.now);
    deps.runtime.transport = provider => provider === 'suunto' ? guideTransport : null;
    const longNote = 'Ride at conversational effort and keep pedaling smoothly across varied terrain.';

    const preview = await previewCreatePlannedWorkout({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: 1, localDate: '2026-09-18', title: 'Endurance ride',
        structure: { ...structure, sport: ActivityTypes.MountainBiking,
          nodes: [{ ...structure.nodes[0], note: longNote }] },
        delivery: { providers: ['suunto'], timeZone: 'Europe/Helsinki' } } }, deps);

    expect(preview.providerPreviews).toEqual([expect.objectContaining({ provider: 'suunto', warningCount: 1,
      summary: expect.stringContaining('Suunto step text is limited to 54 characters') })]);
    expect(preview.providerPreviews[0].summary).toContain('Suunto cannot show other fields alongside text longer than 40 characters');

    const applied = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: 'combined' } }, deps);

    expect(applied.providers).toEqual([expect.objectContaining({ provider: 'suunto', status: 'applied',
      message: expect.stringContaining('reconciliation was queued') })]);
    const user = db.collection('users').doc(uid);
    const workout = (await user.collection('scheduledWorkouts').get()).docs[0];
    expect(workout.get('structure.nodes')[0].note).toBe(longNote);
    expect((await user.collection('trainingDeliverySettings').doc(`workout_${workout.id}_suunto`).get())
      .get('approvedDigest')).toBeNull();

    for (let page = 0; page < 20 && await reconcileTrainingDeliveryPage(deps.runtime, uid); page += 1) { /* drain */ }

    const ledger = (await user.collection('trainingDeliveryLedger').get()).docs[0];
    expect(ledger).toBeDefined();
    await processTrainingDelivery(deps.runtime, uid, ledger.id);
    const status = await user.collection('trainingDeliveryStatuses').doc(ledger.id).get();
    expect(status.data()).toMatchObject({ provider: 'suunto', status: 'delivered', hasRemoteCopy: true });
    expect(suunto.guides.size).toBe(1);
    expect([...suunto.guides.values()][0].guide.steps[0]).toMatchObject({ fields: expect.arrayContaining([
      expect.objectContaining({ type: 'text', value: longNote.slice(0, 40) }),
    ]) });
    expect(suunto.calls.filter(call => call.method === 'POST')).toHaveLength(1);
  });

  it('proves COROS full-strength Send through the approved proposal and an isolated batch transport', async () => {
    const client = vi.fn(async (request: { data?: string }, beforeSend: () => Promise<void>) => {
      await beforeSend(); const payload = JSON.parse(request.data!);

      return { status: 200, body: { result: '0000', data: { StartDate: payload.StartDate, EndDate: payload.EndDate } } };
    });

    const synthetic = new CorosTrainingTransport(client, deps.now, reserveCorosIntegerIdentities);
    deps.runtime.transport = provider => provider === 'coros' ? synthetic : null;

    const strength = { version: 1 as const, exercises: [{ id: 'squat', name: 'Squat', sets: [{
      id: 'one', ending: { kind: 'repetitions' as const, repetitions: 5 }, externalLoadKg: 82.5, restAfterSeconds: 60,
    }] }] };

    const authored = await previewStrengthWorkoutChange({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: 1, change: { kind: 'create-workout', localKey: 'lift', plan: null,
        localDate: '2026-09-18', title: 'Synthetic COROS strength', strength } } }, deps);

    const created = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: authored.proposalRef, permissionMode: 'schedule' } }, deps);

    const argumentsValue = { expectedScheduleRevision: created.scheduleRevision, changes: [{ kind: 'provider-delivery',
      targetType: 'workout', target: { ref: created.createdReferences[0].reference }, providers: ['coros'], action: 'send', timeZone: 'Europe/Helsinki' }] };

    await expect(previewTrainingChanges({ uid, connectionId: 'connection', scopes: [TRAINING_PLANS_SCOPE, TRAINING_PLANS_WRITE_SCOPE], arguments: argumentsValue }, deps)).rejects.toThrow();
    const preview = await previewTrainingChanges({ uid, connectionId: 'connection', scopes, arguments: argumentsValue }, deps);
    expect(preview).toMatchObject({ permissionMode: 'delivery', requiresConfirmation: true,
      providerPreviews: [{ provider: 'coros', availability: 'ready', warningCount: 0 }] });
    expect(client).not.toHaveBeenCalled();
    const user = db.collection('users').doc(uid);
    expect((await user.collection('trainingDeliverySettings').get()).empty).toBe(true);
    const input = { uid, connectionId: 'connection', scopes, arguments: { proposalRef: preview.proposalRef, permissionMode: preview.permissionMode } };
    const applied = await applyTrainingChanges(input, deps);
    await expect(applyTrainingChanges(input, deps)).resolves.toEqual(applied);
    expect(applied.providers).toEqual([expect.objectContaining({ provider: 'coros', status: 'applied' })]);

    for (let page = 0; page < 20 && await reconcileTrainingDeliveryPage(deps.runtime, uid); page++) { /* drain */ }

    const ledger = (await user.collection('trainingDeliveryLedger').get()).docs[0];
    await Promise.all([processTrainingDelivery(deps.runtime, uid, ledger.id), processTrainingDelivery(deps.runtime, uid, ledger.id)]);
    expect((await user.collection('trainingDeliveryStatuses').doc(ledger.id).get()).data())
      .toMatchObject({ provider: 'coros', status: 'delivered', hasRemoteCopy: true });
    expect(client).toHaveBeenCalledTimes(1);
    expect(JSON.parse(client.mock.calls[0][0].data!).Workouts[0]).toMatchObject({ WorkoutType: 'strength', Structure: [{
      Name: 'Squat', Length: { Unit: 'Reps', Value: 5 }, Rest: { Unit: 'Second', Value: 60 },
      IntensityTarget: { Unit: 'ValueOfEquipmentWeight', Value: 82.5 },
    }] });
  });

  it.each(GARMIN_GENERIC_WORKOUT_SPORTS_V1)('previews %s Generic loss and approves Send once through the unchanged MCP proposal contract', async sport => {
    const garmin = new GarminHttpFixture();
    const synthetic = new GarminTrainingTransport(garmin.request, deps.now);
    const policy = productionDeliveryRuntime(db).transport('garmin', uid)!;
    deps.runtime.transport = provider => provider !== 'garmin' ? null : { ...policy,
      inspection: synthetic.inspection, execute: synthetic.execute.bind(synthetic), recover: synthetic.recover.bind(synthetic) };

    const input = { uid, connectionId: 'connection', scopes, arguments: {
      expectedScheduleRevision: 1, localDate: '2026-09-18', title: `Synthetic ${sport}`, structure: { ...structure, sport },
      delivery: { providers: ['garmin'], timeZone: 'Europe/Helsinki' },
    } };

    await expect(previewCreatePlannedWorkout({ ...input, scopes: [TRAINING_PLANS_SCOPE, TRAINING_PLANS_WRITE_SCOPE] }, deps)).rejects.toThrow();
    const preview = await previewCreatePlannedWorkout(input, deps);
    expect(preview).toMatchObject({ requiresConfirmation: true, permissionMode: 'combined',
      providerPreviews: [{ provider: 'garmin', warningCount: 1, summary: expect.stringContaining('Generic workout') }] });
    expect(preview.providerPreviews[0].summary).toContain('only on some devices');
    expect(preview.providerPreviews[0].summary).toContain('No separate mapping approval is needed');
    const user = db.collection('users').doc(uid);
    expect((await user.collection('scheduledWorkouts').get()).empty).toBe(true);
    expect((await user.collection('trainingDeliverySettings').get()).empty).toBe(true);
    expect(garmin.calls).toHaveLength(0);

    const confirmation = { uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: preview.permissionMode } };

    const applied = await applyTrainingChanges(confirmation, deps);
    await expect(applyTrainingChanges(confirmation, deps)).resolves.toEqual(applied);
    expect(applied.providers).toEqual([expect.objectContaining({ provider: 'garmin', status: 'applied' })]);
    expect((await user.collection('scheduledWorkouts').get()).docs[0].get('structure.sport')).toBe(sport);
    expect((await user.collection('trainingDeliverySettings').get()).docs[0].get('approvedDigest')).toBeNull();

    for (let page = 0; page < 20 && await reconcileTrainingDeliveryPage(deps.runtime, uid); page++) { /* drain */ }

    const ledger = (await user.collection('trainingDeliveryLedger').get()).docs[0];
    await Promise.all([processTrainingDelivery(deps.runtime, uid, ledger.id), processTrainingDelivery(deps.runtime, uid, ledger.id)]);
    expect((await user.collection('trainingDeliveryStatuses').doc(ledger.id).get()).data())
      .toMatchObject({ provider: 'garmin', status: 'delivered', hasRemoteCopy: true });
    expect(garmin.workouts.size).toBe(1); expect(garmin.schedules.size).toBe(1);
    expect([...garmin.workouts.values()][0]).toMatchObject({ sport: 'GENERIC',
      description: expect.stringContaining(`Quantified Self sport: ${sport}.`) });
    expect(garmin.calls.filter(call => call.method === 'POST')).toHaveLength(2);
  });

  it('previews Garmin strength without I/O and applies Send idempotently through its full production policy', async () => {
    const garmin = new GarminHttpFixture();
    const synthetic = new GarminTrainingTransport(garmin.request, deps.now);
    const policy = productionDeliveryRuntime(db).transport('garmin', uid)!;
    deps.runtime.transport = provider => provider !== 'garmin' ? null : { ...policy,
      inspection: synthetic.inspection, execute: synthetic.execute.bind(synthetic), recover: synthetic.recover.bind(synthetic) };

    const strength = { version: 1 as const, exercises: [{ id: 'squat', name: 'Barbell back squat', sets: [{
      id: 'set-one', ending: { kind: 'repetitions' as const, repetitions: 5 }, externalLoadKg: 82.5, restAfterSeconds: 120,
    }] }] };

    const authored = await previewStrengthWorkoutChange({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: 1, change: { kind: 'create-workout', localKey: 'lift', plan: null,
        localDate: '2026-09-18', title: 'Synthetic Garmin strength', strength } } }, deps);

    const created = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: authored.proposalRef, permissionMode: 'schedule' } }, deps);

    const argumentsValue = { expectedScheduleRevision: created.scheduleRevision, changes: [{ kind: 'provider-delivery',
      targetType: 'workout', target: { ref: created.createdReferences[0].reference },
      providers: ['garmin'], action: 'send', timeZone: 'Europe/Helsinki' }] };

    await expect(previewTrainingChanges({ uid, connectionId: 'connection', scopes: [TRAINING_PLANS_SCOPE, TRAINING_PLANS_WRITE_SCOPE],
      arguments: argumentsValue }, deps)).rejects.toThrow();
    const preview = await previewTrainingChanges({ uid, connectionId: 'connection', scopes, arguments: argumentsValue }, deps);
    expect(preview).toMatchObject({ permissionMode: 'delivery', requiresConfirmation: true,
      providerPreviews: [{ provider: 'garmin', availability: 'ready', warningCount: 0 }] });
    const user = db.collection('users').doc(uid);
    expect((await user.collection('trainingDeliverySettings').get()).empty).toBe(true);
    expect(garmin.calls).toHaveLength(0);

    const input = { uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: preview.permissionMode } };

    const applied = await applyTrainingChanges(input, deps);
    await expect(applyTrainingChanges(input, deps)).resolves.toEqual(applied);
    expect(applied.providers).toEqual([expect.objectContaining({ provider: 'garmin', status: 'applied' })]);

    for (let page = 0; page < 20 && await reconcileTrainingDeliveryPage(deps.runtime, uid); page++) { /* drain */ }

    const ledger = (await user.collection('trainingDeliveryLedger').get()).docs[0];
    await Promise.all([processTrainingDelivery(deps.runtime, uid, ledger.id), processTrainingDelivery(deps.runtime, uid, ledger.id)]);
    expect((await user.collection('trainingDeliveryStatuses').doc(ledger.id).get()).data())
      .toMatchObject({ provider: 'garmin', status: 'delivered', hasRemoteCopy: true });
    expect(garmin.workouts.size).toBe(1); expect(garmin.schedules.size).toBe(1);
    expect([...garmin.workouts.values()][0]).toMatchObject({ sport: 'STRENGTH_TRAINING',
      segments: [{ steps: [{ exerciseName: 'BARBELL_BACK_SQUAT', durationType: 'REPS', durationValue: 5, weightValue: 82.5 },
        { intensity: 'REST', durationValue: 120 }] }] });
    expect(garmin.calls.filter(call => call.method === 'POST')).toHaveLength(2);
  });

  it.each(['time', 'rounded-load', 'repetitions'] as const)('keeps Wahoo strength %s Send companion-aware and behind the existing native confirmation contract', async ending => {
    const wahoo = new WahooHttpFixture();
    const synthetic = new WahooTrainingTransport(wahoo.request, deps.now);
    const policy = productionDeliveryRuntime(db).transport('wahoo', uid)!;
    deps.runtime.transport = provider => provider !== 'wahoo' ? null : { ...policy,
      inspection: synthetic.inspection, execute: synthetic.execute.bind(synthetic), recover: synthetic.recover.bind(synthetic) };

    const strength = { version: 1 as const, exercises: [{ id: 'hold', name: 'Plank', sets: [{ id: 'set-one',
      ending: ending !== 'repetitions' ? { kind: 'time' as const, seconds: 30 } : { kind: 'repetitions' as const, repetitions: 8 },
      externalLoadKg: ending === 'rounded-load' ? 2.25 : 2.5, restAfterSeconds: 30 }] }] };

    const authored = await previewStrengthWorkoutChange({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: 1, change: { kind: 'create-workout', localKey: 'gym', plan: null,
        localDate: '2026-09-18', title: 'Synthetic Wahoo strength', strength } } }, deps);

    const created = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: authored.proposalRef, permissionMode: 'schedule' } }, deps);

    const args = { expectedScheduleRevision: created.scheduleRevision, changes: [{ kind: 'provider-delivery',
      targetType: 'workout', target: { ref: created.createdReferences[0].reference },
      providers: ['wahoo'], action: 'send', timeZone: 'Europe/Helsinki' }] };

    await expect(previewTrainingChanges({ uid, connectionId: 'connection', scopes: [TRAINING_PLANS_SCOPE, TRAINING_PLANS_WRITE_SCOPE],
      arguments: args }, deps)).rejects.toThrow();
    const preview = await previewTrainingChanges({ uid, connectionId: 'connection', scopes, arguments: args }, deps);
    expect(preview).toMatchObject({ permissionMode: 'delivery', requiresConfirmation: true,
      providerPreviews: [{ provider: 'wahoo', availability: ending !== 'repetitions' ? 'ready' : 'unavailable', warningCount: 1 }] });

    if (ending !== 'repetitions') expect(preview.providerPreviews[0].summary).toContain('not native rep/load tracking');

    if (ending === 'rounded-load') expect(preview.providerPreviews[0].summary).toContain('The rounded load is guidance only');
    expect(wahoo.calls).toHaveLength(0);
    const user = db.collection('users').doc(uid);
    expect((await user.collection('trainingDeliverySettings').get()).empty).toBe(true);

    const input = { uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: preview.permissionMode } };

    const applied = await applyTrainingChanges(input, deps);
    await expect(applyTrainingChanges(input, deps)).resolves.toEqual(applied);
    expect(applied.providers).toEqual([expect.objectContaining({ provider: 'wahoo', status: ending !== 'repetitions' ? 'applied' : 'blocked' })]);

    if (ending === 'repetitions') {
      expect(wahoo.calls).toHaveLength(0);

      return;
    }

    for (let page = 0; page < 20 && await reconcileTrainingDeliveryPage(deps.runtime, uid); page++) { /* drain */ }

    const ledger = (await user.collection('trainingDeliveryLedger').get()).docs[0];
    await Promise.all([processTrainingDelivery(deps.runtime, uid, ledger.id), processTrainingDelivery(deps.runtime, uid, ledger.id)]);
    expect((await user.collection('trainingDeliveryStatuses').doc(ledger.id).get()).data())
      .toMatchObject({ status: 'delivered', provider: 'wahoo', hasRemoteCopy: true });
    expect(wahoo.plans.size).toBe(1); expect(wahoo.workouts.size).toBe(1);
    expect([...wahoo.plans.values()][0]).toMatchObject({ workout_type_family_id: 6, workout_type_location_id: 0 });
    expect([...wahoo.workouts.values()][0]).toMatchObject({ workout_type_id: 42, minutes: 1 });

    if (ending === 'rounded-load') expect(JSON.stringify([...wahoo.plans.values()][0].fixtureRecipe)).toContain('load guidance: 2.3 kg');
    expect(wahoo.calls.filter(call => call.method === 'POST')).toHaveLength(2);
  });

  it('preserves strength details in the production policy for MCP Send preview and approval-gated apply', async () => {
    vi.stubEnv('SUUNTOAPP_GUIDE_OWNER', 'Quantified Self');
    const suunto = new SuuntoHttpFixture();
    const synthetic = new SuuntoGuideTransport(suunto.request, 'Quantified Self', deps.now);
    const policy = productionDeliveryRuntime(db).transport('suunto', uid)!;

    const wrapped = { ...policy, inspection: synthetic.inspection,
      execute: synthetic.execute.bind(synthetic), recover: synthetic.recover.bind(synthetic) };

    deps.runtime.transport = provider => provider === 'suunto' ? wrapped : null;

    const strength = { version: 1 as const, exercises: [{ id: 'squat', name: 'Squat', sets: [{
      id: 'set-one', ending: { kind: 'repetitions' as const, repetitions: 5 }, externalLoadKg: 80, restAfterSeconds: 120,
    }] }] };

    const authored = await previewStrengthWorkoutChange({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: 1, change: { kind: 'create-workout', localKey: 'lift', plan: null,
        localDate: '2026-09-18', title: 'Strength day', strength } } }, deps);

    const created = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: authored.proposalRef, permissionMode: 'schedule' } }, deps);

    const preview = await previewTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: created.scheduleRevision, changes: [{ kind: 'provider-delivery',
        targetType: 'workout', target: { ref: created.createdReferences[0].reference },
        providers: ['suunto'], action: 'send', timeZone: 'Europe/Helsinki' }] } }, deps);

    expect(preview).toMatchObject({ permissionMode: 'delivery', requiresConfirmation: true });
    expect(preview.providerPreviews[0]).toMatchObject({ provider: 'suunto', availability: 'ready', warningCount: 1,
      summary: expect.stringContaining('manual transitions for repetitions') });
    expect(preview.providerPreviews[0].summary).toContain('No separate mapping approval is needed');
    expect(preview.providerPreviews[0].summary).not.toContain('Confirming this proposal approves');
    const user = db.collection('users').doc(uid);
    expect((await user.collection('trainingDeliverySettings').get()).empty).toBe(true);
    expect(suunto.calls).toHaveLength(0);

    const input = { uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: preview.permissionMode } };

    const applied = await applyTrainingChanges(input, deps);
    expect(applied.providers).toEqual([expect.objectContaining({ provider: 'suunto', status: 'applied' })]);
    await expect(applyTrainingChanges(input, deps)).resolves.toEqual(applied);
    expect((await user.collection('trainingDeliverySettings').get()).docs[0].get('approvedDigest')).toBeNull();

    for (let page = 0; page < 20 && await reconcileTrainingDeliveryPage(deps.runtime, uid); page += 1) { /* drain */ }

    const ledger = (await user.collection('trainingDeliveryLedger').get()).docs[0];
    await Promise.all([processTrainingDelivery(deps.runtime, uid, ledger.id), processTrainingDelivery(deps.runtime, uid, ledger.id)]);
    expect((await user.collection('trainingDeliveryStatuses').doc(ledger.id).get()).data())
      .toMatchObject({ provider: 'suunto', status: 'delivered', hasRemoteCopy: true });
    expect(suunto.guides.size).toBe(1);
    expect([...suunto.guides.values()][0].guide.activities).toEqual([23]);
    expect(JSON.stringify([...suunto.guides.values()][0].guide.steps)).toContain('80.0 kg');
    expect(suunto.calls.filter(call => call.method === 'POST')).toHaveLength(1);
  });

  it('deduplicates informative strength warnings in a simulated multi-workout plan preview', async () => {
    const suunto = new SuuntoHttpFixture();
    const guideTransport = new SuuntoGuideTransport(suunto.request, 'Quantified Self', deps.now);
    const assess = vi.spyOn(guideTransport, 'assess');
    deps.runtime.transport = provider => provider === 'suunto' ? guideTransport : null;
    const user = db.collection('users').doc(uid);
    await user.update({ 'settings.unitSettings.weightUnits': WeightUnits.Pounds });
    const batch = db.batch();
    batch.update(user.collection('trainingPlanState').doc('current'), { activePlanId: 'strength-plan', currentWorkoutCount: 20 });
    batch.set(user.collection('trainingPlans').doc('strength-plan'), { schemaVersion: 1, id: 'strength-plan',
      name: 'Strength plan', lifecycle: 'active', startLocalDate: '2026-09-17', endLocalDate: '2026-09-30',
      revision: 1, lastCheckpointRevision: 1, workoutCount: 20, createdAtMs: 1, updatedAtMs: 1 });

    for (let index = 0; index < 20; index++) {
      const id = `strength-${index}`;

      const details = { version: 1 as const, workoutId: id, revision: 1, exercises: [{ id: 'squat', name: 'Squat', sets: [{
        id: 'set-one', ending: { kind: 'repetitions' as const, repetitions: 5 }, externalLoadKg: 80,
      }] }] };

      const workout = user.collection('scheduledWorkouts').doc(id);
      batch.set(workout, { schemaVersion: 1, id, planId: 'strength-plan', title: 'Gym day', localDate: '2026-09-18',
        revision: 1, lifecycle: 'planned', createdAtMs: 1, updatedAtMs: 1, structure: projectStrengthWorkoutToV1(details) });
      batch.set(workout.collection('strengthDetails').doc('current'), details);
    }

    await batch.commit();
    const reference = encodeOpaqueValue('training_read', { kind: 'plan', id: 'strength-plan', createdAtMs: 1 }, uid, 'connection');

    const preview = await previewTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: 1, changes: [
        { kind: 'rename-plan', plan: { ref: reference }, name: 'Updated strength plan' },
        { kind: 'provider-delivery', targetType: 'plan', target: { ref: reference }, providers: ['suunto'],
          action: 'enable', timeZone: 'Europe/Helsinki' },
      ] } }, deps);

    expect(preview).toMatchObject({ permissionMode: 'combined', requiresConfirmation: true });
    expect(preview.providerPreviews[0]).toMatchObject({ availability: 'ready', warningCount: 20,
      summary: expect.stringContaining('No separate mapping approval is needed') });
    expect(preview.providerPreviews[0].summary.match(/manual transitions/g)).toHaveLength(1);
    expect(assess).toHaveBeenCalledWith(expect.objectContaining({ structure: expect.objectContaining({ sport: ActivityTypes.StrengthTraining }) }),
      expect.any(String), 'Europe/Helsinki', expect.objectContaining({ version: 1 }), WeightUnits.Pounds,
      expect.objectContaining({ weightUnits: WeightUnits.Pounds }));
    expect((await user.collection('trainingDeliverySettings').get()).empty).toBe(true);
    expect(suunto.calls).toHaveLength(0);
  });

  it('keeps a concise Suunto step exact and sends it without a mapping approval', async () => {
    const suunto = new SuuntoHttpFixture();
    const guideTransport = new SuuntoGuideTransport(suunto.request, 'Quantified Self', deps.now);
    deps.runtime.transport = provider => provider === 'suunto' ? guideTransport : null;
    const user = db.collection('users').doc(uid);
    await user.update({ 'settings.unitSettings.distanceUnits': DistanceUnits.Miles });

    const preview = await previewCreatePlannedWorkout({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: 1, localDate: '2026-09-18', title: 'Easy ride',
        structure: { ...structure, sport: ActivityTypes.MountainBiking,
          nodes: [{ ...structure.nodes[0], ending: { kind: 'distance', meters: 1609.344 }, note: 'Ride easy' }] },
        delivery: { providers: ['suunto'], timeZone: 'Europe/Helsinki' } } }, deps);

    expect(preview.providerPreviews).toEqual([expect.objectContaining({ provider: 'suunto', warningCount: 0 })]);

    const applied = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: 'combined' } }, deps);

    const workout = (await user.collection('scheduledWorkouts').get()).docs[0];
    expect((await user.collection('trainingDeliverySettings').doc(`workout_${workout.id}_suunto`).get())
      .get('approvedDigest')).toBeNull();

    for (let page = 0; page < 20 && await reconcileTrainingDeliveryPage(deps.runtime, uid); page += 1) { /* drain */ }

    const ledger = (await user.collection('trainingDeliveryLedger').get()).docs[0];
    await processTrainingDelivery(deps.runtime, uid, ledger.id);
    expect((await user.collection('trainingDeliveryStatuses').doc(ledger.id).get()).get('status')).toBe('delivered');
    expect(applied.providers).toEqual([expect.objectContaining({ provider: 'suunto', status: 'applied' })]);
    expect(suunto.calls.filter(call => call.method === 'POST')).toHaveLength(1);
    expect([...suunto.guides.values()][0].guide.richText).toContain('mi');
    expect([...suunto.guides.values()][0].guide.richText).toContain('Ride easy');
    expect(workout.get('structure.nodes')[0].ending).toEqual({ kind: 'distance', meters: 1609.344 });
    expect(JSON.stringify(preview)).not.toMatch(/richText|suuntoUnitSettings/);
  });

  it('discloses Wahoo target limitations in the first proposal and delivers after one approval', async () => {
    const wahoo = new WahooHttpFixture();
    const wahooTransport = new WahooTrainingTransport(wahoo.request, deps.now);
    deps.runtime.transport = provider => provider === 'wahoo' ? wahooTransport : null;

    const preview = await previewCreatePlannedWorkout({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: 1, localDate: '2026-09-18', title: 'Threshold ride',
        structure: { ...structure, sport: ActivityTypes.Cycling, nodes: [{ ...structure.nodes[0], targets: [{
          kind: 'heart-rate', mode: 'relative', minimumPercent: 90, maximumPercent: 100,
          reference: { kind: 'threshold-heart-rate', bpm: 170 },
        }] }] },
        delivery: { providers: ['wahoo'], timeZone: 'Europe/Helsinki' } } }, deps);

    expect(preview.providerPreviews).toEqual([expect.objectContaining({ provider: 'wahoo', warningCount: 1,
      summary: expect.stringContaining('not ELEMNT computers or RIVAL') })]);
    expect(preview.providerPreviews[0].summary).toContain('No separate mapping approval is needed');

    const applied = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: 'combined' } }, deps);

    expect(applied.providers).toEqual([expect.objectContaining({ provider: 'wahoo', status: 'applied',
      message: expect.stringContaining('reconciliation was queued') })]);
    const user = db.collection('users').doc(uid);
    const workout = (await user.collection('scheduledWorkouts').get()).docs[0];
    expect((await user.collection('trainingDeliverySettings').doc(`workout_${workout.id}_wahoo`).get())
      .get('approvedDigest')).toBeNull();

    for (let page = 0; page < 20 && await reconcileTrainingDeliveryPage(deps.runtime, uid); page += 1) { /* drain */ }

    const ledger = (await user.collection('trainingDeliveryLedger').get()).docs[0];
    await processTrainingDelivery(deps.runtime, uid, ledger.id);
    expect((await user.collection('trainingDeliveryStatuses').doc(ledger.id).get()).get('status')).toBe('delivered');
    expect(wahoo.plans.size).toBe(1);
    expect(wahoo.workouts.size).toBe(1);
    expect(wahoo.calls.filter(call => call.method === 'POST')).toHaveLength(2);
  });

  it.each(WAHOO_SPORT_FIXTURES.filter(row => [ActivityTypes.Swimming, ActivityTypes.OpenWaterSwimming,
    ActivityTypes.Rowing, ActivityTypes.IndoorRowing, ActivityTypes.IndoorRunning, ActivityTypes.IndoorCycling].includes(row.sport)))('previews Wahoo $sport safely and binds any mapping warning to the existing native confirmation', async ({ sport, family, type, location, level }) => {
    const wahoo = new WahooHttpFixture();
    const synthetic = new WahooTrainingTransport(wahoo.request, deps.now);
    const policy = productionDeliveryRuntime(db).transport('wahoo', uid)!;
    deps.runtime.transport = provider => provider !== 'wahoo' ? null : { ...policy,
      inspection: synthetic.inspection, execute: synthetic.execute.bind(synthetic), recover: synthetic.recover.bind(synthetic) };

    const preview = await previewCreatePlannedWorkout({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: 1, localDate: '2026-09-18', title: 'Synthetic native profile',
        structure: { ...structure, sport }, delivery: { providers: ['wahoo'], timeZone: 'Europe/Helsinki' } } }, deps);

    expect(preview).toMatchObject({ permissionMode: 'combined', requiresConfirmation: true });
    expect(preview.providerPreviews[0]).toMatchObject({ provider: 'wahoo', availability: 'ready', warningCount: level === 'degraded' ? 1 : 0 });

    if (level === 'degraded') expect(preview.providerPreviews[0].summary).toContain('No separate mapping approval is needed');
    expect(JSON.stringify(preview)).not.toMatch(/workout_type|workout_token|external_id|destinationKey/);
    expect(wahoo.calls).toHaveLength(0);

    const input = { uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: 'combined' } };

    const applied = await applyTrainingChanges(input, deps);
    await expect(applyTrainingChanges(input, deps)).resolves.toEqual(applied);
    expect(applied.providers).toEqual([expect.objectContaining({ provider: 'wahoo', status: 'applied' })]);
    const user = db.collection('users').doc(uid);
    expect((await user.collection('scheduledWorkouts').get()).docs[0].get('structure.sport')).toBe(sport);

    for (let page = 0; page < 20 && await reconcileTrainingDeliveryPage(deps.runtime, uid); page++) { /* drain */ }

    const ledger = (await user.collection('trainingDeliveryLedger').get()).docs[0];
    await Promise.all([processTrainingDelivery(deps.runtime, uid, ledger.id), processTrainingDelivery(deps.runtime, uid, ledger.id)]);
    expect((await user.collection('trainingDeliveryStatuses').doc(ledger.id).get()).get('status')).toBe('delivered');
    expect([...wahoo.plans.values()][0]).toMatchObject({ workout_type_family_id: family, workout_type_location_id: location });
    expect([...wahoo.workouts.values()][0]).toMatchObject({ workout_type_id: type });
    expect(wahoo.calls.filter(call => call.method === 'POST')).toHaveLength(2);
  });

  it('shows an unsupported Wahoo sport before confirmation and never records Wahoo consent', async () => {
    const wahoo = new WahooHttpFixture();
    deps.runtime.transport = provider => provider === 'wahoo' ? new WahooTrainingTransport(wahoo.request, deps.now) : null;

    const preview = await previewCreatePlannedWorkout({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: 1, localDate: '2026-09-18', title: 'Football session',
        structure: { ...structure, sport: ActivityTypes.Football },
        delivery: { providers: ['wahoo'], timeZone: 'Europe/Helsinki' } } }, deps);

    expect(preview.providerPreviews).toEqual([expect.objectContaining({ provider: 'wahoo', availability: 'unavailable',
      summary: expect.stringContaining('cannot receive this workout') })]);
    expect(preview.providerPreviews[0].summary).toContain('No new Wahoo delivery will start');
    expect(preview.summary).toContain('No update will be sent there; an earlier copy may remain unchanged');

    const applied = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: 'combined' } }, deps);

    expect(applied.status).toBe('partially_applied');
    expect(applied.providers).toEqual([expect.objectContaining({ provider: 'wahoo', status: 'blocked',
      message: expect.stringContaining('cannot be sent') })]);
    const user = db.collection('users').doc(uid);
    expect((await user.collection('scheduledWorkouts').get()).size).toBe(1);
    expect((await user.collection('trainingDeliverySettings').get()).empty).toBe(true);

    for (let page = 0; page < 20 && await reconcileTrainingDeliveryPage(deps.runtime, uid); page += 1) { /* drain */ }

    expect((await user.collection('trainingDeliveryLedger').get()).empty).toBe(true);
    expect(wahoo.calls).toHaveLength(0);
  });

  it('rejects a Wahoo-only all-connected request with distance steps before authoring', async () => {
    const wahoo = new WahooHttpFixture();
    deps.runtime.transport = provider => provider === 'wahoo' ? new WahooTrainingTransport(wahoo.request, deps.now) : null;
    await expect(previewCreatePlannedWorkout({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: 1, localDate: '2026-09-18', title: 'Distance ride',
        structure: { ...structure, sport: ActivityTypes.Cycling, nodes: [{ ...structure.nodes[0],
          ending: { kind: 'distance', meters: 1000 } }] },
        delivery: { providers: 'all_connected', timeZone: 'Europe/Helsinki' } } }, deps))
      .rejects.toThrow('Wahoo cannot receive this workout');
    expect((await db.collection('users').doc(uid).collection('scheduledWorkouts').get()).empty).toBe(true);
    expect(wahoo.calls).toHaveLength(0);
  });

  it('delivers an all-connected mountain bike workout to compatible Wahoo and Suunto transports', async () => {
    const wahoo = new WahooHttpFixture();
    const suunto = new SuuntoHttpFixture();
    deps.runtime.transport = provider => provider === 'wahoo' ? new WahooTrainingTransport(wahoo.request, deps.now)
      : provider === 'suunto' ? new SuuntoGuideTransport(suunto.request, 'Quantified Self', deps.now) : null;

    const preview = await previewCreatePlannedWorkout({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: 1, localDate: '2026-09-18', title: 'Mountain bike ride',
        structure: { ...structure, sport: ActivityTypes.MountainBiking },
        delivery: { providers: 'all_connected', timeZone: 'Europe/Helsinki' } } }, deps);

    expect(preview.providerPreviews).toEqual(expect.arrayContaining([
      expect.objectContaining({ provider: 'wahoo', availability: 'ready' }),
      expect.objectContaining({ provider: 'suunto', availability: 'ready' }),
    ]));

    const applied = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: preview.permissionMode } }, deps);

    expect(applied.providers).toEqual(expect.arrayContaining([
      expect.objectContaining({ provider: 'wahoo', status: 'applied' }),
      expect.objectContaining({ provider: 'suunto', status: 'applied' }),
    ]));
    const user = db.collection('users').doc(uid);

    for (let page = 0; page < 20 && await reconcileTrainingDeliveryPage(deps.runtime, uid); page += 1) { /* drain */ }

    const ledgers = (await user.collection('trainingDeliveryLedger').get()).docs;
    expect(ledgers.map(ledger => ledger.get('provider')).sort()).toEqual(['suunto', 'wahoo']);

    for (const ledger of ledgers) await processTrainingDelivery(deps.runtime, uid, ledger.id);
    const statuses = await Promise.all(ledgers.map(ledger => user.collection('trainingDeliveryStatuses').doc(ledger.id).get()));
    expect(statuses.map(status => status.get('status'))).toEqual(['delivered', 'delivered']);
    expect(suunto.calls.filter(call => call.method === 'POST')).toHaveLength(1);
    expect(wahoo.calls.filter(call => call.method === 'POST')).toHaveLength(2);
  });

  it.each(['unavailable', 'ready', 'unsupported'] as const)('uses COROS readiness and compatibility for all-connected Send (%s)', async state => {
    const providerFetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Preview and apply must not call COROS'));
    onTestFinished(() => { providerFetch.mockRestore(); });
    const production = productionDeliveryRuntime(db);
    deps.runtime.transport = provider => {
      if (provider === 'garmin') return transport;

      if (provider !== 'coros') return null;

      return state === 'unavailable' ? null : production.transport(provider, uid);
    };

    const input = {
      uid, connectionId: 'connection', scopes, arguments: {
        expectedScheduleRevision: 1, localDate: '2026-09-18', title: 'Synthetic COROS workout',
        structure: { ...structure, sport: state === 'unsupported' ? ActivityTypes.Football : ActivityTypes.MountainBiking },
        delivery: { providers: 'all_connected', timeZone: 'Europe/Helsinki' },
      },
    };

    const preview = await previewCreatePlannedWorkout(input, deps);
    expect(preview.requiresConfirmation).toBe(true);
    expect(preview.providerPreviews).toContainEqual(expect.objectContaining({
      provider: 'coros', availability: state === 'ready' ? 'ready' : 'unavailable',
      ...(state === 'ready' ? { warningCount: 1, summary: expect.stringContaining('Cycling') } : {}),
    }));
    const settings = db.collection('users').doc(uid).collection('trainingDeliverySettings');
    expect((await settings.get()).empty).toBe(true);

    const confirmation = { uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: preview.permissionMode } };

    const applied = await applyTrainingChanges(confirmation, deps);
    await expect(applyTrainingChanges(confirmation, deps)).resolves.toEqual(applied);
    expect(applied.providers.map(item => [item.provider, item.status]).sort())
      .toEqual(state === 'ready' ? [['coros', 'applied'], ['garmin', 'applied']] : [['garmin', 'applied']]);
    const saved = (await settings.where('provider', '==', 'coros').get()).docs;
    expect(saved).toHaveLength(state === 'ready' ? 1 : 0);

    if (state === 'ready') expect(saved[0].data()).toMatchObject({ enabled: true, approvedDigest: null });
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it('rejects an existing unsupported workout Send at the same server boundary', async () => {
    const wahoo = new WahooHttpFixture();
    deps.runtime.transport = provider => provider === 'wahoo' ? new WahooTrainingTransport(wahoo.request, deps.now) : null;

    const authored = await previewCreatePlannedWorkout({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: 1, localDate: '2026-09-18', title: 'Football session',
        structure: { ...structure, sport: ActivityTypes.Football } } }, deps);

    const created = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: authored.proposalRef, permissionMode: 'schedule' } }, deps);

    const preview = await previewTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: created.scheduleRevision, changes: [{ kind: 'provider-delivery',
        targetType: 'workout', target: { ref: created.createdReferences[0].reference },
        providers: ['wahoo'], action: 'send', timeZone: 'Europe/Helsinki' }] } }, deps);

    expect(preview.providerPreviews[0]).toMatchObject({ provider: 'wahoo', availability: 'unavailable',
      summary: expect.stringContaining('cannot receive this workout') });

    const applied = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: preview.permissionMode } }, deps);

    expect(applied.providers).toEqual([expect.objectContaining({ provider: 'wahoo', status: 'blocked' })]);
    expect((await db.collection('users').doc(uid).collection('trainingDeliverySettings').get()).empty).toBe(true);
    expect(wahoo.calls).toHaveLength(0);
  });

  it('allows supported mapping updates after preview without removing native Send confirmation', async () => {
    transport!.level = 'degraded';
    const preview = await previewCreateAndSend();
    transport!.mappingVersion = 'changed-after-preview';

    const applied = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: 'combined' } }, deps);

    expect(preview.requiresConfirmation).toBe(true);
    expect(applied.status).toBe('applied');
    expect(applied.providers).toEqual([expect.objectContaining({ provider: 'garmin', status: 'applied' })]);
    const settings = await db.collection('users').doc(uid).collection('trainingDeliverySettings').get();
    expect(settings.docs.map(row => row.data())).toEqual([expect.objectContaining({ enabled: true, approvedDigest: null })]);
  });

  it('keeps extensive informational warnings bounded without removing native confirmation', async () => {
    transport!.level = 'degraded';
    transport!.assess = () => ({ level: 'degraded',
      mappingVersion: 'test-v1', digest: 'a'.repeat(64),
      issues: Array.from({ length: 20 }, (_, index) => `Distinct provider mapping change ${index + 1}`) });

    const preview = await previewCreatePlannedWorkout({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: 1, localDate: '2026-09-18', title: 'Complex ride',
        structure, delivery: { providers: ['garmin'], timeZone: 'Europe/Helsinki' } } }, deps);

    expect(preview.requiresConfirmation).toBe(true);
    expect(preview.providerPreviews[0].warningCount).toBe(1);
    expect(preview.providerPreviews[0].summary).toContain('Review each workout');
    expect(preview.providerPreviews[0].summary.length).toBeLessThanOrEqual(500);
    expect((await db.collection('users').doc(uid).collection('scheduledWorkouts').get()).empty).toBe(true);
  });

  it('creates a standalone workout, fans out only to ready providers and applies idempotently', async () => {
    const preview = await previewCreateAndSend();
    expect(preview.providerPreviews.map(item => [item.provider, item.availability])).toEqual([
      ['garmin', 'ready'], ['coros', 'unavailable'], ['wahoo', 'unavailable'], ['suunto', 'unavailable'],
    ]);

    const input = { uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: 'combined' } };

    const applied = await applyTrainingChanges(input, deps);
    expect(applied.status).toBe('applied');
    expect(applied.providers).toEqual([expect.objectContaining({ provider: 'garmin', status: 'applied' })]);
    expect(applied.createdReferences).toEqual([expect.objectContaining({ localKey: 'run', kind: 'workout' })]);
    const user = db.collection('users').doc(uid);
    const workouts = await user.collection('scheduledWorkouts').get();
    expect(workouts.size).toBe(1);
    expect(workouts.docs[0].data()).toMatchObject({ title: 'Easy run', planId: null, lifecycle: 'planned' });
    expect((await user.collection('trainingDeliverySettings').get()).docs.map(doc => doc.data()))
      .toEqual([expect.objectContaining({ provider: 'garmin', enabled: true, scope: 'workout' })]);
    await expect(applyTrainingChanges(input, deps)).resolves.toEqual(applied);
    expect((await user.collection('scheduledWorkouts').get()).size).toBe(1);
  });

  it('previews and applies a different-date plan copy with a fresh planned identity and range extension', async () => {
    const user = db.collection('users').doc(uid);

    const setup = await previewTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: 1, changes: [
        { kind: 'create-plan', localKey: 'plan', name: 'September', startDate: '2026-09-18',
          endDate: '2026-09-30', activate: false },
        { kind: 'create-workout', localKey: 'run', plan: { localKey: 'plan' }, localDate: '2026-09-20',
          title: 'Easy run', structure },
        { kind: 'set-workout-lifecycle', workout: { localKey: 'run' }, lifecycle: 'skipped' },
      ] } }, deps);

    const created = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: setup.proposalRef, permissionMode: 'schedule' } }, deps);

    const planRef = created.createdReferences.find(item => item.kind === 'plan')!.reference;
    const workoutRef = created.createdReferences.find(item => item.kind === 'workout')!.reference;
    const original = (await user.collection('scheduledWorkouts').get()).docs[0];
    await user.collection('trainingWorkoutCompletions').doc(original.id).set({
      schemaVersion: 1, workoutId: original.id, status: 'linked',
    });

    const preview = await previewTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: created.scheduleRevision, changes: [
        { kind: 'copy-workout', sourceWorkout: { ref: workoutRef }, localKey: 'duplicate',
          plan: { ref: planRef }, localDate: '2027-01-02' },
      ] } }, deps);

    expect(preview).toMatchObject({ permissionMode: 'schedule', requiresConfirmation: true,
      changes: [{ kind: 'copy-workout', summary: expect.stringContaining('2027-01-02') }] });
    expect(preview.changes[0].summary).toContain('Extend plan range: 2026-09-18 to 2027-01-02.');

    const input = { uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: 'schedule' as const } };

    const applied = await applyTrainingChanges(input, deps);
    expect(applied.status).toBe('applied');
    expect(applied.createdReferences).toEqual([expect.objectContaining({ localKey: 'duplicate', kind: 'workout' })]);
    const workouts = (await user.collection('scheduledWorkouts').get()).docs;
    expect(workouts).toHaveLength(2);
    const duplicate = workouts.find(doc => doc.id !== original.id)!;
    expect(duplicate.data()).toMatchObject({ title: 'Easy run', localDate: '2027-01-02',
      planId: original.data().planId, lifecycle: 'planned', revision: 1 });
    expect(duplicate.data().structure).toEqual(original.data().structure);
    expect((await user.collection('trainingWorkoutCompletions').doc(duplicate.id).get()).exists).toBe(false);
    expect((await original.ref.get()).data()).toMatchObject({ localDate: '2026-09-20', lifecycle: 'skipped' });
    expect((await user.collection('trainingPlans').doc(original.data().planId).get()).get('endLocalDate'))
      .toBe('2027-01-02');
    await expect(applyTrainingChanges(input, deps)).resolves.toEqual(applied);
    expect((await user.collection('scheduledWorkouts').get()).size).toBe(2);
  });

  it('does not inherit standalone delivery consent and rejects a copy after the source revision changes', async () => {
    const user = db.collection('users').doc(uid);
    const setup = await previewCreateAndSend();

    const created = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: setup.proposalRef, permissionMode: 'combined' } }, deps);

    const workoutRef = created.createdReferences.find(item => item.kind === 'workout')!.reference;
    const original = (await user.collection('scheduledWorkouts').get()).docs[0];

    const copyArguments = { expectedScheduleRevision: created.scheduleRevision, changes: [
      { kind: 'copy-workout', sourceWorkout: { ref: workoutRef }, localKey: 'duplicate',
        plan: null, localDate: '2026-09-19' },
    ] };

    const stale = await previewTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: copyArguments }, deps);

    await user.collection('scheduledWorkouts').doc(original.id).update({ revision: 2 });

    const staleResult = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: stale.proposalRef, permissionMode: 'schedule' } }, deps);

    expect(staleResult).toMatchObject({ status: 'partially_applied', changes: [{ status: 'failed' }] });
    expect((await user.collection('scheduledWorkouts').get()).size).toBe(1);

    const fresh = await previewTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: copyArguments }, deps);

    const applied = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: fresh.proposalRef, permissionMode: 'schedule' } }, deps);

    expect(applied.status).toBe('applied');
    const duplicate = (await user.collection('scheduledWorkouts').get()).docs.find(doc => doc.id !== original.id)!;
    expect(duplicate.data()).toMatchObject({ planId: null, localDate: '2026-09-19', lifecycle: 'planned' });
    expect((await user.collection('trainingDeliverySettings').get()).docs)
      .toHaveLength(1);
    expect((await user.collection('trainingDeliverySettings').get()).docs[0].id)
      .toContain(original.id);
  });

  it('keeps an authored workout when an explicitly selected provider is unavailable', async () => {
    transport = null;

    const preview = await previewTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: 1, changes: [
        { kind: 'create-workout', localKey: 'run', plan: null, localDate: '2026-09-18', title: 'Offline run', structure },
        { kind: 'provider-delivery', targetType: 'workout', target: { localKey: 'run' },
          providers: ['garmin'], action: 'send', timeZone: 'Europe/Helsinki' },
      ] } }, deps);

    expect(preview.providerPreviews[0].availability).toBe('unavailable');

    const result = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: 'combined' } }, deps);

    expect(result.status).toBe('partially_applied');
    expect(result.changes).toEqual([expect.objectContaining({ status: 'applied' })]);
    expect(result.providers).toEqual([expect.objectContaining({ status: 'blocked' })]);
    expect((await db.collection('users').doc(uid).collection('scheduledWorkouts').get()).size).toBe(1);
  });

  it('does not expose unexpected provider errors in previews or apply results', async () => {
    const secret = 'private-provider-account-token';
    deps.runtime.hasPro = async () => { throw new Error(secret); };

    await expect(previewCreateAndSend()).rejects.toThrow('cannot be previewed safely');
    await expect(previewCreateAndSend()).rejects.not.toThrow(secret);

    deps.runtime.hasPro = async () => true;
    const preview = await previewCreateAndSend();
    deps.runtime.hasPro = async () => { throw new Error(secret); };

    const result = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: 'combined' } }, deps);

    expect(result.status).toBe('partially_applied');
    expect(result.providers).toEqual([expect.objectContaining({
      status: 'blocked', message: 'Provider delivery is currently unavailable. Review its connection and try again.',
    })]);
    expect(JSON.stringify(result)).not.toContain(secret);
  });

  it('rejects misleading provider ordering and missing or invalid initial time zones', async () => {
    const base = { expectedScheduleRevision: 1, changes: [
      { kind: 'provider-delivery', targetType: 'workout', target: { localKey: 'run' },
        providers: ['garmin'], action: 'send', timeZone: 'Europe/Helsinki' },
      { kind: 'create-workout', localKey: 'run', plan: null, localDate: '2026-09-18', title: 'Late definition', structure },
    ] };

    await expect(previewTrainingChanges({ uid, connectionId: 'connection', scopes, arguments: base }, deps))
      .rejects.toThrow('must follow all plan and workout changes');

    for (const timeZone of [undefined, 'Mars/Olympus_Mons']) {
      await expect(previewTrainingChanges({ uid, connectionId: 'connection', scopes,
        arguments: { expectedScheduleRevision: 1, changes: [
          { kind: 'create-workout', localKey: 'run', plan: null, localDate: '2026-09-18', title: 'Time zone run', structure },
          { kind: 'provider-delivery', targetType: 'workout', target: { localKey: 'run' },
            providers: ['garmin'], action: 'send', ...(timeZone ? { timeZone } : {}) },
        ] } }, deps)).rejects.toThrow(timeZone ? 'valid IANA time zone' : 'requires an IANA time zone');
    }
  });

  it('blocks provider delivery when its confirmed settings revision changes after preview', async () => {
    const preview = await previewCreateAndSend();
    const proposals = await db.collection('users').doc(uid).collection('trainingMcpProposals').get();
    const operation = proposals.docs[0].data().providerOperations[0] as { targetId: string };
    await db.collection('users').doc(uid).collection('trainingDeliverySettings')
      .doc(`workout_${operation.targetId}_garmin`).set({ revision: 1 });

    const result = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: 'combined' } }, deps);

    expect(result.status).toBe('partially_applied');
    expect(result.changes).toEqual([expect.objectContaining({ status: 'applied' })]);
    expect(result.providers).toEqual([expect.objectContaining({ provider: 'garmin', status: 'blocked' })]);
  });

  it('redirects obsolete mapping-approval requests to normal sync without creating another confirmation', async () => {
    const initialPreview = await previewCreateAndSend();

    const initial = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: initialPreview.proposalRef, permissionMode: 'combined' } }, deps);

    const workoutRef = initial.createdReferences.find(item => item.kind === 'workout')!.reference;
    transport!.level = 'degraded';
    await expect(previewTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: initial.scheduleRevision, changes: [
        { kind: 'provider-delivery', targetType: 'workout', target: { ref: workoutRef },
          providers: ['garmin'], action: 'approve' },
      ] } }, deps)).rejects.toThrow('No separate mapping approval is needed');
    const user = db.collection('users').doc(uid);
    expect((await user.collection('trainingMcpProposals').get()).size).toBe(1);
    expect((await user.collection('trainingDeliverySettings').get()).docs[0].data())
      .toMatchObject({ enabled: true, approvedDigest: null });
  });

  it('rejects stale schedule state and connection-bound proposal replay', async () => {
    const preview = await previewCreateAndSend();
    const user = db.collection('users').doc(uid);
    await user.collection('mcpConnections').doc('other').set({ status: 'active', scopes,
      grantId: 'grant-2', createdAtMs: 2, revokedAtMs: null });
    await expect(applyTrainingChanges({ uid, connectionId: 'other', scopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: 'combined' } }, deps)).rejects.toThrow('invalid');
    await user.collection('trainingPlanState').doc('current').update({ revision: 2 });

    const result = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: 'combined' } }, deps);

    expect(result.status).toBe('partially_applied');
    expect(result.changes).toEqual([expect.objectContaining({ status: 'failed' })]);
    expect((await user.collection('scheduledWorkouts').get()).empty).toBe(true);
  });

  it('invalidates first-party proposals when the Assistant conversation generation changes', async () => {
    const user = db.collection('users').doc(uid);
    await user.collection('assistantConversations').doc('active').set({ conversationId: 'chat-1',
      trainingPlansEnabled: true, trainingPlanChangesEnabled: true, trainingDeliveryEnabled: false });
    const assistantScopes = [TRAINING_PLANS_SCOPE, TRAINING_PLANS_WRITE_SCOPE];

    const preview = await previewTrainingChanges({ uid, connectionId: 'first-party-assistant-v1:chat-1', scopes: assistantScopes,
      arguments: { expectedScheduleRevision: 1, changes: [
        { kind: 'create-workout', localKey: 'run', plan: null, localDate: '2026-09-18', title: 'Assistant run', structure },
      ] } }, deps);

    await user.collection('assistantConversations').doc('active').update({ conversationId: 'chat-2', trainingPlanChangesEnabled: false });
    await expect(applyTrainingChanges({ uid, connectionId: 'first-party-assistant-v1:chat-1', scopes: assistantScopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: 'schedule' } }, deps)).rejects.toThrow('permissions changed');
  });

  it('captures 25 complete app reviews without extending MCP output or writing authored/provider data', async () => {
    const user = db.collection('users').doc(uid);
    await user.collection('assistantConversations').doc('active').set({ conversationId: 'review-chat',
      trainingPlansEnabled: true, trainingPlanChangesEnabled: true, trainingDeliveryEnabled: false });
    const input = { uid, connectionId: 'first-party-assistant-v1:review-chat', scopes: [TRAINING_PLANS_SCOPE, TRAINING_PLANS_WRITE_SCOPE] };

    const preview = await previewTrainingChanges({ ...input, arguments: { expectedScheduleRevision: 1,
      changes: Array.from({ length: 25 }, (_, index) => ({ kind: 'create-workout', localKey: `run-${index}`, plan: null,
        localDate: '2026-09-18', title: `Reviewed run ${index}`, structure })) } }, deps);

    expect(preview).not.toHaveProperty('workoutReviews');
    const reviews = await loadAssistantTrainingWorkoutReviews({ ...input, proposalRef: preview.proposalRef }, deps);
    expect(reviews).toHaveLength(25);
    expect(reviews[24]).toMatchObject({ index: 24, before: null, after: { title: 'Reviewed run 24', destination: 'Standalone', structure } });
    expect(reviews[0].compatibility).toHaveLength(4);
    expect((await user.collection('scheduledWorkouts').get()).empty).toBe(true);
    expect((await user.collection('trainingDeliverySettings').get()).empty).toBe(true);
    expect((await user.collection('trainingPlanState').doc('current').get()).get('revision')).toBe(1);
    expect(JSON.stringify(reviews)).not.toMatch(/workout-mcp|destinationKey|accessGeneration|proposalRef/);
    await expect(loadAssistantTrainingWorkoutReviews({ ...input, uid: 'foreign-owner', proposalRef: preview.proposalRef }, deps)).rejects.toThrow('invalid');
    await expect(loadAssistantTrainingWorkoutReviews({ ...input, proposalRef: preview.proposalRef }, { ...deps, now: () => preview.expiresAtMs })).rejects.toThrow('expired');
    await user.collection('assistantConversations').doc('active').update({ trainingPlanChangesEnabled: false });
    await expect(loadAssistantTrainingWorkoutReviews({ ...input, proposalRef: preview.proposalRef }, deps)).rejects.toThrow('permissions changed');
  });

  it.each([false, true])('binds recovery-only review to authoritative recipes and exact destinations, preserving apply replay (plan=%s)', async inPlan => {
    const user = db.collection('users').doc(uid);
    const conversation = user.collection('assistantConversations').doc('active');
    await conversation.set({ conversationId: 'review-chat', trainingPlansEnabled: true, trainingPlanChangesEnabled: true, trainingDeliveryEnabled: false });
    const input = { uid, connectionId: 'first-party-assistant-v1:review-chat', scopes: [TRAINING_PLANS_SCOPE, TRAINING_PLANS_WRITE_SCOPE] };

    const recipe = { ...structure, nodes: [{ kind: 'repeat', id: 'block', count: 3, steps: [
      { ...structure.nodes[0], id: 'recovery', purpose: 'recovery', ending: { kind: 'time', seconds: 60 }, note: 'keep exact', targets: [
        { kind: 'heart-rate', mode: 'absolute', minimumBpm: 120, maximumBpm: 145 },
      ] }, { ...structure.nodes[0], id: 'unrelated-90', ending: { kind: 'time', seconds: 90 } },
    ] }] };

    const create = await previewTrainingChanges({ ...input, arguments: { expectedScheduleRevision: 1, changes: [
      ...(inPlan ? [{ kind: 'create-plan', localKey: 'plan', name: 'Reviewed plan', startDate: '2026-09-17', endDate: '2026-09-30', activate: false }] : []),
      { kind: 'create-workout', localKey: 'run', plan: inPlan ? { localKey: 'plan' } : null, localDate: '2026-09-18', title: 'Precise run', structure: recipe },
    ] } }, deps);

    await conversation.update({ pendingTrainingProposal: create });
    const result = await applyTrainingChanges({ ...input, arguments: { proposalRef: create.proposalRef, permissionMode: 'schedule' } }, deps);
    const workoutRef = result.createdReferences.find(reference => reference.kind === 'workout')!.reference;
    const planRef = inPlan ? result.createdReferences.find(reference => reference.kind === 'plan')!.reference : null;
    const updated = structuredClone(recipe); updated.nodes[0].steps[0].ending.seconds = 75;

    const args = { expectedScheduleRevision: inPlan ? 3 : 2, changes: [{ kind: 'update-workout', workout: { ref: workoutRef }, plan: planRef ? { ref: planRef } : null,
      localDate: '2026-09-18', title: 'Precise run', structure: updated }] };

    const preview = await previewTrainingChanges({ ...input, arguments: args }, deps);
    const reviews = await loadAssistantTrainingWorkoutReviews({ ...input, proposalRef: preview.proposalRef, recoveryDurationSeconds: 75 }, deps);
    expect(reviews[0].before?.structure).toEqual(recipe); expect(reviews[0].after?.structure).toEqual(updated);
    expect(reviews[0].after?.destination).toBe(inPlan ? 'Plan: Reviewed plan' : 'Standalone');
    const saved = (await user.collection('scheduledWorkouts').get()).docs[0];
    expect(saved.get('structure')).toEqual(recipe);
    const unsafe = structuredClone(args); unsafe.changes[0].structure.nodes[0].steps[1].ending.seconds = 75;
    const rejected = await previewTrainingChanges({ ...input, arguments: unsafe }, deps);
    await expect(loadAssistantTrainingWorkoutReviews({ ...input, proposalRef: rejected.proposalRef, recoveryDurationSeconds: 75 }, deps)).rejects.toThrow('only the timed recovery');
    await conversation.update({ pendingTrainingProposal: { ...preview, workoutReviews: reviews } });
    const apply = { ...input, arguments: { proposalRef: preview.proposalRef, permissionMode: 'schedule' } };
    const applied = await applyTrainingChanges(apply, deps);
    expect(await applyTrainingChanges(apply, deps)).toEqual(applied);
    expect((await saved.ref.get()).get('structure')).toEqual(updated);
    await expect(loadAssistantTrainingWorkoutReviews({ ...input, proposalRef: rejected.proposalRef }, deps)).rejects.toThrow('schedule changed');
  });

  it('binds Assistant writes to the exact proposal currently awaiting confirmation', async () => {
    const user = db.collection('users').doc(uid);
    await user.collection('assistantConversations').doc('active').set({ conversationId: 'chat-1',
      trainingPlansEnabled: true, trainingPlanChangesEnabled: true, trainingDeliveryEnabled: false });
    const assistantScopes = [TRAINING_PLANS_SCOPE, TRAINING_PLANS_WRITE_SCOPE];

    const preview = await previewTrainingChanges({ uid, connectionId: 'first-party-assistant-v1:chat-1', scopes: assistantScopes,
      arguments: { expectedScheduleRevision: 1, changes: [
        { kind: 'create-workout', localKey: 'run', plan: null, localDate: '2026-09-18', title: 'Assistant run', structure },
      ] } }, deps);

    const input = { uid, connectionId: 'first-party-assistant-v1:chat-1', scopes: assistantScopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: 'schedule' as const } };

    await user.collection('assistantConversations').doc('active').update({
      pendingTrainingProposal: { ...preview, proposalRef: 'newer-proposal' },
    });
    await expect(applyTrainingChanges(input, deps)).rejects.toThrow('no longer current');
    expect((await user.collection('scheduledWorkouts').get()).empty).toBe(true);

    await user.collection('assistantConversations').doc('active').update({ pendingTrainingProposal: preview });
    await expect(applyTrainingChanges(input, deps)).resolves.toMatchObject({ status: 'applied' });
    expect((await user.collection('scheduledWorkouts').get()).size).toBe(1);
  });
  it('reviews and persists early Lap without a legacy edit clearing it, and retains replay/scope/revision checks', async () => {
    const early = { ...structure, nodes: [{ kind: 'repeat', id: 'repeat', count: 2, steps: [
      { ...structure.nodes[0], ending: { kind: 'time', seconds: 90.123, allowEarlyLap: true } },
      { ...structure.nodes[0], id: 'recovery', purpose: 'recovery', ending: { kind: 'distance', meters: 400.125, allowEarlyLap: false } },
    ] }] };

    const createdPreview = await previewPlannedWorkoutV3Change({ uid, connectionId: 'connection', scopes,
      arguments: { expectedScheduleRevision: 1, change: { kind: 'create-workout', localKey: 'early', plan: null,
        localDate: '2026-09-18', title: 'Early Lap', structure: early } } }, deps);

    expect(createdPreview.changes[0].summary).toContain('Early Lap: enabled on 1');

    const created = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: createdPreview.proposalRef, permissionMode: 'schedule' } }, deps);

    const saved = (await db.collection('users').doc(uid).collection('scheduledWorkouts').get()).docs[0];
    expect(saved.get('structure')).toEqual(early);
    expect((await saved.ref.collection('revisions').get()).docs.map(doc => doc.get('snapshot.structure'))).toContainEqual(early);

    const change = { kind: 'update-workout', workout: { ref: created.createdReferences[0].reference },
      plan: null, localDate: '2026-09-19', title: 'Early Lap edited', structure };

    const args = { expectedScheduleRevision: created.scheduleRevision, change };
    await expect(previewPlannedWorkoutV2Change({ uid, connectionId: 'connection', scopes, arguments: args }, deps)).rejects.toThrow('v3');
    await expect(previewPlannedWorkoutV3Change({ uid, connectionId: 'connection', scopes: [TRAINING_PLANS_SCOPE], arguments: args }, deps)).rejects.toThrow('permission');
    const preview = await previewPlannedWorkoutV3Change({ uid, connectionId: 'connection', scopes, arguments: args }, deps);
    expect(preview.changes[0].summary).toContain('Removed from 1 previously enabled step');

    const applied = await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: 'schedule' } }, deps);

    expect((await saved.ref.get()).get('structure')).toEqual(structure);
    expect(await applyTrainingChanges({ uid, connectionId: 'connection', scopes,
      arguments: { proposalRef: preview.proposalRef, permissionMode: 'schedule' } }, deps)).toEqual(applied);
    await expect(previewPlannedWorkoutV3Change({ uid, connectionId: 'connection', scopes, arguments: args }, deps)).rejects.toThrow('schedule changed');
    expect((await db.collection('users').doc(uid).collection('trainingDeliverySettings').get()).empty).toBe(true);
  });

  it.each([undefined, 3, 10, 30] as const)('persists Garmin zones through preview/apply/replay and blocks legacy replacement (averaging: %s)', async seconds => {
    const native = { ...structure, nodes: [{ kind: 'repeat', id: 'repeat', count: 2, steps: [
      { ...structure.nodes[0], targets: [{ kind: 'power', mode: 'garmin-zone', zone: 2, ...(seconds === undefined ? {} : { garminPowerAveragingSeconds: seconds }) }] },
    ] }] };

    const input = { uid, connectionId: 'connection', scopes };

    const args = { expectedScheduleRevision: 1, change: { kind: 'create-workout', localKey: 'native', plan: null,
      localDate: '2026-09-18', title: 'Native zone', structure: native } };

    await expect(previewPlannedWorkoutV4Change({ ...input, scopes: [TRAINING_PLANS_SCOPE], arguments: args }, deps)).rejects.toThrow('permission');
    const preview = await previewPlannedWorkoutV4Change({ ...input, arguments: args }, deps);
    expect(preview.changes[0].summary).toContain('watts are unknown in QS');
    expect(preview.changes[0].summary).toContain('none → Z2');
    const apply = { ...input, arguments: { proposalRef: preview.proposalRef, permissionMode: 'schedule' } };
    const created = await applyTrainingChanges(apply, deps);
    expect(await applyTrainingChanges(apply, deps)).toEqual(created);
    const user = db.collection('users').doc(uid);
    const saved = (await user.collection('scheduledWorkouts').get()).docs[0];
    expect(saved.get('structure')).toEqual(native);
    expect((await saved.ref.collection('revisions').get()).docs.map(doc => doc.get('snapshot.structure'))).toContainEqual(native);
    const retargeted = structuredClone(native); retargeted.nodes[0].steps[0].targets[0].zone = 3;

    const retargetPreview = await previewPlannedWorkoutV4Change({ ...input, arguments: {
      expectedScheduleRevision: created.scheduleRevision, change: { kind: 'update-workout',
        workout: { ref: created.createdReferences[0].reference }, plan: null, localDate: '2026-09-18',
        title: 'Native zone', structure: retargeted } } }, deps);

    expect(retargetPreview.changes[0].summary).toContain('Z2 → Z3');

    if (seconds !== undefined) expect(retargetPreview.changes[0].summary).toContain(`Garmin power averaging used: ${seconds}s → ${seconds}s`);
    expect((await saved.ref.get()).get('structure')).toEqual(native);

    const change = { kind: 'update-workout', workout: { ref: created.createdReferences[0].reference },
      plan: null, localDate: '2026-09-19', title: 'Explicit numeric replacement', structure };

    const update = { expectedScheduleRevision: created.scheduleRevision, change };
    await expect(previewPlannedWorkoutV3Change({ ...input, arguments: update }, deps)).rejects.toThrow('v4');

    const replacement = await previewPlannedWorkoutV4Changes({ ...input, arguments: {
      expectedScheduleRevision: created.scheduleRevision, changes: [change] } }, deps);

    expect(replacement.changes[0].summary).toContain('Garmin power zones removed');

    if (seconds !== undefined) expect(replacement.changes[0].summary).toContain(`${seconds}s → default`);
    await applyTrainingChanges({ ...input, arguments: { proposalRef: replacement.proposalRef, permissionMode: 'schedule' } }, deps);
    expect((await saved.ref.get()).get('structure')).toEqual(structure);
    await expect(previewPlannedWorkoutV4Change({ ...input, arguments: update }, deps)).rejects.toThrow('schedule changed');
    expect((await user.collection('trainingDeliverySettings').get()).empty).toBe(true);
  });

  it.each(['single', 'batch'] as const)('keeps long Garmin %s reviews within the output bound without losing execution disclosures', async mode => {
    const native = parseWorkoutStructureV1({ version: 1, sport: ActivityTypes.Running, nodes: [{
      kind: 'repeat', id: 'set', count: 2, steps: Array.from({ length: 7 }, (_, index) => ({
        kind: 'step', id: `zone-${index}`, purpose: 'work', ending: { kind: 'time', seconds: 60, allowEarlyLap: true },
        targets: [{ kind: 'power', mode: 'garmin-zone', zone: index + 1, garminPowerAveragingSeconds: [3, 10, 30][index % 3] }],
      })),
    }] });

    const input = { uid, connectionId: 'connection', scopes };

    const planPreview = await previewTrainingChanges({ ...input, arguments: { expectedScheduleRevision: 1, changes: [{
      kind: 'create-plan', localKey: 'plan', name: 'Native plan', startDate: '2026-09-18', endDate: '2026-09-18', activate: false,
    }] } }, deps);

    const planResult = await applyTrainingChanges({ ...input,
      arguments: { proposalRef: planPreview.proposalRef, permissionMode: 'schedule' } }, deps);

    const plan = { ref: planResult.createdReferences[0].reference };

    const createdPreview = await previewPlannedWorkoutV4Change({ ...input, arguments: { expectedScheduleRevision: planResult.scheduleRevision,
      change: { kind: 'create-workout', localKey: 'native', plan, localDate: '2026-09-18', title: 'Native zones', structure: native } } }, deps);

    const created = await applyTrainingChanges({ ...input,
      arguments: { proposalRef: createdPreview.proposalRef, permissionMode: 'schedule' } }, deps);

    const updated = structuredClone(native);

    for (const node of updated.nodes) for (const step of node.kind === 'step' ? [node] : node.steps) {
      if (step.ending.kind === 'time') step.ending.allowEarlyLap = false;
    }

    const change = { kind: 'update-workout', workout: { ref: created.createdReferences[0].reference }, plan,
      localDate: '2026-09-19', title: 'A'.repeat(120), structure: updated };

    const preview = mode === 'single'
      ? await previewPlannedWorkoutV4Change({ ...input, arguments: { expectedScheduleRevision: created.scheduleRevision, change } }, deps)
      : await previewPlannedWorkoutV4Changes({ ...input, arguments: { expectedScheduleRevision: created.scheduleRevision, changes: [change] } }, deps);

    const summary = preview.changes[0].summary;
    expect(summary.length).toBeLessThanOrEqual(500);
    expect(summary).toContain('Update');
    expect(summary).toContain('on 2026-09-19');
    expect(summary).toContain('Extend plan range: 2026-09-18 to 2026-09-19.');
    expect(summary).toContain('Removed from 7 previously enabled steps.');
    expect(summary).toContain('3s/10s/30s → 3s/10s/30s; device support varies.');
    expect(summary).toContain('Z1, Z2, Z3, Z4, Z5, Z6, Z7 → Z1, Z2, Z3, Z4, Z5, Z6, Z7');
    expect(summary).toContain('watts are unknown in QS (Garmin settings).');
    await applyTrainingChanges({ ...input, arguments: { proposalRef: preview.proposalRef, permissionMode: 'schedule' } }, deps);
    const user = db.collection('users').doc(uid);
    const saved = (await user.collection('scheduledWorkouts').get()).docs[0];
    expect(saved.get('title')).toBe(change.title);
    expect(saved.get('structure')).toEqual(updated);
    expect((await user.collection('trainingDeliverySettings').get()).empty).toBe(true);
  });

});
