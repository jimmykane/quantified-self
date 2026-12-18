import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OAuth2Client } from 'google-auth-library';
import { ACTIVITY_SCOPE, LOCATION_SCOPE } from '../../functions/lib/functions/src/google-health/client.js';
import { beginConsent, readClient, withLocalConsent } from './oauth.mjs';

const redirect = 'http://localhost:8080/oauth2callback';

function fakeOAuth(scope = ACTIVITY_SCOPE) {
  const oauth = new OAuth2Client('test', 'fake', redirect);
  oauth.getToken = async ({ codeVerifier, redirect_uri }) => {
    assert.ok(codeVerifier.length >= 43);
    assert.equal(redirect_uri, redirect);

    return { tokens: { scope, access_token: 'synthetic', expiry_date: Date.now() + 60_000 } };
  };

  return oauth;
}

function callbackParams(flow) {
  return new URLSearchParams({ state: new URL(flow.url).searchParams.get('state'), code: 'fake' });
}

test('online PKCE request, distinct grants, no reuse even during exchange', async () => {
  const first = await beginConsent(fakeOAuth(), false);
  const query = new URL(first.url).searchParams;
  assert.equal(query.get('scope'), ACTIVITY_SCOPE);
  assert.equal(query.get('code_challenge_method'), 'S256');
  assert.equal(query.get('code_challenge').length, 43);
  assert.equal(query.get('access_type'), 'online');
  const grant = first.exchange(callbackParams(first));
  await assert.rejects(first.exchange(callbackParams(first)), /invalid_state/);
  assert.deepEqual((await grant).scopes, [ACTIVITY_SCOPE]);
  const second = await beginConsent(fakeOAuth(), true);
  assert.notEqual(callbackParams(first).get('state'), callbackParams(second).get('state'));
  assert.equal(new URL(second.url).searchParams.get('scope'), ACTIVITY_SCOPE + ' ' + LOCATION_SCOPE);
});

test('reject invalid, duplicate, expired, missing and denied callback parameters before exchange', async () => {
  let time = 0;

  for (const scenario of ['wrong', 'duplicate', 'expired', 'missing', 'denied']) {
    const oauth = fakeOAuth();
    oauth.getToken = () => assert.fail('Unexpected exchange');
    const flow = await beginConsent(oauth, false, () => time);
    const params = callbackParams(flow);

    if (scenario === 'wrong') params.set('state', 'foreign');

    if (scenario === 'duplicate') params.append('state', 'second');

    if (scenario === 'expired') time += 900_000;

    if (scenario === 'missing') params.delete('code');

    if (scenario === 'denied') params.set('error', 'access_denied');
    await assert.rejects(flow.exchange(params), /invalid_state|missing_code|consent_denied/);
  }
});

test('reject broader scopes and sanitize token exchange errors', async () => {
  const oauth = fakeOAuth(ACTIVITY_SCOPE + ' unexpected');
  const first = await beginConsent(oauth, false);
  await assert.rejects(first.exchange(callbackParams(first)), /unexpected_scope/);
  oauth.getToken = async () => { throw new Error('private canary'); };

  const second = await beginConsent(oauth, true);
  await assert.rejects(second.exchange(callbackParams(second)), { message: 'exchange_failed' });
});

test('only the privately owned development client and exact localhost redirect are accepted', t => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'qs-client-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'qs-health-api-dev.oauth.json');

  const web = { project_id: 'qs-health-api-dev', client_id: '144156227767-test.apps.googleusercontent.com',
    client_secret: 'synthetic', redirect_uris: [redirect] };

  const save = extra => writeFileSync(path, JSON.stringify({ web: { ...web, ...extra } }), { mode: 0o600 });
  save({});
  assert.ok(readClient(dir) instanceof OAuth2Client);
  save({ project_id: 'other' });
  assert.throws(() => readClient(dir), /wrong_client/);
  save({ redirect_uris: ['https://example.com/'] });
  assert.throws(() => readClient(dir), /wrong_client/);
  chmodSync(path, 0o644);
  assert.throws(() => readClient(dir), /unsafe_file/);
  rmSync(path);
  symlinkSync('missing', path);
  assert.throws(() => readClient(dir));
});

test('cancellation and early identity failure release both listeners and finish the browser response', async () => {
  for (const cancel of [true, false]) {
    const controller = new AbortController();
    const waiting = Promise.withResolvers();

    const session = withLocalConsent(fakeOAuth(), async accept => {
      await accept(false);

      return { outcome: 'account_not_linked' };
    }, waiting.resolve, controller.signal);

    const url = await Promise.race([waiting.promise, session]);

    if (cancel) {
      controller.abort();
      await assert.rejects(session, /cancelled/);
      continue;
    }

    const start = await fetch(url, { redirect: 'manual' });
    const params = callbackParams({ url: start.headers.get('location') });
    const page = await fetch(redirect + '?' + params);
    assert.equal(page.url, url);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Link this account/);
    assert.equal((await session).outcome, 'account_not_linked');
  }
});

test('two-stage loopback flow uses fresh state and a clean intermediate URL', async () => {
  const controller = new AbortController();
  const waiting = Promise.withResolvers();

  const session = withLocalConsent(fakeOAuth(), async accept => {
    await accept(false);

    return accept(true);
  }, waiting.resolve, controller.signal);

  try {
    const url = await Promise.race([waiting.promise, session]);
    let previous;

    for (const scope of [ACTIVITY_SCOPE, ACTIVITY_SCOPE + ' ' + LOCATION_SCOPE]) {
      const start = await fetch(url, { redirect: 'manual' });
      const link = new URL(start.headers.get('location'));
      assert.equal(link.searchParams.get('scope'), scope);
      assert.notEqual(link.searchParams.get('state'), previous);
      previous = link.searchParams.get('state');
      const params = callbackParams({ url: link.href });
      const result = await fetch(redirect + '?' + params, { redirect: 'manual' });
      assert.equal(result.status, 303);
      assert.equal(result.headers.get('location'), '/');
      assert.equal(result.headers.get('cache-control'), 'no-store');
    }

    const final = await fetch(url, { redirect: 'manual' });
    assert.equal(final.status, 200);
    await session;
  } finally {
    controller.abort();
    await session.catch(() => {});
  }
});
