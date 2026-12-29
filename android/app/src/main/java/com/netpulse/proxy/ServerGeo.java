package com.netpulse.proxy;

import com.maxmind.db.Reader;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetAddress;
import java.util.Map;

/** Look up the server endpoint, never a country inferred from a subscription name. */
final class ServerGeo implements AutoCloseable {
    private final Reader db;

    ServerGeo(InputStream input) throws IOException {
        db = new Reader(input);
    }

    String country(InetAddress address) throws IOException {
        Map<?, ?> record = db.get(address, Map.class);
        if (record == null) return "";
        Object country = record.get("country");
        if (!(country instanceof Map)) return "";
        Object code = ((Map<?, ?>)country).get("iso_code");
        return code instanceof String && ((String)code).matches("[A-Z]{2}") ? (String)code : "";
    }

    @Override public void close() throws IOException { db.close(); }
}
