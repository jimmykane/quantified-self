import { createHash, randomUUID } from 'node:crypto';
import { Firestore } from 'firebase-admin/firestore';
import * as logger from 'firebase-functions/logger';
import { ActivityTypes } from '@sports-alliance/sports-lib';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScheduledWorkoutV1 } from '../../../../../shared/training-plans';
import type { TrainingDeliverySettingsV1 } from '../../../../../shared/training-provider-delivery';
import { DELIVERY_LEDGER, DELIVERY_QUEUE, type DeliveryLedgerV1, type DeliveryRuntime,
  type TrainingDeliveryTransport } from '../contracts';
import { deliveryContentDigest, deliveryIdentity } from '../intent';
import { processTrainingDelivery } from '../worker';
import { reconcileTrainingDeliveryPage } from '../store';
import { CorosTrainingTransport } from './transport';
import { COROS_INTEGER_CLAIMS, corosIntegerCandidate, reserveCorosIntegerIdentities } from './identities';

describe.skipIf(!process.env.FIRESTORE_EMULATOR_HOST)('COROS Training batch Firestore transactions', { timeout: 60_000 }, () => {
  const host = process.env.FIRESTORE_EMULATOR_HOST;

  if (host && !/^(127\.0\.0\.1|localhost):\d+$/.test(host)) throw new Error('Loopback emulator required.');
  const db = new Firestore({ projectId: 'demo-training-delivery' });
  const users: string[] = [];
  const now = Date.parse('2026-09-17T10:00:00Z');
  let uid: string;
  let transport: CorosTrainingTransport;
  let client: ReturnType<typeof vi.fn>;
  let runtime: DeliveryRuntime;

  const workout = (index: number): ScheduledWorkoutV1 => ({ schemaVersion: 1, id: `w${index}`, planId: null,
    revision: 1, title: `Workout ${index}`,
    localDate: new Date(Date.UTC(2026, 8, 18 + index)).toISOString().slice(0, 10), lifecycle: 'planned',
    createdAtMs: now, updatedAtMs: now + index,
    structure: { version: 1, sport: ActivityTypes.Running, nodes: [
      { kind: 'step', id: 'run', purpose: 'work', ending: { kind: 'time', seconds: 600 }, targets: [] },
    ] } });

  const seed = async (count: number, sports: readonly ActivityTypes[] = []): Promise<string[]> => {
    const user = db.collection('users').doc(uid);
    const ids: string[] = [];
    const batch = db.batch();

    for (let index = 0; index < count; index++) {
      const current = workout(index);
      current.structure.sport = sports[index] ?? current.structure.sport;
      const id = deliveryIdentity(uid, 'coros', 'destination', current.id);
      const assessment = transport.assess(current, 'destination', 'Europe/Helsinki');

      const setting: TrainingDeliverySettingsV1 = { schemaVersion: 1, scope: 'workout', scopeId: current.id,
        provider: 'coros', revision: 1, enabled: true, suppressed: false, timeZone: 'Europe/Helsinki',
        destinationKey: 'destination', connectionEpoch: 0, scopeGeneration: 0, associationPlanId: null,
        approvedDigest: assessment.level === 'degraded' ? assessment.digest : null, updatedAtMs: now };

      const ledger: DeliveryLedgerV1 = { schemaVersion: 1, id, workoutId: current.id, planId: null, provider: 'coros',
        destinationKey: 'destination', desiredGeneration: 1, connectionEpoch: 0, settingsRevision: 1,
        desiredDigest: assessment.digest, desired: 'present', status: 'pending', timeZone: 'Europe/Helsinki',
        issues: assessment.issues, approvalDigest: setting.approvedDigest, actual: null, acceptedDigest: null,
        contentDigest: deliveryContentDigest(current, setting.timeZone), acceptedContentDigest: null,
        attempt: null, lease: null, retries: 0, retryAtMs: 0, blockedConnectionGeneration: null,
        lastAttemptAtMs: null, lastAcceptedAtMs: null, updatedAtMs: now };

      batch.set(user.collection('scheduledWorkouts').doc(current.id), current);
      batch.set(user.collection('trainingDeliverySettings').doc(`workout_${current.id}_coros`), setting);
      batch.set(user.collection(DELIVERY_LEDGER).doc(id), ledger);
      batch.set(db.collection(DELIVERY_QUEUE).doc(id), { uid, kind: 'delivery', deliveryId: id, provider: 'coros',
        destinationKey: 'destination', operationKind: 'upsert', dueAtMs: 0, dispatchToken: randomUUID() });
      ids.push(id);
    }

    await batch.commit();

    return ids;
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    uid = `coros-training-${randomUUID()}`;
    users.push(uid);
    client = vi.fn(async (request: { data?: string; workoutIds?: string }, beforeSend: () => Promise<void>) => {
      await beforeSend();

      if (request.data) {
        const payload = JSON.parse(request.data);

        return { status: 200, body: { result: '0000', message: 'OK', data: {
          StartDate: payload.StartDate.replaceAll('-', ''), EndDate: payload.EndDate.replaceAll('-', ''),
        } } };
      }

      const workoutIds = JSON.parse(request.workoutIds!);

      return { status: 200, body: { result: '0000', message: 'OK', data: { successIdList: workoutIds, failIdList: [] } } };
    });
    transport = new CorosTrainingTransport(client, () => now, reserveCorosIntegerIdentities);
    runtime = { db, now: () => now, hasPro: async () => true, transport: provider => provider === 'coros' ? transport : null,
      connection: async () => ({ state: 'connected', destinationKey: 'destination', generation: 'connection', epoch: 0 }) };
    await db.collection('users').doc(uid).set({ fixture: true });
  });

  afterAll(async () => {
    for (const id of users) {
      await db.recursiveDelete(db.collection('users').doc(id));
      const jobs = await db.collection(DELIVERY_QUEUE).where('uid', '==', id).get();
      await Promise.all(jobs.docs.map(job => db.recursiveDelete(job.ref)));
      const claims = await db.collection(COROS_INTEGER_CLAIMS).where('uid', '==', id).get();
      await Promise.all(claims.docs.map(claim => claim.ref.delete()));
    }

    await db.terminate();
  }, 120_000);

  it('coalesces 30, leaves the 31st pending, and journals accepted identities atomically', async () => {
    const ids = await seed(31);
    await processTrainingDelivery(runtime, uid, ids[0]);
    expect(client).toHaveBeenCalledTimes(1);
    expect(JSON.parse(client.mock.calls[0][0].data).Workouts).toHaveLength(30);
    const ledgers = await db.collection('users').doc(uid).collection(DELIVERY_LEDGER).get();
    expect(ledgers.docs.filter(doc => doc.data().status === 'delivered')).toHaveLength(30);
    expect(ledgers.docs.filter(doc => doc.data().status === 'pending')).toHaveLength(1);
    expect((await db.collection(DELIVERY_QUEUE).where('uid', '==', uid).where('kind', '==', 'delivery').get()).size).toBe(1);
    const batches = await db.collection('users').doc(uid).collection('trainingDeliveryState').doc('current').collection('batches').get();
    expect(batches.size).toBe(1);
    expect(batches.docs[0].data()).toMatchObject({ state: 'accepted', operationKind: 'upsert' });
    expect(batches.docs[0].data().acceptedDeliveryIds).toHaveLength(30);
    expect(logger.info).toHaveBeenCalledWith('[TrainingDelivery]', {
      event: 'batch_accepted', provider: 'coros', operation: 'upsert', batchSize: 30,
      acceptedCount: 30, rejectedCount: 0, unresolvedCount: 0, skippedCount: 0,
    });
    const claims = await db.collection(COROS_INTEGER_CLAIMS).where('uid', '==', uid).get();
    expect(claims.size).toBe(31);
    expect(claims.docs.every(claim => claim.data().uid === uid)).toBe(true);
  });

  it('serializes concurrent workers and sends each workout once', async () => {
    const ids = await seed(2);
    await Promise.all([processTrainingDelivery(runtime, uid, ids[0]), processTrainingDelivery(runtime, uid, ids[1])]);
    expect(client).toHaveBeenCalledTimes(1);
    expect(JSON.parse(client.mock.calls[0][0].data).Workouts).toHaveLength(2);
  });

  it.each([false, true])('sends supported subtype folds with or without legacy approval metadata (%s)', async approved => {
    const sports = [ActivityTypes.IndoorRunning, ActivityTypes.VirtualRunning, ActivityTypes.VirtualCycling,
      ActivityTypes.Velomobile, ActivityTypes['Enduro MTB'], ActivityTypes.DownhillCycling];

    const ids = await seed(sports.length, sports);
    const user = db.collection('users').doc(uid);

    if (!approved) {
      const batch = db.batch();

      for (const [index, id] of ids.entries()) {
        batch.update(user.collection('trainingDeliverySettings').doc(`workout_w${index}_coros`), { approvedDigest: null });
        batch.update(user.collection(DELIVERY_LEDGER).doc(id), { approvalDigest: null });
      }

      await batch.commit();
    }

    await Promise.all(ids.map(id => processTrainingDelivery(runtime, uid, id)));
    const ledgers = await Promise.all(ids.map(id => user.collection(DELIVERY_LEDGER).doc(id).get()));
    expect(ledgers.every(row => row.data()?.status === 'delivered' && row.data()?.approvalDigest === null)).toBe(true);

    // Concurrent dispatch may split the batch; every stable workout is still sent once.
    const sent = client.mock.calls.flatMap(([request]) => JSON.parse(request.data).Workouts)
      .sort((a, b) => a.WorkoutDay.localeCompare(b.WorkoutDay));

    expect(sent.map(entry => entry.WorkoutType)).toEqual(['run', 'run', 'bike', 'bike', 'bike', 'bike']);
    expect(new Set(sent.map(entry => entry.Id)).size).toBe(sports.length);
    const authored = await Promise.all(sports.map((_, index) => user.collection('scheduledWorkouts').doc(`w${index}`).get()));
    expect(authored.map(row => row.data()?.structure.sport)).toEqual(sports);
  });

  it('keeps different saved time zones in separate provider batches', async () => {
    const ids = await seed(2);
    const user = db.collection('users').doc(uid);
    await user.collection('trainingDeliverySettings').doc('workout_w1_coros').update({
      timeZone: 'America/New_York', revision: 2, updatedAtMs: now + 1,
    });
    await user.collection(DELIVERY_LEDGER).doc(ids[1]).update({ timeZone: 'America/New_York' });
    await processTrainingDelivery(runtime, uid, ids[0]);
    expect(client).toHaveBeenCalledTimes(1);
    expect(JSON.parse(client.mock.calls[0][0].data).Workouts).toHaveLength(1);
    expect((await user.collection(DELIVERY_LEDGER).doc(ids[1]).get()).data()).toMatchObject({ status: 'pending' });
    expect((await db.collection(DELIVERY_QUEUE).doc(ids[1]).get()).exists).toBe(true);
    await processTrainingDelivery(runtime, uid, ids[1]);
    expect(client).toHaveBeenCalledTimes(2);
    expect(JSON.parse(client.mock.calls[1][0].data).Workouts).toHaveLength(1);
  });

  it('clears an expired unstarted attempt when another saved time zone defers that workout', async () => {
    const ids = await seed(2);
    const user = db.collection('users').doc(uid);
    await user.collection('trainingDeliverySettings').doc('workout_w1_coros').update({
      timeZone: 'America/New_York', revision: 2, updatedAtMs: now + 1,
    });
    const ledger = (await user.collection(DELIVERY_LEDGER).doc(ids[1]).get()).data() as DeliveryLedgerV1;

    const attempt = { id: 'deferred-prepared-operation', batchId: 'abandoned-batch', kind: 'upsert' as const,
      deliveryId: ids[1], generation: ledger.desiredGeneration, connectionGeneration: 'connection',
      destinationKey: 'destination', timeZone: 'America/New_York', digest: ledger.desiredDigest,
      contentDigest: ledger.contentDigest, workout: workout(1), artifact: null, progress: null };

    await user.collection(DELIVERY_LEDGER).doc(ids[1]).update({
      timeZone: 'America/New_York', attempt, lease: { id: 'expired-lease', expiresAtMs: now - 1 },
    });
    await user.collection(DELIVERY_LEDGER).doc(ids[1]).collection('attempts').doc(attempt.id)
      .set({ schemaVersion: 1, operation: attempt, state: 'prepared', startedAtMs: now - 1000 });

    await processTrainingDelivery(runtime, uid, ids[0]);

    expect(client).toHaveBeenCalledTimes(1);
    expect((await user.collection(DELIVERY_LEDGER).doc(ids[1]).get()).data())
      .toMatchObject({ status: 'pending', attempt: null, lease: null, timeZone: 'America/New_York' });
    expect((await user.collection(DELIVERY_LEDGER).doc(ids[1]).collection('attempts').doc(attempt.id).get()).data())
      .toMatchObject({ state: 'superseded', reason: 'request_not_started' });
    expect((await db.collection(DELIVERY_QUEUE).doc(ids[1]).get()).exists).toBe(true);

    await processTrainingDelivery(runtime, uid, ids[1]);
    expect(client).toHaveBeenCalledTimes(2);
    expect((await user.collection(DELIVERY_LEDGER).doc(ids[1]).get()).data())
      .toMatchObject({ status: 'delivered', attempt: null, lease: null });
  });

  it('retains stable workout identities across an authored edit', async () => {
    const [id] = await seed(1);
    await processTrainingDelivery(runtime, uid, id);
    const firstPayload = JSON.parse(client.mock.calls[0][0].data);
    const firstId = firstPayload.Workouts[0].Id;
    const user = db.collection('users').doc(uid);
    await user.collection('scheduledWorkouts').doc('w0').update({ title: 'Edited workout', revision: 2, updatedAtMs: now + 1000 });
    const ledger = (await user.collection(DELIVERY_LEDGER).doc(id).get()).data() as DeliveryLedgerV1;
    await user.collection(DELIVERY_LEDGER).doc(id).update({ acceptedDigest: 'obsolete' });
    await db.collection(DELIVERY_QUEUE).doc(id).set({ uid, kind: 'delivery', deliveryId: id, provider: 'coros',
      destinationKey: 'destination', operationKind: 'upsert', dueAtMs: 0, dispatchToken: randomUUID() });
    await processTrainingDelivery(runtime, uid, id);
    expect(client).toHaveBeenCalledTimes(2);
    expect(JSON.parse(client.mock.calls[1][0].data).Workouts[0]).toMatchObject({ Id: firstId, Title: 'Edited workout' });
    expect((await user.collection(DELIVERY_LEDGER).doc(id).get()).data()).toMatchObject({ status: 'delivered',
      actual: { ids: { workout: String(firstId) } } });
    expect(ledger.actual?.ids.workout).toBe(String(firstId));
  });

  it('allocates the next stable candidate when a partner integer is already claimed', async () => {
    const [id] = await seed(1);

    const bindingDigest = createHash('sha256')
      .update(JSON.stringify(['coros-workout', 'destination', 'w0'])).digest('hex');

    let collided = 0;

    for (let probe = 0; probe < 32; probe++) {
      const candidate = corosIntegerCandidate('workout', bindingDigest, probe);

      if (!(await db.collection(COROS_INTEGER_CLAIMS).doc(String(candidate)).get()).exists) {
        collided = candidate; break;
      }
    }

    expect(collided).toBeGreaterThan(0);
    const blocker = db.collection(COROS_INTEGER_CLAIMS).doc(String(collided));
    await blocker.set({ schemaVersion: 1, provider: 'coros', kind: 'workout', uid: 'another-user',
      bindingDigest: 'b'.repeat(64), integerId: collided });

    try {
      await processTrainingDelivery(runtime, uid, id);
      const deliveredId = JSON.parse(client.mock.calls[0][0].data).Workouts[0].Id;
      expect(deliveredId).not.toBe(collided);
      expect((await db.collection(COROS_INTEGER_CLAIMS).doc(String(deliveredId)).get()).data())
        .toMatchObject({ uid, kind: 'workout', bindingDigest, integerId: deliveredId });
    } finally { await blocker.delete(); }
  });

  it('recovers its own retained partner claim when the user mapping is missing', async () => {
    const [id] = await seed(1);

    const bindingDigest = createHash('sha256')
      .update(JSON.stringify(['coros-workout', 'destination', 'w0'])).digest('hex');

    let retained = 0;

    for (let probe = 0; probe < 32; probe++) {
      const candidate = corosIntegerCandidate('workout', bindingDigest, probe);

      if (!(await db.collection(COROS_INTEGER_CLAIMS).doc(String(candidate)).get()).exists) {
        retained = candidate; break;
      }
    }

    expect(retained).toBeGreaterThan(0);
    await db.collection(COROS_INTEGER_CLAIMS).doc(String(retained)).set({
      schemaVersion: 1, provider: 'coros', kind: 'workout', uid, bindingDigest, integerId: retained,
    });
    await processTrainingDelivery(runtime, uid, id);
    expect(JSON.parse(client.mock.calls[0][0].data).Workouts[0].Id).toBe(retained);

    const mappings = await db.collection('users').doc(uid).collection('trainingDeliveryState').doc('current')
      .collection('corosIntegerIdentities').where('bindingDigest', '==', bindingDigest).get();

    expect(mappings.size).toBe(1);
    expect(mappings.docs[0].data()).toMatchObject({ integerId: retained, workoutId: 'w0' });
  });

  it('recovers an expired prepared attempt that provably never started a request', async () => {
    const [id] = await seed(1);
    const user = db.collection('users').doc(uid);
    const ledger = (await user.collection(DELIVERY_LEDGER).doc(id).get()).data() as DeliveryLedgerV1;
    const abandonedBatchId = randomUUID();

    const attempt = { id: 'prepared-operation', batchId: abandonedBatchId, kind: 'upsert' as const,
      deliveryId: id, generation: ledger.desiredGeneration, connectionGeneration: 'connection',
      destinationKey: 'destination', timeZone: ledger.timeZone, digest: ledger.desiredDigest,
      contentDigest: ledger.contentDigest, workout: workout(0), artifact: null, progress: null };

    await user.collection(DELIVERY_LEDGER).doc(id).update({ attempt,
      lease: { id: 'expired-lease', expiresAtMs: now - 1 } });
    await user.collection(DELIVERY_LEDGER).doc(id).collection('attempts').doc(attempt.id)
      .set({ schemaVersion: 1, operation: attempt, state: 'prepared', startedAtMs: now - 1000 });

    const abandonedBatch = user.collection('trainingDeliveryState').doc('current')
      .collection('batches').doc(abandonedBatchId);

    await abandonedBatch.set({ schemaVersion: 1, state: 'prepared', createdAtMs: now - 1000 });
    await processTrainingDelivery(runtime, uid, id);
    expect(client).toHaveBeenCalledTimes(1);
    expect((await user.collection(DELIVERY_LEDGER).doc(id).get()).data()).toMatchObject({ status: 'delivered', attempt: null });
    expect((await user.collection(DELIVERY_LEDGER).doc(id).collection('attempts').doc(attempt.id).get()).data())
      .toMatchObject({ state: 'superseded', reason: 'request_not_started' });
    expect((await abandonedBatch.get()).data())
      .toMatchObject({ state: 'superseded', reason: 'request_not_started' });
  });

  it('stops uncertain batches in needs_attention without blindly resending', async () => {
    client.mockImplementationOnce(async (_request, beforeSend) => { await beforeSend(); throw new Error('lost response'); });
    const [id] = await seed(1);
    await processTrainingDelivery(runtime, uid, id);
    expect((await db.collection('users').doc(uid).collection(DELIVERY_LEDGER).doc(id).get()).data())
      .toMatchObject({ status: 'needs_attention', attempt: { progress: { state: 'started' } } });
    await processTrainingDelivery(runtime, uid, id);
    expect(client).toHaveBeenCalledTimes(1);
  });

  it('retries a transient admission-read failure without sending a COROS request', async () => {
    const [id] = await seed(1);
    let connectionReads = 0;
    runtime.connection = async () => {
      connectionReads++;

      if (connectionReads === 2) throw new Error('transient Firestore read');

      return { state: 'connected', destinationKey: 'destination', generation: 'connection', epoch: 0 };
    };

    await processTrainingDelivery(runtime, uid, id);

    expect(client).not.toHaveBeenCalled();
    expect((await db.collection('users').doc(uid).collection(DELIVERY_LEDGER).doc(id).get()).data())
      .toMatchObject({ status: 'retrying', attempt: null, lease: null, retries: 1 });
    expect((await db.collection(DELIVERY_QUEUE).doc(id).get()).data())
      .toMatchObject({ kind: 'delivery', provider: 'coros', operationKind: 'upsert' });
  });

  it('rejects malformed accepted batch artifacts before changing remote state projections', async () => {
    const [id] = await seed(1);
    const base = transport;

    const malformed: TrainingDeliveryTransport = {
      mappingVersion: base.mappingVersion,
      horizonDays: base.horizonDays,
      assess: base.assess.bind(base),
      canRemove: base.canRemove.bind(base),
      execute: base.execute.bind(base),
      recover: base.recover.bind(base),
      batch: { maxSize: 30, execute: async (operations, beforeSend) => {
        await beforeSend();

        return operations.map(operation => ({ operationId: operation.id, state: 'accepted' as const, artifact: null }));
      }, reserveIdentities: reserveCorosIntegerIdentities },
    };

    runtime.transport = provider => provider === 'coros' ? malformed : null;
    await processTrainingDelivery(runtime, uid, id);
    expect((await db.collection('users').doc(uid).collection(DELIVERY_LEDGER).doc(id).get()).data())
      .toMatchObject({ status: 'needs_attention', actual: null, attempt: { progress: { state: 'started' } } });
  });

  it('preserves the committed acceptance if the settlement transaction loses its acknowledgement', async () => {
    const [id] = await seed(1);
    const runTransaction = db.runTransaction.bind(db);
    const transaction = vi.spyOn(db, 'runTransaction');
    let acknowledgementLost = false;
    client.mockImplementationOnce(async (request, beforeSend) => {
      await beforeSend();
      const { StartDate, EndDate } = JSON.parse(request.data);
      transaction.mockImplementationOnce(async (update, options) => {
        await runTransaction(update, options);
        acknowledgementLost = true;
        throw new Error('Synthetic loss of the settlement acknowledgement');
      });

      return { status: 200, body: { result: '0000', data: { StartDate, EndDate } } };
    });

    try {
      await processTrainingDelivery(runtime, uid, id);
    } finally {
      transaction.mockRestore();
    }

    expect(acknowledgementLost).toBe(true);
    const user = db.collection('users').doc(uid);
    const ledger = user.collection(DELIVERY_LEDGER).doc(id);
    expect((await ledger.get()).data()).toMatchObject({ status: 'delivered', attempt: null, lease: null });
    expect((await ledger.collection('attempts').get()).docs.map(doc => doc.get('state'))).toEqual(['accepted']);
    const batches = await user.collection('trainingDeliveryState').doc('current').collection('batches').get();
    expect(batches.docs.map(doc => doc.data())).toEqual([
      expect.objectContaining({ state: 'accepted', acceptedDeliveryIds: [id] }),
    ]);
    expect(batches.docs[0].get('failureKind')).toBeUndefined();
    expect((await db.collection(DELIVERY_QUEUE).doc(id).get()).exists).toBe(false);
    await processTrainingDelivery(runtime, uid, id);
    expect(client).toHaveBeenCalledOnce();
    expect(logger.warn).not.toHaveBeenCalledWith('[TrainingDelivery]', expect.objectContaining({ event: 'batch_failure' }));
  });

  it('reports a rejected upsert as an acceptance failure rather than a removal failure', async () => {
    const [id] = await seed(1);
    const base = transport;

    const rejected: TrainingDeliveryTransport = {
      mappingVersion: base.mappingVersion,
      horizonDays: base.horizonDays,
      assess: base.assess.bind(base),
      canRemove: base.canRemove.bind(base),
      execute: base.execute.bind(base),
      recover: base.recover.bind(base),
      batch: { maxSize: 30, execute: async (operations, beforeSend) => {
        await beforeSend();

        return operations.map(operation => ({ operationId: operation.id, state: 'rejected' as const, artifact: null }));
      }, reserveIdentities: reserveCorosIntegerIdentities },
    };

    runtime.transport = provider => provider === 'coros' ? rejected : null;
    await processTrainingDelivery(runtime, uid, id);
    expect((await db.collection('users').doc(uid).collection(DELIVERY_LEDGER).doc(id).get()).data())
      .toMatchObject({ status: 'failed', issues: ['COROS could not accept this workout.'] });

    const batches = await db.collection('users').doc(uid).collection('trainingDeliveryState').doc('current')
      .collection('batches').get();

    expect(batches.docs).toHaveLength(1);
    expect(batches.docs[0].data()).toMatchObject({ state: 'rejected', rejectedDeliveryIds: [id] });
    expect(logger.warn).toHaveBeenCalledWith('[TrainingDelivery]', {
      event: 'batch_failure', category: 'terminal', provider: 'coros', operation: 'upsert', batchSize: 1,
      acceptedCount: 0, rejectedCount: 1, unresolvedCount: 0, skippedCount: 0,
    });
    expect(logger.info).not.toHaveBeenCalledWith('[TrainingDelivery]', expect.objectContaining({ event: 'batch_accepted' }));
  });

  it('journals a reported push deletion as unresolved while confirming the other workout', async () => {
    const ids = await seed(2);
    const user = db.collection('users').doc(uid);
    await user.collection('trainingDeliveryState').doc('current').set({ revision: 1 });
    client.mockImplementationOnce(async (request: { data?: string }, beforeSend: () => Promise<void>) => {
      await beforeSend();
      const payload = JSON.parse(request.data!);

      return { status: 200, body: { result: '0000', data: {
        startDate: payload.StartDate, endDate: payload.EndDate, deletedIds: [payload.Workouts[0].Id],
      } } };
    });
    await processTrainingDelivery(runtime, uid, ids[0]);

    for (let page = 0; page < 5 && await reconcileTrainingDeliveryPage(runtime, uid); page++) { /* drain */ }

    await processTrainingDelivery(runtime, uid, ids[0]);
    expect(client).toHaveBeenCalledOnce();
    const [uncertain, accepted] = await Promise.all(ids.map(id => user.collection('trainingDeliveryStatuses').doc(id).get()));
    expect(uncertain.data()).toMatchObject({ status: 'needs_attention', hasRemoteCopy: false,
      issues: ['COROS reported a deletion while saving this workout.'] });
    expect(uncertain.data()).not.toHaveProperty('reason');
    const attempts = await user.collection(DELIVERY_LEDGER).doc(ids[0]).collection('attempts').get();
    expect(attempts.docs).toHaveLength(1);
    expect(attempts.docs[0].data()).toMatchObject({ outcome: { state: 'unresolved', reason: 'reported_deletion' } });
    expect(accepted.data()).toMatchObject({ status: 'delivered', hasRemoteCopy: true });
    expect(logger.warn).toHaveBeenCalledWith('[TrainingDelivery]', expect.objectContaining({ provider: 'coros',
      event: 'batch_failure', category: 'uncertain', acceptedCount: 1, unresolvedCount: 1 }));
  });

  it('reports the committed accepted, rejected and unresolved counts for a mixed withdrawal', async () => {
    const ids = await seed(3);
    await processTrainingDelivery(runtime, uid, ids[0]);
    vi.clearAllMocks();
    const user = db.collection('users').doc(uid);
    const refs = ids.map(id => user.collection(DELIVERY_LEDGER).doc(id));
    const remoteIds = (await db.getAll(...refs)).map(doc => Number(doc.get('actual.ids.workout')));
    const batch = db.batch();

    for (const [index, id] of ids.entries()) {
      batch.update(user.collection('trainingDeliverySettings').doc(`workout_w${index}_coros`), {
        enabled: false, revision: 2, updatedAtMs: now + 1,
      });
      batch.set(db.collection(DELIVERY_QUEUE).doc(id), { uid, kind: 'delivery', deliveryId: id, provider: 'coros',
        destinationKey: 'destination', operationKind: 'remove', dueAtMs: 0, dispatchToken: randomUUID() });
    }

    await batch.commit();
    client.mockImplementationOnce(async (request, beforeSend) => {
      await beforeSend();
      expect(JSON.parse(request.workoutIds).sort()).toEqual([...remoteIds].sort());

      return { status: 200, body: { result: '0000', data: { successIdList: [remoteIds[0]], failIdList: [remoteIds[1]] } } };
    });

    await processTrainingDelivery(runtime, uid, ids[0]);

    const settled = await db.getAll(...refs);
    expect(settled.map(doc => doc.get('status'))).toEqual(['removed', 'failed', 'needs_attention']);
    expect(settled.map(doc => doc.get('actual') !== null)).toEqual([false, true, true]);
    expect(logger.warn).toHaveBeenCalledWith('[TrainingDelivery]', {
      event: 'batch_failure', category: 'uncertain', provider: 'coros', operation: 'remove', batchSize: 3,
      acceptedCount: 1, rejectedCount: 1, unresolvedCount: 1, skippedCount: 0,
    });
    expect(logger.info).not.toHaveBeenCalledWith('[TrainingDelivery]', expect.objectContaining({ event: 'batch_accepted' }));
  });

  it.each([
    ['30009', 'provider_unavailable', 'not enabled', false],
    ['5006', 'reconnect_required', 'Reconnect COROS', true],
  ] as const)('projects COROS result %s as %s', async (result, status, issue, blocksConnection) => {
    client.mockImplementationOnce(async (_request, beforeSend) => {
      await beforeSend();

      return { status: 200, body: { result, message: 'redacted' } };
    });
    const [id] = await seed(1);
    await processTrainingDelivery(runtime, uid, id);
    const ledger = (await db.collection('users').doc(uid).collection(DELIVERY_LEDGER).doc(id).get()).data();
    expect(ledger).toMatchObject({ status, issues: [expect.stringContaining(issue)] });
    expect(ledger?.blockedConnectionGeneration !== null).toBe(blocksConnection);
  });

  it('retires a batch safely when Stop sync wins before transport', async () => {
    const [id] = await seed(1);
    const base = transport;

    const racing: TrainingDeliveryTransport = {
      mappingVersion: base.mappingVersion,
      horizonDays: base.horizonDays,
      assess: base.assess.bind(base),
      canRemove: base.canRemove.bind(base),
      execute: base.execute.bind(base),
      recover: base.recover.bind(base),
      batch: { maxSize: 30, execute: async (_operations, beforeSend, guard) => {
        await beforeSend();
        await db.collection('users').doc(uid).collection('trainingDeliverySettings').doc('workout_w0_coros')
          .update({ enabled: false, revision: 2, updatedAtMs: now + 1 });
        await guard(true);
        throw new Error('unreachable');
      }, reserveIdentities: reserveCorosIntegerIdentities },
    };

    runtime.transport = provider => provider === 'coros' ? racing : null;
    await processTrainingDelivery(runtime, uid, id);
    expect((await db.collection('users').doc(uid).collection(DELIVERY_LEDGER).doc(id).get()).data())
      .toMatchObject({ status: 'pending', attempt: null, lease: null, issues: [] });
    expect((await db.collection('users').doc(uid).collection('trainingDeliveryState').doc('current')
      .collection('batches').get()).docs[0].data()).toMatchObject({ state: 'superseded' });
    expect(logger.info).toHaveBeenCalledWith('[TrainingDelivery]', expect.objectContaining({
      event: 'stale_suppressed', provider: 'coros', affectedCount: 1,
    }));
    expect(logger.warn).not.toHaveBeenCalledWith('[TrainingDelivery]', expect.objectContaining({ event: 'batch_failure' }));
  });

  it('suppresses a stale batch when an omitted QS edit arrives before the provider write', async () => {
    const [id] = await seed(1);
    const assessment = transport.assess(workout(0), 'destination', 'Europe/Helsinki');
    vi.spyOn(transport, 'assess').mockReturnValue(assessment);
    let posted = false;
    client.mockImplementationOnce(async (_request, beforeSend) => {
      await db.collection('users').doc(uid).collection('scheduledWorkouts').doc('w0')
        .update({ title: 'New full prescription outside the provider payload' });
      await beforeSend();
      posted = true;

      return { status: 200, body: { result: '0000', data: { StartDate: '20260918', EndDate: '20260918' } } };
    });
    await processTrainingDelivery(runtime, uid, id);
    expect(posted).toBe(false);
    const user = db.collection('users').doc(uid);
    expect((await user.collection(DELIVERY_LEDGER).doc(id).get()).data())
      .toMatchObject({ status: 'pending', attempt: null, lease: null, actual: null });
    expect((await user.collection('trainingDeliveryState').doc('current').collection('batches').get()).docs[0].get('state'))
      .toBe('superseded');
  });

  it.each([false, true])('retains late removal evidence after lease ownership changes (completed: %s)', async completed => {
    const [id] = await seed(1);
    await processTrainingDelivery(runtime, uid, id);
    const user = db.collection('users').doc(uid);
    await user.collection('trainingDeliverySettings').doc('workout_w0_coros')
      .update({ enabled: false, revision: 2, updatedAtMs: now + 1 });
    await db.collection(DELIVERY_QUEUE).doc(id).set({ uid, kind: 'delivery', deliveryId: id, provider: 'coros',
      destinationKey: 'destination', operationKind: 'remove', dueAtMs: 0, dispatchToken: randomUUID() });
    const base = transport;

    const racing: TrainingDeliveryTransport = {
      mappingVersion: base.mappingVersion,
      horizonDays: base.horizonDays,
      assess: base.assess.bind(base),
      canRemove: base.canRemove.bind(base),
      execute: base.execute.bind(base),
      recover: base.recover.bind(base),
      batch: { maxSize: 30, execute: async (operations, beforeSend) => {
        await beforeSend();
        await user.collection(DELIVERY_LEDGER).doc(id).update(completed
          ? { lease: null, status: 'needs_attention', completionLinkId: 'linked-completion',
            actual: { ...operations[0].artifact, completed: true }, issues: ['Unconfirmed withdrawal.'] }
          : { 'lease.id': 'replacement-lease' });

        return operations.map(operation => ({ operationId: operation.id, state: 'accepted' as const, artifact: null }));
      }, reserveIdentities: reserveCorosIntegerIdentities },
    };

    runtime.transport = provider => provider === 'coros' ? racing : null;
    await processTrainingDelivery(runtime, uid, id);
    const ref = user.collection(DELIVERY_LEDGER).doc(id);
    const ledger = (await ref.get()).data() as DeliveryLedgerV1;
    expect(ledger).toMatchObject(completed
      ? { status: 'needs_attention', completionLinkId: 'linked-completion', actual: { completed: true }, issues: ['Unconfirmed withdrawal.'] }
      : { status: 'needs_attention', actual: null, issues: ['COROS responded after delivery ownership changed. Review before retrying.'] });
    const lateEvidence = await ref.collection('attempts').doc(ledger.attempt!.id).collection('lateAcceptances').get();
    expect(lateEvidence.docs).toHaveLength(1);
    expect(lateEvidence.docs[0].data()).toMatchObject({ outcome: { state: 'accepted', artifact: null } });
  });

  it('does not let an older late response regress a newer operation artifact', async () => {
    const [id] = await seed(1);
    const user = db.collection('users').doc(uid);
    const base = transport;

    const racing: TrainingDeliveryTransport = {
      mappingVersion: base.mappingVersion,
      horizonDays: base.horizonDays,
      assess: base.assess.bind(base),
      canRemove: base.canRemove.bind(base),
      execute: base.execute.bind(base),
      recover: base.recover.bind(base),
      batch: { maxSize: 30, execute: async (operations, beforeSend) => {
        await beforeSend();
        const newerArtifact = { ids: { workout: '987654', athlete: '55' }, localDate: '2026-09-19', completed: false };
        await user.collection(DELIVERY_LEDGER).doc(id).update({
          attempt: { ...operations[0], id: 'newer-operation', artifact: newerArtifact },
          lease: { id: 'newer-lease', expiresAtMs: now + 60_000 },
          actual: newerArtifact,
          acceptedDigest: 'newer-digest',
          status: 'retrying',
          issues: ['Newer operation owns this delivery.'],
        });

        return operations.map(operation => ({ operationId: operation.id, state: 'accepted' as const,
          artifact: { ids: { workout: String(operation.providerIdentity!.workoutId), athlete: '55' },
            localDate: operation.workout!.localDate, completed: false } }));
      }, reserveIdentities: reserveCorosIntegerIdentities },
    };

    runtime.transport = provider => provider === 'coros' ? racing : null;
    await processTrainingDelivery(runtime, uid, id);
    expect((await user.collection(DELIVERY_LEDGER).doc(id).get()).data()).toMatchObject({
      status: 'retrying',
      issues: ['Newer operation owns this delivery.'],
      actual: { ids: { workout: '987654' } },
      acceptedDigest: 'newer-digest',
      attempt: { id: 'newer-operation' },
      lease: { id: 'newer-lease' },
    });
    expect((await db.collection(DELIVERY_QUEUE).doc(id).get()).exists).toBe(true);

    const late = await user.collection(DELIVERY_LEDGER).doc(id).collection('attempts')
      .where('state', '==', 'started').limit(1).get();

    expect(late.empty).toBe(false);
    expect((await late.docs[0].ref.collection('lateAcceptances').get()).size).toBe(1);
    const journal = await user.collection('trainingDeliveryState').doc('current').collection('batches').get();
    expect(journal.docs.map(doc => doc.data())).toEqual([expect.objectContaining({
      state: 'superseded', acceptedDeliveryIds: [], rejectedDeliveryIds: [], unresolvedDeliveryIds: [],
      skippedDeliveryIds: [id],
    })]);
    expect(logger.info).not.toHaveBeenCalledWith('[TrainingDelivery]', expect.objectContaining({ event: 'batch_accepted' }));
    expect(logger.warn).not.toHaveBeenCalledWith('[TrainingDelivery]', expect.objectContaining({ event: 'batch_failure' }));
  });
});
