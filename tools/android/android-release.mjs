import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  androidBuildTools, maxAndroidVersionCode, normalizeCertificateFingerprint, packageIds, resolveAndroidInputPath, verifyReleaseApk,
} from './android-device.mjs';
import { parseHostedAndroidSdkConfig } from './android-firebase-config.mjs';

function externalFile(name, environment) {
  let requested;
  let file;
  try {
    requested = resolveAndroidInputPath(environment[name], environment.INIT_CWD);
    file = realpathSync(requested);
    if (!statSync(file).isFile()) throw new Error();
  } catch {
    throw new Error('Set ' + name + ' to an existing file outside Git checkouts.');
  }
  for (const directory of new Set([dirname(requested), dirname(file)])) {
    const git = spawnSync('git', ['-C', directory, 'rev-parse', '--is-inside-work-tree', '--is-inside-git-dir'], { encoding: 'utf8' });
    if (git.error || git.stdout?.split(/\s+/).includes('true')) {
      throw new Error(name + ' must point to a file outside Git checkouts.');
    }
  }
  return file;
}

export function hostedAndroidVersionCode(environment = process.env) {
  const { QS_ANDROID_BETA_VERSION_BASE: base, GITHUB_RUN_NUMBER: run, GITHUB_RUN_ATTEMPT: attempt } = environment;
  if (!/^(?:0|[1-9][0-9]{0,9})$/.test(base ?? '') || !/^[1-9][0-9]{0,9}$/.test(run ?? '')
      || !/^[1-9][0-9]?$/.test(attempt ?? '')) {
    throw new Error('A beta version base, GitHub run number and attempt between 1 and 99 are required.');
  }
  // Reserve 100 codes per run so a rebuilt candidate gets a new App Distribution release.
  const versionCode = Number(base) + (Number(run) - 1) * 100 + Number(attempt);
  if (versionCode > maxAndroidVersionCode) throw new Error('The hosted beta version code exceeds the Android limit.');
  return versionCode;
}

export function readReleaseBuildInputs(environment = process.env) {
  const packageName = environment.QS_RELEASE_PACKAGE_ID;
  const versionCode = Number(environment.QS_RELEASE_VERSION_CODE);
  const signerSha256 = normalizeCertificateFingerprint(environment.QS_RELEASE_SIGNER_SHA256);
  if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(packageName ?? '')
      || Object.values(packageIds).includes(packageName)) {
    throw new Error('Set QS_RELEASE_PACKAGE_ID to a distribution application ID distinct from demo and beta.');
  }
  if (!/^[1-9][0-9]*$/.test(environment.QS_RELEASE_VERSION_CODE ?? '') || versionCode > maxAndroidVersionCode) {
    throw new Error('Set QS_RELEASE_VERSION_CODE to a positive Android version code at most 2100000000.');
  }
  if (!/^[a-f0-9]{64}$/.test(signerSha256 ?? '')) {
    throw new Error('Set QS_RELEASE_SIGNER_SHA256 to the expected public signing certificate fingerprint.');
  }
  const recaptchaSiteKey = environment.QS_RELEASE_RECAPTCHA_SITE_KEY;
  if (!recaptchaSiteKey || /[^A-Za-z0-9_-]/.test(recaptchaSiteKey)) {
    throw new Error('Set QS_RELEASE_RECAPTCHA_SITE_KEY to the Android site key registered with Firebase App Check.');
  }
  const firebaseFile = externalFile('QS_RELEASE_FIREBASE_CONFIG', environment);
  let sdk;
  try {
    sdk = JSON.parse(readFileSync(firebaseFile, 'utf8'));
  } catch {
    throw new Error('QS_RELEASE_FIREBASE_CONFIG must be a Firebase Android SDK JSON file.');
  }
  const { firebase, googleAndroidSigners } = parseHostedAndroidSdkConfig(sdk, packageName, environment.QS_RELEASE_FIREBASE_APP_ID);
  return { packageName, versionCode, signerSha256, googleAndroidSigners, firebase: { ...firebase, recaptchaSiteKey } };
}

export function readReleaseInputs(environment = process.env, { useKeychain = false } = {}) {
  const build = readReleaseBuildInputs(environment);
  const keystore = externalFile('QS_RELEASE_KEYSTORE', environment);
  const storePassword = useKeychain && !environment.QS_RELEASE_KEYSTORE_PASSWORD_FILE
    ? null : externalFile('QS_RELEASE_KEYSTORE_PASSWORD_FILE', environment);
  const keyPassword = environment.QS_RELEASE_KEY_PASSWORD_FILE ? externalFile('QS_RELEASE_KEY_PASSWORD_FILE', environment) : null;
  const alias = environment.QS_RELEASE_KEY_ALIAS;
  if (!alias?.trim()) throw new Error('Set QS_RELEASE_KEY_ALIAS to the app signing key alias.');
  return { ...build, keystore, storePassword, keyPassword, alias };
}

export function signReleaseApk(unsignedApk, signedApk, release) {
  execFileSync(join(androidBuildTools, 'zipalign'), ['-c', '-P', '16', '4', unsignedApk], { stdio: 'inherit' });
  const password = release.storePassword ? undefined : readKeychainPassword();
  try {
    execFileSync(join(androidBuildTools, 'apksigner'), [
      'sign', '--ks', release.keystore, '--ks-key-alias', release.alias,
      '--ks-pass', release.storePassword ? 'file:' + release.storePassword : 'stdin',
      ...(release.keyPassword && release.keyPassword !== release.storePassword ? ['--key-pass', 'file:' + release.keyPassword] : []),
      '--out', signedApk, unsignedApk,
    ], { stdio: 'pipe', input: password });
  } catch {
    throw new Error('APK signing failed. Check the external keystore, key alias, and configured password.');
  } finally {
    password?.fill(0);
  }
  const signature = verifyReleaseApk(signedApk, release);
  if (!release.googleAndroidSigners.includes(signature.sha1)) {
    throw new Error('The APK signing certificate SHA-1 is missing from the package’s Google OAuth configuration.');
  }
  return signature;
}

function readKeychainPassword() {
  try {
    return execFileSync('/usr/bin/security', [
      'find-generic-password', '-s', 'io.quantifiedself.app.android-release-signing', '-w',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
  } catch {
    throw new Error('Could not read the Quantified Self Android release signing item from Keychain.');
  }
}
