package io.quantifiedself.mobilepoc;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.assertFalse;

import android.app.UiModeManager;
import android.content.res.Configuration;
import androidx.appcompat.app.AppCompatDelegate;
import org.junit.Test;

public class AppNightModeTest {
    @Test
    public void acceptsOnlyTheThreeWebModes() {
        assertEquals("system", AppNightMode.normalize("system"));
        assertEquals("light", AppNightMode.normalize("light"));
        assertEquals("dark", AppNightMode.normalize("dark"));
        assertNull(AppNightMode.normalize("Dark"));
        assertNull(AppNightMode.normalize(null));
    }

    @Test
    public void mapsModesForAndroid12AndLater() {
        assertEquals(UiModeManager.MODE_NIGHT_AUTO, AppNightMode.uiModeManagerMode("system"));
        assertEquals(UiModeManager.MODE_NIGHT_NO, AppNightMode.uiModeManagerMode("light"));
        assertEquals(UiModeManager.MODE_NIGHT_YES, AppNightMode.uiModeManagerMode("dark"));
    }

    @Test
    public void mapsModesForOlderAndroid() {
        assertEquals(AppCompatDelegate.MODE_NIGHT_FOLLOW_SYSTEM, AppNightMode.appCompatMode("system"));
        assertEquals(AppCompatDelegate.MODE_NIGHT_FOLLOW_SYSTEM, AppNightMode.appCompatMode(null));
        assertEquals(AppCompatDelegate.MODE_NIGHT_NO, AppNightMode.appCompatMode("light"));
        assertEquals(AppCompatDelegate.MODE_NIGHT_YES, AppNightMode.appCompatMode("dark"));
    }

    @Test
    public void readsNightFromTheUiModeBits() {
        assertTrue(AppNightMode.isNight(Configuration.UI_MODE_NIGHT_YES | Configuration.UI_MODE_TYPE_NORMAL));
        assertFalse(AppNightMode.isNight(Configuration.UI_MODE_NIGHT_NO | Configuration.UI_MODE_TYPE_NORMAL));
        assertFalse(AppNightMode.isNight(Configuration.UI_MODE_NIGHT_UNDEFINED));
    }
}
