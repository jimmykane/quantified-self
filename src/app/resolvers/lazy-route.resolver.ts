import { EnvironmentInjector, inject, runInInjectionContext } from '@angular/core';
import type { MaybeAsync, ResolveFn } from '@angular/router';
import { from, isObservable, Observable, of } from 'rxjs';
import { switchMap } from 'rxjs/operators';

type PublicPricingJsonLd = Record<string, unknown>;

/** Restore before payment and provider components inspect the return URL on construction. */
export const lazyAnalyzeSetupResolver: ResolveFn<void> = async route => {
  const params = route.queryParamMap;

  const providerReturn = route.routeConfig?.path === 'services' && params.has('serviceName')
    && ['code', 'state', 'error', 'connect'].some(key => params.has(key));

  if (!providerReturn && params.get('setup') !== 'analyze') return;
  const injector = inject(EnvironmentInjector);
  const { AnalyzeSetupService } = await import('../services/analyze-setup.service');
  const { Auth } = await import('../firebase/auth');
  const uid = injector.get(Auth).currentUser?.uid;

  if (uid) await injector.get(AnalyzeSetupService).recover(uid);
};

/** Loads the public pricing catalog resolver only for /pricing navigation. */
export const lazyPublicPricingJsonLdResolver: ResolveFn<PublicPricingJsonLd> = (route, state) => {
  const environmentInjector = inject(EnvironmentInjector);

  return from(import('./public-pricing-json-ld.resolver')).pipe(
    switchMap(({ publicPricingJsonLdResolver }) => toObservable(
      runInInjectionContext(environmentInjector, () => publicPricingJsonLdResolver(route, state)),
    )),
  );
};

function toObservable<T>(value: MaybeAsync<T>): Observable<T> {
  if (isObservable(value)) {
    return value;
  }

  if (isPromiseLike(value)) {
    return from(value);
  }

  return of(value);
}

function isPromiseLike<T>(value: MaybeAsync<T>): value is Promise<T> {
  return !!value && typeof (value as Promise<T>).then === 'function';
}
