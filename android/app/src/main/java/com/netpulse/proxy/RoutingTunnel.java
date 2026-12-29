package com.netpulse.proxy;

import android.net.ConnectivityManager;
import android.os.ParcelFileDescriptor;
import java.io.Closeable;
import java.io.DataInputStream;
import java.io.FileOutputStream;
import java.io.IOException;

/** Android 10+ tunnel. The library borrows both FDs until stop joins its thread. */
final class RoutingTunnel implements Closeable {
    static { System.loadLibrary("netpulse-routing"); }

    static native long[] usage();
    static native void resetUsage();
    static native int lookupOwner(int protocol, int sourcePort, int listener, long startedAt);
    private static native boolean TProxyStartService(String config, int tunFd, int policyFd, int proxyPort);
    private static native boolean TProxyStopService();
    private static native boolean TProxyIsRunning();
    private static native long[] TProxyGetStats();

    private final ParcelFileDescriptor[] pair;
    private volatile boolean closed;
    private boolean started;

    RoutingTunnel() throws IOException {
        pair = ParcelFileDescriptor.createSocketPair();
    }

    void start(String config, int tunFd, int proxyPort, AppPolicy policy, ConnectivityManager manager)
            throws IOException {
        if (manager == null) throw new IOException("无法获取 Android 连接管理器");
        Thread thread = new Thread(() -> serve(policy, manager), "netpulse-owner");
        thread.start();
        started = TProxyStartService(config, tunFd, pair[0].getFd(), proxyPort);
        if (!started) throw new IOException("应用分流隧道启动失败");
        android.os.SystemClock.sleep(100);
        if (!TProxyIsRunning()) throw new IOException("应用分流隧道异常退出");
    }

    private void serve(AppPolicy policy, ConnectivityManager manager) {
        boolean warned = false;
        byte[] frame = new byte[AppPolicy.FRAME];
        try (DataInputStream in = new DataInputStream(new ParcelFileDescriptor.AutoCloseInputStream(pair[1]));
             FileOutputStream out = new FileOutputStream(pair[1].getFileDescriptor())) {
            AppPolicy.Owner owner = manager::getConnectionOwnerUid;
            while (!closed) {
                in.readFully(frame);
                int uid;
                try {
                    uid = policy.ownerUid(frame, owner);
                } catch (RuntimeException e) {
                    uid = -1;
                }
                if (uid < 0 && !warned) {
                    NetPulseVpnService.appendLog("WARN: 部分连接无法识别来源应用" + (policy.hasProxy() ? "，将使用主节点" : ""));
                    warned = true;
                }
                out.write(policy.reply(uid));
            }
        } catch (IOException e) {
            if (!closed) NetPulseVpnService.appendLog("ERROR: 应用识别中断，请重连" + (policy.hasProxy() ? "，接管的连接暂时使用主节点" : ""));
        }
    }

    @Override public void close() {
        closed = true;
        if (started) TProxyStopService();
        for (ParcelFileDescriptor fd : pair) {
            try { fd.close(); } catch (IOException ignored) { }
        }
    }
}
