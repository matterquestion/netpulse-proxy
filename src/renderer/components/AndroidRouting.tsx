import React, { useEffect, useState } from 'react';
import { Check, Shield } from 'lucide-react';
import type { AndroidApp, AppSettings, AppRouting } from '../../shared/types';
import { defaultRouting, scopeLabel } from '../../shared/routing';
import { getNetPulseBridge } from '../platform/bridge';

interface Props {
  settings: AppSettings;
  running: boolean;
  saving: boolean;
  onSave: (patch: Partial<AppSettings>) => Promise<boolean>;
}

export function AndroidRouting({ settings, running, saving, onSave }: Props) {
  const [tun, setTun] = useState(settings.tunEnabled);
  const [draft, setDraft] = useState<AppRouting>(settings.appRouting ?? defaultRouting);
  const [apps, setApps] = useState<AndroidApp[]>();
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [onlySelected, setOnlySelected] = useState(false);
  const choose = tun && draft.scope !== 'all';
  const mixed = draft.scope === 'mixed';
  const proxies = new Set(mixed ? draft.proxyPackages : []);
  const direct = new Set(draft.packages);
  const selected = new Set([...direct, ...proxies]);
  const shared = new Map<number, string[]>();
  for (const app of apps || []) {
    if (app.uid !== undefined) shared.set(app.uid, [...(shared.get(app.uid) || []), app.packageName]);
  }
  const oldAndroid = mixed && apps?.[0]?.supportsUidRouting === false;

  function setPolicy(pkg: string, uid: number | undefined, choice: 'rule' | 'proxy' | 'direct') {
    const names = uid === undefined ? [pkg] : shared.get(uid) || [pkg];
    for (const name of names) {
      direct.delete(name);
      proxies.delete(name);
      if (choice === 'direct') direct.add(name);
      if (choice === 'proxy') proxies.add(name);
    }
    setDraft({ ...draft, packages: [...direct], proxyPackages: [...proxies] });
  }
  const forced = choose && draft.scope === 'include' && draft.forceProxy;
  const changed = tun !== settings.tunEnabled || JSON.stringify(draft) !== JSON.stringify(settings.appRouting ?? defaultRouting);

  useEffect(() => {
    if (!choose || apps) return;
    let active = true;
    const load = getNetPulseBridge().listAndroidApps;
    if (!load) return;
    load().then(items => {
      if (active) setApps(items.sort((a, b) => a.label.localeCompare(b.label, 'zh-CN')));
    }).catch(() => { if (active) setError('无法读取应用列表，切换范围后可重试'); });
    return () => { active = false; };
  }, [choose, apps]);

  const installed = new Set(apps?.map(a => a.packageName));
  const missing = apps ? [...selected].filter(name => !installed.has(name)) : [];
  const shown = [...missing.map((packageName): AndroidApp => ({ label: mixed ? '已卸载，请改为按规则' : '不可用，请取消选择', packageName })), ...(apps || [])]
    .filter(a => (!onlySelected || selected.has(a.packageName)) &&
      (a.label + ' ' + a.packageName).toLowerCase().includes(query.toLowerCase().trim()));
  const resetToRules = mixed && tun && selected.size === 0 && settings.appRouting?.scope === 'mixed';
  const invalid = choose && (!apps || (!selected.size && !resetToRules) || !!missing.length || (oldAndroid && !!proxies.size));

  function selectScope(scope: AppRouting['scope']) {
    if (scope === draft.scope) return;
    setQuery('');
    setOnlySelected(false);
    setError('');
    if (scope === settings.appRouting?.scope) {
      setDraft(settings.appRouting);
    } else if (scope === 'mixed') {
      setDraft({ scope, forceProxy: false, packages: draft.scope === 'exclude' ? draft.packages : [],
        proxyPackages: draft.scope === 'include' && draft.forceProxy ? draft.packages : [] });
    } else {
      setDraft({ scope, packages: [], forceProxy: scope === 'include' });
    }
  }

  return <fieldset className="panel min-w-0" disabled={saving}>
    <label className="option">
      <span className="font-semibold flex gap-2 items-center"><Shield size={17} className="text-cyan-300"/>虚拟网卡 TUN</span>
      <input className="sr-only peer" role="switch" type="checkbox" checked={tun} onChange={e => setTun(e.target.checked)}/>
      <span className="rounded-full w-11 p-1 bg-slate-700 peer-checked:bg-cyan-400 peer-focus-visible:ring-2">
        <span className={`block bg-white rounded-full size-4 transition-transform ${tun ? 'translate-x-5' : ''}`}/>
      </span>
    </label>
    {tun ? <>
      <div className="segments">
        {(['all','mixed','include','exclude'] as const).map((scope, i) =>
          <button key={scope} className={scope === 'mixed' ? '!flex-[1.3]' : ''} aria-pressed={scope === draft.scope} onClick={() => selectScope(scope)}>
            {['全部','按应用分流','仅选中','排除选中'][i]}
          </button>)}
      </div>
      {draft.scope === 'include' && <label className="option">
        选中应用强制代理
        <input type="checkbox" className="size-5 accent-cyan-400" checked={draft.forceProxy}
          onChange={e => setDraft({ ...draft, forceProxy: e.target.checked })}/>
      </label>}
      <p className="text-xs leading-5 text-slate-400">
        {mixed ? '代理应用固定走主节点，直连应用绕过 VPN。其余应用按域名和 IP 规则分流。' :
          draft.scope === 'all' ? '所有应用进入 VPN，按概览中的模式转发。' :
          draft.scope === 'exclude' ? '选中应用绕过 VPN，其余应用按概览中的模式转发。' :
          forced ? 'VPN 连接期间，选中应用全部走主节点，忽略域名和 IP 规则。其他应用使用系统网络。' :
          '仅选中应用进入 VPN，按概览中的模式转发。其他应用使用系统网络。'}
      </p>
      {choose && <>
        <div className="flex items-center gap-2">
          <input type="search" className="field flex-1 w-0" placeholder="搜索应用或包名" value={query} onChange={e => setQuery(e.target.value)}/>
          <button className="btn" aria-pressed={onlySelected} onClick={() => setOnlySelected(!onlySelected)}>
            {onlySelected ? '显示全部' : '已选 ' + selected.size}
          </button>
        </div>
        {mixed && <div className="flex gap-3 items-center text-xs">
          <span className="text-cyan-300">强制代理 {proxies.size}</span>
          <span className="text-emerald-300">强制直连 {direct.size}</span>
          <span className="text-slate-400">其余按规则</span>
        </div>}
        <div className="max-h-72 overflow-y-auto overscroll-contain rounded-xl border border-slate-800 bg-surface-950 divide-y divide-slate-800">
          {!shown.length && <p className="p-4 text-xs text-slate-400">{error || (!apps ? '正在读取应用…' : '暂无匹配应用')}</p>}
          {shown.map(app => {
            const pkg = app.packageName;
            const policy = proxies.has(pkg) ? 'proxy' : direct.has(pkg) ? 'direct' : 'rule';
            const groupSize = app.uid === undefined ? 1 : shared.get(app.uid)?.length || 1;
            return mixed ? <div key={pkg} className="p-2.5 space-y-1.5">
              <div className="flex min-w-0 gap-2 items-baseline">
                <span className="max-w-[60%] truncate font-medium">{app.label}</span>
                <span className="flex-1 truncate text-xs text-slate-400" title={pkg}>{pkg}</span>
              </div>
              {groupSize > 1 && <p className="text-xs text-amber-300">与其他 {groupSize-1} 个应用共享 UID，将同步修改</p>}
              <div role="group" aria-label={app.label} className="flex rounded-xl gap-1 bg-slate-800/60 p-1">
                {(['rule','proxy','direct'] as const).map((choice, i) => <button key={choice}
                  disabled={choice !== 'rule' && (missing.includes(pkg) || (choice === 'proxy' && oldAndroid))}
                  aria-pressed={policy === choice} onClick={() => setPolicy(pkg, app.uid, choice)}
                  className={`flex-1 rounded-lg min-h-10 text-xs font-medium disabled:opacity-40 ${policy !== choice ? 'text-slate-400' :
                    ['bg-slate-600 text-white','bg-cyan-300/20 text-cyan-200','bg-emerald-300/20 text-emerald-200'][i]}`}>
                  {['按规则','强制代理','强制直连'][i]}
                </button>)}
              </div>
            </div> : <label key={app.packageName} className="flex items-center gap-3 p-3 cursor-pointer">
            <input type="checkbox" className="size-4 shrink-0 accent-cyan-400" checked={selected.has(app.packageName)}
              onChange={e => {
                if (e.target.checked) selected.add(app.packageName);
                else selected.delete(app.packageName);
                setDraft({ ...draft, packages: [...selected] });
              }}/>
            <span className="min-w-0">
              <span className="block truncate">{app.label}</span>
              <span className="block text-xs break-all text-slate-400">{app.packageName}</span>
            </span>
          </label>;
          })}
        </div>
        <p className="text-xs leading-5 text-slate-400">{missing.length ? '请先移除不可用应用' :
          oldAndroid ? '强制代理需要 Android 10 或更高版本。' :
          mixed ? '强制直连不计入流量页。启用强制代理后，无法识别来源的连接也走主节点。' :
          '可选择有启动图标的应用。绕过 VPN 的连接不会出现在流量页。'}</p>
      </>}
    </> : <p className="text-xs leading-5 text-slate-400">
      仅启动 HTTP / SOCKS5 代理端口。应用需手动设置 127.0.0.1:{settings.mixedPort}，系统流量不自动接管。
    </p>}
    {changed ? <>
      {running && <p className="text-xs text-amber-300">应用后将重新连接，期间可能短暂直连。</p>}
      <div className="flex gap-2">
        <button className="btn" onClick={() => {
          setTun(settings.tunEnabled);
          setDraft(settings.appRouting ?? defaultRouting);
          setQuery('');
          setOnlySelected(false);
        }}>取消</button>
        <button className="btn primary flex-1" disabled={!!invalid}
          onClick={async () => {
            if (!resetToRules) return onSave({ tunEnabled: tun, appRouting: draft });
            if (await onSave({ tunEnabled: true, appRouting: defaultRouting, mode: 'rule' })) setDraft(defaultRouting);
          }}>
          {saving ? '正在应用…' : resetToRules ? '恢复全部按规则' : choose && !selected.size ? '请先选择应用' : running ? '保存并重连' : '保存设置'}
        </button>
      </div>
    </> : <p className="text-xs text-cyan-300 flex gap-1 items-center"><Check size={14}/>{running ? '当前' : '下次连接'} · {scopeLabel(settings)}</p>}
  </fieldset>;
}
