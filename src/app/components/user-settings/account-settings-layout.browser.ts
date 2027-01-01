import { provideHttpClient } from '@angular/common/http';
import { ApplicationRef, Component, DoBootstrap, NgModule, signal } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import { MAT_ICON_DEFAULT_OPTIONS } from '@angular/material/icon';
import { BrowserModule, platformBrowser } from '@angular/platform-browser';
import { RouterModule } from '@angular/router';
import { User } from '@sports-alliance/sports-lib';
import { of } from 'rxjs';
import { Auth } from 'app/firebase/auth';
import { Firestore } from 'app/firebase/firestore';
import { AppPushService } from '../../services/app.push.service';
import { AppAuthService } from '../../authentication/app.auth.service';
import { SYSTEM_THEME_PREFERENCE } from '../../models/app-theme-preference.type';
import type { AppUserInterface } from '../../models/app-user.interface';
import { MaterialModule } from '../../modules/material.module';
import { SharedModule } from '../../modules/shared.module';
import { AppAnalyticsService } from '../../services/app.analytics.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { AppIconService } from '../../services/app.icon.service';
import { AppLocaleService } from '../../services/app.locale.service';
import { AppThemeService } from '../../services/app.theme.service';
import { AppUserService } from '../../services/app.user.service';
import { AppWhatsNewService } from '../../services/app.whats-new.service';
import { AppWindowService } from '../../services/app.window.service';
import { LoggerService } from '../../services/logger.service';
import { AppSideNavService } from '../../services/side-nav/app-side-nav.service';
import { TrainingLoadService } from '../../services/training-load.service';
import { WorkoutPowerSettingsService } from '../../services/workout-power-settings.service';
import { PushNotificationSettingsComponent } from '../push-notification-settings/push-notification-settings.component';
import { DeferredLoadErrorComponent } from '../shared/deferred-load-error/deferred-load-error.component';
import { CompactSelectComponent } from '../shared/compact-select/compact-select.component';
import { SideNavComponent } from '../sidenav/sidenav.component';
import { TrainingLoadSettingsComponent } from '../training-load/training-load-settings.component';
import { WorkoutPowerSettingsComponent } from '../workout-power/workout-power-settings.component';
import { UserSettingsComponent } from './user-settings.component';

const syntheticUser: AppUserInterface = Object.assign(new User('synthetic-athlete-01'), {
  displayName: 'Alexandra Longdistance Athlete',
  email: 'alexandra.athlete@example.test',
  photoURL: 'assets/logos/app/logo.svg',
  stripeRole: 'pro' as const,
});

const drawerOpen = signal(true);
const themePreference = signal(SYSTEM_THEME_PREFERENCE);
const expectedSaveFailure = new Error('Synthetic Settings save failure');
let settingsSaveAttempts = 0;

@Component({
  selector: 'app-account-settings-layout-browser',
  standalone: false,
  template: '@if (drawerOpen()) { <aside><app-sidenav /></aside> } <router-outlet />',
  styles: ['aside { width: min(300px, calc(100vw - 24px)); min-height: 100vh; display: flex; background: var(--mat-sys-surface); }'],
})
class AccountSettingsLayoutBrowserFixture {
  readonly drawerOpen = drawerOpen;
}

@Component({
  selector: 'app-account-settings-browser-route',
  standalone: false,
  template: '<app-user-settings [user]="user" />',
})
class AccountSettingsBrowserRoute {
  readonly user = syntheticUser;
}

@NgModule({
  imports: [BrowserModule, ReactiveFormsModule, MaterialModule, SharedModule, DeferredLoadErrorComponent,
    CompactSelectComponent,
    PushNotificationSettingsComponent, TrainingLoadSettingsComponent, WorkoutPowerSettingsComponent,
    RouterModule.forRoot([{ path: 'settings', component: AccountSettingsBrowserRoute }, { path: '**', children: [] }])],
  declarations: [AccountSettingsLayoutBrowserFixture, AccountSettingsBrowserRoute, SideNavComponent, UserSettingsComponent],
  providers: [
    provideHttpClient(),
    { provide: MAT_ICON_DEFAULT_OPTIONS, useValue: { fontSet: 'material-symbols-rounded' } },
    { provide: AppAuthService, useValue: {} },
    // Exercise the real deferred panel while notification access is still loading, without a Firebase session.
    { provide: Auth, useValue: { onIdTokenChanged: () => () => undefined } },
    { provide: Firestore, useValue: {} },
    { provide: AppPushService, useValue: {
      state: signal('loading'), operation: signal(null), message: signal(''), registered: signal(false),
      canEnable: signal(false), canDisable: signal(false), canTest: signal(false),
    } },
    { provide: AppUserService, useValue: {
      user: signal(syntheticUser), isProSignal: () => true, hasPaidAccessSignal: () => true, isAdmin: async () => false,
      updateUserProperties: async () => { if (++settingsSaveAttempts === 1) throw expectedSaveFailure; },
    } },
    { provide: AppSideNavService, useValue: { close: () => drawerOpen.set(false) } },
    { provide: AppThemeService, useValue: { themePreference, getThemePreference: () => of(SYSTEM_THEME_PREFERENCE) } },
    { provide: AppAnalyticsService, useValue: { logEvent: () => undefined } },
    { provide: AppHapticsService, useValue: { selection: () => undefined, success: () => undefined, error: () => undefined } },
    { provide: AppWhatsNewService, useValue: { unreadCount: signal(0) } },
    { provide: AppLocaleService, useValue: {} },
    { provide: AppWindowService, useValue: {} },
    { provide: TrainingLoadService, useValue: { watchPolicies: () => of([]), readFtpSuggestions: async () => ({}) } },
    { provide: WorkoutPowerSettingsService, useValue: {
      load: async () => ({ version: 1, revision: 0, profiles: [] }), loadSharedFtp: async () => null,
    } },
    { provide: LoggerService, useValue: {
      ...console, error: (...args: unknown[]) => { if (!args.includes(expectedSaveFailure)) console.error(...args); },
    } },
  ],
})
class AccountSettingsLayoutBrowserModule implements DoBootstrap {
  ngDoBootstrap(app: ApplicationRef): void {
    app.injector.get(AppIconService).registerIcons();
    app.bootstrap(AccountSettingsLayoutBrowserFixture);
  }
}

platformBrowser().bootstrapModule(AccountSettingsLayoutBrowserModule).catch(error => console.error(error));
