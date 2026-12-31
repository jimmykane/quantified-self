import { DestroyRef, Injectable, inject } from '@angular/core';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Router } from '@angular/router';
import { Auth } from 'app/firebase/auth';
import { listenForAndroidAppLink, takeAndroidAppLink } from 'app/firebase/android-beta';
import {
  ANDROID_PROVIDER_RETURN_ORIGIN, ANDROID_PROVIDER_RETURN_PATH, isAndroidProvider, isAndroidProviderTicket,
} from '@shared/android-provider-return';
import { SERVICE_OAUTH_COMPLETION_OUTCOMES } from '@shared/service-connection';
import { AppUserService } from '../services/app.user.service';

function parseProviderReturn(link: string) {
  const url = new URL(link);

  if (url.origin !== ANDROID_PROVIDER_RETURN_ORIGIN || url.pathname !== ANDROID_PROVIDER_RETURN_PATH
    || url.search || url.username || url.password) return null;
  const params = new URLSearchParams(url.hash.slice(1));
  const [service] = params.getAll('serviceName');

  if (!isAndroidProvider(service) || params.getAll('serviceName').length !== 1) return null;
  const [ticket] = params.getAll('ticket');
  const [cancelled] = params.getAll('cancelled');

  if (isAndroidProviderTicket(ticket) && params.getAll('ticket').length === 1 && !params.has('cancelled')) {
    return { service, ticket };
  }

  if (cancelled === '1' && params.getAll('cancelled').length === 1 && !params.has('ticket')) return { service };

  return null;
}

@Injectable({ providedIn: 'root' })
export class AndroidProviderReturnService {
  private readonly auth = inject(Auth);
  private readonly users = inject(AppUserService);
  private readonly router = inject(Router);
  private readonly snackBar = inject(MatSnackBar);
  private readonly destroy = inject(DestroyRef);
  private checks = Promise.resolve();

  async start(): Promise<void> {
    const check = () => {
      this.checks = this.checks.then(() => this.receive()).catch(() => {
        this.snackBar.open('Could not complete the connection. Start again in Connections.', 'Close', { duration: 7000 });
      });
    };

    const handle = await listenForAndroidAppLink('providerReturnLinkAvailable', check);
    this.destroy.onDestroy(() => { void handle.remove().catch(() => undefined); });
    check();
  }

  private async receive(): Promise<void> {
    const link = await takeAndroidAppLink('takeProviderReturnLink');
    const callback = link && parseProviderReturn(link);

    if (!callback) return;
    await this.auth.authStateReady();
    const account = this.auth.currentUser;

    if (!account && callback.ticket) {
      this.snackBar.open('Sign in to the account that started the connection, then open the link again.', 'Close', { duration: 7000 });

      return;
    }

    let message = 'Authorization was cancelled.';

    if (callback.ticket) {
      const completion = await this.users.finishAndroidProviderReturn(callback.service, callback.ticket);

      if (completion?.connected === true && completion.outcome === SERVICE_OAUTH_COMPLETION_OUTCOMES.Connected) {
        message = 'Provider connected.';
      } else if (completion?.outcome === SERVICE_OAUTH_COMPLETION_OUTCOMES.DisconnectRecoveryCompleted) {
        message = 'The previous connection was removed. A Pro subscription is required to reconnect.';
      } else {
        message = 'The provider could not be connected. Check its status in Connections.';
      }
    }

    if (this.auth.currentUser !== account) return;

    if (account) await this.router.navigate(['/services'], { queryParams: { serviceName: callback.service } });

    if (this.auth.currentUser === account) this.snackBar.open(message, 'Close', { duration: 6000 });
  }
}
