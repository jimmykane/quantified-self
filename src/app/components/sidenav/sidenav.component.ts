import { withoutRetiredBasicRole } from '@shared/complimentary-pro';
import { isAndroidBeta } from 'app/firebase/android-beta';
import { Component, computed, DOCUMENT, inject, Injector, input, output } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { EventInterface } from '@sports-alliance/sports-lib';
import { AppAuthService } from '../../authentication/app.auth.service';
import { AppSideNavService } from '../../services/side-nav/app-side-nav.service';
import { AppThemes } from '@sports-alliance/sports-lib';
import { MatSnackBar } from '@angular/material/snack-bar';
import { AppAnalyticsService } from '../../services/app.analytics.service';
import { AppThemeService } from '../../services/app.theme.service';
import { AppUserService } from '../../services/app.user.service';
import { AppWhatsNewService } from '../../services/app.whats-new.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { ShellNavigationEffectsService } from '../../services/shell-navigation-effects.service';
import { environment } from '../../../environments/environment';
import { AppThemePreference, SYSTEM_THEME_PREFERENCE } from '../../models/app-theme-preference.type';
import { AppUserInterface } from '../../models/app-user.interface';
import { getAssistantRequestLimitForRole } from '@shared/limits';

@Component({
  selector: 'app-sidenav',
  templateUrl: './sidenav.component.html',
  styleUrls: ['./sidenav.component.scss'],
  standalone: false
})
export class SideNavComponent {
  readonly androidBeta = isAndroidBeta;
  readonly accountStatus = input<'loading' | 'recovery' | null>(null);
  readonly retryAccount = output<void>();
  readonly showAdminLink = input(false);

  private readonly compareLink = { path: '/tools/compare', icon: 'compare_arrows', label: 'Compare & benchmark' };
  protected readonly guestLinks = [
    { path: '/', icon: 'home', label: 'Home' },
    this.compareLink,
    { path: '/pricing', icon: 'card_membership', label: 'Membership' },
  ] as const;
  protected readonly overviewLinks = [
    { path: '/dashboard', icon: 'dashboard', label: 'Dashboard' },
    { path: '/calendar', icon: 'calendar_month', label: 'Calendar' },
    { path: '/activities', icon: 'list_alt', label: 'Activities' },
    this.compareLink,
    { path: '/send-activities', icon: 'send', label: 'Send activities' },
  ] as const;

  public events: EventInterface[] = [];
  public readonly appVersion = environment.appVersion;
  public readonly supportMailtoHref = `mailto:${environment.supportEmail}`;

  private themeService = inject(AppThemeService);
  public readonly themeOptions = [
    { value: AppThemes.Normal, label: 'Light', icon: 'light_mode' },
    { value: SYSTEM_THEME_PREFERENCE, label: 'System', icon: 'brightness_auto' },
    { value: AppThemes.Dark, label: 'Dark', icon: 'dark_mode' },
  ] as const;
  public themePreference = toSignal(this.themeService.getThemePreference(), { initialValue: SYSTEM_THEME_PREFERENCE });
  private analyticsService = inject(AppAnalyticsService);
  private hapticsService = inject(AppHapticsService);
  private readonly injector = inject(Injector);
  public readonly hasTrainingPlanningNavigationAccess = computed(() => !!this.userService.user()?.uid);
  public readonly supportLabel = computed(() => {
    const count = this.whatsNewService.unreadCount();

    return count ? `Help & support, ${count} unread release ${count === 1 ? 'note' : 'notes'}` : 'Help & support';
  });

  constructor(
    public authService: AppAuthService,
    public userService: AppUserService,
    public sideNav: AppSideNavService,
    public whatsNewService: AppWhatsNewService,
    private snackBar: MatSnackBar) {
  }


  get isProUser(): boolean {
    return this.userService.isProSignal();
  }

  get hasPaidAccess(): boolean {
    return this.userService.hasPaidAccessSignal();
  }

  get assistantRoute(): string {
    return this.hasAssistantAccess ? '/ai-insights' : '/subscriptions';
  }

  get hasAssistantAccess(): boolean {
    const currentUser = this.user;

    if (!currentUser) {
      return false;
    }

    if ((currentUser as any).admin === true) {
      return true;
    }

    const stripeRole = `${(currentUser as any).stripeRole || 'free'}`;

    try {
      return getAssistantRequestLimitForRole(withoutRetiredBasicRole(stripeRole)) > 0;
    } catch {
      return this.hasPaidAccess;
    }
  }

  get user(): AppUserInterface | null {
    return this.userService.user();
  }

  get profileAvatarBackground(): string | null {
    const photoURL = this.user?.photoURL;

    if (photoURL) return `url("${photoURL}")`;

    if (this.androidBeta) return null;
    const name = encodeURIComponent(this.user?.displayName || 'User');

    return `url("https://ui-avatars.com/api/?name=${name}")`;
  }

  async donate() {
    this.analyticsService.logEvent('donate_click', { method: 'PayPal' });
    this.hapticsService.selection();
    window.open('https://paypal.me/DKanellopoulos');
  }





  async gitHubStar() {
    this.analyticsService.logEvent('github_star');
    this.hapticsService.selection();
    window.open('https://github.com/jimmykane/quantified-self/');
  }

  reportBug(): void {
    this.hapticsService.selection();
    window.open('https://github.com/jimmykane/quantified-self/issues');
  }

  async logout() {
    this.analyticsService.logEvent('logout', {});
    this.hapticsService.selection();

    try {
      await this.authService.signOut();
    } catch {
      this.snackBar.open('Could not sign out', undefined, {
        duration: 2000,
      });
    }
  }

  public async setTheme(theme: AppThemePreference, event?: MouseEvent) {
    if (theme !== this.themePreference()) this.hapticsService.selection();
    await this.themeService.setPreferredTheme(theme, event);
  }

  public selectionFeedback(): void {
    this.hapticsService.selection();
  }

  public openAccountSettings(alreadyActive: boolean): void {
    if (alreadyActive) {
      this.injector.get(ShellNavigationEffectsService).scrollToTop();
    }

    this.sideNav.close();
  }

  public openNotifications(inSettings: boolean, alreadyActive: boolean): void {
    this.sideNav.close();

    // Shell navigation handles feedback for changes of path, but not a section change.
    if (inSettings && !alreadyActive) this.selectionFeedback();

    if (alreadyActive) {
      this.injector.get(DOCUMENT).getElementById('settings-notifications-title')?.scrollIntoView?.({ block: 'start' });
    }
  }

  protected onNavigationClick(path: string): void {
    if (path === this.compareLink.path) {
      this.analyticsService.logToolCompareEntry('side_nav', !!this.user);
    }

    this.sideNav.close();
  }

}
