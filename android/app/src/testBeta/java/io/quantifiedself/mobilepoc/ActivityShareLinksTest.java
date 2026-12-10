package io.quantifiedself.mobilepoc;

import static org.junit.Assert.*;

import org.junit.Test;

public class ActivityShareLinksTest {
    private static final String PACKAGE = "io.quantifiedself.app";
    private static final String VIEW = "android.intent.action.VIEW";
    private static final String ORIGIN = "https://beta.quantified-self.io";
    private static final String FIRST = ORIGIN + "/share/event/owner-1/event_1";
    private final ActivityShareLinks links = new ActivityShareLinks();

    @Test
    public void queuesOnlyCanonicalPublicActivityViewIntentsForTheApprovedPackage() {
        assertTrue(links.offer(PACKAGE, VIEW, FIRST));
        assertTrue(links.offer(PACKAGE, VIEW, ORIGIN + "/share/event/owner-1/event%20name"));
        assertFalse(links.offer("io.quantifiedself.mobilepoc.live", VIEW, FIRST));
        assertFalse(links.offer("io.quantifiedself.other", VIEW, FIRST));
        assertFalse(links.offer(PACKAGE, "android.intent.action.MAIN", FIRST));
        assertFalse(links.offer(PACKAGE, VIEW, null));
        for (String invalid : new String[] {
            "http://beta.quantified-self.io/share/event/owner/activity",
            "https://quantified-self.io/share/event/owner/activity",
            "https://other.example/share/event/owner/activity",
            "https://beta.quantified-self.io.other.example/share/event/owner/activity",
            "https://user@beta.quantified-self.io/share/event/owner/activity",
            "https://beta.quantified-self.io:443/share/event/owner/activity",
            ORIGIN + "/share/comparison/owner/activity", ORIGIN + "/user/owner/event/activity",
            ORIGIN + "/__/auth/links", "https://quantified-self-io-beta.web.app/android/provider-return",
            ORIGIN + "/share/event/owner", ORIGIN + "/share/event//activity",
            FIRST + "/extra", FIRST + "/", FIRST + "?redirect=/settings", FIRST + "#details",
            ORIGIN + "/share/event/%2E%2E/activity", ORIGIN + "/share/event/owner/event%2Fnext",
            ORIGIN + "/share/event/owner/event%5Cnext", ORIGIN + "/share/event/owner/event;mode=x",
            ORIGIN + "/share/event/owner/event%00", ORIGIN + "/share/event/owner/event%FF",
            ORIGIN + "/share/event/owner/event%ZZ", FIRST + "\n"
        }) {
            assertFalse(invalid, links.offer(PACKAGE, VIEW, invalid));
        }
        assertEquals(FIRST, links.take());
        assertEquals(ORIGIN + "/share/event/owner-1/event%20name", links.take());
        assertNull(links.take());
    }

    @Test
    public void consumesEachTapOnceIncludingATapOfTheSameUrlWhileWarm() {
        assertTrue(links.offer(PACKAGE, VIEW, FIRST)); // cold, before the bridge is listening
        assertEquals(FIRST, links.take());
        assertNull(links.take()); // listener registration or Activity recreation

        assertTrue(links.offer(PACKAGE, VIEW, FIRST)); // a fresh warm delivery of the same URL
        assertEquals(FIRST, links.take());
        assertNull(links.take()); // repeated notification or launcher return
    }

    @Test
    public void permitsOnlyRejectedVariantsInTheActivityNamespaceToFallBackToTheBrowser() {
        assertTrue(ActivityShareLinks.isBrowserFallback(PACKAGE, VIEW, FIRST + "/extra"));
        assertFalse(ActivityShareLinks.isBrowserFallback(PACKAGE, VIEW, ORIGIN + "/user/owner/event/private"));
        assertFalse(ActivityShareLinks.isBrowserFallback(PACKAGE, VIEW, ORIGIN + "/share/comparison/owner/event"));
        assertFalse(ActivityShareLinks.isBrowserFallback(PACKAGE, VIEW, "https://unrelated.example/share/event/owner/event"));
    }
}
