package io.quantifiedself.mobilepoc;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ComponentName;
import android.content.Intent;
import android.os.Bundle;

/** Validates the external delivery without adding the URL to the reusable launcher task. */
public final class ActivityShareLinkActivity extends Activity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        try {
            Intent incoming = getIntent();
            if (savedInstanceState != null || (incoming.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) {
                return;
            }
            String pkg = getPackageName();
            String action = incoming.getAction();
            String link = incoming.getDataString();
            if (ActivityShareLinks.inbox.offer(pkg, action, link)) {
                startActivity(new Intent(this, MainActivity.class).setAction(ActivityShareLinks.AVAILABLE)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            } else if (ActivityShareLinks.isBrowserFallback(pkg, action, link)) {
                // The manifest glob cannot enforce the URI grammar. Leave rejected variants on the web,
                // excluding our components so the chooser cannot deliver the URL back to this Activity.
                Intent web = new Intent(Intent.ACTION_VIEW, incoming.getData()).addCategory(Intent.CATEGORY_BROWSABLE);
                startActivity(Intent.createChooser(web, null).putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS,
                    new ComponentName[] { getComponentName(), new ComponentName(this, MainActivity.class) }));
            }
        } catch (ActivityNotFoundException ignored) {
            // No browser can handle the fallback. Do not send an invalid link to the app.
        } finally {
            finish();
        }
    }
}