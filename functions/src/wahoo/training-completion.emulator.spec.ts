import { createHash, randomUUID } from 'node:crypto';
import { Firestore } from 'firebase-admin/firestore';
import { ActivityTypes, ServiceNames } from '@sports-alliance/sports-lib';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { deliveryIdentity } from '../training-plans/delivery/intent';
import { DELIVERY_LEDGER, type DeliveryLedgerV1 } from '../training-plans/delivery/contracts';
import { WAHOO_API_SCOPES } from './constants';
import { retainWahooTrainingCompletion } from './training-completion';
import { projectStrengthWorkoutToV1 } from '../../../shared/strength-workout';
import { wahooFixtureStrengthDetails } from '../training-plans/delivery/test-support/wahoo-http-fixture';
import { WAHOO_SPORT_FIXTURES } from '../training-plans/delivery/test-support/wahoo-sport-fixtures';
import { wahooTrainingFitFixture } from '../training-plans/delivery/test-support/wahoo-fit-fixture';
import { wahooIdentities } from '../training-plans/delivery/wahoo/mapping';

describe.skipIf(!process.env.FIRESTORE_EMULATOR_HOST)(
  'Wahoo exact Training completion correlation with real Firestore',
  { timeout: 30_000 },
  () => {
    const host = process.env.FIRESTORE_EMULATOR_HOST;

    if (host && !/^(127\.0\.0\.1|localhost):\d+$/.test(host)) throw new Error('Loopback required');
    const db = new Firestore({ projectId: 'demo-training-wahoo-completion' });
    const users: string[] = [];
    const account = '123';
    const workoutId = '456';
    const planId = '789';
    const workoutToken = `qs-workout-${'a'.repeat(43)}`;
    let uid: string;
    let destinationKey: string;
    const user = () => db.collection('users').doc(uid);

    const accountGuard = () => ({
      providerUserId: account,
      connectionStateGeneration: 'connection',
      activeCredentialGeneration: 'credential',
      credential: null,
    });

    const retain = (overrides: Partial<{
      eventId: string;
      workoutId: string;
      planId: string;
      workoutToken: string;
      workoutSummaryId: string;
    }> = {}) => retainWahooTrainingCompletion(
      db,
      uid,
      overrides.eventId ?? 'event',
      accountGuard(),
      overrides.workoutId ?? workoutId,
      overrides.planId ?? planId,
      overrides.workoutToken ?? workoutToken,
      overrides.workoutSummaryId ?? '999',
      [{ id: 'activity', startTimeMs: Date.parse('2026-09-17T07:00:00Z') }],
      Date.parse('2026-09-17T08:00:00Z'),
    );

    async function seedLedger(id = 'delivery', scheduledWorkoutId = 'workout', completed = false): Promise<void> {
      const ledger: DeliveryLedgerV1 = {
        schemaVersion: 1,
        id,
        workoutId: scheduledWorkoutId,
        planId: 'plan',
        provider: 'wahoo',
        destinationKey,
        desiredGeneration: 1,
        connectionEpoch: 0,
        settingsRevision: 1,
        desiredDigest: 'desired',
        desired: completed ? 'preserve' : 'present',
        status: completed ? 'completed' : 'delivered',
        timeZone: 'Europe/Helsinki',
        issues: [],
        approvalDigest: null,
        actual: {
          ids: {
            plan: planId,
            workout: workoutId,
            externalId: `qs-plan-${'a'.repeat(43)}`,
            workoutToken,
            association: `${workoutId}:${planId}`,
          },
          localDate: '2026-09-17',
          completed,
        },
        acceptedDigest: 'desired',
        contentDigest: 'content',
        acceptedContentDigest: 'content',
        attempt: null,
        lease: null,
        retries: 0,
        retryAtMs: 0,
        blockedConnectionGeneration: null,
        lastAttemptAtMs: 1,
        lastAcceptedAtMs: 1,
        updatedAtMs: 1,
      };

      await user().collection(DELIVERY_LEDGER).doc(id).set(ledger);
    }

    beforeEach(async () => {
      uid = `wahoo-completion-${randomUUID()}`;
      users.push(uid);
      destinationKey = deliveryIdentity(uid, 'wahoo', account, 'account');
      await user().set({ test: true });
      await user().collection('meta').doc(ServiceNames.WahooAPI).set({
        connectionState: 'connected',
        connectionStateGeneration: 'connection',
        providerUserId: account,
      });
      const root = db.collection('wahooAPIAccessTokens').doc(uid);
      await root.set({ activeOAuthCredentialGeneration: 'credential' });
      await root.collection('tokens').doc(account).set({
        serviceName: ServiceNames.WahooAPI,
        wahooUserID: account,
        tokenCredentialGeneration: 'credential',
        scope: WAHOO_API_SCOPES,
      });
      await user().collection('events').doc('event').set({ test: true });
      await user().collection('scheduledWorkouts').doc('workout').set({
        schemaVersion: 1,
        id: 'workout',
        planId: 'plan',
        title: 'Wahoo run',
        localDate: '2026-09-17',
        revision: 2,
        lifecycle: 'planned',
        createdAtMs: 1,
        updatedAtMs: 2,
        structure: {
          version: 1,
          sport: ActivityTypes.Running,
          nodes: [{ kind: 'step', id: 'step', purpose: 'work', ending: { kind: 'time', seconds: 600 }, targets: [] }],
        },
      });
      await seedLedger();
    });

    afterAll(async () => {
      for (const id of users) {
        await db.recursiveDelete(db.collection('users').doc(id));
        await db.recursiveDelete(db.collection('wahooAPIAccessTokens').doc(id));
        await db.recursiveDelete(db.collection('userDeletionTombstones').doc(id));
      }

      await db.terminate();
    });

    it('links the exact delivered identifiers and is idempotent', async () => {
      expect(await retain()).toEqual({ retained: true, linkedWorkoutIds: ['workout'] });
      expect(await retain()).toEqual({ retained: true, linkedWorkoutIds: ['workout'] });
      expect((await user().collection('trainingWorkoutCompletions').doc('workout').get()).data()).toMatchObject({
        provider: 'wahoo',
        matchMethod: 'provider_marker',
        eventId: 'event',
        activityId: 'activity',
        workoutRevisionAtLink: 2,
        timing: 'on_date',
      });
      expect((await user().collection(DELIVERY_LEDGER).doc('delivery').get()).data()).toMatchObject({
        status: 'completed',
        desired: 'preserve',
        completionLinkId: expect.any(String),
        actual: { completed: true },
      });
      expect((await user().collection('events').doc('event')
        .collection('trainingCompletionEvidence').doc('wahoo').get()).data()).toMatchObject({
        sourceProvider: 'wahoo',
        workoutId,
        planId,
        workoutSummaryId: '999',
        workoutTokenDigest: createHash('sha256').update(workoutToken).digest('hex'),
        outcome: 'already_linked',
      });
      await user().collection('scheduledWorkouts').doc('workout').update({ localDate: '2026-09-18', revision: 3 });
      expect(await retain()).toEqual({ retained: true, linkedWorkoutIds: ['workout'] });
      expect((await user().collection('trainingWorkoutCompletions').doc('workout').get()).data())
        .toMatchObject({ scheduledLocalDate: '2026-09-17', workoutRevisionAtLink: 2 });
    });

    it.each([...WAHOO_SPORT_FIXTURES.map(row => row.sport), ActivityTypes.StrengthTraining])('links %s by exact owned Plan/Workout/token, never sport/title inference', async sport => {
      const ref = user().collection('scheduledWorkouts').doc('workout');

      if (sport === ActivityTypes.StrengthTraining) {
        const details = wahooFixtureStrengthDetails('workout');
        await ref.update({ structure: projectStrengthWorkoutToV1(details), title: 'Synthetic timed strength' });
        await ref.collection('strengthDetails').doc('current').set(details);
      } else {
        await ref.update({ 'structure.sport': sport });
      }

      expect((await retain({ workoutToken: `qs-workout-${'b'.repeat(43)}` })).linkedWorkoutIds).toEqual([]);
      expect((await user().collection('trainingWorkoutCompletions').doc('workout').get()).exists).toBe(false);
      expect((await retain()).linkedWorkoutIds).toEqual(['workout']);
      expect((await retain()).linkedWorkoutIds).toEqual(['workout']);
      expect((await user().collection('trainingWorkoutCompletions').doc('workout').get()).data())
        .toMatchObject({ provider: 'wahoo', eventId: 'event', activityId: 'activity', matchMethod: 'provider_marker' });
      expect((await ref.get()).data()?.structure.sport).toBe(sport);
    });

    it('defers a candidate link while a plan restore is staged, then links after publication', async () => {
      const lock = user().collection('trainingPlanState').doc('current')
        .collection('planDeletionLocks').doc('_bulk_restore');

      await lock.set({ test: true });
      await expect(retain()).rejects.toThrow('plan restore is in progress');
      expect((await user().collection('trainingWorkoutCompletions').doc('workout').get()).exists).toBe(false);
      await lock.delete();
      expect((await retain()).linkedWorkoutIds).toEqual(['workout']);
    });

    it('adds the activity link when provider inspection already protected the copy', async () => {
      await user().collection(DELIVERY_LEDGER).doc('delivery').delete();
      await seedLedger('delivery', 'workout', true);

      expect(await retain()).toEqual({ retained: true, linkedWorkoutIds: ['workout'] });
      expect((await user().collection(DELIVERY_LEDGER).doc('delivery').get()).data())
        .toMatchObject({ status: 'completed', actual: { completed: true } });
      expect((await user().collection(DELIVERY_LEDGER).doc('delivery').get()).data()?.completionLinkId).toBeFalsy();
    });

    it('fails closed for mismatched or collided delivery identities', async () => {
      expect(await retain({ workoutToken: `qs-workout-${'b'.repeat(43)}` }))
        .toEqual({ retained: true, linkedWorkoutIds: [] });
      expect((await user().collection('events').doc('event')
        .collection('trainingCompletionEvidence').doc('wahoo').get()).data()).toMatchObject({ outcome: 'conflict' });

      await user().collection('scheduledWorkouts').doc('other-workout').set({
        ...(await user().collection('scheduledWorkouts').doc('workout').get()).data(),
        id: 'other-workout',
      });
      await seedLedger('other-delivery', 'other-workout');
      expect(await retain()).toEqual({ retained: true, linkedWorkoutIds: [] });
      expect((await user().collection('events').doc('event')
        .collection('trainingCompletionEvidence').doc('wahoo').get()).data()).toMatchObject({ outcome: 'conflict' });
      expect((await user().collection('trainingWorkoutCompletions').get()).empty).toBe(true);
    });

    it('keeps the first exact activity when a marker is reused by another event', async () => {
      expect(await retain()).toMatchObject({ linkedWorkoutIds: ['workout'] });
      await user().collection('events').doc('other-event').set({ test: true });
      expect(await retain({ eventId: 'other-event' })).toEqual({ retained: true, linkedWorkoutIds: [] });
      expect((await user().collection('trainingWorkoutCompletions').doc('workout').get()).data())
        .toMatchObject({ eventId: 'event', activityId: 'activity' });
    });

    it('fences old reconnect credentials and cannot match another owner ledger', async () => {
      const root = db.collection('wahooAPIAccessTokens').doc(uid);
      await root.update({ activeOAuthCredentialGeneration: 'reconnected' });
      await root.collection('tokens').doc(account).update({ tokenCredentialGeneration: 'reconnected' });
      expect(await retain()).toEqual({ retained: false, linkedWorkoutIds: [] });
      const currentGuard = { ...accountGuard(), activeCredentialGeneration: 'reconnected' };
      expect(await retainWahooTrainingCompletion(db, uid, 'event', currentGuard,
        workoutId, planId, workoutToken, '999')).toMatchObject({ linkedWorkoutIds: ['workout'] });
      const otherUid = `wahoo-completion-${randomUUID()}`; users.push(otherUid);
      const other = db.collection('users').doc(otherUid);
      await other.set({ test: true });
      await other.collection('meta').doc(ServiceNames.WahooAPI).set({ connectionState: 'connected',
        connectionStateGeneration: 'connection', providerUserId: account });
      await db.collection('wahooAPIAccessTokens').doc(otherUid).set({ activeOAuthCredentialGeneration: 'credential' });
      await db.collection('wahooAPIAccessTokens').doc(otherUid).collection('tokens').doc(account).set({
        serviceName: ServiceNames.WahooAPI, wahooUserID: account, tokenCredentialGeneration: 'credential', scope: WAHOO_API_SCOPES,
      });
      await other.collection('events').doc('event').set({ test: true });
      expect(await retainWahooTrainingCompletion(db, otherUid, 'event', accountGuard(),
        workoutId, planId, workoutToken, '999')).toEqual({ retained: true, linkedWorkoutIds: [] });
      expect((await other.collection('trainingWorkoutCompletions').get()).empty).toBe(true);
    });

    it.each([
      ['date', { localDate: '2026-09-18', revision: 3 }],
      ['plan', { planId: 'another-plan', revision: 3 }],
    ])('does not link a stale delivered occurrence after a %s transfer', async (_kind, change) => {
      await user().collection('scheduledWorkouts').doc('workout').update(change);
      expect(await retain()).toEqual({ retained: true, linkedWorkoutIds: [] });
      expect((await user().collection('trainingWorkoutCompletions').get()).empty).toBe(true);
      expect((await user().collection(DELIVERY_LEDGER).doc('delivery').get()).get('actual.completed')).toBe(false);
      await user().collection(DELIVERY_LEDGER).doc('delivery').update(_kind === 'date'
        ? { 'actual.localDate': change.localDate } : { planId: change.planId });
      expect(await retain()).toEqual({ retained: true, linkedWorkoutIds: ['workout'] });
    });

    it('does not overwrite an existing completion or trust inconsistent internal identities', async () => {
      await user().collection('trainingWorkoutCompletions').doc('workout').set({
        schemaVersion: 1,
        workoutId: 'workout',
        planId: 'plan',
        provider: 'wahoo',
        matchMethod: 'manual_confirmation',
        eventId: 'event',
        activityId: 'activity',
        sourceSessionIndex: null,
        activityStartAtMs: Date.parse('2026-09-17T07:00:00Z'),
        scheduledLocalDate: '2026-09-17',
        workoutRevisionAtLink: 2,
        timing: 'on_date',
        linkedAtMs: 1,
        updatedAtMs: 1,
      });
      expect(await retain()).toEqual({ retained: true, linkedWorkoutIds: [] });
      expect((await user().collection('events').doc('event')
        .collection('trainingCompletionEvidence').doc('wahoo').get()).data()).toMatchObject({ outcome: 'conflict' });

      await user().collection('trainingWorkoutCompletions').doc('workout').delete();
      await user().collection('scheduledWorkouts').doc('workout').update({ id: 'different-workout' });
      expect(await retain()).toEqual({ retained: true, linkedWorkoutIds: [] });
      expect((await user().collection('events').doc('event')
        .collection('trainingCompletionEvidence').doc('wahoo').get()).data()).toMatchObject({ outcome: 'conflict' });

      await user().collection('scheduledWorkouts').doc('workout').update({ id: 'workout' });
      await user().collection(DELIVERY_LEDGER).doc('delivery').update({ id: 'different-delivery' });
      expect(await retain()).toEqual({ retained: true, linkedWorkoutIds: [] });
      expect((await user().collection('trainingWorkoutCompletions').get()).empty).toBe(true);
    });

    it('defers during delivery changes and rejects stale account authority', async () => {
      await user().collection(DELIVERY_LEDGER).doc('delivery').update({ lease: { id: 'lease', expiresAtMs: Date.now() + 60_000 } });
      await expect(retain()).rejects.toThrow('delivery is changing');
      await user().collection(DELIVERY_LEDGER).doc('delivery').update({ lease: null });
      await db.collection('wahooAPIAccessTokens').doc(uid).update({ activeOAuthCredentialGeneration: 'replacement' });
      expect(await retain()).toEqual({ retained: false, linkedWorkoutIds: [] });
    });

    it('does not retain evidence for malformed identifiers or a missing event', async () => {
      expect(await retain({ workoutId: '0' })).toEqual({ retained: false, linkedWorkoutIds: [] });
      await user().collection('events').doc('event').delete();
      expect(await retain()).toEqual({ retained: false, linkedWorkoutIds: [] });
      expect((await user().collection('events').doc('event').collection('trainingCompletionEvidence').get()).empty).toBe(true);
    });
    it('keeps a valid but unknown Workout marker unlinked', async () => {
      expect(await retain({ workoutId: '457' })).toEqual({ retained: true, linkedWorkoutIds: [] });
      expect((await user().collection('events').doc('event').collection('trainingCompletionEvidence').doc('wahoo').get()).data())
        .toMatchObject({ outcome: 'missing' });
      expect((await user().collection('trainingWorkoutCompletions').get()).empty).toBe(true);
    });

    async function seedFITSource(generation = 0): Promise<void> {
      await user().collection('events').doc('event').collection('metaData').doc(ServiceNames.WahooAPI).set({
        serviceName: ServiceNames.WahooAPI, serviceUserID: account, serviceWorkoutID: '1001', serviceWorkoutSummaryID: '999',
      });
      await user().collection('activities').doc('activity').set({ userID: uid, eventID: 'event',
        startDate: Date.parse('2026-09-17T07:00:00Z') });
      const identities = wahooIdentities(destinationKey, 'workout', generation);
      await user().collection(DELIVERY_LEDGER).doc('delivery').update({
        'actual.ids.externalId': identities.externalId, 'actual.ids.workoutToken': identities.workoutToken,
        ...(generation ? { 'actual.ids.planGeneration': String(generation), wahooPlanGeneration: generation } : {}),
      });
    }

    const retainFIT = (options: Parameters<typeof wahooTrainingFitFixture>[0] = {}) => retainWahooTrainingCompletion(
      db, uid, 'event', accountGuard(), '1001', null, null, '999',
      [{ id: 'activity', startTimeMs: Date.parse('2026-09-17T07:00:00Z') }], Date.parse('2026-09-17T08:00:00Z'),
      wahooTrainingFitFixture(options),
    );

    it.each([456, null])('links a re-sent Plan incarnation from FIT without relying on the API association (%s)', async workoutId => {
      await seedFITSource(1);
      expect((await retainFIT({ workoutId })).linkedWorkoutIds).toEqual(['workout']);
      expect((await user().collection('trainingWorkoutCompletions').doc('workout').get()).data()?.provider).toBe('wahoo');
    });
    it.each(['wrong-generation', 'malformed-generation', 'original-external-id'])(
      'refuses FIT completion for a renewed Plan with %s', async reason => {
        await seedFITSource(1);

        const patch = reason === 'wrong-generation' ? { wahooPlanGeneration: 2 }
          : reason === 'malformed-generation' ? { 'actual.ids.planGeneration': '01' }
            : { 'actual.ids.externalId': wahooIdentities(destinationKey, 'workout').externalId };

        await user().collection(DELIVERY_LEDGER).doc('delivery').update(patch);
        expect((await retainFIT({ workoutId: null })).linkedWorkoutIds).toEqual([]);
      });

    it.each([456, null])('links by exact owned FIT Plan with scheduled Workout %s, without API association', async workoutId => {
      await seedFITSource();
      expect((await retainFIT({ workoutId })).linkedWorkoutIds).toEqual(['workout']);
      expect((await retainFIT({ workoutId })).linkedWorkoutIds).toEqual(['workout']);
      expect((await user().collection('trainingWorkoutCompletions').doc('workout').get()).data())
        .toMatchObject({ provider: 'wahoo', eventId: 'event', activityId: 'activity', timing: 'on_date' });
      const evidence = (await user().collection('events').doc('event').collection('trainingCompletionEvidence').doc('wahoo').get()).data();
      expect(evidence).toMatchObject({ workoutId: '1001', planId, reader: 'sports-lib',
        fitReference: { workoutId: workoutId === null ? null : '456' }, outcome: 'already_linked' });
    });

    it.each([
      ['duplicate Plan', async () => { await seedLedger('collision'); }],
      ['foreign account', async () => { await user().collection(DELIVERY_LEDGER).doc('delivery').update({ destinationKey: 'foreign' }); }],
      ['wrong source account', async () => { await user().collection('events').doc('event').collection('metaData')
        .doc(ServiceNames.WahooAPI).update({ serviceUserID: 'foreign' }); }],
      ['wrong parent activity', async () => { await user().collection('activities').doc('activity').update({ eventID: 'foreign' }); }],
      ['stale occurrence', async () => { await user().collection('scheduledWorkouts').doc('workout').update({ localDate: '2026-09-18' }); }],
      ['redelivery after recording', async () => { await user().collection(DELIVERY_LEDGER).doc('delivery')
        .update({ lastAcceptedAtMs: Date.parse('2026-09-17T07:00:01Z') }); }],
      ['malformed saved zone', async () => { await user().collection(DELIVERY_LEDGER).doc('delivery').update({ timeZone: 'Not/AZone' }); }],
      ['foreign app identity', async () => { await user().collection(DELIVERY_LEDGER).doc('delivery')
        .update({ 'actual.ids.workoutToken': `qs-workout-${'b'.repeat(43)}` }); }],
      ['reconnected credentials', async () => { await db.collection('wahooAPIAccessTokens').doc(uid)
        .update({ activeOAuthCredentialGeneration: 'replacement' }); }],
      ['account deletion', async () => { await db.collection('userDeletionTombstones').doc(uid).set({ deletedAt: Date.now() }); }],
    ] as const)('leaves FIT completion unlinked for %s', async (_name, change) => {
      await seedFITSource(); await change();
      expect((await retainFIT({ workoutId: null })).linkedWorkoutIds).toEqual([]);
      expect((await user().collection('trainingWorkoutCompletions').get()).empty).toBe(true);
    });

    it('rejects a mismatched scheduled FIT Workout rather than substituting the saved recording ID', async () => {
      await seedFITSource();
      expect((await retainFIT({ workoutId: 1001 })).linkedWorkoutIds).toEqual([]);
      expect((await retainFIT({ planId: '790', workoutId: null })).linkedWorkoutIds).toEqual([]);
      expect((await retainFIT({ referenceCount: 2, workoutId: null })).linkedWorkoutIds).toEqual([]);
      expect((await retainWahooTrainingCompletion(db, uid, 'event', accountGuard(), '1001', '790', null, '999',
        [{ id: 'activity', startTimeMs: Date.parse('2026-09-17T07:00:00Z') }], Date.now(),
        wahooTrainingFitFixture({ workoutId: null }))).linkedWorkoutIds).toEqual([]);
    });

    it('defers FIT matching behind restore/delivery fences and never links a second recording', async () => {
      await seedFITSource();
      await user().collection(DELIVERY_LEDGER).doc('delivery').update({ lease: { id: 'lease', expiresAtMs: Date.now() + 60_000 } });
      await expect(retainFIT({ workoutId: null })).rejects.toThrow('delivery is changing');
      await user().collection(DELIVERY_LEDGER).doc('delivery').update({ lease: null });
      const lock = user().collection('trainingPlanState').doc('current').collection('planDeletionLocks').doc('_bulk_restore');
      await lock.set({ test: true });
      await expect(retainFIT({ workoutId: null })).rejects.toThrow('plan restore is in progress');
      await lock.delete();
      expect((await retainFIT({ workoutId: null })).linkedWorkoutIds).toEqual(['workout']);
      await user().collection('events').doc('other-event').set({ test: true });
      await user().collection('events').doc('other-event').collection('metaData').doc(ServiceNames.WahooAPI).set({
        serviceName: ServiceNames.WahooAPI, serviceUserID: account, serviceWorkoutID: '1001', serviceWorkoutSummaryID: '999',
      });
      await user().collection('activities').doc('other-activity').set({ userID: uid, eventID: 'other-event',
        startDate: Date.parse('2026-09-17T07:00:00Z') });
      expect((await retainWahooTrainingCompletion(db, uid, 'other-event', accountGuard(), '1001', null, null, '999',
        [{ id: 'other-activity', startTimeMs: Date.parse('2026-09-17T07:00:00Z') }], Date.now(),
        wahooTrainingFitFixture({ workoutId: null }))).linkedWorkoutIds).toEqual([]);
      expect((await user().collection('trainingWorkoutCompletions').doc('workout').get()).get('eventId')).toBe('event');
    });
  },
);
