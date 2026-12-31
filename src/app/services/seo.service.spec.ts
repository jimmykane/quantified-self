import { TestBed } from '@angular/core/testing';

import { DEFAULT_SOCIAL_IMAGE_ALT, DEFAULT_SOCIAL_IMAGE_URL, SeoService } from './seo.service';
import { Title, Meta } from '@angular/platform-browser';
import { Router, NavigationEnd, ActivatedRoute } from '@angular/router';
import { Subject, of } from 'rxjs';
import { DOCUMENT } from '@angular/common';
import { PLATFORM_ID } from '@angular/core';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { HOME_SEO_JSON_LD, HOME_SEO_TITLE } from '../shared/home-seo';
import { PUBLIC_SEO_ROUTE_DATA } from '../components/public-seo/public-seo-pages.content';

describe('SeoService', () => {
    let service: SeoService;
    let titleServiceSpy: any;
    let metaServiceSpy: any;
    let routerEventsSubject: Subject<any>;
    let mockRouter: any;
    let mockActivatedRoute: any;
    let mockDocument: any;

    beforeEach(() => {
        titleServiceSpy = { setTitle: vi.fn() };
        metaServiceSpy = {
            updateTag: vi.fn(),
            removeTag: vi.fn(),
        };
        routerEventsSubject = new Subject<any>();

        // Mock Router
        mockRouter = {
            events: routerEventsSubject.asObservable(),
            url: '/',
            parseUrl: vi.fn().mockImplementation((url) => ({
                queryParams: {},
                fragment: null,
                toString: () => url.split('?')[0] // Simple default behavior
            }))
        };

        // Mock ActivatedRoute
        mockActivatedRoute = {
            firstChild: null,
            outlet: 'primary',
            data: of({})
        };

        // Mock Document
        mockDocument = {
            createElement: vi.fn().mockReturnValue({
                setAttribute: vi.fn(),
                textContent: ''
            }),
            head: {
                appendChild: vi.fn(),
                removeChild: vi.fn()
            },
            querySelector: vi.fn(),
            location: {
                href: 'https://quantified-self.io/',
                origin: 'https://quantified-self.io'
            }
        };

        TestBed.configureTestingModule({
            providers: [
                SeoService,
                { provide: Title, useValue: titleServiceSpy },
                { provide: Meta, useValue: metaServiceSpy },
                { provide: Router, useValue: mockRouter },
                { provide: ActivatedRoute, useValue: mockActivatedRoute },
                { provide: DOCUMENT, useValue: mockDocument },
                { provide: PLATFORM_ID, useValue: 'browser' }
            ]
        });
        service = TestBed.inject(SeoService);
    });

    it('should be created', () => {
        expect(service).toBeTruthy();
    });

    it('retains the active route live JSON-LD across navigation completion and ignores inactive route updates', () => {
        const snapshot = { '@context': 'https://schema.org', '@type': 'WebPage', name: 'Published pricing' };
        const live = { ...snapshot, name: 'Current pricing' };
        const destination = { name: 'Help' };
        const pricingRoute = { firstChild: null, outlet: 'primary', data: of({ jsonLd: snapshot }) };
        const helpRoute = { firstChild: null, outlet: 'primary', data: of({ jsonLd: destination }) };
        const script = { textContent: '' };
        mockDocument.querySelector.mockImplementation(selector => selector === 'script[type="application/ld+json"]' ? script : null);
        mockActivatedRoute.firstChild = pricingRoute;

        service.init();
        mockRouter.url = '/pricing';
        service.updateRouteJsonLd(mockActivatedRoute.firstChild, live);
        routerEventsSubject.next(new NavigationEnd(1, '/pricing', '/pricing'));
        expect(JSON.parse(script.textContent)).toEqual(live);

        const previousRoute = mockActivatedRoute.firstChild;
        mockActivatedRoute.firstChild = helpRoute;
        mockRouter.url = '/help';
        routerEventsSubject.next(new NavigationEnd(2, '/help', '/help'));
        const latePricing = { ...live, name: 'Late pricing update' };
        service.updateRouteJsonLd(previousRoute, latePricing);
        expect(JSON.parse(script.textContent)).toEqual(destination);
    });

    it('should update title and meta tags on NavigationEnd', () => {
        // Setup route data
        mockActivatedRoute.data = of({
            title: 'Test Page',
            description: 'Test Description',
            keywords: 'test, seo'
        });

        // Mock router.parseUrl
        mockRouter.url = '/test';
        mockRouter.parseUrl = vi.fn().mockReturnValue({
            queryParams: {},
            fragment: null,
            toString: () => '/test'
        });

        service.init();

        routerEventsSubject.next(new NavigationEnd(1, '/test', '/test'));

        expect(titleServiceSpy.setTitle).toHaveBeenCalledWith('Test Page - Quantified Self');
        expect(metaServiceSpy.updateTag).toHaveBeenCalledWith({ name: 'description', content: 'Test Description' });
        expect(metaServiceSpy.updateTag).not.toHaveBeenCalledWith({ name: 'keywords', content: 'test, seo' });
        expect(metaServiceSpy.updateTag).toHaveBeenCalledWith({ property: 'og:title', content: 'Test Page - Quantified Self' });
        expect(metaServiceSpy.updateTag).toHaveBeenCalledWith({ property: 'og:description', content: 'Test Description' });
        expect(metaServiceSpy.updateTag).toHaveBeenCalledWith({ property: 'og:image', content: DEFAULT_SOCIAL_IMAGE_URL });
        expect(metaServiceSpy.updateTag).toHaveBeenCalledWith({ name: 'twitter:image', content: DEFAULT_SOCIAL_IMAGE_URL });
        expect(metaServiceSpy.updateTag).toHaveBeenCalledWith({ property: 'og:image:alt', content: DEFAULT_SOCIAL_IMAGE_ALT });
    });

    it.each([
        {
            path: '/tools/compare',
            title: 'Compare GPX Files Online | FIT & TCX',
            description: 'Compare two GPX tracks on one map and review distance and elevation. FIT and TCX work too. Sign in with a free account to compare your files.',
        },
        {
            path: '/pricing',
            title: 'Plans & Pricing',
            description: 'Support the development of Quantified Self. Unlock unlimited activity history and seamless sync for Garmin, Suunto, COROS, and Wahoo while helping keep the project independent.',
        },
        {
            path: '/press',
            title: 'Press & Recognition',
            description: 'Explore independent media coverage of Quantified Self, official provider listings, and real-world uses by athletes and device reviewers.',
        },
    ])('applies $path metadata with one brand suffix and matching social tags', ({ path, title, description }) => {
        mockActivatedRoute.data = of({ title, description });
        mockRouter.url = path;

        service.init();
        routerEventsSubject.next(new NavigationEnd(1, mockRouter.url, mockRouter.url));

        expect(titleServiceSpy.setTitle).toHaveBeenCalledWith(`${title} - Quantified Self`);
        expect(metaServiceSpy.updateTag).toHaveBeenCalledWith({ name: 'description', content: description });
        expect(metaServiceSpy.updateTag).toHaveBeenCalledWith({ property: 'og:title', content: `${title} - Quantified Self` });
        expect(metaServiceSpy.updateTag).toHaveBeenCalledWith({ name: 'twitter:title', content: `${title} - Quantified Self` });
        expect(metaServiceSpy.updateTag).toHaveBeenCalledWith({ property: 'og:description', content: description });
        expect(metaServiceSpy.updateTag).toHaveBeenCalledWith({ name: 'twitter:description', content: description });
    });

    it('uses My Tracks public search metadata and clears its schema for the signed-in workspace', () => {
        const data = PUBLIC_SEO_ROUTE_DATA.activityMap;
        const schemaElement = { textContent: '' };
        mockDocument.querySelector.mockImplementation((selector: string) =>
            selector === 'script[type="application/ld+json"]' ? schemaElement : null);
        mockActivatedRoute.data = of(data);
        mockRouter.url = '/features/activity-map';
        service.init();
        routerEventsSubject.next(new NavigationEnd(1, mockRouter.url, mockRouter.url));
        expect(titleServiceSpy.setTitle).toHaveBeenCalledWith('GPS Activity Map & Trip Detection - Quantified Self');

        for (const name of ['description', 'twitter:description']) {
            expect(metaServiceSpy.updateTag).toHaveBeenCalledWith({ name, content: data.description });
        }

        expect(metaServiceSpy.updateTag).toHaveBeenCalledWith({ property: 'og:description', content: data.description });
        expect(JSON.parse(schemaElement.textContent)).toEqual(data.jsonLd);

        mockActivatedRoute.data = of({
            title: 'My Tracks',
            description: 'Explore your recorded GPS activities, detected trips and destinations on your activity map.',
            robots: 'noindex, nofollow',
        });
        mockRouter.url = '/mytracks';
        routerEventsSubject.next(new NavigationEnd(2, mockRouter.url, mockRouter.url));
        expect(titleServiceSpy.setTitle).toHaveBeenLastCalledWith('My Tracks - Quantified Self');
        expect(metaServiceSpy.updateTag).toHaveBeenCalledWith({ name: 'robots', content: 'noindex, nofollow' });
        expect(mockDocument.head.removeChild).toHaveBeenCalledWith(schemaElement);
    });

    it('uses a page social image and resets it to the safe default on the next route', () => {
        const trainingImage = 'https://quantified-self.io/assets/images/training-plans-social.png';
        mockActivatedRoute.data = of({
            title: 'Training Plans',
            socialImage: trainingImage,
            socialImageAlt: 'Synthetic training plan calendar',
        });
        mockRouter.url = '/features/training-plans';
        service.init();
        routerEventsSubject.next(new NavigationEnd(1, mockRouter.url, mockRouter.url));

        expect(metaServiceSpy.updateTag).toHaveBeenCalledWith({ property: 'og:image', content: trainingImage });
        expect(metaServiceSpy.updateTag).toHaveBeenCalledWith({ name: 'twitter:image', content: trainingImage });
        expect(metaServiceSpy.updateTag).toHaveBeenCalledWith({ property: 'og:image:alt', content: 'Synthetic training plan calendar' });

        metaServiceSpy.updateTag.mockClear();
        mockActivatedRoute.data = of({ title: 'Other' });
        mockRouter.url = '/other';
        routerEventsSubject.next(new NavigationEnd(2, mockRouter.url, mockRouter.url));

        expect(metaServiceSpy.updateTag).toHaveBeenCalledWith({ property: 'og:image', content: DEFAULT_SOCIAL_IMAGE_URL });
        expect(metaServiceSpy.updateTag).toHaveBeenCalledWith({ name: 'twitter:image', content: DEFAULT_SOCIAL_IMAGE_URL });
        expect(metaServiceSpy.updateTag).toHaveBeenCalledWith({ name: 'twitter:image:alt', content: DEFAULT_SOCIAL_IMAGE_ALT });
    });

    it('rejects unsafe social image schemes', () => {
        mockActivatedRoute.data = of({ title: 'Unsafe', socialImage: 'javascript:alert(1)' });
        service.init();
        routerEventsSubject.next(new NavigationEnd(1, '/unsafe', '/unsafe'));

        expect(metaServiceSpy.updateTag).toHaveBeenCalledWith({ property: 'og:image', content: DEFAULT_SOCIAL_IMAGE_URL });

        metaServiceSpy.updateTag.mockClear();
        mockActivatedRoute.data = of({ title: 'Insecure', socialImage: 'http://example.com/social.png' });
        routerEventsSubject.next(new NavigationEnd(2, '/insecure', '/insecure'));

        expect(metaServiceSpy.updateTag).toHaveBeenCalledWith({ property: 'og:image', content: DEFAULT_SOCIAL_IMAGE_URL });
    });

    it('should inject JSON-LD on home page', () => {
        mockRouter.url = '/';
        mockRouter.parseUrl = vi.fn().mockReturnValue({
            queryParams: {},
            fragment: null,
            toString: () => '/'
        });
        mockActivatedRoute.data = of({ title: HOME_SEO_TITLE, description: HOME_SEO_JSON_LD.description });

        // Mock querySelector to return null so it creates new script
        mockDocument.querySelector = vi.fn().mockReturnValue(null);

        const mockScript = {
            setAttribute: vi.fn(),
            textContent: ''
        };

        mockDocument.createElement = vi.fn().mockReturnValue(mockScript);
        mockDocument.head.appendChild = vi.fn();

        service.init();
        routerEventsSubject.next(new NavigationEnd(1, '/', '/'));

        expect(mockDocument.createElement).toHaveBeenCalledWith('script');
        expect(mockScript.setAttribute).toHaveBeenCalledWith('type', 'application/ld+json');
        expect(mockDocument.head.appendChild).toHaveBeenCalledWith(mockScript);
        expect(mockScript.textContent).toContain('"@type":"SoftwareApplication"');
        expect(JSON.parse(mockScript.textContent)).toEqual(HOME_SEO_JSON_LD);
        expect(titleServiceSpy.setTitle).toHaveBeenCalledWith(HOME_SEO_TITLE);
        expect(metaServiceSpy.updateTag).toHaveBeenCalledWith({ property: 'og:title', content: HOME_SEO_TITLE });
        expect(metaServiceSpy.updateTag).toHaveBeenCalledWith({ name: 'twitter:title', content: HOME_SEO_TITLE });
        expect(mockScript.textContent).toContain('control what AI tools can read via MCP');
        expect(mockScript.textContent).not.toMatch(/\bprivate\b/i);
        expect(mockScript.textContent).toContain('Week, Month, and Year activity calendar with duration-scaled activity groups');
        expect(mockScript.textContent).toContain('Curated training analysis for readiness, load, intensity, durability, sleep context, and best builds');
        expect(mockScript.textContent).toContain('Training plans with named date phases and standalone structured workouts for endurance and strength');
        expect(mockScript.textContent).toContain('AI workout generation using selected recovery, training and Timeline context');
        expect(mockScript.textContent).toContain('Opt-in daily workout or rest suggestions included with Pro');
        expect(mockScript.textContent).toContain('Garmin to Suunto activity sync');
        expect(mockScript.textContent).toContain('COROS to Suunto activity sync');
        expect(mockScript.textContent).toContain('Wahoo to Suunto activity sync');
        expect(mockScript.textContent).toContain('Activity and route delivery to Wahoo');
        expect(mockScript.textContent).toContain('Permission-scoped MCP access for compatible clients');
        expect(mockScript.textContent).toContain('Sync past activities to Suunto by date');
    });

    it('should remove JSON-LD on non-home page', () => {
        mockRouter.url = '/other';
        mockRouter.parseUrl = vi.fn().mockReturnValue({
            queryParams: {},
            fragment: null,
            toString: () => '/other'
        });
        mockActivatedRoute.data = of({ title: 'Other' });

        const mockScript = {};

        // Smarter mock to handle multiple selectors
        mockDocument.querySelector = vi.fn().mockImplementation((selector) => {
            if (selector === 'script[type="application/ld+json"]') {
                return mockScript;
            }

            if (selector === 'link[rel="canonical"]') {
                // Return a mock link with setAttribute
                return { setAttribute: vi.fn() };
            }

            return null;
        });

        mockDocument.head.removeChild = vi.fn();

        service.init();
        routerEventsSubject.next(new NavigationEnd(1, '/other', '/other'));

        expect(mockDocument.head.removeChild).toHaveBeenCalledWith(mockScript);
    });

    it('should set canonical url without query params', () => {
        mockActivatedRoute.data = of({ title: 'Canonical Test' });

        // Simulate a URL with query params
        mockRouter.url = '/products?foo=bar&utm_source=test';

        // Mock the parseUrl behavior to return a tree that can be stripped
        const mockUrlTree = {
            queryParams: { foo: 'bar' },
            fragment: null,
            toString: vi.fn().mockReturnValue('/products') // After stripping
        };

        mockRouter.parseUrl = vi.fn().mockReturnValue(mockUrlTree);

        // Mock document.querySelector for existing canonical
        mockDocument.querySelector = vi.fn().mockReturnValue(null);

        const mockLink = { setAttribute: vi.fn() };
        mockDocument.createElement = vi.fn().mockReturnValue(mockLink);
        mockDocument.head.appendChild = vi.fn();

        service.init();
        routerEventsSubject.next(new NavigationEnd(1, '/products?foo=bar', '/products?foo=bar'));

        // Verify query params were cleared on the tree
        expect(mockUrlTree.queryParams).toEqual({});

        // Verify canonical link creation
        expect(mockDocument.createElement).toHaveBeenCalledWith('link');
        expect(mockLink.setAttribute).toHaveBeenCalledWith('rel', 'canonical');
        expect(mockLink.setAttribute).toHaveBeenCalledWith('href', 'https://quantified-self.io/products');

        // Verify og:url
        expect(metaServiceSpy.updateTag).toHaveBeenCalledWith({
            property: 'og:url',
            content: 'https://quantified-self.io/products'
        });
    });

    it('should update existing canonical tag', () => {
        mockActivatedRoute.data = of({ title: 'Update Test' });

        mockRouter.url = '/updated';
        mockRouter.parseUrl = vi.fn().mockReturnValue({
            queryParams: {},
            fragment: null,
            toString: () => '/updated'
        });

        const mockLink = { setAttribute: vi.fn() };
        mockDocument.querySelector = vi.fn().mockReturnValue(mockLink);

        service.init();
        routerEventsSubject.next(new NavigationEnd(1, '/updated', '/updated'));

        expect(mockDocument.createElement).not.toHaveBeenCalled();
        expect(mockLink.setAttribute).toHaveBeenCalledWith('href', 'https://quantified-self.io/updated');
    });

    it('should canonicalize non-root paths without a trailing slash', () => {
        mockActivatedRoute.data = of({ title: 'Slash Test' });

        mockRouter.url = '/features/ai-insights/?utm_source=test';
        mockRouter.parseUrl = vi.fn().mockReturnValue({
            queryParams: { utm_source: 'test' },
            fragment: null,
            toString: () => '/features/ai-insights/'
        });

        const mockLink = { setAttribute: vi.fn() };
        mockDocument.querySelector = vi.fn().mockReturnValue(mockLink);

        service.init();
        routerEventsSubject.next(new NavigationEnd(1, '/features/ai-insights/', '/features/ai-insights/'));

        expect(mockLink.setAttribute).toHaveBeenCalledWith('href', 'https://quantified-self.io/features/ai-insights');
        expect(metaServiceSpy.updateTag).toHaveBeenCalledWith({
            property: 'og:url',
            content: 'https://quantified-self.io/features/ai-insights'
        });
    });

    it('should write canonical, og:url, and JSON-LD during server rendering', () => {
        TestBed.resetTestingModule();

        const canonicalOrigin = 'https://quantified-self.io';
        routerEventsSubject = new Subject<any>();
        mockRouter = {
            events: routerEventsSubject.asObservable(),
            url: '/integrations/garmin?utm_source=test',
            parseUrl: vi.fn().mockImplementation(() => ({
                queryParams: { utm_source: 'test' },
                fragment: 'details',
                toString: () => '/integrations/garmin'
            }))
        };
        mockActivatedRoute = {
            firstChild: null,
            outlet: 'primary',
            data: of({
                title: 'Private Garmin Training Dashboard',
                description: 'Use Quantified Self as a private training dashboard for Garmin data.',
                jsonLd: {
                    '@context': 'https://schema.org',
                    '@type': 'WebPage',
                    name: 'Private Garmin Training Dashboard',
                }
            })
        };

        const mockLink = { setAttribute: vi.fn() };

        const mockScript = {
            setAttribute: vi.fn(),
            textContent: ''
        };

        mockDocument = {
            createElement: vi.fn().mockImplementation((tagName: string) => tagName === 'link' ? mockLink : mockScript),
            head: {
                appendChild: vi.fn(),
                removeChild: vi.fn()
            },
            querySelector: vi.fn().mockReturnValue(null),
            location: {
                href: 'https://prerender-worker.local/integrations/garmin?utm_source=test',
                origin: 'https://prerender-worker.local'
            }
        };
        titleServiceSpy = { setTitle: vi.fn() };
        metaServiceSpy = {
            updateTag: vi.fn(),
            removeTag: vi.fn(),
        };

        TestBed.configureTestingModule({
            providers: [
                SeoService,
                { provide: Title, useValue: titleServiceSpy },
                { provide: Meta, useValue: metaServiceSpy },
                { provide: Router, useValue: mockRouter },
                { provide: ActivatedRoute, useValue: mockActivatedRoute },
                { provide: DOCUMENT, useValue: mockDocument },
                { provide: PLATFORM_ID, useValue: 'server' }
            ]
        });

        service = TestBed.inject(SeoService);
        service.init();
        routerEventsSubject.next(new NavigationEnd(1, '/integrations/garmin', '/integrations/garmin'));

        expect(mockDocument.createElement).toHaveBeenCalledWith('link');
        expect(mockLink.setAttribute).toHaveBeenCalledWith('rel', 'canonical');
        expect(mockLink.setAttribute).toHaveBeenCalledWith('href', `${canonicalOrigin}/integrations/garmin`);
        expect(metaServiceSpy.updateTag).toHaveBeenCalledWith({
            property: 'og:url',
            content: `${canonicalOrigin}/integrations/garmin`
        });
        expect(metaServiceSpy.updateTag).not.toHaveBeenCalledWith({
            property: 'og:url',
            content: 'https://prerender-worker.local/integrations/garmin'
        });
        expect(mockDocument.createElement).toHaveBeenCalledWith('script');
        expect(mockScript.setAttribute).toHaveBeenCalledWith('type', 'application/ld+json');
        expect(mockScript.textContent).toContain('"@type":"WebPage"');
        expect(mockScript.textContent).toContain('Private Garmin Training Dashboard');
    });

    it('should set route-specific robots metadata and clear it when omitted', () => {
        mockRouter.url = '/missing-page';
        mockRouter.parseUrl = vi.fn().mockReturnValue({
            queryParams: {},
            fragment: null,
            toString: () => '/missing-page'
        });
        mockActivatedRoute.data = of({
            title: 'Page Not Found',
            robots: 'noindex, follow'
        });

        service.init();
        routerEventsSubject.next(new NavigationEnd(1, '/missing-page', '/missing-page'));

        expect(metaServiceSpy.updateTag).toHaveBeenCalledWith({
            name: 'robots',
            content: 'noindex, follow'
        });

        mockActivatedRoute.data = of({ title: 'Home' });
        mockRouter.url = '/';
        mockRouter.parseUrl = vi.fn().mockReturnValue({
            queryParams: {},
            fragment: null,
            toString: () => '/'
        });

        routerEventsSubject.next(new NavigationEnd(2, '/', '/'));

        expect(metaServiceSpy.removeTag).toHaveBeenCalledWith("name='robots'");
    });

    it('should inject custom JSON-LD from route data', () => {
        const customJsonLd = {
            "@context": "https://schema.org",
            "@type": "ItemList",
            "name": "Custom List"
        };

        mockRouter.url = '/releases';
        mockRouter.parseUrl = vi.fn().mockReturnValue({
            queryParams: {},
            fragment: null,
            toString: () => '/releases'
        });
        mockActivatedRoute.data = of({
            title: 'Releases',
            jsonLd: customJsonLd
        });

        // Mock querySelector to return null so it creates new script
        mockDocument.querySelector = vi.fn().mockReturnValue(null);

        const mockScript = {
            setAttribute: vi.fn(),
            textContent: ''
        };

        mockDocument.createElement = vi.fn().mockReturnValue(mockScript);
        mockDocument.head.appendChild = vi.fn();

        service.init();
        routerEventsSubject.next(new NavigationEnd(1, '/releases', '/releases'));

        expect(mockDocument.createElement).toHaveBeenCalledWith('script');
        expect(mockScript.setAttribute).toHaveBeenCalledWith('type', 'application/ld+json');
        expect(mockDocument.head.appendChild).toHaveBeenCalledWith(mockScript);
        expect(mockScript.textContent).toBe(JSON.stringify(customJsonLd));
    });

    it('should not register duplicate router subscriptions when init is called multiple times', () => {
        mockActivatedRoute.data = of({ title: 'Deduped' });
        mockRouter.url = '/deduped';
        mockRouter.parseUrl = vi.fn().mockReturnValue({
            queryParams: {},
            fragment: null,
            toString: () => '/deduped'
        });

        service.init();
        service.init();
        routerEventsSubject.next(new NavigationEnd(1, '/deduped', '/deduped'));

        expect(titleServiceSpy.setTitle).toHaveBeenCalledTimes(1);
        expect(titleServiceSpy.setTitle).toHaveBeenCalledWith('Deduped - Quantified Self');
    });
});
