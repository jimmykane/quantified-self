'use strict';

import * as functions from 'firebase-functions/v1';
import * as logger from 'firebase-functions/logger';
import { PRO_REQUIRED_MESSAGE } from '../../utils';
import {
  disconnectServiceForUser,
  getAndSetServiceOAuth2AccessTokenForUser,
  finishAndroidProviderReturn,
  getServiceOAuth2CodeRedirectAndSaveStateToUser,
  isOAuthFlowContextMismatchError,
  isServiceDisconnectInProgressError,
  validateOAuth2State,
} from '../../OAuth2';
import { SERVICE_NAME } from '../constants';
import { isAndroidProviderTicket } from '../../../../shared/android-provider-return';
import { FUNCTIONS_MANIFEST } from '../../../../shared/functions-manifest';
import { hasServiceOAuthConnectAccess } from '../../service-oauth-access';
import { FUNCTION_SECRET_BINDINGS } from '../../secrets';
import type { ServiceOAuthCompletionResult } from '../../../../shared/service-connection';
import type { ConnectionHistoryRangePreset } from '../../../../shared/connection-history';


interface GetAuthRedirectURIRequest {
  androidReturn?: boolean;
  importRecentHistory?: boolean;
  importHistoryRange?: ConnectionHistoryRangePreset;
  redirectUri: string;
}

interface GetAuthRedirectURIResponse {
  redirect_uri: string;
}

export const getCOROSAPIAuthRequestTokenRedirectURI = functions
  .runWith({
    memory: '512MB',
    secrets: FUNCTION_SECRET_BINDINGS.getCOROSAPIAuthRequestTokenRedirectURI,
  })
  .region(FUNCTIONS_MANIFEST.getCOROSAPIAuthRequestTokenRedirectURI.region)
  .https.onCall(async (data: GetAuthRedirectURIRequest, context): Promise<GetAuthRedirectURIResponse> => {
    // App Check verification
    if (!context.app) {
      throw new functions.https.HttpsError('failed-precondition', 'App Check verification failed.');
    }

    // Auth verification
    if (!context.auth) {
      throw new functions.https.HttpsError('unauthenticated', 'User must be authenticated.');
    }

    const userID = context.auth.uid;

    // Enforce Pro Access
    if (!(await hasServiceOAuthConnectAccess(userID, SERVICE_NAME))) {
      logger.warn(`Blocking COROS Auth for non-pro user ${userID}`);
      throw new functions.https.HttpsError('permission-denied', PRO_REQUIRED_MESSAGE);
    }

    const redirectURI = data.redirectUri;

    if (!redirectURI) {
      throw new functions.https.HttpsError('invalid-argument', 'Missing redirect_uri');
    }

    try {
      return {
        redirect_uri: await getServiceOAuth2CodeRedirectAndSaveStateToUser(
          userID,
          SERVICE_NAME,
          redirectURI,
          data.importRecentHistory,
          data.importHistoryRange,
          ...(data.androidReturn === true ? [false, true] as const : [] as const),
        ),
      };
    } catch (error) {
      if (isServiceDisconnectInProgressError(error)) {
        logger.info('[COROSAuth] OAuth start is waiting for an in-progress disconnect.', {
          serviceName: SERVICE_NAME,
          blocker: error.details.blocker,
        });
        throw new functions.https.HttpsError('unavailable', error.message, error.details);
      }

      throw error;
    }
  });


interface SetAccessTokenRequest {
  handoffId?: string;
  state: string;
  code: string;
  redirectUri: string;
}

export const requestAndSetCOROSAPIAccessToken = functions
  .runWith({
    memory: '512MB',
    secrets: FUNCTION_SECRET_BINDINGS.requestAndSetCOROSAPIAccessToken,
  })
  .region(FUNCTIONS_MANIFEST.requestAndSetCOROSAPIAccessToken.region)
  .https.onCall(async (data: SetAccessTokenRequest, context): Promise<ServiceOAuthCompletionResult> => {
    // App Check verification
    if (!context.app) {
      throw new functions.https.HttpsError('failed-precondition', 'App Check verification failed.');
    }

    // Auth verification
    if (!context.auth) {
      throw new functions.https.HttpsError('unauthenticated', 'User must be authenticated.');
    }

    const userID = context.auth.uid;

    // Enforce Pro Access
    if (!(await hasServiceOAuthConnectAccess(userID, SERVICE_NAME))) {
      logger.warn(`Blocking COROS Token Set for non-pro user ${userID}`);
      throw new functions.https.HttpsError('permission-denied', PRO_REQUIRED_MESSAGE);
    }

    const { state, code, redirectUri, handoffId } = data;

    if (handoffId !== undefined && !isAndroidProviderTicket(handoffId)) {
      throw new functions.https.HttpsError('invalid-argument', 'Invalid Android handoff.');
    }

    if (!handoffId && (!state || !code || !redirectUri)) {
      logger.error('Missing state or code or redirectUri');
      throw new functions.https.HttpsError('invalid-argument', 'Missing state, code, or redirectUri');
    }

    if (!handoffId && !await validateOAuth2State(userID, SERVICE_NAME, state)) {
      throw new functions.https.HttpsError('permission-denied', 'Invalid OAuth state');
    }

    try {
      return handoffId
        ? await finishAndroidProviderReturn(userID, SERVICE_NAME, handoffId)
        : await getAndSetServiceOAuth2AccessTokenForUser(userID, SERVICE_NAME, redirectUri, code, state);
    } catch (e: any) {
      const status = e.statusCode || (e.output && e.output.statusCode) || 500;
      logger.error('COROS authorization code flow failed.', {
        serviceName: SERVICE_NAME,
        providerStatus: status,
      });

      if (isOAuthFlowContextMismatchError(e)) {
        throw new functions.https.HttpsError('permission-denied', 'Invalid OAuth state');
      }

      if (status === 403) {
        throw new functions.https.HttpsError('permission-denied', 'COROS rejected the authorization request');
      }

      if (status === 502) {
        throw new functions.https.HttpsError('unavailable', 'COROS service is temporarily unavailable');
      }

      throw new functions.https.HttpsError('internal', 'Authorization code flow error');
    }
  });


interface DeauthorizeResponse {
  result: string;
}

/**
 * Deauthorizes a COROS account
 */
export const deauthorizeCOROSAPI = functions
  .runWith({
    memory: '512MB',
    timeoutSeconds: 120,
    secrets: FUNCTION_SECRET_BINDINGS.deauthorizeCOROSAPI,
  })
  .region(FUNCTIONS_MANIFEST.deauthorizeCOROSAPI.region)
  .https.onCall(async (_data: unknown, context): Promise<DeauthorizeResponse> => {
    // App Check verification
    if (!context.app) {
      throw new functions.https.HttpsError('failed-precondition', 'App Check verification failed.');
    }

    // Auth verification
    if (!context.auth) {
      throw new functions.https.HttpsError('unauthenticated', 'User must be authenticated.');
    }

    const userID = context.auth.uid;

    try {
      await disconnectServiceForUser(userID, SERVICE_NAME);
    } catch (e: unknown) {
      if (isServiceDisconnectInProgressError(e)) {
        logger.warn(`COROS disconnect is waiting for another connection operation for user ${userID}.`);
        throw new functions.https.HttpsError('unavailable', e.message, e.details);
      }

      logger.error(e);
      throw new functions.https.HttpsError('internal', 'Deauthorization Error');
    }

    return { result: 'Deauthorized' };
  });
