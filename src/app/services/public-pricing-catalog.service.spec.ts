import { HttpClient } from '@angular/common/http';
import { TransferState } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Firestore } from 'app/firebase/firestore';
import { firstValueFrom, lastValueFrom, of, skip, throwError, toArray } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type StripeProduct } from './app.payment.service';
import { PublicPricingCatalogService } from './public-pricing-catalog.service';
import { LoggerService } from './logger.service';
import { PUBLIC_PRICING_SNAPSHOT_URL, PUBLIC_PRICING_TRANSFER_STATE_KEY } from './public-pricing-snapshot';


const { renderCallbacks, loadCatalog } = vi.hoisted(() => ({ renderCallbacks: [] as Array<() => void>, loadCatalog: vi.fn() }));

vi.mock('@angular/core', async original => ({ ...await original<typeof import('@angular/core')>(),
  afterNextRender: (callback: () => void) => { renderCallbacks.push(callback); return { destroy() {} }; },
}));

vi.mock('./public-pricing-catalog.store', () => ({ getPublicPricingProductsFromFirestore: loadCatalog }));

const TRANSFERRED_PRODUCTS: StripeProduct[] = [{
  id: 'membership_basic',
  active: true,
  name: 'Basic',
  description: 'Basic',
  role: 'basic',
  images: [],
  metadata: { role: 'basic' },
  prices: [],
}];

const PUBLISHED_PRODUCTS: StripeProduct[] = [{
  ...TRANSFERRED_PRODUCTS[0], id: 'pro', name: 'Pro', role: 'pro', metadata: { role: 'pro' },
  prices: [{
    id: 'monthly', active: true, currency: 'eur', unit_amount: 500, description: null, type: 'recurring',
    interval: 'month', interval_count: 1, trial_period_days: 30, metadata: { trial_days: '30' },
  }],
}];

const publicSnapshot = { version: 1, generatedAt: '2026-12-19T00:00:00.000Z', products: PUBLISHED_PRODUCTS };

describe('PublicPricingCatalogService', () => {
  const getSnapshot = vi.fn();
  const logger = { warn: vi.fn() };

  beforeEach(() => {
    renderCallbacks.length = 0;
    loadCatalog.mockReset().mockResolvedValue(TRANSFERRED_PRODUCTS);
    getSnapshot.mockReset().mockReturnValue(throwError(() => new Error('Missing local snapshot')));
    logger.warn.mockClear();
  });

  function configure(products: StripeProduct[] | null) {
    TestBed.configureTestingModule({
      providers: [
        PublicPricingCatalogService,
        { provide: Firestore, useValue: {} },
        { provide: HttpClient, useValue: { get: getSnapshot } },
        { provide: LoggerService, useValue: logger },
        { provide: TransferState, useValue: { get: () => products, remove: vi.fn() } },
      ],
    });

    return TestBed.inject(PublicPricingCatalogService);
  }

  afterEach(() => TestBed.resetTestingModule());

  it('shares the hydration catalog until the first browser render', async () => {
    const transferState = {
      get: vi.fn().mockReturnValue(TRANSFERRED_PRODUCTS),
      remove: vi.fn(),
    };

    TestBed.configureTestingModule({
      providers: [
        PublicPricingCatalogService,
        { provide: Firestore, useValue: {} },
        { provide: HttpClient, useValue: { get: getSnapshot } },
        { provide: LoggerService, useValue: logger },
        { provide: TransferState, useValue: transferState },
      ],
    });
    const service = TestBed.inject(PublicPricingCatalogService);

    await expect(firstValueFrom(service.getProducts())).resolves.toEqual(TRANSFERRED_PRODUCTS);
    await expect(firstValueFrom(service.getProducts())).resolves.toEqual(TRANSFERRED_PRODUCTS);

    expect(transferState.get).toHaveBeenCalledTimes(1);
    expect(transferState.get).toHaveBeenCalledWith(PUBLIC_PRICING_TRANSFER_STATE_KEY, null);
    expect(transferState.remove).toHaveBeenCalledWith(PUBLIC_PRICING_TRANSFER_STATE_KEY);
  });
  it('reads current terms after hydration, without reusing the build-time trial', async () => {
    const products = [{ ...TRANSFERRED_PRODUCTS[0], prices: [{ id: 'price_basic', metadata: { trial_days: '30' }, trial_period_days: 30 }] }] as StripeProduct[];
    const current = [{ ...TRANSFERRED_PRODUCTS[0], prices: [{ id: 'price_basic', metadata: { trial_days: '0' }, trial_period_days: null, trialPolicyRevision: 1 }] }] as StripeProduct[];
    loadCatalog.mockResolvedValue(current);
    const service = configure(products);
    expect((await firstValueFrom(service.getProducts()))[0].prices[0].metadata.trial_days).toBe('0');
    expect(loadCatalog).not.toHaveBeenCalled();
    const refreshed = firstValueFrom(service.getProducts().pipe(skip(1)));
    renderCallbacks.forEach(callback => callback());
    expect(await refreshed).toEqual(current);
    expect(loadCatalog).toHaveBeenCalledOnce();
  });
  it('does not wait for rendering to resolve a client-side route', async () => {
    const service = configure(null);
    expect(await firstValueFrom(service.getProducts())).toEqual(TRANSFERRED_PRODUCTS);
    expect(loadCatalog).toHaveBeenCalledOnce();
    expect(service.usingPublishedPrices()).toBe(false);
  });

  it('resolves SPA navigation from the static snapshot and retains it after a permission denial', async () => {
    getSnapshot.mockReturnValue(of(publicSnapshot));
    loadCatalog.mockRejectedValue(Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' }));
    const service = configure(null);
    const products = await lastValueFrom(service.getProducts());
    expect(products[0].prices[0]).toMatchObject({ trial_period_days: null, metadata: { trial_days: '0' } });
    expect(service.usingPublishedPrices()).toBe(true);
    expect(getSnapshot).toHaveBeenCalledExactlyOnceWith(PUBLIC_PRICING_SNAPSHOT_URL);
    expect(loadCatalog).toHaveBeenCalledOnce();
    expect(logger.warn).toHaveBeenCalledOnce();
    await expect(firstValueFrom(service.getProducts())).resolves.toEqual(products);
  });

  it('retries a failed refresh on the next pricing navigation while retaining the published catalog', async () => {
    getSnapshot.mockReturnValue(of(publicSnapshot));
    loadCatalog.mockRejectedValueOnce(new Error('Missing or insufficient permissions.')).mockResolvedValueOnce(PUBLISHED_PRODUCTS);
    const service = configure(null);
    const published = await lastValueFrom(service.getProducts(true));
    await expect(firstValueFrom(service.getProducts())).resolves.toEqual(published);
    expect(loadCatalog).toHaveBeenCalledOnce();

    const emissions = await lastValueFrom(service.getProducts(true).pipe(toArray()));
    expect(emissions).toEqual([published, PUBLISHED_PRODUCTS]);
    expect(service.usingPublishedPrices()).toBe(false);
    expect(loadCatalog).toHaveBeenCalledTimes(2);
    expect(getSnapshot).toHaveBeenCalledOnce();
  });

  it('retains the hydrated catalog when the protected refresh fails', async () => {
    loadCatalog.mockRejectedValue(new Error('Missing or insufficient permissions.'));
    const service = configure(PUBLISHED_PRODUCTS);
    const result = lastValueFrom(service.getProducts());
    renderCallbacks.forEach(callback => callback());
    expect((await result)[0].prices[0].trial_period_days).toBeNull();
    expect(getSnapshot).not.toHaveBeenCalled();
    expect(service.usingPublishedPrices()).toBe(true);
  });

  it('replaces published prices with current live offers including an empty live catalog', async () => {
    getSnapshot.mockReturnValue(of(publicSnapshot));
    loadCatalog.mockResolvedValue([]);
    const service = configure(null);
    const emissions = await lastValueFrom(service.getProducts().pipe(toArray()));
    expect(emissions).toHaveLength(2);
    expect(emissions[0][0].prices[0].trial_period_days).toBeNull();
    expect(emissions[1]).toEqual([]);
    expect(service.usingPublishedPrices()).toBe(false);
  });

  it('keeps Starter available if neither a valid public snapshot nor live pricing can be read', async () => {
    getSnapshot.mockReturnValue(of({ ...publicSnapshot, products: [] }));
    loadCatalog.mockRejectedValue(new Error('Missing or insufficient permissions.'));
    const service = configure(null);
    await expect(firstValueFrom(service.getProducts())).resolves.toEqual([]);
    expect(service.usingPublishedPrices()).toBe(false);
  });
});
