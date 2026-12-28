import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { buildDemoGpx, createDemoAccount, demoIdToken, demoProject, demoUrl, demoUserDocument,
  fetchDemoJson } from './demo-fixtures.mjs';

function resolveLoginFile(path) {
  if (!isAbsolute(path)) throw new Error('--login-file requires an absolute path.');
  const requested = resolve(path);
  const parent = realpathSync(dirname(requested));

  for (const directory of new Set([dirname(requested), parent])) {
    let ancestor = directory;

    while (true) {
      if (existsSync(join(ancestor, '.git'))) {
        throw new Error('--login-file must point outside Git checkouts.');
      }

      const next = dirname(ancestor);

      if (next === ancestor) break;
      ancestor = next;
    }
  }

  const file = join(parent, basename(requested));

  if (lstatSync(file, { throwIfNoEntry: false })) throw new Error('--login-file requires a new file.');

  return file;
}

const { values } = parseArgs({
  options: { smoke: { type: 'boolean' }, 'login-file': { type: 'string' } },
});

if (!values.smoke && values['login-file'] === undefined) {
  throw new Error('Use --smoke or --login-file <absolute path>.');
}

const loginFile = values['login-file'] === undefined ? undefined : resolveLoginFile(values['login-file']);
const account = await createDemoAccount();

if (values.smoke) {
  const token = await demoIdToken(account);
  const auth = { Authorization: 'Bearer ' + token };
  const profilePath = demoUserDocument(account.userId);
  await fetchDemoJson('firestore', profilePath, { headers: auth });

  const upload = await fetchDemoJson('functions', '/' + demoProject + '/europe-west2/uploadActivity', {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/octet-stream', 'X-File-Extension': 'gpx', 'X-Original-Filename': 'amsterdam-demo.gpx' },
    body: buildDemoGpx(),
  });

  if (!upload.eventId) throw new Error('GPX upload did not return an event ID.');
  const event = await fetchDemoJson('firestore', profilePath + '/events/' + upload.eventId, { headers: auth });
  const original = event.fields?.originalFiles?.arrayValue?.values?.[0]?.mapValue?.fields?.path?.stringValue;

  if (!original?.startsWith('users/' + account.userId + '/events/')) throw new Error('GPX event is missing its original file path.');

  const file = await fetch(demoUrl('storage', '/v0/b/' + demoProject + '.appspot.com/o/' + encodeURIComponent(original) + '?alt=media'), {
    headers: { Authorization: 'Firebase ' + token },
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });

  if (!file.ok || !(await file.arrayBuffer()).byteLength) throw new Error('Could not download the uploaded GPX from the demo Storage bucket.');
  console.log('Verified local sign-in, protected profile read, GPX upload, event read-back, and Storage download.');
}

if (loginFile) {
  await writeFile(loginFile, JSON.stringify({ email: account.email, password: account.password }) + '\n', {
    flag: 'wx',
    mode: 0o600,
  });
  console.log('Saved local demo sign-in details to the requested file.');
}
