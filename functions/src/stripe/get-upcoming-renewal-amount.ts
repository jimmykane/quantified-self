import { onCall, HttpsError } from 'firebase-functions/v2/https';
import * as admin from 'firebase-admin';
import * as logger from 'firebase-functions/logger';
import { ALLOWED_CORS_ORIGINS, enforceAppCheck } from '../shared/callable-policy';
import { getStripe } from './client';
import { FUNCTIONS_MANIFEST } from '../../../shared/functions-manifest';
import type { UpcomingRenewalAmountResult } from '../../../shared/stripe-renewal';
import { FUNCTION_SECRET_BINDINGS } from '../secrets';

type SubscriptionDocument = {
    role?: unknown;
    id?: unknown;
    subscription?: unknown;
    stripeSubscriptionId?: unknown;
    created?: unknown;
    current_period_end?: unknown;
};

type SubscriptionCandidate = {
    subscriptionId: string;
    createdAt: Date | null;
    periodEnd: Date | null;
};

type UpcomingInvoiceShape = {
    amount_due?: unknown;
    subtotal?: unknown;
    currency?: unknown;
};

type StripeInvoicesApi = {
    createPreview: (params: { subscription: string }) => Promise<UpcomingInvoiceShape>;
};

type StripeCouponShape = {
    deleted?: unknown;
    duration?: unknown;
};

type StripeDiscountShape = string | {
    deleted?: unknown;
    source?: {
        coupon?: string | StripeCouponShape | null;
    };
};

type StripeSubscriptionShape = {
    discounts?: StripeDiscountShape[];
    items?: {
        data?: Array<{
            discounts?: StripeDiscountShape[];
        }>;
    };
};

type StripeSubscriptionsApi = {
    retrieve: (subscriptionId: string, options?: unknown) => Promise<StripeSubscriptionShape>;
};

type StripeCouponsApi = {
    retrieve: (couponId: string) => Promise<StripeCouponShape>;
};

async function hasLongRunningDiscount(
    discounts: StripeDiscountShape[],
    couponsApi: StripeCouponsApi,
): Promise<boolean> {
    for (const discount of discounts) {
        if (typeof discount === 'string' || discount.deleted === true) {
            continue;
        }

        const coupon = discount.source?.coupon;

        if (!coupon) {
            continue;
        }

        const resolvedCoupon = typeof coupon === 'string'
            ? await couponsApi.retrieve(coupon)
            : coupon;

        if (resolvedCoupon.deleted === true) {
            continue;
        }

        if (resolvedCoupon.duration === 'forever' || resolvedCoupon.duration === 'repeating') {
            return true;
        }
    }

    return false;
}

function normalizeToDate(value: unknown): Date | null {
    if (!value) {
        return null;
    }

    if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? null : value;
    }

    if (typeof value === 'number') {
        const isMilliseconds = value > 1_000_000_000_000;
        const date = new Date(isMilliseconds ? value : value * 1000);

        return Number.isNaN(date.getTime()) ? null : date;
    }

    if (typeof value === 'string') {
        const parsed = new Date(value);

        return Number.isNaN(parsed.getTime()) ? null : parsed;
    }

    if (typeof value === 'object') {
        const maybeTimestamp = value as {
            toDate?: () => Date;
            seconds?: number;
            _seconds?: number;
        };

        if (typeof maybeTimestamp.toDate === 'function') {
            const date = maybeTimestamp.toDate();

            return Number.isNaN(date.getTime()) ? null : date;
        }

        const seconds = typeof maybeTimestamp.seconds === 'number'
            ? maybeTimestamp.seconds
            : (typeof maybeTimestamp._seconds === 'number' ? maybeTimestamp._seconds : undefined);

        if (seconds !== undefined) {
            const date = new Date(seconds * 1000);

            return Number.isNaN(date.getTime()) ? null : date;
        }
    }

    return null;
}

function isLikelyStripeSubscriptionId(value: string): boolean {
    return value.startsWith('sub_');
}

function resolveSubscriptionId(documentId: string, data: SubscriptionDocument): string | null {
    const candidateValues: unknown[] = [data.id, data.subscription, data.stripeSubscriptionId, documentId];

    for (const candidate of candidateValues) {
        if (typeof candidate !== 'string') {
            continue;
        }

        const trimmed = candidate.trim();

        if (trimmed && isLikelyStripeSubscriptionId(trimmed)) {
            return trimmed;
        }
    }

    return null;
}

function pickPrimarySubscription(candidates: SubscriptionCandidate[]): SubscriptionCandidate | null {
    if (!candidates.length) {
        return null;
    }

    return candidates.sort((a, b) => {
        const aCreated = a.createdAt ? a.createdAt.getTime() : Number.NEGATIVE_INFINITY;
        const bCreated = b.createdAt ? b.createdAt.getTime() : Number.NEGATIVE_INFINITY;

        if (aCreated !== bCreated) {
            return bCreated - aCreated;
        }

        const aPeriodEnd = a.periodEnd ? a.periodEnd.getTime() : 0;
        const bPeriodEnd = b.periodEnd ? b.periodEnd.getTime() : 0;

        if (aPeriodEnd !== bPeriodEnd) {
            return bPeriodEnd - aPeriodEnd;
        }

        return b.subscriptionId.localeCompare(a.subscriptionId);
    })[0];
}

function isNoUpcomingInvoiceError(error: unknown): boolean {
    const errorCode = typeof (error as { code?: unknown })?.code === 'string'
        ? (error as { code: string }).code
        : '';

    if (errorCode === 'invoice_upcoming_none') {
        return true;
    }

    const errorMessage = typeof (error as { message?: unknown })?.message === 'string'
        ? (error as { message: string }).message.toLowerCase()
        : '';

    return errorMessage.includes('no upcoming invoice');
}

async function fetchUpcomingInvoicePreview(
    invoicesApi: StripeInvoicesApi,
    subscriptionId: string
): Promise<UpcomingInvoiceShape> {
    return invoicesApi.createPreview({ subscription: subscriptionId });
}

async function resolveNextPaymentAmountForZeroDueInvoice(
    subscriptionsApi: StripeSubscriptionsApi,
    couponsApi: StripeCouponsApi,
    subscriptionId: string,
    upcomingInvoice: UpcomingInvoiceShape
): Promise<number> {
    const subtotal = typeof upcomingInvoice.subtotal === 'number'
        ? upcomingInvoice.subtotal
        : null;

    if (subtotal === null || subtotal <= 0) {
        return 0;
    }

    try {
        const subscription = await subscriptionsApi.retrieve(subscriptionId, {
            expand: ['discounts.source.coupon', 'items.data.discounts']
        });

        if (await hasLongRunningDiscount(subscription.discounts || [], couponsApi)) {
            return 0;
        }

        const subscriptionItems = subscription.items?.data || [];

        if (subscriptionItems.length > 0) {
            const itemCoverage = await Promise.all(subscriptionItems.map(item =>
                hasLongRunningDiscount(item.discounts || [], couponsApi)
            ));

            if (itemCoverage.every(Boolean)) {
                return 0;
            }
        }
    } catch (error) {
        logger.warn('[getUpcomingRenewalAmount] Could not inspect subscription discount while resolving zero-due invoice.', {
            subscriptionId,
            error
        });
    }

    return Math.round(subtotal);
}

export const getUpcomingRenewalAmount = onCall({
    region: FUNCTIONS_MANIFEST.getUpcomingRenewalAmount.region,
    secrets: FUNCTION_SECRET_BINDINGS.getUpcomingRenewalAmount,
    memory: '512MiB',
    cors: ALLOWED_CORS_ORIGINS
}, async (request): Promise<UpcomingRenewalAmountResult> => {
    if (!request.auth) {
        throw new HttpsError('unauthenticated', 'The function must be called while authenticated.');
    }

    enforceAppCheck(request);

    const uid = request.auth.uid;

    try {
        const subscriptionsSnapshot = await admin.firestore()
            .collection(`customers/${uid}/subscriptions`)
            .where('status', 'in', ['active', 'trialing'])
            .orderBy('created', 'desc')
            .limit(25)
            .get();

        if (subscriptionsSnapshot.empty) {
            return { status: 'no_upcoming_charge' };
        }

        const candidates: SubscriptionCandidate[] = subscriptionsSnapshot.docs
            .map((subscriptionDoc) => {
                const subscriptionData = subscriptionDoc.data() as SubscriptionDocument;

                if (subscriptionData.role === 'basic') return null;
                const subscriptionId = resolveSubscriptionId(subscriptionDoc.id, subscriptionData);

                if (!subscriptionId) {
                    return null;
                }

                return {
                    subscriptionId,
                    createdAt: normalizeToDate(subscriptionData.created),
                    periodEnd: normalizeToDate(subscriptionData.current_period_end)
                };
            })
            .filter((candidate): candidate is SubscriptionCandidate => candidate !== null);

        const primarySubscription = pickPrimarySubscription(candidates);

        if (!primarySubscription) {
            logger.error('[getUpcomingRenewalAmount] Could not resolve Stripe subscription id.', {
                uid,
                subscriptionDocIds: subscriptionsSnapshot.docs.map((doc) => doc.id)
            });

            return { status: 'unavailable' };
        }

        const subscriptionId = primarySubscription.subscriptionId;

        const stripe = await getStripe();
        const invoicesApi = stripe.invoices as unknown as StripeInvoicesApi;
        const subscriptionsApi = stripe.subscriptions as unknown as StripeSubscriptionsApi;
        const couponsApi = stripe.coupons as unknown as StripeCouponsApi;

        try {
            const upcomingInvoice = await fetchUpcomingInvoicePreview(invoicesApi, subscriptionId);

            let amountDue = typeof upcomingInvoice.amount_due === 'number'
                ? upcomingInvoice.amount_due
                : null;

            const currency = typeof upcomingInvoice.currency === 'string'
                ? upcomingInvoice.currency.trim()
                : '';

            if (amountDue === null || !currency) {
                logger.error('[getUpcomingRenewalAmount] Stripe upcoming invoice missing amount_due or currency.', {
                    uid,
                    subscriptionId
                });

                return { status: 'unavailable' };
            }

            if (amountDue <= 0) {
                amountDue = await resolveNextPaymentAmountForZeroDueInvoice(
                    subscriptionsApi,
                    couponsApi,
                    subscriptionId,
                    upcomingInvoice
                );
            }

            return {
                status: 'ready',
                amountMinor: Math.round(amountDue),
                currency: currency.toUpperCase()
            };
        } catch (error) {
            if (isNoUpcomingInvoiceError(error)) {
                return { status: 'no_upcoming_charge' };
            }

            logger.error('[getUpcomingRenewalAmount] Stripe upcoming invoice lookup failed.', {
                uid,
                subscriptionId,
                error
            });

            return { status: 'unavailable' };
        }
    } catch (error) {
        logger.error('[getUpcomingRenewalAmount] Failed to fetch renewal amount.', { uid, error });

        return { status: 'unavailable' };
    }
});
