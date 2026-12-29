package com.netpulse.proxy;

import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.net.VpnService;
import android.os.Build;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;
import android.os.ResultReceiver;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.LinkedList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.Executors;
import org.amnezia.awg.hevtunnel.TProxyService;

public class NetPulseVpnService extends VpnService {
    public static final String ACTION_START = "com.netpulse.proxy.START_VPN";
    public static final String ACTION_STOP = "com.netpulse.proxy.STOP_VPN";
    public static final String EXTRA_CONFIG_YAML = "configYaml";
    public static final String EXTRA_MIXED_PORT = "mixedPort";
    public static final String EXTRA_API_PORT = "apiPort";
    public static final String EXTRA_API_SECRET = "apiSecret";
    public static final String EXTRA_TUN = "tunEnabled";
    public static final String EXTRA_SCOPE = "scope";
    public static final String EXTRA_PACKAGES = "packages";
    public static final String EXTRA_PROXY_PACKAGES = "proxyPackages";
    public static final String EXTRA_PROXY_PORT = "proxyPort";
    public static final String EXTRA_RESULT = "startupResult";
    private static final String CHANNEL_ID = "netpulse_vpn_channel";
    private static final int NOTIFICATION_ID = 1001;

    private static volatile boolean running = false;
    private static volatile boolean restoring;
    static boolean isRestoring() { return restoring; }
    // Serialize startup and cleanup even when Android recreates the service.
    private static final ScheduledExecutorService worker =
        Executors.newSingleThreadScheduledExecutor(task -> new Thread(task, "netpulse-vpn"));
    private volatile int latestStartId;
    private boolean tproxyStarted;
    private RoutingTunnel routingTunnel;
    private static final LinkedList<String> coreLogs = new LinkedList<>();
    // Formatter and sequence are both guarded by coreLogs.
    private static final SimpleDateFormat logTime = new SimpleDateFormat("HH:mm:ss", Locale.US);
    private static long logSequence;

    private ParcelFileDescriptor tunInterface;
    private Process coreProcess;
    private NetworkMonitor networkMonitor;
    private static volatile long networkRevision;
    private static volatile String coreSession = "";
    static String coreSession() { return coreSession; }
    private int failures;
    private long lastFailure;
    static long networkRevision() { return networkRevision; }
    static void networkChanged() { networkRevision++; }

    public static boolean isRunning() {
        return running;
    }

    public static void appendLog(String line) {
        synchronized (coreLogs) {
            String ts = logTime.format(new Date());
            coreLogs.add(++logSequence + " " + ts + " " + line);
            while (coreLogs.size() > 250) {
                coreLogs.removeFirst();
            }
        }
    }

    public static List<String> getLogs(long since) {
        synchronized (coreLogs) {
            long unseen = logSequence - Math.max(0L, since);
            int count = (int) Math.max(0L, Math.min(unseen, coreLogs.size()));
            return new ArrayList<>(coreLogs.subList(coreLogs.size() - count, coreLogs.size()));
        }
    }

    public static void clearLogs() {
        synchronized (coreLogs) {
            coreLogs.clear();
        }
    }

    public static String writeRuntimeConfig(Context ctx, String configYaml) throws Exception {
        File runtimeDir = new File(ctx.getFilesDir(), "mihomo");
        if (!runtimeDir.exists()) {
            runtimeDir.mkdirs();
        }
        File configFile = new File(runtimeDir, "config.yaml");
        try (FileOutputStream fos = new FileOutputStream(configFile)) {
            fos.write(configYaml.getBytes(StandardCharsets.UTF_8));
        }
        return configFile.getAbsolutePath();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        boolean explicit = intent != null && ACTION_START.equals(intent.getAction());
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            latestStartId = startId;
            running = false;
            worker.execute(() -> {
                VpnProfile.clear(this);
                stopVpnInternal();
            });
            stopForeground(true);
            stopSelf(startId);
            return START_NOT_STICKY;
        }
        // The system may start an always-on VPN without the app's intent extras.
        if (!explicit && running) return START_STICKY;
        latestStartId = startId;
        restoring = !explicit;
        boolean tun = !explicit || intent.getBooleanExtra(EXTRA_TUN, true);
        startForegroundNotification(tun);
        worker.execute(() -> {
            if (explicit) {
                startVpnInternal(intent, startId);
                return;
            }
            try {
                checkCurrent(startId);
                if (VpnService.prepare(this) != null) throw new IllegalStateException("VPN 授权已失效");
                Intent saved = VpnProfile.restore(this);
                appendLog("系统正在恢复上次 VPN 配置");
                startVpnInternal(saved, startId);
            } catch (Exception e) {
                appendLog("WARN: 请先在应用内连接一次，再启用系统常开 VPN");
                stopSelf(startId);
            } finally {
                restoring = false;
            }
        });
        return tun ? START_STICKY : START_NOT_STICKY;
    }

    @Override
    public void onRevoke() {
        latestStartId = 0;
        running = false;
        worker.execute(() -> VpnProfile.clear(this));
        super.onRevoke();
    }

    private void startForegroundNotification(boolean tun) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "NetPulse Proxy VPN",
                NotificationManager.IMPORTANCE_LOW
            );
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null) {
                nm.createNotificationChannel(channel);
            }
        }

        Intent launchIntent = new Intent(this, MainActivity.class);
        int piFlags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
            ? PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
            : PendingIntent.FLAG_UPDATE_CURRENT;
        PendingIntent pi = PendingIntent.getActivity(this, 0, launchIntent, piFlags);

        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(this, CHANNEL_ID)
            : new Notification.Builder(this);

        Notification notification = builder
            .setContentTitle(tun ? "NetPulse VPN" : "NetPulse 本地代理")
            .setContentText(tun ? "使用 Android 虚拟网卡接管所设范围" : "仅监听代理端口，未接管应用")
            .setSmallIcon(android.R.drawable.stat_sys_vp_phone_call)
            .setContentIntent(pi)
            .setOngoing(true)
            .build();

        startForeground(NOTIFICATION_ID, notification);
    }

    private static boolean hasExited(Process process) {
        try {
            process.exitValue();
            return true;
        } catch (IllegalThreadStateException running) {
            return false;
        }
    }

    private void checkCurrent(int startId) {
        if (startId != latestStartId) throw new IllegalStateException("VPN 启动已取消");
    }

    private int appUid(String pkg) {
        try {
            int uid = getPackageManager().getApplicationInfo(pkg, 0).uid;
            if (uid == android.os.Process.myUid()) throw new IllegalArgumentException("无法接管 NetPulse 自身");
            return uid;
        } catch (android.content.pm.PackageManager.NameNotFoundException e) {
            throw new IllegalArgumentException("请移除失效应用后重试 " + pkg);
        }
    }

    private Builder createTunnel(Intent intent, AppPolicy policy) throws Exception {
        Builder builder = new Builder()
            .setSession("NetPulse Proxy")
            .setMtu(8500)
            .addAddress("172.19.0.1", 30)
            .addRoute("0.0.0.0", 0)
            .addDnsServer("172.19.0.2");
        String scope = intent.getStringExtra(EXTRA_SCOPE);
        List<String> packages = intent.getStringArrayListExtra(EXTRA_PACKAGES);
        boolean include = "include".equals(scope);
        boolean exclude = "exclude".equals(scope);
        boolean mixed = "mixed".equals(scope);
        if (!include && !exclude && !mixed && !"all".equals(scope)) throw new IllegalArgumentException("未知应用范围");
        if (!include) builder.addDisallowedApplication(getPackageName());
        if (mixed) {
            List<String> forced = intent.getStringArrayListExtra(EXTRA_PROXY_PACKAGES);
            if (forced == null || packages == null || (forced.isEmpty() && packages.isEmpty()))
                throw new IllegalArgumentException("请至少选择一个应用");
            if (!forced.isEmpty() && Build.VERSION.SDK_INT < Build.VERSION_CODES.Q)
                throw new IllegalArgumentException("混合强制代理需要 Android 10 或更高版本");
            for (String pkg : forced) policy.add(appUid(pkg), true);
        }
        if (include || exclude || mixed) {
            if (packages == null || (!mixed && packages.isEmpty())) throw new IllegalArgumentException("请至少选择一个应用");
            for (String pkg : packages) {
                int uid = appUid(pkg);
                if (mixed) policy.add(uid, false);
                if (include) builder.addAllowedApplication(pkg);
                else builder.addDisallowedApplication(pkg);
            }
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) builder.setMetered(false);
        return builder;
    }

    private void startCore(ProcessBuilder pb, int startId, int mixedPort, int apiPort,
                           String apiSecret, int proxyPort) throws Exception {
        final Process proc = pb.start();
        coreProcess = proc;
        coreSession = java.util.UUID.randomUUID().toString();

        Thread logThread = new Thread(() -> {
            try (BufferedReader br = new BufferedReader(
                new InputStreamReader(proc.getInputStream(), StandardCharsets.UTF_8)
            )) {
                String line;
                while ((line = br.readLine()) != null) {
                    appendLog(line);
                }
            } catch (Exception ignored) {
            }
            try { proc.waitFor(); } catch (InterruptedException e) { return; }
            worker.execute(() -> {
                if (coreProcess == proc && hasExited(proc) && latestStartId == startId) {
                    recoverCore(pb, startId, mixedPort, apiPort, apiSecret, proxyPort);
                }
            });
        }, "mihomo-log-reader");
        logThread.setDaemon(true);
        logThread.start();

        CoreReadiness.StartupGuard guard = () -> {
            checkCurrent(startId);
            if (hasExited(proc)) {
                throw new IllegalStateException("Mihomo 已退出，退出码 " + proc.exitValue() + "，请检查内核日志");
            }
        };
        CoreReadiness.await(mixedPort, apiPort, apiSecret, 15000, guard);
        if (proxyPort > 0) CoreReadiness.await(proxyPort, apiPort, apiSecret, 4000, guard);
    }

    // Keep the TUN and MapDNS alive while recovering the localhost listeners.
    private void recoverCore(ProcessBuilder pb, int startId, int mixedPort, int apiPort,
                             String apiSecret, int proxyPort) {
        long now = android.os.SystemClock.elapsedRealtime();
        if (now - lastFailure > 60000) failures = 0;
        lastFailure = now;
        if (tunInterface == null || ++failures > 3) {
            appendLog("ERROR: 内核已退出，停止服务，请检查节点和配置");
            stopVpnInternal();
            stopSelf(startId);
            return;
        }
        appendLog("WARN: 内核意外退出，正在恢复 (" + failures + "/3)");
        worker.schedule(() -> {
            if (!running || latestStartId != startId) return;
            try {
                Intent saved = VpnProfile.restore(this);
                writeRuntimeConfig(this, saved.getStringExtra(EXTRA_CONFIG_YAML));
                startCore(pb, startId, mixedPort, apiPort, apiSecret, proxyPort);
                networkChanged();
                appendLog("内核已恢复");
            } catch (Exception e) {
                if (latestStartId != startId) return;
                if (coreProcess != null) coreProcess.destroy();
                coreProcess = null;
                recoverCore(pb, startId, mixedPort, apiPort, apiSecret, proxyPort);
            }
        }, 1L << (failures - 1), TimeUnit.SECONDS);
    }

    private void startVpnInternal(Intent intent, int startId) {
        ResultReceiver receiver = intent.getParcelableExtra(EXTRA_RESULT);
        Bundle result = new Bundle();
        int code = Activity.RESULT_CANCELED;
        try {
            checkCurrent(startId);
            boolean continuing = running && tunInterface != null;
            stopVpnInternal();
            failures = 0;
            String configYaml = intent.getStringExtra(EXTRA_CONFIG_YAML);
            int mixedPort = intent.getIntExtra(EXTRA_MIXED_PORT, 7897);
            int apiPort = intent.getIntExtra(EXTRA_API_PORT, 9097);
            String apiSecret = intent.getStringExtra(EXTRA_API_SECRET);
            if (configYaml == null || configYaml.isEmpty()) throw new IllegalArgumentException("配置内容为空");
            File runtimeDir = new File(getFilesDir(), "mihomo");
            if (!runtimeDir.exists()) {
                runtimeDir.mkdirs();
            }

            copyAssetIfExists("country.mmdb", new File(runtimeDir, "country.mmdb"));
            copyAssetIfExists("geosite.dat", new File(runtimeDir, "geosite.dat"));
            String configPath = writeRuntimeConfig(this, configYaml);

            File coreBinary = new File(getApplicationInfo().nativeLibraryDir, "libmihomo.so");
            if (!coreBinary.exists()) {
                appendLog("ERROR: libmihomo.so not found in " + getApplicationInfo().nativeLibraryDir);
                throw new IllegalStateException("libmihomo.so missing");
            }

            appendLog("Starting Mihomo core: " + coreBinary.getAbsolutePath());
            ProcessBuilder pb = new ProcessBuilder(
                coreBinary.getAbsolutePath(),
                "-d",
                runtimeDir.getAbsolutePath(),
                "-f",
                configPath
            );
            // This UID stays outside the VPN for both include and exclude policies.
            AppPolicy policy = new AppPolicy();
            Builder builder = intent.getBooleanExtra(EXTRA_TUN, true) ? createTunnel(intent, policy) : null;
            int proxyPort = intent.getIntExtra(EXTRA_PROXY_PORT, 0);
            if (policy.hasProxy() && (proxyPort <= 0 || proxyPort > 65535 || proxyPort == mixedPort || proxyPort == apiPort))
                throw new IllegalArgumentException("应用代理端口无效");
            pb.environment().put("DISABLE_LOOPBACK_DETECTOR", "true");
            pb.directory(runtimeDir);
            pb.redirectErrorStream(true);
            startCore(pb, startId, mixedPort, apiPort, apiSecret, policy.hasProxy() ? proxyPort : 0);
            if (builder == null) {
                VpnProfile.clear(this);
                running = true;
                code = Activity.RESULT_OK;
                appendLog("本地代理已启动，未开启 VPN，端口 " + mixedPort);
                return;
            }
            appendLog("本地 SOCKS5 和控制接口已就绪，正在建立 VPN");
            tunInterface = builder.establish();
            if (tunInterface == null) {
                throw new IllegalStateException("Failed to establish Android VPN TUN interface");
            }

            File tproxyFile = new File(runtimeDir, "tproxy.yaml");
            String tproxyConf =
                "tunnel:\n" +
                "  mtu: 8500\n" +
                "  ipv4: 172.19.0.1\n" +
                "socks5:\n" +
                "  port: " + mixedPort + "\n" +
                "  address: 127.0.0.1\n" +
                "  udp: 'udp'\n" +
                "mapdns:\n" +
                "  address: 172.19.0.2\n" +
                "  port: 53\n" +
                "  network: 198.18.0.0\n" +
                "  netmask: 255.254.0.0\n" +
                "  cache-size: 10000\n" +
                "misc:\n" +
                "  task-stack-size: 81920\n" +
                "  connect-timeout: 10000\n" +
                "  tcp-read-write-timeout: 300000\n" +
                "  udp-read-write-timeout: 60000\n" +
                "  log-level: warn\n";

            try (FileOutputStream fos = new FileOutputStream(tproxyFile)) {
                fos.write(tproxyConf.getBytes(StandardCharsets.UTF_8));
            }

            checkCurrent(startId);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                if (!continuing) RoutingTunnel.resetUsage();
                routingTunnel = new RoutingTunnel();
                routingTunnel.start(tproxyFile.getAbsolutePath(), tunInterface.getFd(), policy.hasProxy() ? proxyPort : 0, policy,
                    getSystemService(android.net.ConnectivityManager.class));
                appendLog("连接来源应用识别已启用");
                if (policy.hasProxy()) appendLog("应用分流已开启，强制代理入口 127.0.0.1:" + proxyPort + "，其余接管应用按规则");
            } else {
                TProxyService.TProxyStartService(tproxyFile.getAbsolutePath(), tunInterface.getFd());
                tproxyStarted = true;
            }
            checkCurrent(startId);
            VpnProfile.remember(this, intent);
            networkMonitor = new NetworkMonitor(this, apiPort, apiSecret);
            networkMonitor.start();
            running = true;
            appendLog("VPN TUN (172.19.0.1) + MapDNS (172.19.0.2 -> 198.18.0.0/15) -> SOCKS5 127.0.0.1:" + mixedPort);
            code = Activity.RESULT_OK;
        } catch (Exception | LinkageError e) {
            String reason = e.getMessage() == null ? e.toString() : e.getMessage();
            appendLog("ERROR starting VPN: " + reason);
            result.putString("error", reason);
            stopVpnInternal();
            stopSelf(startId);
        } finally {
            if (receiver != null) receiver.send(code, result);
        }
    }

    private void copyAssetIfExists(String assetName, File dest) {
        if (dest.exists() && dest.length() > 50_000) return;
        try (InputStream is = getAssets().open(assetName);
             FileOutputStream fos = new FileOutputStream(dest)) {
            byte[] buf = new byte[8192];
            int len;
            while ((len = is.read(buf)) > 0) {
                fos.write(buf, 0, len);
            }
        } catch (Exception ignored) {
        }
    }

    private void stopVpnInternal() {
        running = false;
        if (networkMonitor != null) {
            networkMonitor.close();
            networkMonitor = null;
        }
        if (routingTunnel != null) {
            routingTunnel.close();
            routingTunnel = null;
        }
        if (tproxyStarted) {
            try {
                TProxyService.TProxyStopService();
            } catch (Exception ignored) {
            }
            tproxyStarted = false;
        }
        if (tunInterface != null) {
            try {
                tunInterface.close();
            } catch (Exception ignored) {
            }
            tunInterface = null;
        }
        if (coreProcess != null) {
            try {
                coreProcess.destroy();
            } catch (Exception ignored) {
            }
            // A scope change starts the next core on the same two ports.
            for (int i = 0; i < 40 && !hasExited(coreProcess); i++) {
                android.os.SystemClock.sleep(25);
            }
            coreProcess = null;
        }
    }

    @Override
    public void onDestroy() {
        latestStartId = 0;
        running = false;
        worker.execute(this::stopVpnInternal);
        super.onDestroy();
    }
}
