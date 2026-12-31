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

const isPlainHome = location.pathname === '/' && !location.search && !location.hash;
const isPrerenderedCompare = location.pathname === '/tools/compare' || location.pathname === '/tools/compare/';

// The packaged Android app shows its native splash mark on the boot screen. WebBackActivity waits for this image.
if (location.origin === 'https://localhost' && /Android/i.test(navigator.userAgent)) {
  document.body.classList.add('qs-android-app');
  window.qsBootMark = new Image();
  window.qsBootMark.src = 'assets/logos/app/logo-mark.png';
} else if ((isPlainHome || isPrerenderedCompare) && readStartupPreference('qsReturningUser') === '1') {
  // Angular can start after this temporary screen disappears. Keep its rendering decision stable.
  if (isPrerenderedCompare) document.body.dataset.qsCompareStartup = 'returning';

  const screen = document.createElement('div');
  screen.id = 'qs-home-startup';
  screen.className = 'qs-app-boot-screen qs-app-boot-screen--pending';
  screen.setAttribute('role', 'status');
  screen.setAttribute('aria-label', 'Loading Quantified Self');
  const mark = document.createElement('span');
  mark.className = 'qs-app-boot-mark';
  mark.setAttribute('aria-hidden', 'true');
  const brand = document.createElement('span');
  brand.className = 'qs-app-boot-brand';
  brand.textContent = 'Quantified Self';
  screen.append(mark, brand);
  document.body.append(screen);
  // The public page must also become visible if Angular never starts.
  setTimeout(() => screen.remove(), 3000);
}
