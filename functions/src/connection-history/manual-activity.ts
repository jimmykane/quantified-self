import type { HistoryNotificationRequest } from '../../../shared/history-import-notifications';
import { historyPushConfiguration, validateHistoryNotificationConsent } from '../web-push/history-consent';
import { randomUUID } from 'node:crypto';
import * as admin from 'firebase-admin';
import { HttpsError } from 'firebase-functions/v2/https';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { activityHistoryNextAllowedAt } from '../../../shared/history-import.constants';
import { isServiceUnavailableForSyncConnection } from '../../../shared/service-connection';
import { SUUNTOAPP_ACCESS_TOKENS_COLLECTION_NAME } from '../suunto/constants';
import { doesSuuntoHealthWebhookBindingMatch, getSuuntoHealthWebhookAccountBindingRef, parseSuuntoHealthWebhookAccountBinding } from '../suunto/health-webhook-binding';
import { COROSAPI_ACCESS_TOKENS_COLLECTION_NAME } from '../coros/constants';
import { WAHOO_API_ACCESS_TOKENS_COLLECTION_NAME } from '../wahoo/constants';
import { GARMIN_API_TOKENS_COLLECTION_NAME } from '../garmin/constants';
import { getUserDeletionGuardStateInTransaction } from '../shared/user-deletion-guard';
import { assertHistoryConnectionCurrent, assertHistoryReservation, HistoryLifecycleChangedError } from './execution';
import { CONNECTION_HISTORY_COLLECTION, createHistoryRun, historyProjection } from './model';

import { GOOGLE_HEALTH_TOKENS } from '../google-health/constants';

type ManualHistoryService = ServiceNames.GoogleHealthAPI | ServiceNames.GarminAPI | ServiceNames.SuuntoApp | ServiceNames.COROSAPI | ServiceNames.WahooAPI;

const TOKEN_COLLECTIONS: Record<ManualHistoryService, string> = {
  [ServiceNames.GarminAPI]: GARMIN_API_TOKENS_COLLECTION_NAME,
  [ServiceNames.SuuntoApp]: SUUNTOAPP_ACCESS_TOKENS_COLLECTION_NAME,
  [ServiceNames.COROSAPI]: COROSAPI_ACCESS_TOKENS_COLLECTION_NAME,
  [ServiceNames.GoogleHealthAPI]: GOOGLE_HEALTH_TOKENS,
  [ServiceNames.WahooAPI]: WAHOO_API_ACCESS_TOKENS_COLLECTION_NAME,
};

const PROVIDER_ID_FIELDS: Record<ManualHistoryService, string> = {
  [ServiceNames.GarminAPI]: 'userID',
  [ServiceNames.SuuntoApp]: 'userName',
  [ServiceNames.COROSAPI]: 'openId',
  [ServiceNames.WahooAPI]: 'wahooUserID',
  [ServiceNames.GoogleHealthAPI]: 'googleHealthAccountKey',
};

/** Admission only: provider work is owned by the existing durable coordinator.
 * Older connections can recover a missing account ID from one verified current token.
 */
export async function startManualActivityHistory(
  userID: string, serviceName: ManualHistoryService, startDate: Date, endDate: Date, notification?: HistoryNotificationRequest,
) {
  const startMs = startDate.getTime(), endMs = endDate.getTime();

  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs > endMs) {
    throw new HttpsError('invalid-argument', 'Invalid history date range.');
  }

  const pushConfig = notification ? await historyPushConfiguration() : undefined;

  if (notification && !pushConfig?.enabled) throw new HttpsError('failed-precondition', 'Import notifications are unavailable. Import without a notification or try again later.');
  const db = admin.firestore();
  const metaRef = db.doc(`users/${userID}/meta/${serviceName}`);
  const rootRef = db.collection(TOKEN_COLLECTIONS[serviceName]).doc(userID);
  const runId = randomUUID();
  // A Firestore retry must not silently migrate this request onto a replacement connection.
  let admittedIdentity: string | undefined;

  return db.runTransaction(async tx => {
    const deletion = await getUserDeletionGuardStateInTransaction(db, tx, userID);

    if (deletion.shouldSkip) throw new HttpsError('failed-precondition', 'Account is being deleted or no longer exists.');
    const [metaSnapshot, rootSnapshot] = await Promise.all([tx.get(metaRef), tx.get(rootRef)]);
    const meta = metaSnapshot.data(), root = rootSnapshot.data();

    if (!rootSnapshot.exists || isServiceUnavailableForSyncConnection(meta)
      || root?.disconnectOperationGeneration || root?.disconnectGeneration) {
      throw new HttpsError('failed-precondition', 'Reconnect before importing history.');
    }

    const nowMs = Date.now();

    // One visible coordinator per connection, including a pending automatic
    // run whose activity reservation has not been claimed yet.
    if (meta?.connectionHistoryImport?.active) {
      throw new HttpsError('already-exists', 'A history import is already running. Please wait for it to finish.');
    }

    assertHistoryReservation(meta);

    if (Number(meta?.historyImportLeaseExpiresAt) > nowMs) {
      throw new HttpsError('already-exists', 'Another history import is running.');
    }

    const nextAllowed = activityHistoryNextAllowedAt(Number(meta?.didLastHistoryImport), Number(meta?.processedActivitiesFromLastHistoryImportCount), serviceName === ServiceNames.GarminAPI);

    if (nextAllowed > nowMs) {
      throw new HttpsError('permission-denied', `History import is not allowed until ${new Date(nextAllowed).toISOString()}`);
    }

    const rootGeneration = root?.activeOAuthCredentialGeneration;
    let credentialGeneration = rootGeneration;
    const connectionGeneration = meta?.connectionStateGeneration;
    let providerUserId = serviceName === ServiceNames.GoogleHealthAPI ? undefined : meta?.providerUserId;

    if (typeof credentialGeneration !== 'string' || typeof connectionGeneration !== 'string'
      || !credentialGeneration.trim() || !connectionGeneration.trim()) {
      throw new HttpsError('failed-precondition', 'Reconnect before importing history.');
    }

    const missingProviderId = providerUserId === undefined || providerUserId === null || providerUserId === '';

    if (missingProviderId) {
      const identityField = PROVIDER_ID_FIELDS[serviceName];

      let candidates = await tx.get(rootRef.collection('tokens')
        .where('tokenCredentialGeneration', '==', credentialGeneration).select(identityField).limit(2));

      // Completed Suunto migration preserved independent root/account generations.
      // Without a pinned account, accept only one retained candidate, verified below.
      if (candidates.empty && serviceName === ServiceNames.SuuntoApp) {
        candidates = await tx.get(rootRef.collection('tokens').select(identityField).limit(2));
      }

      if (candidates.size !== 1 || candidates.docs[0].data()[identityField] !== candidates.docs[0].id) {
        throw new HttpsError('failed-precondition', 'Reconnect before importing history.');
      }

      providerUserId = candidates.docs[0].id;
    }

    if (typeof providerUserId !== 'string' || providerUserId.includes('/') || !providerUserId.trim()) {
      throw new HttpsError('failed-precondition', 'Reconnect before importing history.');
    }

    const tokenRef = rootRef.collection('tokens').doc(providerUserId);

    if (serviceName === ServiceNames.SuuntoApp) {
      const token = (await tx.get(tokenRef)).data();
      credentialGeneration = token?.tokenCredentialGeneration;

      // Match Suunto's existing lifecycle validation; never normalize an authority snapshot.
      if (token?.userName !== providerUserId
        || [rootGeneration, credentialGeneration, connectionGeneration].some(generation =>
          typeof generation !== 'string' || !generation || generation !== generation.trim() || generation.length > 128)) {
        throw new HttpsError('failed-precondition', 'Reconnect before importing history.');
      }

      if (credentialGeneration !== rootGeneration) {
        const binding = await tx.get(getSuuntoHealthWebhookAccountBindingRef(db, providerUserId, userID));

        if (!doesSuuntoHealthWebhookBindingMatch(parseSuuntoHealthWebhookAccountBinding(binding.data()), userID, providerUserId, credentialGeneration)) {
          throw new HttpsError('failed-precondition', 'Reconnect before importing history.');
        }
      }
    }

    const identity = JSON.stringify([rootGeneration, credentialGeneration, connectionGeneration, providerUserId]);

    if (admittedIdentity !== undefined && admittedIdentity !== identity) {
      throw new HttpsError('failed-precondition', 'Connection changed. Please retry the history request.');
    }

    admittedIdentity = identity;

    const run = createHistoryRun(userID, serviceName, {
      requested: true, rangePreset: '30_days', runId, providerUserId, credentialGeneration,
      rootPath: rootRef.path, tokenPath: tokenRef.path,
    }, connectionGeneration, nowMs);

    if (credentialGeneration !== rootGeneration) run.rootOAuthCredentialGeneration = rootGeneration;
    run.rangePreset = 'custom'; run.startMs = startMs; run.endMs = endMs;
    run.steps = run.steps.filter(step => step.id === 'activities').map(step => ({ ...step, nextStartMs: startMs }));

    // Re-check the exact token and lifecycle in the same admission transaction.
    try { await assertHistoryConnectionCurrent(run, tx); }
    catch (error) {
      if (error instanceof HistoryLifecycleChangedError) throw new HttpsError('failed-precondition', 'Reconnect before importing history.');
      throw error;
    }

    if (notification) {
      run.notification = await validateHistoryNotificationConsent(db, tx, userID, serviceName, notification, pushConfig!.publicKey);
    }

    const projection = historyProjection(run);
    tx.create(db.collection(CONNECTION_HISTORY_COLLECTION).doc(run.id), run);
    const identityPatch = missingProviderId && serviceName !== ServiceNames.GoogleHealthAPI ? { providerUserId } : {};

    tx.set(metaRef, {
      ...identityPatch,
      connectionHistoryImport: projection, connectionHistoryReservation: run.id,
      connectionHistoryReservationExpiresAt: nowMs + 7 * 86400000,
    }, { merge: true });

    return projection;
  });
}
