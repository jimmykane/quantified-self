package io.quantifiedself.mobilepoc;

import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.view.View;
import android.view.Window;
import com.getcapacitor.JSObject;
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

    @PluginMethod
    public void setNightMode(PluginCall call) {
        String mode = AppNightMode.normalize(call.getString("mode"));
        if (mode == null) {
            call.reject("Expected system, light or dark");
            return;
        }

        getBridge().executeOnMainThread(() -> {
            AppNightMode.set(getContext(), mode);
            JSObject result = new JSObject();
            result.put("systemDark", AppNightMode.isSystemDark());
            call.resolve(result);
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
        if (backgroundColor == null) return;

        Window window = getActivity().getWindow();
        View decor = window.getDecorView();
        int left = decor.getPaddingLeft();
        int top = decor.getPaddingTop();
        int right = decor.getPaddingRight();
        int bottom = decor.getPaddingBottom();
        window.setBackgroundDrawable(new ColorDrawable(backgroundColor));
        // Replacing the window drawable resets the native padding applied by SystemBars.
        decor.setPadding(left, top, right, bottom);
    }
}
