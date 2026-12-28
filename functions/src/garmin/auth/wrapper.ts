import * as functions from 'firebase-functions/v1';
import * as logger from 'firebase-functions/logger';
import {
  PRO_REQUIRED_MESSAGE
} from '../../utils';
import {
  getServiceOAuth2CodeRedirectAndSaveStateToUser,
  getAndSetServiceOAuth2AccessTokenForUser,
  finishAndroidProviderReturn,
  disconnectServiceForUser,
  isOAuthFlowContextMismatchError,
  isServiceDisconnectInProgressError,
  validateOAuth2State,
} from '../../OAuth2';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { isAndroidProviderTicket } from '../../../../shared/android-provider-return';
import { FUNCTIONS_MANIFEST } from '../../../../shared/functions-manifest';
import * as admin from 'firebase-admin';
import {
  cleanupServiceTokenById,
  SERVICE_AUTH_CLEANUP_REASONS,
} from '../../service-auth-lifecycle';
import { hasServiceOAuthConnectAccess } from '../../service-oauth-access';
import { FUNCTION_SECRET_BINDINGS } from '../../secrets';
import { authenticateGarminWebhook } from '../webhook-auth';
import type { ServiceOAuthCompletionResult } from '../../../../shared/service-connection';
import type { ConnectionHistoryRangePreset } from '../../../../shared/connection-history';

const SERVICE_NAME = ServiceNames.GarminAPI;

// Define Interfaces for Type Safety
interface GetAuthRedirectURIRequest {
  androidReturn?: boolean;
  importRecentHistory?: boolean;
  importHistoryRange?: ConnectionHistoryRangePreset;
  redirectUri: string;
}

interface SetAccessTokenRequest {
  handoffId?: string;
  code: string;
  state: string;
  redirectUri: string;
}

export const getGarminAPIAuthRequestTokenRedirectURI = functions
  .runWith({ memory: '512MB', secrets: FUNCTION_SECRET_BINDINGS.getGarminAPIAuthRequestTokenRedirectURI })
  .region(FUNCTIONS_MANIFEST.getGarminAPIAuthRequestTokenRedirectURI.region)
  .https.onCall(async (data: GetAuthRedirectURIRequest, context) => {
  // 1. App Check Verification
  if (context.app == undefined) {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'The function must be called from an App Check verified app.'
    );
  }

  // 2. Auth Verification
  if (!context.auth) {
    throw new functions.https.HttpsError(
      'unauthenticated',
      'The function must be called while authenticated.'
    );
  }

  const userID = context.auth.uid;

  // 3. Enforce Pro Access
  if (!(await hasServiceOAuthConnectAccess(userID, SERVICE_NAME))) {
    logger.warn(`Blocking Garmin Auth for non-pro user ${userID}`);
    throw new functions.https.HttpsError(
      'permission-denied',
      PRO_REQUIRED_MESSAGE
    );
  }

  const redirectURI = data.redirectUri;

  if (!redirectURI) {
    throw new functions.https.HttpsError('invalid-argument', 'Missing redirect_uri');
  }

  try {
    const url = await getServiceOAuth2CodeRedirectAndSaveStateToUser(
      userID,
      SERVICE_NAME,
      redirectURI,
      data.importRecentHistory,
      data.importHistoryRange,
      ...(data.androidReturn === true ? [false, true] as const : [] as const),
    );

    return {
      redirect_uri: url,
    };
  } catch (e: any) {
    if (isServiceDisconnectInProgressError(e)) {
      logger.info('[GarminAuth] OAuth start is waiting for an in-progress disconnect.', {
        serviceName: SERVICE_NAME,
        blocker: e.details.blocker,
      });
      throw new functions.https.HttpsError('unavailable', e.message, e.details);
    }

    logger.error('Error getting Garmin redirect URI:', e);
    const status = e.statusCode || 500;

    if (status === 502) {
      throw new functions.https.HttpsError('unavailable', 'Garmin service is temporarily unavailable');
    }

    throw new functions.https.HttpsError('internal', 'Internal Server Error');
  }
});

export const requestAndSetGarminAPIAccessToken = functions
  .runWith({ memory: '512MB', secrets: FUNCTION_SECRET_BINDINGS.requestAndSetGarminAPIAccessToken })
  .region(FUNCTIONS_MANIFEST.requestAndSetGarminAPIAccessToken.region)
  .https.onCall(async (data: SetAccessTokenRequest, context): Promise<ServiceOAuthCompletionResult> => {
  // 1. App Check Verification
  if (context.app == undefined) {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'The function must be called from an App Check verified app.'
    );
  }

  // 2. Auth Verification
  if (!context.auth) {
    throw new functions.https.HttpsError(
      'unauthenticated',
      'The function must be called while authenticated.'
    );
  }

  const userID = context.auth.uid;

  // 3. Enforce Pro Access
  if (!(await hasServiceOAuthConnectAccess(userID, SERVICE_NAME))) {
    logger.warn(`Blocking Garmin Token Set for non-pro user ${userID}`);
    throw new functions.https.HttpsError('permission-denied', PRO_REQUIRED_MESSAGE);
  }

  const { state, code, redirectUri, handoffId } = data;

  if (handoffId !== undefined && !isAndroidProviderTicket(handoffId)) {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid Android handoff.');
  }

  if (!handoffId && (!code || !state || !redirectUri)) {
    logger.error('Missing code, state, or redirectUri');
    throw new functions.https.HttpsError('invalid-argument', 'Missing code, state, or redirectUri');
  }

  if (!handoffId && !await validateOAuth2State(userID, SERVICE_NAME, state)) {
    logger.warn('Rejected Garmin OAuth callback because state validation failed.', {
      serviceName: SERVICE_NAME,
    });
    throw new functions.https.HttpsError('permission-denied', 'Invalid state');
  }

  try {
    return handoffId
      ? await finishAndroidProviderReturn(userID, SERVICE_NAME, handoffId)
      : await getAndSetServiceOAuth2AccessTokenForUser(userID, SERVICE_NAME, redirectUri, code, state);
  } catch (e: any) {
    const status = e.statusCode || 500;
    logger.error('Garmin authorization code flow failed.', {
      serviceName: SERVICE_NAME,
      providerStatus: status,
    });

    if (isOAuthFlowContextMismatchError(e)) {
      throw new functions.https.HttpsError('permission-denied', 'Invalid OAuth state');
    }

    if (status === 403) {
      throw new functions.https.HttpsError('permission-denied', 'Garmin rejected the authorization request');
    }

    if (status === 502) {
      throw new functions.https.HttpsError('unavailable', 'Garmin service is temporarily unavailable');
    }

    throw new functions.https.HttpsError('internal', 'Could not get access token for user');
  }
});


export const deauthorizeGarminAPI = functions
  .runWith({
    memory: '512MB',
    timeoutSeconds: 120,
    secrets: FUNCTION_SECRET_BINDINGS.deauthorizeGarminAPI,
  })
  .region(FUNCTIONS_MANIFEST.deauthorizeGarminAPI.region)
  .https.onCall(async (data: any, context) => {
  // 1. App Check Verification
  if (context.app == undefined) {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'The function must be called from an App Check verified app.'
    );
  }

  // 2. Auth Verification
  if (!context.auth) {
    throw new functions.https.HttpsError(
      'unauthenticated',
      'The function must be called while authenticated.'
    );
  }

  const userID = context.auth.uid;

  try {
    await disconnectServiceForUser(userID, SERVICE_NAME);

    return { success: true };
  } catch (e: unknown) {
    if (isServiceDisconnectInProgressError(e)) {
      logger.warn(`Garmin disconnect is waiting for another connection operation for user ${userID}.`);
      throw new functions.https.HttpsError('unavailable', e.message, e.details);
    }

    logger.error('Error deauthorizing Garmin:', e);
    throw new functions.https.HttpsError('internal', 'Bad request or internal error');
  }
});

// Webhook for Garmin Deregistration
export const receiveGarminAPIDeregistration = functions
  .runWith({ memory: '512MB', secrets: FUNCTION_SECRET_BINDINGS.deauthorizeGarminAPIUsers })
  .region(FUNCTIONS_MANIFEST.receiveGarminAPIDeregistration.region)
  .https.onRequest(async (req, res) => {
  if (!authenticateGarminWebhook(req, res, 'deauthorizeGarminAPIUsers')) return;

  // Validate payload (Garmin sends { deregistrations: [{ userId: '...' }] })
  if (!req.body.deregistrations || !Array.isArray(req.body.deregistrations)) {
    logger.warn('Invalid deregistration payload', req.body);
    res.status(200).send();

    return;
  }

  const deregistrations = req.body.deregistrations;
  logger.info(`Received ${deregistrations.length} deregistrations from Garmin`);

  let successCount = 0;
  let failCount = 0;
  let skippedCount = 0;

  for (const deregistration of deregistrations) {
    const garminUserId = deregistration.userId;

    if (!garminUserId) {
      skippedCount++;
      continue;
    }

    try {
      // Find the Firebase User(s) holding this Garmin connection
      const tokenQuerySnapshot = await admin.firestore()
        .collectionGroup('tokens')
        .where('userID', '==', garminUserId)
        .where('serviceName', '==', ServiceNames.GarminAPI)
        .get();

      if (tokenQuerySnapshot.empty) {
        logger.info(`No active tokens found for Garmin User ID ${garminUserId}. Skipping.`);
        skippedCount++;
        continue;
      }

      for (const tokenDoc of tokenQuerySnapshot.docs) {
        const firebaseUserID = tokenDoc.ref.parent.parent?.id;

        if (firebaseUserID) {
          logger.info(`Processing deregistration for Firebase User ${firebaseUserID} (Garmin ID: ${garminUserId})`);

          try {
            await cleanupServiceTokenById(
              firebaseUserID,
              ServiceNames.GarminAPI,
              tokenDoc.id,
              SERVICE_AUTH_CLEANUP_REASONS.PartnerDisconnect,
            );
            successCount++;
          } catch (e) {
            logger.error(`Failed to process deregistration for Firebase User ${firebaseUserID} (Garmin ID: ${garminUserId})`, e);
            failCount++;
          }
        } else {
          logger.warn(`Could not determine Firebase User ID for Garmin ID ${garminUserId} from document ${tokenDoc.id}`);
          failCount++;
        }
      }
    } catch (e: any) {
      logger.error(`Error processing deregistration for Garmin User ID ${garminUserId}`, e);
      failCount++;
    }
  }

  logger.info(`Garmin deregistration batch complete. Summary: ${successCount} processed, ${failCount} failed, ${skippedCount} skipped/not found.`);

  res.status(200).send();
});

// Webhook for Garmin User Permission Changes
// Per Section 2.6.3: Users can opt out of data sharing by turning off certain permissions.
// This webhook notifies us if those permissions change post-connection.
export const receiveGarminAPIUserPermissions = functions
  .runWith({ secrets: FUNCTION_SECRET_BINDINGS.receiveGarminAPIUserPermissions })
  .region(FUNCTIONS_MANIFEST.receiveGarminAPIUserPermissions.region).https.onRequest(async (req, res) => {
  if (!authenticateGarminWebhook(req, res, 'receiveGarminAPIUserPermissions')) return;

  // Validate payload (Garmin sends { userPermissionsChange: [{ userId: '...', permissions: [...], ... }] })
  if (!req.body.userPermissionsChange || !Array.isArray(req.body.userPermissionsChange)) {
    logger.warn('Invalid user permissions payload', req.body);
    res.status(200).send();

    return;
  }

  const permissionChanges = req.body.userPermissionsChange;
  logger.info(`Received ${permissionChanges.length} permission changes from Garmin`);

  for (const change of permissionChanges) {
    const garminUserId = change.userId;
    const permissions = change.permissions;
    const changeTimeInSeconds = change.changeTimeInSeconds;

    if (!garminUserId) continue;

    // Log the permission change for monitoring
    // If permissions array is empty, user has revoked all data sharing (but token still valid)
    logger.info(`Garmin User ${garminUserId} permission change at ${changeTimeInSeconds}: ${JSON.stringify(permissions)}`);

    try {
      // Find the Firebase User(s) holding this Garmin connection
      const tokenQuerySnapshot = await admin.firestore()
        .collectionGroup('tokens')
        .where('userID', '==', garminUserId)
        .where('serviceName', '==', ServiceNames.GarminAPI)
        .get();

      if (tokenQuerySnapshot.empty) {
        logger.warn(`No active session found for Garmin User ID ${garminUserId} to update permissions`);
        continue;
      }

      const batch = admin.firestore().batch();
      let updateCount = 0;

      for (const tokenDoc of tokenQuerySnapshot.docs) {
        batch.update(tokenDoc.ref, {
          permissions: permissions,
          permissionsLastChangedAt: changeTimeInSeconds,
        });
        updateCount++;
      }

      if (updateCount > 0) {
        await batch.commit();
        logger.info(`Updated permissions for ${updateCount} tokens for Garmin User ${garminUserId}`);
      }
    } catch (e: any) {
      logger.error(`Error processing permission change for ${garminUserId}`, e);
    }
  }

  res.status(200).send();
});

// Alias for backwards compatibility if needed, or just remove the old export name
export const deauthorizeGarminAPIUsers = receiveGarminAPIDeregistration;
