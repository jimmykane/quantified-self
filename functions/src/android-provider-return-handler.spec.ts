import { describe, expect, it, vi } from 'vitest';
import { stageAndroidProviderCallback } from './android-provider-return';
import { stageAndroidProviderReturn } from './android-provider-return-handler';

vi.mock('./android-provider-return', () => ({ stageAndroidProviderCallback: vi.fn() }));

function request(overrides = {}) {
  const body = { state: 'android-suunto-' + 'a'.repeat(40), code: 'synthetic-code' };

  return {
    method: 'POST',
    path: '/android/provider-callback',
    get: () => 'https://beta.quantified-self.io',
    is: () => 'application/json',
    rawBody: Buffer.from(JSON.stringify(body)),
    body,
    ...overrides,
  };
}

function response() {
  return { set: vi.fn().mockReturnThis(), json: vi.fn(), sendStatus: vi.fn() };
}

describe('Android provider callback HTTP endpoint', () => {
  it('returns only the ticket and disables caching', async () => {
    const ticket = 'b'.repeat(64);
    vi.mocked(stageAndroidProviderCallback).mockResolvedValueOnce(ticket);
    const req = request();
    const res = response();
    await stageAndroidProviderReturn(req as never, res as never);
    expect(stageAndroidProviderCallback).toHaveBeenLastCalledWith(req.body.state, req.body.code);
    expect(res.set).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(res.json).toHaveBeenCalledExactlyOnceWith({ ticket });
  });

  it.each([
    [{ method: 'GET' }, 403],
    [{ get: () => 'https://unrelated.example' }, 403],
    [{ path: '/services' }, 403],
    [{ rawBody: Buffer.alloc(4097) }, 413],
  ])('rejects a request outside the permitted browser callback contract', async (overrides, status) => {
    vi.mocked(stageAndroidProviderCallback).mockClear();
    const res = response();
    await stageAndroidProviderReturn(request(overrides) as never, res as never);
    expect(res.sendStatus).toHaveBeenCalledExactlyOnceWith(status);
    expect(stageAndroidProviderCallback).not.toHaveBeenCalled();
  });
});
