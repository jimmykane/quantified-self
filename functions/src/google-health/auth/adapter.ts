import { createHash, randomBytes } from 'node:crypto';
import * as admin from 'firebase-admin';
import { ServiceNames, type Auth2ServiceTokenInterface } from '@sports-alliance/sports-lib';
import { z } from 'zod';
import { AuthorizationCode, type AccessToken } from 'simple-oauth2';
import type { ServiceAuthAdapter, ServiceTokenInput } from '../../auth/ServiceAuthAdapter';
import { SECRET_PARAMS } from '../../secrets';
import { ACTIVITY_SCOPE, GoogleHealthClient, LOCATION_SCOPE } from '../client';
import { GOOGLE_HEALTH_TOKENS } from '../constants';

export class GoogleHealthGrantError extends Error {
  constructor(readonly reason: 'permissions' | 'offline' | 'account_conflict' | 'callback' | 'invalid_token') {
    super(reason);
  }
}

export interface GoogleHealthToken extends Auth2ServiceTokenInterface {
  healthUserId: string;
  googleHealthAccountKey: string;
}

function readGrant(token: AccessToken, fallbackScope = '') {
  const { access_token, expires_in, scope } = token.token;
  const scopes = String(scope ?? fallbackScope).split(/\s+/).filter(Boolean);

  if (!access_token || !(Number(expires_in) > 0) || !Number.isFinite(Number(expires_in))) {
    throw new GoogleHealthGrantError('invalid_token');
  }

  if (!scopes.includes(ACTIVITY_SCOPE) || !scopes.includes(LOCATION_SCOPE)
    || scopes.some(value => value !== ACTIVITY_SCOPE && value !== LOCATION_SCOPE)) {
    throw new GoogleHealthGrantError('permissions');
  }

  return { accessToken: String(access_token), expiresAt: Date.now() + Number(expires_in) * 1000, scopes };
}

export function googleHealthAccountKey(id: string): string {
  return createHash('sha256').update(id).digest('hex');
}

const storedIdentity = z.object({ healthUserId: z.string().regex(/^[\w-]{1,63}$/), googleHealthAccountKey: z.string().length(64) });

/** Keep private identity stable and never persist the lease or an unvalidated provider response. */
export function googleHealthCredential(stored: Auth2ServiceTokenInterface, id: string, refreshed?: AccessToken): GoogleHealthToken {
  const identity = storedIdentity.safeParse(stored);

  if (!identity.success || id !== identity.data.googleHealthAccountKey || id !== googleHealthAccountKey(identity.data.healthUserId)) {
    throw new GoogleHealthGrantError('invalid_token');
  }

  const grant = refreshed ? readGrant(refreshed, stored.scope) : null;

  return {
    ...identity.data, id, serviceName: ServiceNames.GoogleHealthAPI,
    accessToken: grant?.accessToken ?? stored.accessToken,
    refreshToken: String(refreshed?.token.refresh_token || stored.refreshToken),
    expiresAt: grant?.expiresAt ?? stored.expiresAt, scope: grant?.scopes.join(' ') ?? stored.scope,
    tokenType: stored.tokenType, dateCreated: stored.dateCreated,
    dateRefreshed: grant ? Date.now() : stored.dateRefreshed,
  };
}

export class GoogleHealthAuthAdapter implements ServiceAuthAdapter {
  readonly serviceName = ServiceNames.GoogleHealthAPI;
  readonly tokenCollectionName = GOOGLE_HEALTH_TOKENS;
  readonly oAuthScopes = [ACTIVITY_SCOPE, LOCATION_SCOPE].join(' ');

  getOAuth2Client() {
    return new AuthorizationCode({
      client: { id: SECRET_PARAMS.GOOGLE_HEALTH_CLIENT_ID.value(), secret: SECRET_PARAMS.GOOGLE_HEALTH_CLIENT_SECRET.value() },
      auth: {
        authorizeHost: 'https://accounts.google.com', authorizePath: '/o/oauth2/v2/auth',
        tokenHost: 'https://oauth2.googleapis.com', tokenPath: '/token',
      },
      options: { authorizationMethod: 'body' },
      http: { timeout: 15_000, redirects: 0 },
    });
  }

  async getAuthorizationData(redirectUri: string, state: string) {
    const codeVerifier = randomBytes(48).toString('base64url');

    return {
      options: {
        state, scope: this.oAuthScopes, redirect_uri: redirectUri, access_type: 'offline',
        prompt: 'select_account consent', code_challenge_method: 'S256',
        code_challenge: createHash('sha256').update(codeVerifier).digest('base64url'),
      },
      context: { codeVerifier, googleHealthRedirectUri: redirectUri },
    };
  }

  getTokenRequestConfig(redirectUri: string, code: string, context?: { googleHealthRedirectUri?: string; codeVerifier?: string }) {
    if (context?.googleHealthRedirectUri !== redirectUri || !context.codeVerifier
      || !/^[\w-]{64}$/.test(context.codeVerifier)) throw new GoogleHealthGrantError('callback');

    return { code, redirect_uri: redirectUri, code_verifier: context.codeVerifier };
  }

  async processNewToken(token: AccessToken) {
    const grant = readGrant(token);

    if (!token.token.refresh_token) throw new GoogleHealthGrantError('offline');
    const healthUserId = await new GoogleHealthClient(grant).identity();

    return { uniqueId: googleHealthAccountKey(healthUserId), healthUserId };
  }

  convertTokenResponse(token: AccessToken, key?: string, data?: { healthUserId?: string }): ServiceTokenInput & Omit<GoogleHealthToken, 'id'> {
    const { accessToken, expiresAt, scopes } = readGrant(token);
    const healthUserId = data?.healthUserId;

    if (!healthUserId || key !== googleHealthAccountKey(healthUserId)) throw new GoogleHealthGrantError('invalid_token');

    if (!token.token.refresh_token) throw new GoogleHealthGrantError('offline');

    return {
      serviceName: this.serviceName, accessToken, expiresAt, scope: scopes.join(' '),
      refreshToken: String(token.token.refresh_token), tokenType: 'Bearer',
      healthUserId, googleHealthAccountKey: key, dateCreated: Date.now(), dateRefreshed: Date.now(),
    };
  }

  getDuplicateConnectionQuery(key: string) {
    return admin.firestore().collectionGroup('tokens')
      .where('googleHealthAccountKey', '==', key).where('serviceName', '==', this.serviceName);
  }

  async deauthorize(token: Auth2ServiceTokenInterface): Promise<void> {
    const response = await fetch('https://oauth2.googleapis.com/revoke', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
      body: new URLSearchParams({ token: token.refreshToken || token.accessToken }),
    }).catch(() => { throw new Error('Google Health revocation failed.'); });

    if (response.status === 200) return;

    if (response.status === 400 && (await response.json().catch(() => null))?.error === 'invalid_token') return;
    throw Object.assign(new Error('Google Health revocation failed.'), { statusCode: response.status });
  }
}
