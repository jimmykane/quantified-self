import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export const packageIds = { demo: 'io.quantifiedself.mobilepoc', beta: 'io.quantifiedself.mobilepoc.live' };
export const mainActivity = 'io.quantifiedself.mobilepoc.MainActivity';
export const androidSdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT ?? join(homedir(), 'Library/Android/sdk');
export const androidBuildTools = join(androidSdk, 'build-tools/37.0.0');
export const androidBuildDirectory = 'android-build';
export const androidArtifactDirectory = androidBuildDirectory + '/artifacts';
export const maxAndroidVersionCode = 2_100_000_000;

export function normalizeCertificateFingerprint(value) {
  return String(value ?? '').replaceAll(':', '').toLowerCase();
}

export function resolveAndroidInputPath(path, invocationDirectory = process.env.INIT_CWD ?? process.cwd()) {
  return resolve(invocationDirectory, path);
}

export function getAndroidDevice(requested = process.env.ANDROID_SERIAL) {
  const adb = join(androidSdk, 'platform-tools/adb');
  const output = execFileSync(adb, ['devices'], { encoding: 'utf8' });
  const ready = [...output.matchAll(/^(\S+)\s+device\s*$/gm)].map(match => match[1]);

  if (requested ? !ready.includes(requested) : ready.length !== 1) {
    throw new Error('Connect and authorize one Android device, or select it with --device.');
  }

  return { adb, args: ['-s', requested ?? ready[0]] };
}

export function readInstalledAndroidVersion({ adb, args }, packageName) {
  const output = execFileSync(adb, [...args, 'shell', 'pm', 'list', 'packages', '--show-versioncode', packageName], {
    encoding: 'utf8',
  });

  const prefix = 'package:' + packageName + ' versionCode:';
  const line = output.split(/\r?\n/).find(entry => entry.startsWith(prefix));
  const version = Number(line?.slice(prefix.length));

  if (!Number.isSafeInteger(version) || version < 1 || version > maxAndroidVersionCode) {
    throw new Error('The selected device needs an existing ' + packageName + ' installation before updating.');
  }

  return version;
}

export function nextAndroidUpdateVersion(installed, minimum) {
  const version = Math.max(installed + 1, minimum);

  if (version > maxAndroidVersionCode) throw new Error('No higher Android version code is available.');

  return version;
}

export function inspectApk(apk) {
  const manifest = execFileSync(join(androidBuildTools, 'aapt'), ['dump', 'badging', apk], { encoding: 'utf8' });
  const signer = execFileSync(join(androidBuildTools, 'apksigner'), ['verify', '--print-certs', apk], { encoding: 'utf8' });
  const packageInfo = manifest.match(/^package: name='([a-z0-9._]+)' versionCode='([0-9]+)'/mi);
  const versionCode = Number(packageInfo?.[2]);
  const sha1 = [...signer.matchAll(/certificate SHA-1 digest: ([a-f0-9]{40})$/gmi)];
  const sha256 = [...signer.matchAll(/certificate SHA-256 digest: ([a-f0-9]{64})$/gmi)];

  if (!packageInfo || !Number.isSafeInteger(versionCode) || sha1.length !== 1 || sha256.length !== 1) {
    throw new Error('Expected one valid APK signer, package name, and version code.');
  }

  return {
    packageName: packageInfo[1],
    versionCode,
    debuggable: /^application-debuggable$/m.test(manifest),
    sha1: sha1[0][1].toLowerCase(),
    signerSha256: sha256[0][1].toLowerCase(),
  };
}

export function verifyReleaseApk(apk, expected) {
  const identity = inspectApk(apk);

  if (identity.debuggable) throw new Error('The APK is debuggable.');

  if (identity.packageName !== expected.packageName) throw new Error('APK package ID does not match.');

  if (identity.versionCode !== expected.versionCode) throw new Error('APK version code does not match.');

  if (identity.signerSha256 !== expected.signerSha256) throw new Error('APK signing certificate SHA-256 does not match.');

  return identity;
}
