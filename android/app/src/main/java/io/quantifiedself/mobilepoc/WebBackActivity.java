package io.quantifiedself.mobilepoc;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.webkit.WebBackForwardList;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

/** Connects committed Android Back to the packaged app's overlays and WebView history. */
public abstract class WebBackActivity extends BridgeActivity {
    private OnBackPressedCallback webBack;
    private boolean overlayOpen;
    private boolean checkingWebBack;
    private WorkspaceLaunchSource workspaceLaunch;
    private final Handler splashTimer = new Handler(Looper.getMainLooper());
    private boolean keepSplash = true;
    private boolean splashExited;

    @Override
    protected void attachBaseContext(Context base) {
        // Android 12+ keeps the app's own night mode; older versions need it before AppCompat attaches.
        AppNightMode.applySavedBeforeAndroid12(base);
        super.attachBaseContext(base);
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        Intent launch = getIntent();
        workspaceLaunch = new WorkspaceLaunchSource(isLauncher(launch), isExplicitLink(launch));
        registerPlugin(WebBackPlugin.class);
        registerPlugin(WindowAppearancePlugin.class);
        // Before super.onCreate: the splash reads the launch theme, which Capacitor then replaces.
        SplashScreen splashScreen = SplashScreen.installSplashScreen(this);
        splashScreen.setKeepOnScreenCondition(() -> keepSplash);
        super.onCreate(savedInstanceState);
        splashScreen.setOnExitAnimationListener(splash -> {
            splash.remove();
            finishSplashExit();
        });
        holdSplashUntilBootScreen();
        workspaceLaunch.finishActivityCreation();
        EdgeToEdge.enable(this);
        webBack = new OnBackPressedCallback(false) {
            @Override
            public void handleOnBackPressed() {
                if (checkingWebBack) return;
                if (bridge == null || !isAppUrl(bridge.getWebView().getUrl())) {
                    useSystemBack();
                    return;
                }

                WebView webView = bridge.getWebView();
                checkingWebBack = true;
                // A cancelled gesture never reaches this callback. The OS gives the IME first refusal.
                webView.evaluateJavascript(
                    "!window.dispatchEvent(new Event('qs-android-back', { cancelable: true }))",
                    consumed -> {
                        checkingWebBack = false;
                        if (isFinishing() || isDestroyed() || "true".equals(consumed)) return;
                        if (isAppUrl(webView.getUrl()) && hasPreviousAppPage(webView)) {
                            // WebView.goBack() can skip the restored list before the first user tap.
                            // Traverse exactly one entry, just like the in-app return link.
                            webView.evaluateJavascript("window.history.back()", null);
                        } else {
                            useSystemBack();
                        }
                    }
                );
            }

            private void useSystemBack() {
                setEnabled(false);
                try {
                    getOnBackPressedDispatcher().onBackPressed();
                } finally {
                    refreshWebBack();
                }
            }
        };
        getOnBackPressedDispatcher().addCallback(this, webBack);
    }

    @Override
    public void onDestroy() {
        keepSplash = false;
        splashTimer.removeCallbacksAndMessages(null);
        super.onDestroy();
    }

    /** Keeps the native splash until the web boot screen shows the same mark in the same place. */
    private void holdSplashUntilBootScreen() {
        splashTimer.postDelayed(this::releaseSplash, SplashHandoff.MAX_WAIT_MS);
        if (bridge == null) {
            releaseSplash();
            return;
        }
        bridge.addWebViewListener(new WebViewListener() {
            @Override
            public void onPageCommitVisible(WebView view, String url) {
                if (splashExited) notifySplashExited(view);
                if (!keepSplash) return;
                // Measure the WebView's gaps in the window rather than reading insets: Capacitor may pad it for
                // system bars and cutouts, or pass the insets through and draw it full screen.
                int[] location = new int[2];
                view.getLocationInWindow(location);
                int bottomGap = view.getRootView().getHeight() - location[1] - view.getHeight();
                float shift = SplashHandoff.shiftCssPx(location[1], bottomGap, getResources().getDisplayMetrics().density);
                waitForBootMark(view, SplashHandoff.script(shift));
            }
        });
    }

    private void waitForBootMark(WebView webView, String script) {
        webView.evaluateJavascript(script, ready -> {
            if (!keepSplash || isFinishing() || isDestroyed()) return;
            if (!"true".equals(ready)) {
                splashTimer.postDelayed(() -> waitForBootMark(webView, script), SplashHandoff.POLL_MS);
                return;
            }
            // Release once the WebView has drawn the shifted mark.
            webView.postVisualStateCallback(0, new WebView.VisualStateCallback() {
                @Override
                public void onComplete(long requestId) {
                    releaseSplash();
                }
            });
        });
    }

    private void notifySplashExited(WebView view) {
        if (isFinishing() || isDestroyed() || !isAppUrl(view.getUrl())) return;
        view.evaluateJavascript(SplashHandoff.releasedScript(), null);
    }

    private void finishSplashExit() {
        if (splashExited || isFinishing() || isDestroyed()) return;
        splashExited = true;
        if (bridge != null) notifySplashExited(bridge.getWebView());
    }

    private void releaseSplash() {
        keepSplash = false;
        splashTimer.removeCallbacksAndMessages(null);
        if (!splashExited) splashTimer.postDelayed(this::finishSplashExit, SplashHandoff.EXIT_SIGNAL_FALLBACK_MS);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        boolean incomingLink = workspaceLaunch.onNewIntent(isExplicitLink(intent));
        if (incomingLink && bridge != null && isAppUrl(bridge.getWebView().getUrl())) {
            // Invalidate a sampled launcher restore before the existing link handler runs. No Intent data crosses here.
            bridge.getWebView().evaluateJavascript("document.dispatchEvent(new Event('qs-android-workspace-link'))", null);
        }
        super.onNewIntent(intent);
    }

    String takeWorkspaceLaunchSource() {
        return workspaceLaunch.take();
    }

    private static boolean isLauncher(Intent intent) {
        if (intent == null || !Intent.ACTION_MAIN.equals(intent.getAction())
            || !intent.hasCategory(Intent.CATEGORY_LAUNCHER) || intent.getData() != null) return false;
        Bundle extras = intent.getExtras();
        return extras == null || (!extras.containsKey("google.message_id") && !extras.containsKey("message_id"));
    }

    private static boolean isExplicitLink(Intent intent) {
        return intent != null && (Intent.ACTION_VIEW.equals(intent.getAction()) || intent.getData() != null);
    }

    void updateWebBack(boolean overlayOpen) {
        this.overlayOpen = overlayOpen;
        refreshWebBack();
    }

    void resetWebBackHistory() {
        bridge.getWebView().clearHistory();
        refreshWebBack();
    }

    private void refreshWebBack() {
        if (webBack == null || bridge == null) return;
        WebView webView = bridge.getWebView();
        // Leave the platform callback selected at the root so Android can preview Home.
        webBack.setEnabled(isAppUrl(webView.getUrl()) && (overlayOpen || hasPreviousAppPage(webView)));
    }

    private boolean hasPreviousAppPage(WebView webView) {
        WebBackForwardList history = webView.copyBackForwardList();
        int previous = history.getCurrentIndex() - 1;
        return previous >= 0 && isAppUrl(history.getItemAtIndex(previous).getUrl());
    }

    private boolean isAppUrl(String url) {
        if (url == null) return false;
        Uri local = Uri.parse(bridge.getLocalUrl());
        Uri candidate = Uri.parse(url);
        return local.getScheme().equals(candidate.getScheme())
            && local.getEncodedAuthority().equals(candidate.getEncodedAuthority());
    }
}
