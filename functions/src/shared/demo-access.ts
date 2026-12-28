import { HttpsError } from 'firebase-functions/v2/https';
import * as admin from 'firebase-admin';
import { canReadDemoSources } from '../../../shared/admin-demo';
import { getUserDeletionGuardState } from './user-deletion-guard';

/** Admin SDK queries bypass owner Rules. Check the same deadline before reading or requesting derived work. */
export async function requireSourceAccess(uid: string): Promise<void> {
  const guard = await getUserDeletionGuardState(admin.firestore(), uid);

  if (guard.shouldSkip || !canReadDemoSources(guard.demo)) {
    throw new HttpsError('permission-denied', 'Data is unavailable for this account.');
  }
}

/** Server-owned projection. A read failure must stop the external operation. */
export async function isDemoAccount(uid: string): Promise<boolean> {
  const snapshot = await admin.firestore().collection('users').doc(uid).get();

  return !!snapshot.data()?.demoAccount;
}

export async function requireRegularAccount(uid: string): Promise<void> {
  if (await isDemoAccount(uid)) {
    throw new HttpsError('permission-denied', 'This action is unavailable on a demo account.');
  }
}
