package io.quantifiedself.mobilepoc;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.WebBackForwardList;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

/** Connects committed Android Back to the packaged app's overlays and WebView history. */
public abstract class WebBackActivity extends BridgeActivity {
    private OnBackPressedCallback webBack;
    private boolean overlayOpen;
    private boolean checkingWebBack;
    private WorkspaceLaunchSource workspaceLaunch;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        Intent launch = getIntent();
        workspaceLaunch = new WorkspaceLaunchSource(isLauncher(launch), isExplicitLink(launch));
        registerPlugin(WebBackPlugin.class);
        registerPlugin(WindowAppearancePlugin.class);
        super.onCreate(savedInstanceState);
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
                        if (hasPreviousAppPage(webView)) {
                            webView.goBack();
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
