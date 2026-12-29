import { groupAppTraffic, policyLabel } from '../../shared/appTraffic';
import { ExitCard } from './ExitCard';
import React, { useState } from 'react';
import { BarChart3, RotateCcw, Search, Trash2, ChevronDown, X, SlidersHorizontal } from 'lucide-react';
import { describeConnection, networkLookup, trafficRuleKeys } from '../../shared/connectionInfo';
import { countryCodeToFlag, formatBytes } from '../../shared/format';
import { AppStateSnapshot, ConnectionOwner, ActiveConnection, AppSettings, CustomRuleItem, ProxyNode, TrafficStats } from '../../shared/types';

import { appChoice, changeAppPolicy, AppChoice, effectiveMode, sameRule, setRoutingRule, RuleKey } from '../../shared/routing';

let networkData: Promise<ReturnType<typeof networkLookup>> | undefined;
function loadNetworks() {
  if (!networkData) {
    const bytes = window.netpulse?.readNetworkIndex?.() ?? fetch('./networks.bin').then(async res => {
      if (!res.ok) throw Error('归属库未找到');
      return new Uint8Array(await res.arrayBuffer());
    });
    networkData = bytes.then(networkLookup).catch(err => {
      networkData = undefined;
      throw err;
    });
  }
  return networkData;
}

interface Props {
  state: AppStateSnapshot;
  probing: boolean;
  onProbeNetwork: () => void;
  onSaveApp: (patch: Partial<AppSettings>) => Promise<boolean>;
  traffic: TrafficStats;
  settings: AppSettings;
  saving: boolean;
  onSaveRules: (rules: CustomRuleItem[]) => Promise<boolean>;
  nodes: ProxyNode[];
  connections: ActiveConnection[];
  onCloseConnection: (id: string) => void;
  onCloseAllConnections: () => void;
  onResetTraffic: () => void;
}

export const TrafficView: React.FC<Props> = ({
  state, probing, onProbeNetwork, onSaveApp,
  traffic,
  settings,
  saving,
  onSaveRules,
  nodes,
  connections,
  onCloseConnection,
  onCloseAllConnections,
  onResetTraffic
}) => {
  // Keep the target stable if the short-lived connection disappears during editing.
  const [editor, setEditor] = useState<{ choices: RuleKey[]; key: RuleKey } | null>(null);
  const [app, setApp] = useState<ConnectionOwner | null>(null);
  const [choice, setChoice] = useState<AppChoice>('rule');
  const currentChoice = app?.packages && appChoice(settings, app.packages);
  const showApps = state.core.platform === 'android' && settings.tunEnabled &&
    (traffic.appUsage !== undefined || !connections.length || connections.some(c => c.owner));
  const currentRule = editor && settings.customRules.find(r => sameRule(r, editor.key));
  const save = async (target: 'PROXY' | 'DIRECT' | null) => {
    if (!editor || saving) return;
    if (await onSaveRules(setRoutingRule(settings.customRules, editor.key, target))) setEditor(null);
  };
  const [search, setSearch] = useState('');

  const recentDays = traffic.dailyHistory.slice(-7);
  const maxDayBytes = Math.max(
    1024 * 1024,
    ...recentDays.map((d) => d.uploadBytes + d.downloadBytes)
  );

  const [lookup, setLookup] = React.useState<ReturnType<typeof networkLookup>>();
  const [failed, setFailed] = useState(false);
  const [method, setMethod] = useState('全部');
  React.useEffect(() => {
    let active = true;
    loadNetworks().then(fn => { if (active) setLookup(() => fn); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, []);
  const rows = React.useMemo(() => {
    const protocols = new Map(nodes.map(n => [n.name, n.protocol.toUpperCase()]));
    return connections.map(c => ({ ...c, ...describeConnection(c, lookup), outbound: protocols.get(c.chains[0]), choices: trafficRuleKeys(c) }));
  }, [connections, nodes, lookup]);
  const q = search.trim().toLowerCase();
  const filtered = rows.filter(c =>
    (method === '全部' || method === c.route) &&
    (!q || [c.owner?.label, c.owner?.packages?.join(" "), c.host, c.dstIp, c.dstPort, c.rule, c.chain, c.country, c.code, c.company, c.service, c.asn, c.protocol, c.route, c.outbound]
      .join(' ').toLowerCase().includes(q))
  );

  const groups = showApps ? groupAppTraffic(filtered, traffic.appUsage, q, method) : [];
  const [expanded, setExpanded] = useState(new Set<string>());
  const toggle = (key: string) => setExpanded(prev => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });
  const renderConnection = (c: typeof rows[number]) => (
    <details key={c.id} className="group">
      <summary className="list-none cursor-pointer py-3 space-y-1.5">
        <div className="flex items-center gap-2">
          <span className="font-medium text-sm truncate flex-1">{c.service || c.company || c.host}</span>
          <span className="shrink-0 text-slate-300">{c.code && countryCodeToFlag(c.code)} {c.country}</span>
          <ChevronDown size={14} className="shrink-0 text-slate-400 group-open:rotate-180"/>
        </div>
        {c.service && c.company && <p className="text-slate-400 truncate">网络 · {c.company}</p>}
        {c.choices.length ? (
          <button className="flex items-center justify-between w-full text-left gap-2 text-cyan-200"
            onClick={event => {
              event.preventDefault();
              event.stopPropagation();
              setEditor({ choices: c.choices, key: c.choices[0] });
            }}>
            <span className="font-mono break-all">{c.host}{c.dstPort && ' : ' + c.dstPort}</span>
            <span className="shrink-0 inline-flex items-center gap-1"><SlidersHorizontal size={13}/>分流</span>
          </button>
        ) : <p className="text-slate-300 break-all font-mono">{c.host}</p>}
        {showApps && c.dstIp && c.dstIp !== c.host && <p className="font-mono text-slate-400 break-all">IP · {c.dstIp}</p>}
        <div className="flex gap-2 items-center">
          <span className={`rounded-md px-2 py-1 shrink-0 ${c.route === '直连' ? 'bg-emerald-400/10 text-emerald-300' :
            c.route === '代理' ? 'bg-cyan-400/10 text-cyan-300' : 'bg-slate-700 text-slate-200'}`}>{c.rule === '应用强制代理' ? '强制代理' : c.route}</span>
          <span className="text-slate-300 shrink-0">{c.network.toUpperCase()}</span>
          <span className="truncate text-cyan-300">{c.route === '代理' ? c.outbound || c.chains[0] : c.inbound}</span>
          <span className="ml-auto shrink-0 text-slate-400">↓ {formatBytes(c.download)} · ↑ {formatBytes(c.upload)}</span>
        </div>
      </summary>
      <div className="bg-surface-950/70 rounded-xl px-3 py-2 mb-3">
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 py-2 break-all">
          {[
            ['域名服务', c.service || '未识别'],
            ['目标 IP', c.dstIp || '内核未提供'],
            ['IP 归属', c.country],
            ['网络公司', [c.company, c.asn].filter(Boolean).join(' · ') || '未识别'],
            ['传输 / 入站', c.protocol || '未知'],
            ['连接方式', [c.route, c.outbound].filter(Boolean).join(' · ')],
            ['匹配规则', c.rule],
            ['出口链路', c.chain || '未知']
          ].map(([k, value]) => <React.Fragment key={k}>
            <dt className="text-slate-400">{k}</dt>
            <dd>{k === '目标 IP' && c.choices.some(x => x.type === 'IP-CIDR') ?
              <button className="text-cyan-300 text-left break-all" onClick={() =>
                setEditor({ choices: c.choices, key: c.choices.find(x => x.type === 'IP-CIDR')! })}>
                {value} · 设置分流
              </button> : value}</dd>
          </React.Fragment>)}
        </dl>
        <button className="btn w-full text-rose-300 mt-1" onClick={() => onCloseConnection(c.id)}>断开此连接</button>
      </div>
    </details>
  );

  return (
    <div className="flex flex-col gap-4">
      <ExitCard state={state} probing={probing} onRefresh={onProbeNetwork}/>
      {/* Daily Traffic Bar Chart */}
      <div className="card-glass rounded-2xl p-5 order-last md:order-first">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <div className="flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-cyan-400" />
            <h3 className="text-sm font-semibold text-white">近 7 天流量统计</h3>
          </div>
          <div className="flex items-center gap-3 text-xs">
            <span className="text-slate-400">
              累计：<span className="font-mono text-white">{formatBytes(traffic.totalDownloadBytes + traffic.totalUploadBytes)}</span>
            </span>
            <button
              onClick={onResetTraffic}
              className="px-2.5 py-1 rounded-lg bg-surface-800 hover:bg-rose-500/20 text-slate-300 hover:text-rose-300 inline-flex items-center gap-1 transition"
            >
              <RotateCcw className="w-3 h-3" />
              清零统计
            </button>
          </div>
        </div>

        {recentDays.length === 0 ? (
          <div className="text-xs text-slate-500 py-8 text-center">
            暂无历史流量记录，启动代理产生流量后会自动按天累计并本地持久化。
          </div>
        ) : (
          <div className="grid grid-cols-7 gap-2 items-end h-36 pt-4">
            {recentDays.map((day) => {
              const total = day.uploadBytes + day.downloadBytes;
              const hPct = Math.max(6, Math.round((total / maxDayBytes) * 100));
              return (
                <div key={day.date} className="flex flex-col items-center gap-1.5 h-full justify-end">
                  <div className="text-[10px] font-mono text-slate-400">{formatBytes(total, 0)}</div>
                  <div className="w-full max-w-[38px] bg-surface-950 rounded-t-lg overflow-hidden h-24 flex items-end border border-slate-800/80">
                    <div
                      className="w-full bg-gradient-to-t from-cyan-500 to-violet-400 rounded-t transition-all"
                      style={{ height: `${hPct}%` }}
                    />
                  </div>
                  <div className="text-[10px] text-slate-500 font-mono">{day.date.slice(5)}</div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Active Connections Table */}
      <div className="card-glass rounded-2xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <h3 className="text-sm font-semibold text-white">
            {showApps ? `应用流量 · ${groups.length} 个应用` : `活跃连接 · ${filtered.length}`}
          </h3>
          <div className="flex items-center gap-2 w-full sm:w-auto">
            <div className="relative min-w-0 flex-1">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={showApps ? '搜应用、域名、IP 或国家' : '搜公司、国家、IP 或协议'}
                className="bg-surface-950 border border-slate-800 rounded-xl pl-8 pr-3 py-1.5 text-xs text-slate-200 outline-none w-full sm:w-60"
              />
            </div>
            <button
              onClick={onCloseAllConnections}
              disabled={connections.length === 0}
              className="px-3 py-1.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 disabled:opacity-40 text-rose-300 border border-rose-500/30 text-xs inline-flex items-center gap-1 transition"
            >
              <Trash2 className="w-3.5 h-3.5" />
              全部断开
            </button>
          </div>
        </div>

        <div className="segments mb-3 sm:max-w-sm">
          {['全部','直连','代理'].map(option =>
            <button key={option} onClick={() => setMethod(option)} aria-pressed={method === option}>
              {option === '全部' && showApps ? '全部连接' : option} {option === '全部' ? rows.length : rows.filter(r => r.route === option).length}
            </button>
          )}
        </div>
        <p className="text-xs leading-5 text-slate-400 mb-1">
          {showApps ? (traffic.appUsage ? '本次 VPN 累计 · 仅统计接管流量。筛选只影响活跃连接。' : '按应用显示当前活跃连接的流量。') : failed ? '离线归属库加载失败，显示内核信息。' : !lookup ? '正在加载离线归属库…' :
           '国家或地区按目标 IP 归属显示。网络公司可能是运营商或 CDN。'}
        </p>
        {!showApps ? <div className="text-xs divide-y divide-slate-800">
          {!filtered.length && <p className="text-slate-400 text-center py-6">{rows.length ? '暂无匹配连接' : '暂无活跃连接'}</p>}
          {filtered.map(renderConnection)}
        </div> : <div className="space-y-2.5 text-xs mt-3">
          {!groups.length && <p className="text-slate-400 text-center py-6">{q || method !== '全部' ? '暂无匹配应用' : '暂无应用流量'}</p>}
          {groups.map(group => {
            const { owner, key, rows: items } = group;
            const open = expanded.has(key);
            const label = policyLabel(settings, owner);
            return <section key={key} className="rounded-xl border border-slate-800 bg-surface-950/60">
              <div className="flex items-center gap-2 pl-3 pr-2.5 pt-1">
                <button className="flex flex-1 min-w-0 items-center gap-1.5 py-3 text-left"
                  aria-expanded={open} aria-label={owner.label + '的连接'} onClick={() => toggle(key)}>
                  <ChevronDown size={15} className={`shrink-0 transition-transform ${open ? 'text-cyan-300' : '-rotate-90 text-slate-400'}`}/>
                  <span className="text-sm text-white truncate font-semibold">{owner.label}</span>
                  <span className="text-slate-400 shrink-0">{items.length} 条</span>
                </button>
                {owner.packages?.length ?
                  <button className="inline-flex gap-1.5 items-center shrink-0 py-2.5 text-cyan-200"
                    aria-label={owner.label + '分流设置'} onClick={() => {
                      setApp(owner);
                      setChoice(appChoice(settings, owner.packages!));
                    }}>{label}<SlidersHorizontal size={13}/></button>
                  : <span className="text-slate-400">{owner.uid === -2 ? '本地请求' : '不可设置'}</span>}
              </div>
              <button className="w-full text-left px-3 pb-3 space-y-1.5" onClick={() => toggle(key)} aria-expanded={open}>
                <span className="flex flex-wrap gap-x-4 gap-y-1 tabular-nums">
                  <span className="text-cyan-200">↓ 下载 {formatBytes(group.download)}</span>
                  <span className="text-violet-200">↑ 上传 {formatBytes(group.upload)}</span>
                </span>
                <span className="flex items-center gap-3 text-slate-400">
                  {!items.length && '暂无活跃连接'}
                  {!!group.direct && <span className="text-emerald-300">直连 {group.direct}</span>}
                  {!!group.proxy && <span>代理 {group.proxy}</span>}
                  {items.length > group.direct + group.proxy && <span>其他 {items.length-group.direct-group.proxy}</span>}
                </span>
              </button>
              {open && <div className="px-3 divide-y divide-slate-800 border-t border-slate-800">
                {owner.packages?.length && <p className="py-2 break-all text-slate-400">{owner.packages.join(' · ')}</p>}
                {items.map(renderConnection)}
                {!items.length && <p className="py-3 text-slate-400">连接已结束，仅保留累计流量。</p>}
              </div>}
            </section>;
          })}
        </div>}
      </div>
      {app?.packages && <div className="fixed inset-0 z-[45] flex items-end sm:items-center justify-center bg-black/65"
        onClick={e => { if (e.target === e.currentTarget && !saving) setApp(null); }}
        onKeyDown={e => { if (e.key === 'Escape' && !saving) setApp(null); }}>
        <section role="dialog" aria-modal="true" aria-label="应用分流"
          className="bg-surface-900 border border-slate-700 rounded-t-3xl sm:rounded-3xl w-full max-w-md p-5 space-y-3 max-h-[90vh] overflow-y-auto"
          style={{paddingBottom:'calc(1.5rem + env(safe-area-inset-bottom))'}}>
          <header className="flex justify-between items-center gap-3">
            <h2 className="font-semibold break-all">{app.label} · 应用分流</h2>
            <button autoFocus aria-label="关闭" disabled={saving} onClick={() => setApp(null)}><X size={19}/></button>
          </header>
          <p className="text-xs text-slate-400 break-all">{app.packages.join(' · ')}</p>
          <div className="segments">
            {(['rule','proxy','direct'] as const).map((key, i) =>
              <button key={key} aria-pressed={choice === key} disabled={saving} onClick={() => setChoice(key)}>
                {['按规则','强制代理','强制直连'][i]}
              </button>)}
          </div>
          <p className="text-sm text-slate-200">{choice === 'proxy' ? '此应用的所有连接固定走主节点。' :
            choice === 'direct' ? '此应用绕过 VPN，后续连接将不再显示在流量页。可在设置中恢复。' :
            '此应用按域名和 IP 规则分流。'}</p>
          {app.packages.length > 1 && <p className="text-xs text-amber-300">以上应用共享 UID，将一起修改。</p>}
          {(settings.appRouting?.scope === 'include' || effectiveMode(settings) !== 'rule') &&
            <p className="text-xs text-amber-300">将切换至按应用分流，未指定的应用也会进入 VPN 并按规则转发。</p>}
          <p className="text-xs text-slate-400">保存到应用分流设置并重连，期间可能短暂直连。</p>
          <button className="btn primary w-full" disabled={saving || (choice === currentChoice && effectiveMode(settings) === 'rule')}
            onClick={async () => {
              if (await onSaveApp(changeAppPolicy(settings, app.packages!, choice))) setApp(null);
            }}>{saving ? '正在应用…' : '保存并重连'}</button>
        </section>
      </div>}
      {editor && <div className="fixed inset-0 z-[45] flex items-end sm:items-center justify-center bg-black/65"
        onClick={e => { if (e.target === e.currentTarget && !saving) setEditor(null); }}
        onKeyDown={e => { if (e.key === 'Escape' && !saving) setEditor(null); }}>
        <section role="dialog" aria-modal="true" aria-label="设置分流"
          className="w-full max-w-md bg-surface-900 border border-slate-700 rounded-t-3xl sm:rounded-3xl p-5 space-y-3 max-h-[90vh] overflow-y-auto"
          style={{ paddingBottom: 'calc(1.5rem + env(safe-area-inset-bottom))' }}>
          <header className="flex justify-between items-center">
            <h2 className="font-semibold">设置分流</h2>
            <button autoFocus disabled={saving} aria-label="关闭" className="px-2 text-slate-400" onClick={() => setEditor(null)}><X size={19}/></button>
          </header>
          <fieldset disabled={saving} className="space-y-3 min-w-0">
            {editor.choices.map(item => <label key={item.pattern}
              className={`flex items-center gap-3 border p-3 rounded-xl cursor-pointer ${sameRule(item,editor.key) ? 'bg-cyan-400/10 border-cyan-400/50' : 'border-slate-700'}`}>
              <input type="radio" name="match" className="accent-cyan-400" checked={sameRule(item,editor.key)}
                onChange={() => setEditor({ ...editor, key: item })}/>
              <span className="min-w-0"><span className="block text-xs text-slate-400">{item.type === 'DOMAIN' ? '精确域名' : '单个 IP'}</span>
                <span className="font-mono text-sm break-all">{item.pattern}</span></span>
            </label>)}
            <p className="text-xs leading-5 text-slate-400">
              {editor.key.type === 'DOMAIN' ? '匹配该域名的所有端口，不包含其他子域名。' :
                '仅匹配已知目标 IP 的连接。多个网站可能共用同一 IP。'}
              选择后自动保存到自定义规则首位，已有连接不变。
            </p>
            {settings.tunEnabled && settings.appRouting?.scope === 'mixed' && <p className="text-xs text-amber-300">
              此规则只影响设为「按规则」的应用，无法覆盖应用的强制代理或直连。
            </p>}
            {effectiveMode(settings) !== 'rule' && <p className="text-xs text-amber-300">
              当前模式会跳过规则。保存后需关闭强制代理并使用规则分流才生效。
            </p>}
            {currentRule && <p className="text-xs text-cyan-200">已保存 · {({PROXY:'代理', DIRECT:'直连', REJECT:'拒绝', AI:'AI 专用'})[currentRule.target]}</p>}
            <div className="grid grid-cols-2 gap-3">
              <button className="btn primary" onClick={() => save('PROXY')}>走代理</button>
              <button className="btn text-emerald-200 border-emerald-500/40" onClick={() => save('DIRECT')}>直连</button>
            </div>
            {currentRule && <button className="btn w-full" onClick={() => save(null)}>移除此规则，恢复自动分流</button>}
          </fieldset>
        </section>
      </div>}
    </div>
  );
};
