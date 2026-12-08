package io.quantifiedself.mobilepoc;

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

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(WebBackPlugin.class);
        registerPlugin(WindowAppearancePlugin.class);
        super.onCreate(savedInstanceState);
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
