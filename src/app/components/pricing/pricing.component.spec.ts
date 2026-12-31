import { AnalyzeSetupService } from '../../services/analyze-setup.service';
import { User } from '@sports-alliance/sports-lib';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { PricingComponent } from './pricing.component';
import { AppUserService } from '../../services/app.user.service';
import { AppPaymentService, CheckoutStartError, StripePrice, StripeProduct, StripeSubscription } from '../../services/app.payment.service';
import { AppAuthService } from '../../authentication/app.auth.service';
import { BehaviorSubject, Subject, firstValueFrom, of, throwError } from 'rxjs';
import { Auth } from 'app/firebase/auth';
import { Analytics } from 'app/firebase/analytics';
import { ActivatedRoute, convertToParamMap, Router, provideRouter } from '@angular/router';
import { By } from '@angular/platform-browser';

import { AppAnalyticsService } from '../../services/app.analytics.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { ASSISTANT_REQUEST_LIMITS, ROUTE_USAGE_LIMITS, USAGE_LIMITS } from '@shared/limits';
import { UpcomingRenewalAmountResult } from '@shared/stripe-renewal';
import { LoggerService } from '../../services/logger.service';

class MockAppPaymentService {
    getProducts() {
        return of([]);
    }
    getUserSubscriptions() {
        return of([]);
    }
    manageSubscriptions() {
        return Promise.resolve();
    }
    restorePurchases() {
        return Promise.resolve('pro');
    }
    appendCheckoutSession() {
        return Promise.resolve();
    }
    hasPaidSubscriptionHistory() {
        return Promise.resolve(false);
    }
    getUpcomingRenewalAmount(): Promise<UpcomingRenewalAmountResult> {
        return Promise.resolve({ status: 'unavailable' });
    }
}

class MockAppUserService {
    user() { return null; }
    getSubscriptionRole() {
        return Promise.resolve('free');
    }
    getUserByID() {
        return of({});
    }
    setFreeTier() {
        return Promise.resolve();
    }
}

import { MatDialog } from '@angular/material/dialog';

class MockMatDialog {
    open() {
        return {
            afterClosed: () => of(true)
        };
    }
}

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { requireTestElement, optionalTestElement } from '../../test-support/dom-elements';

describe('PricingComponent', () => {
    let routeParams: BehaviorSubject<ReturnType<typeof convertToParamMap>>;
    let component: PricingComponent;
    let fixture: ComponentFixture<PricingComponent>;
    let haptics: { selection: ReturnType<typeof vi.fn>; success: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };

    const acceptedPoliciesUser = {
        uid: 'test-uid',
        acceptedPrivacyPolicy: true,
        acceptedDataPolicy: true,
        acceptedTos: true
    };

    const authServiceMock = {
        user$: of(acceptedPoliciesUser as any),
        currentUser: { uid: 'test-uid' }
    };


    beforeEach(async () => {
        routeParams = new BehaviorSubject(convertToParamMap({}));
        haptics = { selection: vi.fn(), success: vi.fn(), error: vi.fn() };
        authServiceMock.user$ = of(acceptedPoliciesUser as any);
        authServiceMock.currentUser = { uid: 'test-uid' };

        await TestBed.configureTestingModule({
            imports: [PricingComponent],
            providers: [
                provideRouter([]),
                { provide: AppHapticsService, useValue: haptics },
                { provide: AppPaymentService, useClass: MockAppPaymentService },
                { provide: AppUserService, useClass: MockAppUserService },
                {
                    provide: AppAuthService,
                    useValue: authServiceMock
                },
                { provide: MatDialog, useClass: MockMatDialog },
                { provide: ActivatedRoute, useValue: { queryParamMap: routeParams } },
                {
                    provide: Auth,
                    useValue: {
                        currentUser: { uid: 'test-uid' }
                    }
                },
                {
                    provide: Analytics,
                    useValue: null
                },
                {
                    provide: AppAnalyticsService,
                    useValue: {
                        logEvent: vi.fn(),
                        logBeginCheckout: vi.fn(),
                        logManageSubscription: vi.fn(),
                        logSelectFreeTier: vi.fn(),
                        logRestorePurchases: vi.fn()
                    }
                }
            ]
        }).compileComponents();

        vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
        fixture = TestBed.createComponent(PricingComponent);
        component = fixture.componentInstance;
        fixture.detectChanges();
    });

    it('blocks checkout and Starter selection while the parent finishes onboarding', async () => {
        component.onboardingBusy = true;
        const payment = TestBed.inject(AppPaymentService);
        const checkout = vi.spyOn(payment, 'appendCheckoutSession');
        const free = vi.spyOn(TestBed.inject(AppUserService), 'setFreeTier');
        await component.subscribe('price_pro');
        await component.selectFreeTier();
        expect(checkout).not.toHaveBeenCalled();
        expect(free).not.toHaveBeenCalled();
    });

    it('preserves onboarding intent in checkout success and cancellation URLs', async () => {
        component.isOnboarding = true;
        component.onboardingUser = acceptedPoliciesUser as any;
        component.onboardingResumeUrl = '/onboarding?start=upload';
        const checkout = vi.spyOn(TestBed.inject(AppPaymentService), 'appendCheckoutSession');
        await component.subscribe('price_pro');
        expect(checkout).toHaveBeenCalledWith('price_pro',
            `${window.location.origin}/payment/success?onboarding=%2Fonboarding%3Fstart%3Dupload`,
            `${window.location.origin}/onboarding?start=upload`, expect.any(Function), expect.any(Function));
    });

    it('preserves sync setup through checkout success and cancellation', async () => {
        routeParams.next(convertToParamMap({ setup: 'sync' }));
        const checkout = vi.spyOn(TestBed.inject(AppPaymentService), 'appendCheckoutSession');
        await component.subscribe('price_pro');
        expect(checkout).toHaveBeenCalledWith('price_pro',
            `${window.location.origin}/payment/success?setup=sync`,
            `${window.location.origin}/subscriptions?setup=sync`, expect.any(Function), expect.any(Function));
    });

    it('uses the catalog cadence and trial for both recurring price shapes during Analyze setup', async () => {
        const monthly: StripePrice = {
            id: 'price_Month', active: true, currency: 'eur', unit_amount: 299, description: null, type: 'recurring',
            interval: 'month', interval_count: 1, trial_period_days: 7, metadata: { trial_days: '7' },
        };

        const yearly: StripePrice = {
            ...monthly, id: 'price_Year', unit_amount: 2999, interval: null, recurring: { interval: 'year' },
        };

        const product: StripeProduct = {
            id: 'prod_Pro', active: true, role: 'pro', metadata: { role: 'pro' }, name: 'Pro',
            description: null, images: [], prices: [monthly, yearly, { ...monthly, id: 'price_Once', type: 'one_time' },
                { ...monthly, id: 'price_Bad', interval_count: 0 }],
        };

        vi.spyOn(TestBed.inject(AppPaymentService), 'getProducts').mockReturnValue(of([product]));
        await component.ngOnInit();
        component.billingChoice.set('price_Removed');
        const choices = await firstValueFrom(component.guidedPrices$);
        expect(component.billingChoice()).toBeNull();
        expect(choices.map(item => [item.price.id, component.getPriceIntervalLabel(item.price), item.trial]))
            .toEqual([['price_Month', 'month', 7], ['price_Year', 'year', 7]]);
    });

    it('routes guided Analyze to confirmation without changing other membership links', async () => {
        const setup = TestBed.inject(AnalyzeSetupService);
        const checkout = vi.spyOn(TestBed.inject(AppPaymentService), 'appendCheckoutSession');
        // SAFETY: Guided pricing reads the User identity and the three policy decisions supplied here.
        vi.spyOn(TestBed.inject(AppUserService), 'user').mockReturnValue(Object.assign(new User(acceptedPoliciesUser.uid), acceptedPoliciesUser) as ReturnType<AppUserService['user']>);
        setup.begin(acceptedPoliciesUser.uid);
        routeParams.next(convertToParamMap({ setup: 'analyze' }));
        expect(component.guided()?.user.uid).toBe(acceptedPoliciesUser.uid);
        routeParams.next(convertToParamMap({ setup: 'analyze', priceId: 'price_explicit' }));
        expect(component.guided()).toBeNull();
        routeParams.next(convertToParamMap({ setup: 'analyze' }));
        await component.subscribe('price_pro');
        expect(checkout).toHaveBeenCalledWith('price_pro',
            `${window.location.origin}/payment/success?setup=analyze`,
            `${window.location.origin}/subscriptions?setup=analyze`, expect.any(Function), expect.any(Function));
        expect(setup.forOwner(acceptedPoliciesUser.uid)).toMatchObject({ stage: 'checkout', priceId: 'price_pro' });
        setup.clear();
    });

    it('returns a canceled analysis checkout to the full plan picker', async () => {
        routeParams.next(convertToParamMap({ setup: 'analyze' }));
        const checkout = vi.spyOn(TestBed.inject(AppPaymentService), 'appendCheckoutSession');
        await component.subscribe('price_pro');
        expect(checkout).toHaveBeenCalledWith('price_pro', undefined,
            `${window.location.origin}/subscriptions?setup=analyze`, expect.any(Function), expect.any(Function));
    });

    it.each([null, 'free'] as const)('offers all plans and a free Dashboard link after Analyze setup (role %s)', async role => {
        routeParams.next(convertToParamMap({ setup: 'analyze' }));
        vi.spyOn(TestBed.inject(AppUserService), 'getSubscriptionRole').mockResolvedValue(role);
        vi.spyOn(TestBed.inject(AppPaymentService), 'getProducts').mockReturnValue(of(['basic', 'pro'].map(role => ({
            id: role, active: true, name: role, metadata: { role }, role, prices: [],
        } as unknown as StripeProduct))));
        await component.ngOnInit();
        fixture.detectChanges();
        expect(Array.from(fixture.nativeElement.querySelectorAll('.plan-title'), (el: Element) => el.textContent.trim()))
            .toEqual(['Pro', 'Starter']);
        const starter = fixture.nativeElement.querySelector('.free-card a.continue-free-button');
        expect(starter.textContent.trim()).toBe('Continue with Starter');
        expect(starter.getAttribute('href')).toBe('/dashboard');
        const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
        const checkout = vi.spyOn(TestBed.inject(AppPaymentService), 'appendCheckoutSession');
        const setFreeTier = vi.spyOn(TestBed.inject(AppUserService), 'setFreeTier');
        starter.click();
        expect(navigate.mock.calls[0][0].toString()).toBe('/dashboard');
        expect(checkout).not.toHaveBeenCalled();
        expect(setFreeTier).not.toHaveBeenCalled();
        routeParams.next(convertToParamMap({}));
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('.free-card a.continue-free-button')).toBeNull();
        expect(fixture.nativeElement.querySelector('.free-card .current-plan-button').disabled).toBe(true);
    });

    it('offers only Pro for sync while keeping a free Dashboard exit', async () => {
        routeParams.next(convertToParamMap({ setup: 'sync' }));
        const payment = TestBed.inject(AppPaymentService);
        vi.spyOn(payment, 'getProducts').mockReturnValue(of(['basic', 'pro'].map(role => ({
            id: role, active: true, name: role, metadata: { role }, role, prices: [],
        } as unknown as StripeProduct))));
        await component.ngOnInit();
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('h1').textContent).toContain('Choose Pro for activity sync');
        expect(Array.from(fixture.nativeElement.querySelectorAll('.plan-title')).map((el: Element) => el.textContent.trim())).toEqual(['Pro']);
        const freeExit = fixture.nativeElement.querySelector('.sync-setup-actions a');
        expect(freeExit.textContent).toContain('Use QS without sync');
        expect(freeExit.getAttribute('href')).toBe('/dashboard');
        expect(haptics.selection).not.toHaveBeenCalled();
    });

    it('keeps sync intent when a Pro member opens the billing portal', async () => {
        routeParams.next(convertToParamMap({ setup: 'sync' }));
        await fixture.whenStable();
        component.currentRole = 'pro';
        const portal = vi.spyOn(TestBed.inject(AppPaymentService), 'manageSubscriptions');
        const checkout = vi.spyOn(TestBed.inject(AppPaymentService), 'appendCheckoutSession');
        const dialog = vi.spyOn(TestBed.inject(MatDialog), 'open');
        await component.manageSubscription();
        expect(dialog).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
            data: expect.objectContaining({ htmlMessage: expect.stringContaining('secure billing portal') }),
        }));
        expect(portal).toHaveBeenCalledWith(undefined, 'sync');
        expect(haptics.selection).not.toHaveBeenCalled();
        expect(checkout).not.toHaveBeenCalled();
    });

    it('preserves sync intent if required policies must be completed first', async () => {
        routeParams.next(convertToParamMap({ setup: 'sync' }));
        authServiceMock.user$ = of({ ...acceptedPoliciesUser, acceptedTos: false } as any);
        await component.subscribe('price_pro');
        expect(TestBed.inject(Router).navigate).toHaveBeenCalledWith(['/onboarding'], {
            queryParams: { returnUrl: '/services?setup=sync' },
        });
    });

    it('rechecks parent completion after the asynchronous policy lookup', async () => {
        let resolveUser!: (user: any) => void;
        vi.spyOn(component as any, 'getUserWithRequiredPolicies').mockReturnValue(new Promise(resolve => resolveUser = resolve));
        const checkout = vi.spyOn(TestBed.inject(AppPaymentService), 'appendCheckoutSession');
        const pending = component.subscribe('price_pro');
        component.onboardingBusy = true;
        resolveUser(acceptedPoliciesUser);
        await pending;
        expect(checkout).not.toHaveBeenCalled();
    });

    it('should create', () => {
        expect(component).toBeTruthy();
        expect(haptics.selection).not.toHaveBeenCalled();
        expect(haptics.success).not.toHaveBeenCalled();
        expect(haptics.error).not.toHaveBeenCalled();
    });

    it.each([false, true])('puts Pro and its billing choices first by default (onboarding: %s)', async isOnboarding => {
        await fixture.whenStable();
        const paymentService = TestBed.inject(AppPaymentService);

        const products: StripeProduct[] = (['basic', 'pro'] as const).map(role => ({
            id: `product_${role}`, active: true, name: role, description: role, role, images: [], metadata: { role },
            prices: [{ id: `price_${role}_monthly`, active: true, currency: 'eur', unit_amount: 299,
                description: 'Monthly', type: 'recurring', interval: 'month', interval_count: 1,
                trial_period_days: null, recurring: { interval: 'month' } }],
        }));

        vi.spyOn(paymentService, 'getProducts').mockReturnValue(of(products));
        const checkout = vi.spyOn(paymentService, 'appendCheckoutSession');
        component.isOnboarding = isOnboarding;
        await component.ngOnInit();
        fixture.detectChanges();
        // Embedded pricing uses the onboarding page's heading and next-step guidance.
        expect(fixture.nativeElement.querySelectorAll('h1').length).toBe(isOnboarding ? 0 : 1);
        expect(!!fixture.nativeElement.querySelector('.pricing-intro')).toBe(!isOnboarding);
        expect(Array.from(fixture.nativeElement.querySelectorAll('.plan-title') as NodeListOf<HTMLElement>)
            .map(heading => heading.textContent?.trim())).toEqual(['Pro', 'Starter']);
        const firstCard = requireTestElement(fixture.nativeElement.querySelector('.product-card'), HTMLElement);
        const billing = firstCard.querySelector('.plan-billing')!;
        const features = firstCard.querySelector('.features-list')!;
        expect(billing.compareDocumentPosition(features) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(billing.querySelector('button')?.textContent).toContain('Choose Monthly');
        expect(features.textContent).toContain('Unlimited saved routes');
        expect(products.map(product => product.role)).toEqual(['basic', 'pro']);
        expect(checkout).not.toHaveBeenCalled();
        expect(haptics.selection).not.toHaveBeenCalled();
    });

    it('shows an unavailable notice for a Basic link without selecting or buying Pro', async () => {
        await fixture.whenStable();
        const paymentService = TestBed.inject(AppPaymentService);

        const products: StripeProduct[] = (['basic', 'pro'] as const).map(role => ({
            id: `product_${role}`, active: true, name: role, description: role, role, images: [], metadata: { role },
            prices: [{ id: `price_${role}_monthly`, active: true, currency: 'eur', unit_amount: 299,
                description: 'Monthly', type: 'recurring', interval: 'month', interval_count: 1,
                trial_period_days: null, recurring: { interval: 'month' } }],
        }));

        vi.spyOn(paymentService, 'getProducts').mockReturnValue(of(products));
        vi.spyOn(paymentService, 'appendCheckoutSession');
        routeParams.next(convertToParamMap({ priceId: 'price_basic_monthly' }));
        await component.ngOnInit();
        fixture.detectChanges();
        const headings = Array.from(fixture.nativeElement.querySelectorAll('.plan-title') as NodeListOf<HTMLElement>);
        expect(headings.map(heading => heading.textContent?.trim())).toEqual(['Pro', 'Starter']);
        expect(component.selectedPriceId()).toBeNull();
        expect(fixture.nativeElement.querySelector('.pricing-intro[role="status"]').textContent).toContain('no longer available');
        expect(fixture.nativeElement.querySelector('.selected-price-note')).toBeNull();
        expect(paymentService.appendCheckoutSession).not.toHaveBeenCalled();
        expect(haptics.selection).not.toHaveBeenCalled();
    });

    it.each([
        { priceId: 'price_pro_yearly' },
        { returnUrl: '/subscriptions?priceId=price_pro_yearly' },
    ])('shows the requested billing option first for %j without starting checkout', async (params) => {
        const paymentService = TestBed.inject(AppPaymentService);

        const price = (id: string, interval: 'month' | 'year'): StripePrice => ({
            id, active: true, currency: 'eur', unit_amount: interval === 'year' ? 4000 : 400,
            description: interval, type: 'recurring', interval, interval_count: 1,
            recurring: { interval }, trial_period_days: 14,
        });

        const pro: StripeProduct = {
            id: 'prod_pro', active: true, name: 'Pro', description: 'Connected services',
            role: 'pro', metadata: { role: 'pro' }, images: [],
            prices: [price('price_pro_monthly', 'month'), price('price_pro_yearly', 'year')],
        };

        vi.spyOn(paymentService, 'getProducts').mockReturnValue(of([pro]));
        const checkout = vi.spyOn(paymentService, 'appendCheckoutSession');
        routeParams.next(convertToParamMap(params));

        await component.ngOnInit();
        fixture.detectChanges();

        const cards = fixture.nativeElement.querySelectorAll('.product-card');
        const firstPrice = cards[0].querySelector('.plan-price-section');
        expect(cards[0].textContent).toContain('Pro');
        expect(firstPrice.textContent).toContain('Your selection');
        const selectionNote = firstPrice.querySelector('.selected-price-note')!;
        const priceHeading = firstPrice.querySelector('.price')!;
        const action = firstPrice.querySelector('button')!;
        expect(selectionNote.compareDocumentPosition(priceHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(priceHeading.compareDocumentPosition(action) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(firstPrice.textContent).toContain('Choose Yearly');
        expect(fixture.nativeElement.querySelectorAll('.selected-price-note')).toHaveLength(1);
        expect(component.selectedPriceId()).toBe('price_pro_yearly');
        expect(checkout).not.toHaveBeenCalled();
        expect(haptics.selection).not.toHaveBeenCalled();
        expect(haptics.success).not.toHaveBeenCalled();
        expect(haptics.error).not.toHaveBeenCalled();

        routeParams.next(convertToParamMap({ priceId: 'price_retired' }));
        fixture.detectChanges();

        expect(component.selectedPriceId()).toBeNull();
        expect(fixture.nativeElement.textContent).toContain('no longer available');
        expect(fixture.nativeElement.querySelectorAll('.selected-price-note')).toHaveLength(0);
        expect(checkout).not.toHaveBeenCalled();
    });

    it('should not attach a subscription listener after destruction during initialization', async () => {
        await fixture.whenStable();
        const paymentService = TestBed.inject(AppPaymentService);
        const userService = TestBed.inject(AppUserService);
        let resolveRole!: (role: 'basic') => void;
        let resolveHistory!: (hasHistory: boolean) => void;

        const rolePromise = new Promise<'basic'>((resolve) => {
            resolveRole = resolve;
        });

        const historyPromise = new Promise<boolean>((resolve) => {
            resolveHistory = resolve;
        });

        vi.spyOn(userService, 'getSubscriptionRole').mockReturnValue(rolePromise);
        vi.spyOn(paymentService, 'hasPaidSubscriptionHistory').mockReturnValue(historyPromise);
        const subscriptionsSpy = vi.spyOn(paymentService, 'getUserSubscriptions');

        const initialization = component.ngOnInit();
        component.ngOnDestroy();
        resolveRole('basic');
        resolveHistory(true);
        await initialization;

        expect(subscriptionsSpy).not.toHaveBeenCalled();
        expect(component.currentRole).toBe('free');
        expect(component.hasPaidSubscriptionHistory).toBe(false);
    });

    it('should ignore an older initialization that resolves after a newer one', async () => {
        await fixture.whenStable();
        const paymentService = TestBed.inject(AppPaymentService);
        const userService = TestBed.inject(AppUserService);
        let resolveFirstRole!: (role: 'basic') => void;
        let resolveSecondRole!: (role: 'pro') => void;
        let resolveFirstHistory!: (hasHistory: boolean) => void;
        let resolveSecondHistory!: (hasHistory: boolean) => void;

        const firstRole = new Promise<'basic'>((resolve) => {
            resolveFirstRole = resolve;
        });

        const secondRole = new Promise<'pro'>((resolve) => {
            resolveSecondRole = resolve;
        });

        const firstHistory = new Promise<boolean>((resolve) => {
            resolveFirstHistory = resolve;
        });

        const secondHistory = new Promise<boolean>((resolve) => {
            resolveSecondHistory = resolve;
        });

        vi.spyOn(userService, 'getSubscriptionRole')
            .mockReturnValueOnce(firstRole)
            .mockReturnValueOnce(secondRole);
        vi.spyOn(paymentService, 'hasPaidSubscriptionHistory')
            .mockReturnValueOnce(firstHistory)
            .mockReturnValueOnce(secondHistory);
        const subscriptions$ = new Subject<StripeSubscription[]>();

        const subscriptionsSpy = vi.spyOn(paymentService, 'getUserSubscriptions')
            .mockReturnValue(subscriptions$.asObservable());

        const firstInitialization = component.ngOnInit();
        const secondInitialization = component.ngOnInit();
        resolveSecondRole('pro');
        resolveSecondHistory(true);
        await secondInitialization;

        expect(component.currentRole).toBe('pro');
        expect(component.hasPaidSubscriptionHistory).toBe(true);
        expect(subscriptionsSpy).toHaveBeenCalledTimes(1);

        resolveFirstRole('basic');
        resolveFirstHistory(false);
        await firstInitialization;

        expect(component.currentRole).toBe('pro');
        expect(component.hasPaidSubscriptionHistory).toBe(true);
        expect(subscriptionsSpy).toHaveBeenCalledTimes(1);
    });

    it('should unsubscribe old subscription work and invalidate its pending renewal on reinitialization', async () => {
        await fixture.whenStable();
        const paymentService = TestBed.inject(AppPaymentService);
        const userService = TestBed.inject(AppUserService);
        const firstSubscriptions$ = new Subject<StripeSubscription[]>();
        const secondSubscriptions$ = new Subject<StripeSubscription[]>();
        let resolveOldRenewal!: (result: UpcomingRenewalAmountResult) => void;
        let resolveSecondRole!: (role: 'basic') => void;
        let resolveSecondHistory!: (hasHistory: boolean) => void;

        const oldRenewal = new Promise<UpcomingRenewalAmountResult>((resolve) => {
            resolveOldRenewal = resolve;
        });

        const secondRole = new Promise<'basic'>((resolve) => {
            resolveSecondRole = resolve;
        });

        const secondHistory = new Promise<boolean>((resolve) => {
            resolveSecondHistory = resolve;
        });

        const roleSpy = vi.spyOn(userService, 'getSubscriptionRole').mockResolvedValue('pro');
        const historySpy = vi.spyOn(paymentService, 'hasPaidSubscriptionHistory').mockResolvedValue(false);
        vi.spyOn(paymentService, 'getUserSubscriptions')
            .mockReturnValueOnce(firstSubscriptions$.asObservable())
            .mockReturnValueOnce(secondSubscriptions$.asObservable());
        vi.spyOn(paymentService, 'getUpcomingRenewalAmount').mockReturnValue(oldRenewal);
        const summaries: Array<any> = [];
        const summarySubscription = component.subscriptionSummary$.subscribe((summary) => summaries.push(summary));

        await component.ngOnInit();
        firstSubscriptions$.next([{
            id: 'sub_old',
            status: 'active',
            current_period_end: new Date('2026-08-01T00:00:00Z'),
            current_period_start: new Date('2026-07-01T00:00:00Z'),
            cancel_at_period_end: false,
        }]);
        await Promise.resolve();
        expect(summaries.at(-1)?.isRenewalAmountLoading).toBe(true);

        roleSpy.mockReturnValue(secondRole);
        historySpy.mockReturnValue(secondHistory);
        const secondInitialization = component.ngOnInit();

        expect(summaries.at(-1)).toBeNull();
        expect(firstSubscriptions$.observed).toBe(false);

        resolveOldRenewal({ status: 'ready', amountMinor: 9999, currency: 'USD' });
        await Promise.resolve();
        await Promise.resolve();
        expect(summaries.at(-1)).toBeNull();

        resolveSecondRole('basic');
        resolveSecondHistory(false);
        await secondInitialization;
        summarySubscription.unsubscribe();
    });

    it('should handle an exhausted subscription listener without throwing globally', async () => {
        const paymentService = TestBed.inject(AppPaymentService);
        const logger = TestBed.inject(LoggerService);

        const permissionDeniedError = Object.assign(new Error('Missing or insufficient permissions.'), {
            code: 'permission-denied'
        });

        const warningSpy = vi.spyOn(logger, 'warn');
        vi.spyOn(paymentService, 'getUserSubscriptions').mockReturnValue(
            throwError(() => permissionDeniedError)
        );

        await expect(component.ngOnInit()).resolves.toBeUndefined();

        expect(warningSpy).toHaveBeenCalledWith(
            '[PricingComponent] Subscription listener unavailable; preserving the claim-derived role.',
            { code: 'permission-denied' }
        );
        expect(component.currentRole).toBe('free');
    });

    it.each(['free', 'pro'] as const)('shows the shared activity, route and Assistant limits for %s', role => {
        const labels = component.planFeatures.get(role)!.map(feature => feature.label);
        expect(labels).toContain(role === 'pro' ? 'Unlimited activities' : `Up to ${USAGE_LIMITS[role]} activities`);
        expect(labels).toContain(role === 'pro' ? 'Unlimited saved routes' : `Up to ${ROUTE_USAGE_LIMITS[role]} saved routes`);
        expect(labels).toContain(`Assistant up to ${ASSISTANT_REQUEST_LIMITS[role]} requests per calendar month`);
    });

    it('should include manual training planning in every membership tier', async () => {
        const paymentService = TestBed.inject(AppPaymentService);

        const products: StripeProduct[] = (['basic', 'pro'] as const).map((role, index) => ({
            id: `product_${role}`,
            active: true,
            name: role,
            description: role,
            role,
            images: [],
            metadata: { role },
            prices: [{
                id: `price_${role}`,
                active: true,
                currency: 'usd',
                unit_amount: (index + 1) * 500,
                description: role,
                type: 'recurring',
                interval: 'month',
                interval_count: 1,
                trial_period_days: null,
                recurring: { interval: 'month' as const },
            }],
        }));

        vi.spyOn(paymentService, 'getProducts').mockReturnValue(of(products));

        await component.ngOnInit();
        fixture.detectChanges();

        expect((fixture.nativeElement.textContent as string)
            .match(/Manual training plans and standalone workouts/g)).toHaveLength(2);
    });

    it('should show public provider workout delivery and cross-device sync in the Pro plan feature list', async () => {
        const paymentService = TestBed.inject(AppPaymentService);
        const userService = TestBed.inject(AppUserService);

        const proProduct: StripeProduct = {
            id: 'prod_pro',
            active: true,
            name: 'Pro',
            description: 'Pro plan',
            role: 'pro',
            images: [],
            metadata: { role: 'pro' },
            prices: [{
                id: 'price_pro',
                active: true,
                currency: 'usd',
                unit_amount: 2000,
                description: 'Monthly pro',
                type: 'recurring',
                interval: 'month',
                interval_count: 1,
                trial_period_days: null,
                recurring: { interval: 'month' }
            }]
        };

        vi.spyOn(userService, 'getSubscriptionRole').mockResolvedValue('free');
        vi.spyOn(paymentService, 'getProducts').mockReturnValue(of([proProduct]));
        vi.spyOn(paymentService, 'hasPaidSubscriptionHistory').mockResolvedValue(false);

        await component.ngOnInit();
        fixture.detectChanges();

        const content = fixture.nativeElement.textContent as string;
        expect(content).toContain('Provider planned-workout delivery');
        expect(content).toContain('One included daily workout suggestion');
        expect(content).toContain('separately from that allowance');
        expect(content).toContain('Cross-device sync');
        expect(content).toContain('Unlimited saved routes');
        expect(content.match(/MCP data access/g)).toHaveLength(2);
        expect(content).not.toContain('Garmin/COROS');
        expect(fixture.nativeElement.querySelectorAll('.product-card-shell')).toHaveLength(2);
        expect(fixture.nativeElement.querySelector('.plan-badge')?.textContent?.trim()).toBe('Recommended');
    });

    it('should compute a yearly savings label using the matching monthly price', () => {
        const product: StripeProduct = {
            id: 'prod_basic',
            active: true,
            name: 'Basic',
            description: 'Basic plan',
            role: 'basic',
            images: [],
            metadata: { role: 'basic' },
            prices: [
                {
                    id: 'price_basic_monthly',
                    active: true,
                    currency: 'eur',
                    unit_amount: 200,
                    description: 'Monthly basic',
                    type: 'recurring',
                    interval: 'month',
                    interval_count: 1,
                    trial_period_days: null,
                    recurring: { interval: 'month' }
                },
                {
                    id: 'price_basic_yearly',
                    active: true,
                    currency: 'eur',
                    unit_amount: 1999,
                    description: 'Yearly basic',
                    type: 'recurring',
                    interval: 'year',
                    interval_count: 1,
                    trial_period_days: null,
                    recurring: { interval: 'year' }
                }
            ]
        };

        const yearlyPrice: StripePrice = product.prices?.find((price) => price.id === 'price_basic_yearly');

        expect(component.getYearlySavingsLabel(product, yearlyPrice)).toBe('Save 17% vs monthly');
    });

    it('should compute yearly savings using interval_count-aware annualization for multi-month prices', () => {
        const product: StripeProduct = {
            id: 'prod_basic_multi_month',
            active: true,
            name: 'Basic',
            description: 'Basic plan',
            role: 'basic',
            images: [],
            metadata: { role: 'basic' },
            prices: [
                {
                    id: 'price_basic_every_3_months',
                    active: true,
                    currency: 'eur',
                    unit_amount: 900,
                    description: 'Every 3 months',
                    type: 'recurring',
                    interval: 'month',
                    interval_count: 3,
                    trial_period_days: null,
                    recurring: { interval: 'month', interval_count: 3 }
                },
                {
                    id: 'price_basic_yearly',
                    active: true,
                    currency: 'eur',
                    unit_amount: 3000,
                    description: 'Yearly basic',
                    type: 'recurring',
                    interval: 'year',
                    interval_count: 1,
                    trial_period_days: null,
                    recurring: { interval: 'year', interval_count: 1 }
                }
            ]
        };

        const yearlyPrice: StripePrice = product.prices?.find((price) => price.id === 'price_basic_yearly');

        expect(component.getYearlySavingsLabel(product, yearlyPrice)).toBe('Save 17% vs monthly');
    });

    it('should compute a dynamic yearly savings percentage and not use a fixed value', () => {
        const product: StripeProduct = {
            id: 'prod_basic_dynamic_savings',
            active: true,
            name: 'Basic',
            description: 'Basic plan',
            role: 'basic',
            images: [],
            metadata: { role: 'basic' },
            prices: [
                {
                    id: 'price_basic_monthly',
                    active: true,
                    currency: 'eur',
                    unit_amount: 200,
                    description: 'Monthly basic',
                    type: 'recurring',
                    interval: 'month',
                    interval_count: 1,
                    trial_period_days: null,
                    recurring: { interval: 'month', interval_count: 1 }
                },
                {
                    id: 'price_basic_yearly_discounted',
                    active: true,
                    currency: 'eur',
                    unit_amount: 1200,
                    description: 'Yearly basic',
                    type: 'recurring',
                    interval: 'year',
                    interval_count: 1,
                    trial_period_days: null,
                    recurring: { interval: 'year', interval_count: 1 }
                }
            ]
        };

        const yearlyPrice: StripePrice = product.prices?.find((price) => price.id === 'price_basic_yearly_discounted');

        expect(component.getYearlySavingsLabel(product, yearlyPrice)).toBe('Save 50% vs monthly');
    });

    it('should show yearly switch hint only for monthly paid prices when a yearly option exists', () => {
        const product: StripeProduct = {
            id: 'prod_pro',
            active: true,
            name: 'Pro',
            description: 'Pro plan',
            role: 'pro',
            images: [],
            metadata: { role: 'pro' },
            prices: [
                {
                    id: 'price_pro_monthly',
                    active: true,
                    currency: 'eur',
                    unit_amount: 200,
                    description: 'Monthly pro',
                    type: 'recurring',
                    interval: 'month',
                    interval_count: 1,
                    trial_period_days: null,
                    recurring: { interval: 'month' }
                },
                {
                    id: 'price_pro_yearly',
                    active: true,
                    currency: 'eur',
                    unit_amount: 1999,
                    description: 'Yearly pro',
                    type: 'recurring',
                    interval: 'year',
                    interval_count: 1,
                    trial_period_days: null,
                    recurring: { interval: 'year' }
                }
            ]
        };

        const monthlyPrice: StripePrice = product.prices?.find((price) => price.id === 'price_pro_monthly');
        const yearlyPrice: StripePrice = product.prices?.find((price) => price.id === 'price_pro_yearly');

        expect(component.shouldShowYearlySwitchHint(product, monthlyPrice)).toBe(true);
        expect(component.shouldShowYearlySwitchHint(product, yearlyPrice)).toBe(false);
    });

    it('should label paid recurring CTA by actual cadence and interval count', () => {
        const quarterlyPrice: StripePrice = {
            id: 'price_basic_quarterly',
            active: true,
            currency: 'eur',
            unit_amount: 900,
            description: 'Quarterly basic',
            type: 'recurring',
            interval: 'month',
            interval_count: 3,
            trial_period_days: null,
            recurring: { interval: 'month', interval_count: 3 }
        };

        const biennialPrice: StripePrice = {
            id: 'price_basic_biennial',
            active: true,
            currency: 'eur',
            unit_amount: 3000,
            description: 'Biennial basic',
            type: 'recurring',
            interval: 'year',
            interval_count: 2,
            trial_period_days: null,
            recurring: { interval: 'year', interval_count: 2 }
        };

        expect(component.getSubscribeButtonLabel(quarterlyPrice)).toBe('Choose Every 3 Months');
        expect(component.getPriceIntervalLabel(quarterlyPrice)).toBe('3 months');
        expect(component.getSubscribeButtonLabel(biennialPrice)).toBe('Choose Every 2 Years');
        expect(component.getPriceIntervalLabel(biennialPrice)).toBe('2 years');
    });

    it('should preserve the synthetic free forever cadence in interval label display', () => {
        const freePrice: StripePrice = {
            id: 'free_price',
            active: true,
            currency: 'usd',
            unit_amount: 0,
            description: 'Free forever',
            type: 'recurring',
            interval: 'year',
            interval_count: 1,
            trial_period_days: null,
            recurring: { interval: 'forever' as any }
        };

        expect(component.getPriceIntervalLabel(freePrice)).toBe('forever');
    });

    it('should render real yearly plans with distinct monthly/yearly CTAs and savings label', async () => {
        const paymentService = TestBed.inject(AppPaymentService);
        const userService = TestBed.inject(AppUserService);

        const recurringPaidProduct: StripeProduct = {
            id: 'prod_pro',
            active: true,
            name: 'Pro',
            description: 'Pro plan',
            role: 'pro',
            images: [],
            metadata: { role: 'pro' },
            prices: [
                {
                    id: 'price_pro_monthly',
                    active: true,
                    currency: 'eur',
                    unit_amount: 200,
                    description: 'Monthly pro',
                    type: 'recurring',
                    interval: 'month',
                    interval_count: 1,
                    trial_period_days: null,
                    recurring: { interval: 'month' }
                },
                {
                    id: 'price_pro_yearly',
                    active: true,
                    currency: 'eur',
                    unit_amount: 1999,
                    description: 'Yearly pro',
                    type: 'recurring',
                    interval: 'year',
                    interval_count: 1,
                    trial_period_days: null,
                    recurring: { interval: 'year' }
                }
            ]
        };

        vi.spyOn(userService, 'getSubscriptionRole').mockResolvedValue('free');
        vi.spyOn(paymentService, 'getProducts').mockReturnValue(of([recurringPaidProduct]));
        vi.spyOn(paymentService, 'hasPaidSubscriptionHistory').mockResolvedValue(false);

        await component.ngOnInit();
        fixture.detectChanges();

        const allButtons = Array.from(fixture.nativeElement.querySelectorAll('button')) as HTMLButtonElement[];
        const chooseMonthlyButtons = allButtons.filter((button) => button.textContent?.includes('Choose Monthly'));
        const chooseYearlyButtons = allButtons.filter((button) => button.textContent?.includes('Choose Yearly'));

        expect(chooseMonthlyButtons.length).toBe(1);
        expect(chooseYearlyButtons.length).toBe(1);
        expect(fixture.nativeElement.textContent as string).toContain('Save 17% vs monthly');
        expect(fixture.nativeElement.textContent as string).toContain('Switch to yearly anytime.');
    });

    it('should render cadence-aware CTA text for multi-month recurring prices', async () => {
        const paymentService = TestBed.inject(AppPaymentService);
        const userService = TestBed.inject(AppUserService);

        const recurringPaidProduct: StripeProduct = {
            id: 'prod_pro',
            active: true,
            name: 'Pro',
            description: 'Pro plan',
            role: 'pro',
            images: [],
            metadata: { role: 'pro' },
            prices: [
                {
                    id: 'price_pro_quarterly',
                    active: true,
                    currency: 'eur',
                    unit_amount: 900,
                    description: 'Quarterly pro',
                    type: 'recurring',
                    interval: 'month',
                    interval_count: 3,
                    trial_period_days: null,
                    recurring: { interval: 'month', interval_count: 3 }
                }
            ]
        };

        vi.spyOn(userService, 'getSubscriptionRole').mockResolvedValue('free');
        vi.spyOn(paymentService, 'getProducts').mockReturnValue(of([recurringPaidProduct]));
        vi.spyOn(paymentService, 'hasPaidSubscriptionHistory').mockResolvedValue(false);

        await component.ngOnInit();
        fixture.detectChanges();

        const allButtons = Array.from(fixture.nativeElement.querySelectorAll('button')) as HTMLButtonElement[];
        const cadenceButtons = allButtons.filter((button) => button.textContent?.includes('Choose Every 3 Months'));

        expect(cadenceButtons.length).toBe(1);
        expect(fixture.nativeElement.textContent as string).toContain('/ 3 months');
        expect(fixture.nativeElement.textContent as string).not.toContain('Choose Monthly');
    });

    describe.each([
        ['manageSubscription', 'Failed to redirect to subscription management. Please try again.'],
    ] as const)('%s failures', (action, fallbackMessage) => {
        it.each([true, false])('handles a known maintenance error: %s', async (isMaintenance) => {
            await fixture.whenStable();
            component.currentRole = 'pro';
            const maintenanceMessage = 'Billing is temporarily unavailable. Your existing subscription continues normally. Please try again later.';

            const error = isMaintenance
                ? new CheckoutStartError(maintenanceMessage)
                : new Error('Internal provider details must not be displayed');

            vi.spyOn(TestBed.inject(AppPaymentService), 'manageSubscriptions').mockRejectedValue(error);
            const logger = vi.spyOn(TestBed.inject(LoggerService), 'error').mockImplementation(() => undefined);
            const alert = vi.spyOn(window, 'alert').mockImplementation(() => undefined);

            try {
                await component[action]();

                expect(alert).toHaveBeenCalledExactlyOnceWith(isMaintenance ? maintenanceMessage : fallbackMessage);
                expect(logger).toHaveBeenCalledTimes(isMaintenance ? 0 : 1);
                expect(component.isLoading).toBe(false);
                expect(haptics.error).toHaveBeenCalledOnce();
                expect(haptics.success).not.toHaveBeenCalled();
            } finally {
                alert.mockRestore();
                logger.mockRestore();
            }
        });

        it('does not report an error when the confirmation is cancelled', async () => {
            await fixture.whenStable();
            component.currentRole = 'pro';
            vi.spyOn(TestBed.inject(MatDialog), 'open').mockReturnValue({ afterClosed: () => of(false) } as ReturnType<MatDialog['open']>);
            const portal = vi.spyOn(TestBed.inject(AppPaymentService), 'manageSubscriptions');

            await component[action]();

            expect(portal).not.toHaveBeenCalled();
            expect(component.isLoading).toBe(false);
            expect(haptics.error).not.toHaveBeenCalled();
            expect(haptics.success).not.toHaveBeenCalled();
        });
    });

    it('should show downgrade warning for pro users', async () => {
        component.currentRole = 'pro';
        const dialog = TestBed.inject(MatDialog);
        const dialogSpy = vi.spyOn(dialog, 'open');

        await component.manageSubscription();

        expect(dialogSpy).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
            data: expect.objectContaining({
                title: 'Manage Subscription',
                htmlMessage: expect.stringContaining('device sync will be disconnected')
            })
        }));
        expect(dialogSpy).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
            data: expect.objectContaining({
                htmlMessage: expect.stringContaining('<strong>Important:</strong>')
            })
        }));
        expect(dialogSpy).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
            data: expect.objectContaining({
                htmlMessage: expect.stringContaining('Existing activities are not automatically deleted')
            })
        }));
        expect(dialogSpy).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
            data: expect.not.objectContaining({
                message: expect.anything()
            })
        }));
    });


    it('should show error dialog with support link when restorePurchases fails', async () => {
        const paymentService = TestBed.inject(AppPaymentService);
        const dialog = TestBed.inject(MatDialog);
        const dialogSpy = vi.spyOn(dialog, 'open');

        vi.spyOn(paymentService, 'restorePurchases').mockRejectedValue(new Error('Stripe error'));

        await component.restorePurchases();

        expect(dialogSpy).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
            data: expect.objectContaining({
                title: 'Error',
                message: expect.stringContaining('mailto:support@quantified-self.io')
            })
        }));
        expect(component.isLoading).toBe(false);
    });

    it('should show success dialog when restorePurchases succeeds', async () => {
        const paymentService = TestBed.inject(AppPaymentService);
        const dialog = TestBed.inject(MatDialog);
        const dialogSpy = vi.spyOn(dialog, 'open');

        // Mock success with a specific role
        vi.spyOn(paymentService, 'restorePurchases').mockResolvedValue('pro');

        await component.restorePurchases();

        expect(dialogSpy).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
            data: expect.objectContaining({
                title: 'Subscription Restored!',
                message: expect.stringContaining('We found your existing Pro subscription'),
                confirmText: 'OK'
            })
        }));
        expect(component.isLoading).toBe(false);
    });

    it('shows current membership when a retired subscription is returned by checkout', async () => {
        const paymentService = TestBed.inject(AppPaymentService);
        const dialog = TestBed.inject(MatDialog);
        const dialogSpy = vi.spyOn(dialog, 'open');

        vi.spyOn(paymentService, 'appendCheckoutSession').mockRejectedValue(new Error('SUBSCRIPTION_RESTORED:basic'));

        // Pass a mock price object
        await component.subscribe({ id: 'price_123' });

        expect(dialogSpy).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
            data: expect.objectContaining({
                title: 'Membership checked',
                message: expect.stringContaining('No active paid Pro subscription was found'),
                confirmText: 'OK'
            })
        }));
        expect(component.isLoading).toBe(false);
    });

    it('should redirect to onboarding and skip checkout when required legal policies are missing', async () => {
        const paymentService = TestBed.inject(AppPaymentService);
        const router = TestBed.inject(Router);
        const navigateSpy = vi.spyOn(router, 'navigate');
        const checkoutSpy = vi.spyOn(paymentService, 'appendCheckoutSession');
        const analyticsService = TestBed.inject(AppAnalyticsService);
        const beginCheckoutSpy = vi.spyOn(analyticsService, 'logBeginCheckout');

        authServiceMock.user$ = of({
            uid: 'test-uid',
            acceptedPrivacyPolicy: true,
            acceptedDataPolicy: false,
            acceptedTos: true
        } as any);

        await component.subscribe({ id: 'price_123', currency: 'USD', unit_amount: 1000 });

        expect(navigateSpy).toHaveBeenCalledWith(
            ['/onboarding'],
            { queryParams: { returnUrl: '/subscriptions?priceId=price_123' } }
        );
        expect(checkoutSpy).not.toHaveBeenCalled();
        expect(beginCheckoutSpy).not.toHaveBeenCalled();
        expect(component.isLoading).toBe(false);
        expect(component.loadingPriceId).toBeNull();
        expect(haptics.selection).not.toHaveBeenCalled();
    });

    it('should redirect to onboarding and skip free-tier selection when required legal policies are missing', async () => {
        const userService = TestBed.inject(AppUserService);
        const router = TestBed.inject(Router);
        const navigateSpy = vi.spyOn(router, 'navigate');
        const setFreeTierSpy = vi.spyOn(userService, 'setFreeTier');
        const analyticsService = TestBed.inject(AppAnalyticsService);
        const selectFreeTierSpy = vi.spyOn(analyticsService, 'logSelectFreeTier');

        authServiceMock.user$ = of({
            uid: 'test-uid',
            acceptedPrivacyPolicy: false,
            acceptedDataPolicy: true,
            acceptedTos: true
        } as any);

        await component.selectFreeTier();

        expect(navigateSpy).toHaveBeenCalledWith(
            ['/onboarding'],
            { queryParams: { returnUrl: '/subscriptions' } }
        );
        expect(setFreeTierSpy).not.toHaveBeenCalled();
        expect(selectFreeTierSpy).not.toHaveBeenCalled();
        expect(component.isLoading).toBe(false);
    });

    it.each(['acceptedPrivacyPolicy', 'acceptedDataPolicy', 'acceptedTos'] as const)('blocks checkout and free completion when the supplied onboarding profile lacks %s', async missingPolicy => {
        await fixture.whenStable();
        component.isOnboarding = true;
        component.onboardingUser = Object.assign(new User('test-uid'), acceptedPoliciesUser, { [missingPolicy]: false });
        const checkout = vi.spyOn(TestBed.inject(AppPaymentService), 'appendCheckoutSession');
        const free = vi.spyOn(TestBed.inject(AppUserService), 'setFreeTier');
        await component.subscribe({ id: 'price_test', currency: 'eur', unit_amount: 299 });
        await component.selectFreeTier();
        expect(checkout).not.toHaveBeenCalled();
        expect(free).not.toHaveBeenCalled();
        expect(component.isLoading).toBe(false);
        expect(haptics.selection).not.toHaveBeenCalled();
    });

    it('should stay on onboarding and skip free-tier selection when required legal policies are missing in onboarding mode', async () => {
        const userService = TestBed.inject(AppUserService);
        const router = TestBed.inject(Router);
        const navigateSpy = vi.spyOn(router, 'navigate');
        const setFreeTierSpy = vi.spyOn(userService, 'setFreeTier');
        const analyticsService = TestBed.inject(AppAnalyticsService);
        const selectFreeTierSpy = vi.spyOn(analyticsService, 'logSelectFreeTier');

        component.isOnboarding = true;
        authServiceMock.user$ = of({
            uid: 'test-uid',
            acceptedPrivacyPolicy: false,
            acceptedDataPolicy: true,
            acceptedTos: true
        } as any);

        await component.selectFreeTier();

        expect(navigateSpy).not.toHaveBeenCalledWith(
            ['/onboarding'],
            { queryParams: { returnUrl: '/subscriptions' } }
        );
        expect(setFreeTierSpy).not.toHaveBeenCalled();
        expect(selectFreeTierSpy).not.toHaveBeenCalled();
        expect(component.isLoading).toBe(false);
    });

    it('should reset loading state when document becomes visible', () => {
        // Set component to loading state
        component.isLoading = true;
        component.loadingPriceId = 'price_123';

        // Mock document visibility state to be visible (not hidden)
        Object.defineProperty(document, 'hidden', {
            configurable: true,
            get: () => false
        });

        // Trigger visibilitychange event
        document.dispatchEvent(new Event('visibilitychange'));

        expect(component.isLoading).toBe(false);
        expect(component.loadingPriceId).toBeNull();
    });


    it('should log begin_checkout event on subscribe', async () => {
        const analyticsService = TestBed.inject(AppAnalyticsService);
        const logSpy = vi.spyOn(analyticsService, 'logBeginCheckout');
        const price = { id: 'price_123', currency: 'USD', unit_amount: 1000 };

        authServiceMock.user$ = of(acceptedPoliciesUser as any);

        await component.subscribe(price);

        expect(logSpy).toHaveBeenCalledWith('price_123', 'USD', 10);
    });

    it('should log select_freetier event on selectFreeTier', async () => {
        const analyticsService = TestBed.inject(AppAnalyticsService);
        const logSpy = vi.spyOn(analyticsService, 'logSelectFreeTier');
        const userService = TestBed.inject(AppUserService);
        const setFreeTierSpy = vi.spyOn(userService, 'setFreeTier').mockResolvedValue();

        authServiceMock.user$ = of(acceptedPoliciesUser as any);

        await component.selectFreeTier();

        expect(logSpy).toHaveBeenCalled();
        expect(setFreeTierSpy).toHaveBeenCalled();
    });

    it('should emit loading state changes while selectFreeTier is running', async () => {
        const userService = TestBed.inject(AppUserService);
        vi.spyOn(userService, 'setFreeTier').mockResolvedValue(undefined);
        authServiceMock.user$ = of(acceptedPoliciesUser as any);
        const loadingStateSpy = vi.fn();
        component.loadingStateChange.subscribe(loadingStateSpy);

        await component.selectFreeTier();

        expect(loadingStateSpy).toHaveBeenNthCalledWith(1, true);
        expect(loadingStateSpy).toHaveBeenLastCalledWith(false);
    });

    it('should show an alert and avoid planSelected when selectFreeTier fails', async () => {
        const analyticsService = TestBed.inject(AppAnalyticsService);
        const logSpy = vi.spyOn(analyticsService, 'logSelectFreeTier');
        const userService = TestBed.inject(AppUserService);
        vi.spyOn(userService, 'setFreeTier').mockRejectedValue(new Error('free-tier failed'));
        const planSelectedSpy = vi.spyOn(component.planSelected, 'emit');
        const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => undefined);

        authServiceMock.user$ = of(acceptedPoliciesUser as any);

        await component.selectFreeTier();

        expect(logSpy).toHaveBeenCalled();
        expect(planSelectedSpy).not.toHaveBeenCalled();
        expect(alertSpy).toHaveBeenCalledWith('Failed to select free tier. Please try again.');
        expect(component.isLoading).toBe(false);
        expect(component.loadingPriceId).toBeNull();
        expect(haptics.selection).toHaveBeenCalledTimes(1);
        expect(haptics.error).toHaveBeenCalledTimes(1);
        expect(haptics.success).not.toHaveBeenCalled();
    });

    it('should log manage_subscription event on manageSubscription', async () => {
        const analyticsService = TestBed.inject(AppAnalyticsService);
        const logSpy = vi.spyOn(analyticsService, 'logManageSubscription');

        await component.manageSubscription();

        expect(logSpy).toHaveBeenCalled();
    });

    it('should log restore_purchases events on restorePurchases', async () => {
        const analyticsService = TestBed.inject(AppAnalyticsService);
        const logSpy = vi.spyOn(analyticsService, 'logRestorePurchases');
        const paymentService = TestBed.inject(AppPaymentService);
        vi.spyOn(paymentService, 'restorePurchases').mockResolvedValue('pro');

        await component.restorePurchases();

        expect(logSpy).toHaveBeenCalledWith('initiated');
        expect(logSpy).toHaveBeenCalledWith('success', 'pro');
    });

    it('should show trial copy for recurring paid plans when user is free and trial metadata is valid', () => {
        component.hasPaidSubscriptionHistory = false;
        component.currentRole = 'free';

        const product = {
            metadata: { role: 'pro' }
        } as StripeProduct;

        const price = {
            metadata: { trial_days: '30' },
            recurring: { interval: 'month' }
        } as StripePrice;

        expect(component.shouldShowFirstMonthFreeCopy(product, price)).toBe(true);
        expect(component.getEligibleTrialDays(product, price)).toBe(30);
    });

    it('should not show trial copy for one-time prices or paid users', () => {
        component.hasPaidSubscriptionHistory = false;

        const product = {
            metadata: { role: 'pro' }
        } as StripeProduct;

        const oneTimePrice = {
            metadata: { trial_days: '30' },
            recurring: null
        } as StripePrice;

        const recurringPrice = {
            metadata: { trial_days: '30' },
            recurring: { interval: 'month' }
        } as StripePrice;

        component.currentRole = 'free';
        expect(component.shouldShowFirstMonthFreeCopy(product, oneTimePrice)).toBe(false);

        component.currentRole = 'basic';
        expect(component.shouldShowFirstMonthFreeCopy(product, recurringPrice)).toBe(false);
    });

    it('should not show trial copy when user has paid subscription history', () => {
        component.hasPaidSubscriptionHistory = true;
        component.currentRole = 'free';

        const product = {
            metadata: { role: 'pro' }
        } as StripeProduct;

        const recurringPrice = {
            metadata: { trial_days: '30' },
            recurring: { interval: 'month' }
        } as StripePrice;

        expect(component.shouldShowFirstMonthFreeCopy(product, recurringPrice)).toBe(false);
        expect(component.getEligibleTrialDays(product, recurringPrice)).toBeNull();
    });

    it('renders the configured trial and payment terms for eligible Pro members', async () => {
        const role = 'pro';
        const paymentService = TestBed.inject(AppPaymentService);
        const userService = TestBed.inject(AppUserService);

        const recurringPaidProduct: StripeProduct = {
            id: `prod_${role}`,
            active: true,
            name: 'Pro',
            description: 'Pro plan',
            role,
            images: [],
            metadata: { role },
            prices: [{
                id: 'price_pro',
                active: true,
                currency: 'usd',
                unit_amount: 1000,
                description: 'Monthly pro',
                type: 'recurring',
                interval: 'month',
                interval_count: 1,
                trial_period_days: null,
                metadata: { trial_days: '30' },
                recurring: { interval: 'month' }
            }]
        };

        vi.spyOn(userService, 'getSubscriptionRole').mockResolvedValue('free');
        vi.spyOn(paymentService, 'getProducts').mockReturnValue(of([recurringPaidProduct]));
        vi.spyOn(paymentService, 'hasPaidSubscriptionHistory').mockResolvedValue(false);

        await component.ngOnInit();
        fixture.detectChanges();

        const content = fixture.nativeElement.textContent as string;
        expect(content).toContain('30-day free trial for eligible new members');
        expect(content).toContain('Payment method required.');
        expect(content).toContain('Cancel before your trial ends to avoid payment.');
        expect(content).not.toContain('No card needed.');
    });

    it('should not render trial copy for returning users with paid history', async () => {
        const paymentService = TestBed.inject(AppPaymentService);
        const userService = TestBed.inject(AppUserService);

        const recurringPaidProduct: StripeProduct = {
            id: 'prod_pro',
            active: true,
            name: 'Pro',
            description: 'Pro plan',
            role: 'pro',
            images: [],
            metadata: { role: 'pro' },
            prices: [{
                id: 'price_pro',
                active: true,
                currency: 'usd',
                unit_amount: 2000,
                description: 'Monthly pro',
                type: 'recurring',
                interval: 'month',
                interval_count: 1,
                trial_period_days: null,
                metadata: { trial_days: '30' },
                recurring: { interval: 'month' }
            }]
        };

        vi.spyOn(userService, 'getSubscriptionRole').mockResolvedValue('free');
        vi.spyOn(paymentService, 'getProducts').mockReturnValue(of([recurringPaidProduct]));
        vi.spyOn(paymentService, 'hasPaidSubscriptionHistory').mockResolvedValue(true);

        await component.ngOnInit();
        fixture.detectChanges();

        const content = fixture.nativeElement.textContent as string;
        expect(content).not.toContain('free trial for new members');
    });

    it('should not show trial copy when trial_days metadata is missing or invalid', () => {
        component.hasPaidSubscriptionHistory = false;
        component.currentRole = 'free';

        const product = {
            metadata: { role: 'basic' }
        } as StripeProduct;

        const missingMetadataPrice = {
            recurring: { interval: 'month' }
        } as StripePrice;

        const invalidMetadataPrice = {
            metadata: { trial_days: '0' },
            recurring: { interval: 'month' }
        } as StripePrice;

        expect(component.shouldShowFirstMonthFreeCopy(product, missingMetadataPrice)).toBe(false);
        expect(component.getEligibleTrialDays(product, missingMetadataPrice)).toBeNull();
        expect(component.shouldShowFirstMonthFreeCopy(product, invalidMetadataPrice)).toBe(false);
        expect(component.getEligibleTrialDays(product, invalidMetadataPrice)).toBeNull();
    });

    it('should render the current free plan state as a disabled button', async () => {
        const paymentService = TestBed.inject(AppPaymentService);
        const userService = TestBed.inject(AppUserService);

        const recurringPaidProduct: StripeProduct = {
            id: 'prod_basic',
            active: true,
            name: 'Basic',
            description: 'Basic plan',
            role: 'basic',
            images: [],
            metadata: { role: 'basic' },
            prices: [{
                id: 'price_basic',
                active: true,
                currency: 'usd',
                unit_amount: 1000,
                description: 'Monthly basic',
                type: 'recurring',
                interval: 'month',
                interval_count: 1,
                trial_period_days: null,
                recurring: { interval: 'month' }
            }]
        };

        vi.spyOn(userService, 'getSubscriptionRole').mockResolvedValue('free');
        vi.spyOn(paymentService, 'getProducts').mockReturnValue(of([recurringPaidProduct]));
        vi.spyOn(paymentService, 'hasPaidSubscriptionHistory').mockResolvedValue(false);

        await component.ngOnInit();
        fixture.detectChanges();

        const currentPlanButton = optionalTestElement(fixture.nativeElement.querySelector('button.current-plan-button'), HTMLButtonElement);

        expect(currentPlanButton).toBeTruthy();
        expect(currentPlanButton?.disabled).toBe(true);
        expect(currentPlanButton?.textContent).toContain('Current Plan');
        expect(fixture.nativeElement.querySelector('.current-plan-chip')).toBeNull();
    });

    it('should render an enabled Continue for Free CTA in onboarding when the role is still null', async () => {
        const paymentService = TestBed.inject(AppPaymentService);
        const userService = TestBed.inject(AppUserService);

        const recurringPaidProduct: StripeProduct = {
            id: 'prod_basic',
            active: true,
            name: 'Basic',
            description: 'Basic plan',
            role: 'basic',
            images: [],
            metadata: { role: 'basic' },
            prices: [{
                id: 'price_basic',
                active: true,
                currency: 'usd',
                unit_amount: 1000,
                description: 'Monthly basic',
                type: 'recurring',
                interval: 'month',
                interval_count: 1,
                trial_period_days: null,
                recurring: { interval: 'month' }
            }]
        };

        component.isOnboarding = true;
        vi.spyOn(userService, 'getSubscriptionRole').mockResolvedValue(null);
        vi.spyOn(paymentService, 'getProducts').mockReturnValue(of([recurringPaidProduct]));
        vi.spyOn(paymentService, 'hasPaidSubscriptionHistory').mockResolvedValue(false);

        await component.ngOnInit();
        fixture.detectChanges();

        const buttons = Array.from(fixture.nativeElement.querySelectorAll('button')) as HTMLButtonElement[];
        const continueForFreeButton = buttons.find(button => button.textContent?.includes('Continue for Free')) ?? null;

        expect(continueForFreeButton).toBeTruthy();
        expect(continueForFreeButton?.disabled).toBe(false);
        expect(fixture.nativeElement.textContent).not.toContain('Current Plan');
    });

    it('should render the onboarding Continue for Free CTA only once even when the free product has multiple prices', () => {
        const freeProductWithMultiplePrices: StripeProduct = {
            id: 'free_tier',
            active: true,
            name: 'Free Forever',
            description: 'The essentials to get started',
            role: 'free',
            images: [],
            metadata: { role: 'free' },
            prices: [
                {
                    id: 'free_monthly',
                    active: true,
                    currency: 'usd',
                    unit_amount: 0,
                    description: 'Monthly free',
                    type: 'recurring',
                    interval: 'month',
                    interval_count: 1,
                    trial_period_days: null,
                    recurring: { interval: 'month' }
                },
                {
                    id: 'free_yearly',
                    active: true,
                    currency: 'usd',
                    unit_amount: 0,
                    description: 'Yearly free',
                    type: 'recurring',
                    interval: 'year',
                    interval_count: 1,
                    trial_period_days: null,
                    recurring: { interval: 'year' }
                }
            ]
        };

        component.isOnboarding = true;
        component.currentRole = null;
        component.isLoadingRole = false;
        component.products$ = of([freeProductWithMultiplePrices]);

        fixture.detectChanges();

        const continueForFreeButtons = fixture.debugElement
            .queryAll(By.css('button.continue-free-button'))
            .map(button => button.nativeElement as HTMLButtonElement);

        expect(continueForFreeButtons.length).toBe(1);
    });

    describe('plan action progress', () => {
        const products: StripeProduct[] = (['free', 'basic', 'pro'] as const).map(role => ({
            id: role,
            active: true,
            name: role === 'free' ? 'Starter' : role === 'basic' ? 'Basic' : 'Pro',
            description: role,
            role,
            images: [],
            metadata: { role },
            prices: (role === 'free' ? ['month'] as const : ['month', 'year'] as const).map((interval): StripePrice => ({
                id: role === 'free' ? 'free_price' : `${role}_${interval}`,
                active: true,
                currency: 'eur',
                unit_amount: role === 'free' ? 0 : interval === 'month' ? 299 : 2999,
                description: interval,
                type: 'recurring',
                interval,
                interval_count: 1,
                trial_period_days: 30,
                recurring: { interval, interval_count: 1 }
            }))
        }));

        const prices = products.flatMap(product => product.prices ?? []);

        const getButtons = () => Array.from(requireTestElement(fixture.nativeElement, HTMLElement)
            .querySelectorAll<HTMLButtonElement>('.plan-price-section button'));

        beforeEach(async () => {
            await fixture.whenStable();
            component.isOnboarding = true;
            component.currentRole = null;
            component.isLoadingRole = false;
            component.products$ = of(products);
            fixture.detectChanges();
        });

        it.each(prices)('shows progress only for $id and disables competing choices', async price => {
            let complete!: () => void;
            const pending = new Promise<void>(resolve => { complete = resolve; });
            const checkout = vi.spyOn(TestBed.inject(AppPaymentService), 'appendCheckoutSession').mockReturnValue(pending);
            const selectFree = vi.spyOn(TestBed.inject(AppUserService), 'setFreeTier').mockReturnValue(pending);
            const buttons = getButtons();
            const labels = buttons.map(button => button.textContent?.trim());
            const selectedIndex = prices.findIndex(candidate => candidate.id === price.id);
            const isFree = price.unit_amount === 0;
            const request = isFree ? component.selectFreeTier(price.id) : component.subscribe(price);

            await vi.waitFor(() => expect(isFree ? selectFree : checkout).toHaveBeenCalledTimes(1));
            fixture.detectChanges();

            expect(buttons).toHaveLength(5);
            expect(fixture.nativeElement.querySelectorAll('.plan-price-section mat-spinner')).toHaveLength(1);
            buttons.forEach((button, index) => {
                expect(button.disabled).toBe(true);
                expect(button.getAttribute('aria-busy')).toBe(String(index === selectedIndex));
                expect(button.getAttribute('aria-label')).toContain(labels[index]);

                if (index === selectedIndex) {
                    expect(button.querySelector('.plan-action-content mat-spinner')).toBeTruthy();
                } else {
                    expect(button.textContent?.trim()).toBe(labels[index]);
                    expect(button.querySelector('mat-spinner')).toBeNull();
                }
            });

            await component.selectFreeTier();
            await component.subscribe(prices[1]);
            expect(selectFree).toHaveBeenCalledTimes(isFree ? 1 : 0);
            expect(checkout).toHaveBeenCalledTimes(isFree ? 0 : 1);
            expect(haptics.selection).toHaveBeenCalledTimes(1);
            expect(haptics.success).not.toHaveBeenCalled();
            expect(haptics.error).not.toHaveBeenCalled();

            if (!isFree) {
                expect(fixture.nativeElement.querySelector('[role="status"]').textContent).toContain('Preparing your checkout');
                checkout.mock.calls[0][4]?.('updating'); fixture.detectChanges();
                expect(fixture.nativeElement.querySelector('[role="status"]').textContent).toContain('Updating your checkout');
                expect(haptics.selection).toHaveBeenCalledTimes(1);
            }

            complete();
            await request;
            expect(haptics.success).toHaveBeenCalledTimes(isFree ? 1 : 0);

            if (!isFree) {
                // Checkout keeps its indicator until navigation or returning from Stripe.
                expect(component.isLoading).toBe(true);
                Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
                document.dispatchEvent(new Event('visibilitychange'));
            }

            fixture.detectChanges();
            expect(component.loadingPriceId).toBeNull();
            expect(getButtons().every(button => !button.disabled)).toBe(true);
            expect(fixture.nativeElement.querySelectorAll('.plan-price-section mat-spinner')).toHaveLength(0);
        });

        it.each([
            ['Checkout failed', true],
            ['User cancelled redirection to portal.', false],
        ] as const)('clears the selected indicator after %s', async (message, isError) => {
            const alert = vi.spyOn(window, 'alert').mockImplementation(() => undefined);
            vi.spyOn(TestBed.inject(AppPaymentService), 'appendCheckoutSession').mockRejectedValue(new Error(message));

            await component.subscribe(prices[3]);
            fixture.detectChanges();

            expect(component.isLoading).toBe(false);
            expect(component.loadingPriceId).toBeNull();
            expect(getButtons().every(button => !button.disabled && button.getAttribute('aria-busy') === 'false')).toBe(true);
            expect(fixture.nativeElement.querySelectorAll('.plan-price-section mat-spinner')).toHaveLength(0);
            expect(haptics.selection).toHaveBeenCalledTimes(1);
            expect(haptics.error).toHaveBeenCalledTimes(isError ? 1 : 0);
            expect(haptics.success).not.toHaveBeenCalled();
            expect(alert).toHaveBeenCalledTimes(isError ? 1 : 0);
            alert.mockRestore();
        });

        it('clears checkout progress and shows the timeout message', async () => {
            const alert = vi.spyOn(window, 'alert').mockImplementation(() => undefined);
            const message = 'Checkout is taking longer than expected. Please try again.';
            vi.spyOn(TestBed.inject(AppPaymentService), 'appendCheckoutSession')
                .mockRejectedValue(new CheckoutStartError(message));

            await component.subscribe(prices[3]);
            fixture.detectChanges();

            expect(component.isLoading).toBe(false);
            expect(component.loadingPriceId).toBeNull();
            expect(getButtons().every(button => !button.disabled && button.getAttribute('aria-busy') === 'false')).toBe(true);
            expect(haptics.error).toHaveBeenCalledTimes(1);
            expect(alert).toHaveBeenCalledOnce();
            expect(alert).toHaveBeenCalledWith(message);
            alert.mockRestore();
        });

        it('does not show a checkout error after the pricing page is destroyed', async () => {
            const alert = vi.spyOn(window, 'alert').mockImplementation(() => undefined);
            let rejectCheckout!: (error: Error) => void;
            const pendingCheckout = new Promise<void>((_resolve, reject) => { rejectCheckout = reject; });
            vi.spyOn(TestBed.inject(AppPaymentService), 'appendCheckoutSession')
                .mockReturnValue(pendingCheckout);

            const checkoutPromise = component.subscribe(prices[3]);
            await vi.waitFor(() => expect(rejectCheckout).toBeDefined());
            fixture.destroy();
            rejectCheckout(new Error('Network unavailable'));
            await checkoutPromise;

            expect(alert).not.toHaveBeenCalled();
            expect(haptics.error).not.toHaveBeenCalled();
            alert.mockRestore();
        });
    });

    it('should show a spinner inside the onboarding Continue for Free CTA while selecting free', () => {
        const freeProduct = {
            id: 'free_tier',
            active: true,
            name: 'Free Forever',
            description: 'The essentials to get started',
            role: 'free',
            images: [],
            metadata: { role: 'free' },
            prices: [{
                id: 'free_price',
                active: true,
                currency: 'usd',
                unit_amount: 0,
                description: 'Free forever',
                type: 'recurring',
                interval: 'year',
                interval_count: 1,
                trial_period_days: null,
                recurring: { interval: 'forever' }
            }]
        } as StripeProduct;

        component.isOnboarding = true;
        component.currentRole = null;
        component.isLoadingRole = false;
        component.isLoading = true;
        component.products$ = of([freeProduct]);
        component.loadingPriceId = 'free_price';

        fixture.detectChanges();

        const continueForFreeButton = optionalTestElement(fixture.nativeElement.querySelector('button.continue-free-button'), HTMLButtonElement);

        expect(continueForFreeButton).toBeTruthy();
        expect(continueForFreeButton?.disabled).toBe(true);
        expect(continueForFreeButton?.querySelector('mat-spinner')).toBeTruthy();
        expect(continueForFreeButton?.textContent).not.toContain('Continue for Free');
    });

    it('should call selectFreeTier when the onboarding Continue for Free CTA is clicked', async () => {
        const paymentService = TestBed.inject(AppPaymentService);
        const userService = TestBed.inject(AppUserService);

        const recurringPaidProduct: StripeProduct = {
            id: 'prod_basic',
            active: true,
            name: 'Basic',
            description: 'Basic plan',
            role: 'basic',
            images: [],
            metadata: { role: 'basic' },
            prices: [{
                id: 'price_basic',
                active: true,
                currency: 'usd',
                unit_amount: 1000,
                description: 'Monthly basic',
                type: 'recurring',
                interval: 'month',
                interval_count: 1,
                trial_period_days: null,
                recurring: { interval: 'month' }
            }]
        };

        component.isOnboarding = true;
        vi.spyOn(userService, 'getSubscriptionRole').mockResolvedValue(null);
        vi.spyOn(paymentService, 'getProducts').mockReturnValue(of([recurringPaidProduct]));
        vi.spyOn(paymentService, 'hasPaidSubscriptionHistory').mockResolvedValue(false);
        const selectFreeTierSpy = vi.spyOn(component, 'selectFreeTier').mockResolvedValue(undefined);

        await component.ngOnInit();
        fixture.detectChanges();

        const continueForFreeButton = fixture.debugElement
            .queryAll(By.css('button'))
            .map(button => button.nativeElement as HTMLButtonElement)
            .find(button => button.textContent?.includes('Continue for Free'));

        continueForFreeButton?.click();
        await fixture.whenStable();

        expect(selectFreeTierSpy).toHaveBeenCalledWith('free_price');
    });

    it('should keep showing the disabled Current Plan button outside onboarding when the role is null', async () => {
        const paymentService = TestBed.inject(AppPaymentService);
        const userService = TestBed.inject(AppUserService);

        const recurringPaidProduct: StripeProduct = {
            id: 'prod_basic',
            active: true,
            name: 'Basic',
            description: 'Basic plan',
            role: 'basic',
            images: [],
            metadata: { role: 'basic' },
            prices: [{
                id: 'price_basic',
                active: true,
                currency: 'usd',
                unit_amount: 1000,
                description: 'Monthly basic',
                type: 'recurring',
                interval: 'month',
                interval_count: 1,
                trial_period_days: null,
                recurring: { interval: 'month' }
            }]
        };

        component.isOnboarding = false;
        vi.spyOn(userService, 'getSubscriptionRole').mockResolvedValue(null);
        vi.spyOn(paymentService, 'getProducts').mockReturnValue(of([recurringPaidProduct]));
        vi.spyOn(paymentService, 'hasPaidSubscriptionHistory').mockResolvedValue(false);

        await component.ngOnInit();
        fixture.detectChanges();

        const currentPlanButton = optionalTestElement(fixture.nativeElement.querySelector('button.current-plan-button'), HTMLButtonElement);

        expect(currentPlanButton).toBeTruthy();
        expect(currentPlanButton?.disabled).toBe(true);
        expect(currentPlanButton?.textContent).toContain('Current Plan');
        expect(fixture.nativeElement.textContent).not.toContain('Continue for Free');
    });

    it('shows complimentary Pro expiry and the billing terms instead of renewal details', async () => {
        const userService = TestBed.inject(AppUserService);
        const expiry = Date.now() + 90 * 86_400_000;
        vi.spyOn(userService, 'user').mockReturnValue({ stripeRole: 'pro', complimentaryProUntil: expiry } as never);
        await component.ngOnInit();
        fixture.detectChanges();
        const text = fixture.nativeElement.querySelector('.manage-subscription-container').textContent;
        expect(text).toContain('Complimentary Pro');
        expect(text).toContain('UTC');
        expect(text).toContain('no automatic charge or renewal');
        expect(text).not.toContain('Next renewal');
    });

    it('should render pro subscription details inside manage container', async () => {
        const paymentService = TestBed.inject(AppPaymentService);
        const userService = TestBed.inject(AppUserService);

        const subscription: StripeSubscription = {
            id: 'sub_123',
            status: 'active',
            current_period_end: new Date('2026-01-01T00:00:00Z'),
            current_period_start: new Date('2025-01-01T00:00:00Z'),
            cancel_at_period_end: false
        };

        (subscription as any).items = {
            data: [{
                price: {
                    recurring: {
                        interval: 'month',
                        interval_count: 1
                    },
                    unit_amount: 1200,
                    currency: 'usd'
                }
            }]
        };

        vi.spyOn(userService, 'getSubscriptionRole').mockResolvedValue('pro');
        vi.spyOn(paymentService, 'getUserSubscriptions').mockReturnValue(of([subscription]));

        await component.ngOnInit();
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();

        const content = fixture.nativeElement.textContent as string;
        const title = optionalTestElement(fixture.nativeElement.querySelector('.manage-title'), HTMLElement);
        expect(content).toContain('Pro Membership');
        expect(content).toContain('One included daily workout suggestion');
        expect(content).toContain('Opt in from Dashboard Today');
        expect(content).toContain('separate from your Assistant allowance');
        expect(content).toContain('Renews on');
        expect(content).toContain('Manage & Change Plan');
        expect(content).toContain('Next renewal');
        expect(title?.textContent).toContain('Pro Membership');
        expect(title?.textContent).toContain('Monthly');
        expect(content).toContain('Amount unavailable');
    });

    it('renders a canceled-at-period-end Pro trial inside manage container', async () => {
        const paymentService = TestBed.inject(AppPaymentService);
        const userService = TestBed.inject(AppUserService);

        const subscription: StripeSubscription = {
            id: 'sub_trial',
            status: 'trialing',
            current_period_end: { seconds: 1767225600, nanoseconds: 0 },
            current_period_start: { seconds: 1735689600, nanoseconds: 0 },
            cancel_at_period_end: true
        };

        vi.spyOn(userService, 'getSubscriptionRole').mockResolvedValue('pro');
        vi.spyOn(paymentService, 'getUserSubscriptions').mockReturnValue(of([subscription]));

        await component.ngOnInit();
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();

        const content = fixture.nativeElement.textContent as string;
        expect(content).toContain('Pro Membership');
        expect(content).toContain('Trialing');
        expect(content).toContain('Ends on');
        expect(content).toContain('Ends at period end');
        expect(content).toContain('Amount unavailable');
    });

    it('should distinguish a gifted extension from an ordinary trial', async () => {
        const paymentService = TestBed.inject(AppPaymentService);
        const userService = TestBed.inject(AppUserService);

        const subscription: StripeSubscription = {
            id: 'sub_gifted',
            status: 'trialing',
            current_period_end: { seconds: 1798675200, nanoseconds: 0 },
            current_period_start: { seconds: 1767225600, nanoseconds: 0 },
            cancel_at_period_end: false,
            metadata: {
                qs_gift_type: 'subscription_time',
                qs_gift_months: '3',
            },
        };

        vi.spyOn(userService, 'getSubscriptionRole').mockResolvedValue('pro');
        vi.spyOn(paymentService, 'getUserSubscriptions').mockReturnValue(of([subscription]));

        await component.ngOnInit();
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();

        const content = fixture.nativeElement.textContent as string;
        expect(content).toContain('Complimentary extension');
        expect(content).not.toContain('Trialing');
    });

    it('should show yearly cadence in manage container when active subscription is yearly', async () => {
        const paymentService = TestBed.inject(AppPaymentService);
        const userService = TestBed.inject(AppUserService);

        const subscription: StripeSubscription = {
            id: 'sub_yearly',
            status: 'active',
            current_period_end: new Date('2026-12-31T00:00:00Z'),
            current_period_start: new Date('2026-01-01T00:00:00Z'),
            cancel_at_period_end: false
        };

        (subscription as any).items = [{
            price: {
                recurring: {
                    interval: 'year',
                    interval_count: 1
                }
            }
        }];

        vi.spyOn(userService, 'getSubscriptionRole').mockResolvedValue('pro');
        vi.spyOn(paymentService, 'getUserSubscriptions').mockReturnValue(of([subscription]));

        await component.ngOnInit();
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();

        const content = fixture.nativeElement.textContent as string;
        const title = optionalTestElement(fixture.nativeElement.querySelector('.manage-title'), HTMLElement);
        expect(title?.textContent).toContain('Pro Membership');
        expect(title?.textContent).toContain('Yearly');
        expect(content).not.toContain('Current billing cadence:');
    });

    it('should render a progress bar while renewal callable is pending, then render exact amount', async () => {
        const paymentService = TestBed.inject(AppPaymentService);
        const userService = TestBed.inject(AppUserService);
        let resolveRenewalAmount: ((value: UpcomingRenewalAmountResult) => void) | null = null;

        const renewalPromise = new Promise<UpcomingRenewalAmountResult>((resolve) => {
            resolveRenewalAmount = resolve;
        });

        const subscription: StripeSubscription = {
            id: 'sub_invoice',
            status: 'active',
            current_period_end: new Date('2026-02-01T00:00:00Z'),
            current_period_start: new Date('2026-01-01T00:00:00Z'),
            cancel_at_period_end: false
        };

        vi.spyOn(userService, 'getSubscriptionRole').mockResolvedValue('pro');
        vi.spyOn(paymentService, 'getUserSubscriptions').mockReturnValue(of([subscription]));
        vi.spyOn(paymentService, 'getUpcomingRenewalAmount').mockReturnValue(renewalPromise);

        await component.ngOnInit();
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector(
            'mat-progress-bar[aria-label="Loading next renewal price"]'
        )).toBeTruthy();
        expect(fixture.nativeElement.textContent as string).not.toContain('Calculating…');

        resolveRenewalAmount?.({
            status: 'ready',
            amountMinor: 2000,
            currency: 'USD'
        });
        await fixture.whenStable();
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();

        expect(fixture.nativeElement.textContent as string).toContain('$20');
        expect(fixture.nativeElement.querySelector('mat-progress-bar')).toBeNull();
    });

    it('should render No upcoming charge when callable returns no_upcoming_charge', async () => {
        const paymentService = TestBed.inject(AppPaymentService);
        const userService = TestBed.inject(AppUserService);

        const subscription: StripeSubscription = {
            id: 'sub_discounted',
            status: 'active',
            current_period_end: new Date('2026-02-01T00:00:00Z'),
            current_period_start: new Date('2026-01-01T00:00:00Z'),
            cancel_at_period_end: false
        };

        vi.spyOn(userService, 'getSubscriptionRole').mockResolvedValue('pro');
        vi.spyOn(paymentService, 'getUserSubscriptions').mockReturnValue(of([subscription]));
        vi.spyOn(paymentService, 'getUpcomingRenewalAmount').mockResolvedValue({ status: 'no_upcoming_charge' });

        await component.ngOnInit();
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();

        const content = fixture.nativeElement.textContent as string;
        expect(content).toContain('No upcoming charge');
    });

    it('should render Amount unavailable when callable returns unavailable', async () => {
        const paymentService = TestBed.inject(AppPaymentService);
        const userService = TestBed.inject(AppUserService);

        const subscription: StripeSubscription = {
            id: 'sub_unavailable',
            status: 'active',
            current_period_end: new Date('2026-02-01T00:00:00Z'),
            current_period_start: new Date('2026-01-01T00:00:00Z'),
            cancel_at_period_end: false
        };

        vi.spyOn(userService, 'getSubscriptionRole').mockResolvedValue('pro');
        vi.spyOn(paymentService, 'getUserSubscriptions').mockReturnValue(of([subscription]));
        vi.spyOn(paymentService, 'getUpcomingRenewalAmount').mockResolvedValue({ status: 'unavailable' });

        await component.ngOnInit();
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();

        expect(fixture.nativeElement.textContent as string).toContain('Amount unavailable');
    });

    it('should ignore stale renewal result after subscriptions become empty', async () => {
        const paymentService = TestBed.inject(AppPaymentService);
        const userService = TestBed.inject(AppUserService);
        let resolveRenewalAmount: ((value: UpcomingRenewalAmountResult) => void) | null = null;

        const renewalPromise = new Promise<UpcomingRenewalAmountResult>((resolve) => {
            resolveRenewalAmount = resolve;
        });

        const subscriptions$ = new Subject<StripeSubscription[]>();

        vi.spyOn(userService, 'getSubscriptionRole').mockResolvedValue('pro');
        vi.spyOn(paymentService, 'getUserSubscriptions').mockReturnValue(subscriptions$.asObservable());
        vi.spyOn(paymentService, 'getUpcomingRenewalAmount').mockReturnValue(renewalPromise);

        await component.ngOnInit();
        subscriptions$.next([{
            id: 'sub_pending',
            status: 'active',
            current_period_end: new Date('2026-06-15T12:00:00Z'),
            current_period_start: new Date('2026-05-15T12:00:00Z'),
            cancel_at_period_end: false
        }]);
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector(
            'mat-progress-bar[aria-label="Loading next renewal price"]'
        )).toBeTruthy();

        subscriptions$.next([]);
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();
        expect(fixture.nativeElement.textContent as string).toContain('Subscription details are syncing. Refresh in a moment.');

        resolveRenewalAmount?.({
            status: 'ready',
            amountMinor: 2500,
            currency: 'USD'
        });
        await fixture.whenStable();
        fixture.detectChanges();

        const content = fixture.nativeElement.textContent as string;
        expect(content).toContain('Subscription details are syncing. Refresh in a moment.');
        expect(content).not.toContain('$25');
    });

    it('should ignore a pending renewal result after the subscription listener errors', async () => {
        const paymentService = TestBed.inject(AppPaymentService);
        const userService = TestBed.inject(AppUserService);
        let resolveRenewalAmount: ((value: UpcomingRenewalAmountResult) => void) | null = null;

        const renewalPromise = new Promise<UpcomingRenewalAmountResult>((resolve) => {
            resolveRenewalAmount = resolve;
        });

        const subscriptions$ = new Subject<StripeSubscription[]>();

        vi.spyOn(userService, 'getSubscriptionRole').mockResolvedValue('pro');
        vi.spyOn(paymentService, 'getUserSubscriptions').mockReturnValue(subscriptions$.asObservable());
        vi.spyOn(paymentService, 'getUpcomingRenewalAmount').mockReturnValue(renewalPromise);

        await component.ngOnInit();
        subscriptions$.next([{
            id: 'sub_pending_error',
            status: 'active',
            current_period_end: new Date('2026-06-15T12:00:00Z'),
            current_period_start: new Date('2026-05-15T12:00:00Z'),
            cancel_at_period_end: false
        }]);
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector(
            'mat-progress-bar[aria-label="Loading next renewal price"]'
        )).toBeTruthy();

        subscriptions$.error(Object.assign(new Error('Missing or insufficient permissions.'), {
            code: 'permission-denied'
        }));
        fixture.detectChanges();
        expect(fixture.nativeElement.textContent as string).toContain('Subscription details are syncing. Refresh in a moment.');

        resolveRenewalAmount?.({
            status: 'ready',
            amountMinor: 2500,
            currency: 'USD'
        });
        await fixture.whenStable();
        fixture.detectChanges();

        const content = fixture.nativeElement.textContent as string;
        expect(content).toContain('Subscription details are syncing. Refresh in a moment.');
        expect(content).not.toContain('$25');
    });

    it('should select summary using latest created timestamp before period-end fallback', async () => {
        const paymentService = TestBed.inject(AppPaymentService);
        const userService = TestBed.inject(AppUserService);

        vi.spyOn(userService, 'getSubscriptionRole').mockResolvedValue('pro');
        vi.spyOn(paymentService, 'getUserSubscriptions').mockReturnValue(of([
            {
                id: 'sub_older_created_later_period',
                status: 'active',
                created: new Date('2026-01-01T12:00:00Z'),
                current_period_end: new Date('2026-12-31T12:00:00Z'),
                current_period_start: new Date('2026-12-01T12:00:00Z'),
                cancel_at_period_end: false
            },
            {
                id: 'sub_newer_created_earlier_period',
                status: 'active',
                created: new Date('2026-02-01T12:00:00Z'),
                current_period_end: new Date('2026-06-15T12:00:00Z'),
                current_period_start: new Date('2026-05-15T12:00:00Z'),
                cancel_at_period_end: false
            }
        ] as StripeSubscription[]));
        vi.spyOn(paymentService, 'getUpcomingRenewalAmount').mockResolvedValue({
            status: 'ready',
            amountMinor: 2000,
            currency: 'USD'
        });

        await component.ngOnInit();
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();

        const content = fixture.nativeElement.textContent as string;
        expect(content).toContain('Jun 15, 2026');
        expect(content).not.toContain('Dec 31, 2026');
    });

    it('should use latest period end when created timestamps are tied', async () => {
        const paymentService = TestBed.inject(AppPaymentService);
        const userService = TestBed.inject(AppUserService);

        vi.spyOn(userService, 'getSubscriptionRole').mockResolvedValue('pro');
        vi.spyOn(paymentService, 'getUserSubscriptions').mockReturnValue(of([
            {
                id: 'sub_lower_period',
                status: 'active',
                created: new Date('2026-02-01T12:00:00Z'),
                current_period_end: new Date('2026-06-01T12:00:00Z'),
                current_period_start: new Date('2026-05-01T12:00:00Z'),
                cancel_at_period_end: false
            },
            {
                id: 'sub_higher_period',
                status: 'active',
                created: new Date('2026-02-01T12:00:00Z'),
                current_period_end: new Date('2026-07-01T12:00:00Z'),
                current_period_start: new Date('2026-06-01T12:00:00Z'),
                cancel_at_period_end: false
            }
        ] as StripeSubscription[]));
        vi.spyOn(paymentService, 'getUpcomingRenewalAmount').mockResolvedValue({
            status: 'ready',
            amountMinor: 2000,
            currency: 'USD'
        });

        await component.ngOnInit();
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();

        const content = fixture.nativeElement.textContent as string;
        expect(content).toContain('Jul 1, 2026');
        expect(content).not.toContain('Jun 1, 2026');
    });

});
