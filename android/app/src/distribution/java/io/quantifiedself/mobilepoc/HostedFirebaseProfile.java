package io.quantifiedself.mobilepoc;

import android.content.Context;
import com.google.firebase.appcheck.AppCheckProviderFactory;
import com.google.firebase.appcheck.recaptcha.RecaptchaAppCheckProviderFactory;
import java.io.IOException;
import java.io.InputStream;

final class HostedFirebaseProfile {
    static InputStream openSetup(Context context) throws IOException {
        return context.getAssets().open("hosted-firebase.json");
    }

    static AppCheckProviderFactory appCheckProvider(String recaptchaSiteKey) {
        if (!recaptchaSiteKey.matches("[A-Za-z0-9_-]+")) {
            throw new IllegalArgumentException("Invalid Android reCAPTCHA site key.");
        }
        return RecaptchaAppCheckProviderFactory.getInstance(recaptchaSiteKey);
    }
}
