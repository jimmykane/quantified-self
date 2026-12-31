import { provideHttpClient } from '@angular/common/http';
import { ApplicationRef, Component, DoBootstrap, NgModule, signal } from '@angular/core';
import { MAT_ICON_DEFAULT_OPTIONS } from '@angular/material/icon';
import { BrowserModule, platformBrowser } from '@angular/platform-browser';
import { RouterModule } from '@angular/router';
import { of } from 'rxjs';
import { AppAuthService } from '../../authentication/app.auth.service';
import { SYSTEM_THEME_PREFERENCE } from '../../models/app-theme-preference.type';
import { MaterialModule } from '../../modules/material.module';
import { SharedModule } from '../../modules/shared.module';
import { AppAnalyticsService } from '../../services/app.analytics.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { AppIconService } from '../../services/app.icon.service';
import { AppThemeService } from '../../services/app.theme.service';
import { AppUserService } from '../../services/app.user.service';
import { AppWhatsNewService } from '../../services/app.whats-new.service';
import { AppSideNavService } from '../../services/side-nav/app-side-nav.service';
import { SideNavComponent } from './sidenav.component';

const syntheticUser = {
  uid: 'synthetic-athlete',
  displayName: 'Alexandra Longdistance Athlete',
  email: 'athlete@example.test',
  photoURL: 'assets/logos/app/logo.svg',
  stripeRole: 'pro',
};

@Component({
  selector: 'app-sidenav-profile-layout-browser',
  standalone: false,
  template: '<aside><app-sidenav /></aside>',
  styles: ['aside { width: min(300px, calc(100vw - 24px)); min-height: 100vh; display: flex; background: var(--mat-sys-surface); }'],
})
class SidenavProfileLayoutBrowserFixture {}

@NgModule({
  imports: [BrowserModule, MaterialModule, SharedModule, RouterModule.forRoot([{ path: '**', children: [] }])],
  declarations: [SidenavProfileLayoutBrowserFixture, SideNavComponent],
  providers: [
    provideHttpClient(),
    { provide: MAT_ICON_DEFAULT_OPTIONS, useValue: { fontSet: 'material-symbols-rounded' } },
    { provide: AppAuthService, useValue: {} },
    { provide: AppUserService, useValue: { user: signal(syntheticUser), isProSignal: () => true, hasPaidAccessSignal: () => true } },
    { provide: AppSideNavService, useValue: { close: () => undefined } },
    { provide: AppThemeService, useValue: { getThemePreference: () => of(SYSTEM_THEME_PREFERENCE) } },
    { provide: AppAnalyticsService, useValue: {} },
    { provide: AppHapticsService, useValue: { selection: () => undefined } },
    { provide: AppWhatsNewService, useValue: { unreadCount: signal(12) } },
  ],
})
class SidenavProfileLayoutBrowserModule implements DoBootstrap {
  ngDoBootstrap(app: ApplicationRef): void {
    app.injector.get(AppIconService).registerIcons();
    app.bootstrap(SidenavProfileLayoutBrowserFixture);
  }
}

platformBrowser().bootstrapModule(SidenavProfileLayoutBrowserModule).catch(error => console.error(error));
