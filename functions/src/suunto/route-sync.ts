'use strict';

import type { CallableHandlerInput } from '../shared/callable-policy';
import type { SignedWebhookRequest, WebhookHeaderSource, WebhookStatusResponse } from '../shared/webhook-http.types';
import * as functions from 'firebase-functions/v1';
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import * as logger from 'firebase-functions/logger';
import * as admin from 'firebase-admin';
import { FieldValue } from 'firebase-admin/firestore';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { createHash } from 'node:crypto';

import { verifySuuntoWebhookSignature } from './webhook-signature';
import { isProviderQueueSkippedWithoutRetryError } from '../queue/provider-queue-errors';
import { buildRouteSyncQueueItemId, enqueueRouteSyncQueueItem } from '../routes/route-sync-queue';
import { UserDeletionGuardReadError } from '../shared/user-deletion-guard';
import { FUNCTIONS_REGION, FUNCTIONS_MANIFEST } from '../../../shared/functions-manifest';
import { SuuntoRouteImportStateEntry } from '../../../shared/suunto-route-import-state';
import { ALLOWED_CORS_ORIGINS, enforceAppCheck, hasProAccess, PRO_REQUIRED_MESSAGE } from '../utils';
import {
  createSuuntoRouteUploadContext,
  listSuuntoRoutes,
} from './routes';
import { FUNCTION_SECRET_BINDINGS } from '../secrets';
import { resolveActiveSuuntoWebhookUserIDs } from './health-webhook-binding-lifecycle';
import { SUUNTO_HEALTH_MAX_PROVIDER_ACCOUNT_ID_LENGTH } from './health';

type ExternalRecord = Record<string, unknown>;

interface SuuntoRouteCatchUpResponse {
  queuedCount: number;
  skippedCount: number;
  failureCount: number;
  failedProviderCount: number;
  totalCount: number;
}

interface SuuntoRouteImportProviderState extends Omit<SuuntoRouteImportStateEntry, 'didLastRouteImport' | 'updatedAt'> {
  queuedCount: number;
  skippedCount: number;
  failureCount: number;
  totalCount: number;
}

function asRecord(value: unknown): ExternalRecord {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as ExternalRecord
    : {};
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function logRouteQueueResult(notificationId: string, queueItemId: string, outcome: string): void {
  // Diagnostics must not turn a durable enqueue into an HTTP retry.
  try { logger.info('[SuuntoRouteWebhook] Queue result', { notificationId, queueItemId, outcome }); } catch { /* best effort */ }
}

function getRequestHeader(req: WebhookHeaderSource, headerName: string): string | null {
  const headerValue = typeof req.get === 'function' ? req.get(headerName) : req.headers[headerName.toLowerCase()];

  if (Array.isArray(headerValue)) {
    return asString(headerValue[0]);
  }

  return asString(headerValue);
}

function getJsonRouteNotification(body: unknown): {
  userName: string | null;
  routeId: string | null;
  routeName: string | null;
  routeCreatedAt: number | null;
  routeModifiedAt: number | null;
} {
  const payload = asRecord(body);
  const route = asRecord(payload.route);

  return {
    userName: asString(payload.username),
    routeId: asString(route.id),
    routeName: asString(route.description),
    routeCreatedAt: asNumber(route.created),
    routeModifiedAt: asNumber(route.modified),
  };
}

async function updateSuuntoRouteImportMeta(
  userID: string,
  summary: SuuntoRouteCatchUpResponse,
  providerStatesBySourceKey: Record<string, SuuntoRouteImportProviderState>,
): Promise<void> {
  const completedAt = Date.now();

  const routeImportStatesByProviderSourceKey = Object.values(providerStatesBySourceKey)
    .sort((left, right) => left.sourceKey.localeCompare(right.sourceKey))
    .map((providerState) => ({
      sourceKey: providerState.sourceKey,
      providerUserId: providerState.providerUserId,
      queuedCount: providerState.queuedCount,
      skippedCount: providerState.skippedCount,
      failureCount: providerState.failureCount,
      totalCount: providerState.totalCount,
      updatedAt: completedAt,
      ...(providerState.failureCount === 0
        ? { didLastRouteImport: completedAt }
        : {}),
    }));

  const completedProviderCount = routeImportStatesByProviderSourceKey
    .filter(providerState => providerState.failureCount === 0)
    .length;

  await admin.firestore().collection('users').doc(userID).collection('meta').doc(ServiceNames.SuuntoApp).set({
    queuedRoutesFromLastRouteImportCount: summary.queuedCount,
    skippedRoutesFromLastRouteImportCount: summary.skippedCount,
    failedRoutesFromLastRouteImportCount: summary.failureCount,
    failedRouteImportProviderCount: summary.failedProviderCount,
    totalRoutesFromLastRouteImportCount: summary.totalCount,
    routeImportStatesByProviderSourceKey,
    routeImportStatesByProviderUserId: FieldValue.delete(),
    ...(summary.failedProviderCount === 0
      && completedProviderCount === routeImportStatesByProviderSourceKey.length
      && completedProviderCount > 0
      ? { didLastRouteImport: completedAt }
      : { didLastRouteImport: FieldValue.delete() }),
  }, { merge: true });
}

export async function handleInsertSuuntoAppRouteToQueue(req: SignedWebhookRequest, res: WebhookStatusResponse): Promise<void> {
  const signature = getRequestHeader(req, 'X-HMAC-SHA256-Signature');

  if (!verifySuuntoWebhookSignature(req.rawBody, signature)) {
    logger.warn('Invalid Suunto route webhook signature');
    res.status(403).send();

    return;
  }

  const { userName, routeId, routeName, routeCreatedAt, routeModifiedAt } = getJsonRouteNotification(req.body);

  if (!userName || !routeId) {
    logger.warn('Suunto route webhook missing username or route.id');
    res.status(200).send();

    return;
  }

  if (userName.length > SUUNTO_HEALTH_MAX_PROVIDER_ACCOUNT_ID_LENGTH) {
    logger.warn('Dropping signed Suunto route webhook with invalid provider account identifier.');
    res.status(200).send();

    return;
  }

  // Stable across redelivery; never log provider identities, route metadata or payloads.
  const notificationId = createHash('sha256')
    .update(JSON.stringify(['suunto-route', userName, routeId, routeModifiedAt]))
    .digest('hex');

  const failedQueueItemIds: string[] = [];
  let phase = 'binding_lookup';

  try {
    const firebaseUserIDs = await resolveActiveSuuntoWebhookUserIDs(
      admin.firestore(),
      userName,
    );

    if (firebaseUserIDs.length === 0) {
      logger.info('Skipping Suunto route webhook without an active bound connection.', { notificationId });
      res.status(200).send();

      return;
    }

    phase = 'enqueue';

    const queueResults = await Promise.allSettled(firebaseUserIDs.map(async firebaseUserID => {
      const queueItemId = await buildRouteSyncQueueItemId(ServiceNames.SuuntoApp, userName, routeId, firebaseUserID);

      try {
        const result = await enqueueRouteSyncQueueItem({
          sourceServiceName: ServiceNames.SuuntoApp,
          providerUserId: userName,
          providerRouteId: routeId,
          providerRouteName: routeName,
          providerRouteCreatedAt: routeCreatedAt,
          providerRouteModifiedAt: routeModifiedAt,
          manual: false,
          firebaseUserID,
        });

        logRouteQueueResult(notificationId, queueItemId, result.reason === 'user_deleted_or_deleting' ? 'skipped'
          : result.enqueued ? 'enqueued' : result.redispatched ? 'redispatched' : 'already_pending');

        return 'queued' as const;
      } catch (error) {
        if (isProviderQueueSkippedWithoutRetryError(error)) {
          logRouteQueueResult(notificationId, queueItemId, 'skipped');

          return 'skipped' as const;
        }

        failedQueueItemIds.push(queueItemId);
        throw error;
      }
    }));

    const failedResult = queueResults.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );

    if (failedResult) throw failedResult.reason;

    const queuedConnectionCount = queueResults.filter(
      result => result.status === 'fulfilled' && result.value === 'queued',
    ).length;

    logger.info('Fanned out signed Suunto route webhook.', {
      notificationId,
      statusCode: 200,
      notificationType: 'ROUTE_UPDATED',
      queuedConnectionCount,
      skippedConnectionCount: queueResults.length - queuedConnectionCount,
    });
    res.status(200).send();
  } catch (error) {
    if (isProviderQueueSkippedWithoutRetryError(error)) {
      logger.warn('Skipping Suunto route webhook because no local token/user is connected or the user is being deleted.', {
        provider: 'Suunto',
        notificationId,
      });
      res.status(200).send();

      return;
    }

    const cause = error instanceof UserDeletionGuardReadError ? error.originalError : error;
    const code = asRecord(cause).code;
    logger.error('[SuuntoRouteWebhook] Notification failed', {
      notificationId,
      phase,
      failedQueueItemIds,
      statusCode: 500,
      // gRPC codes only. Messages, stacks and arbitrary provider codes may contain private data.
      errorCode: typeof code === 'number' && Number.isInteger(code) && code >= 0 && code <= 16 ? code : 'unknown',
    });
    res.status(500).send();
  }
}

export const insertSuuntoAppRouteToQueue = functions.region(FUNCTIONS_REGION).runWith({
  timeoutSeconds: 60,
  memory: '256MB',
  secrets: FUNCTION_SECRET_BINDINGS.insertSuuntoAppRouteToQueue,
}).https.onRequest(handleInsertSuuntoAppRouteToQueue);

export async function handleAddSuuntoAppRoutesToQueue(request: CallableHandlerInput<unknown>): Promise<SuuntoRouteCatchUpResponse> {
  enforceAppCheck(request);

  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'User must be authenticated.');
  }

  const userID = request.auth.uid;

  if (!(await hasProAccess(userID))) {
    logger.warn(`Blocking route catch-up for non-pro user ${userID}`);
    throw new HttpsError('permission-denied', PRO_REQUIRED_MESSAGE);
  }

  const context = await createSuuntoRouteUploadContext(userID);
  const routeListResult = await listSuuntoRoutes(userID, context);

  const summary: SuuntoRouteCatchUpResponse = {
    queuedCount: 0,
    skippedCount: 0,
    failureCount: 0,
    failedProviderCount: routeListResult.failedProviderSourceKeys.length,
    totalCount: routeListResult.routes.length,
  };

  const providerStatesBySourceKey = routeListResult.successfulProviderSourceKeys.reduce<Record<string, SuuntoRouteImportProviderState>>((result, sourceKey) => {
    const tokenRef = context.tokenRefs.find(item => item.sourceKey === sourceKey);

    if (!tokenRef) {
      return result;
    }

    result[sourceKey] = {
      sourceKey,
      providerUserId: tokenRef.providerUserId,
      queuedCount: 0,
      skippedCount: 0,
      failureCount: 0,
      totalCount: 0,
    };

    return result;
  }, {});

  for (const route of routeListResult.routes) {
    const providerSourceKey = route.providerSourceKey
      || context.tokenRefs.find(tokenRef => tokenRef.providerUserId === route.providerUserId)?.sourceKey
      || `${route.providerUserId}:unknown-created`;

    if (!providerStatesBySourceKey[providerSourceKey]) {
      providerStatesBySourceKey[providerSourceKey] = {
        sourceKey: providerSourceKey,
        providerUserId: route.providerUserId,
        queuedCount: 0,
        skippedCount: 0,
        failureCount: 0,
        totalCount: 0,
      };
    }

    providerStatesBySourceKey[providerSourceKey].totalCount++;

    try {
      const result = await enqueueRouteSyncQueueItem({
        sourceServiceName: ServiceNames.SuuntoApp,
        providerUserId: route.providerUserId,
        providerRouteId: route.id,
        providerRouteName: route.description || null,
        providerRouteCreatedAt: route.created ?? null,
        providerRouteModifiedAt: route.modified ?? null,
        manual: true,
        firebaseUserID: userID,
      });

      if (result.enqueued) {
        summary.queuedCount++;
        providerStatesBySourceKey[providerSourceKey].queuedCount++;
      } else {
        summary.skippedCount++;
        providerStatesBySourceKey[providerSourceKey].skippedCount++;
      }
    } catch (error) {
      if (isProviderQueueSkippedWithoutRetryError(error)) {
        summary.skippedCount++;
        providerStatesBySourceKey[providerSourceKey].skippedCount++;
        continue;
      }

      logger.error('[SuuntoRouteSync] Failed to queue route during manual catch-up', {
        userID,
        providerUserId: route.providerUserId,
        routeId: route.id,
        error,
      });
      summary.failureCount++;
      providerStatesBySourceKey[providerSourceKey].failureCount++;
    }
  }

  await updateSuuntoRouteImportMeta(userID, summary, providerStatesBySourceKey);

  return summary;
}

export const addSuuntoAppRoutesToQueue = onCall({
  region: FUNCTIONS_MANIFEST.addSuuntoAppRoutesToQueue.region,
  secrets: FUNCTION_SECRET_BINDINGS.addSuuntoAppRoutesToQueue,
  cors: ALLOWED_CORS_ORIGINS,
  memory: '512MiB',
  maxInstances: 10,
}, handleAddSuuntoAppRoutesToQueue);
