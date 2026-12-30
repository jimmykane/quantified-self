import { Firestore, Transaction, type DocumentData } from 'firebase-admin/firestore';
import * as logger from 'firebase-functions/logger';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deliverNotifications, notificationTargets, type PushDependencies, type PushTarget } from './notification-devices';

const config = { enabled: false, androidEnabled: true, publicKey: '' };

const target: PushTarget = {
  id: '00000000-0000-4000-8000-000000000001', generation: '00000000-0000-4000-8000-000000000002', transport: 'android',
};

function harness(list?: DocumentData) {
  const get = vi.fn().mockResolvedValue({ data: () => list });
  const getAll = vi.fn();
  // The fake implements the only transaction methods reached by device selection.
  const tx: Transaction = Object.assign(Object.create(Transaction.prototype), { get, getAll });

  const db = Object.assign(new Firestore({ projectId: 'demo-notifications' }), {
    runTransaction: async (run: (transaction: Transaction) => Promise<object>) => run(tx),
  });

  const deps: PushDependencies = { db, now: Date.now, configuration: async () => config,
    send: vi.fn(), sendAndroid: vi.fn(), outcome: vi.fn() };

  return { db, tx, deps, get, getAll };
}

describe('Android notification device list diagnostics', () => {
  let now = Date.UTC(2026, 11, 29);

  beforeEach(() => {
    now += 60_001;
    vi.spyOn(Date, 'now').mockReturnValue(now);
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it.each([undefined, { schemaVersion: 1, installationIds: [] }])('quietly selects no Android targets for an empty or absent list', async list => {
    const h = harness(list);

    await expect(notificationTargets(h.db, h.tx, 'owner', config, 10)).resolves.toEqual([]);
    expect(h.get).toHaveBeenCalledOnce();
    expect(h.getAll).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('preserves browser selection when there is no Android device list', async () => {
    const h = harness();
    const origin = 'https://quantified-self.io';
    const publicKey = 'B' + 'A'.repeat(86);
    h.get.mockResolvedValueOnce({ id: target.id, data: () => ({ schemaVersion: 1, generation: target.generation,
      origin, vapidPublicKey: publicKey, endpoint: 'https://web.push.apple.com/synthetic', keys: { p256dh: publicKey, auth: 'A'.repeat(22) } }) });

    const browser = { installationId: target.id, generation: target.generation, origin };
    await expect(notificationTargets(h.db, h.tx, 'owner', { ...config, enabled: true, publicKey }, 10, { browser }))
      .resolves.toEqual([{ id: target.id, generation: target.generation, origin }]);
    expect(h.get).toHaveBeenCalledTimes(2);
    expect(h.getAll).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('still warns for an invalid list', async () => {
    const h = harness({ schemaVersion: 2, installationIds: [] });

    await expect(notificationTargets(h.db, h.tx, 'owner', config, 10)).resolves.toEqual([]);
    expect(h.getAll).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith('[AndroidNotificationDevices]', { outcome: 'list_unavailable' });
  });

  it('still warns for a failed Firestore list read', async () => {
    const h = harness();
    h.get.mockRejectedValueOnce(new Error('synthetic read failure'));

    await expect(notificationTargets(h.db, h.tx, 'owner', config, 10)).resolves.toEqual([]);
    expect(h.getAll).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith('[AndroidNotificationDevices]', { outcome: 'list_unavailable' });
  });

  it('still warns and cancels when a previously selected Android target loses its list', async () => {
    const h = harness();
    const prepare = vi.fn();

    await expect(deliverNotifications('owner', 'activity_sync', [target], h.deps, config, prepare)).resolves.toEqual(['cancelled']);
    expect(prepare).not.toHaveBeenCalled();
    expect(h.deps.sendAndroid).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith('[AndroidNotificationDevices]', { outcome: 'list_unavailable' });
  });
});
