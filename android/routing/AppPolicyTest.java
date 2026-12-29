package com.netpulse.proxy;

public final class AppPolicyTest {
    public static void main(String[] args) throws Exception {
        AppPolicy p = new AppPolicy();
        if (p.reply(-1)[0] != 0) throw new AssertionError("unknown without proxy");
        p.add(10123, true);
        p.add(10124, false);
        if (!p.hasProxy()) throw new AssertionError();
        try {
            p.add(10124, true);
            throw new AssertionError("shared UID conflict");
        } catch (IllegalArgumentException expected) { }
        for (int proto : new int[] {6, 17}) {
            byte[] input = {(byte)proto, (byte)172, 19, 0, 1, (byte)0xc3, 0x50, (byte)198, 18, 0, 9, 1, (byte)0xbb};
            for (int uid : new int[] {10123, 10125, -1}) {
                int result = p.ownerUid(input, (protocol,local,remote) -> {
                    if (protocol != proto || local.getPort() != 50000 || remote.getPort() != 443 ||
                        !local.getAddress().getHostAddress().equals("172.19.0.1") ||
                        !remote.getAddress().getHostAddress().equals("198.18.0.9")) throw new AssertionError("tuple");
                    return uid;
                });
                byte[] reply = p.reply(result);
                if (reply[0] != (uid == 10125 ? 0 : 1) || java.nio.ByteBuffer.wrap(reply).getInt(1) != uid)
                    throw new AssertionError("policy");
            }
        }
        System.out.println("PASS TCP/UDP UID routing, unknown owner, shared UID");
    }
}
