import type { Firestore } from 'firebase-admin/firestore';
import type { ComplimentaryProStatus } from '../../../shared/complimentary-pro';

export function basicRetirementPath(uid: string): string {
    return `users/${uid}/billingMigrations/basicToPro`;
}

export async function readComplimentaryProStatus(db: Firestore, uid: string): Promise<ComplimentaryProStatus | undefined> {
    return (await db.doc(`users/${uid}/system/status`).get()).data();
}
