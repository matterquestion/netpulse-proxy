# Android mixed application routing

On Android 10+ the ARM64 libnetpulse-routing.so identifies socket owners for every TUN scope. Older systems keep the original tunnel. VPN-excluded packages use the system network. The native side sends a 13-byte record before opening SOCKS. It contains the IP protocol, original IPv4 source address and port, and original IPv4 destination address and port, in network byte order. The Java thread replies with one listener selector byte (0 for normal, 1 for forced) and the 32-bit UID in network byte order (-1 for unknown).

During a session the native code associates the UID with the local SOCKS socket's source port, protocol, listener port and start time. TCP is registered before the handshake and UDP after SOCKS association. Closing a session removes its record. Only loopback SOCKS traffic with a matching live record is eligible for app assignment. Shared UIDs are handled as a unit. The app does not store browsing history.

Android UID lookup is at session creation. The tunnel only supports IPv4, consistent with the normal VPN configuration. MapDNS queries stay local. An unknown owner or an unavailable policy stream falls back to the forced listener if a forced list is configured, otherwise to the normal listener. No policy applies while the VPN is stopped. Applications sharing an Android UID share one policy.

## Session accounting

The ARM64 tunnel accumulates TCP stream payload and UDP datagram payload for each Android UID in native memory. Reading the counters does not reset them. Each snapshot contains triples of UID, upload bytes and download bytes. UID -1 includes unattributed sessions. These totals include completed sessions, even while the WebView is suspended. They exclude SOCKS headers and bypassed apps. The UI keeps app totals separate from the list of live destinations.

A fresh VPN session or explicit reset clears the counters. A scope change in the same running service preserves them. Restarting the Android process loses session counters. No per-app destination history is written to disk.

## Always-on operation

Connect from NetPulse before enabling Android's always-on VPN for the app. The service stores the last working TUN configuration in its private no-backup directory. Manual stop, authorization revocation or switching to local proxy mode clears the active profile. A failed core can restart up to three times while keeping the current tunnel. A change in the default network triggers a new check for automatic groups without modifying manual node selections.

For a device check, generate traffic from two apps with the screen off. Verify that byte totals increase after reopening NetPulse and remain stable after the connections close. Expand each app, change one policy and verify that the others stay intact. Switch from Wi-Fi to cellular with both a manual and an automatic node. Check system-managed startup after reboot, then verify that a manual disconnect does not schedule a retry.

## Rebuild the library

Run from the repository root with Git and NDK r27c (27.2.12479018). Use a fresh checkout. On Windows use ndk-build.cmd in place of ndk-build.

```sh
git -c core.autocrlf=false clone --no-checkout https://github.com/heiher/hev-socks5-tunnel.git .toolchain/hev-build
cd .toolchain/hev-build
git -c core.autocrlf=false checkout --detach 7e0a318bb157b25f660fdf5477b8e89a13097065
git -c core.autocrlf=false submodule update --init --recursive
git apply ../../android/routing/hev.patch
ndk-build -j8 NDK_PROJECT_PATH=. APP_BUILD_SCRIPT=./Android.mk NDK_APPLICATION_MK=./Application.mk APP_ABI=arm64-v8a APP_MODULES=netpulse-routing
cp libs/arm64-v8a/libnetpulse-routing.so ../../android/app/src/main/jniLibs/arm64-v8a/
```

Upstream licensing notices are packaged as assets/hev-notices.txt. To test policy classification from the repository root with JDK 17, run the following commands.

```sh
javac -encoding UTF-8 -d .toolchain/host-tests android/app/src/main/java/com/netpulse/proxy/AppPolicy.java android/routing/AppPolicyTest.java
java -cp .toolchain/host-tests com.netpulse.proxy.AppPolicyTest
```

For a device check, set a single test domain to DIRECT. Access it from three separate Android UIDs with proxy, bypass and default policies. The forced connection should have inboundName app-proxy, the default one should match DIRECT, and the bypass app should have no entry. Repeat with a proxy rule, restart the VPN, and verify the assignments persist.
