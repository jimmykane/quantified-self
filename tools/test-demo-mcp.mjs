import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { buildDemoGpx, demoIdToken, demoProject, demoUrl, demoUserDocument, fetchDemoJson } from './android/demo-fixtures.mjs';

const origin = demoUrl('functions', '');
const resource = origin + '/mcp';
const redirect = 'https://partner.example/oauth/callback';
const scopes = ['metrics:read', 'sleep:read'];

export function authorization(src, requested = scopes, clientId = 'https://partner.example/mcp.json') {
  const { buildFirestoreMcpOAuthStore, createMcpOAuthService, createPkceChallenge } = src('mcp/oauth.service');

  const oauth = createMcpOAuthService({
    store: buildFirestoreMcpOAuthStore(), now: Date.now, randomToken: n => randomBytes(n ?? 32).toString('base64url'),
    fetchClientMetadata: async id => {
      assert.equal(id, clientId);

      return { client_id: id, client_name: 'Local partner', redirect_uris: [redirect],
        grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' };
    },
  });

  const authenticate = token => oauth.authenticateBearer(token.access_token, resource);

  const refresh = token => oauth.exchangeRefreshToken({ grant_type: 'refresh_token', refresh_token: token.refresh_token,
    client_id: clientId, resource }, origin);

  async function connect(uid) {
    const verifier = randomBytes(40).toString('base64url');

    const start = await oauth.startAuthorization({ response_type: 'code', client_id: clientId, redirect_uri: redirect,
      code_challenge_method: 'S256', code_challenge: createPkceChallenge(verifier),
      state: 'local-session', scope: requested.join(' '), resource }, origin);

    const approved = await oauth.decideAuthorization({ uid, requestId: start.requestId, approved: true, grantedScopes: requested });
    const code = new URL(approved.redirectUri).searchParams.get('code');

    const token = await oauth.exchangeAuthorizationCode({ grant_type: 'authorization_code', code, client_id: clientId,
      redirect_uri: redirect, code_verifier: verifier, resource }, origin);

    const auth = await authenticate(token);
    assert.deepEqual(auth.scopes, requested);
    assert.equal(auth.uid, uid);

    return { token, auth };
  }

  return { connect, authenticate, refresh, oauth };
}

async function clientFor(local, src, auth) {
  const { Client } = local('@modelcontextprotocol/client');
  const { InMemoryTransport } = local('@modelcontextprotocol/server');
  const [left, right] = InMemoryTransport.createLinkedPair();
  const server = src('mcp/server').createMcpServer(auth, origin);
  const client = new Client({ name: 'local-partner', version: '1' });
  await server.connect(right);
  await client.connect(left);
  const names = (await client.listTools()).tools.map(t => t.name);

  for (const name of ['list_metrics', 'query_metric', 'get_sleep_trend', 'get_training_metric']) assert.ok(names.includes(name), name);

  assert.equal(names.includes('query_health_metric'), auth.scopes.includes('health:read'), 'Health access');
  assert.equal(names.includes('query_planned_workouts_by_date'), auth.scopes.includes('training-plans:read'), 'Calendar access');

  for (const name of ['create_manual_measurement', 'apply_training_changes', 'preview_create_planned_workout']) {
    assert.ok(!names.includes(name), name);
  }

  return {
    async read(name, args) {
      const result = await client.callTool({ name, arguments: args });
      assert.ok(!result.isError && result.structuredContent, name + ' ' + (result.isError ? result.content[0]?.text : ''));

      return result.structuredContent;
    },
    async close() {
      await client.close();
      await server.close();
    },
  };
}

function windowReader(client, link, anchor, { DAY, dateKey }) {
  const iso = ms => new Date(ms).toISOString();
  const range = { start: iso(anchor - 14 * DAY), end: iso(anchor - 1), timeZone: 'UTC' };
  const metric = { metric: 'Distance', aggregation: 'total', groupBy: 'date', interval: 'daily' };
  const sleep = { groupBy: 'day', includeNaps: false };
  const key = (ms, selection) => [link, range.timeZone, dateKey(ms), selection].join('/');
  let rows = new Map();

  async function refresh(read = client.read) {
    const training = await read('query_metric', { ...range, ...metric });
    const nights = await read('get_sleep_trend', { ...range, ...sleep });
    const next = new Map();

    for (const bucket of training.aggregation.buckets) next.set(key(bucket.bucketKey, 'Distance/total'), bucket.aggregateValue);

    for (const night of nights.buckets) next.set(key(night.bucketStartMs, 'sleep/main'), [night.averageDurationSeconds, night.averageScore]);
    assert.equal(next.size, training.aggregation.buckets.length + nights.buckets.length);
    // Replace just this window, only after both complete aggregated reads succeed.
    rows = next;

    return rows;
  }

  return { refresh, key, current: () => rows };
}

export async function checkDemoGrant(local, src, uid, { anchor, through }) {
  const { connect, authenticate, refresh } = authorization(src);
  const grant = await connect(uid);
  const client = await clientFor(local, src, grant.auth);

  try {
    const window = windowReader(client, 'demo-link', through, src('demo/generator'));
    const first = await window.refresh();
    assert.ok(first.size >= 18);
    assert.deepEqual(await window.refresh(), first);
    const form = await client.read('get_training_metric', { metricKind: 'form' });
    assert.ok(form.payload.dailyLoads.some(d => d.load > 0));
    await assert.rejects(authorization(src, ['training-plans:read', 'training-delivery:write']).connect(uid),
      { code: 'access_denied' });
    assert.deepEqual((await authenticate(grant.token)).scopes, scopes);
  } finally {
    await client.close();
  }

  const reads = Object.values(src('mcp/oauth.service').MCP_OAUTH_SCOPES).filter(scope => scope.endsWith(':read'));
  const approved = await authorization(src, reads).connect(uid);
  const rotated = await refresh(approved.token);
  const auth = await authenticate(rotated);
  assert.deepEqual(auth.scopes, reads);
  const reader = await clientFor(local, src, auth);

  try {
    const { DAY, dateKey } = src('demo/generator');
    const day = offset => dateKey(anchor + offset * DAY);

    const week = await reader.read('query_planned_workouts_by_date', {
      scope: 'calendar', startDate: day(1), endDate: day(7),
    });

    assert.deepEqual(week.workouts.map(workout => workout.localDate), [1, 3, 5, 7].map(day));
  } finally {
    await reader.close();
  }

  return async () => {
    await assert.rejects(authenticate(rotated));
    await assert.rejects(refresh(rotated), { code: 'invalid_grant' });
  };
}

export async function testPartner({ local, src, db, a, b }) {
  const { connect, authenticate, refresh, oauth } = authorization(src);
  const first = await connect(a.account.userId);
  const second = await connect(b.account.userId);
  const client = await clientFor(local, src, first.auth);
  const other = await clientFor(local, src, second.auth);

  try {
    const generator = src('demo/generator');
    const { DAY, athlete } = generator;
    const { anchor, seed } = a.ready.options;
    const uid = a.account.userId;
    const window = windowReader(client, 'account-A', anchor, generator);
    const independent = windowReader(other, 'account-B', anchor, generator);
    const initial = await window.refresh();
    const untouched = await independent.refresh();
    const expected = a.ready.expected;
    assert.equal(initial.size, expected.distanceDays + expected.primaryNights);
    assert.equal([...initial.keys()].filter(k => k.endsWith('/Distance/total')).length, expected.distanceDays);
    assert.equal(initial.size, untouched.size);
    assert.deepEqual(await window.refresh(), initial);
    const form = await client.read('get_training_metric', { metricKind: 'form' });
    assert.ok(form.payload.dailyLoads.some(d => d.load > 0 && d.dayMs >= anchor - 14 * DAY));
    assert.equal(form.sourceEventCount, form.payload.dailyLoads.length);
    assert.equal(form.payload.dailyLoads.length, expected.calibratedEvents);
    await assert.rejects(window.refresh((name, args) => {
      if (name === 'get_sleep_trend') throw new Error('incomplete read');

      return client.read(name, args);
    }), /incomplete read/);
    assert.deepEqual(window.current(), initial);

    const night = athlete(uid, seed, anchor).nights.findLast(n => !n.session.isNap);
    const sleepKey = window.key(night.session.endTimeMs, 'sleep/main');
    night.session.score.value -= 5;
    const corrected = await src('sleep/writer').upsertSleepSession(uid, night);
    assert.ok(corrected.written && !corrected.created);
    const changed = await window.refresh();
    assert.equal(changed.size, initial.size);
    assert.equal(changed.get(sleepKey)[1], initial.get(sleepKey)[1] - 5);
    assert.deepEqual(await independent.refresh(), untouched);

    const rest = anchor - 3 * DAY;
    const workoutKey = window.key(rest, 'Distance/total');
    assert.ok(!changed.has(workoutKey));
    const auth = { Authorization: 'Bearer ' + await demoIdToken(a.account) };

    const upload = await fetchDemoJson('functions', '/' + demoProject + '/europe-west3/uploadActivity', {
      method: 'POST', headers: { ...auth, 'Content-Type': 'application/octet-stream',
        'X-File-Extension': 'gpx', 'X-Original-Filename': 'Demo recording.gpx' },
      body: buildDemoGpx(rest + 36000000),
    });

    const added = await window.refresh();
    assert.ok(added.get(workoutKey) > 0);
    assert.equal(added.size, changed.size + 1);
    const path = '/events/' + upload.eventId;
    const snap = await db.doc('users/' + uid + path).get();
    const removed = await fetch(demoUrl('firestore', demoUserDocument(uid) + path), { method: 'DELETE', headers: auth, redirect: 'error' });
    assert.ok(removed.ok);
    await src('events/cleanup').cleanupEventFile.run({ params: { userId: uid, eventId: upload.eventId },
      time: new Date().toISOString(), data: snap });
    assert.deepEqual(await window.refresh(), changed);
    assert.deepEqual(await independent.refresh(), untouched);
    await assert.rejects(a.run(['verify']), /Dataset changed/);

    const dst = athlete(uid, seed, Date.UTC(2024, 3, 2)).nights.filter(n =>
      !n.session.isNap && n.session.endTimeMs >= Date.UTC(2024, 2, 30));

    for (const session of dst) await src('sleep/writer').upsertSleepSession(uid, session);

    const shifted = await client.read('get_sleep_trend', { start: '2024-03-30T00:00:00+01:00',
      end: '2024-04-01T23:59:59+02:00', timeZone: 'Europe/Berlin', groupBy: 'day', includeNaps: false });

    assert.deepEqual(shifted.buckets.map(n => n.bucketStartMs), [
      Date.UTC(2024, 2, 29, 23), Date.UTC(2024, 2, 30, 23), Date.UTC(2024, 2, 31, 22),
    ]);
    console.log('Verified 14-day refresh, corrected score, new recording, deletion, partial failure, isolated owners and Form.',
      JSON.stringify({ dailyKeys: initial.size, loads: form.payload.dailyLoads.length }));
  } finally {
    await client.close();
    await other.close();
  }

  const rotated = await refresh(first.token);
  await authenticate(rotated);
  await assert.rejects(refresh(first.token), { code: 'invalid_grant' });
  await assert.rejects(authenticate(rotated));
  await authenticate(second.token);
  await oauth.revokeConnection(second.auth.uid, second.auth.connectionId);
  await assert.rejects(authenticate(second.token));
  await assert.rejects(refresh(second.token), { code: 'invalid_grant' });
  console.log('Verified local OAuth code exchange, PKCE, refresh rotation, replay invalidation and revocation.');
}
