import { parseArgs } from 'node:util';
import { FieldPath, Firestore } from 'firebase-admin/firestore';
import { backfillAndroidDeviceList } from '../web-push/android-devices';

async function main() {
  const { values } = parseArgs({ options: {
    project: { type: 'string' }, apply: { type: 'boolean', default: false },
  } });

  if (!values.project || !/^[a-z][a-z0-9-]{4,29}$/.test(values.project)) {
    throw new Error('Provide the exact Firestore project with --project.');
  }

  const db = new Firestore({ projectId: values.project });
  const totals = { ready: 0, device_limit: 0, invalid: 0, skipped: 0, failed: 0 };
  const users = db.collection('users').orderBy(FieldPath.documentId()).limit(100).select();

  try {
    let page = await users.get();

    while (!page.empty) {
      for (const owner of page.docs) {
        const outcome = await backfillAndroidDeviceList(db, owner.id, values.apply).catch(() => 'failed' as const);
        totals[outcome]++;
      }

      page = await users.startAfter(page.docs[page.docs.length - 1]).get();
    }

    console.log(JSON.stringify({ mode: values.apply ? 'apply' : 'dry-run', ...totals }));

    if (totals.failed || totals.invalid || totals.device_limit) process.exitCode = 1;
  } finally {
    await db.terminate();
  }
}

void main().catch(() => {
  console.error('Backfill failed. Check project access and rerun. No account data was logged.');
  process.exitCode = 1;
});
