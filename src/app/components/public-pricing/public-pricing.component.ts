import { SessionPresentationService } from '../../services/session-presentation.service';
import { CommonModule } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { buildPlanFeatures, type PlanFeature } from '../pricing/plan-features';
import { Observable, catchError, defer, map, of, shareReplay, tap, timeout } from 'rxjs';
import { isProSubscriptionOffer } from '@shared/subscription-offer';
import type { StripePrice, StripeProduct } from '../../services/app.payment.service';
import { LoggerService } from '../../services/logger.service';
import { PublicPricingCatalogService } from '../../services/public-pricing-catalog.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { SeoService } from '../../services/seo.service';
import { PUBLIC_PRICING_FAQS, PUBLIC_PRICING_SHARED_FEATURES } from './public-pricing.content';
import { membershipReturnUrl } from '../../helpers/membership-selection.helper';
import { AppChartSharedModule } from '../../modules/app-chart-shared.module';

type PublicPlanRole = 'free' | 'pro';

type BillingPeriod = 'month' | 'year';

type RecurringInterval = 'day' | 'week' | 'month' | 'year';

interface PublicPlanPriceViewModel {
    id: string;
    amount: number;
    currency: string;
    digitsInfo: string;
    intervalLabel: string | null;
    ctaLabel: string;
    trialDays: number | null;
    yearlySavingsLabel: string | null;
    showYearlySwitchHint: boolean;
}

interface PublicPlanViewModel {
    id: string;
    role: PublicPlanRole;
    title: string;
    subtitle: string;
    features: PlanFeature[];
    prices: PublicPlanPriceViewModel[];
    highlights: PlanFeature[];
    billingChoices: Record<BillingPeriod, { prices: PublicPlanPriceViewModel[]; notice: string | null }>;
}

export interface PublicPricingCatalog {
    plans: PublicPlanViewModel[];
    paidPlansUnavailable: boolean;
    showBillingSelector: boolean;
}

interface RecurringCadence {
    interval: RecurringInterval;
    intervalCount: number;
}

const PUBLIC_PRODUCTS_TIMEOUT_MS = 10_000;

const PUBLIC_PLAN_COPY: Record<PublicPlanRole, { title: string; subtitle: string }> = {
    free: {
        title: 'Starter',
        subtitle: 'Core tools, free forever.',
    },
    pro: {
        title: 'Pro',
        subtitle: 'Everything in Starter, plus unlimited history, automatic imports, sync, and workout delivery.',
    },
};

@Component({
    selector: 'app-public-pricing',
    standalone: true,
    imports: [
        AppChartSharedModule,
        CommonModule,
        MatCardModule,
        MatButtonToggleModule,
        MatButtonModule,
        MatIconModule,
        MatProgressSpinnerModule,
        RouterLink,
    ],
    templateUrl: './public-pricing.component.html',
    styleUrls: ['./public-pricing.component.scss'],
})
export class PublicPricingComponent {
    readonly session = inject(SessionPresentationService);
    private readonly pricingCatalogService = inject(PublicPricingCatalogService);
    private readonly logger = inject(LoggerService);
    private readonly router = inject(Router);
    private readonly route = inject(ActivatedRoute);
    private readonly seo = inject(SeoService);
    private readonly haptics = inject(AppHapticsService);

    readonly usingPublishedPrices = this.pricingCatalogService.usingPublishedPrices;
    readonly sharedFeatures = PUBLIC_PRICING_SHARED_FEATURES;
    readonly faqs = PUBLIC_PRICING_FAQS;
    readonly openFaq = signal<number | null>(null);
    readonly billing = signal<BillingPeriod>('month');
    readonly expanded = signal(false);

    readonly catalog$: Observable<PublicPricingCatalog> = defer(() => this.pricingCatalogService.getProducts()).pipe(
        timeout({ first: PUBLIC_PRODUCTS_TIMEOUT_MS }),
        map((products) => buildPublicPricingCatalog(products)),
        catchError((error: unknown) => {
            this.logger.error('[PublicPricingComponent] Paid plans are unavailable.', error);

            return of(buildPublicPricingCatalog([]));
        }),
        tap(catalog => this.seo.updateRouteJsonLd(this.route, buildPublicPricingCatalogJsonLd(catalog))),
        shareReplay({ bufferSize: 1, refCount: true }),
    );

    continueToMembership(priceId?: string): void {
        if (!this.session.guest()) return;

        void this.router.navigate(['/login'], {
            queryParams: { returnUrl: priceId ? membershipReturnUrl(priceId) : '/dashboard' },
        });
    }

    changeBilling(value: BillingPeriod): void {
        if ((value !== 'month' && value !== 'year') || value === this.billing()) {
            return;
        }

        this.billing.set(value);
        this.haptics.selection();
    }

    toggleDetails(): void {
        this.expanded.update(value => !value);
        this.haptics.selection();
    }

    toggleFaq(index: number): void {
        this.openFaq.update((current) => current === index ? null : index);
        this.haptics.selection();
    }
}

export function buildPublicPricingCatalog(products: StripeProduct[]): PublicPricingCatalog {
    const paidPlans = products
        .map((product) => buildPaidPlan(product))
        .filter((plan): plan is PublicPlanViewModel => plan !== null);

    return {
        plans: [...paidPlans, buildStarterPlan()],
        showBillingSelector: paidPlans.some(plan => plan.prices.some(price => price.intervalLabel === 'month'))
            && paidPlans.some(plan => plan.prices.some(price => price.intervalLabel === 'year')),
        paidPlansUnavailable: paidPlans.length === 0,
    };
}

/** Uses the exact plans and prices rendered on /pricing for its public structured data. */
export function buildPublicPricingJsonLd(products: StripeProduct[]): Record<string, unknown> {
    return buildPublicPricingCatalogJsonLd(buildPublicPricingCatalog(products));
}

function buildPublicPricingCatalogJsonLd(catalog: PublicPricingCatalog) {
    return {
        '@context': 'https://schema.org',
        '@type': 'WebPage',
        name: 'Quantified Self Membership',
        description: 'Support the development of Quantified Self. Unlock unlimited activity history and seamless sync for Garmin, Suunto, COROS, and Wahoo while helping keep the project independent.',
        url: 'https://quantified-self.io/pricing',
        inLanguage: 'en',
        isPartOf: {
            '@type': 'WebSite',
            name: 'Quantified Self',
            url: 'https://quantified-self.io',
        },
        mainEntity: {
            '@type': 'OfferCatalog',
            name: 'Quantified Self memberships',
            itemListElement: catalog.plans.flatMap(plan => plan.prices.map(price => ({
                '@type': 'Offer',
                name: price.intervalLabel ? `${plan.title} (${price.intervalLabel})` : plan.title,
                description: plan.subtitle,
                price: String(price.amount),
                priceCurrency: price.currency,
                availability: 'https://schema.org/InStock',
                url: 'https://quantified-self.io/pricing',
            }))),
        },
    };
}

function buildStarterPlan(): PublicPlanViewModel {
    return {
        id: 'free_tier',
        role: 'free',
        ...PUBLIC_PLAN_COPY.free,
        ...buildPlanDetails('free', [{
            id: 'free_price',
            amount: 0,
            currency: 'USD',
            digitsInfo: '1.0-0',
            intervalLabel: null,
            ctaLabel: 'Start Free',
            trialDays: null,
            yearlySavingsLabel: null,
            showYearlySwitchHint: false,
        }]),
    };
}

function buildPaidPlan(product: StripeProduct): PublicPlanViewModel | null {
    if (!product.active || !isProSubscriptionOffer(product.metadata)) {
        return null;
    }

    const role = 'pro';

    const offers = (product.prices ?? [])
        .filter(price => isDisplayablePaidPrice(price) && isProSubscriptionOffer(product.metadata, price.metadata));

    const prices = offers.map(price => buildPaidPrice({ ...product, prices: offers }, price));

    if (prices.length === 0) {
        return null;
    }

    return {
        id: product.id,
        role,
        ...PUBLIC_PLAN_COPY[role],
        ...buildPlanDetails(role, prices),
    };
}

function buildPlanDetails(role: PublicPlanRole, prices: PublicPlanPriceViewModel[]): Pick<PublicPlanViewModel, 'features' | 'highlights' | 'prices' | 'billingChoices'> {
    const features = buildPlanFeatures(role);

    const choice = (period: BillingPeriod) => {
        const otherPeriod = period === 'month' ? 'year' : 'month';
        const hasSelectedPeriod = prices.some(price => price.intervalLabel === period);

        // Keep nonstandard cadences and currency variants reachable. If a plan lacks
        // the preferred cadence, retain its actual prices with an explicit notice.
        return {
            prices: hasSelectedPeriod ? prices.filter(price => price.intervalLabel !== otherPeriod) : prices,
            notice: role !== 'free' && !hasSelectedPeriod
                ? `${period === 'month' ? 'Monthly' : 'Yearly'} billing is unavailable for this plan. Available billing shown below.`
                : null,
        };
    };

    return {
        prices,
        features,
        highlights: features.filter(feature => feature.highlight),
        billingChoices: { month: choice('month'), year: choice('year') },
    };
}

function buildPaidPrice(product: StripeProduct, price: StripePrice): PublicPlanPriceViewModel {
    const cadence = getRecurringCadence(price);
    const amountMinor = price.unit_amount ?? 0;
    const currency = normalizeCurrency(price.currency) ?? 'USD';

    return {
        id: price.id,
        amount: amountMinor / 100,
        currency,
        digitsInfo: amountMinor % 100 === 0 ? '1.0-0' : '1.2-2',
        intervalLabel: cadence ? getIntervalLabel(cadence) : null,
        ctaLabel: cadence ? getCtaLabel(cadence) : 'Choose Plan',
        trialDays: resolveMetadataTrialDays(price.metadata?.['trial_days']),
        yearlySavingsLabel: getYearlySavingsLabel(product, price),
        showYearlySwitchHint: cadence?.interval === 'month'
            && (product.prices ?? []).some((candidate) => isDisplayablePaidPrice(candidate)
                && getRecurringCadence(candidate)?.interval === 'year'
                && normalizeCurrency(candidate.currency) === currency),
    };
}

function isDisplayablePaidPrice(price: StripePrice): boolean {
    return price.active
        && price.type === 'recurring'
        && typeof price.unit_amount === 'number'
        && Number.isFinite(price.unit_amount)
        && Number.isInteger(price.unit_amount)
        && price.unit_amount > 0
        && normalizeCurrency(price.currency) !== null
        && getRecurringCadence(price) !== null;
}

function normalizeCurrency(currency: unknown): string | null {
    if (typeof currency !== 'string') {
        return null;
    }

    const normalizedCurrency = currency.trim().toUpperCase();

    return /^[A-Z]{3}$/.test(normalizedCurrency) ? normalizedCurrency : null;
}

function getRecurringCadence(price: StripePrice): RecurringCadence | null {
    if (price.type !== 'recurring') {
        return null;
    }

    const interval = normalizeRecurringInterval(price.recurring?.interval ?? price.interval);
    const intervalCount = price.recurring?.interval_count ?? price.interval_count ?? 1;

    if (!interval || !Number.isInteger(intervalCount) || intervalCount <= 0) {
        return null;
    }

    return { interval, intervalCount };
}

function normalizeRecurringInterval(interval: string | null | undefined): RecurringInterval | null {
    return interval === 'day' || interval === 'week' || interval === 'month' || interval === 'year'
        ? interval
        : null;
}

function getIntervalLabel(cadence: RecurringCadence): string {
    if (cadence.intervalCount === 1) {
        return cadence.interval;
    }

    return `${cadence.intervalCount} ${getIntervalUnit(cadence.interval, cadence.intervalCount)}`;
}

function getCtaLabel(cadence: RecurringCadence): string {
    if (cadence.intervalCount === 1) {
        const intervalLabels: Record<RecurringInterval, string> = {
            day: 'Daily',
            week: 'Weekly',
            month: 'Monthly',
            year: 'Yearly',
        };

        return `Choose ${intervalLabels[cadence.interval]}`;
    }

    return `Choose Every ${cadence.intervalCount} ${capitalize(getIntervalUnit(cadence.interval, cadence.intervalCount))}`;
}

function getIntervalUnit(interval: RecurringInterval, intervalCount: number): string {
    return `${interval}${intervalCount === 1 ? '' : 's'}`;
}

function capitalize(value: string): string {
    return value.length > 0 ? value[0].toUpperCase() + value.slice(1) : value;
}

function resolveMetadataTrialDays(metadataTrialDays: string | undefined): number | null {
    if (typeof metadataTrialDays !== 'string') {
        return null;
    }

    const normalizedTrialDays = metadataTrialDays.trim();

    return /^[1-9]\d*$/.test(normalizedTrialDays)
        ? Number.parseInt(normalizedTrialDays, 10)
        : null;
}

function getYearlySavingsLabel(product: StripeProduct, price: StripePrice): string | null {
    const yearlyCadence = getRecurringCadence(price);

    if (yearlyCadence?.interval !== 'year') {
        return null;
    }

    const yearlyAnnualizedAmount = getAnnualizedAmount(price);

    if (yearlyAnnualizedAmount === null) {
        return null;
    }

    const monthlyPrices = (product.prices ?? [])
        .filter((candidate) => candidate.id !== price.id
            && isDisplayablePaidPrice(candidate)
            && getRecurringCadence(candidate)?.interval === 'month')
        .filter((candidate) => normalizeCurrency(candidate.currency) === normalizeCurrency(price.currency));

    const monthlyPrice = monthlyPrices.find((candidate) => getRecurringCadence(candidate)?.intervalCount === 1)
        ?? monthlyPrices[0];

    const monthlyAnnualizedAmount = monthlyPrice ? getAnnualizedAmount(monthlyPrice) : null;

    if (monthlyAnnualizedAmount === null) {
        return null;
    }

    const savingsMinor = monthlyAnnualizedAmount - yearlyAnnualizedAmount;

    if (savingsMinor <= 0) {
        return null;
    }

    const savingsPercent = Math.round((savingsMinor / monthlyAnnualizedAmount) * 100);

    return savingsPercent > 0 ? `Save ${savingsPercent}% vs monthly` : null;
}

function getAnnualizedAmount(price: StripePrice): number | null {
    if (typeof price.unit_amount !== 'number'
        || !Number.isFinite(price.unit_amount)
        || !Number.isInteger(price.unit_amount)
        || price.unit_amount <= 0) {
        return null;
    }

    const cadence = getRecurringCadence(price);

    if (!cadence) {
        return null;
    }

    if (cadence.interval === 'month') {
        return price.unit_amount * (12 / cadence.intervalCount);
    }

    return cadence.interval === 'year'
        ? price.unit_amount / cadence.intervalCount
        : null;
}
