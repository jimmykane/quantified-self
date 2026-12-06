package io.quantifiedself.mobilepoc;

import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "WindowAppearance")
public class WindowAppearancePlugin extends Plugin {
    private Integer backgroundColor;

    @PluginMethod
    public void setBackground(PluginCall call) {
        String color = call.getString("color");
        if (color == null || !color.matches("#[0-9a-fA-F]{6}")) {
            call.reject("Expected an opaque RGB hex color");
            return;
        }

        getBridge().executeOnMainThread(() -> {
            backgroundColor = Color.parseColor(color);
            applyBackground();
            call.resolve();
        });
    }

    @Override
    protected void handleOnConfigurationChanged(Configuration newConfig) {
        super.handleOnConfigurationChanged(newConfig);
        // Capacitor reapplies the icon appearance on rotation, which can restore
        // the default window background. Paint after its configuration callback.
        getActivity().getWindow().getDecorView().post(this::applyBackground);
    }

    private void applyBackground() {
        if (backgroundColor != null) {
            getActivity().getWindow().setBackgroundDrawable(new ColorDrawable(backgroundColor));
        }
    }
}
