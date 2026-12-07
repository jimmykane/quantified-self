import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { androidSdk, packageIds, verifyReleaseApk } from './android-device.mjs';

const projectId = 'quantified-self-io';
const projectNumber = '242713487388';
const buildTools = join(androidSdk, 'build-tools/37.0.0');

function externalFile(name) {
  let requested;
  let file;
  try {
    requested = resolve(process.env[name]);
    file = realpathSync(requested);
    if (!statSync(file).isFile()) throw new Error();
  } catch {
    throw new Error('Set ' + name + ' to an existing file outside Git checkouts.');
  }
  for (const directory of new Set([dirname(requested), dirname(file)])) {
    const git = spawnSync('git', ['-C', directory, 'rev-parse', '--is-inside-work-tree'], { encoding: 'utf8' });
    if (git.error || git.stdout?.trim() === 'true') {
      throw new Error(name + ' must point to a file outside Git checkouts.');
    }
  }
  return file;
}

export function readReleaseInputs() {
  const packageName = process.env.QS_RELEASE_PACKAGE_ID;
  const versionCode = Number(process.env.QS_RELEASE_VERSION_CODE);
  const signerSha256 = process.env.QS_RELEASE_SIGNER_SHA256?.replaceAll(':', '').toLowerCase();
  if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(packageName ?? '')
      || Object.values(packageIds).includes(packageName)) {
    throw new Error('Set QS_RELEASE_PACKAGE_ID to a distribution application ID distinct from demo and beta.');
  }
  if (!/^[1-9][0-9]*$/.test(process.env.QS_RELEASE_VERSION_CODE ?? '') || versionCode > 2_100_000_000) {
    throw new Error('Set QS_RELEASE_VERSION_CODE to a positive Android version code at most 2100000000.');
  }
  if (!/^[a-f0-9]{64}$/.test(signerSha256 ?? '')) {
    throw new Error('Set QS_RELEASE_SIGNER_SHA256 to the expected public signing certificate fingerprint.');
  }
  const recaptchaSiteKey = process.env.QS_RELEASE_RECAPTCHA_SITE_KEY;
  if (!recaptchaSiteKey || /[^A-Za-z0-9_-]/.test(recaptchaSiteKey)) {
    throw new Error('Set QS_RELEASE_RECAPTCHA_SITE_KEY to the Android site key registered with Firebase App Check.');
  }
  const firebaseFile = externalFile('QS_RELEASE_FIREBASE_CONFIG');
  let sdk;
  try {
    sdk = JSON.parse(readFileSync(firebaseFile, 'utf8'));
  } catch {
    throw new Error('QS_RELEASE_FIREBASE_CONFIG must be a Firebase Android SDK JSON file.');
  }
  if (sdk?.project_info?.project_id !== projectId || sdk.project_info.project_number !== projectNumber
      || !Array.isArray(sdk.client)) {
    throw new Error('Supply the Firebase Android SDK configuration for the hosted project.');
  }
  const clients = sdk.client.filter(entry => entry?.client_info?.android_client_info?.package_name === packageName);
  const [client] = clients;
  const androidAppId = client?.client_info.mobilesdk_app_id;
  const androidApiKey = client?.api_key?.[0]?.current_key;
  const oauth = Array.isArray(client?.oauth_client) ? client.oauth_client : [];
  const webIds = new Set(oauth.filter(entry => entry?.client_type === 3).map(entry => entry.client_id));
  const [googleServerClientId] = webIds;
  const googleAndroidSigners = oauth
    .filter(entry => entry?.client_type === 1 && entry.android_info?.package_name === packageName)
    .map(entry => String(entry.android_info.certificate_hash ?? '').replaceAll(':', '').toLowerCase())
    .filter(sha1 => /^[a-f0-9]{40}$/.test(sha1 ?? ''));
  if (clients.length !== 1 || !new RegExp('^1:' + projectNumber + ':android:[a-f0-9]+$').test(androidAppId ?? '')
      || !/^AIza[0-9A-Za-z_-]{35}$/.test(androidApiKey ?? '') || webIds.size !== 1
      || !new RegExp('^' + projectNumber + '-[0-9a-z]+\\.apps\\.googleusercontent\\.com$').test(googleServerClientId ?? '')
      || !googleAndroidSigners.length) {
    throw new Error('Firebase SDK configuration needs the distribution package and its Android and web Google OAuth clients.');
  }
  const keystore = externalFile('QS_RELEASE_KEYSTORE');
  const storePassword = externalFile('QS_RELEASE_KEYSTORE_PASSWORD_FILE');
  const keyPassword = process.env.QS_RELEASE_KEY_PASSWORD_FILE ? externalFile('QS_RELEASE_KEY_PASSWORD_FILE') : null;
  const alias = process.env.QS_RELEASE_KEY_ALIAS;
  if (!alias?.trim()) throw new Error('Set QS_RELEASE_KEY_ALIAS to the app signing key alias.');
  return {
    packageName, versionCode, signerSha256, googleAndroidSigners, keystore, storePassword, keyPassword, alias,
    firebase: { projectId, androidAppId, androidApiKey, googleServerClientId, recaptchaSiteKey },
  };
}

export function signReleaseApk(unsignedApk, signedApk, release) {
  execFileSync(join(buildTools, 'zipalign'), ['-c', '-P', '16', '4', unsignedApk], { stdio: 'inherit' });
  try {
    execFileSync(join(buildTools, 'apksigner'), [
      'sign', '--ks', release.keystore, '--ks-key-alias', release.alias,
      '--ks-pass', 'file:' + release.storePassword,
      ...(release.keyPassword && release.keyPassword !== release.storePassword ? ['--key-pass', 'file:' + release.keyPassword] : []),
      '--out', signedApk, unsignedApk,
    ], { stdio: 'pipe' });
  } catch {
    throw new Error('APK signing failed. Check the external keystore, key alias, and password files.');
  }
  const signature = verifyReleaseApk(signedApk, release);
  if (!release.googleAndroidSigners.includes(signature.sha1)) {
    throw new Error('The APK signing certificate SHA-1 is missing from the package’s Google OAuth configuration.');
  }
  return signature;
}
