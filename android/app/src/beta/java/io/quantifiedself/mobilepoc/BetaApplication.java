package io.quantifiedself.mobilepoc;

import android.app.Application;
import android.util.Log;
import com.google.firebase.FirebaseApp;
import java.io.File;
import java.io.IOException;
import org.json.JSONException;

public final class BetaApplication extends Application {
    @Override
    public void onCreate() {
        super.onCreate();
        // FCM can start this process to show a notification before any Activity exists.
        File setup = new File(getFilesDir(), "hosted-firebase.json");
        if (!setup.isFile()) return;
        try {
            var provisioning = HostedFirebasePlugin.Provisioning.read(setup);
            FirebaseApp.initializeApp(this, provisioning.firebaseOptions());
        } catch (IOException | JSONException | IllegalStateException error) {
            Log.w("QuantifiedSelf", "Android Firebase messaging setup unavailable.");
        }
    }
}
