function readStartupPreference(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

const theme = readStartupPreference('appTheme');
const followsSystem = !theme || theme === 'System';
const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
const shouldUseDarkTheme = theme === 'Dark' || (followsSystem && prefersDark);

document.body.classList.toggle('dark-theme', shouldUseDarkTheme);

// The packaged Android app shows its native splash mark on the boot screen. WebBackActivity waits for this image.
if (location.origin === 'https://localhost' && /Android/i.test(navigator.userAgent)) {
  document.body.classList.add('qs-android-app');
  window.qsBootMark = new Image();
  window.qsBootMark.src = 'assets/logos/app/logo-mark.png';
} else if (location.pathname === '/' && !location.search && !location.hash
  && readStartupPreference('qsReturningUser') === '1') {
  // Keep the prerendered DOM intact. The hint only covers the page while the existing redirect resolves.
  const screen = document.createElement('div');
  screen.id = 'qs-home-startup';
  screen.className = 'qs-app-boot-screen qs-app-boot-screen--pending';
  const brand = document.createElement('span');
  brand.className = 'qs-app-boot-brand';
  brand.setAttribute('role', 'status');
  brand.setAttribute('aria-label', 'Loading Quantified Self');
  brand.textContent = 'Quantified Self';
  screen.append(brand);

  // These native controls must work even when Angular and Material never load.
  const recovery = document.createElement('div');
  recovery.className = 'qs-home-startup-recovery';
  const message = document.createElement('p');
  message.setAttribute('role', 'status');
  message.textContent = 'Loading is taking longer than expected. You can show the homepage while loading continues.';
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.textContent = 'Try again';
  retry.addEventListener('click', () => location.reload());
  const home = document.createElement('button');
  home.type = 'button';
  home.textContent = 'Show homepage';
  home.addEventListener('click', () => screen.remove());
  recovery.append(message, retry, home);
  screen.append(recovery);
  document.body.append(screen);
  // Keep the homepage covered when startup is merely slow. A failed bootstrap still offers recovery.
  setTimeout(() => screen.classList.add('qs-home-startup--recovery'), 3000);
}
