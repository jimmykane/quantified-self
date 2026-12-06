package io.quantifiedself.mobilepoc;

import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "WindowAppearance")
public class WindowAppearancePlugin extends Plugin {
    @PluginMethod
    public void setBackground(PluginCall call) {
        String color = call.getString("color");
        if (color == null || !color.matches("#[0-9a-fA-F]{6}")) {
            call.reject("Expected an opaque RGB hex color");
            return;
        }

        getBridge().executeOnMainThread(() -> {
            // Capacitor pads the WebView for system bars and the cutout. Paint
            // the exposed window with the same surface as the app.
            getActivity().getWindow().setBackgroundDrawable(new ColorDrawable(Color.parseColor(color)));
            call.resolve();
        });
    }
}
