import * as admin from 'firebase-admin';
import { FieldValue } from 'firebase-admin/firestore';
import { parseArgs } from 'node:util';
import {
  getAssistantQuotaPolicyRef,
  readMonthlyProStartFromSnapshot,
  readProMonthlyQuotaStart,
} from '../assistant/quota-policy';

export async function activateProMonthlyQuota(db: FirebaseFirestore.Firestore, execute: boolean): Promise<number | null> {
  if (!execute) return readProMonthlyQuotaStart(db);

  const ref = getAssistantQuotaPolicyRef(db);
  await db.runTransaction(async tx => {
    const snapshot = await tx.get(ref);

    if (readMonthlyProStartFromSnapshot(snapshot) !== null) return;
    tx.create(ref, { monthlyProStartsAt: FieldValue.serverTimestamp() });
  });

  return readProMonthlyQuotaStart(db);
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { project: { type: 'string' }, execute: { type: 'boolean' } } });
  const projectId = values.project?.trim();

  if (!projectId) throw new Error('Specify --project with the intended Firebase project ID.');
  const execute = values.execute === true;
  admin.initializeApp({ projectId });

  try {
    const start = await activateProMonthlyQuota(admin.firestore(), execute);

    if (execute && start === null) throw new Error('Monthly Pro activation could not be verified.');
    console.info(`[${projectId}] ${start === null ? 'Dry run: monthly Pro allowance has not been activated.'
      : `Monthly Pro allowance active from ${new Date(start).toISOString()}.`}`);
  } finally {
    await admin.app().delete();
  }
}

if (require.main === module) {
  void main().catch(error => {
    console.error('Monthly Pro activation failed:', error instanceof Error ? error.message : 'Unknown error');
    process.exitCode = 1;
  });
}
