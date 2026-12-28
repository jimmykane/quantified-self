import { HttpsError } from 'firebase-functions/v2/https';
import * as admin from 'firebase-admin';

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
