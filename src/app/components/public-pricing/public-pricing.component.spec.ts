import { publicSessionFixture } from '../../test-support/session-presentation';
import { Component, signal, type WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { Subject, of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StripeProduct } from '../../services/app.payment.service';
import { LoggerService } from '../../services/logger.service';
import { PublicPricingCatalogService } from '../../services/public-pricing-catalog.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { SeoService } from '../../services/seo.service';
import { ShellNavigationEffectsService } from '../../services/shell-navigation-effects.service';
import { PublicPricingComponent, buildPublicPricingCatalog, buildPublicPricingJsonLd } from './public-pricing.component';
import { PUBLIC_PRICING_SHARED_FEATURES } from './public-pricing.content';
import { requireTestElement } from '../../test-support/dom-elements';

const PAID_PRODUCTS: StripeProduct[] = [
    {
        id: 'membership_basic',
        active: true,
        name: 'Basic',
        description: 'Basic',
        role: 'basic',
        images: [],
        metadata: { role: 'basic' },
        prices: [
            {
                id: 'price_basic_monthly',
                active: true,
                currency: 'usd',
                unit_amount: 500,
                description: null,
                type: 'recurring',
                interval: 'month',
                interval_count: 1,
                trial_period_days: null,
                metadata: { trial_days: '30' },
                recurring: { interval: 'month', interval_count: 1 },
            },
            {
                id: 'price_basic_yearly',
                active: true,
                currency: 'usd',
                unit_amount: 4800,
                description: null,
                type: 'recurring',
                interval: 'year',
                interval_count: 1,
                trial_period_days: null,
                recurring: { interval: 'year', interval_count: 1 },
            },
        ],
    },
    {
        id: 'membership_pro',
        active: true,
        name: 'Pro',
        description: 'Pro',
        role: 'pro',
        images: [],
        metadata: { role: 'pro' },
        prices: [{
            id: 'price_pro_monthly',
            active: true,
            currency: 'eur',
            unit_amount: 1000,
            description: null,
            type: 'recurring',
            interval: 'month',
            interval_count: 1,
            trial_period_days: null,
            recurring: { interval: 'month', interval_count: 1 },
        }, {
            id: 'price_pro_yearly',
            active: true,
            currency: 'eur',
            unit_amount: 9600,
            description: null,
            type: 'recurring',
            interval: 'year',
            interval_count: 1,
            trial_period_days: null,
            recurring: { interval: 'year', interval_count: 1 },
        }],
    },
];

interface PricingCatalogMock {
    getProducts: ReturnType<typeof vi.fn>;
    usingPublishedPrices: WritableSignal<boolean>;
}

describe('PublicPricingComponent', () => {
    let fixture: ComponentFixture<PublicPricingComponent>;
    let router: { navigate: ReturnType<typeof vi.fn> };
    let paymentService: PricingCatalogMock;
    const seo = { updateRouteJsonLd: vi.fn() };
    let haptics: { selection: ReturnType<typeof vi.fn> };

    let account: ReturnType<typeof publicSessionFixture>;

    beforeEach(async () => {
        account = publicSessionFixture();
        seo.updateRouteJsonLd.mockClear();
        paymentService = { getProducts: vi.fn().mockReturnValue(of(PAID_PRODUCTS)), usingPublishedPrices: signal(false) };
        haptics = { selection: vi.fn() };

        await TestBed.configureTestingModule({
            imports: [PublicPricingComponent],
            providers: [
                account,
                { provide: PublicPricingCatalogService, useValue: paymentService },
                { provide: SeoService, useValue: seo },
                provideRouter([]),
                { provide: AppHapticsService, useValue: haptics },
                {
                    provide: LoggerService,
                    useValue: {
                        error: vi.fn(),
                    },
                },
            ],
        }).compileComponents();

        router = { navigate: vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true) };
        fixture = TestBed.createComponent(PublicPricingComponent);
    });

    it('keeps public prices visible but prevents a login redirect during session restoration', () => {
        account.useValue.guest.set(false);
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('.price-amount')).not.toBeNull();
        expect(fixture.nativeElement.querySelector('button[data-price-id]:enabled')).toBeNull();
        fixture.componentInstance.continueToMembership('price_pro_monthly');
        expect(router.navigate).not.toHaveBeenCalled();
        account.useValue.guest.set(true);
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('button[data-price-id]:enabled')).not.toBeNull();
    });

    it('opens membership when another tab signs in after the guest catalog has loaded', () => {
        fixture.detectChanges();
        const view: HTMLElement = fixture.nativeElement;
        expect(view.querySelector('button[data-plan-role]')).not.toBeNull();

        account.useValue.guest.set(false);
        fixture.detectChanges();
        expect(view.querySelector('.plan-cta')).toBeNull();

        account.useValue.ready.set(true);
        fixture.detectChanges();
        expect(view.querySelectorAll('a.plan-cta[href="/subscriptions"]')).toHaveLength(2);
        expect(view.querySelector('button[data-price-id]')).toBeNull();
        expect(router.navigate).not.toHaveBeenCalled();

        account.useValue.ready.set(false);
        account.useValue.guest.set(true);
        fixture.detectChanges();
        expect(view.querySelector('a.plan-cta')).toBeNull();
        expect(view.querySelector('button[data-plan-role]:enabled')).not.toBeNull();
    });

    it('renders the signed-out catalog without membership or authentication providers', () => {
        fixture.detectChanges();

        const text = fixture.nativeElement.textContent as string;
        expect(fixture.nativeElement.querySelector('h1').textContent).toBe('Plans & pricing');
        expect(text).toContain('Starter');
        expect(text).not.toContain('Basic');
        expect(text).toContain('Pro');
        expect(text).not.toContain('30-day free trial for eligible new members');
        expect(text).not.toContain('Verifying subscription');

        const planHeadings = Array.from(
            fixture.nativeElement.querySelectorAll('h2.plan-title') as NodeListOf<HTMLHeadingElement>,
        ).map((heading) => heading.textContent?.trim());

        const planBadge = requireTestElement(fixture.nativeElement.querySelector('.plan-badge'), HTMLElement);
        expect(planHeadings).toEqual(['Pro', 'Starter']);
        expect(planBadge.textContent?.trim()).toBe('Recommended');
        expect(planBadge.closest('mat-card')?.getAttribute('data-plan')).toBe('pro');
    });

    it('updates structured offers whenever the displayed catalog changes', () => {
        const products = new Subject<StripeProduct[]>();
        paymentService.getProducts.mockReturnValue(products);
        fixture.detectChanges();

        products.next(PAID_PRODUCTS);
        fixture.detectChanges();
        expect(seo.updateRouteJsonLd).toHaveBeenLastCalledWith(expect.anything(), buildPublicPricingJsonLd(PAID_PRODUCTS));

        products.next([]);
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('[data-plan="pro"]')).toBeNull();
        expect(seo.updateRouteJsonLd).toHaveBeenLastCalledWith(expect.anything(), buildPublicPricingJsonLd([]));
    });

    it('labels published fallback prices until the live terms are available', () => {
        paymentService.usingPublishedPrices.set(true);
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('[data-published-pricing]')?.textContent).toContain('Sign in to review current offers.');
        expect(fixture.nativeElement.querySelector('[data-plan="pro"]')).not.toBeNull();
        paymentService.usingPublishedPrices.set(false);
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('[data-published-pricing]')).toBeNull();
    });

    it('shows the payment requirement and renewal terms with a Pro trial while Starter remains card-free', () => {
        paymentService.getProducts.mockReturnValue(of(PAID_PRODUCTS.map(product => product.role === 'pro'
            ? { ...product, prices: product.prices!.map(price => ({ ...price, metadata: { trial_days: '14' } })) } : product)));
        fixture.detectChanges();
        const pro = fixture.nativeElement.querySelector('[data-plan="pro"]');
        expect(pro.textContent).toContain('14-day free trial');
        expect(pro.textContent).toContain('Payment method required.');
        expect(pro.textContent).toContain('Then renews at the price above until canceled.');
        expect(pro.textContent).toContain('Cancel before your trial ends to avoid payment.');
        expect(pro.textContent).not.toContain('No card needed');
        expect(fixture.nativeElement.querySelector('[data-plan="free"]').textContent).toContain('No card needed');
    });

    it('keeps the loading state independent from membership verification', () => {
        const products$ = new Subject<StripeProduct[]>();
        paymentService.getProducts.mockReturnValue(products$);

        fixture.detectChanges();

        const text = fixture.nativeElement.textContent as string;
        const loadingState = fixture.debugElement.query(By.css('.loading-state'));
        expect(text).toContain('Loading plans...');
        expect(text).not.toContain('Verifying subscription');
        expect(loadingState.attributes['role']).toBe('status');
        expect(loadingState.attributes['aria-live']).toBe('polite');
    });

    it('keeps monthly prices and Starter destinations through login, then selects the exact yearly price', () => {
        fixture.detectChanges();
        const buttons = fixture.debugElement.queryAll(By.css('button[data-plan-role]'));
        expect(buttons.map(button => button.attributes['aria-label'])).toEqual([
            'Pro: Get Started, Choose Monthly', 'Starter: Start Free',
        ]);

        for (const button of buttons) button.triggerEventHandler('click');

        for (const [index, returnUrl] of ['/subscriptions?priceId=price_pro_monthly', '/dashboard'].entries()) {
            expect(router.navigate).toHaveBeenNthCalledWith(index + 1, ['/login'], { queryParams: { returnUrl } });
        }

        // Route feedback belongs to the shell, not to the pricing action.
        expect(haptics.selection).not.toHaveBeenCalled();

        const yearlyToggle = requireTestElement(fixture.nativeElement.querySelector('mat-button-toggle[value="year"] button'), HTMLButtonElement);
        yearlyToggle.click();
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('button[data-price-id="price_pro_monthly"]')).toBeNull();
        const yearlyButton = requireTestElement(fixture.nativeElement.querySelector('button[data-price-id="price_pro_yearly"]'), HTMLButtonElement);
        expect(yearlyButton.closest('.plan-price-section')?.textContent).toContain('€96');
        expect(yearlyButton.closest('.plan-price-section')?.textContent).toContain('/ year');
        yearlyButton.click();
        expect(router.navigate).toHaveBeenLastCalledWith(['/login'], { queryParams: { returnUrl: '/subscriptions?priceId=price_pro_yearly' } });
        expect(haptics.selection).toHaveBeenCalledTimes(1);
        fixture.componentInstance.changeBilling('year');
        expect(haptics.selection).toHaveBeenCalledTimes(1);
    });

    it('switches Pro between monthly and yearly totals without reloading products or starting checkout', () => {
        const proMonthly = PAID_PRODUCTS[1].prices![0];
        paymentService.getProducts.mockReturnValue(of([{
            ...PAID_PRODUCTS[1],
            prices: [proMonthly, { ...proMonthly, id: 'price_pro_yearly', unit_amount: 10000,
                interval: 'year', recurring: { interval: 'year', interval_count: 1 }, metadata: { trial_days: '30' } }],
        }]));
        fixture.detectChanges();
        expect(haptics.selection).not.toHaveBeenCalled();
        const yearly = requireTestElement(fixture.nativeElement.querySelector('mat-button-toggle[value="year"] button'), HTMLButtonElement);
        yearly.click();
        fixture.detectChanges();
        const pro = requireTestElement(fixture.nativeElement.querySelector('[data-plan="pro"]'), HTMLElement);
        expect(pro.querySelector('.price')?.textContent).toContain('€100');
        expect(pro.querySelector('.price')?.textContent).toContain('/ year');
        expect(pro.textContent).toContain('Save 17% vs monthly');
        expect(pro.textContent).toContain('30-day free trial for eligible new members');
        expect(pro.querySelector('button')?.getAttribute('data-price-id')).toBe('price_pro_yearly');
        expect(router.navigate).not.toHaveBeenCalled();
        expect(paymentService.getProducts).toHaveBeenCalledTimes(1);
        expect(haptics.selection).toHaveBeenCalledTimes(1);
        pro.querySelector('button')!.click();
        expect(router.navigate).toHaveBeenLastCalledWith(['/login'], { queryParams: { returnUrl: '/subscriptions?priceId=price_pro_yearly' } });
        const monthly = requireTestElement(fixture.nativeElement.querySelector('mat-button-toggle[value="month"] button'), HTMLButtonElement);
        monthly.click();
        fixture.detectChanges();
        expect(pro.querySelector('.price')?.textContent).toContain('/ month');
        expect(pro.querySelector('button')?.getAttribute('data-price-id')).toBe('price_pro_monthly');
        expect(pro.querySelector('.yearly-savings-label')).toBeNull();
        expect(haptics.selection).toHaveBeenCalledTimes(2);
    });

    it('retains the actual available price when Pro lacks the selected billing period', () => {
        const product = PAID_PRODUCTS[1];
        paymentService.getProducts.mockReturnValue(of([{ ...product, prices: [product.prices![0]] }]));
        fixture.detectChanges();
        fixture.componentInstance.changeBilling('year');
        fixture.detectChanges();
        const pro = requireTestElement(fixture.nativeElement.querySelector('[data-plan="pro"]'), HTMLElement);
        expect(buildPublicPricingCatalog([{ ...product, prices: [product.prices![0]] }]).plans[0].billingChoices.year.notice)
            .toContain('Yearly billing is unavailable for this plan');
        expect(pro.querySelector('.interval')?.textContent).toContain('/ month');
        expect(pro.querySelector('button')?.getAttribute('data-price-id')).toBe('price_pro_monthly');
    });

    it('shows short highlights after billing and preserves every feature in the accessible disclosure', () => {
        fixture.detectChanges();
        const root = requireTestElement(fixture.nativeElement, HTMLElement);
        const cards = root.querySelectorAll('mat-card');
        const catalog = buildPublicPricingCatalog(PAID_PRODUCTS);

        for (const card of cards) {
            const billing = card.querySelector('.plan-billing')!;
            const highlights = card.querySelector('.highlights')!;
            expect(billing.compareDocumentPosition(highlights) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
            expect(highlights.querySelectorAll('li').length).toBeLessThanOrEqual(4);
            expect(billing.querySelector('button .price')).toBeNull();
        }

        const details = root.querySelector<HTMLElement>('#all-plan-features')!;
        const toggle = root.querySelector<HTMLButtonElement>('.feature-disclosure')!;
        expect(details.hidden).toBe(true);
        expect(toggle.getAttribute('aria-expanded')).toBe('false');
        expect(haptics.selection).not.toHaveBeenCalled();
        toggle.click();
        fixture.detectChanges();
        expect(details.hidden).toBe(false);
        expect(toggle.getAttribute('aria-controls')).toBe(details.id);
        expect(toggle.getAttribute('aria-expanded')).toBe('true');

        for (const [index, section] of Array.from(details.querySelectorAll('section')).entries()) {
            expect(Array.from(section.querySelectorAll('li')).map(item => item.textContent?.trim()))
                .toEqual(catalog.plans[index].features.map(feature => feature.label));
        }

        expect(haptics.selection).toHaveBeenCalledTimes(1);
        toggle.click();
        fixture.detectChanges();
        expect(details.hidden).toBe(true);
        expect(haptics.selection).toHaveBeenCalledTimes(2);
    });

    it('omits the selector when only one paid billing period exists', () => {
        paymentService.getProducts.mockReturnValue(of([{ ...PAID_PRODUCTS[1], prices: [PAID_PRODUCTS[1].prices![0]] }]));
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('mat-button-toggle-group')).toBeNull();
        expect(fixture.nativeElement.querySelector('button[data-price-id="price_pro_monthly"]')).not.toBeNull();
    });

    it('shows shared and paid feature explanations below the existing cards with feature and help links', () => {
        fixture.detectChanges();
        const root = requireTestElement(fixture.nativeElement, HTMLElement);
        const cards = root.querySelector('.products-grid')!;
        const details = root.querySelector('.plan-details')!;
        expect(cards.compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(root.querySelectorAll('.plan-capabilities article')).toHaveLength(9);
        expect(root.textContent).toContain('My Tracks (Beta)');
        expect(root.querySelector('[aria-labelledby="included-heading"]')?.textContent).toContain('My Tracks (Beta)');
        expect(root.querySelector('[aria-label="What Pro adds"]')?.textContent).not.toContain('My Tracks');
        expect(root.querySelector('a[href="/features/activity-map"]')).not.toBeNull();
        expect(root.textContent).toContain('custom chart watermark text');
        expect(root.querySelector('a[href="/features/training-plans"]')).not.toBeNull();
        expect(root.querySelector('a[href="/help#plans-and-billing"]')).not.toBeNull();
        expect(Array.from(root.querySelectorAll('.plan-capabilities a')).map(link => link.getAttribute('aria-label')))
            .toEqual(PUBLIC_PRICING_SHARED_FEATURES.map(feature => `Learn more about ${feature.title}`));
    });

    it('discloses provider compatibility with accessible FAQ toggles and one haptic per action', () => {
        fixture.detectChanges();
        const button = fixture.nativeElement.querySelectorAll('.plan-faq button')[1] as HTMLButtonElement;
        const answer = requireTestElement(fixture.nativeElement.querySelector('#plan-answer-1'), HTMLElement);
        expect(answer.hidden).toBe(true);
        expect(button.getAttribute('aria-expanded')).toBe('false');

        button.click();
        fixture.detectChanges();
        expect(answer.hidden).toBe(false);
        expect(button.getAttribute('aria-controls')).toBe(answer.id);
        expect(button.getAttribute('aria-expanded')).toBe('true');
        expect(answer.textContent).toContain('opt in to send compatible planned workouts to Garmin, Suunto, COROS, and Wahoo');
        expect(haptics.selection).toHaveBeenCalledTimes(1);

        button.click();
        fixture.detectChanges();
        expect(answer.hidden).toBe(true);
        expect(button.getAttribute('aria-expanded')).toBe('false');
        expect(haptics.selection).toHaveBeenCalledTimes(2);
    });

    it('renders the selected plan-card presentation without design preview controls', () => {
        fixture.detectChanges();
        const pricingContainer = fixture.debugElement.query(By.css('.pricing-container'));

        expect(pricingContainer.attributes['data-style-variant']).toBeUndefined();
        expect(fixture.nativeElement.querySelector('.style-preview-controls')).toBeNull();
        expect(fixture.nativeElement.textContent).not.toContain('Design preview');
        expect(fixture.nativeElement.querySelectorAll('.product-card')).toHaveLength(2);
    });

    it('shows Starter and a recoverable notice when paid plans fail to load', () => {
        paymentService.getProducts.mockReturnValue(throwError(() => new Error('offline')));

        fixture.detectChanges();

        const text = fixture.nativeElement.textContent as string;
        expect(text).toContain('Starter');
        expect(text).toContain('Pro is temporarily unavailable');
        expect(text).not.toContain('Loading plans...');
    });

    it('replaces an indefinitely pending catalog with the Starter fallback after the timeout', async () => {
        vi.useFakeTimers();

        try {
            paymentService.getProducts.mockReturnValue(new Subject<StripeProduct[]>());
            fixture.detectChanges();

            expect(fixture.nativeElement.textContent).toContain('Loading plans...');

            await vi.advanceTimersByTimeAsync(10_000);
            fixture.detectChanges();

            const text = fixture.nativeElement.textContent as string;
            expect(text).toContain('Starter');
            expect(text).toContain('Pro is temporarily unavailable');
            expect(text).not.toContain('Loading plans...');
        } finally {
            vi.useRealTimers();
        }
    });
});

@Component({ standalone: true, template: '<p>Destination</p>' })
class PricingDestinationStub {}

describe('Public pricing navigation feedback', () => {
    let harness: RouterTestingHarness;
    let haptics: { selection: ReturnType<typeof vi.fn> };
    let navigationAllowed: boolean;

    const navigationActions = [
        ...['free_price', 'price_pro_monthly', 'price_pro_yearly'].map(id => ({
            name: id,
            selector: `button[data-price-id="${id}"]`,
            destination: id === 'free_price' ? '/login?returnUrl=%2Fdashboard' : `/login?returnUrl=${encodeURIComponent('/subscriptions?priceId=' + id)}`,
        })),
        ...PUBLIC_PRICING_SHARED_FEATURES.map(feature => ({
            name: feature.title,
            selector: `a[href="${feature.path}"]`,
            destination: feature.path,
        })),
        { name: 'membership guide', selector: 'a[href="/help#plans-and-billing"]', destination: '/help#plans-and-billing' },
    ];

    beforeEach(async () => {
        navigationAllowed = true;
        haptics = { selection: vi.fn() };
        vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
        await TestBed.configureTestingModule({ providers: [
            publicSessionFixture(),
            provideRouter([
                { path: 'pricing', component: PublicPricingComponent },
                ...['login', 'help', ...PUBLIC_PRICING_SHARED_FEATURES.map(feature => feature.path.slice(1))]
                    .map(path => ({ path, component: PricingDestinationStub, canActivate: [() => navigationAllowed] })),
            ]),
            { provide: PublicPricingCatalogService, useValue: { getProducts: vi.fn().mockReturnValue(of(PAID_PRODUCTS)), usingPublishedPrices: signal(false) } },
            { provide: SeoService, useValue: { updateRouteJsonLd: vi.fn() } },
            { provide: AppHapticsService, useValue: haptics },
            { provide: LoggerService, useValue: { error: vi.fn() } },
        ] }).compileComponents();

        TestBed.inject(ShellNavigationEffectsService);
        harness = await RouterTestingHarness.create('/pricing');
    });

    it.each(navigationActions)('emits one shell-owned haptic when $name navigation succeeds', async action => {
        expect(haptics.selection).not.toHaveBeenCalled();

        if (action.name === 'price_pro_yearly') {
            (harness.routeDebugElement!.componentInstance as PublicPricingComponent).billing.set('year');
            harness.detectChanges();
        }

        harness.routeNativeElement!.querySelector<HTMLElement>(action.selector)!.click();
        await harness.fixture.whenStable();

        expect(TestBed.inject(Router).url).toBe(action.destination);
        expect(haptics.selection).toHaveBeenCalledTimes(1);
    });

    it('does not emit feedback for a cancelled membership navigation', async () => {
        navigationAllowed = false;
        harness.routeNativeElement!.querySelector<HTMLButtonElement>('button[data-price-id="free_price"]')!.click();
        await harness.fixture.whenStable();

        expect(TestBed.inject(Router).url).toBe('/pricing');
        expect(haptics.selection).not.toHaveBeenCalled();
    });
});

describe('buildPublicPricingCatalog', () => {
    it('derives yearly savings and excludes inactive or malformed paid products and prices', () => {
        const catalog = buildPublicPricingCatalog([
            ...PAID_PRODUCTS,
            {
                id: 'invalid',
                active: true,
                name: 'Invalid',
                description: null,
                role: 'pro',
                images: [],
                metadata: { role: 'pro' },
                prices: [{
                    id: 'invalid_price',
                    active: true,
                    currency: 'usd',
                    unit_amount: null,
                    description: null,
                    type: 'recurring',
                    interval: 'month',
                    interval_count: 1,
                    trial_period_days: null,
                }],
            },
            {
                ...PAID_PRODUCTS[1],
                id: 'inactive',
                active: false,
            },
        ]);

        const proPlan = catalog.plans.find((plan) => plan.id === 'membership_pro');
        const yearlyPrice = proPlan?.prices.find((price) => price.id === 'price_pro_yearly');

        expect(catalog.plans.map((plan) => plan.role)).toEqual(['pro', 'free']);
        expect(yearlyPrice?.yearlySavingsLabel).toBe('Save 20% vs monthly');
        expect(catalog.plans.find((plan) => plan.id === 'invalid')).toBeUndefined();
        expect(catalog.plans.find((plan) => plan.id === 'inactive')).toBeUndefined();
    });

    it('preserves currency variants and nonstandard recurring prices under both billing choices', () => {
        const monthly = PAID_PRODUCTS[1].prices![0];
        const quarterly = { ...monthly, id: 'quarterly', interval_count: 3, recurring: { interval: 'month' as const, interval_count: 3 } };
        const gbp = { ...monthly, id: 'gbp_monthly', currency: 'gbp' };
        const catalog = buildPublicPricingCatalog([{ ...PAID_PRODUCTS[1], prices: [...PAID_PRODUCTS[1].prices!, gbp, quarterly] }]);
        const pro = catalog.plans.find(plan => plan.role === 'pro')!;
        expect(pro.billingChoices.month.prices.map(price => price.id)).toEqual(['price_pro_monthly', 'gbp_monthly', 'quarterly']);
        expect(pro.billingChoices.year.prices.map(price => price.id)).toEqual(['price_pro_yearly', 'quarterly']);
        const reachable = new Set([...pro.billingChoices.month.prices, ...pro.billingChoices.year.prices].map(price => price.id));
        expect([...reachable].sort()).toEqual(pro.prices.map(price => price.id).sort());
    });

    it('includes permission-scoped MCP access in every plan', () => {
        const catalog = buildPublicPricingCatalog(PAID_PRODUCTS);

        expect(catalog.plans).toHaveLength(2);

        for (const plan of catalog.plans) {
            expect(plan.features.map((feature) => feature.label)).toContain('MCP data access');
        }
    });

    it('includes manual training plans and standalone workouts in every plan', () => {
        const catalog = buildPublicPricingCatalog(PAID_PRODUCTS);

        for (const plan of catalog.plans) {
            expect(plan.features.map(feature => feature.label))
                .toContain('Manual training plans and standalone workouts');
        }
    });

    it('advertises provider planned-workout delivery only on Pro', () => {
        const catalog = buildPublicPricingCatalog(PAID_PRODUCTS);

        expect(catalog.plans.find(plan => plan.role === 'pro')?.features.map(feature => feature.label))
            .toContain('Provider planned-workout delivery');

        for (const role of ['free'] as const) {
            expect(catalog.plans.find(plan => plan.role === role)?.features.map(feature => feature.label))
                .not.toContain('Provider planned-workout delivery');
        }
    });

    it('does not advertise a yearly switch across different currencies', () => {
        const proProduct = PAID_PRODUCTS[1];
        const monthlyPrice = proProduct.prices?.[0];
        const yearlyPrice = proProduct.prices?.[1];
        expect(monthlyPrice).toBeTruthy();
        expect(yearlyPrice).toBeTruthy();

        const catalog = buildPublicPricingCatalog([{
            ...proProduct,
            prices: [
                monthlyPrice!,
                {
                    ...yearlyPrice!,
                    currency: 'gbp',
                },
            ],
        }]);

        const proPlan = catalog.plans.find((plan) => plan.role === 'pro');
        const monthlyView = proPlan?.prices.find((price) => price.id === monthlyPrice?.id);
        const yearlyView = proPlan?.prices.find((price) => price.id === yearlyPrice?.id);

        expect(monthlyView?.showYearlySwitchHint).toBe(false);
        expect(yearlyView?.yearlySavingsLabel).toBeNull();
    });

    it('falls back to metadata when the product-level role is stale', () => {
        const catalog = buildPublicPricingCatalog([{
            ...PAID_PRODUCTS[1],
            role: 'membership',
            metadata: { role: 'pro' },
        }]);

        expect(catalog.plans.map((plan) => plan.role)).toEqual(['pro', 'free']);
        expect(catalog.paidPlansUnavailable).toBe(false);
    });

    it('ignores malformed prices without hiding valid prices from the same plan', () => {
        const proProduct = PAID_PRODUCTS[1];
        const validPrice = proProduct.prices?.[0];
        expect(validPrice).toBeTruthy();

        const catalog = buildPublicPricingCatalog([{
            ...proProduct,
            prices: [
                {
                    ...validPrice!,
                    id: 'price_invalid_currency',
                    currency: 'not-a-currency',
                },
                {
                    ...validPrice!,
                    id: 'price_non_finite',
                    unit_amount: Number.NaN,
                },
                {
                    ...validPrice!,
                    id: 'price_fractional_minor_units',
                    unit_amount: 499.5,
                },
                validPrice!,
            ],
        }]);

        const proPlan = catalog.plans.find((plan) => plan.role === 'pro');

        expect(proPlan?.prices.map((price) => price.id)).toEqual(['price_pro_monthly']);
        expect(catalog.paidPlansUnavailable).toBe(false);
    });
});
