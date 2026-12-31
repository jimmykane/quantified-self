import { Injectable, Signal, signal, TransferState, inject } from '@angular/core';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AppThemes } from '@sports-alliance/sports-lib';
import { Observable, defer, of } from 'rxjs';
import { AppAuthService } from './authentication/app.auth.service';
import { AppThemePreference, SYSTEM_THEME_PREFERENCE } from './models/app-theme-preference.type';
import { AppUserInterface } from './models/app-user.interface';
import { AppAnalyticsService } from './services/app.analytics.service';
import { AppRemoteConfigService } from './services/app.remote-config.service';
import { AppThemeService } from './services/app.theme.service';
import { AppUserService, type AppUserProfileReadState } from './services/app.user.service';
import { AppWhatsNewService, type ChangelogPost } from './services/app.whats-new.service';
import { AppPaymentService, type StripeProduct, type StripeSubscription } from './services/app.payment.service';
import {
  parsePublicPricingSnapshot,
  PUBLIC_PRICING_SNAPSHOT_FILE_PATH,
  PUBLIC_PRICING_TRANSFER_STATE_KEY,
} from './services/public-pricing-snapshot';
import { transformProductsForPricing, withoutIntroductoryTrialOffers } from './services/pricing-product-catalog';
import { PublicPricingCatalogService } from './services/public-pricing-catalog.service';
import {
  parsePublicReleasesSnapshot,
  PUBLIC_RELEASES_SNAPSHOT_FILE_PATH,
  PUBLIC_RELEASES_TRANSFER_STATE_KEY,
} from './services/public-releases-snapshot';

@Injectable()
class ServerAuthService {
  readonly user$: Observable<AppUserInterface | null> = of(null);
  readonly authState$ = of(null);
  redirectUrl: string | null = null;

  get currentUser(): null {
    return null;
  }

  async getUser(): Promise<null> {
    return null;
  }
}

@Injectable()
class ServerUserService {
  private readonly profileReadStateSignal = signal<AppUserProfileReadState>({ status: 'signed-out' });

  readonly user$: Observable<AppUserInterface | null> = of(null);
  readonly user = signal<AppUserInterface | null>(null).asReadonly();
  readonly profileReadState = this.profileReadStateSignal.asReadonly();
  readonly profileReadState$ = of<AppUserProfileReadState>(this.profileReadStateSignal());
  readonly isProfileReadBlocking = signal(false).asReadonly();
  readonly hasActionableProfileReadFailure = signal(false).asReadonly();
  readonly stripeRoleSignal = signal(null).asReadonly();
  readonly isAdminSignal = signal(false).asReadonly();
  readonly isProSignal = signal(false).asReadonly();
  readonly isGracePeriodActiveSignal = signal(false).asReadonly();
  readonly hasPaidAccessSignal = signal(false).asReadonly();
  readonly hasProAccessSignal = signal(false).asReadonly();
  readonly gracePeriodUntil = signal<Date | null>(null).asReadonly();

  async isAdmin(): Promise<boolean> {
    return false;
  }

  async getSubscriptionRole(): Promise<null> {
    return null;
  }

  hasIncompleteProfileReads(): boolean {
    return false;
  }

  async updateUserProperties(): Promise<void> {
    return undefined;
  }
}

@Injectable()
class ServerRemoteConfigService {
  private readonly configLoadedSignal = signal(true);
  private readonly maintenanceModeSignal = signal(false);
  private readonly maintenanceMessageSignal = signal('');
  private readonly isLoadingSignal = signal(false);

  readonly configLoaded: Signal<boolean> = this.configLoadedSignal.asReadonly();
  readonly maintenanceMode: Signal<boolean> = this.maintenanceModeSignal.asReadonly();
  readonly maintenanceMessage: Signal<string> = this.maintenanceMessageSignal.asReadonly();
  readonly isLoading: Signal<boolean> = this.isLoadingSignal.asReadonly();
}

@Injectable()
class ServerThemeService {
  readonly appTheme = signal(AppThemes.Normal).asReadonly();
  readonly themeChange$ = of(null);
  readonly themePreference = signal<AppThemePreference>(SYSTEM_THEME_PREFERENCE).asReadonly();

  getAppTheme(): Observable<AppThemes> {
    return of(AppThemes.Normal);
  }

  getThemePreference(): Observable<AppThemePreference> {
    return of(SYSTEM_THEME_PREFERENCE);
  }

  async setPreferredTheme(): Promise<void> {
    return undefined;
  }

  async toggleTheme(): Promise<void> {
    return undefined;
  }

  setAppTheme(): void {
    return undefined;
  }
}

@Injectable()
class ServerWhatsNewService {
  private readonly transferState = inject(TransferState);
  private readonly posts = signal<ChangelogPost[]>([]);
  private loaded = false;
  readonly changelogs$ = defer(() => of(this.posts()));
  readonly changelogs = this.posts.asReadonly();
  readonly loadStatus = signal<'snapshot' | 'idle'>('idle');
  readonly unreadCount = signal(0).asReadonly();

  isUnread(): boolean {
    return false;
  }

  async markAsRead(): Promise<void> {
    return undefined;
  }

  ensureChangelogsLoaded(): void {
    if (this.loaded) return;

    try {
      const snapshot = parsePublicReleasesSnapshot(JSON.parse(
        readFileSync(resolve(process.cwd(), PUBLIC_RELEASES_SNAPSHOT_FILE_PATH), 'utf8'),
      ));

      this.posts.set(snapshot.posts);
      this.loadStatus.set('snapshot');
      this.transferState.set(PUBLIC_RELEASES_TRANSFER_STATE_KEY, snapshot.posts);
      this.loaded = true;
    } catch {
      if (process.env['QS_REQUIRE_PUBLIC_RELEASES_SNAPSHOT'] === 'true') {
        throw new Error('Could not load the required public release notes snapshot for prerendering.');
      }
    }
  }

  getChangelogsOnceLoaded(): Observable<ChangelogPost[]> {
    this.ensureChangelogsLoaded();

    return of(this.posts());
  }

  setAdminMode(): void {
    return undefined;
  }

  requestAdminMode(): () => void {
    return () => undefined;
  }
}

@Injectable()
class ServerPaymentService {
  getProducts(): Observable<StripeProduct[]> {
    return of([]);
  }

  getUserSubscriptions(): Observable<StripeSubscription[]> {
    return of([]);
  }

  async hasPaidSubscriptionHistory(): Promise<boolean> {
    return false;
  }

  async getUpcomingRenewalAmount(): Promise<{ status: 'unavailable' }> {
    return { status: 'unavailable' };
  }
}

@Injectable()
class ServerPublicPricingCatalogService {
  readonly usingPublishedPrices = signal(true).asReadonly();
  private readonly transferState = inject(TransferState);
  private readonly products = withoutIntroductoryTrialOffers(transformProductsForPricing(loadPublicPricingProducts()));

  getProducts(): Observable<StripeProduct[]> {
    this.transferState.set(PUBLIC_PRICING_TRANSFER_STATE_KEY, this.products);

    return of(this.products);
  }
}

function loadPublicPricingProducts(): StripeProduct[] {
  try {
    const snapshotPath = resolve(process.cwd(), PUBLIC_PRICING_SNAPSHOT_FILE_PATH);
    const snapshot = parsePublicPricingSnapshot(JSON.parse(readFileSync(snapshotPath, 'utf8')));

    return snapshot.products;
  } catch (error) {
    if (process.env['QS_REQUIRE_PUBLIC_PRICING_SNAPSHOT'] === 'true') {
      throw new Error('Could not load the required public pricing snapshot for prerendering.', { cause: error });
    }

    return [];
  }
}

@Injectable()
class ServerAnalyticsService {
  logEvent(): void {
    return undefined;
  }

  logBeginCheckout(): void {
    return undefined;
  }

  logManageSubscription(): void {
    return undefined;
  }

  logSelectFreeTier(): void {
    return undefined;
  }

  logRestorePurchases(): void {
    return undefined;
  }

  logActivitySyncRouteToggle(): void {
    return undefined;
  }

  logActivitySyncRouteBackfill(): void {
    return undefined;
  }

  logToolCompareView(): void {
    return undefined;
  }
}

export const SERVER_APP_PROVIDERS = [
  { provide: AppAuthService, useClass: ServerAuthService },
  { provide: AppUserService, useClass: ServerUserService },
  { provide: AppAnalyticsService, useClass: ServerAnalyticsService },
  { provide: AppRemoteConfigService, useClass: ServerRemoteConfigService },
  { provide: AppThemeService, useClass: ServerThemeService },
  { provide: AppWhatsNewService, useClass: ServerWhatsNewService },
  { provide: AppPaymentService, useClass: ServerPaymentService },
  { provide: PublicPricingCatalogService, useClass: ServerPublicPricingCatalogService },
];
