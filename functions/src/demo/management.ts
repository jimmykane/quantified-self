import { randomUUID } from 'node:crypto';
import * as admin from 'firebase-admin';
import { FieldPath, FieldValue } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { z } from 'zod';
import { demoConnectionLimit, demoDurations, demoHistoryDays,
  type DemoAccount, type DemoRequest, type DemoResponse, type DemoSelection } from '../../../shared/admin-demo';
import { ROUTE_USAGE_LIMITS, USAGE_LIMITS } from '../../../shared/limits';
import { getUserDeletionGuardStateInTransaction } from '../shared/user-deletion-guard';
import { athlete, DAY, digest, VERSION } from './generator';
import { countSources, marker } from './target';
import { sourceCollections } from './verification';

const uidSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);

const operation = z.enum(['populate', 'refresh', 'reset', 'remove', 'expire', 'extend', 'retry', 'verify']);

const selection = z.strictObject({
  uid: uidSchema, action: operation, retryAction: operation.optional(),
  duration: z.literal(demoDurations),
  config: z.strictObject({
    profile: z.enum(['multisport', 'runner', 'cyclist']), history: z.literal(demoHistoryDays),
    activities: z.boolean(), recovery: z.boolean(), plans: z.boolean(), routes: z.boolean(),
  }),
});

const command = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('list'), after: uidSchema.optional() }),
  z.strictObject({ mode: z.literal('preview'), selection }),
  z.strictObject({ mode: z.literal('confirm'), selection, token: z.string().regex(/^\d{13}\.[a-f0-9]{64}$/) }),
]);

export interface DemoJob {
  uid: string;
  run: string;
}

export type Dispatch = (job: DemoJob) => Promise<void>;

export type Tx = admin.firestore.Transaction;

const invalid = (message: string) => new HttpsError('failed-precondition', message);
export const owner = (uid: string) => admin.firestore().collection('users').doc(uid);

export async function identity(uid: string) {
  const account = await admin.auth().getUser(uid);
  const claims = account.customClaims ?? {};

  if (!account.emailVerified || !account.email || account.disabled || account.tenantId ||
    Object.keys(claims).some(key => key !== 'stripeRole' || claims[key] !== 'free')) {
    throw invalid('Choose an active, verified Starter account without elevated access.');
  }

  return { email: account.email, created: account.metadata.creationTime };
}

async function checkRetainedConnections(tx: Tx, uid: string) {
  // A revoked client can still have a newly approved code awaiting exchange.
  const pending = ['pendingAuthorizationCodeHash', 'pendingAuthorizationApprovedAtMs', 'pendingAuthorizationExpiresAtMs'];

  const connections = await tx.get(owner(uid).collection('mcpConnections')
    .select('status', 'revokedAtMs', ...pending).limit(demoConnectionLimit + 1));

  if (connections.size > demoConnectionLimit || connections.docs.some(doc =>
    doc.get('status') !== 'revoked' || !Number.isSafeInteger(doc.get('revokedAtMs')) || doc.get('revokedAtMs') <= 0
    || pending.some(field => doc.get(field) !== undefined))) {
    throw invalid('This account still has unverified MCP connections.');
  }
}

export async function checkAccount(tx: Tx, uid: string, created: string, initial: boolean) {
  const db = admin.firestore();
  const user = owner(uid);
  const guard = await getUserDeletionGuardStateInTransaction(db, tx, uid);

  const refs = ['customers', 'stripeBillingAccounts', 'suuntoAppAccessTokens', 'COROSAPIAccessTokens',
    'garminAPITokens', 'googleHealthAPIAccessTokens', 'wahooAPIAccessTokens'].map(name => db.doc(name + '/' + uid));

  const [current, root, legal, status, ...other] = await tx.getAll(marker(uid), user, user.collection('legal').doc('agreements'),
    user.collection('system').doc('status'), ...refs);

  if (guard.shouldSkip || root.get('hasSubscribedOnce') || root.get('onboardingCompleted') !== true ||
      status.get('complimentaryProUntil') || status.get('gracePeriodUntil') || other.some(doc => doc.exists)
      || legal.get('acceptedMarketingPolicy') === true
      || !['acceptedTos', 'acceptedPrivacyPolicy', 'acceptedDataPolicy', 'acceptedDiagnosticsPolicy'].every(k => legal.get(k) === true)) {
    throw invalid('Use a dedicated, onboarded Starter account without billing, marketing or provider connections.');
  }

  const matches = current.get('purpose') === 'admin-demo' && current.get('created') === created
    && current.get('uid') === uid && current.get('version') === VERSION;

  const removed = matches && current.get('state') === 'removed';
  const clean = !current.exists || removed;

  if (initial ? !clean || !!guard.demo : !guard.demo || !matches) {
    throw invalid('Demo ownership changed. Reopen this account.');
  }

  const forbidden = [refs[0].collection('subscriptions'), refs[0].collection('checkout_sessions'),
    ...refs.slice(2).map(ref => ref.collection('tokens'))];

  if (initial) {
    if (removed) await checkRetainedConnections(tx, uid);
    else forbidden.push(user.collection('mcpConnections'));

    forbidden.push(...[...sourceCollections, 'sleepSyncState', 'healthSyncState',
      'trainingLoadCache', 'trainingWorkoutCompletions', 'trainingDeliverySettings'].map(name => user.collection(name)));
  }

  const evidence = await Promise.all(forbidden.map(ref => tx.get(ref.limit(1))));

  if (evidence.some(snapshot => !snapshot.empty)) throw invalid('Existing data or connections would make this account unsafe.');

  return { current, previous: guard.demo };
}

async function ensureEmpty(uid: string) {
  // checkAccount validates MCP records transactionally on both preview and confirmation.
  const allowed = ['config', 'legal', 'system', 'derivedMetrics', 'demoProvisioning', 'mcpConnections'];
  const names = await owner(uid).listCollections();
  const [files] = await admin.storage().bucket().getFiles({ prefix: owner(uid).path + '/', maxResults: 1, autoPaginate: false });

  if (files.length || names.some(ref => !allowed.includes(ref.id))) throw invalid('This account already has data. Use a fresh account.');
}

export async function revoke(tx: Tx, uid: string, now: number) {
  const connections = await tx.get(owner(uid).collection('mcpConnections').select().limit(demoConnectionLimit + 1));

  if (connections.size > demoConnectionLimit) throw invalid('Too many connections. Review this account.');

  for (const doc of connections.docs) {
    tx.update(doc.ref, { status: 'revoked', revokedAtMs: now, expireAt: FieldValue.delete(),
      pendingAuthorizationCodeHash: FieldValue.delete(),
      pendingAuthorizationApprovedAtMs: FieldValue.delete(), pendingAuthorizationExpiresAtMs: FieldValue.delete() });
  }
}

function proposal(input: DemoSelection, previous: DemoAccount | undefined, now: number, seed: string): DemoAccount {
  const { action, duration, uid } = input;
  const fresh = action === 'populate' || action === 'reset';
  const today = Math.floor(now / DAY) * DAY;

  if (previous && ['queued', 'writing'].includes(previous.state)) throw invalid('This operation is already in progress.');

  if (previous?.action === 'remove' && previous.state === 'failed' && action !== 'retry') {
    throw invalid('Finish removing the demo before making any changes.');
  }

  if (previous && !previous.verified && action === 'remove') {
    throw invalid('Finish the interrupted operation before removing its sources.');
  }

  if (previous && !previous.verified && action === 'extend'
    && (previous.state === 'expired' || previous.expires <= now)) {
    // Restore time to retry the original operation. Only a verified dataset may regain read access.
    return { ...previous, state: 'failed', phase: 'Retry to finish setup', updated: now, expires: now + duration * DAY };
  }

  if (previous && previous.expires <= now && !['remove', 'extend', 'expire'].includes(action) && previous.action !== 'remove') {
    throw invalid('This demo has expired. Extend access before continuing.');
  }

  if (action === 'retry') {
    if (previous?.state !== 'failed') throw invalid('Only failed jobs can be retried.');

    // The operator's dialog chooses destructive confirmation from the operation it opened on.
    if (input.retryAction !== previous.action) throw invalid('The failed operation changed. Reopen this account.');

    return { ...previous, state: 'queued', phase: 'Resuming', updated: now };
  }

  if (previous?.state === 'failed' && !['expire', 'remove'].includes(action)) throw invalid('Retry this job before changing the dataset.');

  const config = fresh || !previous ? input.config : previous.config;

  if (!config.activities && !config.recovery && !config.plans && !config.routes) throw invalid('Select at least one source.');
  const anchor = fresh || !previous ? today : previous.anchor;
  const through = fresh || !previous || action === 'refresh' ? today : previous.through;

  const expires = action === 'expire' ? now : !previous ? now + duration * DAY
    : action === 'extend' ? Math.max(now, previous.expires) + duration * DAY : previous.expires;

  if (through - anchor > (365 - config.history) * DAY) throw invalid('Reset to begin a new season.');

  const counts = fresh || !previous || action === 'refresh'
    ? countSources(athlete(uid, seed, anchor, config, through)) : previous.counts;

  if (counts.events > USAGE_LIMITS.free || counts.routes > ROUTE_USAGE_LIMITS.free) {
    throw invalid('Starter quota exceeded. Reset with a shorter history.');
  }

  if (action === 'refresh' && through === previous?.through) throw invalid('History already covers yesterday in UTC.');
  const state = action === 'expire' ? 'expired' : action === 'extend' ? 'ready' : 'queued';

  return { config, anchor, through, expires, counts, state,
    action: action === 'expire' && previous && !previous.verified ? previous.action : action, updated: now,
    phase: state === 'ready' ? 'Verified' : state === 'expired' ? 'Access ended' : 'Queued',
    completedFiles: fresh || !previous ? 0 : previous.completedFiles, verified: state === 'queued' ? null : previous?.verified ?? null };
}

async function list(after?: string): Promise<DemoResponse> {
  // A task can finish or remove the last account between pages. Only the UID is a stable cursor.
  const query = admin.firestore().collection('users')
    .where('demoAccount.state', 'in', ['queued', 'writing', 'ready', 'failed', 'expired'])
    .orderBy(FieldPath.documentId());

  const page = await (after ? query.startAfter(after) : query).limit(51).get();
  const docs = page.docs.slice(0, 50);

  if (!docs.length) return { rows: [], next: null };
  const accounts = await admin.auth().getUsers(docs.map(doc => ({ uid: doc.id })));

  const rows = docs.map(doc => ({ uid: doc.id, email: accounts.users.find(user => user.uid === doc.id)?.email ?? '',
    demo: doc.get('demoAccount') }));

  return { rows, next: page.size > 50 ? docs[49].id : null };
}

export async function manage(operator: string, raw: DemoRequest, dispatch: Dispatch, now = Date.now()): Promise<DemoResponse> {
  const parsed = command.safeParse(raw);

  if (!parsed.success) throw new HttpsError('invalid-argument', 'Invalid demo request.');
  const request: DemoRequest = parsed.data;

  if (request.mode === 'list') return list(request.after);
  const { uid, action } = request.selection;

  if (uid === operator) throw invalid('You cannot manage your own account.');
  const initial = action === 'populate';
  const { email, created } = await identity(uid);

  if (initial) await ensureEmpty(uid);
  const at = request.mode === 'preview' ? now : Number(request.token.split('.')[0]);

  if (at > now || now - at > 10 * 60000) throw invalid('Preview expired. Review again.');
  const run = randomUUID();
  const db = admin.firestore();

  const result = await db.runTransaction(async tx => {
    const { current, previous } = await checkAccount(tx, uid, created, initial);
    const seed = initial || action === 'reset' ? digest(uid + '/' + at).slice(0, 20) : current.get('seed');
    const demo = proposal(request.selection, previous, at, seed);

    const token = at + '.' + digest(JSON.stringify([operator, email, created, request.selection, VERSION,
      current.updateTime?.valueOf(), seed, demo]));

    if (request.mode === 'confirm') {
      if (previous && previous.expires > at && previous.expires <= now) throw invalid('This demo expired. Review again.');

      if (token !== request.token) throw invalid('Account or options changed. Preview again.');

      if (['remove', 'reset', 'expire'].includes(action) || previous && previous.expires <= now) await revoke(tx, uid, now);

      const patch = { purpose: 'admin-demo', uid, created, version: VERSION, run, seed, operator,
        state: demo.state, leaseUntil: 0, completedFiles: demo.completedFiles };

      if (initial) tx.set(current.ref, patch);
      else tx.update(current.ref, patch);
      const wake = demo.state === 'expired' ? FieldValue.delete() : demo.state === 'queued' ? now + 300000 : demo.expires;
      tx.update(owner(uid), { demoAccount: demo, demoWakeAt: wake });
      tx.create(current.ref.collection('history').doc(run), { action, operator, at, expires: demo.expires });
    }

    return { email, token, demo };
  }, request.mode === 'preview' ? { readOnly: true } : { readOnly: false });

  if (request.mode === 'confirm' && result.demo.state === 'queued') await dispatch({ uid, run });

  return result;
}
