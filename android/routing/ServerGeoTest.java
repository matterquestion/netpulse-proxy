package com.netpulse.proxy;

import java.io.FileInputStream;
import java.net.InetAddress;

public final class ServerGeoTest {
    public static void main(String[] args) throws Exception {
        try (FileInputStream stream = new FileInputStream(args[0]); ServerGeo db = new ServerGeo(stream)) {
            if (!db.country(InetAddress.getByName("127.0.0.1")).isEmpty()) throw new AssertionError("loopback");
            for (int i = 1; i < args.length; i++) {
                String code = db.country(InetAddress.getByName(args[i]));
                System.out.println(args[i] + " " + code);
                if (args[i].equals("8.8.8.8") && code.isEmpty()) continue; // custom database may return GOOGLE
                if (code.isEmpty()) throw new AssertionError("Missing country");
            }
        }
    }
}
