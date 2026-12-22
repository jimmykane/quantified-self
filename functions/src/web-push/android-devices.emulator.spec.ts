import { randomUUID } from 'node:crypto';
import { FieldValue, Firestore } from 'firebase-admin/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { androidDeviceListPath, backfillAndroidDeviceList, enrollAndroidDevice } from './android-devices';
import { deliverNotifications, notificationTargets } from './notification-devices';
import { removeExpiredAndroidDevice } from './device-removal';

const uid = 'owner';
const id = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const token = (number: number) => `synthetic_android_notification_registration_${number}`;
const origin = 'https://quantified-self.io';
const publicKey = 'B' + 'A'.repeat(86);
const config = { enabled: true, androidEnabled: true, publicKey };

const registration = (number: number) => ({
  schemaVersion: 1 as const, generation: id(number + 1000), token: token(number),
  updatedAt: FieldValue.serverTimestamp(),
});

describe.skipIf(!process.env.FIRESTORE_EMULATOR_HOST)('Android notification device enrollment', () => {
  if (process.env.FIRESTORE_EMULATOR_HOST && !/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST)) {
    throw new Error('Loopback emulator required.');
  }

  let db: Firestore;

  beforeEach(async () => {
    db = new Firestore({ projectId: `demo-android-devices-${randomUUID().slice(0, 8)}` });
    await db.doc(`users/${uid}`).set({});
  });
  afterEach(async () => { await db.terminate(); });

  const list = () => db.doc(androidDeviceListPath(uid));
  const device = (number: number) => db.doc(`users/${uid}/androidPushRegistrations/${id(number)}`);

  const enroll = (number: number, tokenNumber = number) => enrollAndroidDevice(db, uid, {
    installationId: id(number), generation: id(number + 1000), token: token(tokenNumber),
  });

  const historyPayload = {
    notification: {
      title: 'Quantified Self', body: 'History import finished.', tag: 'qs-history-import',
      data: { onActionClick: { default: { url: '/services?serviceName=Suunto%20app&tool=history' } } },
    },
  };

  function historyDelivery() {
    const deps = { db, now: Date.now, configuration: async () => config, send: vi.fn(), sendAndroid: vi.fn(), outcome: vi.fn() };
    const targets = [{ id: id(1), generation: id(1001), transport: 'android' as const }];

    return {
      send: (automaticBefore: number) => deliverNotifications(uid, 'history_import', targets, deps, config,
        async () => ({ payload: historyPayload, automaticBefore })),
      android: deps.sendAndroid,
    };
  }

  async function seed(count: number) {
    const batch = db.batch();

    for (let number = 1; number <= count; number++) batch.set(device(number), { ...registration(number), activitySync: true });

    await batch.commit();
  }

  async function seedBrowser(number: number) {
    await db.doc(`users/${uid}/pushSubscriptions/${id(number)}`).set({
      schemaVersion: 1, generation: id(number + 1000), origin, vapidPublicKey: publicKey,
      endpoint: `https://web.push.apple.com/synthetic-${number}`, keys: { p256dh: publicKey, auth: 'A'.repeat(22) },
    });
  }

  it('reserves the last slot atomically, rejects the other enrollment and permits an explicit replacement', async () => {
    await seed(19);
    await backfillAndroidDeviceList(db, uid, true);
    const results = await Promise.all([enroll(20), enroll(21)]);

    expect(results.map(result => result.status).sort()).toEqual(['device_limit', 'enabled']);
    expect((await list().get()).get('installationIds')).toHaveLength(20);
    const rejected = results[0].status === 'device_limit' ? 20 : 21;
    expect((await device(rejected).get()).exists).toBe(false);
    await device(1).delete();
    await expect(enroll(rejected)).resolves.toEqual({ status: 'enabled' });
    expect((await list().get()).get('installationIds')).not.toContain(id(1));
    expect((await list().get()).get('installationIds')).toHaveLength(20);
  }, 30000);

  it('reuses a matching reinstall slot, preserves the other devices and safely recycles revoked or expired slots', async () => {
    await seed(20);
    await backfillAndroidDeviceList(db, uid, true);
    await expect(enroll(21, 20)).resolves.toEqual({ status: 'enabled' });
    await expect(enroll(21, 20)).resolves.toEqual({ status: 'enabled' });
    expect((await device(20).get()).exists).toBe(false);
    expect((await list().get()).get('installationIds')).toContain(id(21));
    await device(21).update({ generation: id(1022), token: token(22), updatedAt: FieldValue.serverTimestamp() });
    await removeExpiredAndroidDevice(db, uid, id(21), { schemaVersion: 1, generation: id(1021), token: token(20) }, Date.now());
    expect((await device(21).get()).exists).toBe(true);
    await expect(enroll(23)).resolves.toEqual({ status: 'device_limit' });
    await removeExpiredAndroidDevice(db, uid, id(21), { schemaVersion: 1, generation: id(1022), token: token(22) }, Date.now());
    await expect(enroll(23)).resolves.toEqual({ status: 'enabled' });
    expect((await list().get()).get('installationIds')).toHaveLength(20);
  });

  it('promotes only the current test-only generation and stops writes during account deletion', async () => {
    await device(1).set(registration(1));
    await expect(enrollAndroidDevice(db, uid, { installationId: id(1), generation: id(2) }))
      .rejects.toMatchObject({ code: 'failed-precondition' });
    await expect(enrollAndroidDevice(db, uid, { installationId: id(1), generation: id(1001) })).resolves.toEqual({ status: 'enabled' });
    expect((await device(1).get()).get('activitySync')).toBe(true);
    expect((await list().get()).get('installationIds')).toEqual([id(1)]);
    await db.doc(`userDeletionTombstones/${uid}`).set({});
    await expect(enroll(2)).rejects.toMatchObject({ code: 'failed-precondition' });
    await expect(backfillAndroidDeviceList(db, uid, true)).resolves.toBe('skipped');
    expect((await device(2).get()).exists).toBe(false);
  });

  it('reports overflow without truncation and backfills safely on retry without rewriting timestamps', async () => {
    await seed(21);
    const initial = await device(1).get();
    const migrationRef = db.doc(`users/${uid}/pushState/androidDeviceMigration`);

    await expect(backfillAndroidDeviceList(db, uid, false)).resolves.toBe('device_limit');
    expect((await migrationRef.get()).exists).toBe(false);
    await expect(backfillAndroidDeviceList(db, uid, true)).resolves.toBe('device_limit');
    expect((await list().get()).exists).toBe(false);
    expect((await migrationRef.get()).get('status')).toBe('needs_device_choice');
    expect((await device(21).get()).exists).toBe(true);
    await device(21).delete();
    await expect(backfillAndroidDeviceList(db, uid, false)).resolves.toBe('ready');
    expect((await list().get()).exists).toBe(false);
    await expect(backfillAndroidDeviceList(db, uid, true)).resolves.toBe('ready');
    expect((await migrationRef.get()).exists).toBe(false);

    const migration = await list().get();
    await expect(backfillAndroidDeviceList(db, uid, true)).resolves.toBe('ready');
    expect((await list().get()).updateTime).toEqual(migration.updateTime);
    expect((await device(1).get()).updateTime).toEqual(initial.updateTime);
    expect((await list().get()).get('installationIds')).toHaveLength(20);
  });

  it('reads one list and twenty registrations despite hundreds of old rows, preserving cutoff and transport cap', async () => {
    await seed(20);
    await backfillAndroidDeviceList(db, uid, true);
    const marker = db.doc('markers/history-cutoff');
    const equal = db.batch();
    equal.set(marker, {});
    equal.update(device(2), { token: token(1), updatedAt: FieldValue.serverTimestamp() });
    await equal.commit();
    const cutoff = (await marker.get()).updateTime!.toMillis();
    await device(3).update({ token: token(4), updatedAt: FieldValue.serverTimestamp() });

    const stale = db.batch();

    for (let number = 101; number <= 400; number++) stale.set(device(number), { ...registration(number), activitySync: true });
    await stale.commit();
    await Promise.all(Array.from({ length: 10 }, (_, index) => seedBrowser(501 + index)));

    await db.runTransaction(async tx => {
      const get = vi.spyOn(tx, 'get');
      const getAll = vi.spyOn(tx, 'getAll');
      const targets = await notificationTargets(db, tx, uid, config, 10, { automaticBefore: cutoff });

      expect(get.mock.calls.map(([ref]) => 'path' in ref ? ref.path : 'browser query')).toEqual(['browser query', androidDeviceListPath(uid)]);
      expect(getAll).toHaveBeenCalledOnce();
      expect(getAll.mock.calls[0]).toHaveLength(20);
      expect(targets.map(target => target.id)).not.toContain(id(1));
      expect(targets.map(target => target.id)).not.toContain(id(4));
      expect(targets[0]).toMatchObject({ id: id(5), transport: 'android' });
      expect(targets.slice(1).every(target => !target.transport)).toBe(true);
      expect(targets).toHaveLength(10);
    });
  });

  it('keeps the explicit browser choice available when the Android list version is unknown', async () => {
    await seedBrowser(501);
    await seed(1);
    await list().set({ schemaVersion: 2, installationIds: [id(1)] });
    const browser = { origin, installationId: id(501), generation: id(1501) };
    const chosen = await db.runTransaction(tx => notificationTargets(db, tx, uid, config, 10, { browser }));

    expect(chosen).toEqual([{ origin, id: id(501), generation: id(1501) }]);
    await expect(enroll(2)).rejects.toMatchObject({ code: 'unavailable' });
    await expect(backfillAndroidDeviceList(db, uid, true)).resolves.toBe('invalid');
    expect((await list().get()).get('schemaVersion')).toBe(2);
    expect((await device(2).get()).exists).toBe(false);
  });

  it('validates Android delivery with exactly one list and twenty registration point reads', async () => {
    await seed(20);
    await backfillAndroidDeviceList(db, uid, true);
    const cutoff = (await device(1).get()).updateTime!.toMillis() + 1;
    const legacy = db.batch();

    for (let number = 101; number <= 400; number++) {
      legacy.set(device(number), { ...registration(number), token: number === 101 ? token(1) : token(number), activitySync: true });
    }

    await legacy.commit();

    const delivery = historyDelivery();
    const transact = db.runTransaction.bind(db);

    vi.spyOn(db, 'runTransaction').mockImplementationOnce((update, options) => transact(async tx => {
      const get = vi.spyOn(tx, 'get');
      const getAll = vi.spyOn(tx, 'getAll');
      const result = await update(tx);

      expect(get.mock.calls.map(([ref]) => 'path' in ref ? ref.path : 'query')).toEqual([androidDeviceListPath(uid)]);
      expect(getAll).toHaveBeenCalledOnce();
      expect(getAll.mock.calls[0].map(ref => 'path' in ref ? ref.path : 'options'))
        .toEqual(Array.from({ length: 20 }, (_, index) => device(index + 1).path));

      return result;
    }, options));

    await expect(delivery.send(cutoff)).resolves.toEqual(['accepted']);
    expect(delivery.android).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      token: token(1), data: expect.objectContaining({ installationId: id(1) }),
    }));
  });

  it.each([0, -1])('cancels an owner when the history cutoff is %d ms from its commit time', async offset => {
    await seed(1);
    await backfillAndroidDeviceList(db, uid, true);
    const cutoff = (await device(1).get()).updateTime!.toMillis() + offset;
    const delivery = historyDelivery();

    await expect(delivery.send(cutoff)).resolves.toEqual(['cancelled']);
    expect(delivery.android).not.toHaveBeenCalled();
  });
});
