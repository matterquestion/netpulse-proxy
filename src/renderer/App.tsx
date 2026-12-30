import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  BarChart3,
  LayoutDashboard,
  Server,
  Settings,
  Terminal
} from 'lucide-react';
import {
  ActiveConnection,
  AppSettings,
  AppStateSnapshot,
  LogEntry,
  NodeSourceType,
  PROXY_GROUPS,
  ProxyMode
} from '../shared/types';
import { effectiveMode } from '../shared/routing';
import { DashboardView } from './components/DashboardView';
import { LogsView } from './components/LogsView';
import { NodesView } from './components/NodesView';
import { SettingsView } from './components/SettingsView';
import { SpeedPoint } from './components/SpeedChart';
import { TrafficView } from './components/TrafficView';
import { getNetPulseBridge } from './platform/bridge';

type TabId = 'dashboard' | 'nodes' | 'traffic' | 'settings' | 'logs';

export const App: React.FC = () => {
  const bridge = useMemo(() => getNetPulseBridge(), []);
  const [tab, setTab] = useState<TabId>('dashboard');
  const [state, setState] = useState<AppStateSnapshot | null>(null);
  const [connections, setConnections] = useState<ActiveConnection[]>([]);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [speedHistory, setSpeedHistory] = useState<SpeedPoint[]>([]);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [probing, setProbing] = useState(false);
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const showToast = (type: 'ok' | 'err', text: string) => {
    setToast({ type, text });
    setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, type === 'ok' ? 2000 : 5000);
  };

  useEffect(() => {
    if (!bridge.setVisibleTab) return;
    const update = () => bridge.setVisibleTab?.(document.hidden ? null : tab);
    update();
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, [bridge, tab]);

  useEffect(() => {
    let mounted = true;
    bridge.getSnapshot().then((snap) => {
      if (mounted) setState(snap);
    });
    bridge.getLogs().then((initialLogs) => {
      if (mounted) setLogs(initialLogs);
    });

    const resume = () => {
      if (!document.hidden) bridge.getSnapshot().then(snap => {
        if (mounted) setState(snap);
      }).catch(() => {});
    };
    document.addEventListener('visibilitychange', resume);

    const unsubState = bridge.onStateChange((snap) => setState(snap));
    const unsubTraffic = bridge.onTrafficUpdate((traffic) => {
      setState((prev) => (prev ? { ...prev, traffic } : prev));
      setSpeedHistory((prev) => [
        ...prev.slice(-59),
        { up: traffic.upSpeedBps, down: traffic.downSpeedBps }
      ]);
    });
    const unsubConns = bridge.onConnectionsUpdate((conns) => setConnections(conns));
    const unsubLog = bridge.onLogEntry((entry) => {
      setLogs((prev) => [...prev.slice(-399), entry]);
    });

    return () => {
      mounted = false;
      document.removeEventListener('visibilitychange', resume);
      bridge.setVisibleTab?.(null);
      unsubState();
      unsubTraffic();
      unsubConns();
      unsubLog();
    };
  }, [bridge]);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [tab]);

  const reportError = (err: unknown) => showToast('err', err instanceof Error ? err.message : String(err));

  if (!state) {
    return (
      <div className="h-screen flex items-center justify-center bg-surface-950 text-slate-400 text-sm">
        正在初始化 NetPulse Proxy...
      </div>
    );
  }

  const handleToggleCore = async () => {
    setBusyAction('core');
    try {
      const res = state.core.running ? await bridge.stopCore() : await bridge.startCore();
      if (!res.ok) showToast('err', res.error || '操作失败');
      else {
        setSpeedHistory([]);
        showToast('ok', state.core.running ? '已断开' : '已启动');
      }
    } catch (err) {
      reportError(err);
    } finally {
      setBusyAction(null);
    }
  };

  const handleDownloadCore = async () => {
    const res = await bridge.downloadCore();
    if (!res.ok) showToast('err', res.error || '下载失败');
    else showToast('ok', 'Mihomo 内核与分流库安装完成');
  };

  const handleImportCoreFile = async () => {
    const res = await bridge.importCoreFile();
    if (!res.ok && res.error !== '已取消') showToast('err', res.error || '导入失败');
    else if (res.ok) showToast('ok', '已成功导入本地 Mihomo 内核');
  };

  const handleToggleSystemProxy = async () => {
    const next = !state.settings.systemProxyEnabled;
    const res = await bridge.setSystemProxy(next);
    if (!res.ok) showToast('err', res.error || '切换系统代理失败');
    else showToast('ok', next ? '已开启系统代理' : '已关闭系统代理');
  };

  const handleToggleTun = async () => {
    const next = !state.settings.tunEnabled;
    const res = await bridge.setTunEnabled(next);
    if (!res.ok) showToast('err', res.error || '切换 TUN 失败');
    else showToast('ok', next ? '已开启 TUN 虚拟网卡' : '已关闭 TUN 虚拟网卡');
  };

  const handleRelaunchAdmin = async () => {
    const res = await bridge.relaunchAsAdmin();
    if (!res.ok) showToast('err', res.error || '重启失败');
  };

  const handleChangeMode = async (mode: ProxyMode) => {
    if (mode === state.settings.mode) return;
    setBusyAction('mode');
    try {
      const res = await bridge.setMode(mode);
      if (!res.ok) showToast('err', res.error || '切换模式失败');
    } catch (err) {
      reportError(err);
    } finally {
      setBusyAction(null);
    }
  };

  const handleProbeNetwork = async () => {
    setProbing(true);
    try {
      await bridge.probeNetwork();
    } catch (err) {
      reportError(err);
    } finally {
      setProbing(false);
    }
  };

  const handleTestAllNodes = async (pickFastest = false) => {
    setBusyAction('testAll');
    try {
      const res = await bridge.testAllNodes();
      if (pickFastest && res.fastestNode) {
        const selected = await bridge.selectNode(PROXY_GROUPS.MAIN, res.fastestNode);
        if (!selected.ok) return showToast('err', selected.error || '切换失败');
        showToast('ok', `已切换到最低延迟节点：${res.fastestNode}`);
      } else if (res.fastestNode) {
        showToast('ok', `测速完成，最低延迟节点：${res.fastestNode}`);
      } else {
        showToast('err', '测速完成，但未发现可达节点');
      }
    } catch (err) {
      reportError(err);
    } finally {
      setBusyAction(null);
    }
  };

  const handleAddSubscription = async (
    name: string,
    url: string,
    sourceType: NodeSourceType
  ) => {
    setBusyAction('addSub');
    try {
      const res = await bridge.addSubscriptionUrl({ name, url, sourceType });
      if (!res.ok) showToast('err', res.error || '订阅导入失败');
      else showToast('ok', `订阅导入成功，共解析 ${res.count} 个节点`);
    } catch (err) {
      reportError(err);
    } finally {
      setBusyAction(null);
    }
  };

  const handleRefreshSubscription = async (id?: string) => {
    if (busyAction) return;
    setBusyAction(id ? 'refresh_' + id : 'refreshAll');
    try {
      const res = await bridge.refreshSubscription(id);
      if (!res.ok) showToast('err', res.error);
      else if (res.failed) showToast('err', id ? '订阅更新失败，已保留原节点' :
        `已更新 ${res.updated} 个订阅，${res.failed} 个失败并保留原节点`);
      else showToast('ok', `已更新 ${res.updated} 个订阅，共 ${res.count} 个节点`);
    } catch (err) {
      reportError(err);
    } finally {
      setBusyAction(null);
    }
  };

  const handleImportRawNodes = async (
    name: string,
    content: string,
    sourceType: NodeSourceType
  ) => {
    setBusyAction('importRaw');
    try {
      const res = await bridge.importRawNodes({ name, content, sourceType });
      if (!res.ok) showToast('err', res.error || '节点解析失败');
      else showToast('ok', `已导入 ${res.count} 个节点`);
    } catch (err) {
      reportError(err);
    } finally {
      setBusyAction(null);
    }
  };

  const handleSelectNode = async (groupName: string, nodeName: string) => {
    try {
      const res = await bridge.selectNode(groupName, nodeName);
      if (!res.ok) showToast('err', res.error || '切换节点失败');
    } catch (err) { reportError(err); }
  };

  const handleUpdateSettings = async (partial: Partial<AppSettings>) => {
    setBusyAction('settings');
    try {
      await bridge.updateSettings(partial);
      showToast('ok', state.core.running ? '已应用设置' : '已保存，下次连接生效');
      return true;
    } catch (err) {
      reportError(err);
      return false;
    } finally {
      setBusyAction(null);
    }
  };

  const navItems: Array<{ id: TabId; label: string; shortLabel: string; icon: React.ReactNode }> = [
    { id: 'dashboard', label: '概览', shortLabel: '概览', icon: <LayoutDashboard className="w-4 h-4" /> },
    { id: 'nodes', label: '节点与订阅', shortLabel: '节点', icon: <Server className="w-4 h-4" /> },
    { id: 'traffic', label: '流量与连接', shortLabel: '流量', icon: <BarChart3 className="w-4 h-4" /> },
    { id: 'settings', label: '内核与设置', shortLabel: '设置', icon: <Settings className="w-4 h-4" /> },
    { id: 'logs', label: '运行日志', shortLabel: '日志', icon: <Terminal className="w-4 h-4" /> }
  ];

  return (
    <div className="min-h-screen bg-surface-950 text-slate-100 flex flex-col md:flex-row">
      {/* Desktop Sidebar */}
      <aside className="hidden md:flex md:flex-col w-56 shrink-0 bg-surface-900/90 border-r border-slate-800/80 p-4 justify-between">
        <div>
          <div className="flex items-center gap-2.5 px-2 mb-6">
            <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-cyan-400 to-blue-600 flex items-center justify-center text-slate-950 shadow-lg shadow-cyan-500/20">
              <Activity className="w-5 h-5" />
            </div>
            <div>
              <div className="text-sm font-bold text-white leading-tight">NetPulse Proxy</div>
              <div className="text-[10px] text-slate-400">JMS · VPS · Mihomo</div>
            </div>
          </div>

          <nav className="space-y-1">
            {navItems.map((item) => (
              <button
                key={item.id}
                onClick={() => setTab(item.id)}
                className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-xs font-medium transition ${
                  tab === item.id
                    ? 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/30'
                    : 'text-slate-400 hover:text-slate-100 hover:bg-surface-800/60'
                }`}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            ))}
          </nav>
        </div>

        <div className="px-2 py-3 rounded-xl bg-surface-950/70 border border-slate-800/80 text-[11px] space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-slate-400">运行平台</span>
            <span className="text-slate-200 uppercase font-mono">{state.core.platform}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-slate-400">内核状态</span>
            <span className={state.core.running ? 'text-emerald-400' : 'text-slate-500'}>
              {state.core.running ? '运行中' : '已停止'}
            </span>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 min-w-0 p-4 md:p-6 pb-20 md:pb-6 overflow-y-auto">
        {toast && (
          <div
            role="status" className={`fixed max-w-[90vw] max-h-32 overflow-auto break-all bottom-20 right-4 pointer-events-none md:bottom-auto md:top-4 z-50 px-4 py-2.5 rounded-xl text-xs font-medium shadow-xl border backdrop-blur ${
              toast.type === 'ok'
                ? 'bg-emerald-950/90 border-emerald-500/40 text-emerald-200'
                : 'bg-rose-950/90 border-rose-500/40 text-rose-200'
            }`}
          >
            {toast.text}
          </div>
        )}

        <div className="max-w-6xl mx-auto">
          {tab === 'dashboard' && (
            <DashboardView
              state={state}
              speedHistory={speedHistory}
              busyAction={busyAction}
              probing={probing}
              onToggleCore={handleToggleCore}
              onDownloadCore={handleDownloadCore}
              onToggleSystemProxy={handleToggleSystemProxy}
              onToggleTun={handleToggleTun}
              onRelaunchAdmin={handleRelaunchAdmin}
              onChangeMode={handleChangeMode}
              onProbeNetwork={handleProbeNetwork}
              onTestAndPickFastest={() => handleTestAllNodes(true)}
              onGoNodes={() => setTab('nodes')}
              onGoTraffic={() => setTab('traffic')}
              onGoSettings={() => setTab('settings')}
            />
          )}

          {tab === 'nodes' && (
            <NodesView
              state={state}
              busyAction={busyAction}
              onAddSubscription={handleAddSubscription}
              onRefreshSubscription={handleRefreshSubscription}
              onDeleteSubscription={async (id) => {
                if (!window.confirm('删除订阅和关联的全部节点？')) return;
                try {
                  await bridge.deleteSubscription(id);
                  showToast('ok', '已删除订阅');
                } catch (err) { reportError(err); }
              }}
              onImportRawNodes={handleImportRawNodes}
              onDeleteNode={async (id) => {
                if (window.confirm('删除这个节点？')) await bridge.deleteNode(id).catch(reportError);
              }}
              onSelectNode={handleSelectNode}
              onTestNode={async (name) => {
                await bridge.testNodeDelay(name);
              }}
              onTestAllNodes={() => handleTestAllNodes(false)}
            />
          )}

          {tab === 'traffic' && (
            <TrafficView
              state={state}
              probing={probing}
              onProbeNetwork={handleProbeNetwork}
              onSaveApp={handleUpdateSettings}
              nodes={state.nodes}
              settings={state.settings}
              saving={busyAction === 'settings'}
              onSaveRules={async customRules => {
                const ok = await handleUpdateSettings({ customRules });
                if (ok) showToast('ok', effectiveMode(state.settings) === 'rule' ? '已保存，后续新连接生效' : '已保存，切回规则分流后生效');
                return ok;
              }}
              traffic={state.traffic}
              connections={connections}
              onCloseConnection={(id) => bridge.closeConnection(id)}
              onCloseAllConnections={() => bridge.closeAllConnections()}
              onResetTraffic={() => {
                bridge.resetTrafficStats().then(() => showToast('ok', '已重置本地流量统计')).catch(reportError);
              }}
            />
          )}

          {tab === 'settings' && (
            <SettingsView
              state={state}
              onDownloadCore={handleDownloadCore}
              onImportCoreFile={handleImportCoreFile}
              saving={busyAction === 'settings'}
              onUpdateSettings={handleUpdateSettings}
              onFetchGeneratedConfig={() => bridge.getGeneratedConfig()}
            />
          )}

          {tab === 'logs' && (
            <LogsView
              logs={logs}
              onClear={() => {
                bridge.clearLogs();
                setLogs([]);
              }}
            />
          )}
        </div>
      </main>

      {/* Mobile Bottom Nav (Android / Narrow Viewports) */}
      <nav className="mobile-nav md:hidden fixed bottom-0 left-0 right-0 z-40 bg-surface-900/95 backdrop-blur border-t border-slate-800 grid grid-cols-5 px-1 py-1.5">
        {navItems.map((item) => (
          <button
            key={item.id}
            onClick={() => setTab(item.id)}
            className={`flex flex-col items-center justify-center py-1 rounded-lg text-xs gap-1 ${
              tab === item.id ? 'text-cyan-400' : 'text-slate-400'
            }`}
          >
            {item.icon}
            <span>{item.shortLabel}</span>
          </button>
        ))}
      </nav>
    </div>
  );
};
