import { onCall, HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import * as logger from 'firebase-functions/logger';
import { ServiceNames } from '@sports-alliance/sports-lib';

import { FUNCTIONS_MANIFEST } from '../../../shared/functions-manifest';
import {
  SEND_ROUTES_TO_SERVICE_MAX_ROUTE_IDS,
  SendRouteToServiceItemResult,
  SendRoutesToServiceRequest,
  SendRoutesToServiceResponse,
} from '../../../shared/saved-route-send';
import { ALLOWED_CORS_ORIGINS, enforceAppCheck, hasProAccess, PRO_REQUIRED_MESSAGE } from '../utils';
import { ROUTE_PROCESSING_HTTPS_RUNTIME_OPTIONS } from '../shared/route-processing-config';
import { isProviderOperationError, toProviderOperationLogDetails } from '../shared/provider-operation-error';
import {
  assertRouteSendUserActive,
  buildRouteSendFailureResult,
  buildSendRoutesResponse,
  buildTerminalRouteSendResults,
  buildUnattemptedRouteSendResultsAfterDeliveryMetadataFailure,
  getRouteSendAdapter,
  isAccountDeletionSkipError,
  isDeliveryMetadataPersistenceError,
  isDestinationAuthRequiredError,
  isDestinationPermissionRequiredError,
  isUserDeletionGuardReadError,
  persistRouteDeliveryMetadataAfterSend,
  prepareSavedRouteForSending,
  sendPreparedRouteToDestination,
} from './route-send-core';
import { FUNCTION_SECRET_BINDINGS } from '../secrets';
import { withSavedRouteDeliveryLock } from './saved-route-delivery-lock';
import { getRouteDeliverySyncRouteId } from '../../../shared/route-delivery-sync-routes';
import { buildRouteDeliverySourceRevisionKeyForRouteSource } from '../route-delivery-sync/revision';

export async function handleSendRoutesToService(request: CallableRequest, withLock = withSavedRouteDeliveryLock): Promise<SendRoutesToServiceResponse> {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'The function must be called while authenticated.');
  }

  enforceAppCheck(request);

  const userID = request.auth.uid;
  // SAFETY: normalizeSendRoutesRequest validates destination, IDs and request options.
  const payload = normalizeSendRoutesRequest(request.data as Partial<SendRoutesToServiceRequest> | undefined);
  const adapter = getRouteSendAdapter(payload.destinationServiceName);

  if (!adapter) {
    throw new HttpsError('failed-precondition', `Sending saved routes to ${payload.destinationServiceName} is not supported yet.`);
  }

  if (!(await hasProAccess(userID))) {
    logger.warn(`Blocking saved route send for non-pro user ${userID}`);
    throw new HttpsError('permission-denied', PRO_REQUIRED_MESSAGE);
  }

  try {
    await assertRouteSendUserActive(userID, 'before_destination_context');
    const results: SendRouteToServiceItemResult[] = [];
    let context: unknown;

    try {
      context = await adapter.createContext(userID);
    } catch (error) {
      logInBandProviderFailure({
        userID,
        destinationServiceName: adapter.destinationServiceName,
        affectedRouteCount: payload.routeIds.length,
        error,
      });

      return buildSendRoutesResponse(
        adapter.destinationServiceName,
        buildTerminalRouteSendResults(payload.routeIds, adapter.destinationServiceName, error),
      );
    }

    for (let index = 0; index < payload.routeIds.length; index++) {
      const routeId = payload.routeIds[index];

      try {
        await withLock({ userID, routeID: routeId, destination: adapter.destinationServiceName }, async () => {
          await assertRouteSendUserActive(userID, 'before_route_prepare');
          const preparedRoute = await prepareSavedRouteForSending(userID, routeId);
          await assertRouteSendUserActive(userID, 'before_provider_upload');

          let acceptancePersistedDuringSend = false;
          const source = preparedRoute.routeDocument.sourceSummary;

          const routeSyncRouteId = source?.sourceServiceName === ServiceNames.SuuntoApp
            ? getRouteDeliverySyncRouteId(ServiceNames.SuuntoApp, adapter.destinationServiceName) : null;

          const sourceRevisionKey = routeSyncRouteId ? buildRouteDeliverySourceRevisionKeyForRouteSource({
            sourceServiceName: ServiceNames.SuuntoApp,
            sourceSummary: source,
            routeImportedAt: preparedRoute.routeDocument.importedAt,
            fallbackRouteID: routeId,
            qsDeliveryRevision: preparedRoute.routeDocument.qsDeliveryRevision,
          }) : null;

          const persistAcceptedDelivery = async (acceptedResult: {
            providerRouteId?: string;
            deliveries?: Array<{
              providerUserId?: string | null;
              providerRouteId?: string | null;
            }>;
          }) => {
            await persistRouteDeliveryMetadataAfterSend({
              userID,
              routeID: routeId,
              destinationServiceName: adapter.destinationServiceName,
              providerRouteId: acceptedResult.providerRouteId,
              deliveries: acceptedResult.deliveries,
              routeSyncRouteId,
              sourceRevisionKey,
              requirePersistence: true,
            });
            acceptancePersistedDuringSend = true;
          };

          const providerResult = await sendPreparedRouteToDestination(
            userID,
            preparedRoute,
            adapter,
            context,
            persistAcceptedDelivery,
            { skipPreviouslyAcceptedDestinationAccounts: payload.forceCopy !== true },
          );

          if (!providerResult.alreadyAccepted && !acceptancePersistedDuringSend) {
            await persistAcceptedDelivery(providerResult);
          }

          results.push({
            routeId,
            destinationServiceName: adapter.destinationServiceName,
            status: 'success',
            providerRouteId: providerResult.providerRouteId,
          });
        });
      } catch (error) {
        logInBandProviderFailure({
          userID,
          destinationServiceName: adapter.destinationServiceName,
          routeId,
          affectedRouteCount: isDestinationAuthRequiredError(error) || isDestinationPermissionRequiredError(error)
            ? payload.routeIds.length - index
            : 1,
          error,
        });

        if (isAccountDeletionSkipError(error) || isUserDeletionGuardReadError(error)) {
          results.push(...buildTerminalRouteSendResults(
            payload.routeIds.slice(index),
            adapter.destinationServiceName,
            error,
          ));
          break;
        }

        if (isDestinationAuthRequiredError(error)) {
          results.push(...buildTerminalRouteSendResults(
            payload.routeIds.slice(index),
            adapter.destinationServiceName,
            error,
          ));
          break;
        }

        if (isDestinationPermissionRequiredError(error)) {
          results.push(...buildTerminalRouteSendResults(
            payload.routeIds.slice(index),
            adapter.destinationServiceName,
            error,
          ));
          break;
        }

        if (isDeliveryMetadataPersistenceError(error)) {
          results.push(buildRouteSendFailureResult(routeId, adapter.destinationServiceName, error));
          results.push(...buildUnattemptedRouteSendResultsAfterDeliveryMetadataFailure(
            payload.routeIds.slice(index + 1),
            adapter.destinationServiceName,
          ));
          break;
        }

        results.push(buildRouteSendFailureResult(routeId, adapter.destinationServiceName, error));
      }
    }

    return buildSendRoutesResponse(adapter.destinationServiceName, results);
  } catch (error) {
    if (error instanceof HttpsError) {
      throw error;
    }

    if (isUserDeletionGuardReadError(error)) {
      logger.error('[sendRoutesToService] Could not verify account deletion state', {
        userID,
        destinationServiceName: payload.destinationServiceName,
        error,
      });
      throw new HttpsError('unavailable', 'Could not verify account state. Please retry.');
    }

    if (isAccountDeletionSkipError(error)) {
      throw new HttpsError('failed-precondition', 'Account is being deleted or no longer exists.');
    }

    logger.error('[sendRoutesToService] Failed to send saved routes', {
      userID,
      destinationServiceName: payload.destinationServiceName,
      routeCount: payload.routeIds.length,
      error,
    });
    throw new HttpsError('internal', 'Could not send routes to the selected service.');
  }
}

export const sendRoutesToService = onCall({
  region: FUNCTIONS_MANIFEST.sendRoutesToService.region,
  secrets: FUNCTION_SECRET_BINDINGS.sendRoutesToService,
  ...ROUTE_PROCESSING_HTTPS_RUNTIME_OPTIONS,
  cors: ALLOWED_CORS_ORIGINS,
}, request => handleSendRoutesToService(request));

function logInBandProviderFailure(params: {
  userID: string;
  destinationServiceName: ServiceNames;
  routeId?: string;
  affectedRouteCount: number;
  error: unknown;
}): void {
  if (!isProviderOperationError(params.error)) {
    return;
  }

  const error = params.error;
  logger.warn('[sendRoutesToService] Destination provider failure returned in-band.', {
    userID: params.userID,
    destinationServiceName: params.destinationServiceName,
    routeId: params.routeId,
    affectedRouteCount: params.affectedRouteCount,
    ...toProviderOperationLogDetails(error),
    outcome: 'returned_in_band',
  });
}

function normalizeSendRoutesRequest(payload: Partial<SendRoutesToServiceRequest> | undefined): SendRoutesToServiceRequest {
  const destinationServiceName = payload?.destinationServiceName;

  if (!destinationServiceName) {
    throw new HttpsError('invalid-argument', 'destinationServiceName is required.');
  }

  const routeIds = Array.from(new Set(
    (Array.isArray(payload?.routeIds) ? payload.routeIds : [])
      .map(routeId => `${routeId || ''}`.trim())
      .filter(Boolean),
  ));

  if (routeIds.length === 0) {
    throw new HttpsError('invalid-argument', 'At least one routeId is required.');
  }

  if (routeIds.length > SEND_ROUTES_TO_SERVICE_MAX_ROUTE_IDS) {
    throw new HttpsError('invalid-argument', `Send at most ${SEND_ROUTES_TO_SERVICE_MAX_ROUTE_IDS} routes at a time.`);
  }

  if (payload?.forceCopy !== undefined && typeof payload.forceCopy !== 'boolean') {
    throw new HttpsError('invalid-argument', 'forceCopy must be a boolean when provided.');
  }

  return {
    destinationServiceName,
    routeIds,
    forceCopy: payload?.forceCopy === true,
  };
}
