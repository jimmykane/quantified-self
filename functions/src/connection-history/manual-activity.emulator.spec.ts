import { randomUUID } from 'node:crypto';
import { FieldValue, Firestore } from 'firebase-admin/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('@sports-alliance/sports-lib');

const mocks = vi.hoisted(() => ({ db: null as unknown as Firestore }));

vi.mock('firebase-admin', () => ({ firestore: () => mocks.db }));

vi.mock('../token-refresh-coordinator', () => ({ ACTIVE_OAUTH_CREDENTIAL_GENERATION_FIELD: 'activeOAuthCredentialGeneration' }));

import { ServiceNames } from '@sports-alliance/sports-lib';
import { startManualActivityHistory } from './manual-activity';
import { historyProjection, type ConnectionHistoryRun } from './model';
import { assertHistoryConnectionCurrent, historyExecution } from './execution';
import { createGarminActivityHistoryRestoration, restoreCompletedGarminActivity } from '../garmin/activity-history-restoration';
import type { GarminAPIActivityQueueItemInterface } from '../queue/queue-item.interface';
import { buildSuuntoHealthWebhookAccountBinding, getSuuntoHealthWebhookAccountBindingRef } from '../suunto/health-webhook-binding';
import { sendHistoryCompletion, type HistoryPushDependencies } from '../web-push/history-service';

const pushMock = vi.hoisted(() => ({ template: vi.fn() }));

vi.mock('firebase-admin/remote-config', () => ({ getRemoteConfig: () => ({ getTemplate: pushMock.template }) }));

describe.skipIf(!process.env.FIRESTORE_EMULATOR_HOST)('manual history admission transactions', () => {
  if (process.env.FIRESTORE_EMULATOR_HOST && !/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST)) throw new Error('Loopback emulator required');
  beforeEach(() => { mocks.db = new Firestore({ projectId: `demo-manual-history-${randomUUID().slice(0, 8)}` }); });
  afterEach(async () => { vi.restoreAllMocks(); await mocks.db.terminate(); });
  const start = new Date('2026-10-01T00:00:00Z'), end = new Date('2026-10-02T23:59:59.999Z');

  async function seed(service: ServiceNames, missingProviderId = false) {
    const roots = { [ServiceNames.GarminAPI]: 'garminAPITokens', [ServiceNames.SuuntoApp]: 'suuntoAppAccessTokens', [ServiceNames.COROSAPI]: 'COROSAPIAccessTokens', [ServiceNames.WahooAPI]: 'wahooAPIAccessTokens' };
    const root = `${roots[service as keyof typeof roots]}/owner`;
    const meta = mocks.db.doc(`users/owner/meta/${service}`);
    const batch = mocks.db.batch();
    batch.set(mocks.db.doc('users/owner'), { uid: 'owner' });
    batch.set(mocks.db.doc(root), { activeOAuthCredentialGeneration: 'credential' });

    const fields = { [ServiceNames.GarminAPI]: 'userID', [ServiceNames.SuuntoApp]: 'userName',
      [ServiceNames.COROSAPI]: 'openId', [ServiceNames.WahooAPI]: 'wahooUserID' };

    batch.set(mocks.db.doc(`${root}/tokens/account`), { tokenCredentialGeneration: 'credential',
      [fields[service as keyof typeof fields]]: 'account' });
    batch.set(meta, { connectionState: 'connected', connectionStateGeneration: 'connection',
      ...(!missingProviderId ? { providerUserId: 'account' } : {}) });
    await batch.commit();

    return meta;
  }

  // Real contention can trigger Firestore SDK backoff beyond the five-second unit-test default.
  it('reopens a completed Garmin receipt only once under concurrent callbacks, without changing the saved workout', async () => {
    const meta = await seed(ServiceNames.GarminAPI);
    const admitted = await startManualActivityHistory('owner', ServiceNames.GarminAPI, start, end);

    const permission = createGarminActivityHistoryRestoration((await meta.get()).data(),
      (await mocks.db.doc('garminAPITokens/owner').get()).data(), admitted.runId, +start, +end, admitted.runId)!;

    await meta.set({ activityHistoryRestoration: permission }, { merge: true });
    const queue = mocks.db.doc('garminAPIActivityQueue/file');
    await queue.set({ firebaseUserID: 'owner', userID: 'account', activityFileID: 'file', processed: true, retryCount: 9 });
    const saved = mocks.db.doc('users/owner/events/saved');
    await saved.set({ name: 'Edited title', notes: 'Saved note' });
    const before = await saved.get();

    const payload: GarminAPIActivityQueueItemInterface = {
      id: 'file', firebaseUserID: 'owner', userID: 'account', activityFileID: 'file', activityFileType: 'FIT',
      manual: false, token: 'synthetic', userAccessToken: 'synthetic', callbackURL: 'https://apis.garmin.com/wellness-api/rest/activityFile?id=file',
      startTimeInSeconds: +start / 1000, dateCreated: Date.now(), processed: false, retryCount: 0, totalRetryCount: 0,
      queueRevision: admitted.runId, connectionHistoryRunId: admitted.runId, fromHistory: true, suppressAutomaticActivitySync: true,
      dispatchedToCloudTask: null,
    };

    const results = await Promise.all([restoreCompletedGarminActivity(queue, payload, permission), restoreCompletedGarminActivity(queue, payload, permission)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect((await queue.get()).data()).toEqual(payload);
    await queue.update({ processed: true });
    await expect(restoreCompletedGarminActivity(queue, payload, permission)).resolves.toBe(false);
    expect((await saved.get()).updateTime!.isEqual(before.updateTime!)).toBe(true);
  }, 30_000);
  it.each([ServiceNames.GarminAPI, ServiceNames.SuuntoApp, ServiceNames.COROSAPI, ServiceNames.WahooAPI])('admits only one of two concurrent %s requests with its matching reservation and projection', async service => {
    const meta = await seed(service);

    const results = await Promise.allSettled([
      startManualActivityHistory('owner', service, start, end), startManualActivityHistory('owner', service, start, end),
    ]);

    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const failed = results.find(result => result.status === 'rejected') as PromiseRejectedResult;
    expect(failed.reason.code).toBe('already-exists');
    const runs = await mocks.db.collection('connectionHistoryImports').get();
    expect(runs.size).toBe(1);
    expect((await meta.get()).data()).toMatchObject({ connectionHistoryReservation: runs.docs[0].id,
      connectionHistoryImport: { runId: runs.docs[0].id, active: true, startMs: start.getTime(), endMs: end.getTime() } });
    expect(runs.docs[0].data().steps).toMatchObject([{ id: 'activities', childPaths: [], done: false }]);
  }, 30_000);
  it.each([ServiceNames.GarminAPI, ServiceNames.SuuntoApp])('does not leave a %s run or reservation after an aborted admission transaction', async service => {
    const meta = await seed(service);
    const original = mocks.db.runTransaction.bind(mocks.db);
    vi.spyOn(mocks.db, 'runTransaction').mockImplementationOnce(operation => original(async tx => {
      await operation(tx); throw new Error('Rejected commit');
    }));
    await expect(startManualActivityHistory('owner', service, start, end)).rejects.toThrow('Rejected commit');
    expect((await mocks.db.collection('connectionHistoryImports').get()).empty).toBe(true);
    expect((await meta.get()).data()).not.toHaveProperty('connectionHistoryImport');
    expect((await meta.get()).data()).not.toHaveProperty('connectionHistoryReservation');
  });
  it.each([ServiceNames.GarminAPI, ServiceNames.COROSAPI])('checks real deletion tombstones before %s admission', async service => {
    await seed(service);
    await mocks.db.doc('userDeletionTombstones/owner').set({});
    await expect(startManualActivityHistory('owner', service, start, end)).rejects.toMatchObject({ code: 'failed-precondition' });
    expect((await mocks.db.collection('connectionHistoryImports').get()).empty).toBe(true);
  });
  it.each([ServiceNames.GarminAPI, ServiceNames.SuuntoApp, ServiceNames.COROSAPI, ServiceNames.WahooAPI])(
    'atomically recovers the %s account during competing imports', async service => {
      const meta = await seed(service, true);

      const results = await Promise.allSettled([
        startManualActivityHistory('owner', service, start, end), startManualActivityHistory('owner', service, start, end),
      ]);

      expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
      const failure = results.find(result => result.status === 'rejected') as PromiseRejectedResult;
      expect(failure.reason.code).toBe('already-exists');
      const runs = await mocks.db.collection('connectionHistoryImports').get();
      expect(runs.size).toBe(1);
      expect(runs.docs[0].data()).toMatchObject({ providerUserId: 'account', credentialGeneration: 'credential', connectionGeneration: 'connection' });
      expect((await meta.get()).data()).toMatchObject({ providerUserId: 'account', connectionStateGeneration: 'connection',
        connectionHistoryReservation: runs.docs[0].id, connectionHistoryImport: { runId: runs.docs[0].id, active: true } });
    }, 30_000);
  it('does not persist a recovered identifier when the transaction aborts', async () => {
    const meta = await seed(ServiceNames.SuuntoApp, true);
    const original = mocks.db.runTransaction.bind(mocks.db);
    vi.spyOn(mocks.db, 'runTransaction').mockImplementationOnce(operation => original(async tx => {
      await operation(tx); throw new Error('Rejected migration commit');
    }));
    await expect(startManualActivityHistory('owner', ServiceNames.SuuntoApp, start, end)).rejects.toThrow('Rejected migration commit');
    expect((await meta.get()).data()).not.toHaveProperty('providerUserId');
    expect((await meta.get()).data()).not.toHaveProperty('connectionHistoryImport');
    expect((await mocks.db.collection('connectionHistoryImports').get()).empty).toBe(true);
  });
  it.each([true, false])('admits migrated Suunto generations atomically and preserves the original credentials (missing ID: %s)', async missing => {
    const meta = await seed(ServiceNames.SuuntoApp, missing);
    const root = mocks.db.doc('suuntoAppAccessTokens/owner'), token = root.collection('tokens').doc('account');
    await root.update({ activeOAuthCredentialGeneration: 'independent-root' });
    await getSuuntoHealthWebhookAccountBindingRef(mocks.db, 'account', 'owner').set(
      buildSuuntoHealthWebhookAccountBinding('owner', 'account', 'credential', 'provider_refresh'));
    const before = await mocks.db.getAll(root, token);
    const result = await startManualActivityHistory('owner', ServiceNames.SuuntoApp, start, end);
    const run = (await mocks.db.doc(`connectionHistoryImports/${result.runId}`).get()).data() as ConnectionHistoryRun;
    expect(run).toMatchObject({ credentialGeneration: 'credential', rootOAuthCredentialGeneration: 'independent-root' });
    expect(result).not.toHaveProperty('rootOAuthCredentialGeneration');
    expect((await meta.get()).data()).toMatchObject({ providerUserId: 'account', connectionHistoryReservation: run.id });
    const after = await mocks.db.getAll(root, token);
    expect(after.every((snapshot, i) => snapshot.updateTime!.isEqual(before[i].updateTime!))).toBe(true);
    await mocks.db.runTransaction(tx => assertHistoryConnectionCurrent(run, tx));
    expect(historyExecution(run, []).requiredDocumentFieldValues[0].expectedFields).toEqual({ activeOAuthCredentialGeneration: 'independent-root' });
    await root.update({ activeOAuthCredentialGeneration: 'new-root' });
    await expect(mocks.db.runTransaction(tx => assertHistoryConnectionCurrent(run, tx))).rejects.toThrow('earlier connection');
  });
  it.each(['second current token', 'stale token', 'deleted token', 'mismatched identity', 'disconnect', 'deletion'])(
    'rejects unsafe recovery with %s in Firestore', async reason => {
      const meta = await seed(ServiceNames.SuuntoApp, true);
      const root = mocks.db.doc('suuntoAppAccessTokens/owner');
      const token = root.collection('tokens').doc('account');

      if (reason === 'second current token') await root.collection('tokens').doc('other').set({ tokenCredentialGeneration: 'credential', userName: 'other' });

      if (reason === 'stale token') await token.update({ tokenCredentialGeneration: 'old' });

      if (reason === 'deleted token') await token.delete(); // A synthetic token fixture has no descendants.

      if (reason === 'mismatched identity') await token.update({ userName: 'other' });

      if (reason === 'disconnect') await meta.update({ connectionState: FieldValue.delete() });

      if (reason === 'deletion') await mocks.db.doc('userDeletionTombstones/owner').set({});
      await expect(startManualActivityHistory('owner', ServiceNames.SuuntoApp, start, end)).rejects.toMatchObject({ code: 'failed-precondition' });
      expect((await meta.get()).data()).not.toHaveProperty('providerUserId');
      expect((await mocks.db.collection('connectionHistoryImports').get()).empty).toBe(true);
    });

  async function completedNotificationRun(service = ServiceNames.SuuntoApp) {
    const meta = await seed(service);
    const publicKey = 'B' + 'A'.repeat(86);
    const notification = { installationId: randomUUID(), generation: randomUUID(), origin: 'https://quantified-self.io' };
    await mocks.db.doc(`users/owner/pushSubscriptions/${notification.installationId}`).set({ schemaVersion: 1, ...notification,
      vapidPublicKey: publicKey, endpoint: 'https://web.push.apple.com/synthetic', keys: { p256dh: publicKey, auth: 'A'.repeat(22) } });
    pushMock.template.mockResolvedValue({ parameters: { web_push_enabled: { defaultValue: { value: 'true' } },
      web_push_history_import_enabled: { defaultValue: { value: 'true' } }, web_push_vapid_public_key: { defaultValue: { value: publicKey } } } });
    const result = await startManualActivityHistory('owner', service, start, end, notification);
    expect(result).not.toHaveProperty('notification');
    const ref = mocks.db.doc(`connectionHistoryImports/${result.runId}`);
    const run = (await ref.get()).data() as ConnectionHistoryRun;
    Object.assign(run, { processed: true, revision: 1, updatedAtMs: Date.now() });
    Object.assign(run.steps[0], { status: 'processed', done: true, count: 2000, nextStartMs: run.endMs + 1 });
    await ref.set(run); await meta.set({ connectionHistoryImport: historyProjection(run) }, { merge: true });

    const deps: HistoryPushDependencies = { db: mocks.db, now: Date.now, configuration: async () => ({ enabled: true, publicKey }),
      send: vi.fn(async () => ({})), sendAndroid: vi.fn().mockResolvedValue(undefined), outcome: vi.fn() };

    return { run, deps };
  }

  it('claims once for both transports, uses the latest installation and excludes new devices after admission', async () => {
    const collection = mocks.db.collection('users/owner/androidPushRegistrations');
    const id = '00000000-0000-4000-8000-000000000002';
    const device = { schemaVersion: 1, generation: randomUUID(), token: 'synthetic_android_history_registration', activitySync: true };

    // The stale installation sorts first. Firestore commit times decide which one handles the tap.
    await collection.doc('00000000-0000-4000-8000-000000000001').set({ ...device, generation: randomUUID() });
    await collection.doc(id).set(device);
    const { run, deps } = await completedNotificationRun();
    const later = randomUUID();
    await collection.doc(later).set({ ...device, token: device.token + '_later' });
    await mocks.db.doc('users/owner/pushState/androidDevices').set({
      schemaVersion: 1, installationIds: ['00000000-0000-4000-8000-000000000001', id, later],
    });
    await Promise.all([sendHistoryCompletion(run.id, run, deps), sendHistoryCompletion(run.id, run, deps)]);
    expect(deps.send).toHaveBeenCalledOnce();
    expect(deps.sendAndroid).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      token: device.token, data: expect.objectContaining({ installationId: id, category: 'history_import' }),
      notification: expect.objectContaining({ body: expect.stringContaining('has finished') }),
    }));
    expect((await mocks.db.doc('users/owner/pushState/historyCompletion').get()).get('attempts')).toHaveLength(1);
  }, 30000);

  it.each(['another installation rotates onto its token', 'its commit time moves past the cutoff'] as const)('cancels the claimed Android target when %s', async reason => {
    const db = mocks.db;
    const collection = db.collection('users/owner/androidPushRegistrations');
    const original = collection.doc(randomUUID());
    const rotating = collection.doc(randomUUID());
    const generation = randomUUID();
    const token = 'synthetic_android_history_owner_token';
    await original.set({ schemaVersion: 1, generation, token, activitySync: true });

    const { run, deps } = await completedNotificationRun();
    const browsers = db.collection('users/owner/pushSubscriptions');
    const selected = (await browsers.doc(run.notification!.installationId).get()).data();

    await browsers.doc(randomUUID()).set({ ...selected, generation: randomUUID(), endpoint: 'https://web.push.apple.com/not-selected' });
    await rotating.set({ schemaVersion: 1, generation: randomUUID(), token: token + '_other', activitySync: true });
    await db.doc('users/owner/pushState/androidDevices').set({
      schemaVersion: 1, installationIds: [original.id, rotating.id],
    });
    const transact = db.runTransaction.bind(db);
    vi.spyOn(db, 'runTransaction').mockImplementationOnce(async (update, options) => {
      const claim = await transact(update, options);

      expect((await db.doc('users/owner/pushState/historyCompletion').get())
        .get(`providers.${run.serviceName}.outcome`)).toBe('claimed');

      if (reason === 'another installation rotates onto its token') {
        await rotating.update({ token, generation: randomUUID(), updatedAt: FieldValue.serverTimestamp() });
      } else {
        // A privileged metadata write can change the commit time with the generation unchanged.
        await original.update({ updatedAt: FieldValue.serverTimestamp() });
      }

      return claim;
    });

    await sendHistoryCompletion(run.id, run, deps);
    await sendHistoryCompletion(run.id, run, deps);

    expect((await original.get()).data()).toMatchObject({ generation, token, activitySync: true });
    expect(deps.sendAndroid).not.toHaveBeenCalled();
    expect(deps.send).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ generation: run.notification!.generation, origin: run.notification!.origin }),
      expect.any(String), 3600,
    );
    expect(deps.outcome).toHaveBeenCalledWith('cancelled');
  });

  it.each(['claim', 'send validation'] as const)('handles an Android registration read failure during %s', async phase => {
    const db = mocks.db;
    const android = db.collection('users/owner/androidPushRegistrations').doc(randomUUID());
    const generation = randomUUID();
    await android.set({ schemaVersion: 1, generation, token: 'synthetic_android_history_read_failure', activitySync: true });
    await db.doc('users/owner/pushState/androidDevices').set({ schemaVersion: 1, installationIds: [android.id] });
    const { run, deps } = await completedNotificationRun();

    const readFailure = new Error('Synthetic private registration read detail');
    const failedRead = vi.fn();
    const rejectedTransactionCallback = vi.fn();
    const transact = db.runTransaction.bind(db);
    let claimCommitted = false;

    const transactionSpy = vi.spyOn(db, 'runTransaction').mockImplementation(async (update, options) => {
      const injectFailure = phase === (claimCommitted ? 'send validation' : 'claim');

      const result = await transact(async tx => {
        if (injectFailure) {
          const readAll = tx.getAll.bind(tx);
          vi.spyOn(tx, 'getAll').mockImplementation((...refs) => {
            if (refs.some(ref => 'path' in ref && ref.path === android.path)) {
              failedRead();

              return Promise.reject(readFailure);
            }

            return readAll(...refs);
          });
        }

        return update(tx).catch(error => {
          rejectedTransactionCallback(error);
          throw error;
        });
      }, options);

      if (!claimCommitted) {
        const browserTarget = expect.objectContaining({ id: run.notification!.installationId });
        const androidTarget = expect.objectContaining({ id: android.id, generation, transport: 'android' });
        expect(result).toMatchObject({ targets: phase === 'claim' ? [browserTarget] : [androidTarget, browserTarget] });
        claimCommitted = true;
      }

      return result;
    });

    const completion = sendHistoryCompletion(run.id, run, deps);

    if (phase === 'send validation') {
      await expect(completion).rejects.toThrow(/^Notification device processing failed\.$/);
      expect(rejectedTransactionCallback).toHaveBeenCalledExactlyOnceWith(readFailure);
    } else {
      await completion;
      expect(rejectedTransactionCallback).not.toHaveBeenCalled();
    }

    transactionSpy.mockRestore();
    await sendHistoryCompletion(run.id, run, deps);

    expect(failedRead).toHaveBeenCalledOnce();
    expect(deps.sendAndroid).not.toHaveBeenCalled();
    expect(deps.send).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ generation: run.notification!.generation, origin: run.notification!.origin }),
      expect.any(String), 3600,
    );
    expect(deps.outcome).toHaveBeenCalledExactlyOnceWith('accepted');
  });

  it('does not revive an existing import after the account category is switched off and back on', async () => {
    const { run, deps } = await completedNotificationRun();
    expect(run.notification?.categoryRevision).toBe(0);
    const category = mocks.db.doc('users/owner/notificationPreferences/history_import');
    await category.set({ schemaVersion: 1, enabled: false, revision: 1 });
    await sendHistoryCompletion(run.id, run, deps); expect(deps.send).not.toHaveBeenCalled();
    await category.set({ schemaVersion: 1, enabled: true, revision: 2 });
    await sendHistoryCompletion(run.id, run, deps); expect(deps.send).not.toHaveBeenCalled();
    expect((await mocks.db.doc('users/owner/pushState/historyCompletion').get()).exists).toBe(false);
    const fresh = await completedNotificationRun(ServiceNames.WahooAPI);
    expect(fresh.run.notification?.categoryRevision).toBe(2);
    await sendHistoryCompletion(fresh.run.id, fresh.run, fresh.deps); expect(fresh.deps.send).toHaveBeenCalledOnce();
  });
  it('rejects opted-in admission when the category is off without preventing ordinary imports', async () => {
    await mocks.db.doc('users/owner/notificationPreferences/history_import').set({ schemaVersion: 1, enabled: false, revision: 1 });
    await expect(completedNotificationRun()).rejects.toThrow('History-import notifications are off');
    expect((await mocks.db.collection('connectionHistoryImports').get()).empty).toBe(true);
    const result = await startManualActivityHistory('owner', ServiceNames.SuuntoApp, start, end);
    expect(result.active).toBe(true);
    expect((await mocks.db.doc(`connectionHistoryImports/${result.runId}`).get()).data()).not.toHaveProperty('notification');
  });
  it('uses real transactions to prevent two concurrent completion deliveries from sending twice', async () => {
    const { run, deps } = await completedNotificationRun();
    await Promise.all([sendHistoryCompletion(run.id, run, deps), sendHistoryCompletion(run.id, run, deps)]);
    expect(deps.send).toHaveBeenCalledTimes(1);
    const state = (await mocks.db.doc('users/owner/pushState/historyCompletion').get()).data();
    expect(state?.providers[run.serviceName]).toMatchObject({ runId: run.id, outcome: 'accepted' });
    expect(state?.attempts).toHaveLength(1);
    await mocks.db.doc('users/owner/pushState/historyCompletion').delete();
    const retried = { ...run, revision: run.revision + 1 };
    await mocks.db.doc(`connectionHistoryImports/${run.id}`).update({ revision: retried.revision });
    await sendHistoryCompletion(run.id, retried, deps);
    expect(deps.send).toHaveBeenCalledTimes(1);
    expect((await mocks.db.doc('users/owner/pushState/historyCompletion').get()).exists).toBe(false);
  }, 30_000);
  it('enforces the two-alert rolling cap across concurrent providers in Firestore', async () => {
    const batches = [];

    for (const service of [ServiceNames.SuuntoApp, ServiceNames.COROSAPI, ServiceNames.WahooAPI]) batches.push(await completedNotificationRun(service));
    await Promise.all(batches.map(({ run, deps }) => sendHistoryCompletion(run.id, run, deps)));
    expect(batches.reduce((count, { deps }) => count + vi.mocked(deps.send).mock.calls.length, 0)).toBe(2);
    const state = (await mocks.db.doc('users/owner/pushState/historyCompletion').get()).data();
    expect(state?.attempts).toHaveLength(2); expect(Object.keys(state?.providers)).toHaveLength(3);
  }, 30_000);
  it('does not send or leave a claim after an aborted claim transaction', async () => {
    const { run, deps } = await completedNotificationRun();
    const original = mocks.db.runTransaction.bind(mocks.db);

    const spy = vi.spyOn(mocks.db, 'runTransaction').mockImplementationOnce(operation => original(async tx => {
      await operation(tx); throw new Error('Rejected notification claim');
    }));

    await expect(sendHistoryCompletion(run.id, run, deps)).rejects.toThrow('Rejected notification claim');
    expect(deps.send).not.toHaveBeenCalled();
    expect((await mocks.db.doc('users/owner/pushState/historyCompletion').get()).exists).toBe(false);
    spy.mockRestore(); await sendHistoryCompletion(run.id, run, deps); expect(deps.send).toHaveBeenCalledTimes(1);
  });
  it('does not recreate private notification state during account deletion', async () => {
    const { run, deps } = await completedNotificationRun();
    await mocks.db.doc('userDeletionTombstones/owner').set({});
    await sendHistoryCompletion(run.id, run, deps);
    expect(deps.send).not.toHaveBeenCalled();
    expect((await mocks.db.doc('users/owner/pushState/historyCompletion').get()).exists).toBe(false);
  });

});
