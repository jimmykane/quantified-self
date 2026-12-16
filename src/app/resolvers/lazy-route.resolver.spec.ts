import { TestBed } from '@angular/core/testing';
import type { ActivatedRouteSnapshot, RouterStateSnapshot } from '@angular/router';
import { firstValueFrom, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { lazyPublicPricingJsonLdResolver } from './lazy-route.resolver';

const { publicPricingJsonLdResolverMock } = vi.hoisted(() => ({
  publicPricingJsonLdResolverMock: vi.fn(),
}));

vi.mock('./public-pricing-json-ld.resolver', () => ({
  publicPricingJsonLdResolver: publicPricingJsonLdResolverMock,
}));

describe('lazyPublicPricingJsonLdResolver', () => {
  it('loads the public pricing resolver only while resolving the pricing route', async () => {
    const resolvedJsonLd = { '@type': 'WebPage', name: 'Quantified Self Membership' };
    publicPricingJsonLdResolverMock.mockReturnValue(of(resolvedJsonLd));
    const route = {} as ActivatedRouteSnapshot;
    const state = { url: '/pricing' } as RouterStateSnapshot;

    expect(publicPricingJsonLdResolverMock).not.toHaveBeenCalled();

    const result = TestBed.runInInjectionContext(() => lazyPublicPricingJsonLdResolver(route, state));
    await expect(firstValueFrom(result as ReturnType<typeof of>)).resolves.toBe(resolvedJsonLd);
    expect(publicPricingJsonLdResolverMock).toHaveBeenCalledWith(route, state);
  });
});
