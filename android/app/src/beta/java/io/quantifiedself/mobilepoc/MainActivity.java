package io.quantifiedself.mobilepoc;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;
import com.capacitorjs.plugins.pushnotifications.PushNotificationsPlugin;

public class MainActivity extends BridgeActivity {
    private Uri pendingEmailLink;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(HostedFirebasePlugin.class);
        registerPlugin(PushNotificationsPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }

    static boolean isEmailSignInLink(Intent intent) {
        Uri uri = intent == null ? null : intent.getData();
        return uri != null && Intent.ACTION_VIEW.equals(intent.getAction())
            && "https".equals(uri.getScheme())
            && "quantified-self-io.firebaseapp.com".equals(uri.getEncodedAuthority())
            && "/__/auth/links".equals(uri.getEncodedPath());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        if (isEmailSignInLink(intent)) {
            pendingEmailLink = intent.getData();
            setIntent(intent);
        }
        super.onNewIntent(intent);
    }

    String takeEmailSignInLink() {
        Uri link = pendingEmailLink;
        pendingEmailLink = null;
        // Avoid replaying an already delivered link after Activity recreation.
        if (link != null && link.equals(getIntent().getData())) getIntent().setData(null);
        return link == null ? null : link.toString();
    }
}
