import type { AppSettings, AppRouting, CustomRuleItem, ProxyMode } from './types';

export const defaultRouting: AppRouting = { scope: 'all', packages: [], forceProxy: false };

export function effectiveMode(settings: AppSettings): ProxyMode {
  const apps = settings.appRouting;
  if (settings.tunEnabled && apps?.scope === 'mixed') return 'rule';
  return settings.tunEnabled && apps?.scope === 'include' && apps.forceProxy ? 'global' : settings.mode;
}

export function capturePolicy(settings: AppSettings) {
  const routing = settings.appRouting ?? defaultRouting;
  const scope = settings.tunEnabled ? routing.scope : 'all';
  const packages = scope === 'all' ? [] : [...new Set(routing.packages)].sort();
  if (scope === 'mixed') {
    const proxyPackages = [...new Set(routing.proxyPackages ?? [])].sort();
    if (proxyPackages.some(p => packages.includes(p))) throw Error('同一应用不能同时代理和直连');
    if (!packages.length && !proxyPackages.length) throw Error('请至少选择一个应用');
    const proxyPort = proxyPackages.length
      ? [17897, 17898, 17899].find(p => p !== settings.mixedPort && p !== settings.apiPort)!
      : 0;
    return { tunEnabled: true, scope, packages, proxyPackages, proxyPort };
  }
  if (scope !== 'all' && !packages.length) throw Error('请至少选择一个应用');
  return { tunEnabled: settings.tunEnabled, scope, packages };
}

export function scopeLabel(settings: AppSettings) {
  if (!settings.tunEnabled) return '仅本地代理';
  const routing = settings.appRouting ?? defaultRouting;
  if (routing.scope === 'all') return '全部应用';
  const n = routing.packages.length;
  if (routing.scope === 'mixed') return '代理 ' + (routing.proxyPackages?.length ?? 0) + ' · 直连 ' + n;
  if (routing.scope === 'exclude') return '绕过 ' + n + ' 个应用';
  return '仅 ' + n + ' 个应用' + (routing.forceProxy ? ' · 强制代理' : '');
}

// Probe the main selector even if the user's ordinary rules send the IP site direct.
export function exitPort(settings: AppSettings) {
  if (effectiveMode(settings) !== 'rule') return settings.mixedPort;
  return [17901, 17902, 17903].find(port => ![settings.mixedPort, settings.apiPort].includes(port))!;
}

export type AppChoice = 'proxy' | 'direct' | 'rule';

export function appChoice(settings: AppSettings, packages: string[]): AppChoice {
  const r = settings.appRouting ?? defaultRouting;
  if (r.scope === 'mixed' && packages.some(p => r.proxyPackages?.includes(p))) return 'proxy';
  if ((r.scope === 'exclude' || r.scope === 'mixed') && packages.some(p => r.packages.includes(p))) return 'direct';
  if (r.scope === 'include' && r.forceProxy && packages.some(p => r.packages.includes(p))) return 'proxy';
  return 'rule';
}

export function changeAppPolicy(settings: AppSettings, packages: string[], choice: AppChoice): Partial<AppSettings> {
  if (!packages.length) throw Error('未识别应用');
  const r = settings.appRouting ?? defaultRouting;
  const direct = new Set(r.scope === 'mixed' || r.scope === 'exclude' ? r.packages : []);
  const proxy = new Set(r.scope === 'mixed' ? r.proxyPackages : r.scope === 'include' && r.forceProxy ? r.packages : []);
  for (const name of packages) {
    direct.delete(name);
    proxy.delete(name);
    if (choice === 'proxy') proxy.add(name);
    if (choice === 'direct') direct.add(name);
  }
  if (!direct.size && !proxy.size) return { appRouting: defaultRouting, mode: 'rule' };
  return { appRouting: { scope: 'mixed', packages: [...direct], proxyPackages: [...proxy], forceProxy: false } };
}

export type RuleKey = Pick<CustomRuleItem, 'pattern' | 'type'>;

export function sameRule(a: RuleKey, b: RuleKey) {
  return a.type === b.type && a.pattern.trim().toLowerCase() === b.pattern.trim().toLowerCase();
}

export function setRoutingRule(rules: CustomRuleItem[], key: RuleKey, target: CustomRuleItem['target'] | null) {
  const existing = rules.find(r => sameRule(r, key));
  const remaining = rules.filter(r => !sameRule(r, key));
  if (!target) return remaining;
  return [{ ...key, target, id: existing?.id ?? 'rule_' + Date.now() }, ...remaining];
}
