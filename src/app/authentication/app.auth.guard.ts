import { inject } from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { Router, CanMatchFn } from '@angular/router';
import { combineLatest } from 'rxjs';
import { filter, map, startWith, take, tap } from 'rxjs/operators';
import { MatSnackBar } from '@angular/material/snack-bar';
import { AppAuthService } from './app.auth.service';
import { AndroidWorkspaceRestoreNavigation, isAndroidWebView } from '../helpers/android-webview.helper';
import { loadDashboard } from '../modules/load-dashboard';
import { AppUserService, isActionableProfileReadState } from '../services/app.user.service';

/**
 * Functional auth guard using modern Angular patterns.
 * Uses canMatch which is the recommended replacement for canLoad.
 */
export const authGuard: CanMatchFn = (route, segments) => {
  const authService = inject(AppAuthService);
  const userService = inject(AppUserService);
  const router = inject(Router);
  const snackBar = inject(MatSnackBar);
  const document = inject(DOCUMENT);
  const segmentUrl = '/' + segments.map(s => s.path).join('/');
  const navigation = router.getCurrentNavigation();
  const navigationUrl = navigation?.extractedUrl?.toString();

  const url = navigationUrl?.startsWith('/') && !navigationUrl.startsWith('//')
    ? navigationUrl
    : segmentUrl;

  const initialDashboard = route.path === 'dashboard' && router.lastSuccessfulNavigation === null;
  const androidLaunch = initialDashboard && url === '/dashboard' && isAndroidWebView(document.defaultView);
  const workspaceRestore = navigation?.extras?.info instanceof AndroidWorkspaceRestoreNavigation;
  const returnUrl = workspaceRestore ? '/dashboard' : url;
  let loadingDashboard = false;

  return combineLatest([
    authService.authState$,
    authService.user$.pipe(startWith(null)),
    userService.profileReadState$,
  ]).pipe(
    tap(([firebaseUser]) => {
      if (initialDashboard && firebaseUser && !loadingDashboard) {
        loadingDashboard = true;
        // Fetch the destination code while the profile gate is still running.
        // The router owns activation and recovery if a chunk fails.
        void loadDashboard().catch(() => undefined);
      }
    }),
    filter(([firebaseUser, appUser, profileReadState]) => {
      if (!firebaseUser) {
        return true;
      }

      const hasActionableProfileFailure = 'uid' in profileReadState
        && profileReadState.uid === firebaseUser.uid
        && isActionableProfileReadState(profileReadState);

      if (hasActionableProfileFailure) {
        return true;
      }

      return !!appUser
        && appUser.uid === firebaseUser.uid
        && !userService.hasIncompleteProfileReads(firebaseUser.uid);
    }),
    take(1),
    map(([firebaseUser, user, profileReadState]) => {
      authService.redirectUrl = null;

      const hasActionableProfileFailure = !!firebaseUser
        && 'uid' in profileReadState
        && profileReadState.uid === firebaseUser.uid
        && isActionableProfileReadState(profileReadState);

      if (hasActionableProfileFailure) {
        authService.redirectUrl = returnUrl;

        return router.createUrlTree(['/login'], {
          queryParams: { returnUrl },
        });
      }

      if (!firebaseUser || !user) {
        authService.redirectUrl = returnUrl;

        if (!androidLaunch && !workspaceRestore) {
          snackBar.open('You must login first', undefined, { duration: 2000 });
        }

        return router.createUrlTree(['/login'], {
          queryParams: { returnUrl },
        });
      }

      return true;
    })
  );
};
