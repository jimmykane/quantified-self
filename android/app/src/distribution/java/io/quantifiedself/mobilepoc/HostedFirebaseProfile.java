package io.quantifiedself.mobilepoc;

import android.content.Context;
import com.google.firebase.appcheck.AppCheckProviderFactory;
import com.google.firebase.appcheck.playintegrity.PlayIntegrityAppCheckProviderFactory;
import java.io.IOException;
import java.io.InputStream;

final class HostedFirebaseProfile {
    static InputStream openSetup(Context context) throws IOException {
        return context.getAssets().open("hosted-firebase.json");
    }

    static AppCheckProviderFactory appCheckProvider() {
        return PlayIntegrityAppCheckProviderFactory.getInstance();
    }
}
