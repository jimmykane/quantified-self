import { HttpsError } from 'firebase-functions/v2/https';
import { Timestamp } from 'firebase-admin/firestore';

export const ASSISTANT_QUOTA_POLICY_PATH = 'configuration/assistantQuota';

export function getAssistantQuotaPolicyRef(db: FirebaseFirestore.Firestore): FirebaseFirestore.DocumentReference {
  return db.doc(ASSISTANT_QUOTA_POLICY_PATH);
}

export function readMonthlyProStartFromSnapshot(snapshot: FirebaseFirestore.DocumentSnapshot): number | null {
  if (!snapshot.exists) return null;
  const value = snapshot.data()?.monthlyProStartsAt;

  const effectiveAt = value instanceof Date
    ? value.getTime()
    : value instanceof Timestamp ? value.toMillis() : NaN;

  if (!Number.isFinite(effectiveAt) || effectiveAt <= 0 || effectiveAt > Number.MAX_SAFE_INTEGER) {
    throw new HttpsError('unavailable', 'Assistant quota policy is unavailable. Please try again.');
  }

  return Math.floor(effectiveAt);
}

export async function readProMonthlyQuotaStart(db: FirebaseFirestore.Firestore): Promise<number | null> {
  return readMonthlyProStartFromSnapshot(await getAssistantQuotaPolicyRef(db).get());
}
