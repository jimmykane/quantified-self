import assert from 'node:assert/strict';
import test from 'node:test';
import { readAppCheckDebugSecret, verifyDeviceAppCheck } from './android-app-check.mjs';

const secret = '00000000-0000-4000-8000-000000000001';

const config = {
  projectId: 'demo-test',
  projectNumber: '42',
  appId: '1:42:android:abc',
  apiKey: 'synthetic-key',
  secret,
  accessToken: 'synthetic-access-token',
};

const accepted = () => Response.json({});
const unregistered = () => Response.json({ error: { message: 'App attestation failed.' } }, { status: 403 });

function fakeTransport(...responses) {
  const calls = [];

  return {
    calls,
    request: async (url, options) => {
      calls.push({ url, headers: options.headers, body: JSON.parse(options.body) });
      assert.ok(responses.length, 'Unexpected Firebase request');

      return responses.shift();
    },
  };
}

test('reads the Firebase debug secret from the selected app process', async () => {
  const packageName = 'io.quantifiedself.mobilepoc.live';
  const observed = [];

  const adb = args => {
    observed.push(args);

    if (args[0] === 'shell') return '123\n';

    return 'D DebugAppCheckProvider: Enter this debug secret into the allow list in the Firebase Console for your project: ' + secret;
  };

  assert.equal(await readAppCheckDebugSecret(adb, packageName), secret);
  assert.deepEqual(observed, [
    ['shell', 'pidof', packageName],
    ['logcat', '-d', '--pid=123', '-s', 'DebugAppCheckProvider:D',
      'com.google.firebase.appcheck.debug.internal.DebugAppCheckProvider:D', '*:S'],
  ]);
});

test('also reads the debug token from the fully qualified Firebase provider tag', async () => {
  const adb = args => args[0] === 'shell' ? '123\n'
    : 'D com.google.firebase.appcheck.debug.internal.DebugAppCheckProvider: Firebase App Check debug token: ' + secret;

  assert.equal(await readAppCheckDebugSecret(adb, 'io.quantifiedself.mobilepoc.live'), secret);
});

test('reuses an accepted device token when registration is requested again', async () => {
  const { calls, request } = fakeTransport(accepted());
  assert.equal(await verifyDeviceAppCheck({ ...config, register: true }, request), 'verified');
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /:exchangeDebugToken\?/);
});

test('reports pending registration without making a Firebase write by default', async () => {
  const { calls, request } = fakeTransport(unregistered());
  assert.equal(await verifyDeviceAppCheck(config, request), 'registration-required');
  assert.equal(calls.length, 1);
});

test('registers once for the verified Firebase app and checks the result', async () => {
  const { calls, request } = fakeTransport(unregistered(), accepted(), accepted());
  assert.equal(await verifyDeviceAppCheck({ ...config, register: true }, request), 'registered');
  assert.equal(calls.length, 3);
  assert.match(calls[1].url, /\/projects\/42\/apps\/1%3A42%3Aandroid%3Aabc\/debugTokens$/);
  assert.equal(calls[1].headers.Authorization, 'Bearer synthetic-access-token');
  assert.equal(calls[1].headers['X-Goog-User-Project'], 'demo-test');
  assert.equal(calls[1].body.token, secret);
  assert.equal(calls[2].url, calls[0].url);
});

test('stops without registering on an unrelated Firebase denial', async () => {
  const denial = Response.json({ error: { message: 'An unrelated denial.' } }, { status: 403 });
  const { calls, request } = fakeTransport(denial);
  await assert.rejects(verifyDeviceAppCheck({ ...config, register: true }, request), /exchange returned HTTP 403/);
  assert.equal(calls.length, 1);
});
