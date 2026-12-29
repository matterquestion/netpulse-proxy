import { effectiveMode, scopeLabel } from '../../shared/routing';
import React from 'react';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ChevronRight,
  SlidersHorizontal,
  Server,
  Download,
  Globe,
  Power,
  RefreshCw,
  Shield,
  ShieldAlert,
  Wifi,
  XCircle,
  Zap
} from 'lucide-react';
import {
  countryCodeToFlag,
  delayColorClass,
  formatBytes,
  formatDelay,
  formatSpeed
} from '../../shared/format';
import { AppStateSnapshot, PROXY_GROUPS, ProxyMode } from '../../shared/types';
import { ExitCard } from './ExitCard';
import { SpeedChart, SpeedPoint } from './SpeedChart';

interface Props {
  state: AppStateSnapshot;
  speedHistory: SpeedPoint[];
  busyAction: string | null;
  probing: boolean;
  onToggleCore: () => void;
  onDownloadCore: () => void;
  onToggleSystemProxy: () => void;
  onToggleTun: () => void;
  onRelaunchAdmin: () => void;
  onChangeMode: (mode: ProxyMode) => void;
  onProbeNetwork: () => void;
  onTestAndPickFastest: () => void;
  onGoNodes: () => void;
  onGoSettings: () => void;
  onGoTraffic: () => void;
}

export const DashboardView: React.FC<Props> = ({
  state,
  speedHistory,
  busyAction,
  probing,
  onToggleCore,
  onDownloadCore,
  onToggleSystemProxy,
  onToggleTun,
  onRelaunchAdmin,
  onChangeMode,
  onProbeNetwork,
  onTestAndPickFastest,
  onGoNodes,
  onGoSettings,
  onGoTraffic
}) => {
  const { core, settings, traffic, proxyIp, directIp, connectivity, groups, nodes } = state;

  const mainGroup = groups.find((g) => g.name === PROXY_GROUPS.MAIN);
  const activeRouteLabel = mainGroup?.now || state.selectedNode || '未选择';
  const activeNodeObj = nodes.find((n) => n.name === activeRouteLabel);

  if (core.platform !== 'windows') {
    const mode = effectiveMode(settings);
    const needsNode = !nodes.length && mode !== 'direct';
    const route = groups.find(g => g.name === activeRouteLabel)?.now;
    const mixed = settings.tunEnabled && settings.appRouting?.scope === 'mixed';
    const forced = settings.tunEnabled && settings.appRouting?.scope === 'include' && settings.appRouting.forceProxy;
    const routes = mode === 'rule'
      ? `国内${settings.cnRoute === 'PROXY' ? '代理' : '直连'} · 其余${settings.defaultRoute === 'DIRECT' ? '直连' : '代理'} · ${settings.customRules.length} 条自定义`
      : mode === 'global' ? '接管的流量使用主节点' : '接管的流量直连';
    return (
      <div className="space-y-3 max-w-2xl mx-auto">
        <header className="flex items-center justify-between py-1">
          <h1 className="font-bold flex items-center gap-2"><Activity className="text-cyan-300" />NetPulse</h1>
          <span className="text-xs text-slate-400">{core.platform === 'web' ? '网页预览 · 模拟连接' : settings.tunEnabled ? 'Android VPN' : 'HTTP / SOCKS5'}</span>
        </header>
        <section className="card-glass rounded-2xl overflow-hidden">
          <div className="p-4 flex items-center justify-between gap-2 bg-gradient-to-r from-cyan-400/10">
            <div>
              <h2 className="text-xl font-bold flex gap-2 items-center">
                <span className={`w-2 h-2 rounded-full ${core.running ? 'bg-emerald-400' : 'bg-slate-500'}`} />
                {busyAction === 'core' ? '处理中…' : core.running ? settings.tunEnabled ? 'VPN 已开启' : '本地代理已开启' : '未连接'}
              </h2>
              <div className="mt-1 text-xs text-slate-400">今日流量 {formatBytes(traffic.todayUploadBytes + traffic.todayDownloadBytes)}</div>
            </div>
            <button className={core.running ? 'btn' : 'btn primary'} disabled={!!busyAction}
              onClick={needsNode && !core.running ? onGoNodes : onToggleCore}>
              <Power size={17}/>{core.running ? '断开' : needsNode ? '添加节点' : settings.tunEnabled ? '连接' : '启动'}
            </button>
          </div>
          <div className="px-4 pb-3">
            <div className="flex items-center gap-2 py-3">
              <button className="flex flex-1 items-center gap-2 min-w-0 text-left" onClick={onGoNodes}>
                <Server size={18} className="shrink-0 text-cyan-300"/>
                <div className="min-w-0">
                  <div className="text-xs text-slate-400">主节点 · {nodes.length} 个可选</div>
                  <div className="text-sm font-medium truncate">{nodes.length ? activeRouteLabel : '导入订阅或节点'}</div>
                  {route && <div className="text-xs text-cyan-300 truncate">{route}</div>}
                </div>
                <ChevronRight size={16} className="shrink-0 text-slate-400"/>
              </button>
              {nodes.length > 0 && core.running && mode !== 'direct' &&
                <button className="btn" disabled={!!busyAction} onClick={onTestAndPickFastest}>
                  <Zap size={14}/>{busyAction === 'testAll' ? '测试中…' : '测延迟并切换'}
                </button>}
            </div>
            {core.platform === 'android' && <button className="flex w-full justify-between items-center gap-2 text-xs mb-2 border-t border-slate-800" onClick={onGoSettings}>
              <span className="text-slate-400">{settings.tunEnabled ? '虚拟网卡 · 接管范围' : '虚拟网卡已关闭'}</span>
              <span className="inline-flex items-center gap-1 text-cyan-300">{scopeLabel(settings)}<ChevronRight size={15}/></span>
            </button>}
            {mixed ? <button onClick={onGoSettings} className="btn w-full">其余应用按规则分流 · 修改</button> : forced ? <button onClick={onGoSettings} className="btn w-full">所选应用固定走主节点 · 修改</button> : <><div className="segments">
              {(['rule','global','direct'] as const).map((m,i) =>
                <button key={m} aria-pressed={mode === m} disabled={!!busyAction}
                  onClick={() => onChangeMode(m)}>{['规则分流','全局代理','全局直连'][i]}</button>)}
            </div>
            <button onClick={onGoSettings} className="w-full pt-2 flex items-center justify-between gap-2 text-xs text-left text-slate-400">
              {routes}<span className="inline-flex gap-1 items-center text-cyan-300 shrink-0"><SlidersHorizontal size={14}/>编辑分流</span>
            </button></>}
          </div>
        </section>
        <ExitCard state={state} probing={probing} onRefresh={onProbeNetwork}/>
        <button className="w-full card-glass rounded-2xl p-4 text-left block" onClick={onGoTraffic}>
          <div className="flex justify-between items-center">
            <span className="text-sm font-semibold">实时速率</span>
            <span className="inline-flex items-center text-xs text-cyan-300">{traffic.activeConnections} 条连接 · 查看规则<ChevronRight size={15}/></span>
          </div>
          <div className="flex gap-6 font-mono mt-2">
            <span className="text-cyan-300">↓ {formatSpeed(traffic.downSpeedBps)}</span>
            <span className="text-violet-300">↑ {formatSpeed(traffic.upSpeedBps)}</span>
          </div>
          {core.running && <SpeedChart points={speedHistory} compact />}
        </button>
        <section className="card-glass rounded-2xl p-4 text-xs">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-semibold text-sm inline-flex items-center gap-2"><Globe size={17} className="text-cyan-300"/>网络检测</h3>
            <button className="btn" disabled={probing || core.platform === 'web'} onClick={onProbeNetwork}>
              <RefreshCw size={14} className={probing ? 'animate-spin' : ''}/>{probing ? '检测中…' : connectivity ? '重新检测' : '开始检测'}
            </button>
          </div>
          {!connectivity ? <p className="text-slate-400 mt-1">{core.running ? '对比当前线路与本机直连的出口 IP 和请求延迟。' : '未连接时仅检测本机直连。'}</p> :
            <>
              <div className="text-slate-400 mt-2 mb-1">{new Date(connectivity.checkedAt).toTimeString().slice(0,8)} · 请求延迟</div>
              <div className="flex gap-2 py-1.5 justify-between">
                <span className="shrink-0">本机直连 IP</span>
                <span className="text-right break-all text-cyan-200">{directIp && !directIp.error ? [directIp.ip, directIp.city || directIp.country].filter(Boolean).join(' · ') : 'IP 查询失败'}</span>
              </div>
              <div className="mt-2 divide-y divide-slate-800">
                {connectivity.targets.map(t => (
                  <div key={t.id} className="flex gap-2 items-center justify-between py-2.5">
                    <span>{t.name}</span>
                    <span className="ml-auto text-slate-400">{t.viaProxy ? '当前线路' : '直连'}</span>
                    <span className={`font-mono w-20 text-right ${t.reachable ? delayColorClass(t.latencyMs) : 'text-rose-300'}`}>{t.reachable ? formatDelay(t.latencyMs) : '失败'}</span>
                  </div>
                ))}
              </div>
            </>}
        </section>
      </div>
    );
  }

  const proxyEffective =
    Boolean(core.running && proxyIp && !proxyIp.error && proxyIp.ip !== '--') &&
    (!directIp || !directIp.ip || proxyIp?.ip !== directIp.ip);

  return (
    <div className="space-y-4">
      {/* Core missing banner */}
      {!core.installed && core.platform === 'windows' && (
        <div className="card-glass rounded-2xl p-4 border-amber-500/30 bg-amber-500/5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <Download className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
            <div>
              <h3 className="font-semibold text-amber-200 text-sm">首次使用：尚未检测到 Mihomo 代理内核</h3>
              <p className="text-xs text-slate-400 mt-0.5">
                {core.downloading
                  ? core.downloadMessage
                  : '点击右侧按钮自动下载官方 Mihomo 内核与国内分流 GeoIP 数据库，或在“内核与设置”导入本地 mihomo.exe。'}
              </p>
              {core.downloading && (
                <div className="w-full max-w-md h-1.5 bg-slate-800 rounded-full overflow-hidden mt-2">
                  <div
                    className="h-full bg-cyan-400 transition-all duration-300"
                    style={{ width: `${core.downloadProgress}%` }}
                  />
                </div>
              )}
            </div>
          </div>
          <button
            onClick={onDownloadCore}
            disabled={core.downloading}
            className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-semibold text-xs shrink-0 transition"
          >
            {core.downloading ? `下载中 ${core.downloadProgress}%` : '一键安装 Mihomo 内核'}
          </button>
        </div>
      )}

      {/* Top Hero Row: Power + Mode + Quick Toggles */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Main Power Card */}
        <div className="lg:col-span-7 card-glass rounded-2xl p-5 flex flex-col justify-between gap-4">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-4">
              <button
                onClick={onToggleCore}
                disabled={busyAction === 'core' || (!core.installed && core.platform === 'windows')}
                className={`w-16 h-16 rounded-2xl flex items-center justify-center transition-all shadow-lg shrink-0 ${
                  core.running
                    ? 'bg-gradient-to-br from-emerald-400 to-cyan-500 text-slate-950 shadow-cyan-500/25 hover:brightness-110'
                    : 'bg-surface-800 hover:bg-surface-700 text-slate-300 border border-slate-700'
                }`}
                title={core.running ? '点击停止代理' : '点击启动代理'}
              >
                <Power className="w-8 h-8" />
              </button>
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-lg font-bold text-white">
                    {core.running ? '代理内核运行中' : '代理已停止'}
                  </h2>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                      core.running
                        ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                        : 'bg-slate-700/60 text-slate-400'
                    }`}
                  >
                    {core.running ? `127.0.0.1:${settings.mixedPort}` : '未连接'}
                  </span>
                </div>
                <p className="text-xs text-slate-400 mt-1">
                  当前策略：<span className="text-cyan-300 font-medium">{activeRouteLabel}</span>
                  {activeNodeObj && (
                    <span className={`ml-2 font-mono ${delayColorClass(activeNodeObj.delayMs)}`}>
                      ({formatDelay(activeNodeObj.delayMs)})
                    </span>
                  )}
                  <span className="mx-2 text-slate-600">|</span>
                  共 {nodes.length} 个节点
                </p>
              </div>
            </div>

            <div className="hidden sm:flex items-center gap-2">
              <button
                onClick={onTestAndPickFastest}
                disabled={nodes.length === 0 || busyAction === 'testAll'}
                className="px-3 py-2 rounded-xl bg-surface-800 hover:bg-surface-700 disabled:opacity-40 border border-slate-700/70 text-xs text-cyan-300 inline-flex items-center gap-1.5 transition"
              >
                <Zap className="w-3.5 h-3.5" />
                {busyAction === 'testAll' ? '测速中...' : '测速切最快'}
              </button>
              {nodes.length === 0 && (
                <button
                  onClick={onGoNodes}
                  className="px-3 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold text-xs transition"
                >
                  导入 JMS/VPS
                </button>
              )}
            </div>
          </div>

          {/* Mode Segmented Control + System Proxy / TUN */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-800/80">
            <div>
              <div className="text-[11px] text-slate-400 mb-1.5">分流模式</div>
              <div className="grid grid-cols-3 bg-surface-950/90 p-1 rounded-xl border border-slate-800">
                {(
                  [
                    { id: 'rule', label: '规则分流' },
                    { id: 'global', label: '全局代理' },
                    { id: 'direct', label: '全局直连' }
                  ] as Array<{ id: ProxyMode; label: string }>
                ).map((item) => (
                  <button
                    key={item.id}
                    onClick={() => onChangeMode(item.id)}
                    className={`py-1.5 rounded-lg text-xs font-medium transition ${
                      settings.mode === item.id
                        ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={onToggleSystemProxy}
                className={`p-2.5 rounded-xl border text-left transition flex flex-col justify-between ${
                  settings.systemProxyEnabled
                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-200'
                    : 'bg-surface-950/70 border-slate-800 text-slate-400 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between">
                  <Wifi className="w-4 h-4" />
                  <span className="text-[10px] font-semibold uppercase">
                    {settings.systemProxyEnabled ? 'ON' : 'OFF'}
                  </span>
                </div>
                <span className="text-xs font-medium mt-1">系统代理</span>
              </button>

              <button
                onClick={onToggleTun}
                className={`p-2.5 rounded-xl border text-left transition flex flex-col justify-between ${
                  settings.tunEnabled
                    ? 'bg-violet-500/15 border-violet-500/40 text-violet-200'
                    : 'bg-surface-950/70 border-slate-800 text-slate-400 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between">
                  {core.isAdmin ? <Shield className="w-4 h-4" /> : <ShieldAlert className="w-4 h-4 text-amber-400" />}
                  <span className="text-[10px] font-semibold uppercase">
                    {settings.tunEnabled ? 'ON' : core.isAdmin ? 'OFF' : '需管理员'}
                  </span>
                </div>
                <span className="text-xs font-medium mt-1">TUN 虚拟网卡</span>
              </button>
            </div>
          </div>

          {!core.isAdmin && core.platform === 'windows' && (
            <div className="flex items-center justify-between text-[11px] text-slate-400 bg-surface-950/60 px-3 py-2 rounded-xl border border-slate-800/80">
              <span>当前为普通权限：系统代理可直接使用；如需接管终端/游戏等全部流量（TUN），需管理员启动。</span>
              <button
                onClick={onRelaunchAdmin}
                className="text-cyan-400 hover:text-cyan-300 font-medium shrink-0 ml-2"
              >
                以管理员重启
              </button>
            </div>
          )}
        </div>

        {/* Exit IP & Geolocation Card */}
        <div className="lg:col-span-5 card-glass rounded-2xl p-5 flex flex-col justify-between">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <Globe className="w-4 h-4 text-cyan-400" />
              <h3 className="text-sm font-semibold text-slate-200">出口 IP 与所在地检测</h3>
            </div>
            <button
              onClick={onProbeNetwork}
              disabled={probing}
              className="px-2.5 py-1 rounded-lg bg-surface-800 hover:bg-surface-700 text-xs text-slate-300 inline-flex items-center gap-1.5 transition disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${probing ? 'animate-spin' : ''}`} />
              {probing ? '检测中' : '刷新检测'}
            </button>
          </div>

          {/* Proxy Exit IP */}
          <div className="rounded-xl bg-surface-950/80 border border-slate-800/90 p-3.5 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] text-slate-400">代理出口 IP</span>
              {core.running ? (
                proxyEffective ? (
                  <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 text-[11px] font-medium">
                    代理已生效
                  </span>
                ) : (
                  <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 text-[11px] font-medium">
                    {proxyIp?.error ? '出口不可达' : '未走代理/同 IP'}
                  </span>
                )
              ) : (
                <span className="px-2 py-0.5 rounded-full bg-slate-800 text-slate-400 text-[11px]">
                  内核未启动
                </span>
              )}
            </div>

            <div className="flex items-baseline justify-between gap-2">
              <div className="text-lg font-mono font-bold text-white tracking-wide">
                {proxyIp?.ip || '--'}
              </div>
              <div className="text-sm text-cyan-300 font-medium truncate">
                {proxyIp && !proxyIp.error
                  ? `${countryCodeToFlag(proxyIp.countryCode)} ${proxyIp.country}${proxyIp.city ? ` · ${proxyIp.city}` : ''}`
                  : proxyIp?.error
                    ? '连接超时'
                    : '等待检测'}
              </div>
            </div>

            <div className="text-[11px] text-slate-400 truncate">
              ISP / ASN：{proxyIp?.isp || '--'} {proxyIp?.asn ? `(${proxyIp.asn})` : ''}
            </div>
          </div>

          {/* Direct Local IP comparison */}
          <div className="mt-3 flex items-center justify-between text-xs px-1 text-slate-400">
            <span>本机直连 IP：</span>
            <span className="font-mono text-slate-300">
              {directIp && directIp.ip !== '--'
                ? `${directIp.ip} (${countryCodeToFlag(directIp.countryCode)} ${directIp.city || directIp.country})`
                : '点击刷新检测'}
            </span>
          </div>
        </div>
      </div>

      {/* Middle Row: Connectivity Check */}
      <div className="card-glass rounded-2xl p-5">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-emerald-400" />
            <h3 className="text-sm font-semibold text-slate-200">目标服务实时连通性检测</h3>
          </div>
          <span className="text-[11px] text-slate-500">
            {connectivity
              ? `上次检测 ${new Date(connectivity.checkedAt).toTimeString().slice(0, 8)}`
              : '启动内核后自动检测'}
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
          {(connectivity?.targets || [
            { id: 'google', name: 'Google', viaProxy: true, reachable: false, latencyMs: null },
            { id: 'github', name: 'GitHub', viaProxy: true, reachable: false, latencyMs: null },
            { id: 'openai', name: 'OpenAI / ChatGPT', viaProxy: true, reachable: false, latencyMs: null },
            { id: 'claude', name: 'Claude / Anthropic', viaProxy: true, reachable: false, latencyMs: null },
            { id: 'youtube', name: 'YouTube', viaProxy: true, reachable: false, latencyMs: null },
            { id: 'cn_direct', name: '国内直连 (Baidu)', viaProxy: false, reachable: false, latencyMs: null }
          ]).map((item) => (
            <div
              key={item.id}
              className="rounded-xl bg-surface-950/75 border border-slate-800/90 p-3 flex flex-col justify-between gap-2"
            >
              <div className="flex items-center justify-between gap-1">
                <span className="text-xs font-medium text-slate-200 truncate">{item.name}</span>
                {connectivity ? (
                  item.reachable ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  ) : (
                    <XCircle className="w-4 h-4 text-rose-400 shrink-0" />
                  )
                ) : (
                  <span className="w-2 h-2 rounded-full bg-slate-600 shrink-0" />
                )}
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[10px] text-slate-500">{item.viaProxy ? '经代理' : '直连'}</span>
                <span
                  className={`text-xs font-mono font-semibold ${
                    !connectivity
                      ? 'text-slate-500'
                      : item.reachable
                        ? delayColorClass(item.latencyMs)
                        : 'text-rose-400'
                  }`}
                >
                  {!connectivity ? '--' : item.reachable ? formatDelay(item.latencyMs) : '不可达'}
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Bottom Row: Live Speed Chart + Traffic Counters */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-7 card-glass rounded-2xl p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <h3 className="text-sm font-semibold text-slate-200">实时代理吞吐速率</h3>
            <div className="flex items-center gap-4 text-xs font-mono">
              <span className="inline-flex items-center gap-1 text-cyan-300">
                <ArrowDown className="w-3.5 h-3.5" />
                {formatSpeed(traffic.downSpeedBps)}
              </span>
              <span className="inline-flex items-center gap-1 text-violet-300">
                <ArrowUp className="w-3.5 h-3.5" />
                {formatSpeed(traffic.upSpeedBps)}
              </span>
            </div>
          </div>
          <SpeedChart points={speedHistory} />
        </div>

        <div className="lg:col-span-5 card-glass rounded-2xl p-5 grid grid-cols-2 gap-3">
          <div className="rounded-xl bg-surface-950/75 border border-slate-800/80 p-3.5">
            <div className="text-[11px] text-slate-400">本次会话流量</div>
            <div className="text-lg font-mono font-bold text-white mt-1">
              {formatBytes(traffic.sessionDownloadBytes + traffic.sessionUploadBytes)}
            </div>
            <div className="text-[11px] text-slate-500 mt-1 font-mono">
              ↓ {formatBytes(traffic.sessionDownloadBytes)} · ↑ {formatBytes(traffic.sessionUploadBytes)}
            </div>
          </div>

          <div className="rounded-xl bg-surface-950/75 border border-slate-800/80 p-3.5">
            <div className="text-[11px] text-slate-400">今日已用流量</div>
            <div className="text-lg font-mono font-bold text-cyan-300 mt-1">
              {formatBytes(traffic.todayDownloadBytes + traffic.todayUploadBytes)}
            </div>
            <div className="text-[11px] text-slate-500 mt-1 font-mono">
              ↓ {formatBytes(traffic.todayDownloadBytes)} · ↑ {formatBytes(traffic.todayUploadBytes)}
            </div>
          </div>

          <div className="rounded-xl bg-surface-950/75 border border-slate-800/80 p-3.5">
            <div className="text-[11px] text-slate-400">历史累计流量</div>
            <div className="text-lg font-mono font-bold text-violet-300 mt-1">
              {formatBytes(traffic.totalDownloadBytes + traffic.totalUploadBytes)}
            </div>
            <div className="text-[11px] text-slate-500 mt-1 font-mono">
              ↓ {formatBytes(traffic.totalDownloadBytes)} · ↑ {formatBytes(traffic.totalUploadBytes)}
            </div>
          </div>

          <div className="rounded-xl bg-surface-950/75 border border-slate-800/80 p-3.5">
            <div className="text-[11px] text-slate-400">活跃代理连接</div>
            <div className="text-lg font-mono font-bold text-emerald-300 mt-1">
              {traffic.activeConnections}
            </div>
            <div className="text-[11px] text-slate-500 mt-1">
              GeoIP 分流：{core.geoipInstalled ? '已启用' : '内置域名'}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
