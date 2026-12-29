package com.netpulse.proxy;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.Build;
import android.net.Uri;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.Proxy;
import java.net.URL;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;

/** The VPN excludes our UID. Its default network is the physical uplink. */
final class NetworkMonitor extends ConnectivityManager.NetworkCallback {
    private final ConnectivityManager manager;
    private final ScheduledExecutorService probes = Executors.newScheduledThreadPool(2);
    private final int port;
    private final String secret;
    private final Handover state = new Handover();
    private ScheduledFuture<?> pending;
    private volatile boolean closed;

    NetworkMonitor(Context context, int port, String secret) {
        this.manager = context.getSystemService(ConnectivityManager.class);
        this.port = port;
        this.secret = secret;
    }

    void start() {
        try {
            // Seed an already working uplink. Core startup handles its initial check.
            Network initial = manager.getActiveNetwork();
            if (initial != null) {
                state.available(initial.getNetworkHandle());
                state.capabilities(initial.getNetworkHandle(), usable(manager.getNetworkCapabilities(initial)));
            }
            manager.registerDefaultNetworkCallback(this);
        } catch (RuntimeException e) {
            NetPulseVpnService.appendLog("WARN: 无法监听网络切换，继续使用定时测速");
        }
    }

    private static boolean usable(NetworkCapabilities caps) {
        return caps != null && !caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
            && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
            && !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_CAPTIVE_PORTAL);
    }

    @Override public void onLost(Network network) {
        state.lost(network.getNetworkHandle());
    }

    @Override public synchronized void onAvailable(Network network) {
        if (closed) return;
        state.available(network.getNetworkHandle());
        // Android 7 does not guarantee an initial capabilities callback.
        if (Build.VERSION.SDK_INT < 26) probes.schedule(() -> {
            if (!closed) onCapabilitiesChanged(network, manager.getNetworkCapabilities(network));
        }, 400, TimeUnit.MILLISECONDS);
    }

    @Override public synchronized void onCapabilitiesChanged(Network network, NetworkCapabilities caps) {
        if (closed) return;
        long ticket = state.capabilities(network.getNetworkHandle(), usable(caps));
        if (ticket == 0) return;
        if (pending != null) pending.cancel(false);
        // Coalesce flapping callbacks without delaying user traffic or rebuilding the TUN.
        pending = probes.schedule(() -> refresh(ticket), 450, TimeUnit.MILLISECONDS);
    }

    private boolean active(long ticket) {
        return !closed && state.valid(ticket);
    }

    private void refresh(long ticket) {
        if (!active(ticket)) return;
        try {
            if ("direct".equalsIgnoreCase(query(ticket, "/configs").optString("mode"))) return;
            String main = "/proxies/" + Uri.encode("🚀 节点选择");
            String selected = query(ticket, main).getString("now");
            String name = Uri.encode(selected);
            JSONObject group = query(ticket, "/proxies/" + name);
            String type = group.optString("type");
            if (!"URLTest".equalsIgnoreCase(type) && !"Fallback".equalsIgnoreCase(type)) return;
            String url = group.optString("testUrl");
            if (!url.startsWith("https://") && !url.startsWith("http://")) return;
            String target = "&url=" + Uri.encode(url);
            String leaf = group.optString("now");
            if (!leaf.isEmpty() && !leaf.equals(selected)) {
                try {
                    int delay = query(ticket, "/proxies/" + Uri.encode(leaf)
                        + "/delay?timeout=2200" + target).optInt("delay");
                    if (delay > 0) return;
                } catch (Exception unavailable) {
                    if (!active(ticket)) return;
                }
            }
            // Never overwrite a manual selection or fall back to direct.
            if (!selected.equals(query(ticket, main).getString("now"))) return;
            query(ticket, "/group/" + name + "/delay?timeout=3500" + target);
            if (active(ticket)) NetPulseVpnService.appendLog("切网后当前节点不可用，已重测自动组");
        } catch (Exception e) {
            if (active(ticket)) NetPulseVpnService.appendLog("WARN: 网络切换后检测暂未完成，保留当前选择");
        } finally {
            if (active(ticket)) NetPulseVpnService.networkChanged();
        }
    }

    private JSONObject query(long ticket, String path) throws Exception {
        if (!active(ticket)) throw new InterruptedException();
        HttpURLConnection conn = (HttpURLConnection)new URL("http://127.0.0.1:" + port + path).openConnection(Proxy.NO_PROXY);
        try {
            conn.setConnectTimeout(1000);
            conn.setReadTimeout(path.startsWith("/group/") ? 5000 : path.contains("/delay?") ? 3200 : 1200);
            conn.setInstanceFollowRedirects(false);
            if (secret != null && !secret.isEmpty()) conn.setRequestProperty("Authorization", "Bearer " + secret);
            try (InputStream in = conn.getInputStream(); ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[4096];
                int count;
                while ((count = in.read(buffer)) > 0) bytes.write(buffer, 0, count);
                return new JSONObject(bytes.toString("UTF-8"));
            }
        } finally { conn.disconnect(); }
    }

    synchronized void close() {
        closed = true;
        try { manager.unregisterNetworkCallback(this); } catch (RuntimeException ignored) { }
        probes.shutdownNow();
    }
}
