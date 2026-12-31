import { inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationCancel, NavigationEnd, NavigationError, NavigationSkipped, Router, RoutesRecognized } from '@angular/router';
import { asapScheduler, combineLatest, distinctUntilChanged, filter, map, observeOn, startWith } from 'rxjs';
import { AppUserService, isActionableProfileReadState } from '../services/app.user.service';
import { LoggerService } from '../services/logger.service';
import { authGuard } from './app.auth.guard';
import { AppAuthService } from './app.auth.service';

/** Recover session access while this protected page is still active. */
export function watchPrivatePageSession(onSignOut?: () => void): void {
  const auth = inject(AppAuthService);
  const users = inject(AppUserService);
  const router = inject(Router);
  const logger = inject(LoggerService);

  const protectedTarget$ = router.events.pipe(
    filter((event): event is RoutesRecognized => event instanceof RoutesRecognized
      && event.state.root.firstChild?.routeConfig?.canMatch?.includes(authGuard) === true),
    startWith(null),
  );

  const settledNavigation$ = router.events.pipe(
    filter(event => event instanceof NavigationEnd || event instanceof NavigationCancel
      || event instanceof NavigationError || event instanceof NavigationSkipped),
    startWith(null),
    // The router clears its in-flight navigation after publishing the terminal event.
    observeOn(asapScheduler),
  );

  combineLatest([
    auth.authState$,
    auth.user$.pipe(startWith(null)),
    users.profileReadState$,
    settledNavigation$,
    protectedTarget$,
  ]).pipe(
    filter(([, , , , protectedTarget]) => {
      const active = router.currentNavigation();

      // Let public destinations finish. A recognized private destination may
      // have already passed its guard and still be waiting on a resolver.
      return !active || active.id === protectedTarget?.id;
    }),
    map(([session, profile, readState]) => {
      if (!session) return 'signed-out';

      if (profile?.uid !== session.uid && 'uid' in readState && readState.uid === session.uid
        && isActionableProfileReadState(readState)) {
        return 'profile-recovery';
      }

      return null;
    }),
    distinctUntilChanged(),
    filter(reason => reason !== null),
    takeUntilDestroyed(),
  ).subscribe(reason => {
    const returnUrl = router.currentNavigation()?.finalUrl?.toString() ?? router.url;
    void router.navigate(['/login'], { queryParams: { returnUrl } })
      .catch(error => logger.error('[PrivatePageSession] Login navigation failed', error))
      .finally(() => {
        if (reason === 'signed-out') onSignOut?.();
      });
  });
}
