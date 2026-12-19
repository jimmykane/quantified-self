import * as admin from 'firebase-admin';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { z } from 'zod';
import { assertProviderConnectionCurrent, HistoryLifecycleChangedError } from '../connection-history/execution';
import { googleHealthAccountKey } from './auth/adapter';
import { GOOGLE_HEALTH_TOKENS, googleHealthLiveEnabled } from './constants';
import type { GoogleExecution } from './request';

export const liveGeneration = z.object({ credentialGeneration: z.string().min(1), connectionGeneration: z.string().min(1) });

export type LiveGeneration = z.infer<typeof liveGeneration>;

/** The queue key already includes the QS owner, provider account and native ID. */
export function googleImportIdentity(userID: string, key: string) {
  return admin.firestore().collection(GOOGLE_HEALTH_TOKENS).doc(userID).collection('googleExerciseImports').doc(key);
}

export async function allowedLiveTarget(
  tx: admin.firestore.Transaction, userID: string, key: string, generation: LiveGeneration, expectedEventID?: string,
) {
  const identity = (await tx.get(googleImportIdentity(userID, key))).data();

  if (identity?.removedGeneration === generation.connectionGeneration) return false;

  if (!identity?.eventID) return true;

  // A local deletion or changed start time must never become an automatic restoration or a second event.
  if (expectedEventID && identity.eventID !== expectedEventID) return false;

  return (await tx.get(admin.firestore().doc(`users/${userID}/events/${identity.eventID}`))).exists;
}

export function googleLiveExecution(
  userID: string, providerUserId: string, generation: LiveGeneration, key?: string,
): GoogleExecution {
  const serviceName = ServiceNames.GoogleHealthAPI;
  const rootPath = GOOGLE_HEALTH_TOKENS + '/' + userID;
  const tokenPath = rootPath + '/tokens/' + providerUserId;

  const inTransaction = async (tx: admin.firestore.Transaction) => {
    if (!googleHealthLiveEnabled()) throw new HistoryLifecycleChangedError();
    const { hasProAccess, UserNotFoundError } = await import('../utils');

    const eligible = await hasProAccess(userID).catch((error: Error) => {
      if (error instanceof UserNotFoundError) return false;
      throw error;
    });

    if (!eligible) throw new HistoryLifecycleChangedError();

    const token = await assertProviderConnectionCurrent({
      userID, serviceName, rootPath, tokenPath, ...generation,
    }, generation.credentialGeneration, tx);

    if (token.get('serviceName') !== serviceName || token.get('googleHealthAccountKey') !== providerUserId
      || !token.get('healthUserId') || googleHealthAccountKey(token.get('healthUserId')) !== providerUserId
      || (key && !await allowedLiveTarget(tx, userID, key, generation))) throw new HistoryLifecycleChangedError();
  };

  return { userID, serviceName, providerUserId, tokenPath, inTransaction,
    beforeRequest: () => admin.firestore().runTransaction(inTransaction) };
}
