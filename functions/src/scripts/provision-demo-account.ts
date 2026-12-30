import * as admin from 'firebase-admin';
import { BUCKET, parseCommand, PROJECT } from '../demo/target';

async function main() {
  const command = parseCommand(process.argv.slice(2));
  const app = admin.initializeApp({ projectId: PROJECT, storageBucket: BUCKET });

  try {
    (await import('../bootstrap')).initializeFirebase();
    const { execute } = await import('../demo/provisioning');
    console.log(JSON.stringify(await execute(command)));
  } finally {
    await app.delete();
  }
}

main().catch(error => {
  console.error('Demo operation stopped.', error.message);
  process.exitCode = 1;
});
