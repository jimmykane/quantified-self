import { Component, HostListener, OnDestroy, OnInit, computed, effect, inject, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { ActivatedRoute, Router } from '@angular/router';
import { AppAuthService } from '../../authentication/app.auth.service';
import { take, filter, startWith } from 'rxjs/operators';
import { AppUserService, isActionableProfileReadState } from '../../services/app.user.service';
import { GithubAuthProvider, OAuthProvider } from 'app/firebase/auth';
import { combineLatest, firstValueFrom, Subscription } from 'rxjs';
import { LoggerService } from '../../services/logger.service';
import { environment } from '../../../environments/environment';
import { mobilePocProject } from 'app/firebase/local-emulator-profile';
import { isAndroidBeta } from 'app/firebase/android-beta';
import { AccountLinkingDialogComponent } from './account-linking-dialog/account-linking-dialog.component';
import { ErrorDialogComponent } from './error-dialog/error-dialog.component';
import { AppAnalyticsService } from '../../services/app.analytics.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { AppWindowService } from '../../services/app.window.service';
import { appCheckFailureDetails, isAppCheckVerificationFailure } from '../../helpers/app-check-error.helper';
import { EMAIL_LINK_RETURN_URL_STORAGE_KEY, sanitizeLocalAuthRedirectUrl } from '../../authentication/auth-redirect-url';
import { AndroidEmailLinkService } from '../../authentication/android-email-link.service';
import { isAndroidWebView, resetAndroidWebBackHistory } from '../../helpers/android-webview.helper';


@Component({
  selector: 'app-login',
  templateUrl: './login.component.html',
  styleUrls: ['./login.component.scss'],
  standalone: false
})
export class LoginComponent implements OnInit, OnDestroy {

  private readonly loading = signal(false);
  get isLoading(): boolean { return this.loading(); }
  set isLoading(value: boolean) { this.loading.set(value); }
  isProfileRecoveryInProgress = false;
  readonly emailLinkVerificationFailed = signal(false);
  signInProviders = SignInProviders;
  email: string = '';
  readonly mobilePoc = environment.firebase.projectId === mobilePocProject && environment.useAuthEmulator;
  readonly androidBeta = isAndroidBeta;
  mobilePocPassword = '';
  mobilePocLoginError = false;
  private userSubscription: Subscription | undefined;
  private profileReloadResetTimeout: ReturnType<typeof setTimeout> | undefined;
  private postLoginNavigationInFlight = false;
  private hasCompletedPostLoginNavigation = false;
  private isCompletingEmailLinkSignIn = false;
  private isSendingEmailLink = false;
  private readonly haptics = inject(AppHapticsService);
  private readonly windowService = inject(AppWindowService);
  readonly authService = inject(AppAuthService);
  private readonly firebaseSession = toSignal(this.authService.authState$);
  private readonly androidSignInResumePending = signal(this.androidBeta);
  readonly showAndroidSignInStartup = computed(() => isAndroidWebView(this.windowService.windowRef)
    && (this.firebaseSession() !== null || this.androidSignInResumePending())
    && !this.userService.hasActionableProfileReadFailure()
    && !this.emailLinkVerificationFailed());

  async signInToMobilePoc(): Promise<void> {
    if (!this.mobilePoc || this.isLoading) return;
    this.isLoading = true;
    this.mobilePocLoginError = false;
    this.haptics.selection();

    try {
      const credential = await this.authService.emailLogin(this.email.trim(), this.mobilePocPassword);
      this.mobilePocPassword = '';
      await this.redirectOrShowDataPrivacyDialog(credential);
      this.haptics.success();
    } catch {
      this.mobilePocLoginError = true;
      this.haptics.error();
    } finally {
      this.isLoading = false;
    }
  }
  readonly profileVerificationFailure = computed(() => {
    const state = this.userService.profileReadState();

    return state.status === 'error' || state.status === 'recovering'
      ? state.appCheckFailure ?? appCheckFailureDetails({ code: state.code }) : null;
  });
  readonly profileSettingsLoadFailed = computed(() => {
    const state = this.userService.profileReadState();

    return state.status === 'error' && state.code === 'account/settings-load-failed';
  });
  readonly profileVerificationNeedsReload = computed(() => {
    const failure = this.profileVerificationFailure();

    return this.profileSettingsLoadFailed() || (!!failure && !failure.retryable);
  });
  private static readonly nonReportableAuthenticationErrorCodes = new Set([
    'android-beta/cancelled',
    'auth/account-exists-with-different-credential',
    'auth/cancelled-popup-request',
    'auth/credential-already-in-use',
    'auth/email-already-in-use',
    'auth/invalid-action-code',
    'auth/invalid-email',
    'auth/invalid-session-id',
    'auth/popup-closed-by-user',
    'auth/user-cancelled',
  ]);
  // private auth = inject(Auth); // Removed as we use authService



  @HostListener('window:tokensReceived', ['$event'])
  async tokensReceived(event: any) {
    if (this.androidBeta) return;
    this.isLoading = true;
    const loggedInUser = await this.authService.loginWithCustomToken(event.detail.firebaseAuthToken);

    return this.redirectOrShowDataPrivacyDialog(loggedInUser);
  }


  constructor(
    private router: Router,
    private route: ActivatedRoute,
    private dialog: MatDialog,
    // Injected services
    public userService: AppUserService = inject(AppUserService),
    private analyticsService: AppAnalyticsService = inject(AppAnalyticsService),
    private logger: LoggerService = inject(LoggerService),
    private snackBar: MatSnackBar = inject(MatSnackBar),
  ) {
    if (this.androidBeta) {
      const emailLinks = inject(AndroidEmailLinkService);
      effect(() => {
        if (!emailLinks.pendingLink() || this.isLoading) return;
        untracked(() => {
          const link = emailLinks.take();

          if (link) this.receiveEmailSignInLink(link);
        });
      });
    }
  }

  async ngOnInit() {
    this.isLoading = true;

    if (!this.androidBeta && this.authService.isSignInWithEmailLink(window.location.href)) {
      this.receiveEmailSignInLink(window.location.href);
    }

    this.userSubscription = combineLatest([this.authService.authState$, this.authService.user$]).pipe(
      filter(([firebaseUser, appUser]) => !!firebaseUser
        && !!appUser
        && firebaseUser.uid === appUser.uid
        && !this.userService.hasIncompleteProfileReads(firebaseUser.uid))
    ).subscribe(() => {
      void this.navigateAfterLoginOnce();
    });

    // Check for redirect result
    this.authService.getRedirectResult()
      .then(async (result) => {
        if (result) {
          await this.redirectOrShowDataPrivacyDialog(result);
        }
      })
      .catch((error) => {
        this.isLoading = false;

        if (error?.code === 'android-beta/cancelled') return;

        if (error?.code === 'auth/invalid-session-id') {
          this.logger.warn('Login: OAuth redirect session expired/invalid. Prompting user to retry sign-in.');
          this.snackBar.open('Session expired, please sign in again.', 'Close', { duration: 5000 });

          return;
        }

        if (error.code === 'auth/account-exists-with-different-credential' || error.code === 'auth/credential-already-in-use') {
          this.handleAccountCollision(error);

          return;
        }

        this.reportUnexpectedAuthenticationError('Error getting redirect result', error);
        this.showErrorDialog('Login Failed', error);
      })
      .finally(() => {
        this.androidSignInResumePending.set(false);

        if (this.androidBeta && !this.isCompletingEmailLinkSignIn) this.isLoading = false;
      });

    if (!this.androidBeta && !this.isCompletingEmailLinkSignIn) this.isLoading = false;
  }

  private receiveEmailSignInLink(link: string): void {
    this.isCompletingEmailLinkSignIn = true;

    // The address must come from this device's stored request or from the person signing in.
    const email = this.authService.localStorageService.getItem('emailForSignIn')
      || window.prompt('Please provide your email for confirmation')?.trim();

    if (email) this.completeEmailLinkSignIn(email, link);
    else this.finishEmailLinkCompletion(false);
  }

  private completeEmailLinkSignIn(email: string, link: string): void {
    this.isLoading = true;
    this.authService.signInWithEmailLink(email, link)
      .then(async (result) => {
        // Check for pending link intent (Scenario: User clicked "Send Magic Link" to link this email to an existing GitHub/Google account)
        // Wait, logic is reverse: User was on "Login" page, tried to sign in with GitHub, failed (collision), chose "Send Magic Link".
        // So now they are signed in with Email. We need to link GitHub.
        const pendingLinkProvider = this.authService.localStorageService.getItem('pendingLinkProvider');

        if (pendingLinkProvider) {
          this.isLoading = false;

          const confirmLink = window.confirm(
            `You are now signed in with your email.Please sign in with ${pendingLinkProvider} to finish linking your accounts.`
          );

          if (confirmLink) {
            this.authService.localStorageService.removeItem('pendingLinkProvider');
            await this.linkPendingProvider(pendingLinkProvider, result.user);

            return; // linkPendingProvider handles redirect/dialog
          }
        }

        this.redirectOrShowDataPrivacyDialog(result);
      })
      .catch((error) => {
        this.isLoading = false;

        if (error?.code === 'android-beta/already-signed-in') {
          this.snackBar.open('Sign out before using another sign-in link.', 'Close', { duration: 5000 });
          this.finishEmailLinkCompletion(false);

          return;
        }

        // Handle collision (Scenario: User tries to sign in with Email Link, but account exists with GitHub)
        if (error.code === 'auth/credential-already-in-use' || error.code === 'auth/account-exists-with-different-credential' || error.code === 'auth/email-already-in-use') {
          // For email link, the email is known.
          // We need to trigger the collision flow.
          // However, error object might not provide everything cleanly for email link flow.
          // But we have the 'email' variable.
          // We can manually trigger the resolution.
          this.handleAccountCollision(error, email);

          return;
        }

        if (error?.code === 'auth/invalid-email') {
          this.authService.localStorageService.removeItem('emailForSignIn');

          const confirmedEmail = window.prompt(
            'This magic link was sent to a different email address. Enter the email address that received it to continue.'
          )?.trim();

          if (confirmedEmail) {
            this.completeEmailLinkSignIn(confirmedEmail, link);

            return;
          }

          this.snackBar.open('Enter the email address that received the magic link to continue.', 'Close', { duration: 5000 });
          this.finishEmailLinkCompletion(false);

          return;
        }

        this.reportUnexpectedAuthenticationError('Error signing in with email link', error);
        this.snackBar.open('Error signing in. The link might be invalid or expired.', 'Close');
        this.finishEmailLinkCompletion(false);
      });
  }

  // .. existing sendEmailLink ...

  async sendEmailLink(email: string): Promise<boolean> {
    if (this.isSendingEmailLink || this.emailLinkVerificationFailed()) return false;

    if (!email) {
      this.snackBar.open('Please enter a valid email address.', 'Close', { duration: 3000 });

      return false;
    }

    this.haptics.selection();
    this.isSendingEmailLink = true;
    this.isLoading = true;

    try {
      const success = await this.authService.sendEmailLink(email, this.getEmailLinkReturnUrl());

      if (success) {
        this.haptics.success();
        this.snackBar.open('Magic link sent! Check your inbox.', 'Close', { duration: 5000 });
      } else {
        this.haptics.error();
      }

      return success;
    } catch (error) {
      this.haptics.error();

      if (!isAppCheckVerificationFailure(error)) throw error;
      this.emailLinkVerificationFailed.set(true);

      return false;
    } finally {
      this.isSendingEmailLink = false;
      this.isLoading = false;
    }
  }


  signInWithProvider(provider: SignInProviders) {
    if (this.androidBeta && this.isLoading) return;

    if (this.androidBeta) this.haptics.selection();
    this.isLoading = true;

    if (!this.isCompletingEmailLinkSignIn) {
      this.authService.localStorageService.removeItem(EMAIL_LINK_RETURN_URL_STORAGE_KEY);
    }

    // Helper to handle login result
    const handleResult = async (result: any) => {
      if (result) {
        await this.redirectOrShowDataPrivacyDialog(result);

        if (this.androidBeta) this.haptics.success();
      }

      this.isLoading = false;
    };

    // Helper to handle errors
    const handleError = async (e: any) => {
      if (e?.code === 'android-beta/cancelled') {
        this.isLoading = false;

        return;
      }

      if (e.code === 'auth/account-exists-with-different-credential' || e.code === 'auth/credential-already-in-use') {
        await this.handleAccountCollision(e);

        return;
      }

      if (this.androidBeta) this.haptics.error();
      this.reportUnexpectedAuthenticationError('Error signing in with provider', e);
      this.showErrorDialog('Login Failed', e);
      this.isLoading = false;
    };

    switch (provider) {
      case SignInProviders.Google:
        this.analyticsService.logEvent('login', { method: 'google' });
        // Call synchronously (no await before popup) to avoid Safari blocking
        this.authService.googleLogin()
          .then(handleResult)
          .catch(handleError);
        break;
      case SignInProviders.GitHub:
        this.analyticsService.logEvent('login', { method: 'github' });
        this.authService.githubLogin()
          .then(handleResult)
          .catch(handleError);
        break;
    }
  }

  // Refactored collision handling
  private async handleAccountCollision(error: any, emailHint?: string) {
    const email = error.customData?.email || emailHint;

    const pendingCredential = this.androidBeta
      ? GithubAuthProvider.credentialFromError(error) ?? OAuthProvider.credentialFromError(error)
      : OAuthProvider.credentialFromError(error);

    if (email) {
      try {
        const methods = await this.authService.fetchSignInMethods(email);

        if (methods.length > 0) {
          // "pendingProvider" is needed for the dialog text: "to link your new [pendingProvider] login".
          // If we have pendingCredential, use its providerId.
          // If not (e.g. failed Email Link login), we know the user was *trying* Email Link.
          const pendingProviderId = pendingCredential ? pendingCredential.providerId : 'emailLink';

          const dialogRef = this.dialog.open(AccountLinkingDialogComponent, {
            data: {
              email: email,
              existingProviders: methods, // Pass ALL existing methods
              pendingProvider: pendingProviderId
            },
            width: '480px',
            maxWidth: 'calc(100vw - 32px)',
            autoFocus: false
          });

          const selectedProvider = await dialogRef.afterClosed().toPromise();

          if (selectedProvider) {
            if (selectedProvider === 'emailLink') {
              // User wants to link using Email Link (Send Magic Link)
              // This means we need to "park" the pending credential (if any) or just the intent.
              // 1. Send Link
              const sentReplacementLink = await this.sendEmailLink(email);
              this.finishEmailLinkCompletion(sentReplacementLink);

              // 2. Save intent. We want to link the *original* pending credential (e.g. GitHub)
              // to the account that will be signed in via email.
              if (sentReplacementLink && pendingCredential) {
                // We can't save the full credential object :(
                // But we can save the provider ID and ask user to re-login with it to link.
                this.authService.localStorageService.setItem('pendingLinkProvider', pendingCredential.providerId);
              }
              // If there was NO pending credential (e.g. reverse case: Email Link failed, user chose to sign in with GitHub?),
              // Wait, if selectedProvider is 'emailLink', it implies the user wants to use Email Link to VERIFY ownership.
              // This path is usually: User tried GitHub -> Collided -> Chose "Send Magic Link".
            } else {
              // User chose an existing OAuth provider (e.g. Google) to sign in and link.
              const provider = this.authService.getProviderForId(selectedProvider);

              if (!provider) {
                this.finishEmailLinkCompletion(false);

                return;
              }

              const result = await this.authService.signInWithPopup(provider as any);

              if (result.user) {
                // If we have a pending credential (e.g. GitHub), link it now.
                if (pendingCredential) {
                  await this.authService.linkCredential(result.user, pendingCredential);
                  this.snackBar.open('Accounts successfully linked!', 'Close', { duration: 5000 });
                }

                // If we didn't have a pending credential (e.g. reverse case), we just logged them in.
                // But usually we want to link the *failed* method.
                // If 'signinWithEmailLink' failed, we don't have a 'credential' object to link easily
                // unless we ask them to click the link *again*?
                // Actually, for "Reverse": User triggers Email Link -> Fails -> User logs in with Google.
                // User is now logged in. The Email Link is "lost" unless they click it again?
                // Or do we say "You are logged in. To add email link sign-in, go to settings"?
                // For now, simple login is good enough for the 'base' account retrieval.
                return this.redirectOrShowDataPrivacyDialog(result);
              }
            }
          }
        }
      } catch (linkError: any) {
        this.reportUnexpectedAuthenticationError('Account linking failed', linkError);
        this.showErrorDialog('Account Linking Failed', linkError);
      }
    }

    if (this.androidBeta) {
      this.snackBar.open('If you already have an account, sign in with the method you used before.', 'Close', { duration: 5000 });
    }

    this.finishEmailLinkCompletion(false);
    this.isLoading = false;
  }

  private showErrorDialog(title: string, error: any) {
    const message = this.mapErrorMessage(error);
    this.dialog.open(ErrorDialogComponent, {
      data: { title, message },
      width: '400px'
    });
  }

  private reportUnexpectedAuthenticationError(message: string, error: { code?: string } | null | undefined): void {
    if (LoginComponent.nonReportableAuthenticationErrorCodes.has(error?.code || '')) {
      return;
    }

    this.logger.error(message, this.androidBeta ? { code: error?.code } : error);
  }

  private mapErrorMessage(error: any): string {
    const code = error?.code || error?.message;

    switch (code) {
      case 'auth/credential-already-in-use':
        return 'This account is already linked to another user. Please sign in with the original account.';
      case 'auth/invalid-credential':
        return 'The credential causing the conflict is invalid or expired. Please try signing in again.';
      case 'auth/network-request-failed':
        return 'Network connection failed. Please check your internet connection and try again.';
      case 'auth/popup-closed-by-user':
        return 'The sign-in popup was closed before completing the process. Please try again.';
      case 'android-beta/app-check':
        return 'Android App Check could not verify this device. Verify the app installation and try again.';
      default:
        return (!this.androidBeta && error?.message) || 'Sign-in could not finish. Please try again or contact support.';
    }
  }

  // Helper to link a provider after secondary login (Persistence flow)
  private async linkPendingProvider(providerId: string, user: any) {
    try {
      const provider = this.authService.getProviderForId(providerId);
      // We need to re-authenticate/link.
      // `linkWithPopup` will open the provider popup and link it to the 'user'.
      await this.authService.linkWithPopup(user, provider as any);
      this.snackBar.open('Accounts successfully linked!', 'Close', { duration: 5000 });
      await this.navigateAfterLoginOnce();
    } catch (e: any) {
      this.reportUnexpectedAuthenticationError('Link pending provider failed', e);
      this.showErrorDialog('Account Linking Failed', e);
    }
  }

  private async redirectOrShowDataPrivacyDialog(loginServiceUser: any) {
    this.isLoading = true;

    try {
      // Wait for the global auth state to acknowledge the user.
      // This prevents the auth guard from seeing 'null' and kicking us back to login
      // if we navigate too fast.
      const expectedUID = typeof loginServiceUser?.user?.uid === 'string'
        ? loginServiceUser.user.uid
        : null;

      const [firebaseUser, , profileReadState] = await firstValueFrom(
        combineLatest([
          this.authService.authState$,
          this.authService.user$.pipe(startWith(null)),
          this.userService.profileReadState$,
        ]).pipe(
          filter(([currentFirebaseUser, appUser, currentProfileReadState]) => {
            if (!currentFirebaseUser) {
              return true;
            }

            if (expectedUID && currentFirebaseUser.uid !== expectedUID) {
              return true;
            }

            const hasActionableProfileFailure = 'uid' in currentProfileReadState
              && currentProfileReadState.uid === currentFirebaseUser.uid
              && isActionableProfileReadState(currentProfileReadState);

            if (hasActionableProfileFailure) {
              return true;
            }

            return !!appUser
              && currentFirebaseUser.uid === appUser.uid
              && !this.userService.hasIncompleteProfileReads(currentFirebaseUser.uid);
          }),
          take(1)
        )
      );

      if (!firebaseUser || (expectedUID && firebaseUser.uid !== expectedUID)) {
        this.isLoading = false;

        return;
      }

      const hasActionableProfileFailure = 'uid' in profileReadState
        && profileReadState.uid === firebaseUser.uid
        && isActionableProfileReadState(profileReadState);

      if (hasActionableProfileFailure) {
        this.isLoading = false;

        return;
      }

      this.analyticsService.logEvent('login', { method: loginServiceUser.credential ? loginServiceUser.credential.signInMethod : 'Guest' });
      await this.navigateAfterLoginOnce();
    } catch (e) {
      this.logger.error(e);
      this.isLoading = false;
    }
  }

  async recoverFromProfileReadError(): Promise<void> {
    if (this.isProfileRecoveryInProgress) {
      return;
    }

    this.isProfileRecoveryInProgress = true;
    this.isLoading = true;
    this.haptics.selection();
    let pageReloadRequested = false;

    try {
      if (this.emailLinkVerificationFailed() || this.profileVerificationNeedsReload()) {
        // A new page can retry a failed module fetch or browser verification.
        // Keep reload explicit; same-page retries cannot clear either browser cache/cooldown.
        this.windowService.windowRef.location.reload();
        pageReloadRequested = true;
        // A cancelled beforeunload prompt leaves this document alive. Bound the
        // pending state without making another token request or automatic reload.
        this.profileReloadResetTimeout = setTimeout(() => {
          this.isLoading = false;
          this.isProfileRecoveryInProgress = false;
          this.profileReloadResetTimeout = undefined;
        }, 5000);

        return;
      }

      if (await this.userService.retryProfileRead()) {
        this.haptics.success();
      } else {
        this.haptics.error();
      }
    } catch (error) {
      this.haptics.error();
      this.logger.error('Failed to retry the account profile read', error);
      this.snackBar.open('Could not load your account. Check your connection and try again.', 'Close', {
        duration: 5000,
      });
    } finally {
      if (!pageReloadRequested) {
        this.isLoading = false;
        this.isProfileRecoveryInProgress = false;
      }
    }
  }

  private async navigateAfterLoginOnce() {
    if (this.hasCompletedPostLoginNavigation || this.postLoginNavigationInFlight) {
      return;
    }

    this.postLoginNavigationInFlight = true;

    try {
      const targetUrl = this.getPostLoginRedirectUrl();
      const window = this.windowService.windowRef;
      const android = isAndroidWebView(window);

      // Start the authenticated WebView history at the destination of sign-in.
      if (android) await resetAndroidWebBackHistory(window);

      const didNavigate = await (android
        ? this.router.navigateByUrl(targetUrl, { replaceUrl: true })
        : this.router.navigateByUrl(targetUrl));

      this.hasCompletedPostLoginNavigation = didNavigate === true;

      if (didNavigate === true) {
        this.authService.redirectUrl = null;
        this.authService.localStorageService.removeItem(EMAIL_LINK_RETURN_URL_STORAGE_KEY);
      }
    } catch (error) {
      this.hasCompletedPostLoginNavigation = false;
      this.logger.error('Post-login navigation failed', error);
    } finally {
      this.postLoginNavigationInFlight = false;
    }
  }

  private getPostLoginRedirectUrl(): string {
    const returnUrlParam = this.route.snapshot.queryParamMap.get('returnUrl');

    if (returnUrlParam !== null) {
      return sanitizeLocalAuthRedirectUrl(returnUrlParam) || '/dashboard';
    }

    const serviceRedirectUrl = sanitizeLocalAuthRedirectUrl(this.authService.redirectUrl);

    if (serviceRedirectUrl) {
      return serviceRedirectUrl;
    }

    if (this.isCompletingEmailLinkSignIn) {
      const emailLinkRedirectUrl = sanitizeLocalAuthRedirectUrl(
        this.authService.localStorageService.getItem(EMAIL_LINK_RETURN_URL_STORAGE_KEY),
      );

      return emailLinkRedirectUrl || '/dashboard';
    }

    return '/dashboard';
  }

  private finishEmailLinkCompletion(keepCachedReturnUrl: boolean): void {
    if (!this.isCompletingEmailLinkSignIn) {
      return;
    }

    this.isCompletingEmailLinkSignIn = false;

    if (!keepCachedReturnUrl) {
      this.authService.localStorageService.removeItem(EMAIL_LINK_RETURN_URL_STORAGE_KEY);
    }
  }

  private getEmailLinkReturnUrl(): string | null {
    const returnUrlParam = this.route.snapshot.queryParamMap.get('returnUrl');

    if (returnUrlParam !== null) {
      return sanitizeLocalAuthRedirectUrl(returnUrlParam);
    }

    const serviceRedirectUrl = sanitizeLocalAuthRedirectUrl(this.authService.redirectUrl);

    if (serviceRedirectUrl) {
      return serviceRedirectUrl;
    }

    if (this.isCompletingEmailLinkSignIn) {
      return sanitizeLocalAuthRedirectUrl(
        this.authService.localStorageService.getItem(EMAIL_LINK_RETURN_URL_STORAGE_KEY),
      );
    }

    return null;
  }



  @HostListener('window:resize', ['$event'])
  getColumnsToDisplayDependingOnScreenSize(event?: any) {
    return window.innerWidth < 600 ? 1 : window.innerWidth < 900 ? 2 : 3;
  }

  ngOnDestroy(): void {
    if (this.profileReloadResetTimeout !== undefined) clearTimeout(this.profileReloadResetTimeout);

    if (this.userSubscription) {
      this.userSubscription.unsubscribe();
    }
  }

}


export enum SignInProviders {
  Google,
  GitHub,
  Email
}
