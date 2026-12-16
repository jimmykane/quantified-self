import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { hostedFirebaseProjectNumber, isHostedAndroidAppId } from './android-firebase-config.mjs';

const endpoint = 'https://firebaseappdistribution.googleapis.com';

export async function stageBetaApk(
  apk, { accessToken, appId, versionCode, commit }, { request = fetch, wait = delay } = {},
) {
  if (!accessToken || !isHostedAndroidAppId(appId)
      || !/^[1-9][0-9]*$/.test(versionCode ?? '') || !/^[a-f0-9]{40}$/.test(commit ?? '')) {
    throw new Error('Supply an App Distribution token, Firebase app, version code and commit.');
  }
  const releases = `projects/${hostedFirebaseProjectNumber}/apps/${appId}/releases`;
  const releasePattern = new RegExp(`^${releases}/[A-Za-z0-9_-]+$`);
  const operationPattern = new RegExp(`^${releases}/[A-Za-z0-9_-]+/operations/[A-Za-z0-9_-]+$`);
  async function send(path, { headers, ...options } = {}) {
    const response = await request(endpoint + path, {
      ...options,
      headers: { ...headers, Authorization: 'Bearer ' + accessToken },
      redirect: 'error',
      signal: AbortSignal.timeout(90_000),
    });
    // Error bodies and release records can contain private download URLs.
    if (!response.ok) throw new Error('App Distribution returned HTTP ' + response.status + '.');
    return response;
  }

  async function readOperation(response) {
    try {
      return await response.json();
    } catch {
      throw new Error('App Distribution returned an invalid upload response.');
    }
  }

  const upload = await send('/upload/v1/' + releases + ':upload', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-Goog-Upload-Protocol': 'raw',
      'X-Goog-Upload-File-Name': 'quantified-self-android-beta.apk',
    },
    body: apk,
  });
  let operation = await readOperation(upload);
  if (!operationPattern.test(operation?.name)) throw new Error('App Distribution returned an unexpected upload operation.');
  const operationPath = '/v1/' + operation.name;
  for (let attempt = 0; !operation?.done && attempt < 30; attempt += 1) {
    await wait(2_000);
    operation = await readOperation(await send(operationPath));
  }
  const release = operation?.response?.release;
  if (!operation?.done || operation.error || release?.buildVersion !== versionCode || !releasePattern.test(release?.name)) {
    throw new Error('App Distribution did not confirm the uploaded APK version.');
  }

  const releasePath = '/v1/' + release.name;
  const headers = { 'Content-Type': 'application/json' };
  await send(releasePath + '?updateMask=releaseNotes.text', {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ releaseNotes: { text: 'Quantified Self Android beta • ' + commit } }),
  });
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  try {
    await stageBetaApk(await readFile(process.argv[2]), {
      accessToken: process.env.CLOUD_ACCESS_TOKEN,
      appId: process.env.QS_RELEASE_FIREBASE_APP_ID,
      versionCode: process.env.QS_RELEASE_VERSION_CODE,
      commit: process.env.GITHUB_SHA,
    });
    console.log('Firebase App Distribution staged the signed APK for the physical-device smoke test.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
