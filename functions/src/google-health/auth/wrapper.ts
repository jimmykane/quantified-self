import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/v2/https';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { z } from 'zod';
import { FUNCTIONS_MANIFEST } from '../../../../shared/functions-manifest';
import { GOOGLE_HEALTH_OAUTH_ENABLED, googleHealthRedirectUri } from '../../../../shared/google-health';
import {
  disconnectServiceForUser, getAndSetServiceOAuth2AccessTokenForUser,
  getServiceOAuth2CodeRedirectAndSaveStateToUser, isOAuthFlowContextMismatchError, isServiceDisconnectInProgressError,
} from '../../OAuth2';
import { FUNCTION_SECRET_BINDINGS } from '../../secrets';
import { hasServiceOAuthConnectAccess } from '../../service-oauth-access';
import { ALLOWED_CORS_ORIGINS, enforceAppCheck, isFunctionsEmulator } from '../../shared/callable-policy';
import { GoogleHealthError } from '../client';
import { GoogleHealthGrantError } from './adapter';

const service = ServiceNames.GoogleHealthAPI;
const options = { cors: ALLOWED_CORS_ORIGINS, memory: '512MiB' as const, maxInstances: 10 };

const callbackData = z.object({
  state: z.string().regex(/^[a-f0-9]{40}$/),
  code: z.string().regex(/^[!-~]{1,2048}$/),
});

function owner(request: CallableRequest) {
  enforceAppCheck(request);

  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in to connect Google Health.');

  return request.auth.uid;
}

async function connection(request: CallableRequest) {
  const uid = owner(request);

  if (!GOOGLE_HEALTH_OAUTH_ENABLED) throw new HttpsError('failed-precondition', 'Google Health connections are disabled.');

  if (!await hasServiceOAuthConnectAccess(uid, service)) throw new HttpsError('permission-denied', 'A Pro subscription is required.');
  const origin = request.rawRequest.get('origin') ?? '';
  const local = isFunctionsEmulator() && /^https?:\/\/localhost:\d{1,5}$/.test(origin);

  if (!local && !['https://quantified-self.io', 'https://beta.quantified-self.io'].includes(origin)) {
    throw new HttpsError('invalid-argument', 'Invalid Google Health origin.');
  }

  const redirectUri = googleHealthRedirectUri(origin);

  if (request.data?.redirectUri !== redirectUri) throw new HttpsError('invalid-argument', 'Invalid Google Health callback.');

  return { uid, redirectUri };
}

function safeFailure(error: Error): never {
  if (isServiceDisconnectInProgressError(error)) throw new HttpsError('unavailable', error.message, error.details);

  if (isOAuthFlowContextMismatchError(error)) throw new HttpsError('permission-denied', 'This connection request expired. Start again.');

  if (error instanceof GoogleHealthError && error.code === 'account_not_linked') {
    throw new HttpsError('failed-precondition', 'Finish setting up this account in Google Health before connecting.', { reason: error.code });
  }

  if (error instanceof GoogleHealthGrantError) {
    const messages = {
      account_conflict: 'This account cannot be linked. Check your current connections before trying again.',
      permissions: 'Allow read access to activity and location to connect Google Health.',
      offline: 'Google Health did not grant offline access. Reconnect and confirm access.',
      callback: 'This connection request expired. Start again.',
      invalid_token: 'Google Health could not verify this connection. Start again.',
    };

    throw new HttpsError('failed-precondition', messages[error.reason], { reason: error.reason });
  }

  throw new HttpsError('unavailable', 'Google Health could not complete this request. Try again.');
}

export const getGoogleHealthAPIAuthRequestTokenRedirectURI = onCall({
  ...options, region: FUNCTIONS_MANIFEST.getGoogleHealthAPIAuthRequestTokenRedirectURI.region,
  secrets: FUNCTION_SECRET_BINDINGS.getGoogleHealthAPIAuthRequestTokenRedirectURI,
}, async request => {
  const { uid, redirectUri } = await connection(request);

  try {
    return { redirect_uri: await getServiceOAuth2CodeRedirectAndSaveStateToUser(uid, service, redirectUri) };
  } catch (error) {
    return safeFailure(error instanceof Error ? error : new Error());
  }
});

export const requestAndSetGoogleHealthAPIAccessToken = onCall({
  ...options, region: FUNCTIONS_MANIFEST.requestAndSetGoogleHealthAPIAccessToken.region,
  secrets: FUNCTION_SECRET_BINDINGS.requestAndSetGoogleHealthAPIAccessToken,
}, async request => {
  const { uid, redirectUri } = await connection(request);
  const input = callbackData.safeParse(request.data);

  if (!input.success) throw new HttpsError('invalid-argument', 'Invalid Google Health response.');

  try {
    return await getAndSetServiceOAuth2AccessTokenForUser(uid, service, redirectUri, input.data.code, input.data.state);
  } catch (error) {
    return safeFailure(error instanceof Error ? error : new Error());
  }
});

export const deauthorizeGoogleHealthAPI = onCall({
  ...options, region: FUNCTIONS_MANIFEST.deauthorizeGoogleHealthAPI.region, timeoutSeconds: 120,
}, async request => {
  const uid = owner(request);

  try {
    await disconnectServiceForUser(uid, service);

    return { result: 'Deauthorized' };
  } catch (error) {
    return safeFailure(error instanceof Error ? error : new Error());
  }
});
