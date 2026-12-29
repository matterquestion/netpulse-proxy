import { capturePolicy, defaultRouting, effectiveMode, exitPort } from '../../shared/routing';
import { mapConnection, ownerQuery, type ConnectionReport } from '../../shared/connectionInfo';
import { Capacitor, registerPlugin } from '@capacitor/core';
import type { NetPulseApi } from '../../../electron/preload';
import { buildMihomoConfigYaml, mobileGroups } from '../../shared/configBuilder';
import { todayKey } from '../../shared/format';
import { parseMobileLog } from '../../shared/mobileLog';
import {
  ActiveConnection,
  ConnectionOwner,
  AppUsage,
  ServerLocation,
  AndroidApp,
  AppSettings,
  AppStateSnapshot,
  ConnectivityReport,
  DailyTrafficPoint,
  GeoIpInfo,
  LogEntry,
  NodeSourceType,
  PROXY_GROUPS,
  ProxyMode,
  ProxyGroupState,
  ProxyNode,
  SubscriptionSource,
  TrafficStats
} from '../../shared/types';
import { parseProxyInput, parseSubscriptionUserInfo } from '../../shared/uriParser';

declare global {
  interface Window {
    netpulse?: NetPulseApi;
  }
}

interface NetPulseAndroidNativePlugin {
  connectionOwners(input: { flows: ReturnType<typeof ownerQuery> }): Promise<{owners?: Record<string, ConnectionOwner>; usage?: AppUsage[]}>;
  resetAppUsage(): Promise<void>;
  openVpnSettings(): Promise<void>;
  rememberSelection(input:{configYaml:string}):Promise<void>;
  locateServers(input: { hosts: string[] }): Promise<Record<string, ServerLocation>>;
  listAndroidApps(input: {selected: string[]}): Promise<{ apps: AndroidApp[] }>;
  startVpn(options: {
    tunEnabled: boolean;
    scope: string;
    packages: string[];
    proxyPackages?: string[];
    proxyPort?: number;
    configYaml: string;
    mixedPort: number;
    apiPort: number;
    apiSecret: string;
  }): Promise<{ ok: boolean; error?: string }>;
  reloadConfig(options: {
    configYaml: string;
    apiPort: number;
    apiSecret: string;
  }): Promise<{ ok: boolean; error?: string }>;
  stopVpn(): Promise<{ ok: boolean }>;
  getVpnStatus(): Promise<{ running: boolean; version?: string; coreInstalled?: boolean; coreSession?: string; networkRevision?: number; restoring?:boolean }>;
  getCoreLogs(options: { since: number }): Promise<{ lines: string[] }>;
  clearCoreLogs(): Promise<void>;
  tcpPing(options: {
    host: string;
    port: number;
    timeoutMs?: number;
  }): Promise<{ delayMs: number | null; error?: string }>;
  mihomoApi(options: {
    method: string;
    path: string;
    apiPort: number;
    apiSecret: string;
    body?: string;
    timeoutMs?: number;
  }): Promise<{ statusCode: number; body: string }>;
  fetchUrl(options: {
    url: string;
    viaProxy?: boolean;
    proxyPort?: number;
  }): Promise<{ statusCode: number; body: string; userInfoHeader?: string; latencyMs: number }>;
  probeExitIp(options: { proxyPort: number }): Promise<GeoIpInfo>;
  probeNetwork(options: {
    exitPort?: number;
    proxyPort?: number;
  }): Promise<{
    proxyIp: GeoIpInfo | null;
    directIp: GeoIpInfo | null;
    connectivity: ConnectivityReport;
  }>;
}

const AndroidVpn = registerPlugin<NetPulseAndroidNativePlugin>('NetPulseVpn');

const STORAGE_KEY = 'netpulse_mobile_web_state_v1';

interface LocalMobileStore {
  checkpoint?: {id:string; up:number; down:number};
  settings: AppSettings;
  subscriptions: SubscriptionSource[];
  nodes: ProxyNode[];
  selectedGroup: string;
  selectedNode: string;
  aiNode: string;
  totalUploadBytes: number;
  totalDownloadBytes: number;
  dailyHistory: DailyTrafficPoint[];
}

function loadLocalStore(): LocalMobileStore {
  const fallback: LocalMobileStore = {
    settings: {
      mixedPort: 7897,
      apiPort: 9097,
      apiSecret: 'netpulse-local-secret',
      mode: 'rule',
      allowLan: false,
      systemProxyEnabled: false,
      tunEnabled: true,
      appRouting: defaultRouting,
      autoConnectOnLaunch: false,
      autoTestIntervalSec: 600,
      testUrl: 'http://www.gstatic.com/generate_204',
      customCorePath: '',
      customRules: []
    },
    subscriptions: [],
    nodes: [],
    selectedGroup: PROXY_GROUPS.MAIN,
    selectedNode: PROXY_GROUPS.AUTO,
    aiNode: PROXY_GROUPS.MAIN,
    totalUploadBytes: 0,
    totalDownloadBytes: 0,
    dailyHistory: []
  };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<LocalMobileStore>;
    return {
      ...fallback,
      ...parsed,
      selectedGroup: PROXY_GROUPS.MAIN,
      selectedNode: parsed.selectedGroup === PROXY_GROUPS.AI ? PROXY_GROUPS.AUTO : parsed.selectedNode || PROXY_GROUPS.AUTO,
      aiNode: parsed.aiNode || (parsed.selectedGroup === PROXY_GROUPS.AI && parsed.selectedNode) || PROXY_GROUPS.MAIN,
      nodes: (parsed.nodes || []).map(n => n.delayKind ? n : { ...n, delayMs: undefined }),
      settings: {
        ...fallback.settings,
        ...parsed.settings,
        // Old Android builds always captured all apps, even if the old display toggle was off.
        tunEnabled: parsed.settings?.appRouting ? parsed.settings.tunEnabled : true
      }
    };
  } catch {
    return fallback;
  }
}

function saveLocalStore(data: LocalMobileStore): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    // Ignore storage quota errors
  }
}

function createMobileOrWebAdapter(): NetPulseApi {
  const isAndroid = Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  let store = loadLocalStore();
  let running = false;
  let proxyIp: GeoIpInfo | null = null;
  let directIp: GeoIpInfo | null = null;
  let connectivity: ConnectivityReport | null = null;
  let activeConnections: ActiveConnection[] = [];
  let appUsage: AppUsage[] | undefined;
  let upSpeedBps = 0;
  let downSpeedBps = 0;
  let sessionUploadBytes = 0;
  let sessionDownloadBytes = 0;
  let lastUploadTotal = 0;
  let lastDownloadTotal = 0;
  type VisibleTab = Parameters<NonNullable<NetPulseApi['setVisibleTab']>>[0] | 'all';
  let tab: VisibleTab = 'all';
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let sample: (() => Promise<void>) | undefined;
  let activeCount = 0;
  let needExit = false;
  const visible = () => tab !== null && (typeof document === 'undefined' || !document.hidden);
  const showExit = () => visible() && (tab === 'all' || tab === 'dashboard');
  let lastSequence = 0;
  let generation = 0;
  let checkingExit = false;
  let exitTimer: ReturnType<typeof setTimeout> | undefined;
  let liveGroups: ProxyGroupState[] = [];
  let polling = false;
  let pollSession = 0;
  let lastNetwork = 0;
  const invalidateProbe = () => {
    generation++;
    clearTimeout(exitTimer);
    proxyIp = directIp = connectivity = null;
    needExit = isAndroid && running;
    checkingExit = needExit && showExit();
    if (checkingExit) {
      const request = generation;
      exitTimer = setTimeout(async () => {
        exitTimer = undefined;
        if (!showExit() || request !== generation) return;
        needExit = false;
        try {
          const result = await AndroidVpn.probeExitIp({ proxyPort: exitPort(store.settings) });
          if (request === generation) proxyIp = result;
        } catch (err) {
          if (request === generation) pushLog('warn', '出口 IP 查询失败 ' + String(err));
        } finally {
          if (request === generation) {
            checkingExit = false;
            emit();
          }
        }
      }, 450);
    }
  };

  const logs: LogEntry[] = [];
  const stateListeners = new Set<(s: AppStateSnapshot) => void>();
  const trafficListeners = new Set<(t: TrafficStats) => void>();
  const connListeners = new Set<(c: ActiveConnection[]) => void>();
  const logListeners = new Set<(l: LogEntry) => void>();

  const pushLog = (
    level: LogEntry['level'],
    message: string,
    source: LogEntry['source'] = 'app',
    time = new Date().toTimeString().slice(0, 8)
  ) => {
    const entry: LogEntry = {
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      time,
      level,
      source,
      message
    };
    logs.push(entry);
    if (logs.length > 350) logs.splice(0, logs.length - 350);
    logListeners.forEach((cb) => cb(entry));
  };

  const getToday = () => {
    const key = todayKey();
    const hit = store.dailyHistory.find((d) => d.date === key);
    return hit
      ? { uploadBytes: hit.uploadBytes, downloadBytes: hit.downloadBytes }
      : { uploadBytes: 0, downloadBytes: 0 };
  };

  let dirty = false;
  let lastSave = 0;
  const flushTraffic = () => {
    if (!dirty) return;
    saveLocalStore(store);
    lastSave = Date.now();
    dirty = false;
  };

  const addDelta = (upDelta: number, downDelta: number) => {
    if (upDelta <= 0 && downDelta <= 0) return;
    store.totalUploadBytes += upDelta;
    store.totalDownloadBytes += downDelta;
    const key = todayKey();
    let entry = store.dailyHistory.find((d) => d.date === key);
    if (!entry) {
      entry = { date: key, uploadBytes: 0, downloadBytes: 0 };
      store.dailyHistory.push(entry);
      if (store.dailyHistory.length > 30) store.dailyHistory = store.dailyHistory.slice(-30);
    }
    entry.uploadBytes += upDelta;
    entry.downloadBytes += downDelta;
    dirty = true;
    if (Date.now() - lastSave >= 30000) flushTraffic();
  };

  const makeTraffic = (): TrafficStats => {
    const today = getToday();
    return {
      upSpeedBps,
      downSpeedBps,
      sessionUploadBytes,
      sessionDownloadBytes,
      todayUploadBytes: today.uploadBytes,
      todayDownloadBytes: today.downloadBytes,
      totalUploadBytes: store.totalUploadBytes,
      totalDownloadBytes: store.totalDownloadBytes,
      activeConnections: activeCount,
      appUsage,
      dailyHistory: store.dailyHistory
    };
  };

  const makeSnapshot = (): AppStateSnapshot => ({
    core: {
      installed: isAndroid,
      running,
      corePath: isAndroid ? 'embedded://libmihomo.so' : 'browser-preview',
      version: isAndroid ? 'mihomo-v1.19.2' : 'preview',
      geoipInstalled: isAndroid,
      isAdmin: isAndroid,
      platform: isAndroid ? 'android' : 'web',
      lastError: null,
      downloading: false,
      downloadProgress: 0,
      downloadMessage: ''
    },
    settings: store.settings,
    subscriptions: store.subscriptions,
    nodes: store.nodes,
    groups: [...mobileGroups(store.nodes, store.selectedNode, store.aiNode), ...liveGroups],
    selectedGroup: PROXY_GROUPS.MAIN,
    selectedNode: store.selectedNode,
    traffic: makeTraffic(),
    proxyIp,
    checkingExit,
    directIp,
    connectivity
  });

  const emit = () => {
    const snap = makeSnapshot();
    stateListeners.forEach((cb) => cb(snap));
  };

  const buildAndroidYaml = (data = store) =>
    buildMihomoConfigYaml({
      nodes: data.nodes,
      settings: data.settings,
      mobileSelection: { main: data.selectedNode, ai: data.aiNode },
      hasGeoipDb: true,
      hasGeositeDb: true,
      tunAvailable: false
    });

  const callMihomo = async (method: string, path: string, bodyObj?: unknown, timeoutMs = 6000) => {
    const res = await AndroidVpn.mihomoApi({
      method,
      path,
      apiPort: store.settings.apiPort,
      apiSecret: store.settings.apiSecret,
      body: bodyObj !== undefined ? JSON.stringify(bodyObj) : undefined,
      timeoutMs
    });
    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw new Error(`Mihomo API ${res.statusCode}: ${res.body}`);
    }
    return res.body ? JSON.parse(res.body) : null;
  };

  const syncCoreLogsFromAndroid = async () => {
    if (!isAndroid) return;
    try {
      const { lines } = await AndroidVpn.getCoreLogs({ since: lastSequence });
      for (const raw of lines) {
        const line = parseMobileLog(raw);
        if (line.seq <= lastSequence) continue;
        lastSequence = line.seq;
        pushLog(line.level, line.message, 'core', line.time);
      }
    } catch {
      // Logs are optional while the service is starting.
    }
  };

  const refreshActiveGroup = async () => {
    const name = store.selectedNode;
    if (!isAndroid || !running || !visible() || store.nodes.some(n => n.name === name)) return;
    const group = await callMihomo('GET', '/proxies/' + encodeURIComponent(name));
    if (!running || name !== store.selectedNode || !group?.now || liveGroups[0]?.now === group.now) return;
    if (liveGroups[0]?.now && effectiveMode(store.settings) !== 'direct') invalidateProbe();
    liveGroups = [{ name, type: group.type, now: group.now, all: group.all || [] }];
    emit();
  };

  const launchAndroid = (data: LocalMobileStore) => AndroidVpn.startVpn({
    ...capturePolicy(data.settings),
    configYaml: buildAndroidYaml(data),
    mixedPort: data.settings.mixedPort,
    apiPort: data.settings.apiPort,
    apiSecret: data.settings.apiSecret
  });

  let applying = false;
  const applyConfig = async (changes: Partial<LocalMobileStore>) => {
    if (applying) throw new Error('正在应用配置，请稍后再试');
    const next = { ...store, ...changes };
    const [main, ai] = mobileGroups(next.nodes, next.selectedNode, next.aiNode);
    next.selectedNode = main.now;
    next.aiNode = ai.now;
    const captureChanged = JSON.stringify(capturePolicy(next.settings)) !== JSON.stringify(capturePolicy(store.settings))
      || next.settings.appRouting?.forceProxy !== store.settings.appRouting?.forceProxy;
    if (isAndroid && running) {
      if (!next.nodes.length && effectiveMode(next.settings) !== 'direct') throw new Error('请先断开 VPN 再移除最后一个节点');
      if (next.settings.mixedPort !== store.settings.mixedPort || next.settings.apiPort !== store.settings.apiPort) {
        throw new Error('请先断开 VPN 再修改端口');
      }
      applying = true;
      try {
        if (captureChanged) {
          // Android fixes the app list at establish(). A YAML reload cannot change it.
          stopAndroidPolling();
          try {
            const result = await launchAndroid(next);
            if (!result.ok) throw new Error(result.error || '重新连接失败');
            running = true;
            startAndroidPolling();
          } catch (err) {
            running = (await AndroidVpn.getVpnStatus().catch(() => ({ running: false }))).running;
            if (running) startAndroidPolling();
            else invalidateProbe();
            await syncCoreLogsFromAndroid();
            emit();
            throw err;
          }
        } else {
          const res = await AndroidVpn.reloadConfig({
            configYaml: buildAndroidYaml(next),
            apiPort: store.settings.apiPort,
            apiSecret: store.settings.apiSecret
          });
          if (!res.ok) throw new Error(res.error || '内核拒绝配置');
        }
      } finally {
        applying = false;
      }
    }
    Object.assign(store, changes, { selectedNode: next.selectedNode, aiNode: next.aiNode });
    liveGroups = [];
    invalidateProbe();
    saveLocalStore(store);
    emit();
    void refreshActiveGroup().catch(() => {});
  };

  const testSingleNodeInternal = async (node: ProxyNode): Promise<number | null> => {
    if (!isAndroid) return null;

    // 1. If VPN & Mihomo core are running, prefer real proxy URL delay test
    if (running) {
      try {
        const path = `/proxies/${encodeURIComponent(node.name)}/delay?timeout=5000&url=${encodeURIComponent(store.settings.testUrl)}`;
        const res = (await callMihomo('GET', path, undefined, 6500)) as { delay?: number } | null;
        if (typeof res?.delay === 'number' && res.delay > 0) {
          return res.delay;
        }
      } catch (err) {
        pushLog('warn', `网页检测 [${node.name}] 失败: ${String(err)}`);
      }
      return null;
    }

    // 2. TCP socket handshake latency test (works even before VPN is turned on!)
    try {
      const tcp = await AndroidVpn.tcpPing({
        host: node.server,
        port: node.port,
        timeoutMs: 4000
      });
      return typeof tcp?.delayMs === 'number' && tcp.delayMs > 0 ? tcp.delayMs : null;
    } catch {
      return null;
    }
  };

  const schedule = (immediate: boolean) => {
    clearInterval(pollTimer);
    pollTimer = undefined;
    if (!sample || !running || !visible()) return;
    pollTimer = setInterval(sample, tab === 'settings' || tab === 'nodes' ? 8000 : 2000);
    if (immediate) void sample();
  };

  const startAndroidPolling = () => {
    if (!isAndroid) return;
    if (pollTimer) clearInterval(pollTimer);
    const session = ++pollSession;
    lastUploadTotal = 0;
    lastDownloadTotal = 0;
    sessionUploadBytes = 0;
    sessionDownloadBytes = 0;

    let ticks = 0;
    let lastCore: string | undefined;
    let lastTick = Date.now();
    sample = async () => {
      if (polling || !running || !visible() || session !== pollSession) return;
      polling = true;
      try {
        if (tab === 'logs' || tab === 'all') await syncCoreLogsFromAndroid();
        if (!visible() || !running || session !== pollSession) return;
        const status = await AndroidVpn.getVpnStatus();
        if (!visible() || session !== pollSession) return;
        if (!status.running) {
          running = false;
          stopAndroidPolling();
          emit();
          return;
        }
        const changed = status.networkRevision !== undefined && lastNetwork !== status.networkRevision;
        if (changed) {
          lastNetwork = status.networkRevision!;
          invalidateProbe();
          emit();
        }
        if (changed || tab === 'nodes' || ++ticks % 5 === 0) void refreshActiveGroup().catch(() => {});
        if (tab !== 'traffic' && tab !== 'dashboard' && tab !== 'all') return;
        const data = (await callMihomo('GET', '/connections', undefined, 2500)) as ConnectionReport | null;

        if (!visible() || !data || !running || session !== pollSession) return;
        const upTotal = Number(data.uploadTotal || 0);
        const downTotal = Number(data.downloadTotal || 0);
        const firstPoll = status.coreSession && status.coreSession !== lastCore;
        if (firstPoll) {
          const saved = store.checkpoint;
          lastUploadTotal = saved && saved.id === status.coreSession ? saved.up : 0;
          lastDownloadTotal = saved && saved.id === status.coreSession ? saved.down : 0;
          lastCore = status.coreSession;
        }
        if (status.coreSession) store.checkpoint = { id:status.coreSession, up:upTotal, down:downTotal };
        const upDelta = Math.max(0, upTotal - lastUploadTotal);
        const downDelta = Math.max(0, downTotal - lastDownloadTotal);
        lastUploadTotal = upTotal;
        lastDownloadTotal = downTotal;
        sessionUploadBytes = upTotal;
        sessionDownloadBytes = downTotal;
        const seconds = Math.max(0.1, (Date.now() - lastTick) / 1000);
        lastTick = Date.now();
        upSpeedBps = firstPoll || seconds > 10 ? 0 : Math.round(upDelta / seconds);
        downSpeedBps = firstPoll || seconds > 10 ? 0 : Math.round(downDelta / seconds);
        addDelta(upDelta, downDelta);

        const raw = (data.connections || []).filter(c => c.metadata?.inboundName !== 'exit-probe');
        activeCount = raw.length;
        if (tab === 'traffic' || tab === 'all') {
          const report = store.settings.tunEnabled
            ? await AndroidVpn.connectionOwners({ flows: raw.flatMap(ownerQuery) }).catch(() => undefined)
            : undefined;
          if (!visible() || session !== pollSession || !running) return;
          appUsage = report?.usage ?? appUsage;
          activeConnections = raw.map(c => ({ ...mapConnection(c), owner: report?.owners?.[c.id] }));
          connListeners.forEach(cb => cb(activeConnections));
        }
        const tSnap = makeTraffic();
        trafficListeners.forEach(cb => cb(tSnap));
      } catch {
        // Core may still be starting
      } finally {
        polling = false;
      }
    };
    schedule(false);
  };

  const stopAndroidPolling = () => {
    pollSession++;
    sample = undefined;
    schedule(false);
    flushTraffic();
    activeCount = 0;
    upSpeedBps = 0;
    downSpeedBps = 0;
    activeConnections = [];
    appUsage = undefined;
    liveGroups = [];
    invalidateProbe();
    connListeners.forEach(cb => cb([]));
  };

  return {
    setVisibleTab: next => {
      if (!isAndroid || next === tab) return;
      tab = next;
      if (!visible()) flushTraffic();
      if (!showExit() && needExit) {
        clearTimeout(exitTimer);
        checkingExit = false;
      } else if (needExit) invalidateProbe();
      schedule(true);
    },
    openVpnSettings: () => AndroidVpn.openVpnSettings(),
    locateServers: async hosts => isAndroid ? AndroidVpn.locateServers({ hosts }) : {},
    listAndroidApps: async () => {
      const r = store.settings.appRouting ?? defaultRouting;
      return isAndroid ? (await AndroidVpn.listAndroidApps({selected: [...r.packages, ...r.proxyPackages ?? []]})).apps : [];
    },
    getSnapshot: async () => {
      if (isAndroid) {
        try {
          const st = await AndroidVpn.getVpnStatus();
          if (st.restoring && !running && !applying) {
            setTimeout(async () => {
              if (running || applying || sample || !visible()) return;
              const api = getNetPulseBridge();
              await api.getSnapshot();
              emit();
            }, 1000);
          }
          if (!sample) lastNetwork = st.networkRevision ?? 0;
          running = Boolean(st.running);
          if (!running && sample) stopAndroidPolling();
          if (visible() && (tab === 'all' || tab === 'logs')) await syncCoreLogsFromAndroid();
          if (running && !sample) {
            invalidateProbe();
            startAndroidPolling();
            void refreshActiveGroup().catch(() => {});
          }
        } catch {
          // Ignore
        }
      }
      return makeSnapshot();
    },
    getLogs: async () => {
      await syncCoreLogsFromAndroid();
      return [...logs];
    },
    clearLogs: async () => {
      logs.length = 0;
      if (isAndroid) await AndroidVpn.clearCoreLogs().catch(() => {});
    },
    downloadCore: async () => ({
      ok: false,
      error: isAndroid ? 'Android 版已内置 Mihomo 内核' : '请在 Windows Electron 桌面版中下载内核'
    }),
    importCoreFile: async () => ({ ok: false, error: '仅桌面版支持手动导入内核文件' }),
    startCore: async () => {
      if (isAndroid) {
        if (applying) return { ok: false, error: '正在应用配置' };
        if (!store.nodes.length && effectiveMode(store.settings) !== 'direct') return { ok: false, error: '请先添加节点或切换到全局直连' };
        applying = true;
        let res;
        try {
          res = await launchAndroid(store);
        } finally {
          applying = false;
        }
        running = res.ok;
        await syncCoreLogsFromAndroid();
        if (running) {
          pushLog('info', store.settings.tunEnabled ? 'Android VPN 服务与 Mihomo 内核已启动' : '仅本地代理已启动');
          invalidateProbe();
          startAndroidPolling();
          void refreshActiveGroup().catch(() => {});
        }
        emit();
        return res;
      }
      running = true;
      pushLog('info', 'Web 预览模式：已模拟启动内核');
      emit();
      return { ok: true };
    },
    stopCore: async () => {
      if (applying) return { ok: false, error: '正在应用配置，请稍后再试' };
      if (isAndroid) {
        await AndroidVpn.stopVpn();
      }
      running = false;
      stopAndroidPolling();
      pushLog('info', '代理服务已停止');
      emit();
      return { ok: true };
    },
    setSystemProxy: async (enabled) => {
      store.settings.systemProxyEnabled = enabled;
      saveLocalStore(store);
      emit();
      return { ok: true };
    },
    setTunEnabled: async (enabled) => {
      try {
        await applyConfig({ settings: { ...store.settings, tunEnabled: enabled } });
        return { ok: true };
      } catch (err) {
        return { ok: false, error: String(err) };
      }
    },
    relaunchAsAdmin: async () => ({ ok: false, error: '仅 Windows 桌面端支持' }),
    setMode: async (mode: ProxyMode) => {
      try {
        await applyConfig({ settings: { ...store.settings, mode } });
        return { ok: true };
      } catch (err) {
        return { ok: false, error: String(err) };
      }
    },
    updateSettings: async (partial) => {
      await applyConfig({ settings: { ...store.settings, ...partial } });
      return store.settings;
    },
    addSubscriptionUrl: async ({ name, url, sourceType }) => {
      try {
        let body = '';
        let userInfoHeader = '';
        if (isAndroid) {
          try {
            const r = await AndroidVpn.fetchUrl({ url, viaProxy: false });
            body = r.body;
            userInfoHeader = r.userInfoHeader || '';
          } catch (directErr) {
            if (!running) throw directErr;
            const r = await AndroidVpn.fetchUrl({
              url,
              viaProxy: true,
              proxyPort: store.settings.mixedPort
            });
            body = r.body;
            userInfoHeader = r.userInfoHeader || '';
          }
        } else {
          body = await (await fetch(url)).text();
        }

        const subId = `sub_${Date.now()}`;
        const parsed = parseProxyInput(
          body,
          subId,
          name || 'JMS 订阅',
          sourceType,
          store.nodes.map((n) => n.name)
        );
        if (parsed.length === 0) return { ok: false, error: '未解析到有效节点' };
        const userInfo = parseSubscriptionUserInfo(userInfoHeader);
        const subscriptions = [
          ...store.subscriptions,
          {
            id: subId,
            name: name || 'JMS 订阅',
            url,
            sourceType,
            nodeCount: parsed.length,
            updatedAt: Date.now(),
            ...userInfo
          }
        ];
        await applyConfig({ subscriptions, nodes: [...store.nodes, ...parsed] });
        pushLog('info', `已导入订阅「${name || 'JMS 订阅'}」(${parsed.length} 节点)`);
        return { ok: true, count: parsed.length };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    refreshSubscription: async (id) => {
      const sub = store.subscriptions.find((s) => s.id === id);
      if (!sub) return { ok: false, error: '未找到订阅' };
      try {
        const r = isAndroid
          ? await AndroidVpn.fetchUrl({
              url: sub.url,
              viaProxy: running,
              proxyPort: store.settings.mixedPort
            })
          : { body: await (await fetch(sub.url)).text(), userInfoHeader: '' };
        const others = store.nodes.filter((n) => n.sourceId !== id);
        const parsed = parseProxyInput(
          r.body,
          id,
          sub.name,
          sub.sourceType,
          others.map((n) => n.name)
        );
        if (parsed.length === 0) return { ok: false, error: '更新失败：未解析到有效节点' };
        const userInfo = parseSubscriptionUserInfo(r.userInfoHeader);
        const subscriptions = store.subscriptions.map((s) =>
          s.id === id ? { ...s, nodeCount: parsed.length, updatedAt: Date.now(), ...userInfo } : s
        );
        await applyConfig({ subscriptions, nodes: [...others, ...parsed] });
        return { ok: true, count: parsed.length };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    deleteSubscription: async (id) => {
      await applyConfig({
        subscriptions: store.subscriptions.filter(s => s.id !== id),
        nodes: store.nodes.filter(n => n.sourceId !== id)
      });
      return { ok: true };
    },
    importRawNodes: async ({ name, content, sourceType }) => {
      const parsed = parseProxyInput(
        content,
        `manual_${Date.now()}`,
        name || (sourceType === 'vps' ? '独立 VPS' : '手动导入'),
        sourceType,
        store.nodes.map((n) => n.name)
      );
      if (parsed.length === 0) return { ok: false, error: '未识别到有效节点链接或 Base64 内容' };
      await applyConfig({ nodes: [...store.nodes, ...parsed] });
      return { ok: true, count: parsed.length };
    },
    deleteNode: async (id) => {
      await applyConfig({ nodes: store.nodes.filter(n => n.id !== id) });
      return { ok: true };
    },
    selectNode: async (groupName, nodeName) => {
      const group = mobileGroups(store.nodes, store.selectedNode, store.aiNode).find(g => g.name === groupName);
      if (!group?.all.includes(nodeName)) return { ok: false, error: '节点或策略不存在' };
      if (applying) return { ok: false, error: '正在应用配置' };
      if (isAndroid && running) {
        applying = true;
        try {
          await callMihomo('PUT', '/proxies/' + encodeURIComponent(groupName), { name: nodeName });
          if (store.settings.tunEnabled) {
            const selection = groupName === PROXY_GROUPS.MAIN ? {selectedNode:nodeName} : {aiNode:nodeName};
            await AndroidVpn.rememberSelection({configYaml:buildAndroidYaml({...store,...selection})})
              .catch(() => pushLog('warn', '系统恢复时可能沿用原节点'));
          }
        } catch (err) {
          return { ok: false, error: String(err) };
        } finally {
          applying = false;
        }
      }
      if (groupName === PROXY_GROUPS.MAIN) {
        store.selectedNode = nodeName;
        liveGroups = [];
      } else store.aiNode = nodeName;
      invalidateProbe();
      saveLocalStore(store);
      emit();
      void refreshActiveGroup().catch(() => {});
      return { ok: true };
    },
    testNodeDelay: async (nodeName) => {
      const target = store.nodes.find((n) => n.name === nodeName);
      if (!target) return { delayMs: null };
      const delayKind = running ? 'url' : 'tcp';
      const delayMs = await testSingleNodeInternal(target);
      store.nodes = store.nodes.map((n) =>
        n.name === nodeName ? { ...n, delayMs, delayKind, lastTestedAt: Date.now() } : n
      );
      saveLocalStore(store);
      emit();
      return { delayMs };
    },
    testAllNodes: async () => {
      if (store.nodes.length === 0) return { results: {}, fastestNode: null };
      const results: Record<string, number | null> = {};
      let fastestNode: string | null = null;
      let best = Infinity;

      const delayKind = running ? 'url' : 'tcp';
      const batchSize = 4;
      for (let i = 0; i < store.nodes.length; i += batchSize) {
        const chunk = store.nodes.slice(i, i + batchSize);
        await Promise.all(
          chunk.map(async (node) => {
            const d = await testSingleNodeInternal(node);
            results[node.name] = d;
            if (d !== null && d < best) {
              best = d;
              fastestNode = node.name;
            }
          })
        );
        // Emit progressive updates so the user sees latencies populate live!
        const now = Date.now();
        store.nodes = store.nodes.map((n) =>
          n.name in results ? { ...n, delayMs: results[n.name], delayKind, lastTestedAt: now } : n
        );
        emit();
      }

      saveLocalStore(store);
      pushLog(
        'info',
        fastestNode
          ? `批量测速完成（${running ? '真连接 URL' : 'TCP 握手'}），最快节点: ${fastestNode} (${best}ms)`
          : '批量测速完成，未发现可达节点'
      );
      emit();
      return { results, fastestNode };
    },
    probeNetwork: async () => {
      if (isAndroid) {
        const request = ++generation;
        clearTimeout(exitTimer);
        needExit = false;
        checkingExit = running;
        emit();
        try {
          const res = await AndroidVpn.probeNetwork({
            exitPort: running ? exitPort(store.settings) : undefined,
            proxyPort: running ? store.settings.mixedPort : undefined
          });
          if (request === generation) {
            proxyIp = res.proxyIp ?? null;
            directIp = res.directIp;
            connectivity = res.connectivity;
          }
          return res;
        } finally {
          if (request === generation) {
            checkingExit = false;
            emit();
          }
        }
      }
      const empty: ConnectivityReport = {
        checkedAt: Date.now(),
        proxyReachable: false,
        directReachable: true,
        targets: []
      };
      connectivity = empty;
      emit();
      return { proxyIp: null, directIp: null, connectivity: empty };
    },
    closeConnection: async (id) => {
      if (isAndroid && running) {
        await callMihomo('DELETE', `/connections/${encodeURIComponent(id)}`).catch(() => {});
      }
    },
    closeAllConnections: async () => {
      if (isAndroid && running) {
        await callMihomo('DELETE', '/connections').catch(() => {});
      }
    },
    resetTrafficStats: async () => {
      if (isAndroid && running && store.settings.tunEnabled) await AndroidVpn.resetAppUsage();
      appUsage = running ? [] : undefined;
      store.totalUploadBytes = 0;
      store.totalDownloadBytes = 0;
      store.dailyHistory = [];
      sessionUploadBytes = 0;
      sessionDownloadBytes = 0;
      saveLocalStore(store);
      emit();
    },
    getGeneratedConfig: async () => buildAndroidYaml(),
    onStateChange: (cb) => {
      stateListeners.add(cb);
      return () => stateListeners.delete(cb);
    },
    onTrafficUpdate: (cb) => {
      trafficListeners.add(cb);
      return () => trafficListeners.delete(cb);
    },
    onConnectionsUpdate: (cb) => {
      connListeners.add(cb);
      return () => connListeners.delete(cb);
    },
    onLogEntry: (cb) => {
      logListeners.add(cb);
      return () => logListeners.delete(cb);
    }
  };
}

let cachedBridge: NetPulseApi | null = null;

export function getNetPulseBridge(): NetPulseApi {
  if (typeof window !== 'undefined' && window.netpulse) {
    return window.netpulse;
  }
  if (!cachedBridge) {
    cachedBridge = createMobileOrWebAdapter();
  }
  return cachedBridge;
}
