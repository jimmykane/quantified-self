import { Injectable, Inject, OnDestroy, PLATFORM_ID } from '@angular/core';
import { Title, Meta } from '@angular/platform-browser';
import { Router, NavigationEnd, ActivatedRoute } from '@angular/router';
import { filter, map, switchMap } from 'rxjs/operators';
import { DOCUMENT, isPlatformBrowser } from '@angular/common';
import { Subscription } from 'rxjs';
import { environment } from '../../environments/environment';
import { HOME_SEO_JSON_LD, HOME_SEO_TITLE } from '../shared/home-seo';

const PRODUCTION_CANONICAL_ORIGIN = 'https://quantified-self.io';
export const DEFAULT_SOCIAL_IMAGE_URL = `${PRODUCTION_CANONICAL_ORIGIN}/assets/images/og-image-v4.jpg`;
export const DEFAULT_SOCIAL_IMAGE_ALT = 'Quantified Self training charts and activity analysis';

interface RouteJsonLd {
    '@context': string;
    '@type': string;
}


@Injectable({
    providedIn: 'root'
})
export class SeoService implements OnDestroy {
    private routerEventsSubscription?: Subscription;
    private readonly routeJsonLd = new WeakMap<ActivatedRoute, RouteJsonLd>();

    constructor(
        private titleService: Title,
        private metaService: Meta,
        private router: Router,
        private activatedRoute: ActivatedRoute,
        @Inject(DOCUMENT) private doc: Document,
        @Inject(PLATFORM_ID) private platformId: object
    ) { }

    public init() {
        if (this.routerEventsSubscription && !this.routerEventsSubscription.closed) {
            return;
        }

        this.routerEventsSubscription = this.router.events.pipe(
            filter(event => event instanceof NavigationEnd),
            map(() => this.currentRoute()),
            filter(route => route.outlet === 'primary'),
            switchMap(route => route.data.pipe(map(data => ({ route, data }))))
        ).subscribe(({ route, data }) => {
            this.updateTitle(data['title']);
            this.updateMetaTags(data);
            this.updateCanonicalTag();
            this.updateJsonLd(data, route);
        });
    }

    /** Updates structured data when a rendered route's live content changes. */
    public updateRouteJsonLd(route: ActivatedRoute, data: RouteJsonLd): void {
        this.routeJsonLd.set(route, data);

        if (this.currentRoute() === route) this.setJsonLd(data);
    }

    private currentRoute(): ActivatedRoute {
        let route = this.activatedRoute;

        while (route.firstChild) {
            route = route.firstChild;
        }

        return route;
    }

    ngOnDestroy(): void {
        this.routerEventsSubscription?.unsubscribe();
    }

    private updateTitle(title: string) {
        if (title) {
            const fullTitle = title === HOME_SEO_TITLE ? title : `${title} - Quantified Self`;
            this.titleService.setTitle(fullTitle);
            this.metaService.updateTag({ property: 'og:title', content: fullTitle });
            this.metaService.updateTag({ name: 'twitter:title', content: fullTitle });
        } else {
            this.titleService.setTitle('Quantified Self');
        }
    }

    private updateMetaTags(data: any) {
        // Description
        if (data['description']) {
            this.metaService.updateTag({ name: 'description', content: data['description'] });
            this.metaService.updateTag({ property: 'og:description', content: data['description'] });
            this.metaService.updateTag({ name: 'twitter:description', content: data['description'] });
        }

        this.updateRobotsTag(data['robots']);
        this.updateSocialImageTags(data['socialImage'], data['socialImageAlt']);

        // URL
        this.updateOgUrl();
    }

    private updateSocialImageTags(image: unknown, imageAlt: unknown) {
        const resolvedImage = this.resolveSocialImage(image);

        const resolvedAlt = typeof imageAlt === 'string' && imageAlt.trim()
            ? imageAlt.trim()
            : DEFAULT_SOCIAL_IMAGE_ALT;

        this.metaService.updateTag({ property: 'og:type', content: 'website' });
        this.metaService.updateTag({ property: 'og:image', content: resolvedImage });
        this.metaService.updateTag({ property: 'og:image:alt', content: resolvedAlt });
        this.metaService.updateTag({ name: 'twitter:card', content: 'summary_large_image' });
        this.metaService.updateTag({ name: 'twitter:image', content: resolvedImage });
        this.metaService.updateTag({ name: 'twitter:image:alt', content: resolvedAlt });
    }

    private resolveSocialImage(image: unknown): string {
        if (typeof image !== 'string' || !image.trim()) {
            return DEFAULT_SOCIAL_IMAGE_URL;
        }

        try {
            const parsed = new URL(image.trim(), PRODUCTION_CANONICAL_ORIGIN);

            return parsed.protocol === 'https:'
                ? parsed.toString()
                : DEFAULT_SOCIAL_IMAGE_URL;
        } catch {
            return DEFAULT_SOCIAL_IMAGE_URL;
        }
    }

    private updateRobotsTag(robots: unknown) {
        if (typeof robots === 'string' && robots.trim()) {
            this.metaService.updateTag({ name: 'robots', content: robots });

            return;
        }

        this.metaService.removeTag("name='robots'");
    }

    private updateOgUrl() {
        // Use the clean canonical URL for og:url as well to prevent duplicate content issues.
        const url = this.createCanonicalUrl();
        this.metaService.updateTag({ property: 'og:url', content: url });
    }

    private updateCanonicalTag() {
        if (!this.doc?.head) {
            return;
        }

        const url = this.createCanonicalUrl();
        let link: HTMLLinkElement | null = this.doc.querySelector('link[rel="canonical"]');

        if (!link) {
            link = this.doc.createElement('link');
            link.setAttribute('rel', 'canonical');
            this.doc.head.appendChild(link);
        }

        link.setAttribute('href', url);
    }

    private createCanonicalUrl(): string {
        // Get the current URL from the router, which by default generally doesn't include 
        // query params unless we are manually accessing router.url.
        // However, router.url DOES include query params.
        // We want to trip them.

        const urlTree = this.router.parseUrl(this.router.url);
        // Clear query params
        urlTree.queryParams = {};
        urlTree.fragment = null; // Clear fragment

        // Serialize back to string
        const cleanPath = this.normalizeCanonicalPath(urlTree.toString());

        const origin = isPlatformBrowser(this.platformId)
            ? this.doc.location?.origin ?? this.getConfiguredCanonicalOrigin()
            : this.getConfiguredCanonicalOrigin();

        return `${origin}${cleanPath}`;
    }

    private normalizeCanonicalPath(path: string): string {
        const normalized = path.startsWith('/') ? path : `/${path}`;
        const pathWithoutTrailingSlash = normalized === '/' ? normalized : normalized.replace(/\/+$/, '');

        return pathWithoutTrailingSlash || '/';
    }

    private getConfiguredCanonicalOrigin(): string {
        try {
            const configuredOrigin = new URL(environment.appUrl).origin;

            return this.isLocalCanonicalOrigin(configuredOrigin)
                ? PRODUCTION_CANONICAL_ORIGIN
                : configuredOrigin;
        } catch {
            return PRODUCTION_CANONICAL_ORIGIN;
        }
    }

    private isLocalCanonicalOrigin(origin: string): boolean {
        try {
            const hostname = new URL(origin).hostname;

            return hostname === 'localhost' ||
                hostname === '127.0.0.1' ||
                hostname === '[::1]' ||
                hostname === '::1';
        } catch {
            return true;
        }
    }

    private updateJsonLd(data: any, route: ActivatedRoute) {
        const jsonLd = this.routeJsonLd.get(route) ?? data['jsonLd'];

        if (jsonLd) {
            this.setJsonLd(jsonLd);

            return;
        }

        if (this.router.url === '/') {
            this.setJsonLd(HOME_SEO_JSON_LD);
        } else {
            this.removeJsonLd();
        }
    }

    private setJsonLd(data: any) {
        if (!this.doc?.head) {
            return;
        }

        let script = this.doc.querySelector('script[type="application/ld+json"]');

        if (!script) {
            script = this.doc.createElement('script');
            script.setAttribute('type', 'application/ld+json');
            this.doc.head.appendChild(script);
        }

        script.textContent = JSON.stringify(data);
    }

    private removeJsonLd() {
        if (!this.doc?.head) {
            return;
        }

        const script = this.doc.querySelector('script[type="application/ld+json"]');

        if (script) {
            this.doc.head.removeChild(script);
        }
    }
}
