export const ANDROID_STARTUP_SCREEN_ID = 'qs-android-startup-screen';

export function keepAndroidStartupScreen(document: Document): HTMLElement | null {
  const appRoot = document.querySelector('app-root');
  const screen = appRoot?.querySelector<HTMLElement>('.qs-app-boot-screen--pending');
  if (!screen) return null;

  screen.id = ANDROID_STARTUP_SCREEN_ID;
  screen.classList.add('qs-android-startup-overlay');
  screen.setAttribute('role', 'status');
  const message = document.createElement('p');
  message.className = 'qs-android-startup-message';
  message.textContent = 'Starting Quantified Self…';
  screen.append(message);

  // The Angular root replaces its children during bootstrap. Keep the existing screen outside it.
  appRoot.before(screen);
  return screen;
}

export function prepareAndroidStartupRecovery(screen: HTMLElement): HTMLElement {
  screen.classList.replace('qs-app-boot-screen--pending', 'qs-device-startup');
  screen.removeAttribute('role');
  screen.querySelector('.qs-android-startup-message')?.remove();
  const recovery = screen.ownerDocument.createElement('app-android-startup-recovery');
  screen.append(recovery);
  return recovery;
}
