package io.quantifiedself.mobilepoc;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "WebBack")
public class WebBackPlugin extends Plugin {
    @PluginMethod
    public void update(PluginCall call) {
        getBridge().executeOnMainThread(() -> {
            ((WebBackActivity) getActivity()).updateWebBack(call.getBoolean("overlayOpen", false));
            call.resolve();
        });
    }

    @PluginMethod
    public void resetHistory(PluginCall call) {
        getBridge().executeOnMainThread(() -> {
            ((WebBackActivity) getActivity()).resetWebBackHistory();
            call.resolve();
        });
    }
}
