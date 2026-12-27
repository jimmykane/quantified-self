package io.quantifiedself.mobilepoc;

import java.util.Locale;

/** Lines up the web boot screen's mark with the native splash icon before the splash is released. */
final class SplashHandoff {
    /** Longest time the native splash waits for the web boot screen. */
    static final long MAX_WAIT_MS = 3000;
    static final long POLL_MS = 50;
    /** Some resumed activity launches have no splash exit view. */
    static final long EXIT_SIGNAL_FALLBACK_MS = 300;

    private SplashHandoff() {}

    /**
     * Android centres the splash icon in the whole window, while the WebView may leave gaps for the system bars. The
     * web mark moves by half the difference so both are drawn in the same place.
     */
    static float shiftCssPx(int topGapPx, int bottomGapPx, float density) {
        if (density <= 0) return 0;
        return (bottomGapPx - topGapPx) / 2f / density;
    }

    /**
     * Sets the shift and reports whether the boot screen's mark image is ready to paint. Not ready until
     * theme-init.js has created the image, so an early call keeps polling instead of releasing the splash.
     */
    static String script(float shiftCssPx) {
        return String.format(Locale.ROOT,
            "(function(){if(document.body)document.body.style.setProperty('--qs-android-splash-shift','%.2fpx');"
                + "return !!window.qsBootMark&&window.qsBootMark.complete;})()",
            shiftCssPx);
    }

    /** The native icon is gone; the WebView can now center the complete startup presentation. */
    static String releasedScript() {
        return "document.documentElement.classList.add('qs-android-splash-released')";
    }
}
