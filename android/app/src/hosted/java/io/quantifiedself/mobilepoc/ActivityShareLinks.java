package io.quantifiedself.mobilepoc;

import java.net.URI;
import java.util.ArrayDeque;
import java.util.regex.Pattern;

/** A process-local inbox. Never put shared destinations in the launcher Intent or saved state. */
final class ActivityShareLinks {
    static final String AVAILABLE = "io.quantifiedself.mobilepoc.ACTIVITY_SHARE_LINK_AVAILABLE";
    static final ActivityShareLinks inbox = new ActivityShareLinks();
    private static final String PACKAGE = "io.quantifiedself.app";
    private static final String VIEW = "android.intent.action.VIEW";
    private static final String HOST = "beta.quantified-self.io";
    private static final String PREFIX = "/share/event/";
    // Match canonical encodeURIComponent output before decoding and checking each ID.
    private static final String ID = "(?:[A-Za-z0-9._~!'()*-]|%[0-9A-F]{2})+";
    private static final Pattern PATH = Pattern.compile(PREFIX + ID + "/" + ID);
    private static final Pattern INVALID_ID = Pattern.compile("[/\\\\\\p{Cc}\\uFFFD]");
    private final ArrayDeque<String> pending = new ArrayDeque<>();

    boolean offer(String packageName, String action, String link) {
        URI uri = candidate(packageName, action, link);
        if (uri == null || uri.getRawQuery() != null || uri.getRawFragment() != null
            || !PATH.matcher(uri.getRawPath()).matches()) return false;
        String[] segments = uri.getPath().substring(PREFIX.length()).split("/", -1);
        if (segments.length != 2 || !validId(segments[0]) || !validId(segments[1])) return false;
        pending.addLast(link);
        return true;
    }

    static boolean isBrowserFallback(String packageName, String action, String link) {
        return candidate(packageName, action, link) != null;
    }

    private static URI candidate(String packageName, String action, String link) {
        if (!PACKAGE.equals(packageName) || !VIEW.equals(action) || link == null) return null;
        try {
            URI uri = URI.create(link);
            return "https".equals(uri.getScheme()) && HOST.equals(uri.getRawAuthority())
                && uri.getRawPath() != null && uri.getRawPath().startsWith(PREFIX) ? uri : null;
        } catch (IllegalArgumentException malformed) {
            return null;
        }
    }

    private static boolean validId(String id) {
        return !id.trim().isEmpty() && !id.equals(".") && !id.equals("..") && !INVALID_ID.matcher(id).find();
    }

    String take() {
        return pending.pollFirst();
    }
}
