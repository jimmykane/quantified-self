import { resolveBillingTrialDays, type BillingTrialPolicy } from '@shared/billing-trial-policy';
import { isProSubscriptionOffer } from '@shared/subscription-offer';
import type { StripePrice, StripeProduct } from './app.payment.service';

/** Groups the saleable Pro offers across the Stripe products for each billing interval. */
export function transformProductsForPricing(products: StripeProduct[]): StripeProduct[] {
    const proProducts = products.filter(product => product.active && isProSubscriptionOffer(product.metadata));

    const prices = sortRecurringPrices(proProducts.flatMap(product => (product.prices ?? [])
        .filter(price => isPaidRecurringPrice(price) && isProSubscriptionOffer(product.metadata, price.metadata))));

    if (prices.length === 0) {
        return [];
    }

    const [product] = proProducts;

    return [{ ...product, name: 'Pro', role: 'pro', metadata: { ...product.metadata, role: 'pro' }, prices }];
}

function sortRecurringPrices(prices: StripePrice[]): StripePrice[] {
    const seenPriceIds = new Set<string>();
    const intervalOrder: Record<string, number> = { month: 1, year: 2 };

    return prices
        .filter(price => {
            if (!price?.id || seenPriceIds.has(price.id)) {
                return false;
            }

            seenPriceIds.add(price.id);

            return true;
        })
        .sort((left, right) => {
            const leftInterval = left.recurring?.interval ?? left.interval ?? '';
            const rightInterval = right.recurring?.interval ?? right.interval ?? '';
            const intervalDelta = (intervalOrder[leftInterval] ?? 99) - (intervalOrder[rightInterval] ?? 99);

            if (intervalDelta !== 0) {
                return intervalDelta;
            }

            const leftCount = left.recurring?.interval_count ?? left.interval_count ?? 1;
            const rightCount = right.recurring?.interval_count ?? right.interval_count ?? 1;

            if (leftCount !== rightCount) {
                return leftCount - rightCount;
            }

            const leftAmount = typeof left.unit_amount === 'number' ? left.unit_amount : Number.MAX_SAFE_INTEGER;
            const rightAmount = typeof right.unit_amount === 'number' ? right.unit_amount : Number.MAX_SAFE_INTEGER;

            if (leftAmount !== rightAmount) {
                return leftAmount - rightAmount;
            }

            return left.id.localeCompare(right.id);
        });
}

function isPaidRecurringPrice(price: StripePrice): boolean {
    if (price.type !== 'recurring') {
        return false;
    }

    const interval = price.recurring?.interval ?? price.interval;

    return price.active
        && (interval === 'month' || interval === 'year')
        && typeof price.unit_amount === 'number' && Number.isSafeInteger(price.unit_amount) && price.unit_amount > 0
        && typeof price.currency === 'string' && /^[A-Z]{3}$/.test(price.currency.trim().toUpperCase());
}

/** Apply app-owned terms before virtual plan grouping; Stripe product role is authoritative. */
export function applyBillingTrialPolicy(products: StripeProduct[], policy: BillingTrialPolicy): StripeProduct[] {
    return products.map(product => ({ ...product, prices: product.prices?.map(price => {
        const role = product.metadata?.['firebaseRole'] ?? product.metadata?.['role'];
        const days = price.type === 'recurring' ? resolveBillingTrialDays(policy, role, price.metadata?.['trial_days']) : 0;

        return { ...price, trialPolicyRevision: policy.revision, trial_period_days: days || null,
            metadata: { ...price.metadata, trial_days: String(days) } };
    }) }));
}

/** Build-time offers can outlive an admin change. Only the browser advertises live trials. */
export function withoutIntroductoryTrialOffers(products: StripeProduct[]): StripeProduct[] {
    return products.map(product => ({ ...product, prices: product.prices?.map(price => ({
        ...price, trial_period_days: null, metadata: { ...price.metadata, trial_days: '0' },
    })) }));
}
