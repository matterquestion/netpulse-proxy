import type { ActiveConnection, AppSettings, AppUsage, ConnectionOwner } from './types';
import { appChoice, effectiveMode } from './routing';

export interface AppGroup<T> {
  key: string;
  owner: ConnectionOwner;
  upload: number;
  download: number;
  rows: T[];
  direct: number;
  proxy: number;
}

export function policyLabel(settings: AppSettings, owner: ConnectionOwner) {
  const mode = effectiveMode(settings);
  const choice = appChoice(settings, owner.packages ?? []);
  if (choice === 'direct') return '强制直连';
  if (choice === 'proxy') return '强制代理';
  if (mode === 'global') return '全局代理';
  if (mode === 'direct') return '全局直连';
  return owner.packages?.length ? '按规则' : '来源未知';
}

// The device reports cumulative payload bytes, including already closed sessions.
// A filtered view only narrows connection details. Never sum repeated snapshots.
export function groupAppTraffic<T extends ActiveConnection & {route: string}>(
  rows: T[], usage: AppUsage[] | undefined, search: string, method: string
): AppGroup<T>[] {
  const groups = new Map<string, AppGroup<T>>();
  function get(owner: ConnectionOwner) {
    const key = String(owner.uid);
    let item = groups.get(key);
    if (!item) {
      item = { key, owner, upload:0, download:0, rows:[], direct:0, proxy:0 };
      groups.set(key, item);
    }
    return item;
  }
  for (const total of usage ?? []) {
    const group = get(total.owner);
    group.upload = total.upload;
    group.download = total.download;
  }
  for (const row of rows) {
    const local = !row.owner && /^https?$/i.test(row.inbound || '');
    const group = get(row.owner ?? (local ? {uid:-2, label:'本地代理请求'} : {uid:-1, label:'未识别应用'}));
    if (!usage || local) {
      group.upload += row.upload;
      group.download += row.download;
    }
    group.rows.push(row);
    if (row.route === '直连') group.direct++;
    if (row.route === '代理') group.proxy++;
  }
  return [...groups.values()].filter(group => group.rows.length ||
    (method === '全部' && [group.owner.label, ...group.owner.packages ?? []].join(' ').toLowerCase().includes(search)))
    .sort((a,b) => Number(!a.rows.length) - Number(!b.rows.length) ||
      a.owner.label.localeCompare(b.owner.label,'zh-CN') || a.owner.uid - b.owner.uid);
}
