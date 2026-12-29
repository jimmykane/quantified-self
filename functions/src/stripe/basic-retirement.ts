import { randomUUID } from 'node:crypto';
import type { Auth } from 'firebase-admin/auth';
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import type Stripe from 'stripe';
import { basicRetirementExpiry, hasComplimentaryPro } from '../../../shared/complimentary-pro';
import { getUserDeletionGuardState, getUserDeletionGuardStateInTransaction } from '../shared/user-deletion-guard';
import { ADMIN_SUBSCRIPTION_GIFT_METADATA } from '../admin/shared/subscription-gift.logic';
import { billingControl, stripeId } from './billing/model';
import { subscriptionProjection } from './billing/projections';
import { getTimestampMillis } from './subscription-state';
import { basicRetirementPath } from './complimentary-pro';

interface RetirementDependencies {
    db: Firestore;
    auth: Auth;
    stripe: Stripe;
    livemode: boolean;
}

interface OriginalTerms {
    accessEnd: number;
    customerId: string;
    subscriptionId: string;
    priceId: string;
    productId: string;
    status: string;
    invoiceId: string | null;
    periodEnd: number;
    trialEnd: number | null;
    cancelAt: number | null;
    cancelAtPeriodEnd: boolean;
}

interface RetirementJournal {
    terms: OriginalTerms;
    startedAt: number;
    expiresAt: number;
    completed: boolean;
    lease?: string;
    leaseUntil?: number;
}

export type BasicRetirementResult =
    | { state: 'eligible' | 'resume' | 'complete'; expiresAt: number }
    | { state: 'held'; reason: string };

const CANCELLATION_LEASE_MS = 2 * 60 * 1000;

class RetirementHold extends Error {}

function requireSafe(condition: unknown, reason: string): asserts condition {
    if (!condition) throw new RetirementHold(reason);
}

function assertCustomer(customer: Stripe.Customer | Stripe.DeletedCustomer, uid: string, livemode: boolean) {
    requireSafe(!customer.deleted && customer.livemode === livemode, 'customer_mode_or_deletion');
    const owners = [customer.metadata.firebaseUID, customer.metadata.linkedToUid].filter(Boolean);
    requireSafe(owners.length && owners.every(owner => owner === uid), 'stripe_owner_mismatch');
}

async function assertNoPendingBilling(stripe: Stripe, customer: string) {
    const [open, draft, pending, sessions] = await Promise.all([
        stripe.invoices.list({ customer, status: 'open', limit: 1 }),
        stripe.invoices.list({ customer, status: 'draft', limit: 1 }),
        stripe.invoiceItems.list({ customer, pending: true, limit: 1 }),
        stripe.checkout.sessions.list({ customer, status: 'open', limit: 1 }),
    ]);

    requireSafe(!open.data.length && !draft.data.length && !pending.data.length && !sessions.data.length,
        'pending_checkout_or_billing');
}

async function inspect(deps: RetirementDependencies, uid: string, now: number): Promise<OriginalTerms> {
    const { db, stripe, auth } = deps;

    const [binding, guard, control, status, account, giftLock] = await Promise.all([
        db.doc(`customers/${uid}`).get(),
        getUserDeletionGuardState(db, uid),
        db.doc('configuration/stripeBilling').get(),
        db.doc(`users/${uid}/system/status`).get(),
        db.doc(`stripeBillingAccounts/${uid}`).get(),
        db.doc(`users/${uid}/adminSubscriptionGiftState/lock`).get(),
    ]);

    const cid = stripeId(binding.get('stripeId'));
    requireSafe(cid && (!account.get('customerId') || account.get('customerId') === cid), 'missing_or_conflicting_binding');
    requireSafe(!guard.shouldSkip && !account.get('deleting') && billingControl(control.data()).owner === 'native',
        'missing_deleting_or_unmanaged_account');
    requireSafe(!giftLock.exists || giftLock.get('status') === 'idle', 'unfinished_gift');
    requireSafe(!status.get('basicRetirementCompleted'), 'existing_retirement');

    const [owners, user, customer, subscriptions, schedules] = await Promise.all([
        db.collection('customers').where('stripeId', '==', cid).limit(2).get(),
        auth.getUser(uid),
        stripe.customers.retrieve(cid),
        stripe.subscriptions.list({ customer: cid, limit: 100 }),
        stripe.subscriptionSchedules.list({ customer: cid, limit: 100 }),
    ]);

    requireSafe(owners.size === 1 && owners.docs[0].id === uid, 'duplicate_binding');
    requireSafe(!user.disabled && user.customClaims?.stripeRole === 'basic', 'unexpected_auth_role');
    assertCustomer(customer, uid, deps.livemode);
    requireSafe(!subscriptions.has_more && !schedules.has_more
        && !schedules.data.some(schedule => ['not_started', 'active'].includes(schedule.status)),
    'ambiguous_schedules_or_subscriptions');
    const open = subscriptions.data.filter(subscription => !['canceled', 'incomplete_expired'].includes(subscription.status));
    requireSafe(open.length === 1, 'unexpected_subscription_count');
    const [subscription] = open;
    requireSafe(subscription.livemode === deps.livemode && stripeId(subscription.customer) === cid, 'stripe_subscription_mismatch');
    requireSafe(['active', 'trialing'].includes(subscription.status) && !subscription.pending_update
        && !subscription.pause_collection && !subscription.schedule, 'subscription_state_requires_review');
    requireSafe([subscription.metadata.firebaseUID, subscription.metadata.linkedToUid].every(owner => !owner || owner === uid),
        'stripe_owner_mismatch');
    requireSafe(!subscription.items.has_more && subscription.items.data.length === 1, 'unexpected_subscription_items');
    const [item] = subscription.items.data;
    const productId = stripeId(item.price.product);
    requireSafe(productId, 'missing_product');

    const [product, projection, localActive] = await Promise.all([
        stripe.products.retrieve(productId),
        binding.ref.collection('subscriptions').doc(subscription.id).get(),
        binding.ref.collection('subscriptions').where('status', 'in', ['active', 'trialing']).limit(2).get(),
        assertNoPendingBilling(stripe, cid),
    ]);

    requireSafe(product.livemode === deps.livemode && product.metadata.firebaseRole === 'basic'
        && !product.active && !item.price.active && item.price.type === 'recurring', 'not_a_retired_basic_price');
    const periodEnd = item.current_period_end * 1000;
    const trialEnd = subscription.trial_end === null ? null : subscription.trial_end * 1000;
    const cancelAt = subscription.cancel_at === null ? null : subscription.cancel_at * 1000;
    requireSafe(localActive.size === 1 && localActive.docs[0].id === subscription.id && projection.get('role') === 'basic'
        && projection.get('status') === subscription.status
        && projection.get('price')?.id === item.price.id
        && getTimestampMillis(projection.get('current_period_end')) === periodEnd
        && (subscription.status !== 'trialing' || getTimestampMillis(projection.get('trial_end')) === trialEnd)
        && getTimestampMillis(projection.get('cancel_at')) === cancelAt
        && (projection.get('cancel_at_period_end') === true) === subscription.cancel_at_period_end,
    'subscription_projection_mismatch');

    const gift = subscription.metadata[ADMIN_SUBSCRIPTION_GIFT_METADATA.accessUntil];
    const giftEnd = gift ? Number(gift) * 1000 : 0;
    requireSafe(Number.isSafeInteger(giftEnd) && giftEnd >= 0, 'unverified_gift_end');
    const naturalEnd = Math.max(periodEnd, subscription.status === 'trialing' ? trialEnd ?? 0 : 0, giftEnd);
    const accessEnd = Math.min(naturalEnd, cancelAt ?? Infinity);
    requireSafe(Number.isSafeInteger(accessEnd) && accessEnd > now, 'access_already_ended');

    return { accessEnd, customerId: cid, subscriptionId: subscription.id, priceId: item.price.id, productId,
        status: subscription.status, invoiceId: stripeId(subscription.latest_invoice), periodEnd, trialEnd, cancelAt,
        cancelAtPeriodEnd: subscription.cancel_at_period_end };
}

async function grant(deps: RetirementDependencies, uid: string, terms: OriginalTerms, now: number): Promise<RetirementJournal> {
    const { db } = deps;
    const ref = db.doc(basicRetirementPath(uid));
    const status = db.doc(`users/${uid}/system/status`);

    return db.runTransaction(async tx => {
        const [guard, existing, currentStatus, binding, projection] = await Promise.all([
            getUserDeletionGuardStateInTransaction(db, tx, uid),
            tx.get(ref), tx.get(status), tx.get(db.doc(`customers/${uid}`)),
            tx.get(db.doc(`customers/${uid}/subscriptions/${terms.subscriptionId}`)),
        ]);

        requireSafe(!guard.shouldSkip && binding.get('stripeId') === terms.customerId, 'account_changed');

        if (existing.exists) return existing.data() as RetirementJournal;
        requireSafe(!currentStatus.get('complimentaryProUntil') && projection.get('status') === terms.status
            && projection.get('role') === 'basic' && getTimestampMillis(projection.get('current_period_end')) === terms.periodEnd,
        'account_changed');
        const journal = { terms, startedAt: now, expiresAt: basicRetirementExpiry(now, terms.accessEnd), completed: false };
        tx.create(ref, journal);
        tx.set(status, {
            complimentaryProUntil: journal.expiresAt,
            gracePeriodUntil: FieldValue.delete(),
            scheduledGracePeriodUntil: FieldValue.delete(),
        }, { merge: true });

        return journal;
    });
}

async function leaseCancellation(deps: RetirementDependencies, uid: string, journal: RetirementJournal, now: number): Promise<string> {
    const { db } = deps;
    const ref = db.doc(basicRetirementPath(uid));
    const lease = randomUUID();
    await db.runTransaction(async tx => {
        const [guard, current, status, binding] = await Promise.all([
            getUserDeletionGuardStateInTransaction(db, tx, uid),
            tx.get(ref), tx.get(db.doc(`users/${uid}/system/status`)), tx.get(db.doc(`customers/${uid}`)),
        ]);

        requireSafe(!guard.shouldSkip && binding.get('stripeId') === journal.terms.customerId, 'account_changed');
        requireSafe(current.get('completed') === false && current.get('terms.subscriptionId') === journal.terms.subscriptionId
            && (current.get('leaseUntil') ?? 0) <= now, 'cancellation_in_progress');
        requireSafe(status.get('complimentaryProUntil') === journal.expiresAt && hasComplimentaryPro(status.data(), now),
            'grant_not_confirmed');
        tx.update(ref, { lease, leaseUntil: now + CANCELLATION_LEASE_MS });
    });

    return lease;
}

async function cancelAndReconcile(deps: RetirementDependencies, uid: string, journal: RetirementJournal, now: number) {
    const { db, stripe } = deps;
    const { terms } = journal;
    const ref = db.doc(basicRetirementPath(uid));
    const lease = await leaseCancellation(deps, uid, journal, now);
    let canceled = await stripe.subscriptions.retrieve(terms.subscriptionId);

    if (canceled.status !== 'canceled') {
        const current = await inspect(deps, uid, now);
        requireSafe(JSON.stringify(current) === JSON.stringify(terms), 'terms_changed_after_grant');

        const [guard, currentLease, currentStatus] = await Promise.all([
            getUserDeletionGuardState(db, uid), ref.get(), db.doc(`users/${uid}/system/status`).get(),
        ]);

        requireSafe(!guard.shouldSkip && currentLease.get('lease') === lease && currentLease.get('leaseUntil') > Date.now()
            && currentStatus.get('complimentaryProUntil') === journal.expiresAt && hasComplimentaryPro(currentStatus.data()),
        'cancellation_lease_or_grant_unavailable');

        try {
            canceled = await stripe.subscriptions.cancel(terms.subscriptionId, { invoice_now: false, prorate: false });
        } catch {
            // A lost response can follow a successful DELETE. Read back the original
            // subscription; an unverified outcome retains the grant and the lease.
            canceled = await stripe.subscriptions.retrieve(terms.subscriptionId);
        }
    }

    requireSafe(canceled.livemode === deps.livemode && canceled.status === 'canceled'
        && stripeId(canceled.customer) === terms.customerId && stripeId(canceled.latest_invoice) === terms.invoiceId,
    'unverified_cancellation_or_invoice');

    const [product, invoices] = await Promise.all([
        stripe.products.retrieve(terms.productId),
        stripe.invoices.list({ customer: terms.customerId, created: { gte: Math.floor(journal.startedAt / 1000) }, limit: 100 }),
        assertNoPendingBilling(stripe, terms.customerId),
    ]);

    requireSafe(!invoices.has_more && invoices.data.every(invoice => invoice.id === terms.invoiceId),
        'unexpected_invoice_after_grant');
    const projection = subscriptionProjection(db, uid, canceled, [product]);
    await db.runTransaction(async tx => {
        const [guard, current, binding, status] = await Promise.all([
            getUserDeletionGuardStateInTransaction(db, tx, uid),
            tx.get(ref), tx.get(db.doc(`customers/${uid}`)), tx.get(db.doc(`users/${uid}/system/status`)),
        ]);

        requireSafe(!guard.shouldSkip && current.get('lease') === lease && binding.get('stripeId') === terms.customerId
            && status.get('complimentaryProUntil') === journal.expiresAt, 'account_changed');
        tx.set(db.doc(projection.path), projection.data, { merge: true });
        tx.update(status.ref, { basicRetirementCompleted: true });
        tx.update(ref, { completed: true, lease: FieldValue.delete(), leaseUntil: FieldValue.delete() });
    });
}

export async function retireBasicAccount(deps: RetirementDependencies, uid: string, execute: boolean, now = Date.now()): Promise<BasicRetirementResult> {
    requireSafe(/^[A-Za-z0-9_-]{1,128}$/.test(uid), 'invalid_account');

    try {
        const stored = await deps.db.doc(basicRetirementPath(uid)).get();
        let journal = stored.data() as RetirementJournal | undefined;

        if (journal?.completed) return { state: 'complete', expiresAt: journal.expiresAt };

        if (journal && !execute) return { state: 'resume', expiresAt: journal.expiresAt };

        if (!journal) {
            const terms = await inspect(deps, uid, now);

            if (!execute) return { state: 'eligible', expiresAt: basicRetirementExpiry(now, terms.accessEnd) };
            journal = await grant(deps, uid, terms, now);
        }

        if (!journal.completed) await cancelAndReconcile(deps, uid, journal, now);

        return { state: 'complete', expiresAt: journal.expiresAt };
    } catch (error) {
        return { state: 'held', reason: error instanceof RetirementHold ? error.message : 'unverified_external_outcome' };
    }
}
