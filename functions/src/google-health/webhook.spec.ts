import { generateKeyPairSync, sign } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as rollout from '../../../shared/google-health';
import { receiveGoogleWebhook } from './webhook-request';
import { verifyGoogleSignature } from './webhook-signature';

vi.unmock('../request-helper');

const subscription = 'auto-123-qs-WEBHOOK_DATA_TYPE_EXERCISE';
const revocationSubscription = 'auto-123-qs-revocation-WEBHOOK_DATA_TYPE_USER_REVOKED_ACCESS';
const auth = 'test-only';
const enabled: { GOOGLE_HEALTH_IMPORT_ENABLED: boolean; GOOGLE_HEALTH_WEBHOOK_ENABLED: boolean } = rollout;

const interval = (startTime: string, endTime: string) => ({ civilIso8601TimeInterval: { startTime, endTime } });
const early = '2026-03-01T10:00:00';
const middle = '2026-03-01T10:10:00';
const late = '2026-03-01T10:15:00';

const data = { dataType: 'exercise', healthUserId: 'owner1', operation: 'UPSERT', version: '1',
  clientProvidedSubscriptionName: subscription, intervals: [interval(early, middle)] };

function signer(id: number) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const { x, y } = publicKey.export({ format: 'jwk' });

  const value = Buffer.concat([Buffer.from('12060803100218021a2100', 'hex'), Buffer.from(x ?? '', 'base64url'),
    Buffer.from('222100', 'hex'), Buffer.from(y ?? '', 'base64url')]).toString('base64');

  const key = { keyId: id, outputPrefixType: 'TINK', status: 'ENABLED', keyData: {
    typeUrl: 'type.googleapis.com/google.crypto.tink.EcdsaPublicKey', keyMaterialType: 'ASYMMETRIC_PUBLIC', value,
  } };

  const prefix = Buffer.alloc(5, 1);
  prefix.writeUInt32BE(id, 1);

  return { key, signature: (raw: Buffer) => Buffer.concat([prefix, sign('sha256', raw, privateKey)]).toString('base64') };
}

function enable() {
  vi.spyOn(enabled, 'GOOGLE_HEALTH_IMPORT_ENABLED', 'get').mockReturnValue(true);
  vi.spyOn(enabled, 'GOOGLE_HEALTH_WEBHOOK_ENABLED', 'get').mockReturnValue(true);
}

describe('Google Health webhook', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const accept = vi.fn();

  const post = (body: { type: string } | unknown[], authorization = auth, signature = '') => receiveGoogleWebhook({
    method: 'POST', rawBody: Buffer.from(JSON.stringify(body)), authorization, signature,
  }, () => ({ authorization: auth, subscription, revocationSubscription }), accept);

  it('does no work while disabled and requires the exact authorization for both challenges', async () => {
    const challenge = { type: 'verification' };
    expect(await post(challenge)).toBe(404);
    enable();
    expect(await post(challenge, '')).toBe(401);
    expect(await post(challenge, 'mismatch')).toBe(401);
    expect(await post(challenge)).toBe(200);
    expect(await post([{}])).toBe(401);
    expect(accept).not.toHaveBeenCalled();
  });

  it('verifies raw bytes and refreshes the cached public keys on rotation', async () => {
    const first = signer(4000000000);
    const next = signer(83);

    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ key: [first.key] }))
      .mockResolvedValueOnce(Response.json({ key: [next.key] }));

    vi.stubGlobal('fetch', fetch);
    const bytes = Buffer.from(' [ ] ');
    const signature = first.signature(bytes);
    expect(await verifyGoogleSignature(bytes, signature)).toBe(true);
    expect(await verifyGoogleSignature(Buffer.from('[]'), signature)).toBe(false);
    expect(await verifyGoogleSignature(bytes, next.signature(bytes))).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('fails closed on unavailable key material and invalid signatures', async () => {
    enable();
    const keys = signer(2370932333);
    const raw = Buffer.from(JSON.stringify([{ data }]));
    const signature = keys.signature(raw);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(Response.json({ key: [keys.key] })));
    expect(await post([{ data }], auth, signature)).toBe(503);
    expect(await post([{ data: { ...data, healthUserId: 'other' } }], auth, signature)).toBe(401);
    expect(accept).not.toHaveBeenCalled();
  });

  it('admits signed notifications with fractional civil times using enclosing whole-second windows', async () => {
    enable();

    const cases = [
      { owner: 'millis', intervals: [interval(early + '.123', middle + '.456')], start: early, end: '2026-03-01T10:10:01' },
      { owner: 'whole', intervals: [interval(early + '.000', middle + '.000000000')], start: early, end: middle },
      { owner: 'nanos', intervals: [interval(early + '.000000001', early + '.000000002')], start: early, end: '2026-03-01T10:00:01' },
      { owner: 'midnight', intervals: [interval('2026-03-01T23:59:59.999999999', '2026-03-02T00:00:00.000000001')],
        start: '2026-03-01T23:59:59', end: '2026-03-02T00:00:01' },
      { owner: 'overlap', intervals: [interval(early + '.125', middle + '.1'), interval(middle + '.2', late + '.5')],
        start: early, end: '2026-03-01T10:15:01' },
      { owner: 'mixed', intervals: [interval(early, middle + '.9')], start: early, end: '2026-03-01T10:10:01' },
    ];

    const batch = cases.map(test => ({ data: { ...data, healthUserId: test.owner, intervals: test.intervals } }));
    const keys = signer(7281);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ key: [keys.key] })));
    expect(await post(batch, auth, keys.signature(Buffer.from(JSON.stringify(batch))))).toBe(204);
    expect(accept).toHaveBeenCalledTimes(cases.length);

    for (const test of cases) {
      expect(accept).toHaveBeenCalledWith(test.owner, { windows: [{ start: test.start, end: test.end }], removed: [] });
    }
  });

  it('rejects reversed, equal, offset-bearing, malformed and over-limit fractional intervals independently', async () => {
    enable();

    const invalid = [interval(early + '.9', early + '.1'), interval(early + '.1', early + '.100'),
      interval(early + '.1Z', middle + '.2Z'), interval(early + '.1+01:00', middle + '.2+01:00'),
      interval('2026-02-31T10:00:00.1', middle), interval(early + '.1234567890', middle),
      interval(early + '.1', '2026-04-04T10:00:00.1')];

    const batch = [{ data: { ...data, healthUserId: 'invalid-owner', intervals: invalid } },
      { data: { ...data, intervals: [...invalid, interval(early + '.1', middle)] } }];

    const keys = signer(7282);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ key: [keys.key] })));
    expect(await post(batch, auth, keys.signature(Buffer.from(JSON.stringify(batch))))).toBe(204);
    expect(accept).toHaveBeenCalledExactlyOnceWith('owner1', { windows: [{ start: early, end: middle }], removed: [] });
  });

  it('covers valid fractional intervals at the 30-day limit without exceeding the query cap', async () => {
    enable();

    const boundary = '2026-03-31T10:00:00';

    const cases = [
      { owner: 'exact', intervals: [interval(early + '.123456789', boundary + '.123456789'),
        interval(boundary, '2026-03-31T10:00:01')] },
      { owner: 'under', intervals: [interval(early + '.123456789', boundary + '.123456788')] },
      { owner: 'whole', intervals: [interval(early, boundary)] },
      { owner: 'over', intervals: [interval(early + '.123456789', boundary + '.123456790')] },
    ];

    const batch = cases.map(test => ({ data: { ...data, healthUserId: test.owner, intervals: test.intervals } }));
    const keys = signer(7283);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ key: [keys.key] })));
    expect(await post(batch, auth, keys.signature(Buffer.from(JSON.stringify(batch))))).toBe(204);

    const first = { start: early, end: boundary };
    const split = { ...first, tailEnd: '2026-03-31T10:00:01' };
    expect(accept).toHaveBeenCalledTimes(3);
    expect(accept).toHaveBeenCalledWith('exact', { windows: [split], removed: [] });
    expect(accept).toHaveBeenCalledWith('under', { windows: [split], removed: [] });
    expect(accept).toHaveBeenCalledWith('whole', { windows: [first], removed: [] });
  });

  it('isolates owners, merges overlapping civil intervals, and acknowledges only after durable admission', async () => {
    enable();

    const batch = [{ data }, { data: { ...data, recordId: null, intervals: [{}, interval(middle, late)] } },
      { data: { ...data, healthUserId: 'owner2', operation: 'DELETE', recordId: '013', intervals: null } },
      { data: { ...data, operation: 'DELETE', recordId: 'invalid' } },
      { data: { ...data, operation: 'DELETE' } }, { data: { ...data, dataType: 'sleep' } },
      { data: { ...data, clientProvidedSubscriptionName: 'wrong' } }, { data: { ...data, healthUserId: 'owner3',
        intervals: [interval('2026-02-31T02:03:04', middle)] } }];

    const keys = signer(382);
    const signed = (items: unknown[]) => post(items, auth, keys.signature(Buffer.from(JSON.stringify(items))));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ key: [keys.key] })));
    expect(await signed(batch)).toBe(204);
    expect(accept).toHaveBeenCalledTimes(2);
    expect(accept).toHaveBeenCalledWith('owner1', { windows: [{ start: early, end: late }], removed: [] });
    expect(accept).toHaveBeenCalledWith('owner2', { windows: [], removed: ['013'] });
    accept.mockRejectedValueOnce(new Error('transient'));
    expect(await signed(batch)).toBe(503);
    expect(await signed(Array(100).fill({ data }))).toBe(400);
    expect(await signed([])).toBe(400);
    expect(await signed(Array(99).fill({ data }))).toBe(204);
  });

  it('accepts only signed system revocations on the configured subscription without requiring exercise fields', async () => {
    enable();

    const revoke = { version: '1', healthUserId: 'owner1', dataType: 'user-revoked-access', clientProvidedSubscriptionName: revocationSubscription };

    const batch = [{ data: revoke }, { data: revoke }, { data },
      { data: { ...revoke, healthUserId: 'owner2', clientProvidedSubscriptionName: subscription } },
      { data: { ...revoke, healthUserId: 'owner3', dataType: 'user-deleted' } },
      { data: { ...revoke, healthUserId: 'owner4', version: '2' } }];

    const keys = signer(7284);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ key: [keys.key] })));
    const signature = keys.signature(Buffer.from(JSON.stringify(batch)));

    expect(await post(batch, 'wrong', signature)).toBe(401);
    expect(await post(batch, auth, signature)).toBe(204);
    expect(accept).toHaveBeenCalledExactlyOnceWith('owner1', { revoked: true, windows: [{ start: early, end: middle }], removed: [] });
  });
});
