import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  NavigationCancel,
  NavigationEnd,
  NavigationError,
  NavigationStart,
  Router,
} from '@angular/router';
import { Subject } from 'rxjs';
import { filter } from 'rxjs/operators';
import { AppHapticsService } from './app.haptics.service';

@Injectable({ providedIn: 'root' })
export class ShellNavigationEffectsService {
  private readonly destroyRef = inject(DestroyRef);
  private readonly documentRef = inject(DOCUMENT);
  private readonly router = inject(Router);
  private readonly hapticsService = inject(AppHapticsService);

  private readonly navigationEndSubject = new Subject<void>();
  readonly navigationEnd$ = this.navigationEndSubject.asObservable();

  private shouldTriggerNavigationHaptics = false;
  private shellScroller: HTMLElement | null = null;
  private lastNavigationPath: string | null = null;

  setShellScroller(shellScroller: HTMLElement | null): void {
    this.shellScroller = shellScroller;
  }

  constructor() {
    this.router.events
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        filter((event): event is NavigationStart | NavigationCancel | NavigationError | NavigationEnd =>
          event instanceof NavigationStart ||
          event instanceof NavigationCancel ||
          event instanceof NavigationError ||
          event instanceof NavigationEnd
        )
      )
      .subscribe((event) => {
        if (event instanceof NavigationStart) {
          const pathChanged = this.hasNavigationPathChanged(event.url);
          this.shouldTriggerNavigationHaptics = pathChanged && event.navigationTrigger === 'imperative';
          if (pathChanged) {
            this.scrollToTop();
          }
          return;
        }

        if (event instanceof NavigationCancel || event instanceof NavigationError) {
          this.shouldTriggerNavigationHaptics = false;
          return;
        }

        if (this.shouldTriggerNavigationHaptics) {
          this.hapticsService.selection();
        }

        this.shouldTriggerNavigationHaptics = false;
        const hasNavigationPathChanged = this.hasNavigationPathChanged(event.urlAfterRedirects);
        this.lastNavigationPath = this.readNavigationPath(event.urlAfterRedirects);
        if (hasNavigationPathChanged) {
          this.scrollToTop();
        }
        this.navigationEndSubject.next();
      });
  }

  /** Reset the active page, including wizard steps that do not change routes. */
  scrollToTop(): void {
    const windowRef = this.documentRef.defaultView;
    if (!windowRef) {
      return;
    }

    const shellScroller = this.shellScroller;
    if (shellScroller) {
      shellScroller.scrollTop = 0;
      shellScroller.scrollLeft = 0;
    }

    try {
      windowRef.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    } catch {
      windowRef.scrollTo(0, 0);
    }
  }

  private hasNavigationPathChanged(url: string): boolean {
    const nextPath = this.readNavigationPath(url);
    return this.lastNavigationPath !== null && this.lastNavigationPath !== nextPath;
  }

  private readNavigationPath(url: string): string {
    return url.split(/[?#]/, 1)[0] || '/';
  }
}
