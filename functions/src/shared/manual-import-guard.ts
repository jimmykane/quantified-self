import type { Firestore, Transaction } from 'firebase-admin/firestore';

/** Only trusted in-process callers may add a second authority to a manual import. */
export interface ManualImportGuard {
  attemptId: string;
  authorize(db: Firestore, transaction: Transaction): Promise<void>;
  retain(path: string, data: Buffer): Promise<string>;
}
