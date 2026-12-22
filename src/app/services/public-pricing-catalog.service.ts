import { HttpClient } from '@angular/common/http';
import { Injectable, TransferState, afterNextRender, inject, signal } from '@angular/core';
import { Firestore } from 'app/firebase/firestore';
import { EMPTY, Observable, ReplaySubject, catchError, concat, defaultIfEmpty, defer, from, map, of, shareReplay, switchMap, take, tap, timeout } from 'rxjs';
import type { StripeProduct } from './app.payment.service';
import { getPublicPricingProductsFromFirestore } from './public-pricing-catalog.store';
import { transformProductsForPricing, withoutIntroductoryTrialOffers } from './pricing-product-catalog';
import { parsePublicPricingSnapshot, PUBLIC_PRICING_SNAPSHOT_URL, PUBLIC_PRICING_TRANSFER_STATE_KEY } from './public-pricing-snapshot';
import { LoggerService } from './logger.service';

/**
 * Public pricing and SEO share a deployment-time catalog for the first render
 * and refresh current offers through the protected Firestore catalog.
 */
@Injectable({ providedIn: 'root' })
export class PublicPricingCatalogService {
  private readonly firestore = inject(Firestore);
  private readonly http = inject(HttpClient);
  private readonly logger = inject(LoggerService);
  private readonly transferState = inject(TransferState, { optional: true });
  private readonly browserReady = new ReplaySubject<void>(1);
  private readonly publishedPrices = signal(false);
  private lastPublishedProducts: StripeProduct[] | null = null;
  private refreshFailed = false;
  readonly usingPublishedPrices = this.publishedPrices.asReadonly();

  constructor() { afterNextRender(() => this.browserReady.next()); }

  private products$ = this.createProductsStream();

  private createProductsStream(): Observable<StripeProduct[]> {
    return defer(() => {
      const transferredProducts = this.transferState?.get(PUBLIC_PRICING_TRANSFER_STATE_KEY, null) ?? null;
      this.transferState?.remove(PUBLIC_PRICING_TRANSFER_STATE_KEY);

      const cachedProducts = transferredProducts ?? this.lastPublishedProducts;

      const initial$ = cachedProducts !== null
        ? of(withoutIntroductoryTrialOffers(cachedProducts))
        : this.http.get<unknown>(PUBLIC_PRICING_SNAPSHOT_URL).pipe(
          timeout({ first: 2_000 }),
          map(value => withoutIntroductoryTrialOffers(transformProductsForPricing(parsePublicPricingSnapshot(value).products))),
          catchError(() => of(null)),
        );

      const live$ = defer(() => from(getPublicPricingProductsFromFirestore(this.firestore))).pipe(
        timeout({ first: 7_000 }),
        tap(() => this.publishedPrices.set(false)),
        catchError(error => {
          this.refreshFailed = true;
          this.logger.warn('[PublicPricingCatalogService] Could not refresh public prices.', error);

          return EMPTY;
        }),
      );

      return initial$.pipe(switchMap(products => {
        if (products === null) return live$.pipe(defaultIfEmpty([]));

        this.lastPublishedProducts = products;
        this.publishedPrices.set(true);

        // A direct prerender must hydrate before live terms can change its markup.
        const refresh$ = transferredProducts !== null
          ? this.browserReady.pipe(take(1), switchMap(() => live$))
          : live$;

        return concat(of(products), refresh$);
      }));
    }).pipe(shareReplay({ bufferSize: 1, refCount: false }));
  }

  getProducts(retryFailedRefresh = false): Observable<StripeProduct[]> {
    if (retryFailedRefresh && this.refreshFailed) {
      this.refreshFailed = false;
      this.products$ = this.createProductsStream();
    }

    return this.products$;
  }
}
