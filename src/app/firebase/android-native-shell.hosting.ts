// Hosting has no native bridge. This replacement keeps listener imports out of public startup.
export function prepareAndroidActivityShare(): Promise<void> | undefined {
  return undefined;
}

export function prepareAndroidShellListeners(): (() => void) | undefined {
  return undefined;
}
