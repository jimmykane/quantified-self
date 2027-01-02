import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  ACTIVITY_MAP_PRERENDER_METADATA,
  COROS_INTEGRATION_PRERENDER_METADATA,
  GARMIN_CHATGPT_PRERENDER_METADATA,
  HOME_PRERENDER_METADATA,
  PRESS_PRERENDER_METADATA,
  PRICING_PRERENDER_METADATA,
  RELEASES_PRERENDER_METADATA,
  GUIDE_PRERENDER_METADATA,
  TOOLS_COMPARE_PRERENDER_METADATA,
  TRAINING_PLANS_PRERENDER_METADATA,
} from '../../../tools/public-prerender-metadata.mjs';
import { TRAINING_PLANS_SEO_CONTENT } from '../components/public-seo/training-plans-page.content';
import { PUBLIC_SEO_PAGES } from '../components/public-seo/public-seo-pages.content';
import { PROVIDER_INTEGRATION_PAGES, PROVIDER_INTEGRATION_ROUTE_DATA } from '../components/integrations/integration-pages.content';
import { HOME_SEO_TITLE, HOME_SEO_DESCRIPTION } from './home-seo';

describe('public prerender metadata', () => {
  it('uses the complete home title and description before Angular starts', () => {
    const shell = readFileSync(new URL('../../index.html', import.meta.url), 'utf8').replaceAll('&amp;', '&').replace(/\s+/g, ' ');
    expect(HOME_PRERENDER_METADATA).toMatchObject({ title: HOME_SEO_TITLE, description: HOME_SEO_DESCRIPTION });
    expect(shell).toContain('<title>' + HOME_SEO_TITLE + '</title>');

    for (const prefix of ['property="og:', 'name="twitter:']) {
      expect(shell).toContain(prefix + 'title" content="' + HOME_SEO_TITLE + '"');
      expect(shell).toContain(prefix + 'description" content="' + HOME_SEO_DESCRIPTION + '"');
    }

    expect(shell).toContain('name="description" content="' + HOME_SEO_DESCRIPTION + '"');
  });

  it.each(['title', 'description', 'h1'] as const)('keeps the Garmin and ChatGPT guide %s in sync', key => {
    expect(GARMIN_CHATGPT_PRERENDER_METADATA[key]).toBe(PUBLIC_SEO_PAGES.garminChatgpt[key]);
  });

  it.each(Object.entries(GUIDE_PRERENDER_METADATA))('keeps %s in sync with its rendered guide', (route, metadata) => {
    const page = Object.values(PUBLIC_SEO_PAGES).find(candidate => '/' + candidate.path === route);
    expect(page).toMatchObject(metadata);
    expect(page?.howToSteps?.length).toBeGreaterThan(0);
  });

  it('keeps COROS integration metadata aligned with the build verifier', () => {
    const { title, description, h1 } = COROS_INTEGRATION_PRERENDER_METADATA;
    expect(PROVIDER_INTEGRATION_ROUTE_DATA.coros).toMatchObject({ title, description });
    expect(PROVIDER_INTEGRATION_PAGES.coros.h1).toBe(h1);
  });

  it('keeps the pricing build verifier aligned with its route and page heading', () => {
    const source = readFileSync(new URL('../app.routing.module.ts', import.meta.url), 'utf8');
    const route = source.split("path: 'pricing',")[1]?.split("path: 'subscriptions',")[0];
    const page = readFileSync(new URL('../components/public-pricing/public-pricing.component.html', import.meta.url), 'utf8');
    expect(route).toContain(`title: '${PRICING_PRERENDER_METADATA.title}'`);
    expect(route).toContain(`description: '${PRICING_PRERENDER_METADATA.description}'`);
    expect(page.match(/<h1[^>]*>([^<]*)<\/h1>/)?.[1].replace(/&amp;/g, '&')).toBe(PRICING_PRERENDER_METADATA.h1);
  });

  it('keeps the press build verifier aligned with its route and page heading', () => {
    const source = readFileSync(new URL('../app.routing.module.ts', import.meta.url), 'utf8');
    const route = source.split("path: 'press',")[1]?.split("path: 'tools',")[0];
    const page = readFileSync(new URL('../components/press/press-page.component.html', import.meta.url), 'utf8');
    expect(route).toContain(`title: '${PRESS_PRERENDER_METADATA.title}'`);
    expect(route).toContain(`description: '${PRESS_PRERENDER_METADATA.description}'`);
    const heading = page.match(/<h1[^>]*>([^<]*)<span[^>]*>([^<]*)<\/span><\/h1>/);
    expect(heading?.slice(1).join('')).toBe(PRESS_PRERENDER_METADATA.h1);
  });

  it.each(['title', 'description', 'h1', 'accessNote', 'freeOfferDescription'] as const)(
    'keeps the My Tracks build verifier %s aligned with public route content', key => {
      expect(ACTIVITY_MAP_PRERENDER_METADATA[key]).toBe(PUBLIC_SEO_PAGES.activityMap[key]);
    },
  );

  it('keeps the release notes build verifier aligned with its route and page heading', () => {
    const source = readFileSync(new URL('../app.routing.module.ts', import.meta.url), 'utf8');
    const route = source.split("path: 'releases',")[1]?.split("path: 'payment/cancel',")[0];
    const page = readFileSync(new URL('../components/whats-new/whats-new-page.component.html', import.meta.url), 'utf8');
    expect(route).toContain(`title: '${RELEASES_PRERENDER_METADATA.title}'`);
    expect(route).toContain(`description: '${RELEASES_PRERENDER_METADATA.description}'`);
    const header = page.match(/<app-page-header\b[^>]*>/)?.[0];

    expect(header).toContain(`title="${RELEASES_PRERENDER_METADATA.h1}"`);
    expect(header).toContain('titleId="releases-title"');
    expect(header).not.toContain('headingLevel'); // Shared route headers default to h1.
  });

  it('keeps the comparison build verifier aligned with route metadata and guest copy', () => {
    const routeSource = readFileSync(new URL('../app.routing.module.ts', import.meta.url), 'utf8');
    const compareRoute = routeSource.split("path: 'tools/compare',")[1]?.split("path: 'tools/compare/saved',")[0];

    const template = readFileSync(
      new URL('../components/tools/tools-compare-page.component.html', import.meta.url),
      'utf8',
    );

    expect(compareRoute).toContain(`title: '${TOOLS_COMPARE_PRERENDER_METADATA.title}'`);
    expect(compareRoute).toContain(`description: '${TOOLS_COMPARE_PRERENDER_METADATA.description}'`);
    expect(template.match(/<h1[^>]*id="tools-compare-title"[^>]*>([^<]*)<\/h1>/)?.[1])
      .toBe(TOOLS_COMPARE_PRERENDER_METADATA.h1);

    for (const copy of TOOLS_COMPARE_PRERENDER_METADATA.visibleCopy) {
      expect(template.replace(/\s+/g, ' ')).toContain(copy);
    }
  });

  it.each(['title', 'description', 'h1'] as const)(
    'keeps the build verifier %s aligned with the Training Plans route content',
    key => {
      expect(TRAINING_PLANS_PRERENDER_METADATA[key]).toBe(TRAINING_PLANS_SEO_CONTENT[key]);
    },
  );
});
