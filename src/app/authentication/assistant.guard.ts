import { Injectable, inject } from '@angular/core';
import { CanMatchFn, Router, UrlSegment } from '@angular/router';
import { combineLatest, firstValueFrom } from 'rxjs';
import { filter, startWith, take } from 'rxjs/operators';
import { AppAuthService } from './app.auth.service';
import { AppUserService, isActionableProfileReadState } from '../services/app.user.service';
import { LoggerService } from '../services/logger.service';
import { AppUserAccess } from '../helpers/user-access.helper';
import { getAssistantRequestLimitForRole } from '@shared/limits';
import { withoutRetiredBasicRole } from '@shared/complimentary-pro';

@Injectable({
  providedIn: 'root'
})
class AssistantPermissionsService {
  private readonly router = inject(Router);
  private readonly authService = inject(AppAuthService);
  private readonly userService = inject(AppUserService);
  private readonly logger = inject(LoggerService);

  async canMatch(segments: UrlSegment[]): Promise<boolean | import('@angular/router').UrlTree> {
    try {
      this.logger.log('[AssistantGuard] Checking access...');

      const [firebaseUser, user, profileReadState] = await firstValueFrom(
        combineLatest([
          this.authService.authState$,
          this.authService.user$.pipe(startWith(null)),
          this.userService.profileReadState$,
        ]).pipe(
          filter(([currentFirebaseUser, currentAppUser, currentProfileReadState]) => {
            if (!currentFirebaseUser) {
              return true;
            }

            const hasActionableProfileFailure = 'uid' in currentProfileReadState
              && currentProfileReadState.uid === currentFirebaseUser.uid
              && isActionableProfileReadState(currentProfileReadState);

            return hasActionableProfileFailure
              || (!!currentAppUser
                && currentAppUser.uid === currentFirebaseUser.uid
                && !this.userService.hasIncompleteProfileReads(currentFirebaseUser.uid));
          }),
          take(1)
        )
      );

      const hasActionableProfileFailure = !!firebaseUser
        && 'uid' in profileReadState
        && profileReadState.uid === firebaseUser.uid
        && isActionableProfileReadState(profileReadState);

      if (hasActionableProfileFailure) {
        const url = '/' + segments.map(segment => segment.path).join('/');
        this.authService.redirectUrl = url;

        return this.router.createUrlTree(['/login'], {
          queryParams: { returnUrl: url },
        });
      }

      if (!firebaseUser || !user) {
        this.logger.log('[AssistantGuard] No user found, allowing (authGuard will handle)');

        return true;
      }

      const termsAccepted = user.acceptedPrivacyPolicy === true
        && user.acceptedDataPolicy === true
        && (user as any).acceptedTos === true;

      const hasSubscribedOnce = (user as any).hasSubscribedOnce === true;
      const explicitlyCompleted = (user as any).onboardingCompleted === true;
      const onboardingCompleted = termsAccepted && (hasSubscribedOnce || explicitlyCompleted);
      const isAdmin = (user as any).admin === true;
      const hasPaidAssistantAccess = AppUserAccess.hasPaidAccessUser(user, isAdmin);
      const stripeRole = `${(user as any).stripeRole || 'free'}`;
      let hasConfiguredAssistantAccess = false;

      try {
        hasConfiguredAssistantAccess = getAssistantRequestLimitForRole(withoutRetiredBasicRole(stripeRole)) > 0;
      } catch (error) {
        this.logger.error('[AssistantGuard] Unsupported role while checking Assistant access', error);
      }

      this.logger.log('[AssistantGuard] Status:', {
        stripeRole: (user as any).stripeRole,
        isAdmin,
        hasPaidAssistantAccess,
        hasConfiguredAssistantAccess,
        termsAccepted,
        hasSubscribedOnce,
        explicitlyCompleted,
        onboardingCompleted,
      });

      if (hasPaidAssistantAccess) {
        this.logger.log('[AssistantGuard] Access GRANTED (Paid/Admin/Grace)');

        return true;
      }

      if (hasConfiguredAssistantAccess && onboardingCompleted) {
        this.logger.log('[AssistantGuard] Access GRANTED (Configured quota)');

        return true;
      }

      if (!onboardingCompleted) {
        this.logger.log('[AssistantGuard] Access DENIED but deferring to OnboardingGuard (Not fully onboarded)');

        return false;
      }

      this.logger.log('[AssistantGuard] Access DENIED. Redirecting to /subscriptions');

      return this.router.createUrlTree(['/subscriptions']);
    } catch (error) {
      this.logger.error('[AssistantGuard] Error', error);

      return this.router.createUrlTree(['/subscriptions']);
    }
  }
}

export const assistantGuard: CanMatchFn = (route, segments) => inject(AssistantPermissionsService).canMatch(segments);
