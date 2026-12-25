import { describe, expect, it, vi } from 'vitest';
import { Firestore, Timestamp, type FieldValue } from 'firebase-admin/firestore';
import { ASSISTANT_QUOTA_POLICY_PATH } from '../assistant/quota-policy';
import { activateProMonthlyQuota } from './activate-pro-assistant-monthly';

const activationTime = new Date('2026-03-19T12:00:00.000Z');

function createFirestore(initial?: { monthlyProStartsAt: Timestamp | string }) {
  let data = initial;
  const ref = { get: async () => ({ exists: !!data, data: () => data }) };

  const create = vi.fn((_ref: typeof ref, _payload: { monthlyProStartsAt: FieldValue }) => {
    data = { monthlyProStartsAt: new Timestamp(activationTime.getTime() / 1000, 125_000) };
  });

  const runTransaction = vi.fn(async callback => callback({ get: () => ref.get(), create }));
  const doc = vi.fn(() => ref);
  const db = Object.assign(new Firestore({ projectId: 'demo-assistant-quota' }), { doc, runTransaction });

  return { db, doc, create, runTransaction };
}

describe('activate monthly Pro allowance', () => {
  it('reads the private activation marker without writing in dry-run mode', async () => {
    const { db, doc, runTransaction } = createFirestore();
    expect(await activateProMonthlyQuota(db, false)).toBeNull();
    expect(doc).toHaveBeenCalledExactlyOnceWith(ASSISTANT_QUOTA_POLICY_PATH);
    expect(runTransaction).not.toHaveBeenCalled();
  });

  it('creates the marker once and preserves its timestamp on retries', async () => {
    const { db, create } = createFirestore();
    expect(await activateProMonthlyQuota(db, true)).toBe(activationTime.getTime());
    expect(await activateProMonthlyQuota(db, true)).toBe(activationTime.getTime());
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][1]).toEqual({ monthlyProStartsAt: expect.anything() });
  });

  it('rejects a malformed marker instead of resetting activation', async () => {
    const { db, create } = createFirestore({ monthlyProStartsAt: 'invalid' });
    await expect(activateProMonthlyQuota(db, true)).rejects.toMatchObject({ code: 'unavailable' });
    expect(create).not.toHaveBeenCalled();
  });
});
