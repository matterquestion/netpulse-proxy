import type { ProxyNode, SubscriptionSource } from './types';
import { parseProxyInput, parseSubscriptionUserInfo } from './uriParser';

type Catalog = { subscriptions: SubscriptionSource[]; nodes: ProxyNode[] };
type Feed = { body: string; userInfoHeader?: string };
export type RefreshResult =
  | { ok: false; error: string }
  | { ok: true; updated: number; failed: number; count: number };

// One refresh transaction per client. Downloads can overlap, but merging and
// reloading once prevents lost updates and repeated VPN configuration changes.
export function createSubscriptionRefresh(
  current: () => Catalog,
  fetchFeed: (url: string) => Promise<Feed>,
  save: (next: Catalog, nodesChanged: boolean) => Promise<void>
) {
  let busy = false;
  return async (id?: string): Promise<RefreshResult> => {
    if (busy) return { ok: false, error: '正在更新订阅' };
    const { subscriptions, nodes } = current();
    const targets = subscriptions.filter(s => id === undefined || s.id === id);
    if (!targets.length) return { ok: false, error: '没有可更新的订阅' };
    busy = true;
    try {
      let cursor = 0;
      const feeds = new Map<string, Feed>();
      async function worker() {
        while (cursor < targets.length) {
          const sub = targets[cursor++];
          try {
            feeds.set(sub.id, await fetchFeed(sub.url));
          } catch {
            // Errors from HTTP clients may contain the private subscription URL.
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(3, targets.length) }, worker));
      if (current().subscriptions !== subscriptions || current().nodes !== nodes) {
        return { ok: false, error: '节点列表已变更，请重新更新订阅' };
      }

      let nextNodes = nodes;
      let count = 0;
      let updated = 0;
      const nextSubs = subscriptions.map(sub => {
        if (id !== undefined && sub.id !== id) return sub;
        const feed = feeds.get(sub.id);
        if (!feed) return { ...sub, lastError: '下载失败，已保留原节点' };
        // Reserve names from other feeds (including failures) and manual imports.
        const others = nextNodes.filter(n => n.sourceId !== sub.id);
        let parsed: ProxyNode[];
        try {
          parsed = parseProxyInput(feed.body, sub.id, sub.name, sub.sourceType, others.map(n => n.name));
        } catch {
          parsed = [];
        }
        if (!parsed.length) return { ...sub, lastError: '未解析到有效节点，已保留原节点' };
        const index = nextNodes.findIndex(n => n.sourceId === sub.id);
        others.splice(index < 0 ? others.length : index, 0, ...parsed);
        nextNodes = others;
        updated++;
        count += parsed.length;
        return { ...sub, ...parseSubscriptionUserInfo(feed.userInfoHeader),
          updatedAt: Date.now(), nodeCount: parsed.length, lastError: null };
      });
      await save({ subscriptions: nextSubs, nodes: nextNodes }, updated > 0);
      return { ok: true, updated, failed: targets.length - updated, count };
    } catch {
      return { ok: false, error: '订阅更新未能应用，请检查配置后重试' };
    } finally {
      busy = false;
    }
  };
}
