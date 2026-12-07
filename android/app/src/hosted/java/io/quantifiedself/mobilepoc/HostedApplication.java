package io.quantifiedself.mobilepoc;

import android.app.Application;
import android.util.Log;
import com.google.firebase.FirebaseApp;
import java.io.IOException;
import org.json.JSONException;

public final class HostedApplication extends Application {
    @Override
    public void onCreate() {
        super.onCreate();
        // FCM can start this process to show a notification before any Activity exists.
        try {
            var provisioning = HostedFirebasePlugin.Provisioning.read(this);
            FirebaseApp.initializeApp(this, provisioning.firebaseOptions());
        } catch (java.io.FileNotFoundException | java.nio.file.NoSuchFileException error) {
            // A beta installation may still be waiting for device provisioning.
        } catch (IOException | JSONException | IllegalStateException error) {
            Log.w("QuantifiedSelf", "Android Firebase messaging setup unavailable.");
        }
    }
}
