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
