import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { verifyEntrypoints } from './entrypoint-receipt.mjs';

verifyEntrypoints(process.cwd(), process.env, () => {
  execFileSync(process.execPath, [join(process.env.RESOURCE_DIR, 'lib/functions/src/scripts/check-entrypoint-loading.js')],
    { stdio: 'inherit' });
});
