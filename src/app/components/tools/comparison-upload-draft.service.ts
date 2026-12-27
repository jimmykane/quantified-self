import { Injectable, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationCancel, NavigationEnd, NavigationError, Router } from '@angular/router';
import { AppAuthService } from '../../authentication/app.auth.service';

interface ComparisonUploadDraft {
  uid: string;
  files: File[];
  title: string;
}

/** Retain the upload draft only while navigating between the two comparison URLs. */
@Injectable({ providedIn: 'root' })
export class ComparisonUploadDraftService {
  private readonly router = inject(Router);
  private readonly auth = inject(AppAuthService);
  private pending: ComparisonUploadDraft | null = null;

  constructor() {
    this.router.events.pipe(takeUntilDestroyed()).subscribe(event => {
      if (event instanceof NavigationCancel || event instanceof NavigationError
        || (event instanceof NavigationEnd && !this.isComparisonPage(event.urlAfterRedirects))) {
        this.pending = null;
      }
    });
    this.auth.user$.pipe(takeUntilDestroyed()).subscribe(user => {
      if (this.pending && this.pending.uid !== user?.uid) this.pending = null;
    });
  }

  preserveForNavigation(uid: string | null, files: File[], title: string): void {
    const destination = this.router.currentNavigation()?.finalUrl?.toString();
    this.pending = uid && destination && this.isComparisonPage(destination) && (files.length > 0 || title)
      ? { uid, files, title }
      : null;
  }

  take(uid: string): ComparisonUploadDraft | null {
    const draft = this.pending;
    this.pending = null;

    return draft?.uid === uid ? draft : null;
  }

  private isComparisonPage(url: string): boolean {
    const path = url.split(/[?#]/)[0];

    return path === '/tools/compare' || path === '/tools/compare/saved';
  }
}
