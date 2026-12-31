import { describe, expect, it, vi } from 'vitest';
import { Location } from '@angular/common';
import { provideLocationMocks } from '@angular/common/testing';
import { NavigationEnd, type Route, provideRouter, Router, RouteReuseStrategy } from '@angular/router';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { RouterTestingHarness } from '@angular/router/testing';
import { routes as appRoutes } from './app.routing.module';
import { ComparisonRouteReuseStrategy } from './resolvers/comparison-route-reuse.strategy';
import { BENCHMARK_ANALYSIS_PATH, BENCHMARK_REPORT_PATH } from './helpers/benchmark-report-route.helper';
import { authGuard } from './authentication/app.auth.guard';
import { assistantGuard } from './authentication/assistant.guard';
import { onboardingGuard } from './authentication/onboarding.guard';
import { pricingRedirectGuard } from './authentication/pricing-redirect.guard';
import { toolsCompareAuthResolver } from './resolvers/tools-compare-auth.resolver';
import { lazyPublicPricingJsonLdResolver } from './resolvers/lazy-route.resolver';
import { PUBLIC_FEATURE_PATHS, PUBLIC_GUIDE_PATHS } from './components/public-seo/public-seo-pages.paths';
import { TRAINING_PLANS_SEO_CONTENT } from './components/public-seo/training-plans-page.content';
import {
  LEGACY_WORKOUT_DATA_COMPARISON_PATHS,
  WORKOUT_DATA_COMPARISON_PATH,
} from './components/features/workout-data-comparison-page.paths';
import { PublicPricingComponent } from './components/public-pricing/public-pricing.component';
import { PricingComponent } from './components/pricing/pricing.component';
import { ActivitiesPageComponent } from './components/activities/activities-page.component';
import { AppAuthService } from './authentication/app.auth.service';
import { ShellNavigationEffectsService } from './services/shell-navigation-effects.service';
import * as androidWebView from './helpers/android-webview.helper';
import { AndroidWorkspaceResume } from './helpers/android-workspace-resume.helper';
import { AppHapticsService } from './services/app.haptics.service';
import { filter, firstValueFrom } from 'rxjs';

@Component({ selector: 'app-routing-fixture', standalone: true, template: '' })
class ActivityRouteStub {}

const publicLayoutRoute = appRoutes.find(route => route.path === '' && Array.isArray(route.children));

const routes = [
  ...appRoutes.filter(route => route !== publicLayoutRoute),
  ...(publicLayoutRoute?.children || []),
];

async function resolvedRouteData(route: Route | undefined): Promise<Record<string, unknown>> {
  if (!route) {
    throw new Error('Expected route to exist.');
  }

  const resolvedEntries = await Promise.all(
    Object.entries(route.resolve ?? {}).map(async ([key, resolver]) => {
      if (typeof resolver !== 'function') {
        throw new Error(`Expected ${key} to use a functional resolver.`);
      }

      return [key, await (resolver as () => Promise<unknown>)()] as const;
    }),
  );

  return {
    ...route.data,
    ...Object.fromEntries(resolvedEntries),
  };
}

describe('AppRoutingModule routes', () => {
  it('defines a compact toolbar location for every concrete application route', () => {
    for (const route of routes.filter(item => item.redirectTo === undefined)) {
      expect(route.data?.['shellHeader'], route.path).toBeInstanceOf(Array);
      expect(route.data?.['shellHeader'].length, route.path).toBeGreaterThan(0);
    }
  });

  it.each([
    ['dashboard', ['Dashboard']],
    ['calendar/day/:date', ['Calendar', 'Calendar day']],
    ['training/plans', ['Training', 'Plans']],
    ['training/plans/library/new', ['Plans', 'Workout library', 'Save a workout']],
    ['health/compare', ['Health', 'Timeline notes']],
    ['tools/compare', ['Tools', 'Compare & benchmark']],
    ['tools/compare/saved', ['Tools', 'Compare', 'Saved comparisons']],
    ['services', ['Connectivity']],
    ['user/:userID/event/:eventID', ['Activities', 'Activity details']],
  ])('uses the approved context for /%s', (path, header) => {
    expect(routes.find(route => route.path === path)?.data?.['shellHeader']).toEqual(header);
  });

  it.each([
    { workspace: 'activities', detailSegment: 'event', list: { search: 'hill', pageIndex: 2, period: 'week' } },
    { workspace: 'routes', detailSegment: 'route', list: { search: 'loop', fileType: 'gpx' } },
  ] as const)('goes directly to a restored $workspace detail and restores the list on Router Back', async ({ workspace, detailSegment, list }) => {
    const native = vi.spyOn(androidWebView, 'isAndroidWebView').mockReturnValue(true);
    const source = vi.spyOn(androidWebView, 'readAndroidWorkspaceLaunch').mockResolvedValue('cold-launcher');
    const owner = { uid: 'synthetic-owner' };
    const store = new AndroidWorkspaceResume(() => window.localStorage);
    const detailPath = `/user/${owner.uid}/${detailSegment}/synthetic-detail`;
    store.capture(store.accountChanged(owner.uid), { workspace, list, detailId: 'synthetic-detail' }, owner.uid);
    const dashboard = routes.find(route => route.path === 'dashboard')!;
    const listActivated = vi.fn().mockReturnValue(true);
    TestBed.configureTestingModule({ providers: [
      provideLocationMocks(),
      provideRouter([
        { path: 'dashboard', component: ActivityRouteStub, canActivate: dashboard.canActivate },
        { path: 'user/:owner/event/:id', component: ActivityRouteStub },
        { path: 'user/:owner/route/:id', component: ActivityRouteStub },
        { path: workspace, component: ActivityRouteStub, canActivate: [listActivated] },
      ]),
      { provide: AppAuthService, useValue: { getUser: () => Promise.resolve(owner), currentUser: owner } },
      { provide: AppHapticsService, useValue: { selection: vi.fn() } },
    ] });

    try {
      const shell = TestBed.inject(ShellNavigationEffectsService);
      const router = TestBed.inject(Router);
      const location = TestBed.inject(Location);
      router.setUpLocationChangeListener();
      await RouterTestingHarness.create('/dashboard');
      expect(router.url).toBe(detailPath);
      expect(listActivated).not.toHaveBeenCalled();
      expect(shell.workspaceStartupPending()).toBe(true);

      expect(shell.reportWorkspaceDetail(workspace, owner.uid, 'synthetic-detail', true)).toBe(true);
      expect(shell.workspaceStartupPending()).toBe(false);
      const back = firstValueFrom(router.events.pipe(filter(event => event instanceof NavigationEnd)));
      location.back();
      expect((await back).urlAfterRedirects).toBe(`/${workspace}`);
      expect(listActivated).toHaveBeenCalledOnce();
      expect(workspace === 'routes' ? shell.getRestoredListState('routes', owner.uid)?.text
        : shell.getRestoredListState('eventTable', owner.uid)?.search).toBe(list.search);
    } finally {
      native.mockRestore();
      source.mockRestore();
      store.accountChanged(null);
    }
  });

  it('only considers an Android workspace for the initial plain Dashboard after verifying the account', async () => {
    const native = vi.spyOn(androidWebView, 'isAndroidWebView').mockReturnValue(true);
    const source = vi.spyOn(androidWebView, 'readAndroidWorkspaceLaunch').mockResolvedValue('cold-launcher');
    const owner = { uid: 'synthetic-owner' };
    const getUser = vi.fn().mockResolvedValue(owner);
    const prepareWorkspaceRestore = vi.fn().mockReturnValue(true);
    const dashboard = routes.find(route => route.path === 'dashboard')!;
    expect(dashboard.canMatch).toEqual([authGuard, onboardingGuard]);
    TestBed.configureTestingModule({ providers: [
      provideRouter(['dashboard', 'login'].map(path => ({
        path, component: ActivityRouteStub, canActivate: path === 'dashboard' ? dashboard.canActivate : undefined,
      }))),
      { provide: AppAuthService, useValue: { getUser, currentUser: owner } },
      { provide: ShellNavigationEffectsService, useValue: { prepareWorkspaceRestore } },
    ] });

    try {
      const harness = await RouterTestingHarness.create('/dashboard');
      expect(getUser).toHaveBeenCalledOnce();
      expect(prepareWorkspaceRestore).toHaveBeenCalledWith('cold-launcher', 'synthetic-owner');
      await harness.navigateByUrl('/login');
      await harness.navigateByUrl('/dashboard');
      expect(source).toHaveBeenCalledOnce();
      expect(prepareWorkspaceRestore).toHaveBeenCalledOnce();
    } finally {
      native.mockRestore();
      source.mockRestore();
    }
  });

  it('does not activate a private restore after the launcher account changes between guards', async () => {
    const native = vi.spyOn(androidWebView, 'isAndroidWebView').mockReturnValue(true);
    const source = vi.spyOn(androidWebView, 'readAndroidWorkspaceLaunch').mockResolvedValue('cold-launcher');
    const owner = { uid: 'synthetic-owner' };
    const auth = { currentUser: owner, getUser: () => Promise.resolve(auth.currentUser) };
    const store = new AndroidWorkspaceResume(() => window.localStorage);
    store.capture(store.accountChanged(owner.uid), { workspace: 'routes', detailId: 'private-detail' }, owner.uid);
    const dashboard = routes.find(route => route.path === 'dashboard')!;
    const detailRoute = routes.find(route => route.path === 'user/:userID/route/:routeID')!;
    TestBed.configureTestingModule({ providers: [
      provideLocationMocks(),
      provideRouter([
        { path: 'dashboard', component: ActivityRouteStub, canActivate: dashboard.canActivate },
        { path: detailRoute.path, component: ActivityRouteStub, canActivate: detailRoute.canActivate, canMatch: [() => {
          auth.currentUser = { uid: 'different-account' };

          return true;
        }] },
      ]),
      { provide: AppAuthService, useValue: auth },
      { provide: AppHapticsService, useValue: { selection: vi.fn() } },
    ] });

    try {
      await RouterTestingHarness.create('/dashboard');
      expect(TestBed.inject(Router).url).toBe('/dashboard');
      expect(TestBed.inject(ShellNavigationEffectsService).workspaceStartupPending()).toBe(false);
    } finally {
      native.mockRestore();
      source.mockRestore();
      store.accountChanged(null);
    }
  });

  it('lets a native link suppress a cold restore even if the bridge already sampled the launcher source', async () => {
    const native = vi.spyOn(androidWebView, 'isAndroidWebView').mockReturnValue(true);

    const source = vi.spyOn(androidWebView, 'readAndroidWorkspaceLaunch').mockImplementation(async () => {
      document.dispatchEvent(new Event('qs-android-workspace-link'));

      return 'cold-launcher';
    });

    const owner = { uid: 'synthetic-owner' };
    const store = new AndroidWorkspaceResume(() => window.localStorage);
    store.capture(store.accountChanged(owner.uid), { workspace: 'routes' });
    const dashboard = routes.find(route => route.path === 'dashboard')!;
    TestBed.configureTestingModule({ providers: [
      provideLocationMocks(),
      provideRouter([
        { path: 'dashboard', component: ActivityRouteStub, canActivate: dashboard.canActivate },
        { path: 'routes', component: ActivityRouteStub },
      ]),
      { provide: AppAuthService, useValue: { currentUser: owner, getUser: () => Promise.resolve(owner) } },
      { provide: AppHapticsService, useValue: { selection: vi.fn() } },
    ] });

    try {
      await RouterTestingHarness.create('/dashboard');
      expect(TestBed.inject(Router).url).toBe('/dashboard');
      expect(store.selectStartupTarget('cold-launcher', owner.uid)).toEqual({ workspace: 'routes' });
    } finally {
      native.mockRestore();
      source.mockRestore();
      store.accountChanged(null);
    }
  });

  it('keeps Activities authenticated, lazy loaded, and outside the public layout', async () => {
    const route = appRoutes.find(route => route.path === 'activities');
    expect(route?.canMatch).toEqual([authGuard, onboardingGuard]);
    expect(route?.data).toMatchObject({ title: 'Activities', preload: true, robots: 'noindex, follow' });
    expect(await route?.loadComponent?.()).toBe(ActivitiesPageComponent);
    expect(publicLayoutRoute?.children?.some(route => route.path === 'activities')).toBe(false);
  });
  it('redirects old tag links to Activities while preserving filters and fragments', async () => {
    const legacy = appRoutes.find(route => route.path === 'tags')!;
    expect(legacy).toMatchObject({ pathMatch: 'full', redirectTo: 'activities' });
    TestBed.configureTestingModule({ providers: [provideRouter([legacy, { path: 'activities', component: ActivityRouteStub }])] });
    await RouterTestingHarness.create('/tags?tag=Race%20day&sport=Running#history');
    const router = TestBed.inject(Router);
    const url = router.parseUrl(router.url);
    expect(url.root.children['primary'].segments.map(segment => segment.path)).toEqual(['activities']);
    expect(url.queryParams).toEqual({ tag: 'Race day', sport: 'Running' });
    expect(url.fragment).toBe('history');
  });

  it.each([
    ['/membership?source=footer#plans', '/pricing?source=footer#plans'],
    ['/help/getting-started?source=guide', '/help?source=guide#getting-started'],
    ['/help/plans-and-billing', '/help#plans-and-billing'],
    ['/help/plans-billing#old', '/help#plans-and-billing'],
  ])('redirects public entry %s to %s', async (entry, destination) => {
    const aliases = routes.filter(route => ['membership', 'help/getting-started', 'help/plans-and-billing', 'help/plans-billing'].includes(route.path ?? ''));
    expect(aliases).toHaveLength(4);
    expect(aliases.every(route => route.pathMatch === 'full' && !route.canMatch)).toBe(true);
    TestBed.configureTestingModule({ providers: [provideRouter([
      ...aliases,
      { path: 'pricing', component: ActivityRouteStub },
      { path: 'help', component: ActivityRouteStub },
    ])] });
    await RouterTestingHarness.create(entry);
    expect(TestBed.inject(Router).url).toBe(destination);
  });

  it('should define a public help route with help metadata', () => {
    const helpRoute = routes.find(route => route.path === 'help');

    expect(helpRoute).toBeTruthy();
    expect(helpRoute?.canMatch).toBeUndefined();
    expect(helpRoute?.loadComponent).toBeTypeOf('function');
    expect(helpRoute?.data).toMatchObject({
      title: 'Help & Support',
      description: 'Get help with Training analysis, provider imports and sync, Wahoo activity and route delivery, MCP client setup, uploads, billing, privacy, and troubleshooting.',
      preload: true,
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'WebPage',
        name: 'Quantified Self Help & Support',
        url: 'https://quantified-self.io/help',
        inLanguage: 'en',
      },
    });
    const helpJsonLd = helpRoute?.data?.['jsonLd'] as Record<string, unknown> | undefined;
    const helpAbout = helpJsonLd?.['about'] as string[] | undefined;
    expect(helpAbout).toContain('Training analysis');
    expect(helpAbout).toContain('Garmin to Suunto activity sync');
    expect(helpAbout).toContain('COROS to Suunto activity sync');
    expect(helpAbout).toContain('Wahoo to Suunto activity sync');
    expect(helpAbout).toContain('Send Suunto routes to Garmin');
    expect(helpAbout).toContain('Send GPX/FIT routes to Wahoo');
    expect(helpAbout).toContain('Sync past activities');
    expect(helpAbout).toContain('Permission-scoped MCP client access and focused changes');
  });

  it('defines dedicated public privacy and terms routes for reviewer-readable legal pages', () => {
    const privacyRoute = routes.find(route => route.path === 'privacy');
    const termsRoute = routes.find(route => route.path === 'terms');
    const policiesRoute = routes.find(route => route.path === 'policies');

    expect(privacyRoute?.canMatch).toBeUndefined();
    expect(privacyRoute?.loadChildren).toBeTypeOf('function');
    expect(privacyRoute?.data).toMatchObject({
      title: 'Privacy Policy',
      policyPage: 'privacy',
      description: expect.stringContaining('personal data'),
      jsonLd: {
        '@type': 'WebPage',
        url: 'https://quantified-self.io/privacy',
      },
    });
    expect(termsRoute?.canMatch).toBeUndefined();
    expect(termsRoute?.loadChildren).toBeTypeOf('function');
    expect(termsRoute?.data).toMatchObject({
      title: 'Terms of Service',
      policyPage: 'terms',
      description: expect.stringContaining('subscription'),
      jsonLd: {
        '@type': 'WebPage',
        url: 'https://quantified-self.io/terms',
      },
    });
    expect(policiesRoute?.data).toMatchObject({
      title: 'Privacy Policy & Terms',
      policyPage: 'all',
      jsonLd: {
        '@type': 'WebPage',
        url: 'https://quantified-self.io/policies',
      },
    });
  });

  it('keeps the My Tracks workspace private with its own title and description', () => {
    const route = routes.find(candidate => candidate.path === 'mytracks');
    expect(route?.data?.['title']).toBe('My Tracks');
    expect(route?.data?.['description']).toContain('recorded GPS activities');
    expect(route?.data?.['robots']).toBe('noindex, nofollow');
    expect(route?.data?.['jsonLd']).toBeUndefined();
  });

  it('should define a public pricing route with a catalog-backed membership JSON-LD resolver', async () => {
    const pricingRoute = routes.find(route => route.path === 'pricing');
    const subscriptionsRoute = routes.find(route => route.path === 'subscriptions');

    expect(pricingRoute).toBeTruthy();
    expect(pricingRoute?.loadComponent).toBeTypeOf('function');
    expect(pricingRoute?.canMatch).toEqual([pricingRedirectGuard]);
    expect(subscriptionsRoute?.canMatch).toEqual([authGuard]);
    expect(await pricingRoute?.loadComponent?.()).toBe(PublicPricingComponent);
    expect(await subscriptionsRoute?.loadComponent?.()).toBe(PricingComponent);
    expect(pricingRoute?.data?.['title']).toBe('Plans & Pricing');
    expect(pricingRoute?.data?.['description']).toContain('Support the development of Quantified Self');
    expect(pricingRoute?.data?.['keywords']).toBeUndefined();
    expect(pricingRoute?.data?.['jsonLd']).toBeUndefined();
    expect(pricingRoute?.resolve).toEqual({ jsonLd: lazyPublicPricingJsonLdResolver });
  });

  it('provides an indexable public press page without authentication guards', async () => {
    const pressRoute = routes.find(route => route.path === 'press');
    expect(publicLayoutRoute?.children).toContain(pressRoute);
    expect(pressRoute?.canMatch).toBeUndefined();
    expect(pressRoute?.canActivate).toBeUndefined();
    expect(pressRoute?.data?.['shellHeader']).toEqual(['Press']);
    expect(pressRoute?.data?.['title']).toBe('Press & Recognition');
    expect(pressRoute?.data?.['jsonLd']).toMatchObject({
      '@type': 'CollectionPage', url: 'https://quantified-self.io/press',
    });
    const { PressPageComponent } = await import('./components/press/press-page.component');
    expect(await pressRoute?.loadComponent?.()).toBe(PressPageComponent);
  });

  it('makes published release notes public and indexable with collection metadata', () => {
    const releaseRoute = routes.find(route => route.path === 'releases');
    expect(releaseRoute?.canMatch).toBeUndefined();
    expect(releaseRoute?.canActivate).toBeUndefined();
    expect(releaseRoute?.data?.['robots']).toBeUndefined();
    expect(releaseRoute?.data?.['title']).toBe('Release Notes');
    expect(releaseRoute?.data?.['jsonLd']).toMatchObject({
      '@type': 'CollectionPage', url: 'https://quantified-self.io/releases',
      description: releaseRoute?.data?.['description'],
    });
  });

  it('should allow any authenticated onboarded user to access mytracks', () => {
    const myTracksRoute = routes.find(route => route.path === 'mytracks');

    expect(myTracksRoute).toBeTruthy();
    expect(myTracksRoute?.canMatch).toEqual([authGuard, onboardingGuard]);
  });

  it('protects Training and supplies its page metadata', () => {
    const trainingRoute = routes.find(route => route.path === 'training');

    expect(trainingRoute).toBeTruthy();
    expect(trainingRoute?.canMatch).toEqual([authGuard, onboardingGuard]);
    expect(trainingRoute?.data?.['description']).toContain('Training analysis');
    expect(trainingRoute?.data?.['description']).not.toMatch(/\bprivate\b/i);
    expect(trainingRoute?.data?.['robots']).toBe('noindex, follow');
  });

  it('keeps Health authenticated, available to every onboarded user, and noindexed', () => {
    const healthRoute = routes.find(route => route.path === 'health');

    expect(healthRoute).toBeTruthy();
    expect(healthRoute?.canMatch).toEqual([authGuard, onboardingGuard]);
    expect(healthRoute?.loadComponent).toBeTypeOf('function');
    expect(healthRoute?.data).toMatchObject({
      title: 'Health',
      preload: true,
      robots: 'noindex, follow',
    });
    expect(healthRoute?.data?.['description']).toContain('source-separated');
  });
  it('keeps selected-note comparisons owner-only through authenticated lazy routing, with a static noindex title', () => {
    const route = routes.find(route => route.path === 'health/compare/:noteId');
    expect(route?.canMatch).toEqual([authGuard, onboardingGuard]);
    expect(route?.loadComponent).toBeTypeOf('function');
    expect(route?.data).toMatchObject({ title: 'Note comparison', robots: 'noindex, nofollow' });
    expect(publicLayoutRoute?.children?.some(route => route.path === 'health/compare/:noteId')).toBe(false);
  });
  it('routes the comparisons landing page privately without matching a selected-note path', () => {
    const route = routes.find(route => route.path === 'health/compare');
    expect(route?.pathMatch).toBe('full');
    expect(route?.canMatch).toEqual([authGuard, onboardingGuard]);
    expect(route?.loadComponent).toBeTypeOf('function');
    expect(route?.data).toMatchObject({ title: 'Note comparisons', robots: 'noindex, nofollow' });
    expect(publicLayoutRoute?.children?.some(route => route.path === 'health/compare')).toBe(false);
  });

  it('should keep the activity calendar authenticated and noindexed', () => {
    const calendarRoute = routes.find(route => route.path === 'calendar');
    const dayRoute = routes.find(route => route.path === 'calendar/day/:date');

    expect(calendarRoute).toBeTruthy();
    expect(dayRoute).toBeTruthy();
    expect(dayRoute?.canMatch).toEqual([authGuard, onboardingGuard]);
    expect(dayRoute?.data?.['calendarMode']).toBe('day');
    expect(dayRoute?.data?.['robots']).toBe('noindex, follow');
    expect(calendarRoute?.canMatch).toEqual([authGuard, onboardingGuard]);
    expect(calendarRoute?.data?.['description']).toContain('Week, Month, and Year activity calendar');
    expect(calendarRoute?.data?.['description']).not.toMatch(/\bprivate\b/i);
    expect(calendarRoute?.data?.['robots']).toBe('noindex, follow');
  });

  it('keeps manual training plans authenticated, client-rendered, and noindexed', () => {
    const plansRoute = routes.find(route => route.path === 'training/plans');
    const planRoutes = routes.filter(route => route.path?.startsWith('training/plans'));

    expect(plansRoute).toBeTruthy();
    expect(plansRoute?.canMatch).toEqual([authGuard, onboardingGuard]);
    expect(plansRoute?.loadComponent).toBeTypeOf('function');
    expect(plansRoute?.data).toMatchObject({
      title: 'Plans',
      preload: true,
      robots: 'noindex, follow',
    });
    expect(plansRoute?.data?.['description']).toContain('standalone workouts');
    expect(planRoutes.map(route => route.path)).toEqual([
      'training/plans/catalog',
      'training/plans/workout/:workoutId',
      'training/plans/library/new',
      'training/plans/library/:itemId',
      'training/plans/library',
      'training/plans/standalone/new',
      'training/plans/plan/:planId/new',
      'training/plans/new',
      'training/plans/standalone',
      'training/plans/plan/:planId',
      'training/plans',
    ]);
    expect(planRoutes.every(route => route.canMatch?.[0] === authGuard && route.canMatch?.[1] === onboardingGuard
      && route.canMatch?.length === 2)).toBe(true);
    expect(planRoutes.every(route => route.loadComponent instanceof Function)).toBe(true);
    expect(planRoutes.every(route => route.data?.['robots'] === 'noindex, follow')).toBe(true);
    expect(planRoutes.find(route => route.path === 'training/plans/workout/:workoutId')?.data)
      .toMatchObject({ trainingPlansMode: 'edit', trainingPlansScope: 'plans' });
    expect(planRoutes.find(route => route.path === 'training/plans/library/new')?.data)
      .toMatchObject({ trainingPlansMode: 'library-create' });
    expect(planRoutes.find(route => route.path === 'training/plans/library/:itemId')?.data)
      .toMatchObject({ trainingPlansMode: 'library-edit' });
    expect(planRoutes.find(route => route.path === 'training/plans/library')?.data)
      .toMatchObject({ trainingPlansMode: 'library-browse' });
    expect(planRoutes.find(route => route.path === 'training/plans/plan/:planId/new')?.data)
      .toMatchObject({ trainingPlansMode: 'create', trainingPlansScope: 'plans' });
    expect(planRoutes.find(route => route.path === 'training/plans/standalone/new')?.data)
      .toMatchObject({ trainingPlansMode: 'create', trainingPlansScope: 'standalone' });
    expect(routes.indexOf(plansRoute!)).toBeLessThan(routes.findIndex(route => route.path === 'training'));
    expect(routes.some(route => route.path === 'plans')).toBe(false);
  });

  it('should keep the private routes library authenticated and noindexed', () => {
    const routesRoute = routes.find(route => route.path === 'routes');

    expect(routesRoute).toBeTruthy();
    expect(routesRoute?.canMatch).toEqual([authGuard, onboardingGuard]);
    expect(routesRoute?.data?.['robots']).toBe('noindex, follow');
  });

  it('should keep route-detail hydration behind its authenticated lazy resolver', () => {
    const routeDetailRoute = routes.find(route => route.path === 'user/:userID/route/:routeID');

    expect(routeDetailRoute?.canMatch).toEqual([authGuard, onboardingGuard]);
    expect(routeDetailRoute?.loadComponent).toBeTypeOf('function');
    expect(routeDetailRoute?.resolve).toBeUndefined();
  });

  it('allows authenticated onboarded users to manage MCP from Connections', () => {
    const servicesRoute = routes.find(route => route.path === 'services');

    expect(servicesRoute).toBeTruthy();
    expect(servicesRoute?.canMatch).toEqual([authGuard, onboardingGuard]);
    expect(servicesRoute?.loadChildren).toBeTypeOf('function');
  });

  it('should keep MCP consent authenticated and out of search indexes', () => {
    const mcpAuthorizationRoute = routes.find(route => route.path === 'mcp/authorize');

    expect(mcpAuthorizationRoute).toBeTruthy();
    expect(mcpAuthorizationRoute?.canMatch).toEqual([authGuard]);
    expect(mcpAuthorizationRoute?.loadComponent).toBeTypeOf('function');
    expect(mcpAuthorizationRoute?.data?.['robots']).toBe('noindex, nofollow');
  });

  it('reuses the benchmark workspace only for the same owner and event', async () => {
    TestBed.configureTestingModule({ providers: [
      provideRouter([
        { path: BENCHMARK_ANALYSIS_PATH, component: ActivityRouteStub },
        { path: BENCHMARK_REPORT_PATH, component: ActivityRouteStub },
      ]),
      { provide: RouteReuseStrategy, useClass: ComparisonRouteReuseStrategy },
    ] });
    const harness = await RouterTestingHarness.create();
    const first = await harness.navigateByUrl('/user/owner/event/first/benchmark', ActivityRouteStub);
    const analysis = await harness.navigateByUrl('/user/owner/event/first/benchmark/analysis', ActivityRouteStub);
    expect(analysis).toBe(first);
    const otherEvent = await harness.navigateByUrl('/user/owner/event/second/benchmark/analysis', ActivityRouteStub);
    expect(otherEvent).not.toBe(analysis);
    const otherOwner = await harness.navigateByUrl('/user/other/event/second/benchmark', ActivityRouteStub);
    expect(otherOwner).not.toBe(otherEvent);
  });

  it('defines authenticated and noindexed routes for both private benchmark reports', () => {
    for (const [path, benchmarkView, title] of [
      ['user/:userID/event/:eventID/benchmark', 'report', 'Benchmark'],
      ['user/:userID/event/:eventID/benchmark/analysis', 'analysis', 'AI analysis'],
    ]) {
      const route = routes.find(candidate => candidate.path === path);

      expect(route?.canMatch).toEqual([authGuard, onboardingGuard]);
      expect(route?.loadComponent).toBeTypeOf('function');
      expect(route?.data).toMatchObject({ benchmarkView, robots: 'noindex, nofollow', shellHeader: ['Activities', 'Activity details', title] });
      expect(routes.findIndex(candidate => candidate.path === path)).toBeLessThan(routes.findIndex(candidate => candidate.path === 'user/:userID/event/:eventID'));
    }
  });

  it('should define unguarded noindexed public share routes', () => {
    const eventShareRoute = routes.find(route => route.path === 'share/event/:userID/:eventID');
    const comparisonShareRoute = routes.find(route => route.path === 'share/comparison/:userID/:eventID');

    expect(eventShareRoute?.canMatch).toBeUndefined();
    expect(eventShareRoute?.loadChildren).toBeTypeOf('function');
    expect(eventShareRoute?.data).toMatchObject({
      publicShare: true,
      shareKind: 'event',
      robots: 'noindex, nofollow',
    });

    expect(comparisonShareRoute?.canMatch).toBeUndefined();
    expect(comparisonShareRoute?.loadChildren).toBeTypeOf('function');
    expect(comparisonShareRoute?.data).toMatchObject({
      publicShare: true,
      shareKind: 'comparison',
      openBenchmarkOnLoad: true,
      robots: 'noindex, nofollow',
    });
  });

  it('should protect the Assistant behind auth, onboarding, and configured quota access', () => {
    const assistantRoute = routes.find(route => route.path === 'ai-insights');

    expect(assistantRoute).toBeTruthy();
    expect(assistantRoute?.canMatch).toEqual([authGuard, onboardingGuard, assistantGuard]);
    expect(assistantRoute?.loadComponent).toBeTypeOf('function');
    expect(assistantRoute?.data).toMatchObject({
      title: 'Assistant',
      preload: true,
    });
  });

  it('should define a public integrations hub route with lazily resolved collection metadata', async () => {
    const integrationsRoute = routes.find(route => route.path === 'integrations');
    const routeData = await resolvedRouteData(integrationsRoute);

    expect(integrationsRoute).toBeTruthy();
    expect(integrationsRoute?.canMatch).toBeUndefined();
    expect(integrationsRoute?.loadComponent).toBeTypeOf('function');
    expect(integrationsRoute?.data).toMatchObject({
      preload: true,
    });
    expect(integrationsRoute?.data?.['title']).toBeUndefined();
    expect(routeData).toMatchObject({
      title: 'Integrations',
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'CollectionPage',
        name: 'Quantified Self Integrations',
        url: 'https://quantified-self.io/integrations',
        inLanguage: 'en',
      },
    });
    expect(routeData['description']).toContain('Garmin, Suunto, COROS, and Wahoo integrations');
  });

  it('should define public Garmin, Suunto, COROS, and Wahoo provider integration routes', async () => {
    const expectedRoutes = [
      { path: 'integrations/garmin', provider: 'garmin', descriptionText: 'planned workouts to Garmin Connect' },
      { path: 'integrations/suunto', provider: 'suunto', descriptionText: 'planned workouts as SuuntoPlus Guides' },
      { path: 'integrations/coros', provider: 'coros', descriptionText: 'planned workouts to the COROS training calendar' },
      { path: 'integrations/wahoo', provider: 'wahoo', descriptionText: 'planned running and cycling workouts to Wahoo' },
    ];

    for (const expectedRoute of expectedRoutes) {
      const route = routes.find(candidate => candidate.path === expectedRoute.path);
      const routeData = await resolvedRouteData(route);
      const jsonLd = routeData['jsonLd'] as Record<string, unknown> | undefined;

      expect(route).toBeTruthy();
      expect(route?.canMatch).toBeUndefined();
      expect(route?.loadComponent).toBeTypeOf('function');
      expect(route?.data).toMatchObject({
        preload: true,
      });
      expect(route?.data?.['title']).toBeUndefined();
      expect(route?.data?.['integrationProvider']).toBe(expectedRoute.provider);
      expect(routeData['keywords']).toBeUndefined();
      expect(routeData['description']).toContain(expectedRoute.descriptionText);
      expect(jsonLd?.['@type']).toBe('WebPage');
      expect(jsonLd?.['url']).toBe(`https://quantified-self.io/${expectedRoute.path}`);
    }

    const garminRoute = routes.find(candidate => candidate.path === 'integrations/garmin');
    expect((await resolvedRouteData(garminRoute))['title']).toBe('Garmin Training Plans and Dashboard');
  });

  it('should define public tools routes with compare workflow metadata', () => {
    const toolsRoute = routes.find(candidate => candidate.path === 'tools');
    const compareRoute = routes.find(candidate => candidate.path === 'tools/compare');
    const savedRoute = routes.find(candidate => candidate.path === 'tools/compare/saved');

    expect(toolsRoute).toBeTruthy();
    expect(toolsRoute?.canMatch).toBeUndefined();
    expect(toolsRoute?.loadComponent).toBeTypeOf('function');
    expect(toolsRoute?.data?.['title']).toBe('Workout Data Tools');
    expect(toolsRoute?.data?.['description']).toContain('compare FIT, GPX, TCX, JSON, and SML files');
    expect(toolsRoute?.data?.['description']).toContain('saved benchmark reports');

    expect(compareRoute).toBeTruthy();
    expect(compareRoute?.canMatch).toBeUndefined();
    expect(compareRoute?.resolve).toEqual({ toolsCompareAuth: toolsCompareAuthResolver });
    expect(compareRoute?.loadComponent).toBeTypeOf('function');
    expect(compareRoute?.data?.['title']).toBe('Compare GPX Files Online | FIT & TCX');
    expect(compareRoute?.data?.['description']).not.toMatch(/trusted by device reviewers/i);
    expect(compareRoute?.data?.['description']).toBe('Compare two GPX tracks on one map and review distance and elevation. FIT and TCX work too. Sign in with a free account to compare your files.');
    expect(compareRoute?.data?.['jsonLd']).toMatchObject({
      '@type': 'WebApplication',
      name: 'GPX & FIT File Comparison Tool',
      description: compareRoute?.data?.['description'],
      operatingSystem: 'Web',
      url: 'https://quantified-self.io/tools/compare',
      offers: {
        '@type': 'Offer',
        price: '0',
        priceCurrency: 'USD',
      },
    });
    const compareFeatureList = compareRoute?.data?.['jsonLd']?.['featureList'] as string[] | undefined;
    expect(compareFeatureList).toContain('Review GNSS, heart-rate, and altitude benchmark metrics');

    expect(savedRoute).toBeTruthy();
    expect(savedRoute?.resolve).toEqual({ toolsCompareAuth: toolsCompareAuthResolver });
    expect(savedRoute?.data?.['defaultTab']).toBe('saved');
    expect(savedRoute?.data?.['robots']).toBe('noindex, follow');
  });

  it('should define a public workout data comparison feature route with lazily resolved SEO metadata', async () => {
    const route = routes.find(candidate => candidate.path === 'features/workout-data-comparison');
    const routeData = await resolvedRouteData(route);
    const jsonLd = routeData['jsonLd'] as Record<string, unknown> | undefined;

    expect(route).toBeTruthy();
    expect(route?.canMatch).toBeUndefined();
    expect(route?.loadComponent).toBeTypeOf('function');
    expect(route?.data).toMatchObject({
      preload: true,
    });
    expect(route?.data?.['title']).toBeUndefined();
    expect(routeData['title']).toBe('Workout File, Provider & Sports Device Comparison');
    expect(routeData['description']).toContain('Garmin, Suunto, COROS, Wahoo, FIT, TCX, GPX, JSON, and SML');
    expect(routeData['description']).toContain('reviewer-ready benchmarks');
    expect(routeData['keywords']).toBeUndefined();
    expect(jsonLd).toMatchObject({
      '@context': 'https://schema.org',
      '@type': 'WebPage',
      name: 'Compare workout files, providers, and sports devices',
      url: 'https://quantified-self.io/features/workout-data-comparison',
      inLanguage: 'en',
    });
  });

  it('redirects legacy comparison URLs to the consolidated feature page', () => {
    for (const path of LEGACY_WORKOUT_DATA_COMPARISON_PATHS) {
      const route = routes.find(candidate => candidate.path === path);

      expect(route).toMatchObject({
        path,
        redirectTo: WORKOUT_DATA_COMPARISON_PATH,
        pathMatch: 'full',
      });
      expect(route?.loadComponent).toBeUndefined();
      expect(route?.resolve).toBeUndefined();
    }
  });

  it('should define a public supported activities feature route with lazily resolved SEO metadata', async () => {
    const route = routes.find(candidate => candidate.path === 'features/supported-activities');
    const routeData = await resolvedRouteData(route);
    const jsonLd = routeData['jsonLd'] as Record<string, unknown> | undefined;

    expect(route).toBeTruthy();
    expect(route?.canMatch).toBeUndefined();
    expect(route?.loadComponent).toBeTypeOf('function');
    expect(route?.data).toMatchObject({
      preload: true,
    });
    expect(routeData['title']).toBe('Supported Activity Types');
    expect(routeData['description']).toContain('activity types Quantified Self recognizes');
    expect(routeData['description']).toContain('maps, metrics, laps, charts, and sport-specific details');
    expect(routeData['keywords']).toBeUndefined();
    expect(jsonLd).toMatchObject({
      '@context': 'https://schema.org',
      '@type': 'WebPage',
      name: 'Supported Activity Types',
      url: 'https://quantified-self.io/features/supported-activities',
      inLanguage: 'en',
    });
  });

  it('should define public feature SEO routes with lazily resolved metadata and no guards', async () => {
    const expectedRoutes = [
      {
        path: PUBLIC_FEATURE_PATHS.hub,
        title: 'Activity, Training & Health Features',
        h1: 'Features for your activities, training, and health',
        descriptionText: 'AI workout generation, daily Pro suggestions',
      },
      {
        path: PUBLIC_FEATURE_PATHS.activityCalendar,
        title: 'Activity Calendar for Workouts and Plans',
        h1: 'Activity calendar for workouts and plans',
        descriptionText: 'Week, Month, and Year calendar views',
      },
      {
        path: PUBLIC_FEATURE_PATHS.trainingAnalysis,
        title: 'Training Analysis, Readiness & Recovery',
        h1: 'Training analysis, readiness, and recovery',
        descriptionText: 'training load, readiness, intensity, durability, sleep, power, and sport-specific trends',
      },
      {
        path: PUBLIC_FEATURE_PATHS.trainingPlans,
        title: TRAINING_PLANS_SEO_CONTENT.title,
        h1: TRAINING_PLANS_SEO_CONTENT.h1,
        descriptionText: TRAINING_PLANS_SEO_CONTENT.description,
      },
      {
        path: PUBLIC_FEATURE_PATHS.trainingDashboard,
        title: 'Custom Activity and Training Dashboard',
        h1: 'Build the training dashboard you need',
        descriptionText: 'KPI, chart, and map tiles, independent filters',
      },
      {
        path: PUBLIC_FEATURE_PATHS.activityMap,
        title: 'GPS Activity Map & Trip Detection',
        h1: 'See all your runs, rides and hikes on one map',
        descriptionText: 'Explore your GPS workouts on one activity map',
      },
      {
        path: PUBLIC_FEATURE_PATHS.health,
        title: 'Sleep, HRV and Health Trends Across Your Devices',
        h1: 'Your Health, Beyond Training.',
        descriptionText: 'compare recorded health before and after a Timeline note',
      },
      {
        path: PUBLIC_FEATURE_PATHS.mcpServer,
        title: 'MCP Server for Training Data',
        h1: 'Connect ChatGPT or Claude to your training data',
        descriptionText: 'ChatGPT, Claude, or another MCP client',
      },
      {
        path: PUBLIC_FEATURE_PATHS.assistant,
        title: 'AI Training Assistant Grounded in Your Fitness Data',
        h1: 'If you could ask your training history one question, what would it be?',
        descriptionText: 'grounded in your recorded data',
      },
      {
        path: PUBLIC_FEATURE_PATHS.fitGpxTcxFileAnalyzer,
        title: 'FIT, GPX, TCX File Analyzer',
        h1: 'Analyze FIT, GPX, and TCX workout files',
        descriptionText: 'Upload FIT, GPX, TCX, JSON, or SML workouts',
      },
      {
        path: PUBLIC_FEATURE_PATHS.routeFiles,
        title: 'FIT and GPX Route Files with Multi-Provider Delivery',
        h1: 'Save FIT and GPX route files, then send them to connected services',
        descriptionText: 'Save FIT courses and GPX routes',
      },
    ];

    for (const expectedRoute of expectedRoutes) {
      const route = routes.find(candidate => candidate.path === expectedRoute.path);
      const routeData = await resolvedRouteData(route);
      const jsonLd = routeData['jsonLd'] as Record<string, unknown> | undefined;
      const page = routeData['publicSeoPage'] as Record<string, unknown> | undefined;

      expect(route).toBeTruthy();
      expect(route?.canMatch).toBeUndefined();
      expect(route?.loadComponent).toBeTypeOf('function');
      expect(route?.data).toMatchObject({
        preload: true,
      });
      expect(route?.data?.['title']).toBeUndefined();
      expect(routeData['title']).toBe(expectedRoute.title);
      expect(routeData['description']).toContain(expectedRoute.descriptionText);
      expect(routeData['keywords']).toBeUndefined();
      expect(routeData['socialImage']).toMatch(/^https:\/\/quantified-self\.io\/assets\/images\//);
      expect(routeData['socialImageAlt']).toBeTypeOf('string');
      expect(page?.['h1']).toBe(expectedRoute.h1);
      expect(jsonLd?.['@type']).toBe('WebPage');
      expect(jsonLd?.['url']).toBe(`https://quantified-self.io/${expectedRoute.path}`);

      if (expectedRoute.path === PUBLIC_FEATURE_PATHS.hub) {
        expect(route?.pathMatch).toBe('full');
      }

      if (expectedRoute.path === PUBLIC_FEATURE_PATHS.trainingPlans) {
        expect(routeData['socialImage']).toBe('https://quantified-self.io/assets/images/training-plans-social.png');
      }
    }
  });

  it('should define a public guides hub route without requiring auth', async () => {
    const route = routes.find(candidate => candidate.path === PUBLIC_GUIDE_PATHS.hub);
    const routeData = await resolvedRouteData(route);
    const jsonLd = routeData['jsonLd'] as Record<string, unknown> | undefined;
    const mainEntity = jsonLd?.['mainEntity'] as Record<string, unknown>[] | undefined;
    const page = routeData['publicSeoPage'] as Record<string, unknown> | undefined;

    expect(route).toBeTruthy();
    expect(route?.canMatch).toBeUndefined();
    expect(route?.loadComponent).toBeTypeOf('function');
    expect(route?.data).toMatchObject({
      preload: true,
    });
    expect(route?.data?.['title']).toBeUndefined();
    expect(routeData['title']).toBe('Training Data Sync Guides');
    expect(routeData['description']).toContain('Garmin to Suunto activity sync');
    expect(routeData['keywords']).toBeUndefined();
    expect(route?.pathMatch).toBe('full');
    expect(page?.['h1']).toBe('Training data sync guides');
    expect(jsonLd?.['@type']).toBe('WebPage');
    expect(jsonLd?.['url']).toBe('https://quantified-self.io/guides');
    expect(mainEntity?.some(entity => entity['@type'] === 'HowTo')).toBe(false);
  });

  it('should define public guide SEO routes with lazily resolved HowTo JSON-LD', async () => {
    const expectedRoutes = [
      { path: PUBLIC_GUIDE_PATHS.compareGarminSuunto, h1: 'How to compare Garmin and Suunto GPS tracks' },
      { path: PUBLIC_GUIDE_PATHS.garminChatgpt, h1: 'How to analyze your Garmin data with ChatGPT' },
      { path: PUBLIC_GUIDE_PATHS.importStravaToSuunto, h1: 'How to transfer Strava activities to Suunto' },
      { path: PUBLIC_GUIDE_PATHS.importStravaToGarmin, h1: 'How to transfer Strava activities to Garmin Connect' },
      { path: PUBLIC_GUIDE_PATHS.importStravaToWahoo, h1: 'How to transfer Strava activities to Wahoo' },
      { path: PUBLIC_GUIDE_PATHS.importStravaToCoros, h1: 'How to transfer Strava activities to COROS' },
      {
        path: PUBLIC_GUIDE_PATHS.syncGarminToSuunto,
        h1: 'How to sync Garmin Connect activities to Suunto',
      },
      {
        path: PUBLIC_GUIDE_PATHS.syncGarminToWahoo,
        h1: 'Sync Garmin activities to Wahoo',
      },
      {
        path: PUBLIC_GUIDE_PATHS.syncCorosToSuunto,
        h1: 'Sync COROS activities to Suunto',
      },
      {
        path: PUBLIC_GUIDE_PATHS.syncWahooToSuunto,
        h1: 'Sync Wahoo activities to Suunto',
      },
      {
        path: PUBLIC_GUIDE_PATHS.importActivitiesToSuunto,
        h1: 'How to import activities to Suunto',
      },
      {
        path: PUBLIC_GUIDE_PATHS.importActivitiesToWahoo,
        h1: 'How to import activities to Wahoo',
      },
      {
        path: PUBLIC_GUIDE_PATHS.syncSuuntoRoutesToGarmin,
        h1: 'How to send Suunto routes to Garmin courses',
      },
      {
        path: PUBLIC_GUIDE_PATHS.centralizeWorkoutData,
        h1: 'Centralize Garmin, Suunto, COROS, and Wahoo workout data',
      },
    ];

    for (const expectedRoute of expectedRoutes) {
      const route = routes.find(candidate => candidate.path === expectedRoute.path);
      const routeData = await resolvedRouteData(route);
      const jsonLd = routeData['jsonLd'] as Record<string, unknown> | undefined;
      const mainEntity = jsonLd?.['mainEntity'] as Record<string, unknown>[] | undefined;
      const page = routeData['publicSeoPage'] as Record<string, unknown> | undefined;

      expect(route).toBeTruthy();
      expect(route?.canMatch).toBeUndefined();
      expect(route?.loadComponent).toBeTypeOf('function');
      expect(route?.data).toMatchObject({
        preload: true,
      });
      expect(route?.data?.['title']).toBeUndefined();
      expect(routeData['keywords']).toBeUndefined();
      expect(page?.['h1']).toBe(expectedRoute.h1);
      expect(jsonLd?.['url']).toBe(`https://quantified-self.io/${expectedRoute.path}`);
      expect(mainEntity?.some(entity => entity['@type'] === 'HowTo')).toBe(true);
    }
  });

  it('should include integration and MCP metadata on the public home route', () => {
    const homeRoute = routes.find(route => route.path === '');

    expect(homeRoute).toBeTruthy();
    expect(homeRoute?.canMatch).toBeUndefined();
    expect(homeRoute?.pathMatch).toBe('full');
    expect(homeRoute?.data).toMatchObject({
      title: 'Quantified Self – Garmin, Suunto, COROS & Wahoo Training Dashboard with MCP Access',
    });
    expect(homeRoute?.data?.['description']).toBe('Bring Garmin, Suunto, COROS and Wahoo workouts into one dashboard. Compare GPS tracks, monitor training load and control what AI tools can read via MCP.');
    expect(homeRoute?.data?.['jsonLd']?.['description']).toBe(homeRoute?.data?.['description']);
    expect(homeRoute?.data?.['jsonLd']?.['featureList']).toContain('Manual blood pressure, weight, body composition, blood oxygen, and VO₂ max logging');
    expect(homeRoute?.data?.['jsonLd']?.['featureList']).toContain('Timeline notes for travel, sickness, stress, and time away');
    expect(homeRoute?.data?.['keywords']).toBeUndefined();
    expect(homeRoute?.data?.['jsonLd']).toMatchObject({
      '@context': 'https://schema.org',
      '@type': 'SoftwareApplication',
      name: 'Quantified Self',
    });
    expect(homeRoute?.data?.['jsonLd']?.['featureList']).toContain('Week, Month, and Year activity calendar with duration-scaled activity groups');
    expect(homeRoute?.data?.['jsonLd']?.['featureList']).toContain('Curated training analysis for readiness, load, intensity, durability, sleep context, and best builds');
    expect(homeRoute?.data?.['jsonLd']?.['featureList']).toContain('Automatic Wahoo to Suunto activity sync');
    expect(homeRoute?.data?.['jsonLd']?.['featureList']).toContain('Activity and route delivery to Wahoo');
    expect(homeRoute?.data?.['jsonLd']?.['featureList']).toContain('Permission-scoped MCP access for compatible clients');
  });

  it('should keep the dashboard as the authenticated app entry route', () => {
    const dashboardRoute = routes.find(route => route.path === 'dashboard');

    expect(dashboardRoute).toBeTruthy();
    expect(dashboardRoute?.canMatch).toEqual([authGuard, onboardingGuard]);
    expect(dashboardRoute?.loadChildren).toBeTypeOf('function');
  });

  it('should render a noindex not-found page for unknown routes instead of redirecting to home', () => {
    const wildcardRoute = routes.find(route => route.path === '**');

    expect(wildcardRoute).toBeTruthy();
    expect(wildcardRoute?.redirectTo).toBeUndefined();
    expect(wildcardRoute?.loadComponent).toBeTypeOf('function');
    expect(wildcardRoute?.data).toMatchObject({
      title: 'Page Not Found',
      description: 'The Quantified Self page you requested could not be found.',
      robots: 'noindex, follow',
    });
  });
});
