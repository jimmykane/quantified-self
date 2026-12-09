package io.quantifiedself.mobilepoc;

import android.content.Context;
import android.content.Intent;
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
import com.google.android.gms.tasks.Task;
import com.google.firebase.FirebaseApp;
import com.google.firebase.FirebaseOptions;
import com.google.firebase.auth.AuthResult;
import com.google.firebase.auth.FirebaseAuth;
import com.google.firebase.auth.FirebaseAuthException;
import com.google.firebase.auth.FirebaseAuthUserCollisionException;
import com.google.firebase.auth.OAuthCredential;
import com.google.firebase.auth.OAuthProvider;
import com.google.firebase.messaging.FirebaseMessaging;
import com.google.firebase.appcheck.FirebaseAppCheck;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import org.json.JSONException;
import org.json.JSONObject;

@CapacitorPlugin(name = "HostedFirebase")
public final class HostedFirebasePlugin extends Plugin {
    private static final String PROJECT = "quantified-self-io";
    private static final String APP_NAME = "qs-android-hosted";
    private static final String AUTH_DOMAIN = "beta.quantified-self.io";
    private Provisioning provisioning;

    record Provisioning(String appId, String apiKey, String clientId, String recaptchaSiteKey) {
        static Provisioning read(Context context) throws IOException, JSONException {
            StringBuilder contents = new StringBuilder();
            try (BufferedReader reader = new BufferedReader(new InputStreamReader(
                    HostedFirebaseProfile.openSetup(context), StandardCharsets.UTF_8))) {
                for (String line; (line = reader.readLine()) != null;) {
                    contents.append(line);
                }
            }
            JSONObject json = new JSONObject(contents.toString());
            String app = json.getString("androidAppId");
            String key = json.getString("androidApiKey");
            String client = json.getString("googleServerClientId");
            if (!PROJECT.equals(json.getString("projectId"))
                || !app.matches("1:242713487388:android:[a-f0-9]+")
                || !key.matches("AIza[0-9A-Za-z_-]{35}")
                || !client.matches("242713487388-[0-9a-z]+\\.apps\\.googleusercontent\\.com")) {
                throw new JSONException("Invalid Android Firebase setup.");
            }
            return new Provisioning(app, key, client, json.optString("recaptchaSiteKey"));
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
        // Capacitor plugin methods must reach the UI thread before reading the WebView.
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
                provisioning = Provisioning.read(getContext());
            }
            return true;
        } catch (IOException | JSONException error) {
            call.reject("Android Firebase setup required.", "android-beta/setup-required");
            return false;
        }
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        if (MainActivity.isEmailSignInLink(intent)) {
            notifyListeners("emailSignInLinkAvailable", new JSObject(), true);
        } else if (MainActivity.isProviderReturnLink(intent)) {
            notifyListeners("providerReturnLinkAvailable", new JSObject(), true);
        } else if (ActivityShareLinks.AVAILABLE.equals(intent.getAction())) {
            // The inbox retains the delivery; only signal live listeners here.
            notifyListeners("activityShareLinkAvailable", new JSObject());
        }
    }

    @PluginMethod
    public void appPackageName(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (!allowFromApp(call)) return;
            JSObject result = new JSObject();
            result.put("packageName", getContext().getPackageName());
            call.resolve(result);
        });
    }

    @PluginMethod
    public void takeEmailSignInLink(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (!allowFromApp(call)) return;
            String link = ((MainActivity) getActivity()).takeEmailSignInLink();
            JSObject result = new JSObject();
            if (link != null) result.put("link", link);
            call.resolve(result);
        });
    }

    @PluginMethod
    public void takeProviderReturnLink(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (!allowFromApp(call)) return;
            String link = ((MainActivity) getActivity()).takeProviderReturnLink();
            JSObject result = new JSObject();
            if (link != null) result.put("link", link);
            call.resolve(result);
        });
    }

    @PluginMethod
    public void takeActivityShareLink(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (!allowFromApp(call)) return;
            String link = ActivityShareLinks.inbox.take();
            JSObject result = new JSObject();
            if (link != null) result.put("link", link);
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
            JSObject result = new JSObject();
            result.put("idToken", token);
            call.resolve(result);
        } catch (JSONException | IllegalArgumentException error) {
            call.reject("Google sign-in returned an invalid credential.", "android-beta/google-unavailable");
        }
    }

    @PluginMethod
    public void signInWithGitHub(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (!requireSetup(call)) return;
            try {
                FirebaseAuth auth = FirebaseAuth.getInstance(getOrInitializeHostedApp());
                auth.setCustomAuthDomain(AUTH_DOMAIN);
                Task<AuthResult> result = auth.getPendingAuthResult();
                if (result == null && Boolean.TRUE.equals(call.getBoolean("resumeOnly"))) {
                    if (auth.getCurrentUser() != null) auth.signOut();
                    call.resolve();
                    return;
                }
                if (result == null) {
                    OAuthProvider provider = OAuthProvider.newBuilder("github.com", auth).build();
                    result = auth.startActivityForSignInWithProvider(getActivity(), provider);
                }
                result.addOnCompleteListener(task -> finishGitHubSignIn(auth, task, call));
            } catch (IllegalStateException | IllegalArgumentException error) {
                call.reject("GitHub sign-in is unavailable on this device.", "android-beta/github-unavailable");
            }
        });
    }

    private void finishGitHubSignIn(FirebaseAuth auth, Task<AuthResult> task, PluginCall call) {
        // The WebView owns the app session. Native OAuth only obtains the provider credential.
        auth.signOut();
        if (!allowFromApp(call)) return;
        var result = task.isSuccessful() ? task.getResult() : null;
        var failure = task.getException();
        var credential = result != null ? result.getCredential()
            : failure instanceof FirebaseAuthUserCollisionException collision ? collision.getUpdatedCredential() : null;
        if (credential instanceof OAuthCredential github && "github.com".equals(github.getProvider())) {
            String accessToken = github.getAccessToken();
            if (accessToken != null && !accessToken.isBlank()) {
                JSObject response = new JSObject();
                response.put("accessToken", accessToken);
                call.resolve(response);
                return;
            }
        }
        if (task.isCanceled() || (failure instanceof FirebaseAuthException authError
                && "ERROR_WEB_CONTEXT_CANCELED".equals(authError.getErrorCode()))) {
            call.reject("GitHub sign-in cancelled.", "android-beta/cancelled");
        } else if (failure instanceof FirebaseAuthUserCollisionException) {
            call.reject("Sign in with the method already linked to this account.", "auth/account-exists-with-different-credential");
        } else {
            call.reject("GitHub sign-in could not finish.", "android-beta/github-unavailable");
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
                FirebaseAppCheck.getInstance(getOrInitializeHostedApp()).getAppCheckToken(forceRefresh).addOnCompleteListener(task -> {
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
        getActivity().runOnUiThread(() -> {
            if (!allowFromApp(call)) return;
            JSObject result = new JSObject();
            result.put("allowed", NotificationManagerCompat.from(getContext()).areNotificationsEnabled());
            call.resolve(result);
        });
    }

    @SuppressWarnings("deprecation") // The packaged SDK's token API also backs the Capacitor plugin.
    @PluginMethod
    public void notificationToken(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (!requireSetup(call)) return;
            try {
                FirebaseMessaging.getInstance().getToken().addOnCompleteListener(ContextCompat.getMainExecutor(getContext()), task -> {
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
        });
    }

    @SuppressWarnings("deprecation")
    @PluginMethod
    public void revokeNotificationToken(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (!requireSetup(call)) return;
            try {
                FirebaseMessaging messaging = FirebaseMessaging.getInstance();
                messaging.setAutoInitEnabled(false);
                // The Capacitor unregister promise resolves before FCM confirms deletion.
                messaging.deleteToken().addOnCompleteListener(ContextCompat.getMainExecutor(getContext()), task -> {
                    if (!allowFromApp(call)) return;
                    if (task.isSuccessful()) call.resolve();
                    else call.reject("Could not revoke Android notifications.");
                });
            } catch (IllegalStateException | IllegalArgumentException error) {
                call.reject("Could not revoke Android notifications.");
            }
        });
    }

    private FirebaseApp getOrInitializeHostedApp() {
        // A recreated Activity can create a new plugin while the process still owns its Firebase app.
        for (FirebaseApp app : FirebaseApp.getApps(getContext())) {
            if (APP_NAME.equals(app.getName())) {
                return app;
            }
        }
        var appCheckProvider = HostedFirebaseProfile.appCheckProvider(provisioning.recaptchaSiteKey());
        FirebaseApp app = FirebaseApp.initializeApp(getContext(), provisioning.firebaseOptions(), APP_NAME);
        FirebaseAppCheck.getInstance(app).installAppCheckProviderFactory(appCheckProvider);
        return app;
    }
}
