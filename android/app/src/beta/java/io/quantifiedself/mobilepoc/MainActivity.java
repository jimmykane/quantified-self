package io.quantifiedself.mobilepoc;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;
import com.capacitorjs.plugins.pushnotifications.PushNotificationsPlugin;

public class MainActivity extends BridgeActivity {
    private Uri pendingEmailLink;
    private Uri pendingProviderReturn;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(HostedFirebasePlugin.class);
        registerPlugin(PushNotificationsPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }

    static boolean isEmailSignInLink(Intent intent) {
        return isAppLink(intent, "quantified-self-io.firebaseapp.com", "/__/auth/links");
    }

    static boolean isProviderReturnLink(Intent intent) {
        return isAppLink(intent, "quantified-self-io-beta.web.app", "/android/provider-return");
    }

    private static boolean isAppLink(Intent intent, String host, String path) {
        Uri uri = intent == null ? null : intent.getData();
        return uri != null && Intent.ACTION_VIEW.equals(intent.getAction())
            && "https".equals(uri.getScheme())
            && host.equals(uri.getEncodedAuthority())
            && path.equals(uri.getEncodedPath());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        if (isEmailSignInLink(intent)) {
            pendingEmailLink = intent.getData();
            setIntent(intent);
        } else if (isProviderReturnLink(intent)) {
            pendingProviderReturn = intent.getData();
            setIntent(intent);
        }
        super.onNewIntent(intent);
    }

    String takeEmailSignInLink() {
        Uri link = pendingEmailLink;
        pendingEmailLink = null;
        return consumeAppLink(link);
    }

    String takeProviderReturnLink() {
        Uri link = pendingProviderReturn;
        pendingProviderReturn = null;
        return consumeAppLink(link);
    }

    private String consumeAppLink(Uri link) {
        // Avoid replaying an already delivered link after Activity recreation.
        if (link != null && link.equals(getIntent().getData())) getIntent().setData(null);
        return link == null ? null : link.toString();
    }
}
