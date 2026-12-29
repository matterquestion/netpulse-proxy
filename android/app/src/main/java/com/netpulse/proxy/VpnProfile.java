package com.netpulse.proxy;

import static com.netpulse.proxy.NetPulseVpnService.*;
import android.content.Context;
import android.content.Intent;
import android.util.AtomicFile;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import org.json.JSONArray;
import org.json.JSONObject;

/** Keep the last working TUN profile private, excluding transient result receivers and backups. */
final class VpnProfile {
    private static AtomicFile file(Context context) {
        return new AtomicFile(new File(context.getNoBackupFilesDir(), "active-vpn.json"));
    }

    static synchronized void clear(Context context) {
        file(context).delete();
    }

    static synchronized void remember(Context context, Intent launch) {
        try {
            JSONObject data = new JSONObject();
            for (String key : new String[]{EXTRA_CONFIG_YAML, EXTRA_API_SECRET, EXTRA_SCOPE})
                data.put(key, launch.getStringExtra(key));
            for (String key : new String[]{EXTRA_MIXED_PORT, EXTRA_API_PORT, EXTRA_PROXY_PORT})
                data.put(key, launch.getIntExtra(key, 0));
            for (String key : new String[]{EXTRA_PACKAGES, EXTRA_PROXY_PACKAGES}) {
                ArrayList<String> names = launch.getStringArrayListExtra(key);
                data.put(key, names == null ? new JSONArray() : new JSONArray(names));
            }
            AtomicFile target = file(context);
            byte[] bytes = data.toString().getBytes(StandardCharsets.UTF_8);
            FileOutputStream out = target.startWrite();
            try {
                out.write(bytes);
                target.finishWrite(out);
            } catch (Exception error) {
                target.failWrite(out);
                throw error;
            }
        } catch (Exception e) {
            clear(context);
            appendLog("WARN: 无法保存常驻配置，请检查可用空间");
        }
    }

    static synchronized Intent restore(Context context) throws Exception {
        JSONObject data = new JSONObject(new String(file(context).readFully(), StandardCharsets.UTF_8));
        Intent intent = new Intent(ACTION_START).putExtra(EXTRA_TUN, true);
        for (String key : new String[]{EXTRA_CONFIG_YAML, EXTRA_API_SECRET, EXTRA_SCOPE})
            intent.putExtra(key, data.getString(key));
        for (String key : new String[]{EXTRA_MIXED_PORT, EXTRA_API_PORT, EXTRA_PROXY_PORT})
            intent.putExtra(key, data.getInt(key));
        for (String key : new String[]{EXTRA_PACKAGES, EXTRA_PROXY_PACKAGES}) {
            JSONArray names = data.getJSONArray(key);
            ArrayList<String> list = new ArrayList<>();
            for (int i = 0; i < names.length(); i++) list.add(names.getString(i));
            intent.putStringArrayListExtra(key, list);
        }
        return intent;
    }

    static synchronized void updateConfig(Context context, String yaml) {
        if (!file(context).getBaseFile().exists() || !isRunning()) return;
        try {
            Intent intent = restore(context);
            intent.putExtra(EXTRA_CONFIG_YAML, yaml);
            remember(context, intent);
        } catch (Exception e) {
            clear(context);
            appendLog("WARN: 常驻配置更新失败，请重新连接");
        }
    }
}
