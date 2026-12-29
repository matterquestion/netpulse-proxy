package com.netpulse.proxy;

import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

/** One decision per lwIP TCP/UDP session, before MapDNS or SOCKS translation. */
final class AppPolicy {
    interface Owner {
        int uid(int protocol, InetSocketAddress local, InetSocketAddress remote);
    }

    static final int FRAME = 13;
    private final Set<Integer> bypass = new HashSet<>();
    private final Set<Integer> proxy = new HashSet<>();

    void add(int uid, boolean force) {
        if ((force ? bypass : proxy).contains(uid)) {
            throw new IllegalArgumentException("共享系统 UID 的应用不能分别设为代理和直连");
        }
        (force ? proxy : bypass).add(uid);
    }

    boolean hasProxy() {
        return !proxy.isEmpty();
    }

    private static InetSocketAddress endpoint(byte[] bytes, int offset) throws IOException {
        int port = ((bytes[offset + 4] & 255) << 8) | (bytes[offset + 5] & 255);
        return new InetSocketAddress(InetAddress.getByAddress(Arrays.copyOfRange(bytes, offset, offset + 4)), port);
    }

    // A missing UID cannot safely be treated as an ordinary rule-based flow.
    int ownerUid(byte[] frame, Owner owner) throws IOException {
        if (frame.length != FRAME || (frame[0] != 6 && frame[0] != 17)) return -1;
        return owner.uid(frame[0], endpoint(frame, 1), endpoint(frame, 7));
    }

    byte[] reply(int uid) {
        boolean forced = hasProxy() && (uid < 0 || proxy.contains(uid));
        return new byte[]{ (byte)(forced ? 1 : 0), (byte)(uid >>> 24), (byte)(uid >>> 16),
            (byte)(uid >>> 8), (byte)uid };
    }
}
