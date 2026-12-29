package com.netpulse.proxy;

/** Serialize default-network events. A ticket is valid only for one uninterrupted
 * period of validated connectivity, even when the same network returns. */
final class Handover {
    private Long current;
    private boolean ready;
    private long revision;

    synchronized void available(long id) {
        if (current != null && current == id) return;
        current = id;
        ready = false;
        revision++;
    }

    synchronized void lost(long id) {
        if (current == null || current != id) return;
        current = null;
        ready = false;
        revision++;
    }

    synchronized long capabilities(long id, boolean usable) {
        if (current == null || current != id || ready == usable) return 0;
        ready = usable;
        revision++;
        return ready ? revision : 0;
    }

    synchronized boolean valid(long ticket) {
        return ready && ticket == revision;
    }
}
