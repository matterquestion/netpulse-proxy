package com.netpulse.proxy;

public final class HandoverTest {
    private static void check(boolean result) {
        if (!result) throw new AssertionError();
    }

    public static void main(String[] args) {
        Handover state = new Handover();
        state.available(1);
        check(state.capabilities(1, false) == 0);
        long wifi = state.capabilities(1, true);
        check(state.valid(wifi));
        state.available(1);
        check(state.capabilities(1, true) == 0 && state.valid(wifi));
        state.available(2);
        check(!state.valid(wifi) && state.capabilities(1, true) == 0);
        long cell = state.capabilities(2, true);
        state.lost(1);
        check(state.valid(cell));
        check(state.capabilities(2, false) == 0 && !state.valid(cell));
        long recovered = state.capabilities(2, true);
        check(state.valid(recovered) && !state.valid(cell));
        state.lost(2);
        check(!state.valid(recovered) && state.capabilities(2, true) == 0);
        state.available(1);
        long again = state.capabilities(1, true);
        check(state.valid(again) && !state.valid(wifi));
        System.out.println("Wi-Fi, cellular, duplicate, late, offline and revalidation events passed");
    }
}
