package io.quantifiedself.mobilepoc;

import org.junit.Test;

import static org.junit.Assert.assertEquals;

public class SplashHandoffTest {
    @Test
    public void webMarkMovesUpByHalfTheExtraTopInset() {
        // 136px status bar and 63px navigation bar at density 2.625.
        assertEquals(-13.90f, SplashHandoff.shiftCssPx(136, 63, 2.625f), 0.01f);
    }

    @Test
    public void equalOrMissingInsetsNeedNoShift() {
        assertEquals(0f, SplashHandoff.shiftCssPx(48, 48, 2f), 0f);
        assertEquals(0f, SplashHandoff.shiftCssPx(136, 63, 0f), 0f);
    }

    @Test
    public void scriptSetsTheShiftWithADotDecimalAndChecksTheMark() {
        String script = SplashHandoff.script(-13.9f);
        assertEquals(true, script.contains("'--qs-android-splash-shift','-13.90px'"));
        // Not ready before theme-init.js has created the image.
        assertEquals(true, script.contains("return !!window.qsBootMark&&window.qsBootMark.complete;"));
    }

    @Test
    public void releaseScriptAllowsTheCompleteWebStartupLayoutToCenter() {
        assertEquals("document.documentElement.classList.add('qs-android-splash-released')", SplashHandoff.releasedScript());
    }
}
