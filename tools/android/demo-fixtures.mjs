import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';

export const demoProject = 'demo-qs-mobile';
export const demoConfig = JSON.parse(readFileSync(new URL('../../firebase.android-demo.json', import.meta.url), 'utf8'));

// The partner rehearsal must never attach to an existing mobile demo database.
if (process.argv.includes('--pilot')) demoConfig.emulators.firestore.port = 28081;

export function demoAddress(service) {
  const { host, port } = demoConfig.emulators[service];

  if (host !== '127.0.0.1' || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Invalid loopback address for the demo ' + service + ' emulator.');
  }

  return host + ':' + port;
}

export function demoUrl(service, path) {
  return 'http://' + demoAddress(service) + path;
}

function seedDemoHrv(batch, db, profilePath, userId, now) {
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());

  const addNights = (provider, daysAgo, valueAt) => daysAgo.forEach((offset, index) => {
    const date = new Date(today - offset * 86_400_000);
    const sleepDate = date.toISOString().slice(0, 10);
    const localEnd = new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 6);
    const endTimeMs = localEnd.getTime();
    const id = `${provider}-${sleepDate}`;
    const durationSeconds = 8 * 3600;
    batch.set(db.doc(`${profilePath}/sleepSessions/${id}`), {
      userID: userId, source: { provider, providerUserId: `demo-${provider}`, sourceSessionKey: id },
      sleepDate, startTimeMs: endTimeMs - durationSeconds * 1000, endTimeMs, durationSeconds,
      timezoneOffsetSeconds: -60 * localEnd.getTimezoneOffset(),
      isNap: false, stages: [], stageDurationsSeconds: {},
      vitals: { overnightHrvMs: valueAt(index) }, createdAtMs: endTimeMs, updatedAtMs: endTimeMs,
    });
  });

  // 36/44 ms pairs produce a known 10.0% stability in both current windows.
  addNights('SuuntoApp', [1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12, 13, 14, 15], index => index % 2 === 0 ? 36 : 44);
  addNights('SuuntoApp', Array.from({ length: 10 }, (_, index) => index + 33), () => 40);
  addNights('COROSAPI', [2, 4], index => index === 0 ? 46 : 52);
}

export async function createDemoAccount({ pilot = false } = {}) {
  const hosts = {
    FIREBASE_AUTH_EMULATOR_HOST: demoAddress('auth'),
    FIRESTORE_EMULATOR_HOST: demoAddress('firestore'),
  };

  for (const [key, expected] of Object.entries({ ...hosts, GCLOUD_PROJECT: demoProject, GOOGLE_CLOUD_PROJECT: demoProject })) {
    if (process.env[key] && process.env[key] !== expected) throw new Error('Conflicting demo environment variable ' + key + '.');
  }

  Object.assign(process.env, hosts);

  const userId = (pilot ? 'pilot-' : '') + randomUUID();
  const email = 'demo-' + userId.slice(0, 8) + '@example.test';
  const password = 'Demo-' + randomUUID();
  const displayName = pilot ? 'Alex · Synthetic Demo' : 'Android Map Demo';
  const app = initializeApp({ projectId: demoProject }, userId);

  try {
    await getAuth(app).createUser({ uid: userId, email, password, emailVerified: true, displayName });
    const db = getFirestore(app);
    const profilePath = 'users/' + userId;
    const batch = db.batch();
    batch.set(db.doc(profilePath), { displayName, email, creationDate: Timestamp.now(), onboardingCompleted: true });
    batch.set(db.doc(profilePath + '/system/status'), { onboardingCompleted: true });
    batch.set(db.doc(profilePath + '/config/settings'), {
      dashboardSettings: {
        today: { version: 1, trainingState: true, readiness: true, suggestion: false, metrics: ['load', 'sleep', 'hrv'] },
        tiles: [{
          name: 'HRV', order: 0, type: 'Chart', size: { rows: 1, columns: 1 }, chartType: 'HealthMetric',
          dataType: 'heart_rate_variability', dataValueType: 'Average', dataCategoryType: 'Date Type', dataTimeInterval: 2,
          healthMetric: { metric: 'heart_rate_variability', range: '14d' },
        }],
      },
    });

    if (!pilot) seedDemoHrv(batch, db, profilePath, userId, new Date());
    batch.set(db.doc(profilePath + '/legal/agreements'), {
      acceptedPrivacyPolicy: true,
      acceptedDataPolicy: true,
      acceptedDiagnosticsPolicy: true,
      acceptedTos: true,
    });
    await batch.commit();

    return { userId, email, password };
  } finally {
    await deleteApp(app);
  }
}

export function buildDemoGpx(start = Date.now() - 3_600_000) {
  const points = [
    [52.3872, 4.8752, 5], [52.3875, 4.8735, 6], [52.3883, 4.8719, 7],
    [52.3887, 4.8703, 7], [52.3895, 4.8694, 8], [52.3901, 4.8707, 6],
    [52.3908, 4.8722, 5], [52.3899, 4.8744, 6], [52.3888, 4.8760, 5],
  ];

  const track = points.map(([lat, lon, ele], i) => {
    const time = new Date(start + i * 45_000).toISOString();

    return '<trkpt lat="' + lat + '" lon="' + lon + '"><ele>' + ele + '</ele><time>' + time + '</time></trkpt>';
  }).join('');

  return '<?xml version="1.0"?><gpx version="1.1" creator="QS Demo" xmlns="http://www.topografix.com/GPX/1/1">'
    + '<trk><name>Amsterdam Park Demo</name><type>running</type><trkseg>' + track + '</trkseg></trk></gpx>';
}

export async function fetchDemoJson(service, path, options) {
  const response = await fetch(demoUrl(service, path), {
    ...options, redirect: 'error', signal: AbortSignal.timeout(60000),
  });

  if (!response.ok) throw new Error(service + ' emulator returned HTTP ' + response.status + '.');

  return response.json();
}

export async function demoIdToken({ email, password }) {
  const credential = await fetchDemoJson('auth', '/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-key', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  });

  return credential.idToken;
}

export function demoUserDocument(userId) {
  return '/v1/projects/' + demoProject + '/databases/(default)/documents/users/' + userId;
}
