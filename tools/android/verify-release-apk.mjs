import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { verifyReleaseApk } from './android-device.mjs';

const { values } = parseArgs({
  options: {
    apk: { type: 'string' },
    'package-id': { type: 'string' },
    'version-code': { type: 'string' },
    'signer-sha256': { type: 'string' },
  },
});
const expectedSigner = values['signer-sha256']?.replaceAll(':', '').toLowerCase();
const expectedVersion = Number(values['version-code']);
if (!values.apk || !values['package-id'] || !expectedSigner || !/^[a-f0-9]{64}$/.test(expectedSigner)
    || !/^[1-9][0-9]*$/.test(values['version-code'] ?? '') || !Number.isSafeInteger(expectedVersion)) {
  throw new Error('Supply --apk, --package-id, --version-code, and --signer-sha256.');
}

const apk = resolve(process.env.INIT_CWD ?? process.cwd(), values.apk);
const identity = verifyReleaseApk(apk, {
  packageName: values['package-id'],
  versionCode: expectedVersion,
  signerSha256: expectedSigner,
});
console.log(JSON.stringify(identity, null, 2));
