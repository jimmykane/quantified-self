import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import * as admin from 'firebase-admin';
import * as logger from 'firebase-functions/logger';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { isServiceUnavailableForSyncConnection, SERVICE_CONNECTION_STATES, serviceConnectionAccountsFromMeta } from '../../../shared/service-connection';
import { assertHistoryWrite } from '../connection-history/context';
import { saveDebugCaptureIfAbsent } from '../debug-utils';
import { isServiceDisconnectPendingData } from '../service-disconnect-pending-state';
import { doesServiceDisconnectOperationPermitTokenUse, getServiceTokenRootDocumentRef } from '../service-token-store';
import { POSSIBLE_DUPLICATE_SUMMARY, POSSIBLE_DUPLICATE_SUMMARY_MESSAGE, type ActivityIdentityConflictError } from '../shared/activity-identity-conflict';
import type { ProviderWorkoutConflictSource } from '../shared/provider-summary-conflict';
import { getUserDeletionGuardStateInTransaction } from '../shared/user-deletion-guard';
import { ACTIVE_OAUTH_CREDENTIAL_GENERATION_FIELD, doesOAuthCredentialGenerationAuthorizeToken } from '../token-refresh-coordinator';
import { doesSuuntoHealthWebhookBindingMatch, getSuuntoHealthWebhookAccountBindingRef, parseSuuntoHealthWebhookAccountBinding } from '../suunto/health-webhook-binding';
import type { QueueItemInterface } from './queue-item.interface';
import { ProviderImportInProgressError } from '../shared/provider-import-duplicate';

type CaptureAuthorization = (transaction: admin.firestore.Transaction) => Promise<boolean>;

/** Additional authorization solely for writes that reroute an independently recorded workout. */
export function authorizeIndependentRecording(queue: QueueItemInterface, uid: string, authorize: CaptureAuthorization,
  samePayload: (current: admin.firestore.DocumentData) => boolean) {
  return async (_db: admin.firestore.Firestore, tx: admin.firestore.Transaction): Promise<void> => {
    if (!queue.ref) throw new ProviderImportInProgressError();
    const snapshot = await tx.get(queue.ref);
    const current = snapshot.data();

    if (!current || current.processed !== false || current.duplicateEventID !== undefined || current.dateCreated !== queue.dateCreated
      || current.queueRevision !== queue.queueRevision || current.dispatchRecoveryGeneration !== queue.dispatchRecoveryGeneration
      || current.firebaseUserID !== queue.firebaseUserID || (current.firebaseUserID && current.firebaseUserID !== uid)
      || current.processingOwner !== queue.processingOwner || current.processingRevision !== queue.processingRevision
      || (current.processingOwner && !(Number(current.processingLeaseExpiresAt) > Date.now()))
      || !samePayload(current) || !(await authorize(tx))) throw new ProviderImportInProgressError();
  };
}

export interface ProviderConflictReview {
  uid: string;
  fields: {
    error: typeof POSSIBLE_DUPLICATE_SUMMARY_MESSAGE;
    reviewReason: typeof POSSIBLE_DUPLICATE_SUMMARY;
    reviewCaptureId: string;
    reviewCaptureFormat: ProviderWorkoutConflictSource['format'];
  };
  capture(queueRef: admin.firestore.DocumentReference, failedRef: admin.firestore.DocumentReference): Promise<void>;
}

export function createProviderConflictReview(
  error: ActivityIdentityConflictError, source: ProviderWorkoutConflictSource | undefined,
  queueItem: QueueItemInterface, uid: string, authorize: CaptureAuthorization,
): ProviderConflictReview | undefined {
  // An unpinned legacy job can resolve through more than one local account.
  if (error.reviewReason !== POSSIBLE_DUPLICATE_SUMMARY || !source || !uid || queueItem.firebaseUserID !== uid) return;
  const captureId = randomUUID();

  return {
    uid,
    fields: {
      error: POSSIBLE_DUPLICATE_SUMMARY_MESSAGE,
      reviewReason: POSSIBLE_DUPLICATE_SUMMARY,
      reviewCaptureId: captureId,
      reviewCaptureFormat: source.format,
    },
    async capture(queueRef, failedRef) {
      try {
        const db = admin.firestore();

        const authorized = await db.runTransaction(async transaction => {
          await assertHistoryWrite(transaction);
          const deletion = await getUserDeletionGuardStateInTransaction(db, transaction, uid);

          if (deletion.shouldSkip) return false;
          const [live, failed] = await transaction.getAll(queueRef, failedRef);
          const data = failed.data();

          return !live.exists && data?.firebaseUserID === uid
            && data.originalCollection === queueRef.parent.id && data.context === error.code
            && data.reviewCaptureId === captureId && data.reviewReason === POSSIBLE_DUPLICATE_SUMMARY
            && data.reviewCaptureFormat === source.format && await authorize(transaction);
        });

        if (authorized) {
          await saveDebugCaptureIfAbsent(`activityIdentityConflict/${captureId}.${source.format}`, source.bytes, uid);
        }
      } catch {
        // The committed failed job remains reviewable even if authorization or Storage fails.
        try { logger.warn('[DebugUpload] Provider identity conflict capture unavailable.'); } catch { /* Best effort. */ }
      }
    },
  };
}

/** Recheck the exact token used by a Garmin, Suunto, or COROS download. */
export function authorizeProviderConflictToken(
  uid: string, service: ServiceNames, providerUserId: string, providerIdField: 'userID' | 'userName' | 'openId',
  usedToken: admin.firestore.QueryDocumentSnapshot,
): CaptureAuthorization {
  return async transaction => {
    const rootRef = getServiceTokenRootDocumentRef(uid, service);

    if (usedToken.ref.parent.path !== rootRef.collection('tokens').path) return false;
    const metaRef = rootRef.firestore.doc(`users/${uid}/meta/${service}`);
    const [root, token, meta] = await transaction.getAll(rootRef, usedToken.ref, metaRef);
    const rootData = root.data();
    const data = token.data();
    const connection = meta.data();
    const original = usedToken.data();
    const tokenGeneration = z.string().trim().min(1).safeParse(data?.tokenCredentialGeneration);

    if (!data || data.serviceName !== service || data[providerIdField] !== providerUserId
      || isServiceUnavailableForSyncConnection(connection) || isServiceDisconnectPendingData(rootData)
      || !doesServiceDisconnectOperationPermitTokenUse(rootData, undefined)
      || (connection?.providerUserId && connection.providerUserId !== providerUserId)
      || (Array.isArray(connection?.connectionAccounts)
        && !serviceConnectionAccountsFromMeta(connection).some(account => account?.providerUserId === providerUserId))
      || data.tokenCredentialGeneration !== original.tokenCredentialGeneration
      || (!tokenGeneration.success && (!Number.isFinite(data.dateCreated) || data.dateCreated !== original.dateCreated))) return false;

    if (doesOAuthCredentialGenerationAuthorizeToken(rootData, data.tokenCredentialGeneration)) return true;

    // Verified legacy Suunto connections can have distinct root and token generations.
    // The existing provider-authorized account binding proves the exact token still owns this account.
    const rootGeneration = z.string().trim().min(1).max(128).safeParse(rootData?.[ACTIVE_OAUTH_CREDENTIAL_GENERATION_FIELD]);

    if (service !== ServiceNames.SuuntoApp || connection?.connectionState !== SERVICE_CONNECTION_STATES.Connected
      || providerIdField !== 'userName' || usedToken.id !== providerUserId || !providerUserId || providerUserId !== providerUserId.trim()
      || !rootGeneration.success || rootGeneration.data !== rootData?.[ACTIVE_OAUTH_CREDENTIAL_GENERATION_FIELD]
      || !tokenGeneration.success || tokenGeneration.data !== data.tokenCredentialGeneration) return false;

    const bindingRef = getSuuntoHealthWebhookAccountBindingRef(rootRef.firestore, providerUserId, uid);
    const binding = parseSuuntoHealthWebhookAccountBinding((await transaction.get(bindingRef)).data());

    return doesSuuntoHealthWebhookBindingMatch(binding, uid, providerUserId, tokenGeneration.data);
  };
}
