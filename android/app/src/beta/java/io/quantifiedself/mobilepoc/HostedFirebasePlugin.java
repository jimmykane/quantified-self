package io.quantifiedself.mobilepoc;

import android.net.Uri;
import android.util.Base64;
import androidx.core.content.ContextCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.credentials.ClearCredentialStateRequest;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.CustomCredential;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.exceptions.ClearCredentialException;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import androidx.credentials.exceptions.GetCredentialException;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;
import com.google.firebase.FirebaseApp;
import com.google.firebase.FirebaseOptions;
import com.google.firebase.messaging.FirebaseMessaging;
import com.google.firebase.appcheck.FirebaseAppCheck;
import com.google.firebase.appcheck.debug.DebugAppCheckProviderFactory;
import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.SecureRandom;
import org.json.JSONException;
import org.json.JSONObject;

@CapacitorPlugin(name = "HostedFirebase")
public final class HostedFirebasePlugin extends Plugin {
    private static final String PROJECT = "quantified-self-io";
    private static final String APP_NAME = "qs-android-hosted";
    private Provisioning provisioning;

    record Provisioning(String appId, String apiKey, String clientId, String uid, String subject) {
        static Provisioning read(File file) throws IOException, JSONException {
            JSONObject json = new JSONObject(new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8));
            String app = json.getString("androidAppId");
            String key = json.getString("androidApiKey");
            String client = json.getString("googleServerClientId");
            String uid = json.getString("expectedFirebaseUid");
            String subject = json.getString("expectedGoogleSubject");
            if (!PROJECT.equals(json.getString("projectId"))
                || !app.matches("1:242713487388:android:[a-f0-9]+")
                || !key.matches("AIza[0-9A-Za-z_-]{35}")
                || !client.matches("242713487388-[0-9a-z]+\\.apps\\.googleusercontent\\.com")
                || !uid.matches("[0-9A-Za-z_-]{1,128}")
                || !subject.matches("[0-9]{1,64}")) {
                throw new JSONException("Invalid Android Firebase setup.");
            }
            return new Provisioning(app, key, client, uid, subject);
        }

        FirebaseOptions firebaseOptions() {
            return new FirebaseOptions.Builder()
                .setApplicationId(appId)
                .setApiKey(apiKey)
                .setProjectId(PROJECT)
                .setGcmSenderId(appId.split(":")[1])
                .build();
        }
    }

    private boolean allowFromApp(PluginCall call) {
        String currentUrl = getBridge().getWebView().getUrl();
        Uri uri = currentUrl == null ? null : Uri.parse(currentUrl);
        if (uri != null && "https".equals(uri.getScheme()) && "localhost".equals(uri.getAuthority())) return true;
        call.reject("Android sign-in is available inside the app.", "android-beta/origin");
        return false;
    }

    private boolean requireSetup(PluginCall call) {
        if (!allowFromApp(call)) return false;
        try {
            if (provisioning == null) {
                provisioning = Provisioning.read(new File(getContext().getFilesDir(), "hosted-firebase.json"));
            }
            return true;
        } catch (IOException | JSONException error) {
            call.reject("Android Firebase setup required.", "android-beta/setup-required");
            return false;
        }
    }

    @PluginMethod
    public void getConfiguration(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (!requireSetup(call)) return;
            JSObject result = new JSObject();
            result.put("expectedFirebaseUid", provisioning.uid());
            call.resolve(result);
        });
    }

    @PluginMethod
    public void signInWithGoogle(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (!requireSetup(call)) return;
            byte[] challenge = new byte[32];
            new SecureRandom().nextBytes(challenge);
            String nonce = Base64.encodeToString(challenge, Base64.URL_SAFE | Base64.NO_PADDING | Base64.NO_WRAP);
            GetCredentialRequest request = new GetCredentialRequest.Builder()
                .addCredentialOption(new GetSignInWithGoogleOption.Builder(provisioning.clientId()).setNonce(nonce).build())
                .build();
            CredentialManager.create(getContext()).getCredentialAsync(
                getActivity(), request, null, ContextCompat.getMainExecutor(getContext()),
                new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                    @Override
                    public void onResult(GetCredentialResponse response) {
                        if (allowFromApp(call)) acceptCredential(response, nonce, call);
                    }

                    @Override
                    public void onError(GetCredentialException error) {
                        if (error instanceof GetCredentialCancellationException) {
                            call.reject("Google sign-in cancelled.", "android-beta/cancelled");
                        } else {
                            call.reject("Google sign-in could not start on this device.", "android-beta/google-unavailable");
                        }
                    }
                });
        });
    }

    private void acceptCredential(GetCredentialResponse response, String nonce, PluginCall call) {
        if (!(response.getCredential() instanceof CustomCredential credential)
            || !GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(credential.getType())) {
            call.reject("Choose your Google account to sign in.", "android-beta/google-unavailable");
            return;
        }
        try {
            String token = GoogleIdTokenCredential.createFrom(credential.getData()).getIdToken();
            String[] parts = token.split("\\.");
            if (parts.length != 3) throw new JSONException("Malformed Google credential.");
            JSONObject claims = new JSONObject(new String(Base64.decode(parts[1], Base64.URL_SAFE), StandardCharsets.UTF_8));
            if (!nonce.equals(claims.optString("nonce")) || !provisioning.clientId().equals(claims.optString("aud"))) {
                throw new JSONException("Unexpected Google credential.");
            }
            if (!provisioning.subject().equals(claims.optString("sub"))) {
                call.reject("Choose the Google account linked to this build.", "android-beta/account-mismatch");
                return;
            }
            JSObject result = new JSObject();
            result.put("idToken", token);
            call.resolve(result);
        } catch (JSONException | IllegalArgumentException error) {
            call.reject("Google sign-in returned an invalid credential.", "android-beta/google-unavailable");
        }
    }

    @PluginMethod
    public void clearGoogleSession(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (!allowFromApp(call)) return;
            CredentialManager.create(getContext()).clearCredentialStateAsync(
                new ClearCredentialStateRequest(), null, ContextCompat.getMainExecutor(getContext()),
                new CredentialManagerCallback<Void, ClearCredentialException>() {
                    @Override
                    public void onResult(Void unused) { call.resolve(); }

                    @Override
                    public void onError(ClearCredentialException error) {
                        call.reject("Could not reset the Google account chooser.", "android-beta/clear-failed");
                    }
                });
        });
    }

    @PluginMethod
    public void appCheckToken(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (!requireSetup(call)) return;
            try {
                boolean forceRefresh = Boolean.TRUE.equals(call.getBoolean("forceRefresh"));
                getOrInitializeAppCheck().getAppCheckToken(forceRefresh).addOnCompleteListener(task -> {
                    if (!allowFromApp(call)) return;
                    if (!task.isSuccessful() || task.getResult() == null) {
                        call.reject("This device could not verify with Firebase App Check.", "android-beta/app-check");
                        return;
                    }
                    JSObject result = new JSObject();
                    result.put("token", task.getResult().getToken());
                    result.put("expireTimeMillis", task.getResult().getExpireTimeMillis());
                    call.resolve(result);
                });
            } catch (IllegalStateException | IllegalArgumentException error) {
                call.reject("This device could not verify with Firebase App Check.", "android-beta/app-check");
            }
        });
    }

    @PluginMethod
    public void notificationsAllowed(PluginCall call) {
        if (!allowFromApp(call)) return;
        JSObject result = new JSObject();
        result.put("allowed", NotificationManagerCompat.from(getContext()).areNotificationsEnabled());
        call.resolve(result);
    }

    @SuppressWarnings("deprecation") // The packaged SDK's token API also backs the Capacitor plugin.
    @PluginMethod
    public void notificationToken(PluginCall call) {
        if (!requireSetup(call)) return;
        try {
            FirebaseMessaging.getInstance().getToken().addOnCompleteListener(task -> {
                if (!allowFromApp(call)) return;
                if (!task.isSuccessful() || task.getResult() == null) {
                    call.reject("Could not register Android notifications.");
                    return;
                }
                JSObject result = new JSObject();
                result.put("token", task.getResult());
                call.resolve(result);
            });
        } catch (IllegalStateException | IllegalArgumentException error) {
            call.reject("Could not register Android notifications.");
        }
    }

    @SuppressWarnings("deprecation")
    @PluginMethod
    public void revokeNotificationToken(PluginCall call) {
        if (!requireSetup(call)) return;
        try {
            FirebaseMessaging messaging = FirebaseMessaging.getInstance();
            messaging.setAutoInitEnabled(false);
            // The Capacitor unregister promise resolves before FCM confirms deletion.
            messaging.deleteToken().addOnCompleteListener(task -> {
                if (!allowFromApp(call)) return;
                if (task.isSuccessful()) call.resolve();
                else call.reject("Could not revoke Android notifications.");
            });
        } catch (IllegalStateException | IllegalArgumentException error) {
            call.reject("Could not revoke Android notifications.");
        }
    }

    private FirebaseAppCheck getOrInitializeAppCheck() {
        // A recreated Activity can create a new plugin while the process still owns its Firebase app.
        for (FirebaseApp app : FirebaseApp.getApps(getContext())) {
            if (APP_NAME.equals(app.getName())) {
                return FirebaseAppCheck.getInstance(app);
            }
        }
        FirebaseApp app = FirebaseApp.initializeApp(getContext(), provisioning.firebaseOptions(), APP_NAME);
        FirebaseAppCheck appCheck = FirebaseAppCheck.getInstance(app);
        appCheck.installAppCheckProviderFactory(DebugAppCheckProviderFactory.getInstance());
        return appCheck;
    }
}
