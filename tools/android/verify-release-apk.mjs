import { parseArgs } from 'node:util';
import { inspectApk } from './android-device.mjs';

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

const identity = inspectApk(values.apk);
if (identity.debuggable) throw new Error('The APK is debuggable.');
if (identity.packageName !== values['package-id']) throw new Error('APK package ID does not match.');
if (identity.versionCode !== expectedVersion) throw new Error('APK version code does not match.');
if (identity.signerSha256 !== expectedSigner) throw new Error('APK signing certificate SHA-256 does not match.');

console.log(JSON.stringify(identity, null, 2));
