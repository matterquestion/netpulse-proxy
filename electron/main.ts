import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, Tray } from 'electron';
import { execFile } from 'child_process';
import { readFile } from 'fs/promises';
import net from 'net';
import path from 'path';
import { buildMihomoConfigYaml } from '../src/shared/configBuilder';
import {
  ActiveConnection,
  AppSettings,
  AppStateSnapshot,
  ConnectivityReport,
  CoreStatus,
  GeoIpInfo,
  LogEntry,
  NodeSourceType,
  PROXY_GROUPS,
  ProxyGroupState,
  ProxyMode,
  SubscriptionSource,
  TrafficStats
} from '../src/shared/types';
import { parseProxyInput, parseSubscriptionUserInfo } from '../src/shared/uriParser';
import { MihomoCoreManager } from './coreManager';
import { MihomoApiClient } from './mihomoApi';
import { httpGetFlexible, probeConnectivity, probeGeoIp } from './networkProbe';
import { AppStore } from './store';
import { checkIsWindowsAdmin, setWindowsSystemProxy } from './systemProxy';

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;

let store: AppStore;
let coreManager: MihomoCoreManager;
let mihomoApi: MihomoApiClient;

let coreVersion: string | null = null;
let isAdmin = false;
let lastCoreError: string | null = null;
let downloadingCore = false;
let downloadProgress = 0;
let downloadMessage = '';

let groups: ProxyGroupState[] = [];
let proxyIp: GeoIpInfo | null = null;
let directIp: GeoIpInfo | null = null;
let connectivity: ConnectivityReport | null = null;
let activeConnections: ActiveConnection[] = [];

let upSpeedBps = 0;
let downSpeedBps = 0;
let sessionUploadBytes = 0;
let sessionDownloadBytes = 0;
let lastConnUploadTotal = 0;
let lastConnDownloadTotal = 0;

const logs: LogEntry[] = [];

function tcpPingHost(host: string, port: number, timeoutMs = 4000): Promise<number | null> {
  return new Promise((resolve) => {
    const start = Date.now();
    const socket = new net.Socket();
    let settled = false;
    const finish = (val: number | null) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(val);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(Math.max(1, Date.now() - start)));
    socket.once('timeout', () => finish(null));
    socket.once('error', () => finish(null));
    try {
      socket.connect(port, host);
    } catch {
      finish(null);
    }
  });
}

function pushLog(level: LogEntry['level'], source: LogEntry['source'], message: string): void {
  const now = new Date();
  const time = now.toTimeString().slice(0, 8);
  const entry: LogEntry = {
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    time,
    level,
    source,
    message
  };
  logs.push(entry);
  if (logs.length > 400) {
    logs.splice(0, logs.length - 400);
  }
  mainWindow?.webContents.send('netpulse:log', entry);
}

function buildTrafficSnapshot(): TrafficStats {
  const data = store.getData();
  const today = store.getTodayTraffic();
  return {
    upSpeedBps,
    downSpeedBps,
    sessionUploadBytes,
    sessionDownloadBytes,
    todayUploadBytes: today.uploadBytes,
    todayDownloadBytes: today.downloadBytes,
    totalUploadBytes: data.totalUploadBytes,
    totalDownloadBytes: data.totalDownloadBytes,
    activeConnections: activeConnections.length,
    dailyHistory: data.dailyHistory
  };
}

function buildCoreStatus(): CoreStatus {
  const { settings } = store.getData();
  return {
    installed: coreManager.isInstalled(settings.customCorePath),
    running: coreManager.isRunning(),
    corePath: coreManager.getCoreExecutablePath(settings.customCorePath),
    version: coreVersion,
    geoipInstalled: coreManager.hasGeoipDb(),
    isAdmin,
    platform: 'windows',
    lastError: lastCoreError,
    downloading: downloadingCore,
    downloadProgress,
    downloadMessage
  };
}

function buildSnapshot(): AppStateSnapshot {
  const data = store.getData();
  return {
    core: buildCoreStatus(),
    settings: data.settings,
    subscriptions: data.subscriptions,
    nodes: data.nodes,
    groups,
    selectedGroup: data.selectedGroup,
    selectedNode: data.selectedNode,
    traffic: buildTrafficSnapshot(),
    proxyIp,
    directIp,
    connectivity
  };
}

function emitState(): void {
  mainWindow?.webContents.send('netpulse:state', buildSnapshot());
  updateTrayMenu();
}

function generateAndWriteConfig(): string {
  const data = store.getData();
  const yamlStr = buildMihomoConfigYaml({
    nodes: data.nodes,
    settings: data.settings,
    hasGeoipDb: coreManager.hasGeoipDb(),
    hasGeositeDb: coreManager.hasGeositeDb(),
    tunAvailable: isAdmin
  });
  coreManager.writeConfig(yamlStr);
  return yamlStr;
}

async function waitForMihomoReady(maxWaitMs = 6000): Promise<string> {
  const started = Date.now();
  while (Date.now() - started < maxWaitMs) {
    try {
      const ver = await mihomoApi.getVersion();
      if (ver) return ver;
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  throw new Error('Mihomo API 启动超时，请检查端口占用或日志');
}

async function syncGroupsFromCore(): Promise<void> {
  if (!coreManager.isRunning()) {
    groups = [];
    return;
  }
  try {
    const res = await mihomoApi.getProxies();
    groups = res.groups;
    const data = store.getData();
    const updatedNodes = data.nodes.map((node) => {
      if (node.name in res.delays) {
        return { ...node, delayMs: res.delays[node.name] };
      }
      return node;
    });
    store.setNodes(updatedNodes);

    const mainGroup = groups.find((g) => g.name === data.selectedGroup) || groups[0];
    if (mainGroup) {
      store.setSelection(mainGroup.name, mainGroup.now);
    }
  } catch (err) {
    pushLog('warn', 'app', `同步代理组状态失败: ${String(err)}`);
  }
}

async function startCoreEngine(): Promise<{ ok: boolean; error?: string }> {
  try {
    lastCoreError = null;
    const data = store.getData();
    if (!coreManager.isInstalled(data.settings.customCorePath)) {
      return { ok: false, error: '尚未安装 Mihomo 内核，请先在设置中下载或导入 mihomo.exe' };
    }

    if (data.settings.tunEnabled && !isAdmin) {
      pushLog('warn', 'app', '当前非管理员权限，TUN 虚拟网卡已自动降级为关闭状态，仍可使用系统代理');
    }

    generateAndWriteConfig();
    mihomoApi.updateEndpoint(data.settings.apiPort, data.settings.apiSecret);
    await coreManager.start(data.settings.customCorePath);

    coreVersion = await waitForMihomoReady();
    pushLog('info', 'app', `Mihomo 内核已就绪 (${coreVersion})，代理端口 127.0.0.1:${data.settings.mixedPort}`);

    // Restore saved selection if valid
    if (data.selectedGroup && data.selectedNode) {
      await mihomoApi.selectProxy(data.selectedGroup, data.selectedNode).catch(() => {});
    }

    await syncGroupsFromCore();

    lastConnUploadTotal = 0;
    lastConnDownloadTotal = 0;
    sessionUploadBytes = 0;
    sessionDownloadBytes = 0;

    mihomoApi.startStreams(
      (tick) => {
        upSpeedBps = tick.up;
        downSpeedBps = tick.down;
        mainWindow?.webContents.send('netpulse:traffic', buildTrafficSnapshot());
      },
      (snap) => {
        const upDelta = Math.max(0, snap.uploadTotal - lastConnUploadTotal);
        const downDelta = Math.max(0, snap.downloadTotal - lastConnDownloadTotal);
        lastConnUploadTotal = snap.uploadTotal;
        lastConnDownloadTotal = snap.downloadTotal;
        sessionUploadBytes = snap.uploadTotal;
        sessionDownloadBytes = snap.downloadTotal;
        if (upDelta > 0 || downDelta > 0) {
          store.addTrafficDelta(upDelta, downDelta);
        }
        activeConnections = snap.connections;
        mainWindow?.webContents.send('netpulse:connections', activeConnections);
        mainWindow?.webContents.send('netpulse:traffic', buildTrafficSnapshot());
      }
    );

    if (data.settings.systemProxyEnabled) {
      await setWindowsSystemProxy(true, data.settings.mixedPort);
      pushLog('info', 'app', `已自动启用 Windows 系统代理 (127.0.0.1:${data.settings.mixedPort})`);
    }

    emitState();
    // Kick off non-blocking network probe shortly after startup
    setTimeout(() => {
      runNetworkProbe().catch(() => {});
    }, 800);

    return { ok: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    lastCoreError = message;
    pushLog('error', 'app', `启动内核失败: ${message}`);
    await coreManager.stop().catch(() => {});
    emitState();
    return { ok: false, error: message };
  }
}

async function stopCoreEngine(): Promise<{ ok: boolean; error?: string }> {
  try {
    mihomoApi.stopStreams();
    await coreManager.stop();
    upSpeedBps = 0;
    downSpeedBps = 0;
    activeConnections = [];
    groups = [];

    if (store.getData().settings.systemProxyEnabled) {
      await setWindowsSystemProxy(false, store.getData().settings.mixedPort).catch(() => {});
      store.updateSettings({ systemProxyEnabled: false });
      pushLog('info', 'app', '停止内核并已关闭 Windows 系统代理');
    }

    emitState();
    mainWindow?.webContents.send('netpulse:connections', []);
    mainWindow?.webContents.send('netpulse:traffic', buildTrafficSnapshot());
    return { ok: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: message };
  }
}

async function reloadCoreConfigIfRunning(): Promise<void> {
  if (!coreManager.isRunning()) return;
  generateAndWriteConfig();
  try {
    await mihomoApi.reloadConfig(coreManager.configPath);
    await syncGroupsFromCore();
    pushLog('info', 'app', '已热重载 Mihomo 配置');
  } catch (err) {
    pushLog('warn', 'app', `热重载失败，尝试重启内核: ${String(err)}`);
    await startCoreEngine();
  }
  emitState();
}

async function fetchSubscriptionContent(url: string): Promise<{
  body: string;
  userInfoHeader?: string;
}> {
  const { settings } = store.getData();
  const proxyPort = coreManager.isRunning() ? settings.mixedPort : null;

  // Try direct first, then fallback to active proxy if direct fails (common for overseas JMS links)
  try {
    const res = await httpGetFlexible(url, { proxyPort: null, timeoutMs: 10000 });
    if (res.statusCode >= 200 && res.statusCode < 300 && res.body.trim().length > 0) {
      return {
        body: res.body,
        userInfoHeader: String(res.headers['subscription-userinfo'] || '')
      };
    }
    throw new Error(`HTTP ${res.statusCode}`);
  } catch (directErr) {
    if (!proxyPort) {
      throw directErr;
    }
    pushLog('info', 'app', '直连拉取订阅失败，尝试通过当前代理拉取...');
    const res = await httpGetFlexible(url, { proxyPort, timeoutMs: 12000 });
    if (res.statusCode >= 200 && res.statusCode < 300 && res.body.trim().length > 0) {
      return {
        body: res.body,
        userInfoHeader: String(res.headers['subscription-userinfo'] || '')
      };
    }
    throw new Error(`代理拉取失败: HTTP ${res.statusCode}`);
  }
}

async function runNetworkProbe(): Promise<{
  proxyIp: GeoIpInfo | null;
  directIp: GeoIpInfo | null;
  connectivity: ConnectivityReport;
}> {
  const { settings } = store.getData();
  const activeProxyPort = coreManager.isRunning() ? settings.mixedPort : null;

  const [pIp, dIp, conn] = await Promise.all([
    activeProxyPort ? probeGeoIp(true, activeProxyPort) : Promise.resolve(null),
    probeGeoIp(false, null),
    probeConnectivity(activeProxyPort)
  ]);

  proxyIp = pIp;
  directIp = dIp;
  connectivity = conn;
  emitState();
  return { proxyIp, directIp, connectivity };
}

function createTrayIcon(): Electron.NativeImage {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">
    <rect width="32" height="32" rx="8" fill="#0ea5e9"/>
    <path d="M8 18 L13 18 L15.5 10 L18.5 22 L21 15 L24 15" stroke="#ffffff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
  </svg>`;
  const dataUrl = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
  return nativeImage.createFromDataURL(dataUrl).resize({ width: 16, height: 16 });
}

function updateTrayMenu(): void {
  if (!tray) return;
  const running = coreManager.isRunning();
  const { settings } = store.getData();
  const menu = Menu.buildFromTemplate([
    {
      label: '打开 NetPulse 面板',
      click: () => {
        mainWindow?.show();
        mainWindow?.focus();
      }
    },
    { type: 'separator' },
    {
      label: running ? '停止代理内核' : '启动代理内核',
      click: () => {
        if (running) stopCoreEngine();
        else startCoreEngine();
      }
    },
    {
      label: settings.systemProxyEnabled ? '✓ Windows 系统代理已开启' : '开启 Windows 系统代理',
      enabled: running,
      click: async () => {
        const next = !settings.systemProxyEnabled;
        await setWindowsSystemProxy(next, settings.mixedPort).catch(() => {});
        store.updateSettings({ systemProxyEnabled: next });
        emitState();
      }
    },
    { type: 'separator' },
    {
      label: '退出（并关闭系统代理）',
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]);
  tray.setContextMenu(menu);
  tray.setToolTip(`NetPulse Proxy — ${running ? '运行中' : '已停止'}`);
}

function registerIpcHandlers(): void {
  ipcMain.handle('netpulse:getSnapshot', () => buildSnapshot());
  ipcMain.handle('netpulse:networkIndex', () => readFile(path.join(__dirname, '../../dist/networks.bin')));
  ipcMain.handle('netpulse:getLogs', () => logs);
  ipcMain.handle('netpulse:clearLogs', () => {
    logs.length = 0;
  });

  ipcMain.handle('netpulse:downloadCore', async () => {
    if (downloadingCore) return { ok: false, error: '正在下载中，请稍候' };
    downloadingCore = true;
    downloadProgress = 2;
    downloadMessage = '准备下载 Mihomo 官方内核...';
    emitState();

    try {
      await coreManager.downloadCore((percent, msg) => {
        downloadProgress = percent;
        downloadMessage = msg;
        emitState();
      });
      downloadingCore = false;
      lastCoreError = null;
      pushLog('info', 'app', 'Mihomo 内核下载安装成功');
      emitState();
      return { ok: true };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      downloadingCore = false;
      downloadMessage = '';
      lastCoreError = message;
      pushLog('error', 'app', message);
      emitState();
      return { ok: false, error: message };
    }
  });

  ipcMain.handle('netpulse:importCoreFile', async () => {
    const res = await dialog.showOpenDialog({
      title: '选择本地 mihomo.exe 内核文件',
      properties: ['openFile'],
      filters: [{ name: 'Executable', extensions: ['exe'] }]
    });
    if (res.canceled || res.filePaths.length === 0) {
      return { ok: false, error: '已取消' };
    }
    try {
      const dest = await coreManager.installCoreFromFile(res.filePaths[0]);
      store.updateSettings({ customCorePath: '' });
      pushLog('info', 'app', `已导入本地 Mihomo 内核: ${dest}`);
      emitState();
      return { ok: true, path: dest };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('netpulse:startCore', () => startCoreEngine());
  ipcMain.handle('netpulse:stopCore', () => stopCoreEngine());

  ipcMain.handle('netpulse:setSystemProxy', async (_e, enabled: boolean) => {
    try {
      const { settings } = store.getData();
      if (enabled && !coreManager.isRunning()) {
        const started = await startCoreEngine();
        if (!started.ok) return started;
      }
      await setWindowsSystemProxy(enabled, settings.mixedPort);
      store.updateSettings({ systemProxyEnabled: enabled });
      pushLog('info', 'app', enabled ? '已开启 Windows 系统代理' : '已关闭 Windows 系统代理');
      emitState();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('netpulse:setTunEnabled', async (_e, enabled: boolean) => {
    if (enabled && !isAdmin) {
      return {
        ok: false,
        needsAdmin: true,
        error: '开启 Windows TUN 虚拟网卡需要管理员权限，请点击“以管理员重启”。'
      };
    }
    store.updateSettings({ tunEnabled: enabled });
    if (coreManager.isRunning()) {
      try {
        await mihomoApi.patchConfig({ tun: { enable: enabled } });
        pushLog('info', 'app', enabled ? '已开启 TUN 虚拟网卡模式' : '已关闭 TUN 虚拟网卡模式');
      } catch {
        await reloadCoreConfigIfRunning();
      }
    }
    emitState();
    return { ok: true };
  });

  ipcMain.handle('netpulse:relaunchAsAdmin', async () => {
    if (process.platform !== 'win32') return { ok: false, error: '仅支持 Windows' };
    try {
      const exe = process.execPath;
      const args = process.argv.slice(1).map((a) => `'${a.replace(/'/g, "''")}'`).join(',');
      const psCmd = args
        ? `Start-Process -FilePath '${exe.replace(/'/g, "''")}' -ArgumentList ${args} -Verb RunAs`
        : `Start-Process -FilePath '${exe.replace(/'/g, "''")}' -Verb RunAs`;
      execFile('powershell.exe', ['-NoProfile', '-Command', psCmd], { windowsHide: true });
      isQuitting = true;
      setTimeout(() => app.quit(), 400);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('netpulse:setMode', async (_e, mode: ProxyMode) => {
    store.updateSettings({ mode });
    if (coreManager.isRunning()) {
      try {
        await mihomoApi.patchConfig({ mode });
        pushLog('info', 'app', `代理模式切换为: ${mode}`);
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }
    emitState();
    return { ok: true };
  });

  ipcMain.handle('netpulse:updateSettings', async (_e, partial: Partial<AppSettings>) => {
    const prev = store.getData().settings;
    const next = store.updateSettings(partial);
    const portChanged = prev.mixedPort !== next.mixedPort || prev.apiPort !== next.apiPort;
    if (coreManager.isRunning()) {
      if (portChanged) {
        await startCoreEngine();
      } else {
        await reloadCoreConfigIfRunning();
      }
    }
    emitState();
    return next;
  });

  ipcMain.handle(
    'netpulse:addSubscriptionUrl',
    async (_e, payload: { name: string; url: string; sourceType: NodeSourceType }) => {
      const url = payload.url.trim();
      const name = payload.name.trim() || (payload.sourceType === 'jms' ? 'JMS 订阅' : '节点订阅');
      if (!url) return { ok: false, error: '请输入有效的订阅链接' };

      const subId = `sub_${Date.now()}`;
      try {
        const fetched = await fetchSubscriptionContent(url);
        const existingNames = store.getData().nodes.map((n) => n.name);
        const parsedNodes = parseProxyInput(
          fetched.body,
          subId,
          name,
          payload.sourceType,
          existingNames
        );
        if (parsedNodes.length === 0) {
          return { ok: false, error: '未能从该订阅链接解析出有效节点（支持 JMS Base64 / Clash YAML / 节点链接）' };
        }

        const userInfo = parseSubscriptionUserInfo(fetched.userInfoHeader);
        const newSub: SubscriptionSource = {
          id: subId,
          name,
          url,
          sourceType: payload.sourceType,
          nodeCount: parsedNodes.length,
          updatedAt: Date.now(),
          lastError: null,
          ...userInfo
        };

        const data = store.getData();
        store.setSubscriptions([...data.subscriptions, newSub]);
        store.setNodes([...data.nodes, ...parsedNodes]);
        pushLog('info', 'app', `已导入订阅「${name}」，共 ${parsedNodes.length} 个节点`);
        await reloadCoreConfigIfRunning();
        emitState();
        return { ok: true, count: parsedNodes.length };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        pushLog('error', 'app', `拉取订阅失败 (${name}): ${message}`);
        return { ok: false, error: `拉取失败: ${message}` };
      }
    }
  );

  ipcMain.handle('netpulse:refreshSubscription', async (_e, subId: string) => {
    const data = store.getData();
    const target = data.subscriptions.find((s) => s.id === subId);
    if (!target) return { ok: false, error: '未找到该订阅' };

    try {
      const fetched = await fetchSubscriptionContent(target.url);
      const otherNodes = data.nodes.filter((n) => n.sourceId !== subId);
      const parsedNodes = parseProxyInput(
        fetched.body,
        subId,
        target.name,
        target.sourceType,
        otherNodes.map((n) => n.name)
      );
      if (parsedNodes.length === 0) {
        return { ok: false, error: '更新后未解析到有效节点，保留原节点列表' };
      }
      const userInfo = parseSubscriptionUserInfo(fetched.userInfoHeader);
      const updatedSubs = data.subscriptions.map((s) =>
        s.id === subId
          ? {
              ...s,
              nodeCount: parsedNodes.length,
              updatedAt: Date.now(),
              lastError: null,
              ...userInfo
            }
          : s
      );
      store.setSubscriptions(updatedSubs);
      store.setNodes([...otherNodes, ...parsedNodes]);
      pushLog('info', 'app', `已刷新订阅「${target.name}」(${parsedNodes.length} 个节点)`);
      await reloadCoreConfigIfRunning();
      emitState();
      return { ok: true, count: parsedNodes.length };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const updatedSubs = data.subscriptions.map((s) =>
        s.id === subId ? { ...s, lastError: message } : s
      );
      store.setSubscriptions(updatedSubs);
      emitState();
      return { ok: false, error: message };
    }
  });

  ipcMain.handle('netpulse:deleteSubscription', async (_e, subId: string) => {
    const data = store.getData();
    store.setSubscriptions(data.subscriptions.filter((s) => s.id !== subId));
    store.setNodes(data.nodes.filter((n) => n.sourceId !== subId));
    await reloadCoreConfigIfRunning();
    emitState();
    return { ok: true };
  });

  ipcMain.handle(
    'netpulse:importRawNodes',
    async (_e, payload: { name: string; content: string; sourceType: NodeSourceType }) => {
      const sourceName =
        payload.name.trim() || (payload.sourceType === 'vps' ? '独立 VPS' : '手动导入');
      const sourceId = `manual_${Date.now()}`;
      const existing = store.getData().nodes;
      const parsed = parseProxyInput(
        payload.content,
        sourceId,
        sourceName,
        payload.sourceType,
        existing.map((n) => n.name)
      );
      if (parsed.length === 0) {
        return {
          ok: false,
          error: '未识别到有效节点（支持 ss://、vmess://、vless://、trojan://、hy2://、Base64 订阅内容或 Clash YAML）'
        };
      }
      store.setNodes([...existing, ...parsed]);
      pushLog('info', 'app', `已导入 ${parsed.length} 个「${sourceName}」节点`);
      await reloadCoreConfigIfRunning();
      emitState();
      return { ok: true, count: parsed.length };
    }
  );

  ipcMain.handle('netpulse:deleteNode', async (_e, nodeId: string) => {
    const data = store.getData();
    store.setNodes(data.nodes.filter((n) => n.id !== nodeId));
    await reloadCoreConfigIfRunning();
    emitState();
    return { ok: true };
  });

  ipcMain.handle('netpulse:selectNode', async (_e, groupName: string, nodeName: string) => {
    try {
      store.setSelection(groupName, nodeName);
      if (coreManager.isRunning()) {
        await mihomoApi.selectProxy(groupName, nodeName);
        await syncGroupsFromCore();
        pushLog('info', 'app', `已切换 [${groupName}] -> ${nodeName}`);
        setTimeout(() => {
          runNetworkProbe().catch(() => {});
        }, 400);
      }
      emitState();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('netpulse:testNodeDelay', async (_e, nodeName: string) => {
    const data = store.getData();
    const target = data.nodes.find((n) => n.name === nodeName);
    let delayMs: number | null = null;
    if (coreManager.isRunning()) {
      delayMs = await mihomoApi.testProxyDelay(nodeName, data.settings.testUrl, 5000);
    }
    if (delayMs === null && target) {
      delayMs = await tcpPingHost(target.server, target.port, 4000);
    }
    const updated = store.getData().nodes.map((n) =>
      n.name === nodeName ? { ...n, delayMs, lastTestedAt: Date.now() } : n
    );
    store.setNodes(updated);
    emitState();
    return { delayMs };
  });

  ipcMain.handle('netpulse:testAllNodes', async () => {
    const data = store.getData();
    if (data.nodes.length === 0) {
      return { results: {}, fastestNode: null };
    }
    const results: Record<string, number | null> = {};
    let fastestNode: string | null = null;
    let bestDelay = Infinity;
    const isRunning = coreManager.isRunning();

    await Promise.all(
      data.nodes.map(async (node) => {
        let delayMs: number | null = null;
        if (isRunning) {
          delayMs = await mihomoApi.testProxyDelay(node.name, data.settings.testUrl, 5000);
        }
        if (delayMs === null) {
          delayMs = await tcpPingHost(node.server, node.port, 4000);
        }
        results[node.name] = delayMs;
        if (delayMs !== null && delayMs < bestDelay) {
          bestDelay = delayMs;
          fastestNode = node.name;
        }
      })
    );

    const now = Date.now();
    store.setNodes(
      data.nodes.map((n) => ({
        ...n,
        delayMs: n.name in results ? results[n.name] : n.delayMs,
        lastTestedAt: now
      }))
    );

    pushLog(
      'info',
      'app',
      fastestNode
        ? `批量测速完成（${isRunning ? '真连接 URL' : 'TCP 握手'}），最快节点: ${fastestNode} (${bestDelay}ms)`
        : '批量测速完成，未检测到可用节点'
    );
    emitState();
    return { results, fastestNode };
  });

  ipcMain.handle('netpulse:probeNetwork', () => runNetworkProbe());

  ipcMain.handle('netpulse:closeConnection', async (_e, id: string) => {
    if (coreManager.isRunning()) {
      await mihomoApi.closeConnection(id).catch(() => {});
    }
  });

  ipcMain.handle('netpulse:closeAllConnections', async () => {
    if (coreManager.isRunning()) {
      await mihomoApi.closeAllConnections().catch(() => {});
    }
  });

  ipcMain.handle('netpulse:resetTrafficStats', () => {
    store.resetTrafficStats();
    sessionUploadBytes = 0;
    sessionDownloadBytes = 0;
    emitState();
  });

  ipcMain.handle('netpulse:getGeneratedConfig', () => {
    const data = store.getData();
    return buildMihomoConfigYaml({
      nodes: data.nodes,
      settings: data.settings,
      hasGeoipDb: coreManager.hasGeoipDb(),
      hasGeositeDb: coreManager.hasGeositeDb(),
      tunAvailable: isAdmin
    });
  });
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 380,
    minHeight: 620,
    backgroundColor: '#090d16',
    title: 'NetPulse Proxy',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    mainWindow.loadURL(devUrl);
  } else {
    mainWindow.loadFile(path.join(__dirname, '../../dist/index.html'));
  }

  mainWindow.on('close', (event) => {
    if (!isQuitting && tray) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });
}

app.whenReady().then(async () => {
  const userDataDir = app.getPath('userData');
  store = new AppStore(userDataDir);
  isAdmin = await checkIsWindowsAdmin();

  coreManager = new MihomoCoreManager(
    userDataDir,
    (level, message) => pushLog(level, 'core', message),
    () => {
      upSpeedBps = 0;
      downSpeedBps = 0;
      emitState();
    }
  );

  const { settings } = store.getData();
  mihomoApi = new MihomoApiClient(settings.apiPort, settings.apiSecret);

  registerIpcHandlers();
  createWindow();

  tray = new Tray(createTrayIcon());
  tray.on('double-click', () => {
    mainWindow?.show();
    mainWindow?.focus();
  });
  updateTrayMenu();

  pushLog('info', 'app', `NetPulse Proxy 初始化完成 (管理员权限: ${isAdmin ? '是' : '否'})`);

  if (settings.autoConnectOnLaunch && coreManager.isInstalled(settings.customCorePath)) {
    startCoreEngine().catch(() => {});
  } else {
    // Run initial direct IP probe in background
    probeGeoIp(false, null)
      .then((info) => {
        directIp = info;
        emitState();
      })
      .catch(() => {});
  }
});

app.on('before-quit', async () => {
  isQuitting = true;
  if (store?.getData().settings.systemProxyEnabled) {
    await setWindowsSystemProxy(false, store.getData().settings.mixedPort).catch(() => {});
  }
  mihomoApi?.stopStreams();
  await coreManager?.stop().catch(() => {});
  store?.saveNow();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
