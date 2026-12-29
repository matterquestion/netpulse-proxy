package com.netpulse.proxy;

import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.net.Socket;
import java.net.URL;
import java.util.concurrent.TimeUnit;

/** Only checks the two local listeners. Startup must not depend on a remote site. */
final class CoreReadiness {
    interface StartupGuard {
        void check();
    }

    static void await(int mixedPort, int apiPort, String secret, int timeoutMs, StartupGuard guard)
            throws IOException, InterruptedException {
        long deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs);
        String stage;
        IOException failure;
        do {
            guard.check();
            stage = "SOCKS5 端口 " + mixedPort;
            try {
                checkSocks(mixedPort);
                stage = "控制接口 " + apiPort;
                checkApi(apiPort, secret);
                guard.check();
                return;
            } catch (IOException e) {
                failure = e;
            }
            Thread.sleep(150);
        } while (System.nanoTime() < deadline);
        guard.check();
        throw new IOException(stage + " 未就绪，" + failure, failure);
    }

    private static void checkSocks(int port) throws IOException {
        try (Socket socket = new Socket(Proxy.NO_PROXY)) {
            socket.connect(new InetSocketAddress("127.0.0.1", port), 500);
            socket.setSoTimeout(800);
            // SOCKS5 greeting, one method (no authentication), as used by hev-tunnel.
            socket.getOutputStream().write(new byte[] {5, 1, 0});
            InputStream in = socket.getInputStream();
            if (in.read() != 5 || in.read() != 0) {
                throw new IOException("SOCKS5 握手失败，请检查是否有端口冲突");
            }
        }
    }

    private static void checkApi(int port, String secret) throws IOException {
        URL url = new URL("http://127.0.0.1:" + port + "/version");
        HttpURLConnection conn = (HttpURLConnection) url.openConnection(Proxy.NO_PROXY);
        try {
            conn.setInstanceFollowRedirects(false);
            conn.setUseCaches(false);
            conn.setConnectTimeout(500);
            conn.setReadTimeout(800);
            if (secret != null && !secret.isEmpty()) {
                conn.setRequestProperty("Authorization", "Bearer " + secret);
            }
            int status = conn.getResponseCode();
            if (status != 200) throw new IOException("HTTP " + status);
        } finally {
            conn.disconnect();
        }
    }
}
