import React, { useState } from 'react';
import {
  Check,
  ChevronDown,
  CloudDownload,
  Gauge,
  Plus,
  RefreshCw,
  Server,
  Trash2
} from 'lucide-react';
import { getNetPulseBridge } from '../platform/bridge';
import { countryLabel } from '../../shared/connectionInfo';
import { effectiveMode } from '../../shared/routing';
import { countryCodeToFlag, delayColorClass, formatBytes, formatDelay } from '../../shared/format';
import { detectNodeRegion, REGION_ORDER, REGIONS } from '../../shared/region';
import { AppStateSnapshot, ServerLocation, NodeSourceType, PROXY_GROUPS } from '../../shared/types';

function subscriptionHost(url: string) {
  try { return new URL(url).hostname; } catch { return '订阅源'; }
}

interface Props {
  state: AppStateSnapshot;
  busyAction: string | null;
  onAddSubscription: (name: string, url: string, sourceType: NodeSourceType) => Promise<void>;
  onRefreshSubscription: (id?: string) => Promise<void>;
  onDeleteSubscription: (id: string) => Promise<void>;
  onImportRawNodes: (name: string, content: string, sourceType: NodeSourceType) => Promise<void>;
  onDeleteNode: (id: string) => Promise<void>;
  onSelectNode: (groupName: string, nodeName: string) => Promise<void>;
  onTestNode: (nodeName: string) => Promise<void>;
  onTestAllNodes: () => Promise<void>;
}

export const NodesView: React.FC<Props> = ({
  state,
  busyAction,
  onAddSubscription,
  onRefreshSubscription,
  onDeleteSubscription,
  onImportRawNodes,
  onDeleteNode,
  onSelectNode,
  onTestNode,
  onTestAllNodes
}) => {
  const [importTab, setImportTab] = useState<'jms_url' | 'manual_uri'>('jms_url');
  const [subName, setSubName] = useState('JMS 主力订阅');
  const [subUrl, setSubUrl] = useState('');
  const [subType, setSubType] = useState<NodeSourceType>('jms');

  const [rawName, setRawName] = useState('独立 VPS 节点');
  const [rawContent, setRawContent] = useState('');
  const [rawType, setRawType] = useState<NodeSourceType>('vps');

  const [activeGroupTab, setActiveGroupTab] = useState<string>(PROXY_GROUPS.MAIN);
  const [filterText, setFilterText] = useState('');
  const [selectedRegion, setSelectedRegion] = useState('all');
  const [testing, setTesting] = useState('');
  const [sortByDelay, setSortByDelay] = useState(false);

  const { subscriptions, nodes, groups } = state;
  const [managerOpen, setManagerOpen] = useState(() => !nodes.length && !subscriptions.length);
  const [expanded, setExpanded] = useState<string[]>([]);
  const busy = !!busyAction || !!testing;
  const failed = subscriptions.filter(s => s.lastError).length;
  const updating = busyAction === 'refreshAll';
  const header = React.useRef<HTMLButtonElement>(null);
  const collapse = () => {
    setManagerOpen(false);
    header.current?.focus({ preventScroll: true });
    header.current?.scrollIntoView({ block: 'nearest' });
  };

  const android = state.core.platform === 'android';
  const [places, setPlaces] = useState<Record<string, ServerLocation>>({});
  const [locating, setLocating] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const servers = JSON.stringify([...new Set(nodes.map(n => n.server).filter(Boolean))].sort());
  React.useEffect(() => {
    if (!android) return;
    let active = true;
    const resolve = getNetPulseBridge().locateServers;
    if (!resolve) return;
    const hosts: string[] = JSON.parse(servers);
    setLocating(true);
    setSelectedRegion('all');
    setPlaces({});
    void (async () => {
      try {
        // Resolve numeric addresses first so a slow DNS host cannot delay the rest.
        for (const group of [hosts.filter(h => /^[0-9.:]+$/.test(h)), hosts.filter(h => !/^[0-9.:]+$/.test(h))]) {
          for (let i = 0; active && i < group.length; i += 128) {
            const result = await resolve(group.slice(i, i + 128));
            if (active) setPlaces(previous => ({ ...previous, ...result }));
          }
        }
      } catch { /* Never guess a flag if the local database is unavailable. */ }
      finally { if (active) setLocating(false); }
    })();
    return () => { active = false; };
  }, [android, servers, refresh]);

  function regionFor(node: typeof nodes[number]) {
    if (!android) return detectNodeRegion(node.name, node.server);
    const code = places[node.server]?.countryCode;
    return { id: code || 'unknown', flag: countryCodeToFlag(code), label: countryLabel(code) || (locating ? '定位中' : '归属未知') };
  }
  const regions = new Map(nodes.map(node => { const place = regionFor(node); return [place.id, place]; }));
  const regionCounts = nodes.reduce<Record<string, number>>((acc, node) => {
    const r = regionFor(node).id;
    acc[r] = (acc[r] || 0) + 1;
    return acc;
  }, {});

  const activeRegionalGroups = REGION_ORDER.filter((r) => r !== 'other' && (android ? groups.some(g => g.all.includes(REGIONS[r].groupName)) : (regionCounts[r] || 0) > 0)).map(
    (r) => REGIONS[r]
  );

  const currentGroup =
    groups.find((g) => g.name === activeGroupTab) ||
    groups.find((g) => g.name === PROXY_GROUPS.MAIN);

  const handleSubmitSub = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!subUrl.trim()) return;
    await onAddSubscription(subName, subUrl, subType);
    setSubUrl('');
  };

  const handleSubmitRaw = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rawContent.trim()) return;
    await onImportRawNodes(rawName, rawContent, rawType);
    setRawContent('');
  };

  const mobile = state.core.platform !== 'windows';
  const kind = state.core.running ? 'url' : 'tcp';
  const filteredNodes = nodes
    .map(n => mobile && n.delayKind !== kind ? { ...n, delayMs: undefined } : n)
    .filter((n) => {
      if (selectedRegion !== 'all') {
        const r = regionFor(n).id;
        if (r !== selectedRegion) return false;
      }
      if (!filterText.trim()) return true;
      const q = filterText.toLowerCase();
      return (
        regionFor(n).label.toLowerCase().includes(q) ||
        places[n.server]?.ip.includes(q) ||
        n.name.toLowerCase().includes(q) ||
        n.server.toLowerCase().includes(q) ||
        n.protocol.toLowerCase().includes(q) ||
        n.sourceName.toLowerCase().includes(q)
      );
    })
    .sort((a, b) => {
      if (!sortByDelay) return 0;
      const da = typeof a.delayMs === 'number' && a.delayMs > 0 ? a.delayMs : Number.MAX_SAFE_INTEGER;
      const db = typeof b.delayMs === 'number' && b.delayMs > 0 ? b.delayMs : Number.MAX_SAFE_INTEGER;
      return da - db;
    });

  const sourceBadge = (type: NodeSourceType) => {
    if (type === 'jms') return 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30';
    if (type === 'vps') return 'bg-violet-500/15 text-violet-300 border-violet-500/30';
    return 'bg-slate-700/60 text-slate-300 border-slate-600/40';
  };

  return (
    <div className="space-y-4">
      <section className="panel py-2 px-3">
        <div className="flex items-center gap-2">
          <button ref={header} aria-expanded={managerOpen} aria-controls="subscription-manager"
            onClick={() => setManagerOpen(open => !open)}
            className="flex flex-1 gap-1.5 items-center text-left min-w-0 min-h-11 font-medium">
            <ChevronDown size={16} className={`shrink-0 text-cyan-300 transition-transform ${managerOpen ? 'rotate-180' : ''}`}/>
            {subscriptions.length ? '订阅管理 · ' + subscriptions.length : '添加节点与订阅'}
            {!!failed && <span className="text-xs text-amber-300">{failed} 失败</span>}
          </button>
          {!!subscriptions.length && <button className="btn shrink-0 px-2" aria-label="更新全部订阅"
            aria-busy={updating} disabled={busy} onClick={() => onRefreshSubscription()}>
            <RefreshCw size={14} className={updating ? 'animate-spin' : ''}/>
            {updating ? '更新中…' : '更新全部'}
          </button>}
        </div>
        <div hidden={!managerOpen} id="subscription-manager" className="space-y-3">
          {!!subscriptions.length && <div className="grid grid-cols-1 md:grid-cols-2 gap-2 items-start">
            {subscriptions.map(sub => {
              const open = expanded.includes(sub.id);
              const usedBytes = (sub.uploadBytes || 0) + (sub.downloadBytes || 0);
              const pct = sub.totalBytes && sub.totalBytes > 0
                ? Math.min(100, Math.round((usedBytes / sub.totalBytes) * 100)) : null;
              return <div key={sub.id} className="min-w-0 rounded-xl bg-surface-950/80 border border-slate-800 px-3 py-2">
                <div className="flex items-center gap-2">
                  <button className="flex flex-1 items-center min-w-0 gap-2 text-left"
                    aria-expanded={open} aria-label={sub.name + ' 订阅详情'}
                    onClick={() => setExpanded(ids => ids.includes(sub.id)
                      ? ids.filter(id => id !== sub.id) : [...ids, sub.id])}>
                    <ChevronDown size={14} className={`shrink-0 text-slate-400 ${open ? 'rotate-180' : ''}`}/>
                    <span className="min-w-0">
                      <span className="block font-medium truncate">{sub.name}</span>
                      <span className="block text-xs text-slate-400 mt-1">{sub.nodeCount} 个节点
                        {sub.updatedAt ? ' · ' + new Date(sub.updatedAt).toLocaleString('zh-CN', {
                          month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false
                        }) : ''}</span>
                    </span>
                  </button>
                  <button aria-label={'更新订阅 ' + sub.name} disabled={busy}
                    onClick={() => onRefreshSubscription(sub.id)}
                    className="w-10 h-10 grid place-items-center text-cyan-300 rounded-lg hover:bg-slate-800">
                    <RefreshCw size={16} className={busyAction === 'refresh_' + sub.id ? 'animate-spin' : ''}/>
                  </button>
                </div>
                {sub.lastError && <p className="text-xs text-amber-300 mt-1 break-words">{sub.lastError}</p>}
                {open && <div className="mt-2 pt-2 border-t border-slate-800 space-y-2">
                  {pct !== null && sub.totalBytes && (
                    <div>
                      <div className="flex justify-between text-[11px] text-slate-400 mb-1">
                        <span>套餐流量 {formatBytes(usedBytes)} / {formatBytes(sub.totalBytes)}</span>
                        <span>{pct}%</span>
                      </div>
                      <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
                        <div className="h-full bg-cyan-400" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  )}

                  <div className="flex items-center gap-2">
                    <span className={`px-1.5 py-0.5 rounded text-[10px] border uppercase ${sourceBadge(sub.sourceType)}`}>{sub.sourceType}</span>
                    <span className="min-w-0 truncate flex-1 text-xs text-slate-400">{subscriptionHost(sub.url)}</span>
                    <button className="shrink-0 text-rose-300 text-xs px-1" disabled={busy}
                      onClick={() => onDeleteSubscription(sub.id)}>删除订阅</button>
                  </div>
                </div>}
              </div>;
            })}
          </div>}
          <div>
            <div className="mb-3">
            <div className="inline-flex bg-surface-950 p-1 rounded-xl border border-slate-800">
              <button
                onClick={() => setImportTab('jms_url')}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition ${
                  importTab === 'jms_url'
                    ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                订阅链接
              </button>
              <button
                onClick={() => setImportTab('manual_uri')}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition ${
                  importTab === 'manual_uri'
                    ? 'bg-violet-500/20 text-violet-300 border border-violet-500/40'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                粘贴节点
              </button>
            </div>
          </div>

          {importTab === 'jms_url' ? (
            <form onSubmit={handleSubmitSub} className="grid grid-cols-1 md:grid-cols-12 gap-3">
              <input
                value={subName}
                onChange={(e) => setSubName(e.target.value)}
                placeholder="订阅名称（如 JMS LA）"
                className="md:col-span-3 bg-surface-950 border border-slate-800 focus:border-cyan-500/60 rounded-xl px-3 py-2 text-xs text-slate-100 outline-none"
              />
              <select
                value={subType}
                onChange={(e) => setSubType(e.target.value as NodeSourceType)}
                className="md:col-span-2 bg-surface-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-200 outline-none"
              >
                <option value="jms">JMS 订阅</option>
                <option value="subscription">通用订阅</option>
                <option value="vps">自建订阅</option>
              </select>
              <input
                value={subUrl}
                onChange={(e) => setSubUrl(e.target.value)}
                placeholder="粘贴 JMS 订阅 URL (https://jmssub.net/members/getsub.php?...)"
                className="md:col-span-5 bg-surface-950 border border-slate-800 focus:border-cyan-500/60 rounded-xl px-3 py-2 text-xs text-slate-100 outline-none font-mono"
              />
              <button
                type="submit"
                disabled={busy || !subUrl.trim()}
                className="md:col-span-2 px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 disabled:opacity-40 text-slate-950 font-semibold text-xs inline-flex items-center justify-center gap-1.5 transition"
              >
                <CloudDownload className="w-4 h-4" />
                {busyAction === 'addSub' ? '拉取中...' : '拉取订阅'}
              </button>
            </form>
          ) : (
            <form onSubmit={handleSubmitRaw} className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                <input
                  value={rawName}
                  onChange={(e) => setRawName(e.target.value)}
                  placeholder="来源备注（如 日本独立 VPS）"
                  className="sm:col-span-5 bg-surface-950 border border-slate-800 focus:border-violet-500/60 rounded-xl px-3 py-2 text-xs text-slate-100 outline-none"
                />
                <select
                  value={rawType}
                  onChange={(e) => setRawType(e.target.value as NodeSourceType)}
                  className="sm:col-span-4 bg-surface-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-200 outline-none"
                >
                  <option value="vps">独立 VPS</option>
                  <option value="jms">JMS 离线 Base64 / 链接</option>
                  <option value="subscription">其他手动节点</option>
                </select>
                <button
                  type="submit"
                  disabled={busy || !rawContent.trim()}
                  className="sm:col-span-3 px-4 py-2 rounded-xl bg-violet-500 hover:bg-violet-400 disabled:opacity-40 text-white font-semibold text-xs inline-flex items-center justify-center gap-1.5 transition"
                >
                  <Plus className="w-4 h-4" />
                  解析并导入
                </button>
              </div>
              <textarea
                rows={3}
                value={rawContent}
                onChange={(e) => setRawContent(e.target.value)}
                placeholder="直接粘贴一行或多行 vless:// / vmess:// / ss:// / trojan:// / hy2:// 链接，或整段 JMS Base64 文本、Clash YAML..."
                className="w-full bg-surface-950 border border-slate-800 focus:border-violet-500/60 rounded-xl p-3 text-xs text-slate-100 font-mono outline-none resize-y"
              />
            </form>
          )}
        </div>
          <button onClick={collapse} className="w-full flex items-center justify-center gap-1 text-xs text-slate-400 min-h-10">
            <ChevronDown size={14} className="rotate-180"/>收起
          </button>
        </div>
      </section>
      {nodes.length > 0 && <>
      <div className="space-y-3">
        <div className="segments">
          {[PROXY_GROUPS.MAIN, PROXY_GROUPS.AI].map((g,i) =>
            <button key={g} aria-pressed={g === activeGroupTab} onClick={() => setActiveGroupTab(g)}>
              {i ? 'AI 专用' : '主节点'}
            </button>)}
        </div>
        <div className="panel">
          <label className="option">
            选用策略
            <select aria-label="选用策略" className="field max-w-[68%]" value={currentGroup?.now || state.selectedNode}
              onChange={e => onSelectNode(activeGroupTab, e.target.value)}>
              {activeGroupTab === PROXY_GROUPS.MAIN ?
                <><option value={PROXY_GROUPS.AUTO}>自动优选</option>
                <option value={PROXY_GROUPS.FALLBACK}>故障切换</option></> :
                <option value={PROXY_GROUPS.MAIN}>跟随主节点</option>}
              {activeRegionalGroups.filter(r => !currentGroup || currentGroup.all.includes(r.groupName)).map(r =>
                <option key={r.id} value={r.groupName}>{r.groupName}</option>)}
              {nodes.map(n => <option key={n.id} value={n.name}>{n.name}</option>)}
            </select>
          </label>
          {activeGroupTab === PROXY_GROUPS.AI && effectiveMode(state.settings) !== 'rule' &&
            <p className="text-xs text-amber-300">仅在规则分流模式中使用 AI 专用策略。</p>}
          {state.core.running && groups.find(g => g.name === currentGroup?.now)?.now &&
            <p className="text-xs text-slate-300 break-all">当前使用 {groups.find(g => g.name === currentGroup?.now)?.now}</p>}
        </div>
        <div className="flex gap-2">
          <input value={filterText} onChange={e => setFilterText(e.target.value)} placeholder="筛选节点" className="field w-0 flex-1"/>
          <button aria-pressed={sortByDelay} onClick={() => setSortByDelay(v => !v)} className="btn">
            {sortByDelay ? '恢复原序' : '延迟排序'}
          </button>
          <button disabled={!!testing || !!busyAction || state.core.platform === 'web'} onClick={onTestAllNodes} className="btn">
            <Gauge size={15}/>{busyAction === 'testAll' ? '测试中…' : '测全部'}
          </button>
        </div>
        <div className="text-xs text-slate-400">{mobile ? (state.core.running ? '网页请求延迟' : '未连接，仅测 TCP 握手') : '节点延迟'} · 点击右侧可单独测试</div>

        {android && <div className="flex justify-between items-center gap-2 text-xs text-slate-400">
          <span>服务器 IP 归属 · 出口见概览</span>
          <button className="text-cyan-300 py-1" disabled={locating} onClick={() => setRefresh(v => v + 1)}>
            {locating ? '查询中…' : '刷新归属'}
          </button>
        </div>}
        {/* Region filter pills */}
        {Object.keys(regionCounts).length > 1 && (
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            <button
              onClick={() => setSelectedRegion('all')}
              className={`px-2.5 py-1 rounded-full text-[11px] border transition ${
                selectedRegion === 'all'
                  ? 'bg-cyan-500/20 border-cyan-500/40 text-cyan-200 font-medium'
                  : 'bg-surface-950/70 border-slate-800 text-slate-400 hover:text-slate-200'
              }`}
            >
              全部地区 ({nodes.length})
            </button>
            {Array.from(regions.entries()).map(([r, meta]) => {
              return (
                <button
                  key={r}
                  onClick={() => setSelectedRegion(r)}
                  className={`px-2.5 py-1 rounded-full text-[11px] border transition ${
                    selectedRegion === r
                      ? 'bg-cyan-500/20 border-cyan-500/40 text-cyan-200 font-medium'
                      : 'bg-surface-950/70 border-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {meta.flag} {meta.label} ({regionCounts[r]})
                </button>
              );
            })}
          </div>
        )}

        {/* Concrete Nodes Grid */}
        {filteredNodes.length === 0 ? (
          <div className="py-12 text-center text-slate-500 text-sm">
            <Server className="w-8 h-8 mx-auto mb-2 opacity-40" />
            没有符合筛选条件的节点。
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2.5">
            {filteredNodes.map((node) => {
              const isSelected = (currentGroup?.now || state.selectedNode) === node.name;
              const region = regionFor(node);
              const ip = places[node.server]?.ip;
              return (
                <div
                  key={node.id}
                  className={`flex items-center gap-1 border rounded-xl pl-3 py-2 pr-1 ${isSelected ? 'bg-cyan-400/10 border-cyan-400/60' : 'bg-surface-900 border-slate-800'}`}>
                  <button className="text-left flex-1 min-w-0" aria-pressed={isSelected} onClick={() => onSelectNode(activeGroupTab, node.name)}>
                    <span className="flex items-center gap-1 text-sm">
                      {isSelected && <Check size={15} className="shrink-0 text-cyan-300"/>}
                      <span className="truncate">{node.name}</span>
                    </span>
                    <span className="block mt-1 text-xs text-slate-300 break-all">{region.flag} {region.label} · {node.protocol.toUpperCase()}</span>
                    <span className="block mt-1 font-mono text-xs text-slate-400 break-all">{ip || node.server}:{node.port}</span>
                    {ip && ip !== node.server && <span className="block truncate text-xs text-slate-500">{node.server}</span>}
                  </button>
                  <button className={`px-1 text-xs font-mono ${delayColorClass(node.delayMs)}`}
                    aria-label={'检测 ' + node.name} disabled={!!testing || !!busyAction || state.core.platform === 'web'}
                    onClick={async () => {
                      setTesting(node.id);
                      try { await onTestNode(node.name); } finally { setTesting(''); }
                    }}>
                    {testing === node.id ? '检测中…' : node.delayMs === undefined ? '测延迟' : node.delayMs === null ? '失败' : formatDelay(node.delayMs)}
                  </button>
                  <button className="px-2 text-slate-500 hover:text-rose-300" title="删除节点" disabled={busy} onClick={() => onDeleteNode(node.id)}>
                    <Trash2 size={15}/>
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
      </>}
    </div>
  );
};
