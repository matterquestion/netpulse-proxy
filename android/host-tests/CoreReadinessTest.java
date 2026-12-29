package com.netpulse.proxy;

import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.util.Arrays;
import java.util.concurrent.atomic.AtomicInteger;

// JDK 17 host test. No Android device, external network, or subscription required.
public final class CoreReadinessTest {
    public static void main(String[] args) throws Exception {
        InetAddress local = InetAddress.getByName("127.0.0.1");
        HttpServer api = HttpServer.create(new InetSocketAddress(local, 0), 0);
        api.createContext("/version", request -> {
            boolean authenticated = "Bearer test".equals(request.getRequestHeaders().getFirst("Authorization"));
            request.sendResponseHeaders(authenticated ? 200 : 401, -1);
            request.close();
        });
        api.start();
        try (ServerSocket socks = new ServerSocket(0, 20, local)) {
            int port = socks.getLocalPort();
            int controller = api.getAddress().getPort();
            long started = System.nanoTime();
            // Simulate a slow cold start beyond both old timeouts.
            Thread peer = new Thread(() -> {
                try {
                    while (!socks.isClosed()) {
                        try (Socket client = socks.accept()) {
                            byte[] greeting = client.getInputStream().readNBytes(3);
                            if (!Arrays.equals(greeting, new byte[]{5, 1, 0})) throw new AssertionError();
                            if (System.nanoTime() - started > 5_000_000_000L) {
                                client.getOutputStream().write(new byte[]{5, 0});
                            }
                        }
                    }
                } catch (IOException e) {
                    if (!socks.isClosed()) throw new AssertionError(e);
                }
            });
            peer.setDaemon(true);
            peer.start();

            expectFailure(port, controller, "test", "SOCKS5");
            CoreReadiness.await(port, controller, "test", 9000, () -> {});
            System.out.println("PASS slow startup, elapsed ms = " + (System.nanoTime() - started) / 1_000_000);
            expectFailure(port, controller, "wrong-secret", "HTTP 401");
            AtomicInteger checks = new AtomicInteger();
            try {
                CoreReadiness.await(port, controller, "test", 15000, () -> {
                    if (checks.incrementAndGet() == 2) throw new IllegalStateException("cancelled");
                });
                throw new AssertionError("ignored cancellation");
            } catch (IllegalStateException expected) {
                if (!"cancelled".equals(expected.getMessage())) throw expected;
                System.out.println("PASS cancellation before tunnel setup");
            }
        } finally {
            api.stop(0);
        }
    }

    private static void expectFailure(int port, int api, String secret, String reason) throws Exception {
        try {
            CoreReadiness.await(port, api, secret, 350, () -> {});
            throw new AssertionError("wrongly reported readiness");
        } catch (IOException failure) {
            if (!failure.getMessage().contains(reason)) throw failure;
            System.out.println("PASS failed with " + reason);
        }
    }
}
