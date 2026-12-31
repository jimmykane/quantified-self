import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Router } from '@angular/router';
import { parseActionCodeURL } from 'firebase/auth';
import { Auth } from 'app/firebase/auth';
import { listenForAndroidAppLink, takeAndroidAppLink } from 'app/firebase/android-beta';
import { APP_LOGIN_PATH } from '../shared/adapters/firebase-auth-link.constants';

@Injectable({ providedIn: 'root' })
export class AndroidEmailLinkService {
  private readonly auth = inject(Auth);
  private readonly router = inject(Router);
  private readonly snackBar = inject(MatSnackBar);
  private readonly destroy = inject(DestroyRef);
  private readonly link = signal<string | null>(null);
  private checks = Promise.resolve();
  readonly pendingLink = this.link.asReadonly();

  async start(): Promise<void> {
    const check = () => {
      this.checks = this.checks.then(() => this.receive()).catch(() => {
        this.snackBar.open('Could not open the sign-in link. Tap it again from your email.', 'Close', { duration: 5000 });
      });
    };

    const handle = await listenForAndroidAppLink('emailSignInLinkAvailable', check);
    this.destroy.onDestroy(() => { void handle.remove().catch(() => undefined); });
    check();
  }

  take(): string | null {
    const link = this.link();
    this.link.set(null);

    return link;
  }

  private async receive(): Promise<void> {
    const link = await takeAndroidAppLink('takeEmailSignInLink');

    if (!link) return;
    const action = parseActionCodeURL(link);

    if (action?.operation !== 'EMAIL_SIGNIN' || action.apiKey !== this.auth.app.options.apiKey) return;
    await this.auth.authStateReady();

    if (this.auth.currentUser) {
      this.snackBar.open('Sign out before using another sign-in link.', 'Close', { duration: 5000 });

      return;
    }

    // Keep the one-time code in memory and leave it out of the router URL.
    this.link.set(link);

    if (this.router.url.split(/[?#]/)[0] !== APP_LOGIN_PATH) await this.router.navigateByUrl(APP_LOGIN_PATH);
  }
}
