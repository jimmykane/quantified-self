package io.quantifiedself.mobilepoc;

import android.app.UiModeManager;
import android.content.Context;
import android.content.res.Configuration;
import android.content.res.Resources;
import android.os.Build;
import androidx.appcompat.app.AppCompatDelegate;

/**
 * Keeps Android's light/dark mode in step with the theme chosen in the web app, so the
 * native splash on the next launch matches the boot screen. Android 12+ stores the
 * per-app mode itself; older versions read the saved value before the activity attaches.
 */
final class AppNightMode {
    static final String SYSTEM = "system";
    static final String LIGHT = "light";
    static final String DARK = "dark";

    private static final String PREFERENCES = "qs_app_theme";
    private static final String KEY = "night_mode";

    private AppNightMode() {}

    static String normalize(String mode) {
        if (SYSTEM.equals(mode) || LIGHT.equals(mode) || DARK.equals(mode)) return mode;
        return null;
    }

    static int uiModeManagerMode(String mode) {
        if (LIGHT.equals(mode)) return UiModeManager.MODE_NIGHT_NO;
        if (DARK.equals(mode)) return UiModeManager.MODE_NIGHT_YES;
        return UiModeManager.MODE_NIGHT_AUTO;
    }

    static int appCompatMode(String mode) {
        if (LIGHT.equals(mode)) return AppCompatDelegate.MODE_NIGHT_NO;
        if (DARK.equals(mode)) return AppCompatDelegate.MODE_NIGHT_YES;
        return AppCompatDelegate.MODE_NIGHT_FOLLOW_SYSTEM;
    }

    /** Saves the mode and, on Android 12+, applies it now; Android persists it for the splash. */
    static void set(Context context, String mode) {
        context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE).edit().putString(KEY, mode).apply();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            UiModeManager uiModeManager = context.getSystemService(UiModeManager.class);
            if (uiModeManager != null) uiModeManager.setApplicationNightMode(uiModeManagerMode(mode));
        }
    }

    /**
     * Whether the phone itself is in dark mode. The app's own resources report the forced per-app mode on Android
     * 12+, and the WebView's prefers-color-scheme can follow that, so the web app asks here when it follows System.
     */
    static boolean isSystemDark() {
        return isNight(Resources.getSystem().getConfiguration().uiMode);
    }

    static boolean isNight(int uiMode) {
        return (uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
    }

    /** Before Android 12, applies the saved mode; call before the activity attaches its context. */
    static void applySavedBeforeAndroid12(Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) return;
        String mode = normalize(context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE).getString(KEY, SYSTEM));
        AppCompatDelegate.setDefaultNightMode(appCompatMode(mode));
    }
}
