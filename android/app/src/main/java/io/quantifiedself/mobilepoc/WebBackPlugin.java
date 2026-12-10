package io.quantifiedself.mobilepoc;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "WebBack")
public class WebBackPlugin extends Plugin {
    @PluginMethod
    public void startupSource(PluginCall call) {
        getBridge().executeOnMainThread(() -> {
            JSObject result = new JSObject();
            result.put("source", ((WebBackActivity) getActivity()).takeWorkspaceLaunchSource());
            call.resolve(result);
        });
    }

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
