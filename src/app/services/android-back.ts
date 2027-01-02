import { OverlayContainer } from '@angular/cdk/overlay';
import { Location } from '@angular/common';
import { DestroyRef, Injectable, Signal, computed, effect, inject, signal } from '@angular/core';
import { handleAndroidBackOverlay, hasAndroidBackOverlay, updateAndroidWebBack } from '../helpers/android-webview.helper';

/** Transient views outside Material's overlay container, in opening order. */
@Injectable({ providedIn: 'root' })
export class BackLayers {
  private readonly layers = signal<readonly (() => void)[]>([]);
  readonly active = computed(() => this.layers().length > 0);

  register(close: () => void): () => void {
    this.layers.update(layers => [...layers, close]);

    return () => this.layers.update(layers => layers.filter(layer => layer !== close));
  }

  dismissTop(): boolean {
    const close = this.layers().at(-1);

    if (!close) return false;
    close();

    return true;
  }
}

// Called once in the Android shell's injection context. No synthetic history entries.
export function connectAndroidBack(window: Window, drawerOpen: Signal<boolean>, closeDrawer: () => boolean): void {
  const layers = inject(BackLayers);
  const overlays = inject(OverlayContainer);
  const location = inject(Location);
  let lastOpen: boolean | undefined;

  const update = (refreshHistory = false) => {
    const open = drawerOpen() || layers.active() || hasAndroidBackOverlay(window.document);

    if (open === lastOpen && !refreshHistory) return;
    lastOpen = open;
    updateAndroidWebBack(window, open);
  };

  const onBack = (event: Event) => {
    if (event.defaultPrevented || handleAndroidBackOverlay(window.document, event)) return;

    if (closeDrawer() || layers.dismissTop()) event.preventDefault();
  };

  effect(() => update());
  const offUrlChange = location.onUrlChange(() => update(true));
  const observer = new MutationObserver(() => update());
  observer.observe(overlays.getContainerElement(), { childList: true, subtree: true });
  window.addEventListener('qs-android-back', onBack);
  inject(DestroyRef).onDestroy(() => {
    window.removeEventListener('qs-android-back', onBack);
    offUrlChange();
    observer.disconnect();
  });
}
