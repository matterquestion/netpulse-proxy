import { getNetPulseBridge } from '../platform/bridge';
import { AndroidRouting } from './AndroidRouting';
import { effectiveMode, setRoutingRule } from '../../shared/routing';
import React, { useState } from 'react';
import {
  Cpu,
  Download,
  FileCode2,
  FolderOpen,
  Plus,
  Save,
  Trash2
} from 'lucide-react';
import { AppSettings, AppStateSnapshot, CustomRuleItem } from '../../shared/types';

interface Props {
  state: AppStateSnapshot;
  onDownloadCore: () => Promise<void>;
  onImportCoreFile: () => Promise<void>;
  saving: boolean;
  onUpdateSettings: (partial: Partial<AppSettings>) => Promise<boolean>;
  onFetchGeneratedConfig: () => Promise<string>;
}

export const SettingsView: React.FC<Props> = ({
  state,
  onDownloadCore,
  onImportCoreFile,
  onUpdateSettings,
  saving,
  onFetchGeneratedConfig
}) => {
  const { core, settings } = state;

  const mobile = core.platform !== 'windows';
  const [vpnHint, setVpnHint] = useState('');
  const automatic = effectiveMode(settings) === 'rule' && settings.cnRoute !== 'PROXY' && settings.defaultRoute !== 'DIRECT';
  const [interval, setIntervalSec] = useState(String(settings.autoTestIntervalSec));
  const [error, setError] = useState('');
  const [mixedPort, setMixedPort] = useState(String(settings.mixedPort));
  const [apiPort, setApiPort] = useState(String(settings.apiPort));
  const [testUrl, setTestUrl] = useState(settings.testUrl);
  const [allowLan, setAllowLan] = useState(settings.allowLan);
  const [autoConnect, setAutoConnect] = useState(settings.autoConnectOnLaunch);

  const [ruleError, setRuleError] = useState('');
  const [rulePattern, setRulePattern] = useState('');
  const [ruleType, setRuleType] = useState<CustomRuleItem['type']>('DOMAIN-SUFFIX');
  const [ruleTarget, setRuleTarget] = useState<CustomRuleItem['target']>('PROXY');

  const [yamlPreview, setYamlPreview] = useState<string | null>(null);

  const handleSaveBasic = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (Number(mixedPort) === Number(apiPort) || [Number(mixedPort), Number(apiPort)].includes(1053)) {
      setError('两个端口不能相同，也不能占用 DNS 端口 1053');
      return;
    }
    if (!/^https?:\/\//i.test(testUrl.trim())) {
      setError('请输入 HTTP 或 HTTPS 测试地址');
      return;
    }
    await onUpdateSettings({
      autoTestIntervalSec: Number(interval),
      mixedPort: Math.max(1024, Math.min(65535, Number(mixedPort) || 7897)),
      apiPort: Math.max(1024, Math.min(65535, Number(apiPort) || 9097)),
      testUrl: testUrl.trim() || 'http://www.gstatic.com/generate_204',
      allowLan,
      autoConnectOnLaunch: autoConnect
    });
  };

  const handleAddRule = async (e: React.FormEvent) => {
    e.preventDefault();
    const pattern = rulePattern.trim().toLowerCase();
    const valid = ruleType === 'IP-CIDR'
      ? /^(?:\d{1,3}\.){3}\d{1,3}\/(?:[0-9]|[12]\d|3[0-2])$/.test(pattern) &&
        pattern.split('/')[0].split('.').every(n => Number(n) <= 255 && String(Number(n)) === n)
      : !!pattern && !/[\s,/:?#*]/.test(pattern);
    if (!valid) {
      e.currentTarget.querySelector('input')?.focus();
      setRuleError(ruleType === 'IP-CIDR' ? '请输入 IPv4 网段，例如 10.0.0.0/8' : '请填写域名或关键字，不要带协议、通配符或路径');
      return;
    }
    setRuleError('');
    const customRules = setRoutingRule(settings.customRules, { type: ruleType, pattern }, ruleTarget);
    if (await onUpdateSettings({ customRules })) setRulePattern('');
  };

  const handleDeleteRule = async (id: string) => {
    await onUpdateSettings({
      customRules: settings.customRules.filter((r) => r.id !== id)
    });
  };

  const handlePreviewConfig = async () => {
    const content = await onFetchGeneratedConfig();
    setYamlPreview(content);
  };

  return (
    <div className="space-y-4">
      {core.platform === 'android' && <>
        <AndroidRouting key={String(settings.tunEnabled)} settings={settings} running={core.running} saving={saving} onSave={onUpdateSettings}/>
        <section className="panel">
          <div className="option">
            <h2 className="text-base font-semibold">常驻使用</h2>
            <button className="btn text-cyan-200" onClick={async () => {
              try { await getNetPulseBridge().openVpnSettings!(); }
              catch { setVpnHint('请在手机系统设置中搜索 VPN。'); }
            }}>系统 VPN 设置</button>
          </div>
          <p className="text-xs text-slate-400 leading-5">先开启 TUN 并成功连接一次，再在系统里为 NetPulse 开启「始终开启的 VPN」。需要应用直连时，请保持「阻止不使用 VPN 的连接」关闭。</p>
          <label className="option cursor-pointer">
            <span>常驻省电</span>
            <input type="checkbox" className="h-5 w-5 accent-cyan-400" disabled={saving}
              checked={settings.powerSaving !== false}
              onChange={e => onUpdateSettings({ powerSaving: e.target.checked })}/>
          </label>
          <p className="text-xs text-slate-400 leading-5">开启后，节点测速只发一次请求，内核只记录警告和错误。排查分流问题时可关闭。切换网络时优先检查当前自动节点。</p>
          {vpnHint && <p className="text-xs text-amber-300">{vpnHint}</p>}
          {settings.tunEnabled && (automatic ?
            <p className="text-xs text-cyan-200">自动分流中 · 局域网和国内直连，其余走代理。应用与自定义规则优先。</p> :
            settings.appRouting?.scope === 'include' && settings.appRouting.forceProxy ?
              <p className="text-xs text-amber-300">当前选中应用全部走代理，切换至「按应用分流」可设置例外。</p> :
              <button className="btn w-full" disabled={saving}
                onClick={() => onUpdateSettings({ mode:'rule', cnRoute:'DIRECT', defaultRoute:'PROXY' })}>
                启用国内直连、其余代理
              </button>)}
        </section>
      </>}
      <fieldset disabled={saving} className="panel min-w-0">
        <h2 className="text-base font-semibold">规则分流</h2>
        {effectiveMode(settings) !== 'rule' && <p className="text-amber-300 text-xs">以下策略仅在规则分流模式下生效。强制代理会跳过这些规则。</p>}
        {(['cnRoute', 'defaultRoute'] as const).map(key => (
          <label className="option" key={key}>
            {key === 'cnRoute' ? '中国大陆网站和 IP' : '其余未匹配流量'}
            <select className="field" value={settings[key] ?? (key === 'cnRoute' ? 'DIRECT' : 'PROXY')}
              onChange={e => onUpdateSettings({ [key]: e.target.value })}>
              <option value="DIRECT">直连</option><option value="PROXY">主节点</option>
            </select>
          </label>
        ))}
        <p className="text-xs text-slate-400 leading-5">优先匹配自定义规则，再依次匹配局域网直连、AI 专用、国内和其余流量。在「节点」页可选择 AI 出口。</p>
      </fieldset>
      {mobile && <fieldset disabled={saving} className="panel min-w-0">
        <label className="option">直连及节点 DNS
          <select className="field" value={settings.directDns ?? 'auto'}
            onChange={e => onUpdateSettings({ directDns: e.target.value as AppSettings['directDns'] })}>
            <option value="auto">自动 · 双 DNS</option><option value="alidns">阿里 DNS</option><option value="dnspod">腾讯 DNSPod</option>
          </select>
        </label>
      </fieldset>}

      {!mobile && (
      <div className="card-glass rounded-2xl p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Cpu className="w-4 h-4 text-cyan-400" />
            <h3 className="text-sm font-semibold text-white">Mihomo (Clash.Meta) 代理内核</h3>
          </div>
          <span
            className={`px-2.5 py-0.5 rounded-full text-xs ${
              core.installed
                ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                : 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
            }`}
          >
            {core.installed ? `已安装 ${core.version || ''}` : '未安装'}
          </span>
        </div>

        <div className="text-xs text-slate-400 font-mono bg-surface-950/80 border border-slate-800 rounded-xl px-3 py-2 break-all">
          内核路径：{core.corePath}
        </div>

        {core.downloading && (
          <div className="space-y-1.5">
            <div className="text-xs text-cyan-300">{core.downloadMessage}</div>
            <div className="h-2 bg-slate-800 rounded-full overflow-hidden">
              <div
                className="h-full bg-cyan-400 transition-all"
                style={{ width: `${core.downloadProgress}%` }}
              />
            </div>
          </div>
        )}

        {core.platform === 'windows' && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              onClick={onDownloadCore}
              disabled={core.downloading}
              className="px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 disabled:opacity-40 text-slate-950 font-semibold text-xs inline-flex items-center gap-1.5 transition"
            >
              <Download className="w-3.5 h-3.5" />
              {core.installed ? '重新下载/更新官方内核' : '在线自动下载 Mihomo 内核'}
            </button>
            <button
              onClick={onImportCoreFile}
              className="px-4 py-2 rounded-xl bg-surface-800 hover:bg-surface-700 border border-slate-700 text-slate-200 text-xs inline-flex items-center gap-1.5 transition"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              手动导入本地 mihomo.exe
            </button>
          </div>
        )}
      </div>

      )}
      {/* Ports & Network Settings */}


      <fieldset disabled={saving} className="panel min-w-0">
        <h3 className="font-semibold">自定义规则 · {settings.customRules.length}</h3>
        <p className="text-xs text-slate-400">从上到下匹配。新规则排在最前，同类同名规则会被替换。</p>
        <form onSubmit={handleAddRule} className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
          <select
            value={ruleType}
            onChange={(e) => setRuleType(e.target.value as CustomRuleItem['type'])}
            className="sm:col-span-3 bg-surface-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-200 outline-none"
          >
            <option value="DOMAIN-SUFFIX">域名后缀 (DOMAIN-SUFFIX)</option>
            <option value="DOMAIN-KEYWORD">域名关键字 (DOMAIN-KEYWORD)</option>
            <option value="DOMAIN">精确域名 (DOMAIN)</option>
            <option value="IP-CIDR">IP 段 (IP-CIDR)</option>
          </select>
          <input
            value={rulePattern}
            onChange={(e) => setRulePattern(e.target.value)}
            placeholder="例如 example.com 或 1.1.1.0/24"
            className="sm:col-span-5 bg-surface-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-100 font-mono outline-none"
          />
          <select
            value={ruleTarget}
            onChange={(e) => setRuleTarget(e.target.value as CustomRuleItem['target'])}
            className="sm:col-span-2 bg-surface-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-200 outline-none"
          >
            <option value="PROXY">走主代理</option>
            <option value="DIRECT">强制直连</option>
            <option value="AI">走 AI 专用</option>
            <option value="REJECT">拦截拒绝</option>
          </select>
          <button
            type="submit"
            className="sm:col-span-2 px-3 py-2 rounded-xl bg-surface-800 hover:bg-surface-700 border border-slate-700 text-cyan-300 text-xs inline-flex items-center justify-center gap-1 transition"
          >
            <Plus className="w-3.5 h-3.5" />
            添加或更新
          </button>
        </form>

        {ruleError && <p className="text-xs text-rose-300">{ruleError}</p>}
        {settings.customRules.length > 0 && (
          <div className="space-y-1.5 pt-1">
            {settings.customRules.map((r) => (
              <div
                key={r.id}
                className="flex items-center justify-between bg-surface-950/80 border border-slate-800 rounded-xl px-3 py-2 text-xs"
              >
                <div className="font-mono text-slate-200 break-all">
                  <span className="text-slate-400">{r.type}</span>, {r.pattern} →{' '}
                </div>
                <select className="field shrink-0 mx-1 px-1" aria-label={'修改 ' + r.pattern} value={r.target}
                  onChange={e => onUpdateSettings({ customRules: settings.customRules.map(item =>
                    item.id === r.id ? { ...item, target: e.target.value as CustomRuleItem['target'] } : item) })}>
                  <option value="DIRECT">直连</option><option value="PROXY">主节点</option>
                  <option value="AI">AI</option><option value="REJECT">拒绝</option>
                </select>
                <button title="删除规则"
                  onClick={() => handleDeleteRule(r.id)}
                  className="text-slate-500 hover:text-rose-400"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </fieldset>
      <form onSubmit={handleSaveBasic} className="card-glass rounded-2xl p-5 space-y-4">
        <h3 className="text-sm font-semibold text-white">延迟测试与端口</h3>
        <label className="option">自动测试间隔（秒）
          <input className="field w-24" type="number" min="60" max="86400" required value={interval} onChange={e => setIntervalSec(e.target.value)}/>
        </label>
        {mobile && core.running && <p className="text-xs text-slate-400">断开 VPN 后可修改端口。</p>}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">混合代理端口 (HTTP / SOCKS5)</label>
            <input
              type="number" min="1024" max="65535" required disabled={mobile && core.running}
              value={mixedPort}
              onChange={(e) => setMixedPort(e.target.value)}
              className="w-full bg-surface-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-100 font-mono outline-none"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">内核控制 API 端口</label>
            <input
              type="number" min="1024" max="65535" required disabled={mobile && core.running}
              value={apiPort}
              onChange={(e) => setApiPort(e.target.value)}
              className="w-full bg-surface-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-100 font-mono outline-none"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">节点延迟测速 URL</label>
            <input
              type="url" required value={testUrl}
              onChange={(e) => setTestUrl(e.target.value)}
              className="w-full bg-surface-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-100 font-mono outline-none"
            />
          </div>
        </div>

        <div className="flex flex-wrap gap-6 text-xs text-slate-300">
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={allowLan}
              onChange={(e) => setAllowLan(e.target.checked)}
              className="rounded border-slate-700 bg-surface-950 accent-cyan-400"
            />
            允许局域网使用此代理（端口 {mixedPort}）
          </label>
          {!mobile && <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={autoConnect}
              onChange={(e) => setAutoConnect(e.target.checked)}
              className="rounded border-slate-700 bg-surface-950 accent-cyan-400"
            />
            打开软件时自动启动代理内核
          </label>}
        </div>

        {error && <p className="text-xs text-rose-300">{error}</p>}
        <div className="flex items-center gap-2">
          <button disabled={saving}
            type="submit"
            className="px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold text-xs inline-flex items-center gap-1.5 transition"
          >
            <Save className="w-3.5 h-3.5" />
            保存参数
          </button>
          <button
            type="button"
            onClick={handlePreviewConfig}
            className="px-4 py-2 rounded-xl bg-surface-800 hover:bg-surface-700 border border-slate-700 text-slate-200 text-xs inline-flex items-center gap-1.5 transition"
          >
            <FileCode2 className="w-3.5 h-3.5" />
            查看配置
          </button>
        </div>
      </form>

      {/* YAML Preview Modal/Box */}
      {yamlPreview !== null && (
        <div className="card-glass rounded-2xl p-5 space-y-2">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-semibold text-cyan-300">当前生成的 Mihomo config.yaml</h4>
            <button
              onClick={() => setYamlPreview(null)}
              className="text-xs text-slate-400 hover:text-white"
            >
              收起
            </button>
          </div>
          <pre className="bg-surface-950 border border-slate-800 rounded-xl p-3 text-[11px] font-mono text-slate-300 overflow-x-auto max-h-80">
            {yamlPreview}
          </pre>
        </div>
      )}
    </div>
  );
};
