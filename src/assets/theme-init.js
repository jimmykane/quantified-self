const theme = localStorage.getItem('appTheme');
const followsSystem = !theme || theme === 'System';
const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
const shouldUseDarkTheme = theme === 'Dark' || (followsSystem && prefersDark);

document.body.classList.toggle('dark-theme', shouldUseDarkTheme);

// The packaged Android app shows its native splash mark on the boot screen. WebBackActivity waits for this image.
if (location.origin === 'https://localhost' && /Android/i.test(navigator.userAgent)) {
  document.body.classList.add('qs-android-app');
  window.qsBootMark = new Image();
  window.qsBootMark.src = 'assets/logos/app/logo-mark.png';
}
