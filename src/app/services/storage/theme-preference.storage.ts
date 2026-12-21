import { type AppThemePreference, isAppThemePreference } from '../../models/app-theme-preference.type';

const THEME_KEY = 'appTheme';

// Both the browser entry point and the theme service run before the homepage is interactive.
export function readStoredThemePreference(): AppThemePreference | null {
  try {
    const preference = localStorage.getItem(THEME_KEY);

    return isAppThemePreference(preference) ? preference : null;
  } catch {
    return null;
  }
}

export function storeThemePreference(preference: AppThemePreference): void {
  try {
    localStorage.setItem(THEME_KEY, preference);
  } catch { /* Apply the theme even if the browser cannot remember it. */ }
}
