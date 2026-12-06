import { clearAndroidBetaGoogleSession, getAndroidGitHubCredential, getAndroidGoogleCredential, isAndroidBeta, signInToAndroidBeta, signInWithAndroidGitHub } from 'app/firebase/android-beta';
import type { ActionCodeSettings } from 'firebase/auth';
import { AuthSessionCleanupService } from '../services/auth-session-cleanup.service';
import { inject, Injectable } from '@angular/core';
import { combineLatest, firstValueFrom, Observable, of } from 'rxjs';
import { filter, map, shareReplay, startWith, switchMap, take } from 'rxjs/operators';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Auth, authState, user, signInWithPopup, signInWithRedirect, getRedirectResult, signOut, sendSignInLinkToEmail, isSignInWithEmailLink, signInWithEmailLink, sendPasswordResetEmail, GoogleAuthProvider, GithubAuthProvider, FacebookAuthProvider, TwitterAuthProvider, OAuthProvider, createUserWithEmailAndPassword, signInWithEmailAndPassword, fetchSignInMethodsForEmail, linkWithCredential, linkWithPopup, signInWithCustomToken } from 'app/firebase/auth';
import type { AuthCredential, AuthProvider, FirebaseUserType } from 'app/firebase/auth';
import { Firestore, clearIndexedDbPersistence, terminate } from 'app/firebase/firestore';
import { Privacy, User } from '@sports-alliance/sports-lib';
import { AppUserService, isActionableProfileReadState } from '../services/app.user.service';
import { LocalStorageService } from '../services/storage/app.local.storage.service';
import { APP_STORAGE } from '../services/storage/app.storage.token';
import { HISTORY_IMPORT_RESULT_DISMISSAL_PREFIX, parseHistoryImportResultDismissal } from '../helpers/history-import-progress.helper';
import { LoggerService } from '../services/logger.service';
import { environment } from '../../environments/environment';
import {
  APP_LOGIN_PATH,
  buildAppUrl,
  canUseCustomAuthLinkDomain,
  normalizeUrlOrHost
} from '../shared/adapters/firebase-auth-link.constants';
import { EMAIL_LINK_RETURN_URL_STORAGE_KEY, sanitizeLocalAuthRedirectUrl } from './auth-redirect-url';
import { AppWindowService } from '../services/app.window.service';
import { DAILY_WORKOUT_SUGGESTION_SESSION_CACHE_KEY } from '../shared/daily-workout-suggestion-cache';
import { isAppCheckVerificationFailure } from '../helpers/app-check-error.helper';
import { AppCheckDiagnosticsService } from '../services/app-check-diagnostics.service';
import type { AppCheckOperationAttempt } from '../services/app-check-diagnostics.service';

import { AppUserInterface } from '../models/app-user.interface';

@Injectable({
  providedIn: 'root'
})
export class AppAuthService {
  public user$: Observable<AppUserInterface | null>;
  public authState$: Observable<FirebaseUserType | null>;
  // store the URL so we can redirect after logging in
  redirectUrl: string | null = null;
  private static readonly emailLinkAccountLinkingErrorCodes = new Set([
    'auth/credential-already-in-use',
    'auth/account-exists-with-different-credential',
    'auth/email-already-in-use',
  ]);
  private static readonly emailLinkRetryableErrorCodes = new Set([
    'auth/invalid-email',
  ]);

  private readonly sessionCleanup = inject(AuthSessionCleanupService);
  private readonly appCheckDiagnostics = inject(AppCheckDiagnosticsService);
  private readonly storage = inject(APP_STORAGE);
  private firestore = inject(Firestore);
  private auth = inject(Auth);
  private readonly window = inject(AppWindowService);

  get currentUser() {
    return this.auth.currentUser;
  }

  constructor(
    private userService: AppUserService,
    private snackBar: MatSnackBar,
    public localStorageService: LocalStorageService,
    private logger: LoggerService
  ) {
    this.authState$ = authState(this.auth).pipe(
      shareReplay({ bufferSize: 1, refCount: true })
    );

    // Use modular user observable to react to token refreshes too
    this.user$ = this.userService.user$;
    this.user$.subscribe({
      error: err => this.logger.error('[AppAuthService] user$ stream ERROR:', err),
      complete: () => this.logger.warn('[AppAuthService] user$ stream COMPLETED')
    });
  }


  /*
   * Get the current user value (snapshot) from the observable
   */
  async getUser(): Promise<User | null> {
    const [firebaseUser, appUser, profileReadState] = await firstValueFrom(
      combineLatest([
        this.authState$,
        this.user$.pipe(startWith(null)),
        this.userService.profileReadState$,
      ]).pipe(
        filter(([currentFirebaseUser, currentAppUser, currentProfileReadState]) => {
          if (!currentFirebaseUser) {
            return true;
          }

          const profileStateMatchesUser = 'uid' in currentProfileReadState
            && currentProfileReadState.uid === currentFirebaseUser.uid;
          if (profileStateMatchesUser && isActionableProfileReadState(currentProfileReadState)) {
            return true;
          }

          return currentProfileReadState.status === 'ready'
            && currentProfileReadState.uid === currentFirebaseUser.uid
            && !!currentAppUser
            && currentAppUser.uid === currentFirebaseUser.uid
            && !this.userService.hasIncompleteProfileReads(currentFirebaseUser.uid);
        }),
        take(1)
      )
    );

    const hasActionableProfileFailure = !!firebaseUser
      && 'uid' in profileReadState
      && profileReadState.uid === firebaseUser.uid
      && isActionableProfileReadState(profileReadState);
    if (!firebaseUser || hasActionableProfileFailure || appUser?.uid !== firebaseUser.uid) {
      return null;
    }

    return appUser;
  }

  // Get the underlying Firebase Auth instance for modular functions
  // In modular, this.auth IS the instance. Keeping wrapper for compatibility if needed.
  private async getAuthInstance() {
    return this.auth;
  }

  /**
   * Sign in with a given OAuth provider.
   * - Localhost: Use popup (works in Safari, Chrome needs cookie exception)
   * - Production: Use redirect (better mobile experience, avoids popup blockers)
   */
  public async signInWithProvider(provider: AuthProvider) {
    this.logger.log('[Auth] signInWithProvider - localhost:', environment.localhost);
    if (environment.localhost) {
      this.logger.log('[Auth] Using popup...');
      const result = await signInWithPopup(this.auth, provider);
      this.logger.log('[Auth] Popup succeeded:', result);
      return result;
    }

    this.logger.log('[Auth] Using redirect...');
    return signInWithRedirect(this.auth, provider);
  }

  public async signInWithPopup(provider: AuthProvider) {
    if (isAndroidBeta) {
      if (provider.providerId === 'google.com') return this.googleLogin();
      if (provider.providerId === 'github.com') return this.githubLogin();
      throw new Error('Choose Google, GitHub, or an email sign-in link.');
    }
    return signInWithPopup(this.auth, provider);
  }

  async googleLogin() {
    if (isAndroidBeta) return signInToAndroidBeta(this.auth);
    const provider = new GoogleAuthProvider();
    return this.signInWithProvider(provider);
  }

  async githubLogin() {
    if (isAndroidBeta) {
      const result = await signInWithAndroidGitHub(this.auth);
      if (!result) throw new Error('GitHub sign-in did not finish.');
      return result;
    }
    const provider = new GithubAuthProvider();
    return this.signInWithProvider(provider);
  }

  async getRedirectResult() {
    if (isAndroidBeta) return this.auth.currentUser ? null : signInWithAndroidGitHub(this.auth, true);
    return getRedirectResult(this.auth);
  }





  //// Email Link Auth ////

  /** Explicit browser-verification rejections propagate to the login view's persistent recovery state. */
  async sendEmailLink(email: string, returnUrl?: string | null) {
    const redirectSource = returnUrl === undefined ? this.redirectUrl : returnUrl;
    const sanitizedReturnUrl = sanitizeLocalAuthRedirectUrl(redirectSource);
    const actionCodeSettings = this.buildActionCodeSettings(true, sanitizedReturnUrl);
    let attempt: AppCheckOperationAttempt | undefined;
    try { attempt = this.appCheckDiagnostics.beginOperation(); } catch { /* Diagnostics must not gate sign-in. */ }

    try {
      await sendSignInLinkToEmail(this.auth, email, actionCodeSettings);
      try {
        if (attempt) this.appCheckDiagnostics.reportOperationSucceeded('email-link-send', attempt);
      } catch { /* Preserve the actual Auth result. */ }
      this.localStorageService.setItem('emailForSignIn', email);
      if (sanitizedReturnUrl) {
        this.localStorageService.setItem(EMAIL_LINK_RETURN_URL_STORAGE_KEY, sanitizedReturnUrl);
      } else {
        this.localStorageService.removeItem(EMAIL_LINK_RETURN_URL_STORAGE_KEY);
      }
      this.snackBar.open(`Magic link sent to ${email} `, 'Close', {
        duration: 5000
      });
      return true;
    } catch (error: any) {
      if (isAppCheckVerificationFailure(error)) {
        try {
          if (attempt) this.appCheckDiagnostics.reportOperationBlocked(error, 'email-link-send', attempt);
        } catch { /* Preserve the original rejection. */ }
        // The login view owns persistent recovery; do not capture raw Auth error data.
        throw error;
      }
      this.handleError(error);
      return false;
    }
  }

  isSignInWithEmailLink(url: string): boolean {
    return isSignInWithEmailLink(this.auth, url);
  }

  async signInWithEmailLink(email: string, url: string) {
    if (isAndroidBeta && this.auth.currentUser) {
      throw Object.assign(new Error('Sign out before using another sign-in link.'), { code: 'android-beta/already-signed-in' });
    }
    try {
      const result = await signInWithEmailLink(this.auth, email, url);
      this.localStorageService.removeItem('emailForSignIn');
      return result;
    } catch (error: any) {
      if (this.shouldClearEmailLinkReturnUrlAfterSignInError(error)) {
        this.localStorageService.removeItem(EMAIL_LINK_RETURN_URL_STORAGE_KEY);
      }
      throw error;
    }
  }

  //// Email/Password Auth ////

  async emailSignUp(email: string, password: string) {
    try {
      return await createUserWithEmailAndPassword(this.auth, email, password);
    } catch (e: any) {
      this.handleError(e);
      throw e;
    }
  }

  async emailLogin(email: string, password: string) {
    try {
      return await signInWithEmailAndPassword(this.auth, email, password);
    } catch (e: any) {
      this.handleError(e);
      throw e;
    }
  }

  async loginWithCustomToken(token: string, reason: 'account_switch' | 'custom_token_sign_in' = 'custom_token_sign_in') {
    await this.sessionCleanup.run(reason);
    try {
      return await signInWithCustomToken(this.auth, token);
    } catch (e: any) {
      this.handleError(e);
      throw e;
    }
  }

  // Sends email allowing user to reset password
  async resetPassword(email: string) {
    const actionCodeSettings = this.buildActionCodeSettings(false);

    try {
      await sendPasswordResetEmail(this.auth, email, actionCodeSettings);
      this.snackBar.open(`Password update email sent`, undefined, {
        duration: 2000
      });
    } catch (error: any) {
      this.handleError(error);
    }
  }

  async signOut(): Promise<void> {
    await this.sessionCleanup.run('signed_out');
    await signOut(this.auth);
    if (isAndroidBeta) await clearAndroidBetaGoogleSession().catch(() => undefined);
    try { this.window.windowRef.sessionStorage.removeItem(DAILY_WORKOUT_SUGGESTION_SESSION_CACHE_KEY);
      this.window.windowRef.sessionStorage.removeItem('qs.daily-workout-suggestion.v1'); }
    catch { /* Blocked browser storage must not prevent sign-out cleanup. */ }
    await terminate(this.firestore);
    this.clearStorageForSignOut();
    await clearIndexedDbPersistence(this.firestore);
    this.redirectToLogin();
  }

  private clearStorageForSignOut(): void {
    // Retain only account/provider-scoped dismissal receipts, never cached import or activity data.
    const dismissed = new Map<string, string>();
    try {
      for (let i = 0; i < this.storage.length; i++) {
        const key = this.storage.key(i);
        if (!key?.startsWith(HISTORY_IMPORT_RESULT_DISMISSAL_PREFIX)) continue;
        const receipt = parseHistoryImportResultDismissal(this.storage.getItem(key));
        const suffix = receipt ? `.${encodeURIComponent(receipt.serviceName)}` : '';
        if (receipt && key.endsWith(suffix) && key.length > HISTORY_IMPORT_RESULT_DISMISSAL_PREFIX.length + suffix.length) {
          dismissed.set(key, JSON.stringify(receipt));
        }
      }
    } catch { /* Unreadable preferences must not prevent private-data cleanup. */ }
    this.localStorageService.clearAllStorage();
    for (const [key, receipt] of dismissed) {
      try { this.storage.setItem(key, receipt); }
      catch { /* Blocked preference writes must not prevent sign-out. */ }
    }
  }

  async fetchSignInMethods(email: string) {
    return fetchSignInMethodsForEmail(this.auth, email);
  }

  async linkCredential(user: any, credential: AuthCredential) {
    return linkWithCredential(user, credential);
  }

  async linkWithPopup(user: FirebaseUserType, provider: AuthProvider) {
    if (isAndroidBeta) {
      if (this.auth.currentUser?.uid !== user.uid) throw new Error('Sign in again before linking accounts.');
      const credential = provider.providerId === GoogleAuthProvider.PROVIDER_ID ? await getAndroidGoogleCredential()
        : provider.providerId === GithubAuthProvider.PROVIDER_ID ? await getAndroidGitHubCredential() : null;
      if (!credential) throw new Error('Could not get the sign-in credential.');
      if (this.auth.currentUser?.uid !== user.uid) throw new Error('Sign in again before linking accounts.');
      return linkWithCredential(user, credential);
    }
    return linkWithPopup(user, provider);
  }

  getProviderForId(providerId: string) {
    switch (providerId) {
      case GoogleAuthProvider.PROVIDER_ID:
        return new GoogleAuthProvider();
      case GithubAuthProvider.PROVIDER_ID:
        return new GithubAuthProvider();
      case FacebookAuthProvider.PROVIDER_ID:
        return new FacebookAuthProvider();
      case TwitterAuthProvider.PROVIDER_ID:
        return new TwitterAuthProvider();
      default:
        throw new Error(`Unsupported provider ID: ${providerId}`);
    }
  }

  // If error, console log and notify user
  private handleError(error: Error) {
    this.logger.error(error);
    this.snackBar.open(`Could not login due to error ${error.message} `, undefined, {
      duration: 2000
    });
  }

  private redirectToLogin(): void {
    window.location.href = APP_LOGIN_PATH;
  }

  private getLoginActionUrl(returnUrl?: string | null): string {
    const billingDemo = environment.firebase?.projectId === 'demo-stripe-billing';
    const baseUrl = billingDemo ? window.location.origin : normalizeUrlOrHost(environment.appUrl) || window.location.origin;
    const loginUrl = buildAppUrl(baseUrl, APP_LOGIN_PATH, {
      preferHttpsForLocalhost: environment.localhost && !billingDemo
    });
    const sanitizedReturnUrl = sanitizeLocalAuthRedirectUrl(returnUrl);
    if (!sanitizedReturnUrl) {
      return loginUrl;
    }

    const parsedLoginUrl = new URL(loginUrl);
    parsedLoginUrl.searchParams.set('returnUrl', sanitizedReturnUrl);
    return parsedLoginUrl.toString();
  }

  private buildActionCodeSettings(handleCodeInApp: boolean, returnUrl?: string | null): ActionCodeSettings {
    const actionCodeSettings: ActionCodeSettings = {
      url: this.getLoginActionUrl(returnUrl)
    };

    if (handleCodeInApp) {
      actionCodeSettings.handleCodeInApp = true;
      if (isAndroidBeta) {
        // Firebase generates the Android link on the project's default Hosting domain.
        actionCodeSettings.android = { packageName: 'io.quantifiedself.mobilepoc.live', installApp: false };
        return actionCodeSettings;
      }
    }

    const linkDomain = this.getHostingLinkDomain();
    if (linkDomain) {
      actionCodeSettings.linkDomain = linkDomain;
    }

    return actionCodeSettings;
  }

  private getHostingLinkDomain(): string | undefined {
    if (environment.localhost) {
      return undefined;
    }

    const authDomain = normalizeUrlOrHost(environment.firebase?.authDomain);
    if (!authDomain) {
      return undefined;
    }

    if (!canUseCustomAuthLinkDomain(authDomain)) {
      return undefined;
    }

    return authDomain;
  }

  private shouldClearEmailLinkReturnUrlAfterSignInError(error: any): boolean {
    return !AppAuthService.emailLinkAccountLinkingErrorCodes.has(error?.code)
      && !AppAuthService.emailLinkRetryableErrorCodes.has(error?.code);
  }
}
