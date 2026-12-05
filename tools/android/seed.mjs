import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';

const projectId = 'demo-qs-mobile';
const { emulators } = JSON.parse(readFileSync(new URL('../../firebase.android-demo.json', import.meta.url), 'utf8'));
const host = service => '127.0.0.1:' + emulators[service].port;
process.env.FIREBASE_AUTH_EMULATOR_HOST = host('auth');
process.env.FIRESTORE_EMULATOR_HOST = host('firestore');
const app = initializeApp({ projectId });
const userId = randomUUID();
const email = 'android-' + userId.slice(0, 8) + '@example.test';
const password = 'Demo-' + randomUUID();
await getAuth(app).createUser({ uid: userId, email, password, emailVerified: true, displayName: 'Android Map Demo' });

const db = getFirestore(app);
const profilePath = 'users/' + userId;
const batch = db.batch();
batch.set(db.doc(profilePath), { displayName: 'Android Map Demo', email, creationDate: Timestamp.now(), onboardingCompleted: true });
batch.set(db.doc(profilePath + '/system/status'), { onboardingCompleted: true });
batch.set(db.doc(profilePath + '/config/settings'), {});
batch.set(db.doc(profilePath + '/legal/agreements'), {
  acceptedPrivacyPolicy: true,
  acceptedDataPolicy: true,
  acceptedDiagnosticsPolicy: true,
  acceptedTos: true,
});
await batch.commit();

async function call(url, options) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error(new URL(url).pathname + ' returned HTTP ' + response.status);
  return response.json();
}

if (process.argv.includes('--smoke')) {
  const credential = await call('http://' + host('auth') + '/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-key', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  const auth = { Authorization: 'Bearer ' + credential.idToken };
  const firestoreUrl = 'http://' + host('firestore') + '/v1/projects/' + projectId + '/databases/(default)/documents/' + profilePath;
  await call(firestoreUrl, { headers: auth });
  const points = [
    [52.3872, 4.8752, 5], [52.3875, 4.8735, 6], [52.3883, 4.8719, 7],
    [52.3887, 4.8703, 7], [52.3895, 4.8694, 8], [52.3901, 4.8707, 6],
    [52.3908, 4.8722, 5], [52.3899, 4.8744, 6], [52.3888, 4.8760, 5],
  ];
  const start = Date.now() - 3_600_000;
  const track = points.map(([lat, lon, ele], i) => {
    const time = new Date(start + i * 45_000).toISOString();
    return '<trkpt lat="' + lat + '" lon="' + lon + '"><ele>' + ele + '</ele><time>' + time + '</time></trkpt>';
  }).join('');
  const gpx = '<?xml version="1.0"?><gpx version="1.1" creator="QS Android PoC" xmlns="http://www.topografix.com/GPX/1/1">'
    + '<trk><name>Amsterdam Park Demo</name><type>running</type><trkseg>' + track + '</trkseg></trk></gpx>';
  const upload = await call('http://' + host('functions') + '/' + projectId + '/europe-west2/uploadActivity', {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/octet-stream', 'X-File-Extension': 'gpx', 'X-Original-Filename': 'amsterdam-demo.gpx' },
    body: gpx,
  });
  if (!upload.eventId) throw new Error('GPX upload did not return an event ID.');
  const event = await call(firestoreUrl + '/events/' + upload.eventId, { headers: auth });
  const original = event.fields?.originalFiles?.arrayValue?.values?.[0]?.mapValue?.fields?.path?.stringValue;
  if (!original?.startsWith(profilePath + '/events/')) throw new Error('GPX event is missing its original file path.');
  const file = await fetch('http://' + host('storage') + '/v0/b/' + projectId + '.appspot.com/o/' + encodeURIComponent(original) + '?alt=media', {
    headers: { Authorization: 'Firebase ' + credential.idToken },
    signal: AbortSignal.timeout(10000),
  });
  if (!file.ok || !(await file.arrayBuffer()).byteLength) throw new Error('Could not download the uploaded GPX from the demo Storage bucket.');
  console.log('Verified local sign-in, protected profile read, GPX upload, event read-back, and Storage download.');
}
console.log(JSON.stringify({ email, password }));
