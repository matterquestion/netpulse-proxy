import React from 'react';
import { RefreshCw } from 'lucide-react';
import { countryLabel } from '../../shared/connectionInfo';
import { countryCodeToFlag } from '../../shared/format';
import { effectiveMode } from '../../shared/routing';
import type { AppStateSnapshot } from '../../shared/types';

export function ExitCard({ state, probing, onRefresh }: {
  state: AppStateSnapshot; probing: boolean; onRefresh: () => void;
}) {
  if (state.core.platform !== 'android') return null;
  const direct = effectiveMode(state.settings) === 'direct';
  const result = state.proxyIp;
  const pending = state.checkingExit || probing;
  const ip = result?.ip && result.ip !== '--' && !result.error ? result.ip : '';
  const location = [countryLabel(result?.countryCode) || result?.country, result?.city, result?.isp, result?.asn].filter(Boolean).join(' · ');
  return <section className="card-glass rounded-2xl px-4 py-3">
    <div className="flex items-center justify-between gap-2">
      <div className="min-w-0">
        <h3 className="text-xs text-slate-400">{direct ? '直连出口 IP' : '主节点出口 IP'}</h3>
        {!state.core.running ? <p className="mt-1 text-sm text-slate-300">连接后自动检测</p> :
          ip ? <p className="text-base font-mono font-semibold break-all text-cyan-200">{ip}</p> :
          <p className="text-sm mt-1">{pending ? '正在查询…' : '检测失败，点击刷新重试'}</p>}
      </div>
      {state.core.running && <button className="btn shrink-0" disabled={pending} onClick={onRefresh}>
        <RefreshCw size={14} className={pending ? 'animate-spin' : ''}/>刷新
      </button>}
    </div>
    {state.core.running && ip && location && <p className="mt-1 text-xs text-slate-300 break-words">
      {countryCodeToFlag(result?.countryCode)} {location}
    </p>}
    {state.core.running && !direct && state.directIp?.ip && state.directIp.ip !== '--' &&
      <p className="mt-1 text-xs break-all text-slate-400">本机直连 · {state.directIp.ip}</p>}
  </section>;
}
