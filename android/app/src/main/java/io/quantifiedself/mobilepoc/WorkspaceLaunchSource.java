package io.quantifiedself.mobilepoc;

/** An Activity's initial launch classification. It never contains an Intent payload. */
final class WorkspaceLaunchSource {
    private static final String COLD_LAUNCHER = "cold-launcher";
    private static final String EXPLICIT_LINK = "explicit-link";
    private static final String UNKNOWN = "unknown";
    private String source;
    private boolean activityCreated;

    WorkspaceLaunchSource(boolean launcher, boolean explicitLink) {
        source = explicitLink ? EXPLICIT_LINK : launcher ? COLD_LAUNCHER : UNKNOWN;
    }

    void finishActivityCreation() {
        activityCreated = true;
    }

    boolean onNewIntent(boolean explicitLink) {
        // Capacitor forwards the original getIntent() through onNewIntent during super.onCreate().
        if (!activityCreated) return false;
        if (explicitLink) source = EXPLICIT_LINK;
        else if (!EXPLICIT_LINK.equals(source)) source = UNKNOWN;
        return explicitLink;
    }

    String take() {
        String initialSource = source;
        if (COLD_LAUNCHER.equals(initialSource)) source = UNKNOWN;
        return initialSource;
    }
}
