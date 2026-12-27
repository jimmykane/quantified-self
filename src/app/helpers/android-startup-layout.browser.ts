import { keepAndroidStartupScreen, showAndroidStartupRecovery } from './android-startup-screen';

document.addEventListener('qs-startup-layout-fixture', () => {
  keepAndroidStartupScreen(document);
});

document.addEventListener('qs-startup-layout-recovery', () => {
  const screen = document.getElementById('qs-android-startup-screen');

  if (!screen) return;

  showAndroidStartupRecovery(screen);
  const status = document.createElement('section');
  status.className = 'qs-device-startup-status';
  status.innerHTML = '<h1 class="qs-device-startup-title">Couldn’t finish startup</h1><p>Check your connection and try again.</p><button type="button">Retry</button>';
  screen.append(status);
});

document.documentElement.dataset.startupLayoutFixture = 'ready';
