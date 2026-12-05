import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const tool = dirname(fileURLToPath(import.meta.url));
const root = resolve(tool, '../..');
const web = join(root, 'dist/android-poc/browser');
const args = process.argv.slice(2);
const install = args[0] === '--install';
if (args.length > 1 || (args.length && !install && args[0] !== '--web-only')) {
  throw new Error('Use android with optional --install or --web-only.');
}

function run(command, commandArgs, cwd = root) {
  execFileSync(command, commandArgs, { cwd, stdio: 'inherit' });
}

const defaultTokenFile = 'src/environments/mapbox-token.local.ts';
const commonGitDir = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
  cwd: root,
  encoding: 'utf8',
}).trim();
const localTokenFile = process.env.QS_MOBILE_MAPBOX_TOKEN_FILE ?? resolve(dirname(commonGitDir), defaultTokenFile);
const tokenSource = readFileSync(localTokenFile, 'utf8');
const token = tokenSource.match(/mapboxAccessToken\s*=\s*['"](pk\.[A-Za-z0-9._-]+)['"]/)?.[1];
if (!token) throw new Error('The local Mapbox config must export a public mapboxAccessToken.');
const buildTokenFile = join(root, defaultTokenFile);
if (resolve(localTokenFile) !== buildTokenFile) {
  writeFileSync(buildTokenFile, "export const mapboxAccessToken = " + JSON.stringify(token) + ";\n", { mode: 0o600 });
}

run(process.execPath, [
  join(root, 'node_modules/@angular/cli/bin/ng.js'),
  'build', '--configuration=android-poc', '--output-path=dist/android-poc',
]);
const entryContains = value => readdirSync(web).some(file =>
  file.endsWith('.js') && readFileSync(join(web, file), 'utf8').includes(value));
if (!entryContains(token)) throw new Error('Angular output is missing the local Mapbox public token.');
if (!entryContains('demo-qs-mobile')) throw new Error('Angular output is missing the demo Firebase project.');
for (const asset of ['assets/mapbox-gl/esm/worker.js', 'assets/mapbox-gl/esm/shared.js', 'assets/mapbox-gl/mapbox-gl.css']) {
  if (!existsSync(join(web, asset))) throw new Error('Missing Mapbox asset ' + asset);
}
console.log('Verified the local Mapbox public token and Mapbox worker assets in the Android bundle.');
if (args[0] === '--web-only') process.exit(0);

if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('Capacitor 9 requires Node 24.');
const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT ?? join(homedir(), 'Library/Android/sdk');
process.env.ANDROID_HOME = sdk;
const cap = join(tool, 'node_modules/@capacitor/cli/bin/capacitor');
const android = join(tool, 'android');
if (!existsSync(android)) run(process.execPath, [cap, 'add', 'android'], tool);
run(process.execPath, [cap, 'sync', 'android'], tool);
const cachedGradle = process.env.QS_MOBILE_POC_GRADLE_9_4;
const gradleArgs = cachedGradle ? ['--offline', '-I', join(tool, 'gradle-9.4-compat.gradle')] : [];
run(cachedGradle ?? './gradlew', [...gradleArgs, 'assembleDebug'], android);
const apk = join(android, 'app/build/outputs/apk/debug/app-debug.apk');
console.log(apk);
if (install) {
  const adb = join(sdk, 'platform-tools/adb');
  const target = process.env.ANDROID_SERIAL ?? 'emulator-5554';
  const adbArgs = ['-s', target];
  const avd = execFileSync(adb, [...adbArgs, 'emu', 'avd', 'name'], { encoding: 'utf8' }).split('\n')[0].trim();
  if (avd !== 'QS_Mobile_PoC_API_34') throw new Error('Select the QS_Mobile_PoC_API_34 emulator before installing.');
  const { emulators } = JSON.parse(readFileSync(join(root, 'firebase.mobile-poc.json'), 'utf8'));
  for (const service of ['auth', 'firestore', 'storage', 'functions']) {
    const port = emulators[service].port;
    run(adb, [...adbArgs, 'reverse', 'tcp:' + port, 'tcp:' + port]);
  }
  run(adb, [...adbArgs, 'install', '-r', apk]);
  run(adb, [...adbArgs, 'shell', 'am', 'start', '-n', 'io.quantifiedself.mobilepoc/.MainActivity']);
}
