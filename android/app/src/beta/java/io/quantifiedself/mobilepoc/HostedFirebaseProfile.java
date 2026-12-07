package io.quantifiedself.mobilepoc;

import android.content.Context;
import com.google.firebase.appcheck.AppCheckProviderFactory;
import com.google.firebase.appcheck.debug.DebugAppCheckProviderFactory;
import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;

final class HostedFirebaseProfile {
    static InputStream openSetup(Context context) throws IOException {
        return Files.newInputStream(context.getFilesDir().toPath().resolve("hosted-firebase.json"));
    }

    static AppCheckProviderFactory appCheckProvider(String recaptchaSiteKey) {
        return DebugAppCheckProviderFactory.getInstance();
    }
}
