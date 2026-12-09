import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { readBuildMetadata } from '../angular-build.mjs';
import {
  androidArtifactDirectory, androidBuildDirectory, androidSdk, getAndroidDevice, inspectApk, mainActivity, nextAndroidUpdateVersion,
  packageIds, readInstalledAndroidVersion, resolveAndroidInputPath,
} from './android-device.mjs';
import { readReleaseBuildInputs, readReleaseInputs, signReleaseApk } from './android-release.mjs';

const tool = dirname(fileURLToPath(import.meta.url));
const root = resolve(tool, '../..');
const { values } = parseArgs({ options: {
  profile: { type: 'string', default: 'demo' },
  install: { type: 'boolean' },
  update: { type: 'boolean' },
  device: { type: 'string' },
  'web-only': { type: 'boolean' },
  unsigned: { type: 'boolean' },
} });
const { profile, install, update, device, unsigned, 'web-only': webOnly } = values;
if (![...Object.keys(packageIds), 'distribution'].includes(profile)) {
  throw new Error('Use --profile demo, --profile beta, or --profile distribution.');
}
if (update && (profile !== 'distribution' || install || webOnly)) {
  throw new Error('Use --update with the distribution APK profile.');
}
if (install && webOnly) throw new Error('Choose an APK build for --install.');
if (unsigned && (profile !== 'distribution' || install || update || webOnly)) {
  throw new Error('Use --unsigned only for a distribution APK without --install, --update or --web-only.');
}
const developPush = process.env.GITHUB_ACTIONS === 'true'
  && process.env.GITHUB_EVENT_NAME === 'push' && process.env.GITHUB_REF === 'refs/heads/develop';
if (process.env.CI && profile !== 'demo' && !(unsigned && developPush)) {
  throw new Error('CI can build a demo APK or an unsigned distribution APK on a develop push.');
}
if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('Android builds require Node 24.');

const release = profile === 'distribution' && !webOnly
  ? (unsigned ? readReleaseBuildInputs() : readReleaseInputs(process.env, { useKeychain: update })) : null;
const packageName = release?.packageName ?? packageIds[profile];

function run(command, args, cwd = root) {
  execFileSync(command, args, { cwd, stdio: 'inherit' });
}

function readPublicMapboxToken() {
  const configuredFile = process.env.QS_MOBILE_MAPBOX_TOKEN_FILE;
  const commonGitDir = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
    cwd: root, encoding: 'utf8',
  }).trim();
  const defaultFile = resolve(dirname(commonGitDir), 'src/environments/mapbox-token.local.ts');
  const file = configuredFile ?? (!process.env.CI && existsSync(defaultFile) ? defaultFile : null);
  if (!file && profile === 'demo') return '';
  if (!file) throw new Error('Set up your local public Mapbox token for the hosted Android build.');
  const token = readFileSync(resolveAndroidInputPath(file), 'utf8').match(/mapboxAccessToken\s*=\s*['"](pk\.[A-Za-z0-9._-]+)['"]/)?.[1];
  if (!token) throw new Error('The Mapbox token file must export a public mapboxAccessToken.');
  return token;
}

const lock = join(root, androidBuildDirectory, '.build-lock');
mkdirSync(join(root, androidBuildDirectory), { recursive: true });
try {
  mkdirSync(lock);
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
  throw new Error('Another Android build owns ' + androidBuildDirectory + '/.build-lock.');
}

try {
  const updateDevice = update ? getAndroidDevice(device) : null;
  const installedVersion = updateDevice ? readInstalledAndroidVersion(updateDevice, packageName) : null;
  if (installedVersion !== null) {
    release.versionCode = nextAndroidUpdateVersion(installedVersion, release.versionCode);
    console.log(`Updating Android ${installedVersion} → ${release.versionCode}.`);
  }
  const buildMetadata = release ? readBuildMetadata() : null;
  const token = readPublicMapboxToken();
  writeFileSync(join(root, 'src/environments/mapbox-token.android.ts'),
    'export const mapboxAccessToken = ' + JSON.stringify(token) + ';\n', { mode: 0o600 });
  const output = androidBuildDirectory + '/web/' + profile;
  const config = profile === 'demo' ? 'android-demo' : 'android-beta';
  run(process.execPath, [join(root, 'node_modules/@angular/cli/bin/ng.js'),
    'build', '--configuration=' + config, '--output-path=' + output]);

  const webDir = output + '/browser';
  const web = join(root, webDir);
  if (token && !readdirSync(web).some(file => file.endsWith('.js') && readFileSync(join(web, file), 'utf8').includes(token))) {
    throw new Error('Angular output is missing the selected public Mapbox token.');
  }
  for (const asset of ['assets/mapbox-gl/esm/worker.js', 'assets/mapbox-gl/esm/shared.js', 'assets/mapbox-gl/mapbox-gl.css']) {
    if (!existsSync(join(web, asset))) throw new Error('Missing Mapbox asset ' + asset);
  }
  console.log('Verified the Android web bundle and Mapbox worker assets.');
  if (!webOnly) buildApk(web, webDir, buildMetadata, updateDevice, installedVersion);
} finally {
  rmSync(lock, { recursive: true, force: true });
}

function buildApk(web, webDir, buildMetadata, updateDevice, installedVersion) {
  const android = join(root, 'android');
  const assets = join(android, 'app/build/qs-assets', profile);
  rmSync(assets, { recursive: true, force: true });
  mkdirSync(assets, { recursive: true });
  cpSync(web, join(assets, 'public'), { recursive: true });
  const config = JSON.parse(readFileSync(join(root, 'capacitor.config.json'), 'utf8'));
  config.appId = packageName;
  config.webDir = webDir;
  if (profile === 'demo') {
    config.appName = 'Quantified Self Dev';
    config.loggingBehavior = 'debug';
    config.android.allowMixedContent = true;
    config.android.webContentsDebuggingEnabled = true;
    config.server.cleartext = true;
  } else if (release) {
    config.appName = 'Quantified Self';
    writeFileSync(join(assets, 'hosted-firebase.json'), JSON.stringify(release.firebase));
  }
  writeFileSync(join(assets, 'capacitor.config.json'), JSON.stringify(config));
  writeFileSync(join(assets, 'capacitor.plugins.json'), '[]');

  process.env.ANDROID_HOME = androidSdk;
  const cachedGradle = process.env.QS_ANDROID_GRADLE_9_4 ?? process.env.QS_MOBILE_POC_GRADLE_9_4;
  const buildType = release ? 'release' : 'debug';
  const task = ':app:assemble' + profile[0].toUpperCase() + profile.slice(1) + (release ? 'Release' : 'Debug');
  const releaseArgs = release ? [
    '-PqsReleasePackageId=' + packageName,
    '-PqsReleaseVersionCode=' + release.versionCode,
    '-PqsReleaseVersionName=' + JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version,
  ] : [];
  run(cachedGradle ?? './gradlew', [
    ...(cachedGradle ? ['--offline'] : []), task, ...releaseArgs,
  ], android);
  const suffix = release ? '-unsigned' : '';
  const compiled = join(android, 'app/build/outputs/apk', profile, buildType, 'app-' + profile + '-' + buildType + suffix + '.apk');
  const artifact = join(root, androidArtifactDirectory, profile + (unsigned ? '-unsigned' : ''));
  const name = 'quantified-self-' + profile + (unsigned ? '-unsigned' : '') + '.apk';
  mkdirSync(artifact, { recursive: true });
  const apk = join(artifact, name);
  let signature;
  if (unsigned) {
    signature = { packageName, versionCode: release.versionCode };
    copyFileSync(compiled, apk);
  } else if (release) {
    const staging = mkdtempSync(join(artifact, '.signing-'));
    try {
      const signed = join(staging, name);
      signature = signReleaseApk(compiled, signed, release);
      renameSync(signed, apk);
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  } else {
    signature = inspectApk(compiled);
    if (signature.packageName !== packageName) throw new Error('APK package does not match the selected profile.');
    copyFileSync(compiled, apk);
  }
  const metadata = buildMetadata ?? {
    commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  };
  const sha256 = createHash('sha256').update(readFileSync(apk)).digest('hex');
  writeFileSync(join(artifact, name + '.sha256'), sha256 + '  ' + name + '\n');
  writeFileSync(join(artifact, 'build.json'), JSON.stringify({ profile, ...metadata, sha256, ...signature }, null, 2) + '\n');
  console.log(apk);
  if (!install && !updateDevice) return;

  const selected = updateDevice ?? getAndroidDevice(device);
  if (updateDevice && readInstalledAndroidVersion(selected, packageName) !== installedVersion) {
    throw new Error('The installed APK changed during the build. Run the update again.');
  }
  if (profile === 'demo') {
    const { emulators } = JSON.parse(readFileSync(join(root, 'firebase.android-demo.json'), 'utf8'));
    for (const service of ['auth', 'firestore', 'storage', 'functions']) {
      const port = 'tcp:' + emulators[service].port;
      run(selected.adb, [...selected.args, 'reverse', port, port]);
    }
  }
  run(selected.adb, [...selected.args, 'install', '-r', apk]);
  if (updateDevice && readInstalledAndroidVersion(selected, packageName) !== release.versionCode) {
    throw new Error('The installed Android version does not match the verified APK.');
  }
  run(selected.adb, [...selected.args, 'shell', 'am', 'start', '-n', packageName + '/' + mainActivity]);
}
