import { Injectable, computed, signal } from '@angular/core';

/** Lets a destination keep the toolbar busy until its first usable data arrives. */
@Injectable({ providedIn: 'root' })
export class RouteProgressService {
  private readonly pendingReads = signal(0);
  readonly waitingForDestination = computed(() => this.pendingReads() > 0);

  beginRead(): () => void {
    this.pendingReads.update(count => count + 1);
    let pending = true;
    return () => {
      if (!pending) return;
      pending = false;
      this.pendingReads.update(count => count - 1);
    };
  }
}
