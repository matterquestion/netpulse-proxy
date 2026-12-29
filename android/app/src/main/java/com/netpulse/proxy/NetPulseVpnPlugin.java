package com.netpulse.proxy;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.Set;
import android.net.VpnService;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.ResultReceiver;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedReader;
import java.io.File;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.net.Socket;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

@CapacitorPlugin(name = "NetPulseVpn")
public class NetPulseVpnPlugin extends Plugin {
    private final ExecutorService executor = Executors.newCachedThreadPool();
    private final ExecutorService resolvers = Executors.newFixedThreadPool(4);

    @PluginMethod
    public void locateServers(PluginCall call) {
        JSArray hosts = call.getArray("hosts", new JSArray());
        executor.execute(() -> {
            try (InputStream stream = getContext().getAssets().open("country.mmdb");
                 ServerGeo geo = new ServerGeo(stream)) {
                JSObject results = new JSObject();
                List<java.util.concurrent.Callable<java.net.InetAddress>> tasks = new ArrayList<>();
                for (int i = 0; i < hosts.length(); i++) {
                    String host = hosts.optString(i, "");
                    tasks.add(() -> {
                        if (host.isEmpty()) return null;
                        java.net.InetAddress[] addresses = java.net.InetAddress.getAllByName(host);
                        for (java.net.InetAddress a : addresses) if (a instanceof java.net.Inet4Address) return a;
                        return addresses.length > 0 ? addresses[0] : null;
                    });
                }
                List<java.util.concurrent.Future<java.net.InetAddress>> answers =
                    resolvers.invokeAll(tasks, 8, java.util.concurrent.TimeUnit.SECONDS);
                for (int i = 0; i < answers.size(); i++) {
                    try {
                        java.net.InetAddress address = answers.get(i).get();
                        if (address == null) continue;
                        JSObject item = new JSObject();
                        item.put("ip", address.getHostAddress());
                        item.put("countryCode", geo.country(address));
                        results.put(hosts.optString(i, ""), item);
                    } catch (java.util.concurrent.ExecutionException | java.util.concurrent.CancellationException ignored) {
                        // DNS failures are local to the affected server.
                    }
                }
                call.resolve(results);
            } catch (Exception | LinkageError e) {
                call.reject("无法读取服务器归属库");
            }
        });
    }

    private final android.util.LruCache<Integer, JSObject> cache = new android.util.LruCache<>(512);
    private long labelsAt;

    private JSObject ownerInfo(PackageManager manager, int uid) {
        if (uid < 0) {
            JSObject unknown = new JSObject();
            unknown.put("uid", -1);
            unknown.put("label", "未识别应用");
            return unknown;
        }
        JSObject info = cache.get(uid);
        if (info == null) {
            info = new JSObject();
            info.put("uid", uid);
            info.put("label", "UID " + uid);
            String[] packages = manager.getPackagesForUid(uid);
            if (packages != null && packages.length > 0) {
                JSArray names = new JSArray();
                List<String> labels = new ArrayList<>();
                for (String pkg : packages) {
                    try {
                        android.content.pm.ApplicationInfo app = manager.getApplicationInfo(pkg, 0);
                        if (app.uid != uid) continue;
                        names.put(pkg);
                        labels.add(app.loadLabel(manager).toString());
                    } catch (PackageManager.NameNotFoundException ignored) { }
                }
                if (!labels.isEmpty()) {
                    info.put("label", android.text.TextUtils.join(" / ", labels));
                    info.put("packages", names);
                }
            }
            cache.put(uid, info);
        }
        return info;
    }

    @PluginMethod
    public void resetAppUsage(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) RoutingTunnel.resetUsage();
        call.resolve();
    }

    @PluginMethod
    public void connectionOwners(PluginCall call) {
        JSArray flows = call.getArray("flows", new JSArray());
        executor.execute(() -> {
            JSObject result = new JSObject();
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || !NetPulseVpnService.isRunning()) {
                call.resolve(result);
                return;
            }
            PackageManager manager = getContext().getPackageManager();
            if (android.os.SystemClock.elapsedRealtime() - labelsAt > 30000) {
                cache.evictAll();
                labelsAt = android.os.SystemClock.elapsedRealtime();
            }
            JSObject owners = new JSObject();
            try {
                for (int i = 0; i < flows.length(); i++) {
                    JSONObject flow = flows.optJSONObject(i);
                    if (flow == null) continue;
                    int uid = RoutingTunnel.lookupOwner(flow.optInt("proto"), flow.optInt("port"),
                        flow.optInt("listener"), flow.optLong("start"));
                    if (uid < 0 || uid == android.os.Process.myUid()) continue;
                    owners.put(flow.optString("id"), ownerInfo(manager, uid));
                }
                JSArray usage = new JSArray();
                long[] counters = RoutingTunnel.usage();
                if (counters != null) {
                    for (int i = 0; i + 2 < counters.length; i += 3) {
                        JSObject item = new JSObject();
                        item.put("owner", ownerInfo(manager, (int)counters[i]));
                        item.put("upload", counters[i+1]);
                        item.put("download", counters[i+2]);
                        usage.put(item);
                    }
                }
                result.put("owners", owners);
                result.put("usage", usage);
                call.resolve(result);
            } catch (Exception | LinkageError e) {
                call.reject("无法读取连接来源");
            }
        });
    }

    @PluginMethod
    public void listAndroidApps(PluginCall call) {
        executor.execute(() -> {
            try {
                PackageManager manager = getContext().getPackageManager();
                Intent launcher = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER);
                Set<String> seen = new HashSet<>();
                JSArray apps = new JSArray();
                for (ResolveInfo item : manager.queryIntentActivities(launcher, 0)) {
                    if (item.activityInfo == null || item.activityInfo.applicationInfo.uid == android.os.Process.myUid()) continue;
                    String pkg = item.activityInfo.packageName;
                    if (!seen.add(pkg)) continue;
                    JSObject app = new JSObject();
                    app.put("packageName", pkg);
                    app.put("uid", item.activityInfo.applicationInfo.uid);
                    app.put("supportsUidRouting", Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q);
                    app.put("label", item.activityInfo.applicationInfo.loadLabel(manager).toString());
                    apps.put(app);
                }
                // Include already selected background apps even if they have no launcher entry.
                JSArray selected = call.getArray("selected", new JSArray());
                for (int i = 0; i < selected.length(); i++) {
                    String pkg = selected.optString(i, "");
                    if (!seen.add(pkg)) continue;
                    try {
                        android.content.pm.ApplicationInfo appInfo = manager.getApplicationInfo(pkg, 0);
                        if (appInfo.uid == android.os.Process.myUid()) continue;
                        JSObject app = new JSObject();
                        app.put("packageName", pkg);
                        app.put("uid", appInfo.uid);
                        app.put("supportsUidRouting", Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q);
                        app.put("label", appInfo.loadLabel(manager).toString());
                        apps.put(app);
                    } catch (PackageManager.NameNotFoundException ignored) { }
                }
                JSObject result = new JSObject();
                result.put("apps", apps);
                call.resolve(result);
            } catch (Exception e) {
                call.reject("无法读取应用列表", e);
            }
        });
    }

    private String pendingConfigYaml = null;
    private int pendingMixedPort = 7897;
    private int pendingApiPort = 9097;
    private String pendingApiSecret = "";

    @PluginMethod
    public void startVpn(PluginCall call) {
        String configYaml = call.getString("configYaml", "");
        Integer mixedPortVal = call.getInt("mixedPort", 7897);
        Integer apiPortVal = call.getInt("apiPort", 9097);
        String apiSecret = call.getString("apiSecret", "");
        int mixedPort = mixedPortVal != null ? mixedPortVal : 7897;
        int apiPort = apiPortVal != null ? apiPortVal : 9097;

        if (configYaml == null || configYaml.isEmpty()) {
            JSObject res = new JSObject();
            res.put("ok", false);
            res.put("error", "配置内容为空");
            call.resolve(res);
            return;
        }

        Intent prepareIntent = Boolean.TRUE.equals(call.getBoolean("tunEnabled", true))
            ? VpnService.prepare(getContext()) : null;
        if (prepareIntent != null) {
            pendingConfigYaml = configYaml;
            pendingMixedPort = mixedPort;
            pendingApiPort = apiPort;
            pendingApiSecret = apiSecret != null ? apiSecret : "";
            startActivityForResult(call, prepareIntent, "handleVpnPermissionResult");
            return;
        }

        launchAndVerifyVpn(call, configYaml, mixedPort, apiPort, apiSecret != null ? apiSecret : "");
    }

    @ActivityCallback
    private void handleVpnPermissionResult(PluginCall call, ActivityResult result) {
        if (result.getResultCode() == Activity.RESULT_OK && pendingConfigYaml != null) {
            String cfg = pendingConfigYaml;
            pendingConfigYaml = null;
            launchAndVerifyVpn(call, cfg, pendingMixedPort, pendingApiPort, pendingApiSecret);
        } else {
            JSObject res = new JSObject();
            res.put("ok", false);
            res.put("error", "用户拒绝了 Android VPN 授权");
            call.resolve(res);
        }
    }

    private void launchAndVerifyVpn(
        PluginCall call,
        String configYaml,
        int mixedPort,
        int apiPort,
        String apiSecret
    ) {
        Intent intent = new Intent(getContext(), NetPulseVpnService.class);
        intent.setAction(NetPulseVpnService.ACTION_START);
        intent.putExtra(NetPulseVpnService.EXTRA_CONFIG_YAML, configYaml);
        intent.putExtra(NetPulseVpnService.EXTRA_MIXED_PORT, mixedPort);
        intent.putExtra(NetPulseVpnService.EXTRA_API_PORT, apiPort);
        intent.putExtra(NetPulseVpnService.EXTRA_API_SECRET, apiSecret);
        intent.putExtra(NetPulseVpnService.EXTRA_TUN, Boolean.TRUE.equals(call.getBoolean("tunEnabled", true)));
        intent.putExtra(NetPulseVpnService.EXTRA_SCOPE, call.getString("scope", "all"));
        JSArray requested = call.getArray("packages", new JSArray());
        ArrayList<String> packages = new ArrayList<>();
        for (int i = 0; i < requested.length(); i++) packages.add(requested.optString(i, ""));
        intent.putStringArrayListExtra(NetPulseVpnService.EXTRA_PACKAGES, packages);
        JSArray forced = call.getArray("proxyPackages", new JSArray());
        ArrayList<String> proxyPackages = new ArrayList<>();
        for (int i = 0; i < forced.length(); i++) proxyPackages.add(forced.optString(i, ""));
        intent.putStringArrayListExtra(NetPulseVpnService.EXTRA_PROXY_PACKAGES, proxyPackages);
        intent.putExtra(NetPulseVpnService.EXTRA_PROXY_PORT, call.getInt("proxyPort", 0).intValue());
        // Let the service report its own startup result, without a competing timeout.
        intent.putExtra(NetPulseVpnService.EXTRA_RESULT, new ResultReceiver(new Handler(Looper.getMainLooper())) {
            @Override
            protected void onReceiveResult(int code, Bundle data) {
                JSObject res = new JSObject();
                res.put("ok", code == Activity.RESULT_OK);
                if (code != Activity.RESULT_OK) res.put("error", data.getString("error", "VPN 启动失败"));
                call.resolve(res);
            }
        });
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            getContext().startForegroundService(intent);
        } else {
            getContext().startService(intent);
        }

    }

    @PluginMethod
    public void reloadConfig(PluginCall call) {
        String configYaml = call.getString("configYaml", "");
        Integer apiPortVal = call.getInt("apiPort", 9097);
        String apiSecret = call.getString("apiSecret", "");
        int apiPort = apiPortVal != null ? apiPortVal : 9097;

        executor.execute(() -> {
            JSObject res = new JSObject();
            try {
                String path = NetPulseVpnService.writeRuntimeConfig(getContext(), configYaml);
                JSONObject payload = new JSONObject();
                payload.put("path", path);
                HttpResult r = callLocalMihomo(
                    "PUT",
                    "/configs?force=true",
                    apiPort,
                    apiSecret != null ? apiSecret : "",
                    payload.toString(),
                    5000
                );
                res.put("ok", r.statusCode >= 200 && r.statusCode < 300);
                if (r.statusCode >= 200 && r.statusCode < 300) VpnProfile.updateConfig(getContext(), configYaml);
                if (r.statusCode >= 400) {
                    res.put("error", "Reload HTTP " + r.statusCode + ": " + r.body);
                }
            } catch (Exception e) {
                res.put("ok", false);
                res.put("error", e.getMessage());
            }
            call.resolve(res);
        });
    }

    @PluginMethod
    public void rememberSelection(PluginCall call) {
        String yaml = call.getString("configYaml", "");
        executor.execute(() -> {
            if (!yaml.isEmpty()) VpnProfile.updateConfig(getContext(), yaml);
            call.resolve();
        });
    }

    @PluginMethod
    public void openVpnSettings(PluginCall call) {
        try {
            Intent intent = new Intent(android.provider.Settings.ACTION_VPN_SETTINGS);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception error) {
            call.reject("请在系统设置中搜索 VPN");
        }
    }

    @PluginMethod
    public void stopVpn(PluginCall call) {
        Intent intent = new Intent(getContext(), NetPulseVpnService.class);
        intent.setAction(NetPulseVpnService.ACTION_STOP);
        getContext().startService(intent);
        JSObject res = new JSObject();
        res.put("ok", true);
        call.resolve(res);
    }

    @PluginMethod
    public void getVpnStatus(PluginCall call) {
        File coreBinary = new File(getContext().getApplicationInfo().nativeLibraryDir, "libmihomo.so");
        JSObject res = new JSObject();
        res.put("running", NetPulseVpnService.isRunning());
        res.put("restoring", NetPulseVpnService.isRestoring());
        res.put("networkRevision", NetPulseVpnService.networkRevision());
        res.put("coreSession", NetPulseVpnService.coreSession());
        res.put("coreInstalled", coreBinary.exists());
        res.put("version", "mihomo-v1.19.2");
        call.resolve(res);
    }

    @PluginMethod
    public void getCoreLogs(PluginCall call) {
        List<String> lines = NetPulseVpnService.getLogs(call.getData().optLong("since", 0L));
        JSArray arr = new JSArray();
        for (String line : lines) {
            arr.put(line);
        }
        JSObject res = new JSObject();
        res.put("lines", arr);
        call.resolve(res);
    }

    @PluginMethod
    public void clearCoreLogs(PluginCall call) {
        NetPulseVpnService.clearLogs();
        call.resolve();
    }

    @PluginMethod
    public void tcpPing(PluginCall call) {
        String host = call.getString("host", "");
        Integer portVal = call.getInt("port", 443);
        Integer timeoutVal = call.getInt("timeoutMs", 4000);
        int port = portVal != null ? portVal : 443;
        int timeoutMs = timeoutVal != null ? timeoutVal : 4000;

        executor.execute(() -> {
            JSObject res = new JSObject();
            if (host == null || host.isEmpty() || port <= 0) {
                res.put("delayMs", JSObject.NULL);
                call.resolve(res);
                return;
            }
            long start = System.currentTimeMillis();
            try (Socket socket = new Socket()) {
                socket.connect(new InetSocketAddress(host, port), timeoutMs);
                long elapsed = Math.max(1, System.currentTimeMillis() - start);
                res.put("delayMs", elapsed);
            } catch (Exception e) {
                res.put("delayMs", JSObject.NULL);
                res.put("error", e.getMessage());
            }
            call.resolve(res);
        });
    }

    @PluginMethod
    public void mihomoApi(PluginCall call) {
        String method = call.getString("method", "GET");
        String path = call.getString("path", "/version");
        Integer apiPortVal = call.getInt("apiPort", 9097);
        String secret = call.getString("apiSecret", "");
        String body = call.getString("body", null);
        Integer timeoutVal = call.getInt("timeoutMs", 6000);
        int apiPort = apiPortVal != null ? apiPortVal : 9097;
        int timeoutMs = timeoutVal != null ? timeoutVal : 6000;

        executor.execute(() -> {
            try {
                HttpResult r = callLocalMihomo(
                    method != null ? method : "GET",
                    path != null ? path : "/version",
                    apiPort,
                    secret != null ? secret : "",
                    body,
                    timeoutMs
                );
                JSObject res = new JSObject();
                res.put("statusCode", r.statusCode);
                res.put("body", r.body);
                call.resolve(res);
            } catch (Exception e) {
                call.reject(e.getMessage());
            }
        });
    }

    private HttpResult callLocalMihomo(
        String method,
        String path,
        int apiPort,
        String secret,
        String body,
        int timeoutMs
    ) throws Exception {
        HttpURLConnection conn = null;
        try {
            URL url = new URL("http://127.0.0.1:" + apiPort + path);
            conn = (HttpURLConnection) url.openConnection(Proxy.NO_PROXY);
            conn.setRequestMethod(method);
            conn.setConnectTimeout(timeoutMs);
            conn.setReadTimeout(timeoutMs);
            if (secret != null && !secret.isEmpty()) {
                conn.setRequestProperty("Authorization", "Bearer " + secret);
            }
            if (body != null) {
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json");
                byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(bytes);
                }
            }
            int status = conn.getResponseCode();
            InputStream stream = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
            StringBuilder sb = new StringBuilder();
            if (stream != null) {
                try (BufferedReader br = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
                    String line;
                    while ((line = br.readLine()) != null) {
                        sb.append(line);
                    }
                }
            }
            HttpResult res = new HttpResult();
            res.statusCode = status;
            res.body = sb.toString();
            return res;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    @PluginMethod
    public void fetchUrl(PluginCall call) {
        String urlStr = call.getString("url", "");
        Boolean viaProxy = call.getBoolean("viaProxy", false);
        Integer proxyPort = call.getInt("proxyPort", 7897);

        executor.execute(() -> {
            long start = System.currentTimeMillis();
            try {
                HttpResult http = doHttpGet(urlStr, Boolean.TRUE.equals(viaProxy) ? proxyPort : null, 10000);
                JSObject res = new JSObject();
                res.put("statusCode", http.statusCode);
                res.put("body", http.body);
                res.put("userInfoHeader", http.userInfoHeader);
                res.put("latencyMs", System.currentTimeMillis() - start);
                call.resolve(res);
            } catch (Exception e) {
                call.reject(e.getMessage());
            }
        });
    }

    @PluginMethod
    public void probeExitIp(PluginCall call) {
        Integer port = call.getInt("proxyPort", 0);
        if (port == null || port < 1 || port > 65535) {
            call.reject("代理端口无效");
            return;
        }
        executor.execute(() -> call.resolve(fetchGeoIp(port)));
    }

    @PluginMethod
    public void probeNetwork(PluginCall call) {
        Integer proxyPort = call.getInt("proxyPort", 0);
        Integer effectivePort = (proxyPort != null && proxyPort > 0) ? proxyPort : null;
        Integer exitPort = call.getInt("exitPort", proxyPort);

        executor.execute(() -> {
            String[][] specs = {
                { "google", "Google", "https://www.gstatic.com/generate_204" },
                { "github", "GitHub", "https://api.github.com/zen" },
                { "openai", "ChatGPT", "https://chatgpt.com/cdn-cgi/trace" },
                { "claude", "Claude", "https://claude.ai/cdn-cgi/trace" },
                { "youtube", "YouTube", "https://www.youtube.com/generate_204" },
                { "baidu", "百度", "https://www.baidu.com/favicon.ico" },
                { "cn_direct", "百度 · 直连对照", "https://www.baidu.com/favicon.ico" }
            };
            ExecutorService probes = Executors.newFixedThreadPool(6);
            try {
                List<java.util.concurrent.Callable<JSObject>> tasks = new java.util.ArrayList<>();
                tasks.add(() -> effectivePort == null ? null : fetchGeoIp(exitPort));
                tasks.add(() -> fetchGeoIp(null));
                for (String[] spec : specs) {
                    boolean routed = !"cn_direct".equals(spec[0]);
                    tasks.add(() -> {
                        if (routed && effectivePort == null) return null;
                        long start = android.os.SystemClock.elapsedRealtime();
                        HttpResult r = doHttpGet(spec[2], routed ? effectivePort : null, 4000);
                        JSObject item = new JSObject();
                        item.put("reachable", r.statusCode > 0 && r.statusCode < 500);
                        item.put("latencyMs", android.os.SystemClock.elapsedRealtime() - start);
                        item.put("statusCode", r.statusCode);
                        return item;
                    });
                }
                List<java.util.concurrent.Future<JSObject>> answers =
                    probes.invokeAll(tasks, 10, java.util.concurrent.TimeUnit.SECONDS);
                JSObject result = new JSObject();
                JSArray targets = new JSArray();
                boolean proxyReachable = false;
                boolean directReachable = false;
                for (int i = 0; i < answers.size(); i++) {
                    JSObject item = null;
                    try {
                        item = answers.get(i).get();
                    } catch (java.util.concurrent.ExecutionException | java.util.concurrent.CancellationException ignored) {
                        item = new JSObject();
                        item.put("error", "请求失败或超时");
                        item.put("reachable", false);
                        item.put("latencyMs", JSONObject.NULL);
                        item.put("ip", "--");
                    }
                    if (item == null) continue;
                    if (i < 2) {
                        result.put(i == 0 ? "proxyIp" : "directIp", item);
                        continue;
                    }
                    String[] spec = specs[i - 2];
                    boolean routed = !"cn_direct".equals(spec[0]);
                    item.put("id", spec[0]);
                    item.put("name", spec[1]);
                    item.put("url", spec[2]);
                    item.put("viaProxy", routed);
                    if (item.optBoolean("reachable")) {
                        if (routed) proxyReachable = true;
                        else directReachable = true;
                    }
                    targets.put(item);
                }
                JSObject connectivity = new JSObject();
                connectivity.put("checkedAt", System.currentTimeMillis());
                connectivity.put("proxyReachable", proxyReachable);
                connectivity.put("directReachable", directReachable);
                connectivity.put("targets", targets);
                result.put("connectivity", connectivity);
                call.resolve(result);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                call.reject("检测已取消");
            } finally {
                probes.shutdownNow();
            }
        });
    }

    private JSObject fetchGeoIp(Integer proxyPort) {
        JSObject obj = new JSObject();
        obj.put("checkedAt", System.currentTimeMillis());
        obj.put("viaProxy", proxyPort != null);

        String lastErr = "无法获取出口 IP";

        // Provider 1: api.ip.sb (very fast & friendly to datacenter/JMS IPs)
        try {
            HttpResult r = doHttpGet("https://api.ip.sb/geoip", proxyPort, 2600);
            if (r.statusCode >= 200 && r.statusCode < 300) {
                JSONObject d = new JSONObject(r.body);
                String ip = d.optString("ip", "");
                if (!ip.isEmpty()) {
                    obj.put("ip", ip);
                    obj.put("country", d.optString("country", ""));
                    obj.put("countryCode", d.optString("country_code", ""));
                    obj.put("region", d.optString("region", ""));
                    obj.put("city", d.optString("city", ""));
                    obj.put("isp", d.optString("isp", d.optString("organization", "")));
                    if (d.has("asn")) obj.put("asn", "AS" + d.optString("asn"));
                    return obj;
                }
            }
        } catch (Exception e) {
            lastErr = e.getMessage();
        }

        // Backup: ipinfo.io
        try {
            HttpResult r = doHttpGet("https://ipinfo.io/json", proxyPort, 2600);
            if (r.statusCode >= 200 && r.statusCode < 300) {
                JSONObject d = new JSONObject(r.body);
                String ip = d.optString("ip", "");
                if (!ip.isEmpty()) {
                    obj.put("ip", ip);
                    obj.put("country", d.optString("country", ""));
                    obj.put("countryCode", d.optString("country", ""));
                    obj.put("region", d.optString("region", ""));
                    obj.put("city", d.optString("city", ""));
                    obj.put("isp", d.optString("org", ""));
                    return obj;
                }
            }
        } catch (Exception e) {
            lastErr = e.getMessage();
        }

        // Keep the IP visible even if geolocation providers have no response.
        try {
            HttpResult r = doHttpGet("https://api.ipify.org?format=json", proxyPort, 2500);
            if (r.statusCode == 200) {
                String ip = new JSONObject(r.body).optString("ip", "");
                if (!ip.isEmpty()) {
                    obj.put("ip", ip);
                    return obj;
                }
            }
        } catch (Exception e) {
            lastErr = e.toString();
        }

        obj.put("ip", "--");
        obj.put("country", "检测失败");
        obj.put("countryCode", "");
        obj.put("region", "");
        obj.put("city", "");
        obj.put("isp", "");
        obj.put("error", lastErr == null ? "IP 查询失败" : lastErr);
        return obj;
    }

    private static class HttpResult {
        int statusCode;
        String body;
        String userInfoHeader;
    }

    private HttpResult doHttpGet(String urlStr, Integer proxyPort, int timeoutMs) throws Exception {
        URL url = new URL(urlStr);
        HttpURLConnection conn;
        if (proxyPort != null && proxyPort > 0) {
            Proxy proxy = new Proxy(Proxy.Type.HTTP, new InetSocketAddress("127.0.0.1", proxyPort));
            conn = (HttpURLConnection) url.openConnection(proxy);
        } else {
            conn = (HttpURLConnection) url.openConnection(Proxy.NO_PROXY);
        }
        conn.setUseCaches(false);
        conn.setRequestMethod("GET");
        conn.setConnectTimeout(timeoutMs);
        conn.setReadTimeout(timeoutMs);
        conn.setRequestProperty("User-Agent", "NetPulseProxy-Android/1.0");

        HttpResult res = new HttpResult();
        try {
            res.statusCode = conn.getResponseCode();
        } catch (Exception e) {
            conn.disconnect();
            throw e;
        }
        res.userInfoHeader = conn.getHeaderField("Subscription-Userinfo");
        StringBuilder sb = new StringBuilder();
        try (BufferedReader br = new BufferedReader(
            new InputStreamReader(
                res.statusCode >= 400 ? conn.getErrorStream() : conn.getInputStream(),
                StandardCharsets.UTF_8
            )
        )) {
            String line;
            while ((line = br.readLine()) != null) {
                sb.append(line).append('\n');
            }
        } catch (Exception ignored) {
        } finally {
            conn.disconnect();
        }
        res.body = sb.toString();
        return res;
    }
}
