import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { project, root, readLocalEnvironment } from './local.mjs';

Object.assign(process.env, readLocalEnvironment());

const require = createRequire(resolve(root, 'functions/package.json'));
const admin = require('firebase-admin');
const Stripe = require('stripe');
const { retireBasicAccount } = require('./lib/functions/src/stripe/basic-retirement');
const { productProjection, priceProjections, subscriptionProjection } = require('./lib/functions/src/stripe/billing/projections');
const { basicRetirementPath } = require('./lib/functions/src/stripe/complimentary-pro');
const { basicRetirementExpiry } = require('./lib/shared/complimentary-pro');
const { getUserRoleAndGracePeriod, hasProAccess } = require('./lib/functions/src/utils');
const { getAssistantQuotaStatus } = require('./lib/functions/src/assistant/quota');
const stripe = new Stripe(process.env.STRIPE_BILLING_KEY, { apiVersion: '2026-07-29.dahlia', timeout: 20_000 });
const app = admin.initializeApp({ projectId: project });
const db = app.firestore();
const auth = app.auth();
const deps = { db, auth, stripe, livemode: false };
const tag = 'QS1095-' + randomUUID();
const fixtures = [];

async function until(read, predicate, label, timeout = 60_000) {
  const end = Date.now() + timeout;

  do {
    const value = await read();

    if (predicate(value)) return value;
    await wait(400);
  } while (Date.now() < end);

  throw new Error('Timed out: ' + label);
}

async function makePlan(label, role, interval, amount) {
  const product = await stripe.products.create({
    name: tag + '-' + label, metadata: { firebaseRole: role },
    default_price_data: { currency: 'eur', recurring: { interval }, unit_amount: amount, tax_behavior: 'exclusive' },
  });

  const price = await stripe.prices.retrieve(product.default_price);
  assert.equal(product.livemode, false);
  assert.equal(price.livemode, false);

  for (const projection of [productProjection(product), ...priceProjections(price)]) {
    await db.doc(projection.path).set(projection.data);
  }

  return { product, price };
}

async function makeMember(label, plan, options = {}) {
  const uid = 'migration_' + randomUUID().replaceAll('-', '');
  const email = uid + '@example.com';
  const password = 'TestOnly-' + randomUUID();
  await auth.createUser({ uid, email, password, emailVerified: true });
  await auth.setCustomUserClaims(uid, { stripeRole: 'basic' });
  await db.doc(`users/${uid}`).set({ email, displayName: 'Synthetic Basic migration member' });

  const clock = options.clock ? await stripe.testHelpers.testClocks.create({
    frozen_time: Math.floor(Date.now() / 1000), name: tag + '-' + label,
  }) : null;

  const customer = await stripe.customers.create({
    email, metadata: { firebaseUID: uid }, ...(clock ? { test_clock: clock.id } : {}),
    address: { country: 'FI', postal_code: '00100', city: 'Helsinki', line1: 'Synthetic street 1' },
  });

  await db.doc(`customers/${uid}`).set({ stripeId: customer.id });
  const method = options.trialDays ? null : await stripe.paymentMethods.attach('pm_card_visa', { customer: customer.id });
  const trialEnd = options.trialDays ? Math.floor(Date.now() / 1000) + 86400 * options.trialDays : undefined;

  let sub = await stripe.subscriptions.create({
    customer: customer.id, items: [{ price: plan.price.id }],
    ...(method ? { default_payment_method: method.id, payment_behavior: 'error_if_incomplete' } : {}),
    ...(trialEnd ? { trial_end: trialEnd } : {}),
    metadata: {
      firebaseUID: uid,
      ...(options.gift ? { qs_gift_type: 'extension', qs_gift_access_until: String(trialEnd) } : {}),
    },
  });

  if (options.scheduled) sub = await stripe.subscriptions.update(sub.id, { cancel_at_period_end: true });
  assert.equal(sub.status, trialEnd ? 'trialing' : 'active');
  assert.equal(customer.livemode, false);

  if (trialEnd) assert.equal((await stripe.paymentMethods.list({ customer: customer.id, limit: 1 })).data.length, 0);
  const local = subscriptionProjection(db, uid, sub, [plan.product]);
  await db.doc(local.path).set(local.data);
  fixtures.push({ label, uid, email, password, customer, sub, clock, ref: db.doc(local.path) });
}

async function archive(plan) {
  const product = await stripe.products.update(plan.product.id, { active: false });
  const price = await stripe.prices.update(plan.price.id, { active: false });
  assert.equal(product.livemode, false);
  assert.equal(price.livemode, false);

  for (const projection of [productProjection(product), ...priceProjections(price)]) {
    await db.doc(projection.path).set(projection.data);
  }
}

async function exercise(fixture) {
  const { uid, customer, label, sub } = fixture;
  const statusRef = db.doc(`users/${uid}/system/status`);
  const start = Date.now();
  const paidThrough = Math.max(sub.items.data[0].current_period_end, sub.trial_end ?? 0) * 1000;
  const expected = basicRetirementExpiry(start, paidThrough);
  const invoicesBefore = await stripe.invoices.list({ customer: customer.id, limit: 20 });
  assert.deepEqual(await retireBasicAccount(deps, uid, false, start), { state: 'eligible', expiresAt: expected });
  assert.equal((await statusRef.get()).get('complimentaryProUntil'), undefined);
  const mailBefore = await db.collection('mail').where('uid', '==', uid).get();
  const cancel = stripe.subscriptions.cancel.bind(stripe.subscriptions);

  if (label === 'monthly') {
    stripe.subscriptions.cancel = async () => { throw new Error('Synthetic connection failure before cancel'); };

    try {
      const partial = await retireBasicAccount(deps, uid, true, start);
      assert.equal(partial.state, 'held');
      assert.equal((await stripe.subscriptions.retrieve(sub.id)).status, 'active');
      assert.equal((await getUserRoleAndGracePeriod(uid)).role, 'pro');
      assert.deepEqual(await retireBasicAccount(deps, uid, true, start), { state: 'held', reason: 'cancellation_in_progress' });
      await db.doc(basicRetirementPath(uid)).update({ leaseUntil: start - 1 });
    } finally { stripe.subscriptions.cancel = cancel; }
  }

  if (label === 'yearly') {
    stripe.subscriptions.cancel = async (...args) => {
      await cancel(...args);
      throw new Error('Synthetic lost response after cancel');
    };
  }

  try {
    assert.deepEqual(await retireBasicAccount(deps, uid, true, start), { state: 'complete', expiresAt: expected });
  } finally { stripe.subscriptions.cancel = cancel; }

  assert.deepEqual(await retireBasicAccount(deps, uid, true, start), { state: 'complete', expiresAt: expected });
  assert.equal((await stripe.subscriptions.retrieve(sub.id)).status, 'canceled');
  assert.equal((await getUserRoleAndGracePeriod(uid)).role, 'pro');
  // Wait for the Firestore subscription trigger to reconcile the Stripe claim.
  await until(() => auth.getUser(uid), user => user.customClaims?.stripeRole === 'free', 'cancellation claim reconciliation');
  assert.equal((await getUserRoleAndGracePeriod(uid)).role, 'pro');
  assert.equal((await statusRef.get()).get('gracePeriodUntil'), undefined);
  assert.equal((await statusRef.get()).get('complimentaryProUntil'), expected);
  const quota = await getAssistantQuotaStatus(uid);
  assert.equal(quota.role, 'pro');
  assert.equal(quota.limit, 100);
  assert.equal(quota.isEligible, true);
  assert.equal(await hasProAccess(uid), true);
  const mailAfter = await db.collection('mail').where('uid', '==', uid).get();
  assert.equal(mailAfter.size, mailBefore.size, 'The retirement does not send an ordinary cancellation notice');
  const invoices = await stripe.invoices.list({ customer: customer.id, limit: 20 });
  assert.deepEqual(invoices.data.map(i => [i.id, i.amount_paid]), invoicesBefore.data.map(i => [i.id, i.amount_paid]));
  console.log(`Verified ${label}: fixed expiry, preserved billing history, no new invoice, stable rerun.`);
}

async function replayCancellation(fixture) {
  const event = await until(async () => (await stripe.events.list({ type: 'customer.subscription.deleted', limit: 25 }))
    .data.find(e => e.data.object.id === fixture.sub.id), Boolean, 'Stripe cancellation event');

  const payload = JSON.stringify(event);
  const signature = stripe.webhooks.generateTestHeaderString({ payload, secret: process.env.STRIPE_BILLING_WEBHOOK_SECRET });

  const response = await fetch(`http://127.0.0.1:5101/${project}/europe-west3/stripeBillingWebhook`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Stripe-Signature': signature }, body: payload,
  });

  assert.equal(response.status, 200);
  const jobs = await db.collection('stripeBillingJobs').where('uid', '==', fixture.uid).get();
  const selected = jobs.docs.find(job => job.get('event.eventId') === event.id);
  assert.ok(selected);
  await until(() => selected.ref.get(), job => ['done', 'skipped'].includes(job.get('state')), 'cancellation webhook reconciliation');
  assert.equal((await getUserRoleAndGracePeriod(fixture.uid)).role, 'pro');
  console.log('Verified Stripe cancellation webhook replay preserves Pro access.');
}

async function exerciseExpiry(fixture, pro) {
  const { uid, clock, customer, sub } = fixture;
  const before = await stripe.invoices.list({ customer: customer.id, limit: 20 });
  await stripe.testHelpers.testClocks.advance(clock.id, { frozen_time: sub.items.data[0].current_period_end + 86400 });
  await until(() => stripe.testHelpers.testClocks.retrieve(clock.id), c => c.status === 'ready', 'original renewal date');
  const after = await stripe.invoices.list({ customer: customer.id, limit: 20 });
  assert.deepEqual(after.data.map(i => [i.id, i.amount_paid]), before.data.map(i => [i.id, i.amount_paid]));
  // Advance only the emulator's grant for the access check. The operator never
  // edits an expiry after committing it.
  await db.doc(`users/${uid}/system/status`).update({ complimentaryProUntil: Date.now() - 1 });
  assert.equal((await getUserRoleAndGracePeriod(uid)).role, 'free');
  assert.equal((await getAssistantQuotaStatus(uid)).limit, 20);
  assert.equal(await hasProAccess(uid), false);
  const statusRef = db.doc(`users/${uid}/system/status`);
  const previousClaimUpdate = (await statusRef.get()).get('claimsUpdatedAt')?.toMillis() ?? 0;
  const earlier = admin.firestore.Timestamp.fromMillis(Date.now() - 172_800_000);
  await db.doc(`customers/${uid}/subscriptions/sub_legacy_replay`).set({
    role: 'basic', status: 'canceled', created: earlier, ended_at: earlier, current_period_end: earlier,
  });
  await until(() => statusRef.get(),
    snapshot => (snapshot.get('claimsUpdatedAt')?.toMillis() ?? 0) > previousClaimUpdate,
    'historical cancellation replay');
  assert.equal((await statusRef.get()).get('gracePeriodUntil'), undefined);
  assert.equal(await hasProAccess(uid), false);

  const tokenReply = await fetch('http://127.0.0.1:9191/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-key', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: fixture.email, password: fixture.password, returnSecureToken: true }),
  });

  assert.equal(tokenReply.status, 200);
  const { idToken } = await tokenReply.json();
  const id = randomUUID().replaceAll('-', '');
  const docPath = `customers/${uid}/checkout_sessions/${id}`;

  const request = await fetch(`http://127.0.0.1:8181/v1/projects/${project}/databases/(default)/documents/${docPath}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + idToken },
    body: JSON.stringify({ fields: {
      price: { stringValue: pro.price.id }, mode: { stringValue: 'subscription' },
      success_url: { stringValue: 'http://127.0.0.1:4210/payment/success' },
      cancel_url: { stringValue: 'http://127.0.0.1:4210/payment/cancel' },
      allow_promotion_codes: { booleanValue: true },
      automatic_tax: { mapValue: { fields: { enabled: { booleanValue: true } } } },
      metadata: { mapValue: { fields: { firebaseUID: { stringValue: uid } } } },
    } }),
  });

  assert.equal(request.status, 200);
  const result = await until(() => db.doc(docPath).get(), doc => !!doc.get('sessionId') || !!doc.get('error'), 'deliberate Pro checkout');
  assert.ok(result.get('sessionId'), 'Pro Checkout should open after the grant expires');
  const session = await stripe.checkout.sessions.retrieve(result.get('sessionId'));
  assert.equal(session.status, 'open');
  assert.equal(session.livemode, false);
  await stripe.checkout.sessions.expire(session.id);
  console.log('Verified zero renewal invoices, Starter at expiry, and a deliberate test Pro Checkout after expiry.');
}

try {
  assert.equal((await stripe.balance.retrieve()).livemode, false);
  const endpoints = await stripe.webhookEndpoints.list({ limit: 100 });
  assert.ok(!endpoints.has_more && endpoints.data.every(endpoint => endpoint.status === 'disabled' && endpoint.livemode === false));
  await db.doc('configuration/stripeBilling').set({
    owner: 'native', requestsEnabled: true, webhooksEnabled: true, nativeSince: admin.firestore.Timestamp.fromMillis(1),
  });
  const monthly = await makePlan('monthly', 'basic', 'month', 99);
  const yearly = await makePlan('yearly', 'basic', 'year', 999);
  const pro = await makePlan('pro', 'pro', 'month', 299);
  await makeMember('monthly', monthly, { clock: true });
  await makeMember('yearly', yearly);
  await makeMember('trialing', monthly, { trialDays: 7 });
  await makeMember('gifted', monthly, { trialDays: 45, gift: true });
  await makeMember('scheduled-cancel', monthly, { scheduled: true });
  await makeMember('pending-billing', monthly);
  const hold = fixtures.pop();
  await stripe.invoices.create({ customer: hold.customer.id, auto_advance: false });
  await archive(monthly);
  await archive(yearly);
  assert.deepEqual(await retireBasicAccount(deps, hold.uid, true), { state: 'held', reason: 'pending_checkout_or_billing' });
  assert.equal((await db.doc(`users/${hold.uid}/system/status`).get()).get('complimentaryProUntil'), undefined);
  assert.equal((await stripe.subscriptions.retrieve(hold.sub.id)).status, 'active');
  console.log('Verified pending billing is held without granting Pro or canceling Basic.');

  for (const fixture of fixtures) await exercise(fixture);
  await replayCancellation(fixtures[0]);
  await exerciseExpiry(fixtures[0], pro);
} catch (error) {
  if (error.type?.startsWith('Stripe')) console.error('Stripe fixture failed:', error.type, error.code, error.param);
  else console.error(error.name, error.message?.split('\n')[0]);
  process.exitCode = 1;
} finally { await app.delete(); }
