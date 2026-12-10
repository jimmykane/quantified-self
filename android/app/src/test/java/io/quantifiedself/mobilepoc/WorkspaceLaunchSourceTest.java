package io.quantifiedself.mobilepoc;

import org.junit.Test;

import static org.junit.Assert.assertEquals;

public class WorkspaceLaunchSourceTest {
    @Test
    public void capacitorReplayDuringActivityCreationIsNotANewLaunch() {
        WorkspaceLaunchSource source = new WorkspaceLaunchSource(true, false);
        source.onNewIntent(false);
        assertEquals("cold-launcher", source.take());
    }

    @Test
    public void onlyAnInitialLauncherIntentMakesWorkspaceRestoreEligible() {
        WorkspaceLaunchSource source = new WorkspaceLaunchSource(false, false);
        source.finishActivityCreation();
        source.onNewIntent(false);
        assertEquals("unknown", source.take());
        assertEquals("cold-launcher", new WorkspaceLaunchSource(true, false).take());
    }

    @Test
    public void anExplicitLinkWinsEvenAfterAnotherLauncherIntent() {
        WorkspaceLaunchSource source = new WorkspaceLaunchSource(true, false);
        source.finishActivityCreation();
        source.onNewIntent(true);
        source.onNewIntent(false);
        assertEquals("explicit-link", source.take());
        assertEquals("explicit-link", new WorkspaceLaunchSource(false, true).take());
    }

    @Test
    public void aLiveActivityCannotReclassifyAWebViewReloadAsAColdLaunch() {
        WorkspaceLaunchSource source = new WorkspaceLaunchSource(true, false);
        source.finishActivityCreation();
        source.onNewIntent(false);
        assertEquals("unknown", source.take());
    }

    @Test
    public void aColdLaunchCanOnlyBeConsumedOnceAcrossWebViewBootstraps() {
        WorkspaceLaunchSource source = new WorkspaceLaunchSource(true, false);
        assertEquals("cold-launcher", source.take());
        assertEquals("unknown", source.take());
    }
}
