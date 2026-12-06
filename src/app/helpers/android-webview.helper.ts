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
