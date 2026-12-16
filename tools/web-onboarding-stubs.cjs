// Loaded only by the temporary, loopback-only Functions entrypoint in test-web-e2e.mjs.
const assert = require('node:assert/strict');
const { onCall } = require('firebase-functions/v2/https');
const { getFirestore } = require('firebase-admin/firestore');

assert.equal(process.env.FUNCTIONS_EMULATOR, 'true');

assert.equal(process.env.GCLOUD_PROJECT, 'demo-qs-mobile');

const options = { region: 'europe-west2' };

exports.linkExistingStripeCustomer = onCall(options, () => ({ linked: false }));

exports.getGarminAPIAuthRequestTokenRedirectURI = onCall(options, async ({ auth, data, rawRequest }) => {
  assert.equal(auth.token.stripeRole, 'pro');
  const callback = new URL(data.redirectUri);
  assert.match(callback.origin, /^http:\/\/localhost:\d+$/);
  assert.equal(callback.origin, rawRequest.headers.origin);
  assert.equal(callback.pathname, '/services');
  assert.equal(callback.searchParams.get('serviceName'), 'Garmin API');
  assert.equal(callback.searchParams.get('connect'), '1');
  assert.equal(data.importRecentHistory, true);
  assert.equal(data.importHistoryRange, '1_year');
  const attempt = getFirestore().doc('demoAuthorizations/' + auth.uid);
  const decline = auth.uid === 'demo-onboarding-1' && !(await attempt.get()).exists;
  await attempt.set({ declined: decline });
  callback.searchParams.set('state', 'local-state');
  callback.searchParams.set(decline ? 'error' : 'code', decline ? 'access_denied' : 'local-code');

  return { redirect_uri: callback.href };
});

exports.requestAndSetGarminAPIAccessToken = onCall(options, async ({ auth, data }) => {
  assert.equal(auth.token.stripeRole, 'pro');
  assert.equal(data.code, 'local-code');
  assert.equal(data.state, 'local-state');
  const db = getFirestore();
  assert.equal((await db.doc('demoAuthorizations/' + auth.uid).get()).get('declined'), false);
  await db.doc('users/' + auth.uid + '/meta/Garmin API').set({
    connectionState: 'connected', connectionAccounts: [{ providerUserId: 'demo-provider' }],
  });

  return { outcome: 'connected', connected: true };
});
