// The Angular builder replaces this flag directly in optimized Hosting bundles.
declare global {
  const QS_DISABLE_ANDROID_WORKSPACE: boolean;
}

import type { AndroidWorkspaceLaunch } from './android-workspace-resume.helper';
import type { AppThemePreference } from '../models/app-theme-preference.type';

/** An identity-only marker in Angular navigation extras; never serialized to a URL or browser history. */
export class AndroidWorkspaceRestoreNavigation {}

type AndroidBridgeWindow = Window & {
  Capacitor?: {
    getPlatform?: () => string;
    nativePromise?: (plugin: string, method: string, options: object) => Promise<unknown>;
  };
};

export function isAndroidWebView(window: AndroidBridgeWindow | null): boolean {
  return window?.location.origin === 'https://localhost'
    && window.Capacitor?.getPlatform?.() === 'android';
}

export async function readAndroidWorkspaceLaunch(window: AndroidBridgeWindow): Promise<AndroidWorkspaceLaunch> {
  const bridge = window.Capacitor;

  if (!bridge?.nativePromise) return 'unknown';
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    const response = await Promise.race([
      bridge.nativePromise('WebBack', 'startupSource', {}),
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 750); }),
    ]);

    if (response && typeof response === 'object' && 'source' in response
      && (response.source === 'cold-launcher' || response.source === 'explicit-link')) return response.source;

    return 'unknown';
  } catch {
    return 'unknown';
  } finally {
    clearTimeout(timer);
  }
}

const ANDROID_BACK_OVERLAY = '.cdk-overlay-pane :is(mat-dialog-container, mat-bottom-sheet-container, [role="menu"], [role="listbox"], [role="dialog"])';

export function hasAndroidBackOverlay(document: Document): boolean {
  return !!document.querySelector(ANDROID_BACK_OVERLAY);
}

export function handleAndroidBackOverlay(document: Document, event: Event): boolean {
  if (!hasAndroidBackOverlay(document)) return false;

  // Let CDK deliver Escape to the top overlay, including overlays with an explicit close guard.
  event.preventDefault();
  document.body.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true,
  }));

  return true;
}

export function updateAndroidWebBack(window: AndroidBridgeWindow, overlayOpen: boolean): void {
  void window.Capacitor?.nativePromise?.('WebBack', 'update', { overlayOpen }).catch(() => undefined);
}

export async function resetAndroidWebBackHistory(window: AndroidBridgeWindow): Promise<void> {
  await window.Capacitor?.nativePromise?.('WebBack', 'resetHistory', {}).catch(() => undefined);
}

export function updateAndroidWindowAppearance(window: AndroidBridgeWindow, dark: boolean): void {
  const bridge = window.Capacitor;

  if (!bridge?.nativePromise) return;

  const surface = window.getComputedStyle(window.document.body)
    .getPropertyValue('--qs-android-window-background').trim();

  const color = /^#[\da-f]{3}$/i.test(surface)
    ? surface.replace(/[\da-f]/gi, digit => digit + digit)
    : surface;

  if (!/^#[\da-f]{6}$/i.test(color)) return;

  // Updating the Android icon appearance can restore the theme's default window background.
  void bridge.nativePromise('SystemBars', 'setStyle', { style: dark ? 'DARK' : 'LIGHT' })
    .then(() => bridge.nativePromise('WindowAppearance', 'setBackground', { color }))
    .catch(() => undefined);
}

const ANDROID_NIGHT_MODES: Record<AppThemePreference, 'system' | 'light' | 'dark'> = {
  System: 'system',
  Normal: 'light',
  Dark: 'dark',
};

/**
 * Lets Android draw the next launch's native splash in the theme chosen in the app. Resolves whether the phone
 * itself is dark, since the WebView's prefers-color-scheme can report the app's forced mode instead.
 */
export async function updateAndroidNightMode(
  window: AndroidBridgeWindow,
  preference: AppThemePreference,
): Promise<boolean | undefined> {
  const nativePromise = window.Capacitor?.nativePromise;

  if (!nativePromise) return undefined;

  try {
    const result = await nativePromise('WindowAppearance', 'setNightMode', { mode: ANDROID_NIGHT_MODES[preference] });
    const systemDark = (result as { systemDark?: unknown } | undefined)?.systemDark;

    return typeof systemDark === 'boolean' ? systemDark : undefined;
  } catch {
    return undefined;
  }
}
