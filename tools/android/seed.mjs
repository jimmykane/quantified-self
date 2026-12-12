import { buildDemoGpx, createDemoAccount, demoIdToken, demoProject, demoUrl, demoUserDocument,
  fetchDemoJson } from './demo-fixtures.mjs';

const account = await createDemoAccount();

if (process.argv.includes('--smoke')) {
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

console.log(JSON.stringify({ email: account.email, password: account.password }));
