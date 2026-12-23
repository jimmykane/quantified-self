// Loaded only by the temporary, loopback-only Functions entrypoint in test-web-e2e.mjs.
const assert = require('node:assert/strict');
const { onCall } = require('firebase-functions/v2/https');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');

assert.equal(process.env.FUNCTIONS_EMULATOR, 'true');

assert.equal(process.env.GCLOUD_PROJECT, 'demo-qs-mobile');

const options = { region: 'europe-west2' };

exports.linkExistingStripeCustomer = onCall(options, () => ({ linked: false }));

exports.getGarminHealthSyncAvailability = onCall(options, () => ({ available: true }));

exports.getSuuntoHealthSyncAvailability = onCall(options, () => ({ available: true }));

exports.getCOROSAPIBindingState = onCall(options, async ({ auth }) => {
  const db = getFirestore();
  const fixtureRef = db.doc('demoCorosChecks/' + auth.uid);
  const fixture = await fixtureRef.get();
  await db.doc('demoCorosCheckCalls/' + auth.uid).set({ calls: FieldValue.increment(1) }, { merge: true });

  if (fixture.get('stale')) {
    return { status: 'stale', bound: null, retryAt: Date.now() + 1000 };
  }

  if (fixture.get('holdVerification')) {
    await new Promise((resolve, reject) => {
      const finish = error => {
        clearTimeout(timeout);
        unsubscribe();

        if (error) reject(error);
        else resolve();
      };

      const timeout = setTimeout(() => finish(new Error('Demo COROS verification was never released')), 30000);

      const unsubscribe = fixtureRef.onSnapshot(snapshot => {
        if (snapshot.get('holdVerification') !== true) finish();
      }, finish);
    });
  }

  return { status: 'bound', bound: true };
});

exports.listMcpConnections = onCall(options, () => ({ connections: [] }));

const start = service => onCall(options, async ({ auth, data, rawRequest }) => {
  assert.equal(auth.token.stripeRole, 'pro');
  const callback = new URL(data.redirectUri);
  assert.match(callback.origin, /^http:\/\/localhost:\d+$/);
  assert.equal(callback.origin, rawRequest.headers.origin);
  assert.equal(callback.pathname, '/services');
  assert.equal(callback.searchParams.get('serviceName'), service);
  assert.equal(callback.searchParams.get('connect'), '1');
  assert.equal(data.importRecentHistory, true);
  assert.equal(data.importHistoryRange, '1_year');
  const attempt = getFirestore().doc('demoAuthorizations/' + auth.uid);
  const decline = auth.uid === 'demo-onboarding-1' && !(await attempt.get()).exists;
  await attempt.set({ service, declined: decline }, { merge: true });
  callback.searchParams.set('state', 'local-state');
  callback.searchParams.set(decline ? 'error' : 'code', decline ? 'access_denied' : 'local-code');

  return { redirect_uri: callback.href };
});

const complete = service => onCall(options, async ({ auth, data }) => {
  assert.equal(auth.token.stripeRole, 'pro');
  assert.equal(data.code, 'local-code');
  assert.equal(data.state, 'local-state');
  const db = getFirestore();
  const attempt = db.doc('demoAuthorizations/' + auth.uid);
  const started = await attempt.get();
  assert.equal(started.get('declined'), false);
  assert.equal(started.get('service'), service);
  const progress = await db.doc('users/' + auth.uid + '/config/analyzeSetup').get();
  assert.equal(progress.get('stage'), 'authorizing');
  assert.equal(progress.get('provider'), service);
  assert.equal(progress.get('range'), '1_year');
  await attempt.update({ completions: (started.get('completions') ?? 0) + 1 });
  await db.doc('users/' + auth.uid + '/meta/' + service).set({
    connectionState: 'connected', connectionAccounts: [{ providerUserId: 'demo-provider' }],
  });

  return { outcome: 'connected', connected: true };
});

exports.getGarminAPIAuthRequestTokenRedirectURI = start('Garmin API');

exports.requestAndSetGarminAPIAccessToken = complete('Garmin API');

exports.getSuuntoAPIAuthRequestTokenRedirectURI = start('Suunto app');

exports.requestAndSetSuuntoAPIAccessToken = complete('Suunto app');
