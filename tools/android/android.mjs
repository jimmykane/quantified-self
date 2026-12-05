import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { androidSdk, getAndroidDevice, inspectApk, mainActivity, packageIds } from './android-device.mjs';

const tool = dirname(fileURLToPath(import.meta.url));
const root = resolve(tool, '../..');
const { values } = parseArgs({ options: {
  profile: { type: 'string', default: 'demo' },
  install: { type: 'boolean' },
  device: { type: 'string' },
  'web-only': { type: 'boolean' },
} });
const { profile, install, device, 'web-only': webOnly } = values;
if (profile !== 'demo' && profile !== 'beta') throw new Error('Use --profile demo or --profile beta.');
if (install && webOnly) throw new Error('Choose an APK build for --install.');
if (process.env.CI && profile !== 'demo') throw new Error('PR CI builds the demo APK.');
if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('Android builds require Node 24.');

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
  if (!file) throw new Error('Set up your local public Mapbox token for the beta APK.');
  const token = readFileSync(file, 'utf8').match(/mapboxAccessToken\s*=\s*['"](pk\.[A-Za-z0-9._-]+)['"]/)?.[1];
  if (!token) throw new Error('The Mapbox token file must export a public mapboxAccessToken.');
  return token;
}

const dist = join(root, 'dist');
const lock = join(dist, '.android-build-lock');
mkdirSync(dist, { recursive: true });
try {
  mkdirSync(lock);
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
  throw new Error('Another Android build owns dist/.android-build-lock.');
}

try {
  const token = readPublicMapboxToken();
  writeFileSync(join(root, 'src/environments/mapbox-token.android.ts'),
    'export const mapboxAccessToken = ' + JSON.stringify(token) + ';\n', { mode: 0o600 });
  const output = 'dist/android-' + profile;
  const config = profile === 'demo' ? 'android-demo' : 'android-beta';
  run(process.execPath, [join(root, 'node_modules/@angular/cli/bin/ng.js'),
    'build', '--configuration=' + config, '--output-path=' + output]);

  const web = join(root, output, 'browser');
  if (token && !readdirSync(web).some(file => file.endsWith('.js') && readFileSync(join(web, file), 'utf8').includes(token))) {
    throw new Error('Angular output is missing the selected public Mapbox token.');
  }
  for (const asset of ['assets/mapbox-gl/esm/worker.js', 'assets/mapbox-gl/esm/shared.js', 'assets/mapbox-gl/mapbox-gl.css']) {
    if (!existsSync(join(web, asset))) throw new Error('Missing Mapbox asset ' + asset);
  }
  console.log('Verified the Android web bundle and Mapbox worker assets.');
  if (!webOnly) buildApk(web);
} finally {
  rmSync(lock, { recursive: true, force: true });
}

function buildApk(web) {
  const android = join(root, 'android');
  const assets = join(android, 'app/build/qs-assets', profile);
  rmSync(assets, { recursive: true, force: true });
  mkdirSync(assets, { recursive: true });
  cpSync(web, join(assets, 'public'), { recursive: true });
  const config = JSON.parse(readFileSync(join(root, 'capacitor.config.json'), 'utf8'));
  config.appId = packageIds[profile];
  config.webDir = 'dist/android-' + profile + '/browser';
  if (profile === 'demo') {
    config.appName = 'Quantified Self Dev';
    config.loggingBehavior = 'debug';
    config.android.allowMixedContent = true;
    config.android.webContentsDebuggingEnabled = true;
    config.server.cleartext = true;
  }
  writeFileSync(join(assets, 'capacitor.config.json'), JSON.stringify(config));
  writeFileSync(join(assets, 'capacitor.plugins.json'), '[]');

  process.env.ANDROID_HOME = androidSdk;
  const cachedGradle = process.env.QS_ANDROID_GRADLE_9_4 ?? process.env.QS_MOBILE_POC_GRADLE_9_4;
  const task = profile === 'demo' ? ':app:assembleDemoDebug' : ':app:assembleBetaDebug';
  run(cachedGradle ?? './gradlew', [
    ...(cachedGradle ? ['--offline'] : []), task,
  ], android);
  const compiled = join(android, 'app/build/outputs/apk', profile, 'debug', 'app-' + profile + '-debug.apk');
  const signature = inspectApk(compiled);
  if (signature.packageName !== packageIds[profile]) throw new Error('APK package does not match the selected profile.');
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  const artifact = join(dist, 'android-artifacts', profile);
  const name = 'quantified-self-' + profile + '.apk';
  mkdirSync(artifact, { recursive: true });
  const apk = join(artifact, name);
  copyFileSync(compiled, apk);
  const sha256 = createHash('sha256').update(readFileSync(apk)).digest('hex');
  writeFileSync(join(artifact, name + '.sha256'), sha256 + '  ' + name + '\n');
  writeFileSync(join(artifact, 'build.json'), JSON.stringify({ profile, commit, sha256, ...signature }, null, 2) + '\n');
  console.log(apk);
  if (!install) return;

  const selected = getAndroidDevice(device);
  if (profile === 'demo') {
    const { emulators } = JSON.parse(readFileSync(join(root, 'firebase.android-demo.json'), 'utf8'));
    for (const service of ['auth', 'firestore', 'storage', 'functions']) {
      const port = 'tcp:' + emulators[service].port;
      run(selected.adb, [...selected.args, 'reverse', port, port]);
    }
  }
  run(selected.adb, [...selected.args, 'install', '-r', apk]);
  run(selected.adb, [...selected.args, 'shell', 'am', 'start', '-n', packageIds[profile] + '/' + mainActivity]);
}
