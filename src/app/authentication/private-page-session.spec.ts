import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { NavigationEnd, provideRouter, Router, RouterOutlet } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { User } from '@sports-alliance/sports-lib';
import { BehaviorSubject, filter, firstValueFrom, of, Subject, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { publicLayoutRoutes, routes } from '../app.routing.module';
import { DashboardComponent } from '../components/dashboard/dashboard.component';
import { UserComponent } from '../components/user/user.component';
import { eventRoutes } from '../event.routing.module';
import type { AppUserInterface } from '../models/app-user.interface';
import { eventResolver, type EventResolverData } from '../resolvers/event.resolver';
import { REQUIRED_POLICY_CONSENT_FORM_CONTROL_NAMES } from '../shared/policy-consent-fields';
import { AppAnalyticsService } from '../services/app.analytics.service';
import { AppEventService } from '../services/app.event.service';
import { AppHapticsService } from '../services/app.haptics.service';
import { AppSleepService } from '../services/app.sleep.service';
import { AppUserService, type AppUserProfileReadState } from '../services/app.user.service';
import { AppWindowService } from '../services/app.window.service';
import { LoggerService } from '../services/logger.service';
import { APP_STORAGE } from '../services/storage/app.storage.token';
import { MemoryStorage } from '../services/storage/memory.storage';
import { AppAuthService } from './app.auth.service';

@Component({ selector: 'app-test-public-layout', template: '<router-outlet></router-outlet>', imports: [RouterOutlet] })
class PublicLayoutStub {}

@Component({ selector: 'app-test-share-page', template: 'Public share' })
class SharePageStub {}

@Component({ selector: 'app-test-login-page', template: 'Login' })
class LoginPageStub {}

function setup(signedIn = true) {
  const viewer = new User('viewer') as AppUserInterface;

  for (const control of REQUIRED_POLICY_CONSENT_FORM_CONTROL_NAMES) {
    Object.assign(viewer, { [control.replace(/^accept/, 'accepted')]: true });
  }

  viewer.onboardingCompleted = true;
  viewer.settings = {
    appSettings: {}, dashboardSettings: { dateRange: 0, activityTypes: [], tableSettings: {} },
    chartSettings: { showAllData: false }, unitSettings: { startOfTheWeek: 1 },
  } as AppUserInterface['settings'];
  const authState$ = new BehaviorSubject(signedIn ? { uid: viewer.uid } : null);
  const user$ = new BehaviorSubject(signedIn ? viewer : null);

  const profileReadState$ = new BehaviorSubject<AppUserProfileReadState>(signedIn
    ? { status: 'ready', uid: viewer.uid, profileExists: true }
    : { status: 'signed-out' });

  const event = { id: 'public-event' };
  const eventRead = vi.fn(() => of(event));
  const snackBar = { open: vi.fn() };
  const privateEventRoute = routes.find(route => route.path === 'user/:userID/event/:eventID')!;
  const resolvePrivateEvent = vi.fn(eventResolver);
  const privateEventChildren = [{ path: '', component: SharePageStub, resolve: { event: resolvePrivateEvent } }];
  const loadPrivateEvent = vi.fn(() => of(privateEventChildren));

  const publicShares = publicLayoutRoutes.filter(route => route.path?.startsWith('share/'))
    .map(route => ({
      ...route,
      loadChildren: () => [{ ...eventRoutes[0], component: SharePageStub }],
    }));

  TestBed.configureTestingModule({
    declarations: [DashboardComponent, UserComponent],
    providers: [
      provideRouter([
        { path: 'dashboard', component: DashboardComponent },
        { path: 'settings', component: UserComponent },
        { ...privateEventRoute, loadChildren: loadPrivateEvent },
        { path: 'login', component: LoginPageStub },
        { path: '', component: PublicLayoutStub, children: publicShares },
      ]),
      { provide: AppAuthService, useValue: { user$, authState$ } },
      { provide: AppEventService, useValue: {
        getEventActivitiesAndSomeStreams: eventRead,
        getEventSummariesBy: () => of([]),
        hasAnyActivity: () => Promise.resolve(false),
        getEventCount: () => Promise.resolve(0),
      } },
      { provide: AppUserService, useValue: {
        profileReadState$,
        hasIncompleteProfileReads: () => false,
        hasPaidAccessSignal: () => false,
        watchHasAnyActivityServiceConnection: () => of(false),
        watchActivityServiceConnectionState: () => of({}),
        watchSuuntoServiceConnectionView: () => of({ reconnectRequired: false }),
        shouldShowPromo: () => false,
      } },
      { provide: AppAnalyticsService, useValue: { logEvent: vi.fn() } },
      { provide: AppWindowService, useValue: { windowRef: window } },
      { provide: AppHapticsService, useValue: {} },
      { provide: AppSleepService, useValue: { watchSyncState: () => of(null) } },
      { provide: APP_STORAGE, useClass: MemoryStorage },
      { provide: MatDialog, useValue: {} },
      { provide: MatSnackBar, useValue: snackBar },
      { provide: LoggerService, useValue: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), info: vi.fn() } },
    ],
  });
  TestBed.overrideTemplate(DashboardComponent, 'Dashboard');
  TestBed.overrideTemplate(UserComponent, 'Settings');

  return {
    authState$, event, eventRead, loadPrivateEvent, privateEventChildren, profileReadState$, resolvePrivateEvent,
    snackBar, viewer, user$,
    failProfile() {
      profileReadState$.next({ status: 'error', uid: viewer.uid, code: 'unavailable' });
      user$.next(null);
    },
  };
}

function waitForLogin(router: Router) {
  return firstValueFrom(router.events.pipe(
    filter(event => event instanceof NavigationEnd && router.parseUrl(event.url).root.children.primary?.segments[0]?.path === 'login'),
  ));
}

describe('Session changes during navigation', () => {
  it.each(['/dashboard', '/settings'])('lets a pending public share open after a profile failure on %s', async privateUrl => {
    const { authState$, event, eventRead, failProfile, viewer } = setup();
    const pending = new Subject<typeof event>();
    const requested = new Subject<void>();
    eventRead.mockImplementationOnce(() => {
      requested.next();

      return pending;
    });
    const harness = await RouterTestingHarness.create(privateUrl);
    const router = TestBed.inject(Router);
    const loading = firstValueFrom(requested);
    const shareUrl = '/share/event/owner/public-event';
    const opening = router.navigateByUrl(shareUrl);
    await loading;

    failProfile();
    expect(authState$.value?.uid).toBe(viewer.uid);
    pending.next(event);
    expect(await opening).toBe(true);
    expect(router.url).toBe(shareUrl);
    harness.detectChanges();
    expect(harness.routeNativeElement?.textContent).toContain('Public share');
  });

  it.each(['event', 'comparison'])('opens a direct public %s share without signing in', async kind => {
    const { event, eventRead } = setup(false);
    const shareUrl = '/share/' + kind + '/owner/public-event';
    await RouterTestingHarness.create(shareUrl);
    const router = TestBed.inject(Router);

    expect(router.url).toBe(shareUrl);
    expect(router.routerState.snapshot.root.firstChild?.firstChild?.firstChild?.data.event)
      .toMatchObject({ event, user: null, publicShare: true, shareKind: kind });
    expect(eventRead).toHaveBeenCalledOnce();
  });

  it('still guards the private activity URL for a signed-out visitor', async () => {
    const { eventRead } = setup(false);
    const privateUrl = '/user/owner/event/public-event';
    await RouterTestingHarness.create(privateUrl);
    const router = TestBed.inject(Router);

    expect(router.parseUrl(router.url).queryParams.returnUrl).toBe(privateUrl);
    expect(eventRead).not.toHaveBeenCalled();
  });

  it.each([false, true])('rechecks a revoked Activity when its link is reopened in place (signed in: %s)', async signedIn => {
    const { eventRead } = setup(signedIn);
    const shareUrl = '/share/event/owner/public-event';
    await RouterTestingHarness.create(shareUrl);
    const router = TestBed.inject(Router);
    eventRead.mockImplementationOnce(() => throwError(() => ({ code: 'permission-denied' })));
    expect(await router.navigateByUrl(shareUrl, { onSameUrlNavigation: 'reload' })).toBe(true);
    expect(router.url).toBe(shareUrl);
    expect(eventRead).toHaveBeenCalledTimes(2);
    expect(router.routerState.snapshot.root.firstChild?.firstChild?.firstChild?.data.event)
      .toMatchObject({ event: null, publicShare: true, shareKind: 'event', loadError: 'unavailable' });
  });

  it('does not rehydrate a public Activity when only its query or fragment changes', async () => {
    const { eventRead } = setup(false);
    const shareUrl = '/share/event/owner/public-event';
    await RouterTestingHarness.create(shareUrl);
    const router = TestBed.inject(Router);
    expect(await router.navigateByUrl(shareUrl + '?view=summary#details')).toBe(true);
    expect(eventRead).toHaveBeenCalledOnce();
  });

  it('sends an expired Firebase session on Dashboard to login even if its profile is still cached', async () => {
    const { authState$ } = setup();
    const dashboardUrl = '/dashboard?focus=readiness';
    await RouterTestingHarness.create(dashboardUrl);
    const router = TestBed.inject(Router);
    const login = waitForLogin(router);

    authState$.next(null);
    await login;

    expect(router.parseUrl(router.url).queryParams.returnUrl).toBe(dashboardUrl);
  });

  it('cancels a guarded navigation with a pending resolver when the Firebase session expires', async () => {
    const { authState$, resolvePrivateEvent } = setup();
    const pending = new Subject<EventResolverData>();
    const requested = new Subject<void>();
    // Activity Details now loads its data after activation. Hold the resolver
    // itself to exercise session expiry during a guarded navigation.
    resolvePrivateEvent.mockImplementationOnce(() => {
      requested.next();

      return pending;
    });
    await RouterTestingHarness.create('/dashboard');
    const router = TestBed.inject(Router);
    const privateUrl = '/user/viewer/event/private-event?tab=charts';
    const loading = firstValueFrom(requested);
    const opening = router.navigateByUrl(privateUrl);
    await loading;

    const login = waitForLogin(router);
    authState$.next(null);
    pending.next({ event: null, user: null });
    expect(await opening).toBe(false);
    await login;

    expect(router.parseUrl(router.url).queryParams.returnUrl).toBe(privateUrl);
  });

  it('handles session expiry between the route guard and lazy private activity recognition', async () => {
    const { authState$, loadPrivateEvent, privateEventChildren, resolvePrivateEvent } = setup();
    const pending = new Subject<typeof privateEventChildren>();
    const requested = new Subject<void>();
    loadPrivateEvent.mockImplementationOnce(() => {
      requested.next();

      return pending;
    });
    await RouterTestingHarness.create('/dashboard');
    const router = TestBed.inject(Router);
    const privateUrl = '/user/viewer/event/private-event#charts';
    const loading = firstValueFrom(requested);
    const opening = router.navigateByUrl(privateUrl);
    await loading;

    const login = waitForLogin(router);
    authState$.next(null);
    pending.next(privateEventChildren);
    pending.complete();
    expect(await opening).toBe(false);
    await login;

    expect(router.parseUrl(router.url).queryParams.returnUrl).toBe(privateUrl);
    expect(resolvePrivateEvent).not.toHaveBeenCalled();
  });

  it('lets a pending public comparison finish when the Firebase session expires', async () => {
    const { authState$, event, eventRead, user$ } = setup();
    const pending = new Subject<typeof event>();
    const requested = new Subject<void>();
    eventRead.mockImplementationOnce(() => {
      requested.next();

      return pending;
    });
    await RouterTestingHarness.create('/settings');
    const router = TestBed.inject(Router);
    const loading = firstValueFrom(requested);
    const shareUrl = '/share/comparison/owner/public-event';
    const opening = router.navigateByUrl(shareUrl);
    await loading;

    authState$.next(null);
    user$.next(null);
    pending.next(event);

    expect(await opening).toBe(true);
    expect(router.url).toBe(shareUrl);
  });

  it('keeps Settings active during profile loading and preserves its URL for account recovery', async () => {
    const { failProfile, profileReadState$, snackBar, viewer, user$ } = setup();
    const settingsUrl = '/settings?section=app';
    const harness = await RouterTestingHarness.create(settingsUrl);
    const router = TestBed.inject(Router);

    profileReadState$.next({ status: 'loading', uid: viewer.uid });
    user$.next(null);
    await harness.fixture.whenStable();
    expect(router.url).toBe(settingsUrl);

    const login = waitForLogin(router);
    failProfile();
    await login;
    expect(router.parseUrl(router.url).queryParams.returnUrl).toBe(settingsUrl);
    expect(snackBar.open).not.toHaveBeenCalled();
  });

  it('recovers the Dashboard session if the public navigation is cancelled', async () => {
    const { eventRead, failProfile } = setup();
    const pending = new Subject<{ id: string }>();
    const requested = new Subject<void>();
    eventRead.mockImplementationOnce(() => {
      requested.next();

      return pending;
    });
    await RouterTestingHarness.create('/dashboard');
    const router = TestBed.inject(Router);
    const loading = firstValueFrom(requested);
    const opening = router.navigateByUrl('/share/event/owner/public-event');
    await loading;

    const login = waitForLogin(router);
    failProfile();
    pending.complete();
    expect(await opening).toBe(false);
    await login;

    expect(router.parseUrl(router.url).queryParams.returnUrl).toBe('/dashboard');
  });
});
