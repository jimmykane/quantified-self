import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { getAndroidDevice, inspectApk, mainActivity, packageIds } from './android-device.mjs';
import { readAppCheckDebugSecret, verifyDeviceAppCheck } from './android-app-check.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const projectId = 'quantified-self-io';
const projectNumber = '242713487388';
const betaPackage = packageIds.beta;
const { values } = parseArgs({ options: {
  apk: { type: 'string' },
  device: { type: 'string' },
  install: { type: 'boolean' },
  'register-app-check': { type: 'boolean' },
  'verify-only': { type: 'boolean' },
} });
if (Number(process.versions.node.split('.')[0]) !== 22) {
  throw new Error('Use Node 22 for the pinned Firebase CLI and Android provisioning.');
}
if (process.env.CI) throw new Error('Provisioning is for local beta devices.');
if (values['verify-only'] && (values.install || values['register-app-check'])) {
  throw new Error('Use --verify-only on its own for the Firebase configuration check.');
}

function firebase(...args) {
  const output = execFileSync('npm', ['run', '--silent', 'firebase', '--', ...args, '--project', projectId, '--json'], {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  const result = JSON.parse(output);
  if (result.status !== 'success') throw new Error('Firebase could not verify the beta Android configuration.');
  return result.result;
}

async function readAccountEmail() {
  if (!process.stdin.isTTY) return readFileSync(0, 'utf8').trim();
  const prompt = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return (await prompt.question('Which Google-linked Firebase email should this device use? ')).trim();
  } finally {
    prompt.close();
  }
}

async function lookupAccount(email, accessToken) {
  if (email.length > 256 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Provide the existing Google-linked Firebase account email on standard input.');
  }
  const response = await fetch('https://identitytoolkit.googleapis.com/v1/projects/' + projectId + '/accounts:lookup', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + accessToken,
      'Content-Type': 'application/json',
      'X-Goog-User-Project': projectId,
    },
    body: JSON.stringify({ email: [email] }),
    signal: AbortSignal.timeout(25000),
  });
  if (!response.ok) throw new Error('Firebase account lookup returned HTTP ' + response.status + '.');
  const { users = [] } = await response.json();
  const user = users.length === 1 ? users[0] : null;
  const google = user?.providerUserInfo?.filter(provider => provider.providerId === 'google.com');
  if (!user || user.disabled || user.email?.toLowerCase() !== email.toLowerCase() || google?.length !== 1
      || !/^[0-9A-Za-z_-]{1,128}$/.test(user.localId ?? '') || !/^[0-9]{1,64}$/.test(google[0].rawId ?? '')) {
    throw new Error('Expected one enabled Firebase account with the linked Google identity.');
  }
  return { expectedFirebaseUid: user.localId, expectedGoogleSubject: google[0].rawId };
}

function provisionDevice(adb, config, signer, temp) {
  const remoteApk = adb(['shell', 'pm', 'path', betaPackage], { encoding: 'utf8' })
    .split(/\r?\n/).find(line => line.startsWith('package:'));
  if (!remoteApk) throw new Error('Install Quantified Self Beta on the selected device first.');
  const installed = join(temp, 'installed.apk');
  adb(['pull', remoteApk.slice('package:'.length), installed], { timeout: 60_000 });
  const actual = inspectApk(installed);
  if (actual.packageName !== betaPackage || actual.sha1 !== signer.sha1) {
    throw new Error('The installed APK signer differs from the verified beta APK.');
  }
  const file = 'files/hosted-firebase.json';
  const pending = file + '.' + process.pid + '.tmp';
  adb(['shell', 'run-as', betaPackage, 'mkdir', '-p', 'files']);
  adb(['shell', '-T', `run-as ${betaPackage} sh -c 'umask 077; cat > ${pending} && mv ${pending} ${file}'`], {
    input: JSON.stringify(config),
  });
}

function reopenBeta(adb) {
  adb(['shell', 'am', 'force-stop', betaPackage]);
  adb(['shell', 'am', 'start', '-n', betaPackage + '/' + mainActivity]);
}

const temp = mkdtempSync(join(tmpdir(), 'qs-android-beta-'));
try {
  const apk = values.apk ?? join(root, 'dist/android-artifacts/beta/quantified-self-beta.apk');
  const signer = inspectApk(apk);
  if (signer.packageName !== betaPackage) throw new Error('Select the beta APK.');
  const apps = firebase('apps:list', 'ANDROID');
  const app = apps.find(entry => entry.namespace === betaPackage || entry.packageName === betaPackage);
  if (!app || !new RegExp('^1:' + projectNumber + ':android:[a-f0-9]+$').test(app.appId)) {
    throw new Error('The beta package needs an approved Firebase Android app registration.');
  }
  const aliases = firebase('apps:android:sha:list', app.appId);
  const normalizedSha = hash => String(hash).replaceAll(':', '').toLowerCase();
  if (!aliases.some(entry => normalizedSha(entry.shaHash) === signer.sha1)) {
    throw new Error('The beta APK signer SHA-1 needs approval in Firebase. Fingerprint: ' + signer.sha1);
  }
  const sdkPath = join(temp, 'google-services.json');
  firebase('apps:sdkconfig', 'ANDROID', app.appId, '--out', sdkPath);
  const sdk = JSON.parse(readFileSync(sdkPath, 'utf8'));
  const client = sdk.client?.find(entry => entry.client_info?.mobilesdk_app_id === app.appId
    && entry.client_info?.android_client_info?.package_name === betaPackage);
  const oauth = client?.oauth_client ?? [];
  const androidClient = oauth.some(entry => entry.client_type === 1 && entry.android_info?.package_name === betaPackage
    && normalizedSha(entry.android_info?.certificate_hash) === signer.sha1);
  const webIds = new Set(oauth.filter(entry => entry.client_type === 3).map(entry => entry.client_id));
  const [googleServerClientId] = webIds;
  const androidApiKey = client?.api_key?.[0]?.current_key;
  if (sdk.project_info?.project_id !== projectId || sdk.project_info?.project_number !== projectNumber
      || !androidClient || webIds.size !== 1 || !new RegExp('^' + projectNumber + '-[0-9a-z]+\\.apps\\.googleusercontent\\.com$').test(googleServerClientId)
      || !/^AIza[0-9A-Za-z_-]{35}$/.test(androidApiKey ?? '')) {
    throw new Error('Firebase SDK configuration is missing the matching Android and Google web OAuth clients.');
  }
  console.log('Verified the beta APK package, signer registration, and Google OAuth configuration.');
  if (!values['verify-only']) {
    const device = getAndroidDevice(values.device);
    const adb = (args, options = {}) => execFileSync(device.adb, [...device.args, ...args], {
      encoding: 'utf8', timeout: 20_000, ...options,
    });
    const email = await readAccountEmail();
    const accessToken = execFileSync('gcloud', ['auth', 'print-access-token', '--quiet'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 20_000,
    }).trim();
    const identity = await lookupAccount(email, accessToken);
    if (values.install) {
      adb(['install', '-r', apk], { timeout: 120_000 });
      console.log('Installed the beta APK on the selected device.');
    }
    provisionDevice(adb, { projectId, androidAppId: app.appId, androidApiKey, googleServerClientId, ...identity }, signer, temp);
    reopenBeta(adb);
    const secret = await readAppCheckDebugSecret(adb, betaPackage);
    const status = await verifyDeviceAppCheck({
      projectId, projectNumber, appId: app.appId, apiKey: androidApiKey,
      secret, register: values['register-app-check'], accessToken,
    });
    if (status === 'registration-required') {
      throw new Error('App Check approval is required for this device. Rerun with --register-app-check to approve its private debug token.');
    }
    if (status === 'registered') reopenBeta(adb);
    console.log('App Check verified. Sign in with Google on the selected device.');
  }
} catch (error) {
  // Child processes can include data or tokens in their stderr. Print only our explicit diagnostics.
  console.error(error?.code || error?.stderr ? 'An Android provisioning command failed. Check Firebase CLI, gcloud and adb access.' : error.message);
  process.exitCode = 1;
} finally {
  rmSync(temp, { recursive: true, force: true });
}
