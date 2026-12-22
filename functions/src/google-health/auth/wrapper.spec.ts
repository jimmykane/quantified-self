import { afterEach, describe, expect, it, vi } from 'vitest';

vi.unmock('@sports-alliance/sports-lib');

import type { CallableRequest } from 'firebase-functions/v2/https';
import { ServiceNames } from '@sports-alliance/sports-lib';
import * as rollout from '../../../../shared/google-health';
import * as oauth from '../../OAuth2';
import * as access from '../../service-oauth-access';
import { GoogleHealthGrantError } from './adapter';
import { addGoogleHealthAPIHistoryToQueue, deauthorizeGoogleHealthAPI, getGoogleHealthAPIAuthRequestTokenRedirectURI, requestAndSetGoogleHealthAPIAccessToken } from './wrapper';

const origin = 'https://beta.quantified-self.io';
const redirectUri = rollout.googleHealthRedirectUri(origin);
const service = ServiceNames.GoogleHealthAPI;
const state = 'a'.repeat(40);

function request(data = {}, from = origin) {
  // SAFETY: The callable reads only the verified uid, App Check presence, origin and data supplied here.
  return {
    auth: { uid: 'owner' }, app: { appId: 'qs' },
    rawRequest: { get: (name: string) => name === 'origin' ? from : undefined },
    data: { redirectUri, ...data },
  } as CallableRequest;
}

function enable() {
  vi.spyOn(rollout, 'GOOGLE_HEALTH_OAUTH_ENABLED', 'get').mockReturnValue(true);

  return vi.spyOn(access, 'hasServiceOAuthConnectAccess').mockResolvedValue(true);
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('Google Health callables', () => {
  const start = getGoogleHealthAPIAuthRequestTokenRedirectURI;
  const complete = requestAndSetGoogleHealthAPIAccessToken;

  it('requires App Check and the signed-in owner, including for disconnect', async () => {
    vi.stubEnv('FUNCTIONS_EMULATOR', 'false');

    for (const callable of [start, complete, deauthorizeGoogleHealthAPI]) {
      await expect(callable.run({ ...request(), app: undefined })).rejects.toThrow('App Check');
      await expect(callable.run({ ...request(), auth: undefined })).rejects.toMatchObject({ code: 'unauthenticated' });
    }
  });

  it('leaves disconnect available on rollback without requiring Pro', async () => {
    const disconnect = vi.spyOn(oauth, 'disconnectServiceForUser').mockResolvedValue(undefined);

    await expect(start.run(request())).rejects.toThrow('disabled');
    await expect(complete.run(request())).rejects.toThrow('disabled');
    await deauthorizeGoogleHealthAPI.run(request({ uid: 'someone-else' }));
    expect(disconnect).toHaveBeenCalledExactlyOnceWith('owner', service);
  });

  it('checks access, exact web origin and redirect before issuing state or accepting a code', async () => {
    const eligible = enable();
    eligible.mockResolvedValueOnce(false);
    const authorize = vi.spyOn(oauth, 'getServiceOAuth2CodeRedirectAndSaveStateToUser').mockResolvedValue('https://accounts.google.com');
    const exchange = vi.spyOn(oauth, 'getAndSetServiceOAuth2AccessTokenForUser').mockResolvedValue({ connected: true, outcome: 'connected' });

    await expect(start.run(request())).rejects.toMatchObject({ code: 'permission-denied' });
    await expect(start.run(request({}, origin + '.example.org'))).rejects.toThrow('origin');
    await expect(complete.run(request({ redirectUri: redirectUri + '&next=other' }))).rejects.toThrow('callback');
    await expect(complete.run(request({ code: 'code', state: 'short' }))).rejects.toThrow('response');
    expect(authorize).not.toHaveBeenCalled();
    expect(exchange).not.toHaveBeenCalled();
    await expect(start.run(request({ importRecentHistory: true }))).rejects.toThrow('paused');
    vi.spyOn(rollout, 'GOOGLE_HEALTH_IMPORT_ENABLED', 'get').mockReturnValue(true);
    await expect(start.run(request({ importRecentHistory: true, importHistoryRange: 'maximum' }))).rejects.toThrow('selection');
    await start.run(request({ uid: 'someone-else', importRecentHistory: true }));
    expect(authorize).toHaveBeenCalledExactlyOnceWith('owner', service, redirectUri, true, '30_days');
    await complete.run(request({ code: 'code', state }));
    expect(exchange).toHaveBeenCalledExactlyOnceWith('owner', service, redirectUri, 'code', state);
  });

  it('admits only a bounded activity range for the authenticated owner', async () => {
    const access = enable();
    const data = { startDate: '2026-03-01', endDate: '2026-03-30', background: true };
    const manual = (input: typeof data & { uid?: string }) => addGoogleHealthAPIHistoryToQueue.run({ ...request(), data: input });
    await expect(manual(data)).rejects.toThrow('paused');
    vi.spyOn(rollout, 'GOOGLE_HEALTH_IMPORT_ENABLED', 'get').mockReturnValue(true);
    access.mockResolvedValueOnce(false);
    await expect(manual(data)).rejects.toMatchObject({ code: 'permission-denied' });
    await expect(manual({ ...data, uid: 'someone' })).rejects.toThrow('range');
    await expect(manual({ ...data, endDate: '2026-03-31' })).rejects.toThrow('30 days');
    const history = await import('../../connection-history/manual-activity');
    const admit = vi.spyOn(history, 'startManualActivityHistory').mockRejectedValue(new Error('reservation'));
    await expect(manual(data)).rejects.toThrow('reservation');
    expect(admit).toHaveBeenCalledWith('owner', service, new Date('2026-03-01'), new Date('2026-03-30T23:59:59.999Z'));
  });

  it('returns actionable permission failures and redacts provider errors', async () => {
    enable();
    vi.spyOn(oauth, 'getAndSetServiceOAuth2AccessTokenForUser')
      .mockRejectedValueOnce(new GoogleHealthGrantError('permissions'))
      .mockRejectedValueOnce(new Error('private upstream content'));

    await expect(complete.run(request({ state, code: 'code' }))).rejects.toMatchObject({
      code: 'failed-precondition', details: { reason: 'permissions' }, message: expect.stringContaining('activity and location'),
    });
    await expect(complete.run(request({ state, code: 'code' }))).rejects.toMatchObject({
      code: 'unavailable', message: expect.not.stringContaining('private upstream'),
    });
  });
});
