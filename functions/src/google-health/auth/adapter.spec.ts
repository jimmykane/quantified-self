import { createHash } from 'node:crypto';

vi.unmock('@sports-alliance/sports-lib');

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACTIVITY_SCOPE, LOCATION_SCOPE } from '../client';
import { GoogleHealthAuthAdapter, googleHealthCredential } from './adapter';

vi.unmock('simple-oauth2');

vi.unmock('../../request-helper');

vi.unmock('../../secrets');

beforeEach(() => {
  vi.stubEnv('GOOGLE_HEALTH_CLIENT_ID', 'example');
  vi.stubEnv('GOOGLE_HEALTH_CLIENT_SECRET', 'synthetic-secret');
});

const adapter = new GoogleHealthAuthAdapter();
const redirect = 'http://localhost:4200/services?serviceName=Google%20Health%20API&connect=1';

const grant = (scope = adapter.oAuthScopes, refresh = 'synthetic-refresh') => adapter.getOAuth2Client().createToken({
  access_token: 'synthetic-access', refresh_token: refresh, expires_in: 3600, scope,
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('Google Health connection', () => {
  it('uses the server OAuth client and binds PKCE to the requested redirect', async () => {
    const { options, context } = await adapter.getAuthorizationData(redirect, 'state');
    const url = new URL(adapter.getOAuth2Client().authorizeURL(options));
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('scope')).toBe(ACTIVITY_SCOPE + ' ' + LOCATION_SCOPE);
    expect(url.searchParams.get('code_challenge')).toBe(createHash('sha256').update(context.codeVerifier).digest('base64url'));
    expect(url.href).not.toContain(context.codeVerifier);
    expect(url.href).not.toContain('synthetic-secret');
    expect(adapter.getTokenRequestConfig(redirect, 'code', context).code_verifier).toBe(context.codeVerifier);
    expect(() => adapter.getTokenRequestConfig(redirect + 'x', 'code', context)).toThrow('callback');
    expect(() => adapter.getTokenRequestConfig(redirect, 'code')).toThrow('callback');
  });

  it('rejects partial, unexpected and online-only grants before identity lookup', async () => {
    const request = vi.fn();
    vi.stubGlobal('fetch', request);

    for (const scope of [ACTIVITY_SCOPE, LOCATION_SCOPE, '', adapter.oAuthScopes + ' email']) {
      await expect(adapter.processNewToken(grant(scope))).rejects.toThrow('permissions');
    }

    await expect(adapter.processNewToken(grant(undefined, ''))).rejects.toThrow('offline');
    expect(request).not.toHaveBeenCalled();
  });

  it('uses the Health identity and revokes by POST without a token in the URL', async () => {
    const request = vi.fn().mockResolvedValueOnce(Response.json({ healthUserId: '000123' }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(Response.json({ error: 'invalid_token' }, { status: 400 }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));

    vi.stubGlobal('fetch', request);
    const identity = await adapter.processNewToken(grant());
    const token = { id: identity.uniqueId, ...adapter.convertTokenResponse(grant(), identity.uniqueId, identity) };
    expect(token.healthUserId).toBe('000123');
    expect(token.googleHealthAccountKey).toMatch(/^[a-f0-9]{64}$/);
    expect(token.googleHealthAccountKey).not.toBe(token.healthUserId);
    const refreshed = adapter.getOAuth2Client().createToken({ access_token: 'replacement', expires_in: 3600 });
    const updated = googleHealthCredential(token, token.id, refreshed);
    expect(updated).toMatchObject({ accessToken: 'replacement', refreshToken: token.refreshToken, healthUserId: '000123', scope: token.scope });
    expect(() => googleHealthCredential(token, 'other-account')).toThrow('invalid_token');
    expect(() => googleHealthCredential(token, token.id, grant(ACTIVITY_SCOPE))).toThrow('permissions');
    await adapter.deauthorize(token);
    expect(request.mock.calls[1][0]).toBe('https://oauth2.googleapis.com/revoke');
    expect(request.mock.calls[1][1].body.get('token')).toBe('synthetic-refresh');
    await expect(adapter.deauthorize(token)).resolves.toBeUndefined();
    await expect(adapter.deauthorize(token)).rejects.toMatchObject({ statusCode: 503 });
  });
});
