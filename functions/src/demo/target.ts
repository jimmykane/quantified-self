import { parseArgs } from 'node:util';
import * as admin from 'firebase-admin';
import { ROUTE_USAGE_LIMITS, USAGE_LIMITS } from '../../../shared/limits';
import { getUserDeletionGuardStateInTransaction } from '../shared/user-deletion-guard';
import { DAY, dateKey, digest, PROFILE, VERSION, type Athlete } from './generator';

export const PROJECT = 'demo-qs-mobile';
export const BUCKET = PROJECT + '.appspot.com';

export const LOCAL_ENDPOINTS = Object.freeze({
  GCLOUD_PROJECT: PROJECT, GOOGLE_CLOUD_PROJECT: PROJECT, FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:19099',
  FIRESTORE_EMULATOR_HOST: '127.0.0.1:28081', FIREBASE_STORAGE_EMULATOR_HOST: '127.0.0.1:19199',
  FIREBASE_EMULATOR_HUB: '127.0.0.1:14400',
});

export function requireLocal(project: string | undefined, uid: string | undefined, env = process.env) {
  if (project !== PROJECT || !uid || !/^pilot-[a-zA-Z0-9-]{8,80}$/.test(uid)
    || Object.entries(LOCAL_ENDPOINTS).some(([key, value]) => env[key] !== value)
    || env.K_SERVICE || env.FUNCTION_TARGET || env.STORAGE_EMULATOR_HOST && env.STORAGE_EMULATOR_HOST !== 'http://127.0.0.1:19199') {
    throw new Error('Only pre-enrolled local pilot UIDs in the isolated demo emulators are supported.');
  }

  return uid;
}

export function midnight(date: string): number {
  const ms = Date.parse(date + 'T00:00:00.000Z');

  if (!Number.isFinite(ms) || dateKey(ms) !== date) throw new Error('Expected a valid UTC YYYY-MM-DD date.');

  return ms;
}

export function parseCommand(args: string[], now = Date.now(), env = process.env) {
  const string = { type: 'string' as const };

  const { values, positionals, tokens } = parseArgs({ args, tokens: true, allowPositionals: true, options: {
    uid: string, project: string, profile: string, seed: string, anchor: string, expires: string,
    timezone: string, 'confirm-uid': string, 'plan-digest': string, run: string,
  } });

  const names = tokens.filter(token => token.kind === 'option').map(token => token.name);

  if (new Set(names).size !== names.length) throw new Error('Duplicate options.');
  const action = positionals[0] ?? 'plan';
  const uid = requireLocal(values.project, values.uid, env);

  if (positionals.length > 1 || !['plan', 'apply', 'resume', 'status', 'verify'].includes(action)) throw new Error('Unknown command.');
  const allowed = ['project', 'uid'];

  if (action === 'plan' || action === 'apply') allowed.push('seed', 'anchor', 'expires', 'timezone', 'profile');

  if (action === 'apply') allowed.push('plan-digest', 'confirm-uid');

  if (action === 'resume') allowed.push('run', 'confirm-uid');

  if (names.some(name => !allowed.includes(name))) throw new Error('Unexpected option for this command.');

  if (action === 'apply' || action === 'resume') {
    const confirmation = action === 'apply' ? values['plan-digest'] : values.run;

    if (values['confirm-uid'] !== uid || !/^[a-f0-9]{64}$/.test(confirmation ?? '')) throw new Error('Explicit confirmation required.');
  }

  if (values.profile && values.profile !== PROFILE || values.timezone && values.timezone !== 'UTC') throw new Error('Unknown profile or timezone.');
  const anchor = midnight(values.anchor ?? dateKey(now));
  const expires = midnight(values.expires ?? dateKey(anchor + 30 * DAY));
  const seed = values.seed ?? 'alex-v1';

  if (!/^[a-z0-9-]{1,32}$/.test(seed) || anchor > now || expires <= now || expires > anchor + 30 * DAY) {
    throw new Error('Invalid seed, future history or expired evaluation.');
  }

  return { action, uid, confirmation: action === 'apply' ? values['plan-digest'] : values.run,
    options: { project: PROJECT, profile: PROFILE, version: VERSION, seed, anchor, expires, timezone: 'UTC' } };
}

export type Options = ReturnType<typeof parseCommand>['options'];

export function countSources(data: Athlete) {
  const { events, routes, ...records } = data;

  return { events: events.length, routes: routes.length, nights: records.nights.filter(n => !n.session.isNap).length,
    sessions: records.nights.length, days: records.health.length, measurements: records.measurements.length, workouts: Math.max(0, records.plan.length - 1) };
}

export function manifest(uid: string, created: string, options: Options, data: Athlete) {
  const { events, routes, ...records } = data;
  const originals = [...events, ...routes].map(file => ({ name: file.name, type: file.extension, hash: digest(file.bytes) }));
  const counts = countSources(data);

  if (counts.events > USAGE_LIMITS.free || counts.routes > ROUTE_USAGE_LIMITS.free) throw new Error('Starter quota exceeded.');
  const limits = { events: USAGE_LIMITS.free, routes: ROUTE_USAGE_LIMITS.free };

  const expected = { from: dateKey(options.anchor - 14 * DAY), through: dateKey(options.anchor - DAY),
    distanceDays: events.filter(file => file.start >= options.anchor - 14 * DAY).length,
    primaryNights: records.nights.filter(n => !n.session.isNap && n.session.endTimeMs >= options.anchor - 14 * DAY).length,
    calibratedEvents: events.filter(file => file.extension === 'fit').length };

  return { run: digest(JSON.stringify({ uid, created, options, records, originals })), counts, limits, expected,
    bytes: [...events, ...routes].reduce((sum, file) => sum + file.bytes.length, 0), options };
}

export const marker = (uid: string) => admin.firestore().doc('users/' + uid + '/demoProvisioning/current');

export async function inspect(uid: string, created: string, tx: admin.firestore.Transaction) {
  const db = admin.firestore();
  const guard = await getUserDeletionGuardStateInTransaction(db, tx, uid);

  if (guard.shouldSkip) throw new Error('Missing owner or deletion in progress.');

  const [approval, user, legal, status, ...other] = await tx.getAll(marker(uid), db.doc('users/' + uid),
    db.doc('users/' + uid + '/legal/agreements'), db.doc('users/' + uid + '/system/status'),
    ...['customers', 'stripeBillingAccounts', 'suuntoAppAccessTokens', 'COROSAPIAccessTokens', 'garminAPITokens',
      'googleHealthAPIAccessTokens', 'wahooAPIAccessTokens'].map(name => db.doc(name + '/' + uid)));

  if (approval.get('purpose') !== 'synthetic-pilot' || approval.get('created') !== created || approval.get('uid') !== uid
      || user.get('onboardingCompleted') !== true || user.get('hasSubscribedOnce') || status.get('complimentaryProUntil')
      || status.get('gracePeriodUntil') || other.some(doc => doc.exists)
      || !['acceptedTos', 'acceptedPrivacyPolicy', 'acceptedDataPolicy', 'acceptedDiagnosticsPolicy'].every(k => legal.get(k) === true)) {
    throw new Error('A dedicated, onboarded Starter test account is required.');
  }

  return approval;
}

export async function inspectOwner(uid: string) {
  const auth = await admin.auth().getUser(uid);
  const claims = auth.customClaims ?? {};

  if (!auth.emailVerified || !auth.email?.endsWith('@example.test') || auth.disabled || auth.tenantId ||
      Object.keys(claims).some(key => key !== 'stripeRole' || claims[key] !== 'free')) throw new Error('Ineligible Auth identity.');
  const created = auth.metadata.creationTime;
  const db = admin.firestore();
  const approval = await db.runTransaction(tx => inspect(uid, created, tx), { readOnly: true });
  const user = db.doc('users/' + uid);

  if (approval.get('state') === 'eligible') {
    const collections = await user.listCollections();

    if (collections.some(c => !['demoProvisioning', 'config', 'legal', 'system'].includes(c.id))) throw new Error('Existing account data.');
    const [files] = await admin.storage().bucket().getFiles({ prefix: 'users/' + uid + '/', maxResults: 1, autoPaginate: false });

    if (files.length) throw new Error('Existing originals.');
  }

  return { approval, created };
}
