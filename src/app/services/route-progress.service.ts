import { Injectable, WritableSignal, computed, signal } from '@angular/core';

/** Tracks work shown by the thin progress indicator below the app toolbar. */
@Injectable({ providedIn: 'root' })
export class RouteProgressService {
  private readonly pendingReads = signal(0);
  private readonly pendingSettingsSaves = signal(0);
  readonly savingSettings = computed(() => this.pendingSettingsSaves() > 0);
  readonly waitingForDestination = computed(() => this.pendingReads() > 0);

  beginRead(): () => void {
    return this.begin(this.pendingReads);
  }

  beginSettingsSave(): () => void {
    return this.begin(this.pendingSettingsSaves);
  }

  private begin(pendingCount: WritableSignal<number>): () => void {
    pendingCount.update(count => count + 1);
    let pending = true;

    return () => {
      if (!pending) return;
      pending = false;
      pendingCount.update(count => count - 1);
    };
  }
}
