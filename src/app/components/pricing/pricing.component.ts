import { AnalyzeSetupComponent } from '../analyze-setup/analyze-setup.component';
import { AnalyzeSetupService, analyzeVariant } from '../../services/analyze-setup.service';
import { MatRadioModule } from '@angular/material/radio';
import { hasComplimentaryPro } from '@shared/complimentary-pro';
import { PageHeaderComponent } from '../shared/page-header/page-header.component';
import { SyncCompatibilityComponent } from '../shared/sync-compatibility/sync-compatibility.component';
import { toSignal } from '@angular/core/rxjs-interop';
import { safeOnboardingResumeUrl } from '../../helpers/onboarding-navigation.helper';
import { AppWindowService } from '../../services/app.window.service';
import { Component, OnInit, OnDestroy, computed, inject, Output, EventEmitter, PLATFORM_ID, Input, signal } from '@angular/core';
import { DAILY_WORKOUT_PRO_BENEFIT } from '../public-seo/workout-generation.content';
import { CommonModule, isPlatformBrowser } from '@angular/common';
import { MatCardModule } from '@angular/material/card';
import { MatButtonModule } from '@angular/material/button';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatIconModule } from '@angular/material/icon';
import { MatChipsModule } from '@angular/material/chips';
import { AppPaymentService, CheckoutStartError, StripeProduct, StripeSubscription, StripePrice } from '../../services/app.payment.service';
import { AppAuthService } from '../../authentication/app.auth.service';
import { AppUserService } from '../../services/app.user.service';
import { AppAnalyticsService } from '../../services/app.analytics.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { Auth } from 'app/firebase/auth';
import { LoggerService } from '../../services/logger.service';
import { BehaviorSubject, catchError, tap, Observable, Subscription, combineLatest, firstValueFrom, map, of, shareReplay, take } from 'rxjs';
import { StripeRole } from '../../models/stripe-role.model';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { User } from '@sports-alliance/sports-lib';
import { UpcomingRenewalAmountResult } from '@shared/stripe-renewal';

import { environment } from '../../../environments/environment';

import { MatDialog } from '@angular/material/dialog';
import { ConfirmationDialogComponent } from '../confirmation-dialog/confirmation-dialog.component';
import { POLICY_CONTENT } from '../../shared/policies.content';
import { buildPlanFeatures, type PlanFeature } from './plan-features';
import { getNumberFormatter } from '../../helpers/number-format.helper';
import { membershipPriceId, membershipPriceIdFromReturnUrl, membershipReturnUrl, prioritizeMembershipSelection } from '../../helpers/membership-selection.helper';

const FREE_PRICE_ID = 'free_price';

interface SubscriptionSummary {
    status: StripeSubscription['status'];
    cancelAtPeriodEnd: boolean;
    currentPeriodEnd: Date | null;
    isTrialing: boolean;
    isComplimentaryExtension: boolean;
    billingCadenceDisplay: string;
    isRenewalAmountLoading: boolean;
    renewalAmountDisplay: string;
}

@Component({
    selector: 'app-pricing',
    standalone: true,
    imports: [
        CommonModule,
        PageHeaderComponent,
        SyncCompatibilityComponent, AnalyzeSetupComponent, MatRadioModule,
        MatCardModule,
        MatButtonModule,
        RouterLink,
        MatProgressSpinnerModule,
        MatProgressBarModule,
        MatIconModule,
        MatChipsModule
    ],
    templateUrl: './pricing.component.html',
    styleUrls: ['./pricing.component.scss']
})
export class PricingComponent implements OnInit, OnDestroy {
    readonly dailyWorkoutBenefit = DAILY_WORKOUT_PRO_BENEFIT;
    readonly planFeatures = new Map<string, PlanFeature[]>([
        ['free', buildPlanFeatures('free')],
        ['pro', buildPlanFeatures('pro', DAILY_WORKOUT_PRO_BENEFIT)],
    ]);
    @Input() isOnboarding = false;
    @Input() onboardingUser: User | null = null;
    @Input() onboardingBusy = false;
    @Input() onboardingResumeUrl: string | null = null;
    private readonly windowService = inject(AppWindowService);
    @Output() planSelected = new EventEmitter<void>();
    @Output() loadingStateChange = new EventEmitter<boolean>();

    products$: Observable<StripeProduct[]> | null = null;
    readonly selectedPriceId = signal<string | null>(null);
    readonly selectionUnavailable = signal(false);
    private loadedRole: StripeRole | null = null;
    private readonly hasPaidPro = signal(false);
    isLoading = false;
    loadingPriceId: string | null = null;
    readonly checkoutProgress = signal('Preparing your checkout…');
    activeSubscriptions$: Observable<StripeSubscription[]> | null = null;
    private readonly subscriptionSummarySubject = new BehaviorSubject<SubscriptionSummary | null>(null);
    subscriptionSummary$: Observable<SubscriptionSummary | null> = this.subscriptionSummarySubject.asObservable();
    hasPaidSubscriptionHistory: boolean | null = null;
    private readonly requiredPolicies = POLICY_CONTENT.filter((policy) => !!policy.checkboxLabel && !policy.isOptional);
    private subscriptionsListener: Subscription | null = null;
    private renewalSummarySequence = 0;
    private initializationSequence = 0;
    private destroyed = false;

    private platformId = inject(PLATFORM_ID);
    private authService = inject(AppAuthService);
    private auth = inject(Auth);
    private userService = inject(AppUserService);
    get currentRole(): StripeRole | null {
        const profile = this.userService.user?.();

        return profile?.complimentaryProUntil ? profile.stripeRole ?? null : this.loadedRole;
    }

    set currentRole(role: StripeRole | null) {
        this.loadedRole = role;
    }

    get complimentaryProUntil(): number | null {
        const profile = this.userService.user?.();

        return !this.hasPaidPro() && hasComplimentaryPro(profile) ? profile?.complimentaryProUntil ?? null : null;
    }

    get basicRetirementCompleted(): boolean {
        return this.userService.user?.()?.basicRetirementCompleted === true;
    }

    private analyticsService = inject(AppAnalyticsService);
    readonly haptics = inject(AppHapticsService);
    private logger = inject(LoggerService);
    private router = inject(Router);
    private readonly route = inject(ActivatedRoute, { optional: true });

    readonly analyzeSetup = inject(AnalyzeSetupService);
    private readonly params = toSignal(this.route?.queryParamMap ?? of(this.route?.snapshot?.queryParamMap));
    readonly guided = computed(() => {
        const user = this.userService.user?.();
        const params = this.params();

        if (this.isOnboarding || !user?.uid || user.uid !== this.authService.currentUser?.uid || !params) return null;
        const setup = this.analyzeSetup.forOwner(user.uid);

        if (!setup || (setup.stage !== 'offer' && setup.stage !== 'checkout')) return null;
        const explicit = params.get('setup') === 'analyze' && params.keys.length === 1;

        if (!explicit && !this.analyzeSetup.checkoutReturn(user.uid, params)) return null;

        return { user, provider: setup.provider, choosing: analyzeVariant(user.uid) === 'provider_first' && !setup.provider };
    });
    readonly returned = signal(false);
    readonly billingChoice = signal<string | null>(null);
    guidedPrices$: Observable<{ price: StripePrice; trial: number | null; savings: string | null }[]> | null = null;
    private offerLogged = false;

    selectBilling(id: string): void {
        this.billingChoice.set(id);
        const guided = this.guided();

        if (guided) void this.analyzeSetup.update(guided.user.uid, { priceId: id });
        this.haptics.selection();
    }

    private onPricesShown(): void {
        const guided = this.guided();

        if (guided && !guided.choosing && !this.offerLogged) {
            this.offerLogged = this.analyticsService.logAnalyzeSetup(guided.user.uid, 'onboarding_offer_viewed');
        }
    }

    readonly setupMode = toSignal(
        (this.route?.queryParamMap ?? of(this.route?.snapshot?.queryParamMap)).pipe(map(params => {
            const setup = params?.get('setup');

            return setup === 'analyze' || setup === 'sync' ? setup : null;
        })),
        { initialValue: null },
    );
    readonly syncSetup = computed(() => this.setupMode() === 'sync');

    constructor(
        private paymentService: AppPaymentService,
        private dialog: MatDialog,
    ) { }

    isLoadingRole = true;

    ngOnInit(): Promise<void> {
        return this.loadPlans();
    }

    retryPlans(): void {
        this.haptics.selection();
        this.billingChoice.set(null);
        void this.loadPlans();
    }

    private async loadPlans(): Promise<void> {
        if (this.destroyed) {
            return;
        }

        const initializationId = ++this.initializationSequence;
        this.renewalSummarySequence++;
        this.subscriptionsListener?.unsubscribe();
        this.subscriptionsListener = null;
        this.activeSubscriptions$ = null;
        this.hasPaidPro.set(false);
        this.subscriptionSummarySubject.next(null);
        this.isLoadingRole = true;

        // Define a synthetic "Free" product that matches the StripeProduct structure
        const freeProduct: StripeProduct = {
            id: 'free_tier',
            active: true,
            name: 'Free Forever',
            description: 'The essentials to get started',
            images: [],
            role: 'free',
            metadata: { role: 'free' },
            prices: [{
                id: FREE_PRICE_ID,
                active: true,
                currency: 'USD',
                unit_amount: 0,
                description: 'Free price',
                type: 'recurring',
                interval: 'year',
                interval_count: 1,
                trial_period_days: 0,
                recurring: { interval: 'forever' as any }
            }]
        };

        const selectionParams$ = this.route?.queryParamMap ?? of(this.route?.snapshot?.queryParamMap);
        this.products$ = combineLatest([this.paymentService.getProducts(), selectionParams$]).pipe(
            map(([products, params]) => {
                const requestedPriceId = membershipPriceId(params?.get('priceId'))
                    ?? membershipPriceIdFromReturnUrl(params?.get('returnUrl'));

                const proProducts = products.filter(product => (product.metadata?.role ?? product.role) === 'pro');
                const offeredProducts = params?.get('setup') === 'sync' ? proProducts : [...proProducts, freeProduct];
                const selection = prioritizeMembershipSelection(offeredProducts, requestedPriceId);
                this.selectedPriceId.set(selection.selectedPriceId);
                this.selectionUnavailable.set(selection.selectionUnavailable);

                return selection.products;
            }),
            shareReplay({ bufferSize: 1, refCount: true }),
        );

        this.guidedPrices$ = this.products$.pipe(
            map(products => products.filter(product => product.active && (product.metadata?.role ?? product.role) === 'pro')
                .flatMap(product => (product.prices ?? []).filter(price => price.active && Number.isSafeInteger(price.unit_amount)
                    && price.unit_amount > 0 && membershipPriceId(price.id)
                    && this.getRecurringCadence(price)).map(price => ({
                        price, trial: this.getEligibleTrialDays(product, price),
                        savings: this.getYearlySavingsLabel(product, price),
                    })))),
            tap(prices => {
                const owner = this.guided()?.user.uid;
                const preferred = this.billingChoice() ?? this.analyzeSetup.forOwner(owner)?.priceId;
                this.billingChoice.set(prices.some(item => item.price.id === preferred) ? preferred : null);

                if (prices.length) this.onPricesShown();
            }),
            catchError(() => of([])),
        );

        // Initial load
        const [role, hasPaidSubscriptionHistory] = await Promise.all([
            this.userService.getSubscriptionRole(),
            this.paymentService.hasPaidSubscriptionHistory()
        ]);

        if (!this.isCurrentInitialization(initializationId)) {
            return;
        }

        this.currentRole = role;
        this.hasPaidSubscriptionHistory = hasPaidSubscriptionHistory;
        this.isLoadingRole = false;
        const uid = this.authService.currentUser?.uid;
        const params = this.params();

        if (!this.isOnboarding && uid && params && this.analyzeSetup.checkoutReturn(uid, params)) {
            this.returned.set(true);
            this.analyticsService.logAnalyzeSetup(uid, 'onboarding_checkout_returned');

            if (!params.keys.length) {
                await this.router.navigate(['/subscriptions'], { queryParams: { setup: 'analyze' }, replaceUrl: true });
            }

            this.analyzeSetup.update(uid, { stage: 'offer' });
        }

        // Reactive update: specific to subscription changes
        // When the subscriptions collection updates (Stripe extension sync),
        // we force-refresh the user token to get the new claims (set by Cloud Function).
        const subscriptions$ = this.paymentService.getUserSubscriptions().pipe(
            map(subs => {
                void this.userService.getSubscriptionRole()
                    .then(newRole => {
                        if (!this.isCurrentInitialization(initializationId)) {
                            return;
                        }

                        if (this.currentRole !== newRole) {
                            this.currentRole = newRole;
                        }
                    })
                    .catch((error) => {
                        if (!this.isCurrentInitialization(initializationId)) {
                            return;
                        }

                        this.logger.error('Failed to refresh subscription role after subscription update', error);
                    });

                return subs.filter(sub => sub.role !== 'free');
            })
        );

        this.activeSubscriptions$ = subscriptions$;
        this.subscriptionsListener = subscriptions$.subscribe({
            next: (subs) => {
                if (!this.isCurrentInitialization(initializationId)) {
                    return;
                }

                this.hasPaidPro.set(subs.some(sub => sub.role === 'pro' && (sub.status === 'active' || sub.status === 'trialing')));
                void this.refreshSubscriptionSummary(subs);
            },
            error: (error) => {
                if (!this.isCurrentInitialization(initializationId)) {
                    return;
                }

                this.renewalSummarySequence++;
                const code = (error as { code?: unknown } | null)?.code;
                this.logger.warn('[PricingComponent] Subscription listener unavailable; preserving the claim-derived role.', {
                    code: typeof code === 'string' ? code : null,
                });
                this.subscriptionSummarySubject.next(null);
            }
        });

        // Reset loading state if user returns to the tab (e.g. from Stripe Checkout via back button)
        if (isPlatformBrowser(this.platformId)) {
            document.addEventListener('visibilitychange', this.handleVisibilityChange);
        }
    }

    ngOnDestroy() {
        this.destroyed = true;
        this.initializationSequence++;
        this.renewalSummarySequence++;
        this.subscriptionsListener?.unsubscribe();

        if (isPlatformBrowser(this.platformId)) {
            document.removeEventListener('visibilitychange', this.handleVisibilityChange);
        }
    }

    private isCurrentInitialization(initializationId: number): boolean {
        return !this.destroyed && this.initializationSequence === initializationId;
    }

    private handleVisibilityChange = () => {
        if (isPlatformBrowser(this.platformId) && !document.hidden) {
            this.logger.log('Page became visible, resetting loading state');
            this.setLoadingState(false);
        }
    };

    private setLoadingState(isLoading: boolean): void {
        this.isLoading = isLoading;

        if (!isLoading) {
            this.loadingPriceId = null;
        }

        this.loadingStateChange.emit(isLoading);
    }

    private isYearlyRecurringPrice(price: StripePrice): boolean {
        const cadence = this.getRecurringCadence(price);

        return cadence?.interval === 'year';
    }

    getSubscribeButtonLabel(price: StripePrice): string {
        if (price.type !== 'recurring') {
            return 'Buy Now';
        }

        const cadence = this.getRecurringCadence(price);

        if (!cadence) {
            return 'Choose Plan';
        }

        if (cadence.intervalCount === 1) {
            if (cadence.interval === 'year') {
                return 'Choose Yearly';
            }

            if (cadence.interval === 'month') {
                return 'Choose Monthly';
            }

            if (cadence.interval === 'week') {
                return 'Choose Weekly';
            }

            return 'Choose Daily';
        }

        const intervalUnit = this.getIntervalUnit(cadence.interval, cadence.intervalCount);

        return `Choose Every ${cadence.intervalCount} ${this.capitalize(intervalUnit)}`;
    }

    getPriceIntervalLabel(price: StripePrice): string {
        const recurringInterval = (price.recurring?.interval as string | undefined) ?? null;

        if (recurringInterval === 'forever') {
            return 'forever';
        }

        const cadence = this.getRecurringCadence(price);

        if (!cadence) {
            return 'billing period';
        }

        if (cadence.intervalCount === 1) {
            return cadence.interval;
        }

        return `${cadence.intervalCount} ${this.getIntervalUnit(cadence.interval, cadence.intervalCount)}`;
    }

    getYearlySavingsLabel(product: StripeProduct, price: StripePrice): string | null {
        if (!this.isYearlyRecurringPrice(price)) {
            return null;
        }

        const yearlyAnnualizedAmount = this.getAnnualizedAmount(price);

        if (yearlyAnnualizedAmount === null) {
            return null;
        }

        const monthlyCandidates = (product.prices ?? []).filter((candidatePrice) => {
            if (candidatePrice.id === price.id || candidatePrice.type !== 'recurring') {
                return false;
            }

            const candidateInterval = candidatePrice.recurring?.interval ?? candidatePrice.interval;

            if (candidateInterval !== 'month') {
                return false;
            }

            if (candidatePrice.currency?.toLowerCase() !== price.currency?.toLowerCase()) {
                return false;
            }

            return this.getAnnualizedAmount(candidatePrice) !== null;
        });

        const monthlyPrice = monthlyCandidates.find((candidatePrice) => this.getRecurringIntervalCount(candidatePrice) === 1)
            ?? monthlyCandidates[0];

        const monthlyAnnualizedAmount = monthlyPrice ? this.getAnnualizedAmount(monthlyPrice) : null;

        if (monthlyAnnualizedAmount === null) {
            return null;
        }

        const savingsMinor = monthlyAnnualizedAmount - yearlyAnnualizedAmount;

        if (savingsMinor <= 0) {
            return null;
        }

        const savingsPercent = Math.round((savingsMinor / monthlyAnnualizedAmount) * 100);

        if (savingsPercent <= 0) {
            return null;
        }

        return `Save ${savingsPercent}% vs monthly`;
    }

    private getAnnualizedAmount(price: StripePrice): number | null {
        if (typeof price.unit_amount !== 'number' || price.unit_amount <= 0) {
            return null;
        }

        const cadence = this.getRecurringCadence(price);

        if (!cadence) {
            return null;
        }

        if (cadence.interval === 'month') {
            return price.unit_amount * (12 / cadence.intervalCount);
        }

        if (cadence.interval === 'year') {
            return price.unit_amount / cadence.intervalCount;
        }

        return null;
    }

    private getRecurringCadence(price: StripePrice): { interval: 'day' | 'week' | 'month' | 'year'; intervalCount: number } | null {
        if (price.type !== 'recurring') {
            return null;
        }

        const interval = this.normalizeRecurringInterval(price.recurring?.interval) ?? this.normalizeRecurringInterval(price.interval);
        const intervalCount = this.getRecurringIntervalCount(price);

        if (!interval || !intervalCount) {
            return null;
        }

        return { interval, intervalCount };
    }

    private getRecurringIntervalCount(price: StripePrice): number | null {
        const intervalCount = price.recurring?.interval_count ?? price.interval_count ?? 1;

        if (!Number.isInteger(intervalCount) || intervalCount <= 0) {
            return null;
        }

        return intervalCount;
    }

    private getIntervalUnit(interval: 'day' | 'week' | 'month' | 'year', intervalCount: number): string {
        const plural = intervalCount === 1 ? '' : 's';

        return `${interval}${plural}`;
    }

    private capitalize(value: string): string {
        return value.length > 0 ? value[0].toUpperCase() + value.slice(1) : value;
    }

    private normalizeRecurringInterval(interval: string | null | undefined): 'day' | 'week' | 'month' | 'year' | null {
        if (interval === 'day' || interval === 'week' || interval === 'month' || interval === 'year') {
            return interval;
        }

        return null;
    }

    shouldShowYearlySwitchHint(product: StripeProduct, price: StripePrice): boolean {
        const role = product.metadata?.['role'];

        if (role !== 'pro') {
            return false;
        }

        if (price.type !== 'recurring') {
            return false;
        }

        const cadence = this.getRecurringCadence(price);

        if (!cadence || cadence.interval !== 'month') {
            return false;
        }

        return (product.prices ?? []).some((candidatePrice) => this.isYearlyRecurringPrice(candidatePrice));
    }

    shouldShowFirstMonthFreeCopy(product: StripeProduct, price: StripePrice): boolean {
        return this.getEligibleTrialDays(product, price) !== null;
    }

    getEligibleTrialDays(product: StripeProduct, price: StripePrice): number | null {
        if (this.hasPaidSubscriptionHistory !== false) {
            return null;
        }

        const role = product.metadata?.['role'];

        if (role !== 'pro') {
            return null;
        }

        if (price.type === 'one_time' || (!price.recurring && !this.getRecurringCadence(price))) {
            return null;
        }

        if (!!this.currentRole && this.currentRole !== 'free') {
            return null;
        }

        return this.resolveMetadataTrialDays(price.metadata?.trial_days);
    }

    private resolveMetadataTrialDays(metadataTrialDays: string | undefined): number | null {
        if (typeof metadataTrialDays !== 'string') {
            return null;
        }

        const normalizedTrialDays = metadataTrialDays.trim();

        if (!/^[1-9]\d*$/.test(normalizedTrialDays)) {
            return null;
        }

        return Number.parseInt(normalizedTrialDays, 10);
    }

    shouldShowOnboardingFreeContinue(product: StripeProduct): boolean {
        return this.isOnboarding && product.metadata?.['role'] === 'free' && this.currentRole === null;
    }

    isCurrentPlan(product: StripeProduct): boolean {
        return (product.metadata?.['role'] === 'free' && (!this.currentRole || this.currentRole === 'free'))
            || (!!this.currentRole && product.metadata?.['role'] === this.currentRole);
    }

    async subscribe(price: any) {
        if (this.isLoading || this.onboardingBusy) {
            return;
        }

        const priceId = typeof price === 'string' ? price : price.id;

        if (!this.authService.currentUser) {
            this.router.navigate(['/login'], { queryParams: { returnUrl: membershipReturnUrl(priceId) } });

            return;
        }

        const owner = this.authService.currentUser.uid;
        const userWithRequiredPolicies = await this.getUserWithRequiredPolicies(priceId);

        if (owner !== this.authService.currentUser?.uid) return;

        if (!userWithRequiredPolicies || this.onboardingBusy || this.isLoading || this.destroyed) {
            return;
        }

        // Handle both price object and legacy string ID for backward compatibility
        this.haptics.selection();

        // Double-Billing Protection:
        // Members with an existing subscription manage it through the billing portal.
        // They must manage/swap their existing subscription via the Portal.
        if (this.currentRole === 'pro') {
            this.loadingPriceId = priceId;
            await this.manageSubscription();

            if (!this.isLoading) {
                this.loadingPriceId = null;
            }

            return;
        }

        this.loadingPriceId = priceId;
        this.checkoutProgress.set('Preparing your checkout…');
        this.setLoadingState(true);

        try {
            this.analyticsService.logBeginCheckout(
                priceId,
                typeof price !== 'string' ? price.currency : undefined,
                typeof price !== 'string' ? price.unit_amount / 100 : undefined
            );
            const resume = this.isOnboarding ? safeOnboardingResumeUrl(this.onboardingResumeUrl) : null;
            const guided = this.guided();

            if (guided) {
                await this.analyzeSetup.update(guided.user.uid, { stage: 'checkout', priceId });

                if (this.destroyed || this.authService.currentUser?.uid !== guided.user.uid) return;
            } else if (this.analyzeSetup.forOwner(userWithRequiredPolicies.uid)) {
                this.analyzeSetup.clear();
            }

            const successUrl = resume
                ? `${this.windowService.currentDomain}/payment/success?onboarding=${encodeURIComponent(resume)}`
                : guided ? `${this.windowService.currentDomain}/payment/success?setup=analyze`
                : this.syncSetup() ? `${this.windowService.currentDomain}/payment/success?setup=sync` : undefined;

            const cancelUrl = resume ? `${this.windowService.currentDomain}${resume}`
                : this.setupMode() ? `${this.windowService.currentDomain}/subscriptions?setup=${this.setupMode()}` : undefined;

            await this.paymentService.appendCheckoutSession(price, successUrl, cancelUrl, () => !this.destroyed, () => {
                if (!this.destroyed) this.checkoutProgress.set('Updating your checkout…');
            });
        } catch (error) {
            if (this.destroyed) {
                return;
            }

            if (this.guided()) this.analyzeSetup.update(userWithRequiredPolicies.uid, { stage: 'offer' });
            const errorMessage = (error as Error).message || '';

            if (errorMessage === 'User cancelled redirection to portal.') {
                this.logger.log('User cancelled subscription management.');
            } else if (errorMessage.startsWith('SUBSCRIPTION_RESTORED:')) {
                const role = errorMessage.split(':')[1];
                this.showSubscriptionRestoredDialog(role);
            } else {
                this.haptics.error();

                if (!(error instanceof CheckoutStartError)) {
                    this.logger.error('Error starting checkout:', error);
                }

                alert(error instanceof CheckoutStartError ? error.message : 'Failed to start checkout. Please try again.');
            }

            this.setLoadingState(false);
        }
    }

    async manageSubscription() {
        if (this.onboardingBusy || this.isLoading || this.destroyed) return;

        if (this.complimentaryProUntil) {
            this.haptics.selection();
        } else if (this.currentRole === 'pro') {
            const htmlMessage = `You will be redirected to our secure billing portal where you can manage your plan and payment methods.<br><br>` +
                `<strong>Important:</strong> If you cancel, you will keep your features through the current billing period and for a 30-day grace period after it ends. ` +
                `After that, your device sync will be disconnected, and your new plan limits will apply to future uploads. Existing activities are not automatically deleted.`;

            const confirmed = await firstValueFrom(
                this.dialog.open(ConfirmationDialogComponent, {
                    data: {
                        title: 'Manage Subscription',
                        htmlMessage,
                        confirmText: 'Manage Subscription',
                        cancelText: 'Cancel'
                    }
                }).afterClosed()
            );

            if (!confirmed || this.onboardingBusy || this.destroyed) {
                return;
            }
        }

        this.analyticsService.logManageSubscription();
        this.setLoadingState(true);

        try {
            if (this.syncSetup()) await this.paymentService.manageSubscriptions(undefined, 'sync');
            else await this.paymentService.manageSubscriptions();
        } catch (error) {
            this.haptics.error();

            if (!(error instanceof CheckoutStartError)) {
                this.logger.error('Error managing subscription:', error);
            }

            alert(error instanceof CheckoutStartError ? error.message : 'Failed to redirect to subscription management. Please try again.');
            this.setLoadingState(false);
        }
    }

    async selectFreeTier(priceId: string = FREE_PRICE_ID) {
        if (this.isLoading || this.onboardingBusy) {
            return;
        }

        if (!this.authService.currentUser) {
            this.router.navigate(['/login'], { queryParams: { returnUrl: this.getReturnUrl() } });

            return;
        }

        const userWithRequiredPolicies = await this.getUserWithRequiredPolicies();

        if (!userWithRequiredPolicies || this.onboardingBusy || this.isLoading || this.destroyed) {
            return;
        }

        this.loadingPriceId = priceId;
        this.setLoadingState(true);
        this.haptics.selection();

        try {
            this.analyticsService.logSelectFreeTier();
            await this.userService.setFreeTier(userWithRequiredPolicies);

            if (this.destroyed) return;
            this.haptics.success();
            this.logger.log('Free tier selected. Waiting for reactive updates to handle navigation.');
            this.planSelected.emit();
        } catch (error) {
            this.haptics.error();
            this.logger.error('Error selecting free tier:', error);
            alert('Failed to select free tier. Please try again.');
        } finally {
            this.setLoadingState(false);
        }
    }

    async restorePurchases() {
        if (this.onboardingBusy || this.isLoading || this.destroyed) return;

        if (!this.auth.currentUser) {
            this.router.navigate(['/login'], { queryParams: { returnUrl: this.getReturnUrl() } });

            return;
        }

        this.analyticsService.logRestorePurchases('initiated');
        this.setLoadingState(true);

        try {
            const role = await this.paymentService.restorePurchases();
            this.analyticsService.logRestorePurchases('success', role);
            this.showSubscriptionRestoredDialog(role);
        } catch (error) {
            this.logger.error('Error restoring purchases:', error);
            this.analyticsService.logRestorePurchases('failure', undefined, (error as Error).message);
            const message = `Failed to restore purchases. Please <a href="mailto:${environment.supportEmail}">contact support</a>.`;
            this.dialog.open(ConfirmationDialogComponent, {
                data: {
                    title: 'Error',
                    message,
                    confirmText: 'OK'
                }
            });
        } finally {
            this.setLoadingState(false);
        }
    }

    private showSubscriptionRestoredDialog(role: string): void {
        const restored = role === 'pro';
        this.dialog.open(ConfirmationDialogComponent, {
            data: {
                title: restored ? 'Subscription Restored!' : 'Membership checked',
                message: restored
                    ? 'We found your existing Pro subscription and linked it to your account. No need to subscribe again!'
                    : 'No active paid Pro subscription was found. Check Membership for your current access.',
                confirmText: 'OK'
            }
        });
    }

    private getReturnUrl(): string {
        const url = this.router.url;

        return url && url.startsWith('/') ? url : '/subscriptions';
    }

    private async getUserWithRequiredPolicies(selectedPriceId?: string) {
        const user = await this.getCurrentAppUser();

        if (!user) {
            if (this.isOnboarding) {
                this.logger.log('[PricingComponent] App user is unavailable during onboarding. Staying on onboarding.');

                return null;
            }

            this.router.navigate(['/onboarding'], { queryParams: { returnUrl: this.syncSetup() ? '/services?setup=sync' : membershipReturnUrl(selectedPriceId) } });

            return null;
        }

        const termsAccepted = this.requiredPolicies.every((policy) => {
            const userProperty = this.mapFormControlNameToUserProperty(policy.formControlName || '');

            return (user as any)[userProperty] === true;
        });

        if (termsAccepted) {
            return user;
        }

        if (this.isOnboarding) {
            this.logger.log('[PricingComponent] Required legal policies are missing during onboarding. Staying on onboarding.');

            return null;
        }

        this.logger.log('[PricingComponent] Required legal policies are missing. Redirecting to onboarding.');
        this.router.navigate(['/onboarding'], { queryParams: { returnUrl: this.syncSetup() ? '/services?setup=sync' : membershipReturnUrl(selectedPriceId) } });

        return null;
    }

    private async getCurrentAppUser() {
        if (this.isOnboarding && this.onboardingUser?.uid) {
            return this.onboardingUser as any;
        }

        const user = await firstValueFrom(this.authService.user$.pipe(take(1)));

        return user;
    }

    private mapFormControlNameToUserProperty(formControlName: string): string {
        if (!formControlName) {
            return '';
        }

        return formControlName.replace(/^accept/, 'accepted');
    }

    private buildBaseSubscriptionSummary(
        subscriptions: StripeSubscription[]
    ): Omit<SubscriptionSummary, 'isRenewalAmountLoading' | 'renewalAmountDisplay'> | null {
        if (!subscriptions.length) {
            return null;
        }

        const withSortKeys = subscriptions.map(sub => ({
            sub,
            createdAt: this.normalizeToDate(sub.created),
            periodEnd: this.normalizeToDate(sub.current_period_end)
        }));

        const primary = withSortKeys.sort((a, b) => {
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

            return b.sub.id.localeCompare(a.sub.id);
        })[0];

        return {
            status: primary.sub.status,
            cancelAtPeriodEnd: !!primary.sub.cancel_at_period_end,
            currentPeriodEnd: primary.periodEnd,
            isTrialing: primary.sub.status === 'trialing',
            isComplimentaryExtension: primary.sub.status === 'trialing'
                && primary.sub.metadata?.['qs_gift_type'] === 'subscription_time',
            billingCadenceDisplay: this.getSubscriptionBillingCadenceDisplay(primary.sub)
        };
    }

    private async refreshSubscriptionSummary(subscriptions: StripeSubscription[]): Promise<void> {
        const requestId = ++this.renewalSummarySequence;
        const baseSummary = this.buildBaseSubscriptionSummary(subscriptions);

        if (!baseSummary) {
            this.subscriptionSummarySubject.next(null);

            return;
        }

        this.subscriptionSummarySubject.next({
            ...baseSummary,
            isRenewalAmountLoading: true,
            renewalAmountDisplay: ''
        });

        const renewalAmountResult = await this.paymentService.getUpcomingRenewalAmount();

        if (requestId !== this.renewalSummarySequence) {
            return;
        }

        this.subscriptionSummarySubject.next({
            ...baseSummary,
            isRenewalAmountLoading: false,
            renewalAmountDisplay: this.mapRenewalAmountDisplay(renewalAmountResult)
        });
    }

    private mapRenewalAmountDisplay(result: UpcomingRenewalAmountResult): string {
        if (result.status === 'ready') {
            return this.formatCurrencyFromMinor(result.amountMinor, result.currency);
        }

        if (result.status === 'no_upcoming_charge') {
            return 'No upcoming charge';
        }

        return 'Amount unavailable';
    }

    private formatCurrencyFromMinor(amountMinor: number, currencyCode: string): string {
        const amountMajor = amountMinor / 100;
        const hasNoCents = amountMinor % 100 === 0;

        const formatter = getNumberFormatter(undefined, {
            style: 'currency',
            currency: currencyCode,
            minimumFractionDigits: hasNoCents ? 0 : 2,
            maximumFractionDigits: 2
        });

        return formatter.format(amountMajor);
    }

    private getSubscriptionBillingCadenceDisplay(subscription: StripeSubscription): string {
        const cadence = this.resolveSubscriptionCadence(subscription);

        if (!cadence) {
            return 'Not available';
        }

        if (cadence.intervalCount === 1) {
            if (cadence.interval === 'month') {
                return 'Monthly';
            }

            if (cadence.interval === 'year') {
                return 'Yearly';
            }

            if (cadence.interval === 'week') {
                return 'Weekly';
            }

            return 'Daily';
        }

        return `Every ${cadence.intervalCount} ${this.getIntervalUnit(cadence.interval, cadence.intervalCount)}`;
    }

    private resolveSubscriptionCadence(subscription: StripeSubscription): { interval: 'day' | 'week' | 'month' | 'year'; intervalCount: number } | null {
        const topLevelPriceCadence = this.extractCadenceFromPriceLike((subscription as { price?: unknown }).price);

        if (topLevelPriceCadence) {
            return topLevelPriceCadence;
        }

        const topLevelPrices = (subscription as { prices?: unknown }).prices;

        if (Array.isArray(topLevelPrices)) {
            for (const candidatePrice of topLevelPrices) {
                const cadence = this.extractCadenceFromPriceLike(candidatePrice);

                if (cadence) {
                    return cadence;
                }
            }
        }

        const subscriptionItems = this.getSubscriptionItems(subscription);

        for (const item of subscriptionItems) {
            if (!item || typeof item !== 'object') {
                continue;
            }

            const itemObject = item as { price?: unknown; plan?: unknown };
            const priceCadence = this.extractCadenceFromPriceLike(itemObject.price);

            if (priceCadence) {
                return priceCadence;
            }

            const legacyPlanCadence = this.extractCadenceFromPriceLike(itemObject.plan);

            if (legacyPlanCadence) {
                return legacyPlanCadence;
            }
        }

        return null;
    }

    private getSubscriptionItems(subscription: StripeSubscription): unknown[] {
        const rawItems = (subscription as { items?: unknown }).items;

        if (!rawItems) {
            return [];
        }

        if (Array.isArray(rawItems)) {
            return rawItems;
        }

        if (typeof rawItems === 'object') {
            const listItems = (rawItems as { data?: unknown }).data;

            if (Array.isArray(listItems)) {
                return listItems;
            }
        }

        return [];
    }

    private extractCadenceFromPriceLike(priceLike: unknown): { interval: 'day' | 'week' | 'month' | 'year'; intervalCount: number } | null {
        if (!priceLike || typeof priceLike !== 'object') {
            return null;
        }

        const recurringSource = (priceLike as { recurring?: { interval?: unknown; interval_count?: unknown } }).recurring;
        const rawInterval = recurringSource?.interval ?? (priceLike as { interval?: unknown }).interval;
        const interval = this.normalizeRecurringInterval(typeof rawInterval === 'string' ? rawInterval : null);

        if (!interval) {
            return null;
        }

        const rawIntervalCount = recurringSource?.interval_count ?? (priceLike as { interval_count?: unknown }).interval_count ?? 1;
        const intervalCount = this.normalizePositiveInteger(rawIntervalCount);

        if (!intervalCount) {
            return null;
        }

        return { interval, intervalCount };
    }

    private normalizePositiveInteger(value: unknown): number | null {
        if (typeof value === 'number') {
            return Number.isInteger(value) && value > 0 ? value : null;
        }

        if (typeof value === 'string' && /^[1-9]\d*$/.test(value)) {
            return Number.parseInt(value, 10);
        }

        return null;
    }

    private normalizeToDate(value: unknown): Date | null {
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
}
