import { Location } from '@angular/common';
import { DestroyRef, Injectable, inject } from '@angular/core';
import { Router, UrlTree } from '@angular/router';
import { listenForAndroidAppLink, takeAndroidAppLink } from '../firebase/android-beta';

const SHARE_LINK = /^https:\/\/beta\.quantified-self\.io\/share\/event\/((?:[A-Za-z0-9._~!'()*-]|%[0-9A-F]{2})+)\/((?:[A-Za-z0-9._~!'()*-]|%[0-9A-F]{2})+)$/u;

@Injectable({ providedIn: 'root' })
export class AndroidActivityShareService {
  private readonly location = inject(Location);
  private readonly router = inject(Router);
  private readonly destroy = inject(DestroyRef);
  private listener?: Promise<void>;
  private checks = Promise.resolve();

  async prepareInitialUrl(): Promise<void> {
    const destination = await this.takeDestination();

    // Let Angular start on the public route, rather than going through Login or restoring a workspace first.
    if (destination) this.location.replaceState(this.router.serializeUrl(destination));
  }

  startWatching(): Promise<void> {
    return this.listener ??= this.watch();
  }

  private async watch(): Promise<void> {
    const check = () => {
      this.checks = this.checks.then(() => this.drain()).catch(() => undefined);
    };

    const handle = await listenForAndroidAppLink('activityShareLinkAvailable', check);
    const remove = () => { void handle.remove().catch(() => undefined); };

    if (this.destroy.destroyed) {
      remove();

      return;
    }

    this.destroy.onDestroy(remove);
    // Cover a delivery between the initial take and listener registration.
    check();
    await this.checks;
  }

  private async drain(): Promise<void> {
    while (!this.destroy.destroyed) {
      const destination = await this.takeDestination();

      if (destination === null || this.destroy.destroyed) return;

      if (destination) {
        // A re-tap of the current Activity should recheck sharing, not change its view state.
        const alreadyOpen = this.router.isActive(destination, {
          paths: 'exact', matrixParams: 'exact', queryParams: 'ignored', fragment: 'ignored',
        });

        await this.router.navigateByUrl(alreadyOpen ? this.router.url : destination, { onSameUrlNavigation: 'reload' });
      }
    }
  }

  private async takeDestination(): Promise<UrlTree | null | undefined> {
    const link = await takeAndroidAppLink('takeActivityShareLink');

    if (link === null) return null; // No more deliveries; undefined means a rejected delivery.
    const match = SHARE_LINK.exec(link);

    if (!match || match[0] !== link) return undefined;

    try {
      const ids = match.slice(1).map(decodeURIComponent);

      if (ids.some(id => !id.trim() || id === '.' || id === '..' || /[/\\\p{Cc}\uFFFD]/u.test(id))) return undefined;

      return this.router.createUrlTree(['/share/event', ...ids]);
    } catch {
      return undefined;
    }
  }
}