import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import yaml from 'js-yaml';
import { PROXY_GROUPS as groups } from '../types';
import { parseMobileLog } from '../mobileLog';
import { detectNodeRegion } from '../region';
import { appChoice, changeAppPolicy, setRoutingRule, effectiveMode } from '../routing';
import { mapConnection, trafficRuleKeys } from '../connectionInfo';

const native = vi.hoisted(() => ({
  fetchUrl: vi.fn(async (_: { url: string }) => ({statusCode:200, body:'', userInfoHeader:''})),
  rememberSelection: vi.fn(async () => {}),
  connectionOwners: vi.fn(async () => ({})),
  getVpnStatus: vi.fn(async () => ({ running: false })),
  probeExitIp: vi.fn(async () => ({ ip: '203.0.113.1' })),
  getCoreLogs: vi.fn(async () => ({ lines: [] as string[] })),
  startVpn: vi.fn(async () => ({ ok: true })),
  stopVpn: vi.fn(async () => ({ ok: true })),
  reloadConfig: vi.fn(async () => ({ ok: true })),
  mihomoApi: vi.fn(async () => ({ statusCode: 204, body: '' })),
  tcpPing: vi.fn(async () => ({ delayMs: 12 }))
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android' },
  registerPlugin: () => native
}));

const load = async () => (await import('../../renderer/platform/bridge')).getNetPulseBridge();
const names = ['JP 1', 'US 2'];
async function prepare() {
  const bridge = await load();
  await bridge.importRawNodes({
    name: 'Example', sourceType: 'vps',
    content: names.map((n, i) => 'trojan://test@node' + i + '.example:443#' + encodeURIComponent(n)).join('\n')
  });
  return bridge;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  vi.clearAllMocks();
  native.fetchUrl.mockReset();
  native.getVpnStatus.mockResolvedValue({ running: false });
  let saved = '';
  vi.stubGlobal('localStorage', {
    getItem: () => saved,
    setItem: (_key: string, value: string) => { saved = value; }
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('Android bridge', () => {
  const response = (host: string, name: string) => ({
    statusCode: 200, body: 'trojan://test@' + host + ':443#' + name, userInfoHeader:'upload=20; total=500'
  });
  async function withFeeds() {
    const api = await prepare();
    for (const name of ['a', 'b', 'c']) {
      await vi.advanceTimersByTimeAsync(5);
      native.fetchUrl.mockResolvedValueOnce(response(name + '.example', name));
      expect((await api.addSubscriptionUrl({name, sourceType:'subscription', url:'https://' + name + '.example/feed'})).ok).toBe(true);
    }
    native.fetchUrl.mockClear();
    native.getVpnStatus.mockResolvedValue({running:true});
    await api.startCore();
    return api;
  }

  it('merges all successful subscriptions once and preserves manual imports and failed feeds', async () => {
    const api = await withFeeds();
    const before = await api.getSnapshot();
    native.fetchUrl.mockResolvedValueOnce(response('new.example','b'))
      .mockRejectedValueOnce(Error('private link')).mockResolvedValueOnce(response('next.example','c'));
    expect(await api.refreshSubscription()).toEqual({ok:true, updated:2, failed:1, count:2});
    expect(native.fetchUrl).toHaveBeenCalledTimes(3);
    expect(native.reloadConfig).toHaveBeenCalledTimes(1);
    expect(native.startVpn).toHaveBeenCalledTimes(1);
    const after = await api.getSnapshot();
    expect(after.nodes.map(n=>n.server)).toEqual(['node0.example','node1.example','new.example','b.example','next.example']);
    expect(new Set(after.nodes.map(n=>n.name)).size).toBe(5);
    expect(after.nodes[3]).toEqual(before.nodes[3]);
    expect(after.subscriptions[1].lastError).toContain('保留');
    expect(JSON.stringify(after.subscriptions)).not.toContain('private link');
    const id = after.subscriptions[1].id;
    native.fetchUrl.mockResolvedValueOnce(response('fixed.example','b'));
    expect(await api.refreshSubscription(id)).toMatchObject({updated:1,failed:0});
    expect((await api.getSnapshot()).subscriptions[1].lastError).toBeNull();
    expect(native.fetchUrl).toHaveBeenCalledTimes(4);
  });

  it('never replaces nodes with a failed or empty response and blocks concurrent refreshes', async () => {
    const api = await withFeeds();
    const before = await api.getSnapshot();
    native.fetchUrl.mockResolvedValueOnce({...response('fake.example','x'),statusCode:403})
      .mockResolvedValueOnce({...response('fake.example','y'),body:''}).mockRejectedValueOnce(Error('timeout'));
    const all = api.refreshSubscription();
    expect((await api.refreshSubscription()).ok).toBe(false);
    expect(await all).toMatchObject({updated:0,failed:3});
    expect((await api.getSnapshot()).nodes).toEqual(before.nodes);
    expect(native.reloadConfig).not.toHaveBeenCalled();
  });

  it('retains prior subscriptions when the running core rejects the batch', async () => {
    const api = await withFeeds();
    const before = await api.getSnapshot();
    native.fetchUrl.mockResolvedValue(response('new.example','test'));
    native.reloadConfig.mockResolvedValueOnce({ok:false});
    expect((await api.refreshSubscription()).ok).toBe(false);
    expect((await api.getSnapshot()).nodes).toEqual(before.nodes);
    expect((await api.getSnapshot()).subscriptions).toEqual(before.subscriptions);
  });

  it('does not infer the US from JMS identifiers, host names or IP prefixes', () => {
    for (const server of ['203.0.113.10', '198.51.100.20', 'c5s2.jamjams.net'])
      expect(detectNodeRegion('JMS-111@c5s2.portablesub.net', server).id).toBe('other');
  });

  it('looks up the actual SOCKS socket and keeps two apps visiting the same host separate', async () => {
    const api = await prepare();
    native.getVpnStatus.mockResolvedValue({running:true});
    await api.startCore();
    const start = '2026-12-29T11:30:24.7858578+08:00';
    const connections = ['tcp','udp','other','probe'].map((network,i)=>({
      id:String(i), start, metadata:{type:'Socks5', network, sourceIP:'127.0.0.1',
        sourcePort:'45678', inboundPort:'7897', host:'shared.example', inboundName:i===3?'exit-probe':'DEFAULT-MIXED'}
    }));
    const a = {uid:10087,label:'Browser',packages:['org.browser']};
    const b = {uid:10341,label:'Player',packages:['org.player']};
    native.mihomoApi.mockResolvedValueOnce({statusCode:200,body:JSON.stringify({connections})});
    native.connectionOwners.mockResolvedValueOnce({owners:{'0':a,'1':b},usage:[{owner:a,upload:500,download:800}]});
    const observed = vi.fn();
    api.onConnectionsUpdate(observed);
    await vi.advanceTimersByTimeAsync(2100);
    expect(native.connectionOwners).toHaveBeenCalledWith({flows:[6,17].map((proto,i)=>({
      id:String(i), proto, port:45678, listener:7897, start:Date.parse(start)
    }))});
    expect(observed.mock.calls.at(-1)?.[0].map((c:any)=>c.owner)).toEqual([a,b,undefined]);
    expect((await api.getSnapshot()).traffic.appUsage?.[0].download).toBe(800);
  });

  it('stops UI timers in the background, resumes totals and reads owners only on the traffic tab', async () => {
    const api = await prepare();
    native.getVpnStatus.mockResolvedValue({ running: true });
    api.setVisibleTab!('dashboard');
    await api.startCore();
    const traffic = vi.fn();
    api.onTrafficUpdate(traffic);
    const report = (downloadTotal: number) => ({
      statusCode: 200, body: JSON.stringify({ downloadTotal, connections: [] })
    });
    native.mihomoApi.mockResolvedValueOnce(report(100));
    await vi.advanceTimersByTimeAsync(2100);
    expect(traffic.mock.calls.at(-1)?.[0].totalDownloadBytes).toBe(100);
    expect(native.connectionOwners).not.toHaveBeenCalled();
    api.setVisibleTab!(null);
    vi.clearAllMocks();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(600000);
    for (const spy of [native.mihomoApi, native.getVpnStatus, native.getCoreLogs, native.probeExitIp])
      expect(spy).not.toHaveBeenCalled();
    native.mihomoApi.mockResolvedValueOnce(report(450));
    api.setVisibleTab!('traffic');
    await vi.advanceTimersByTimeAsync(1);
    expect(native.connectionOwners).toHaveBeenCalledTimes(1);
    expect(traffic.mock.calls.at(-1)?.[0]).toMatchObject({totalDownloadBytes:450, downSpeedBps:0});
    expect(native.getCoreLogs).not.toHaveBeenCalled();
    native.mihomoApi.mockClear();
    api.setVisibleTab!('settings');
    await vi.advanceTimersByTimeAsync(8100);
    expect(native.mihomoApi).not.toHaveBeenCalled();
    api.setVisibleTab!('logs');
    await vi.advanceTimersByTimeAsync(1);
    expect(native.getCoreLogs).toHaveBeenCalledTimes(1);
  });

  it('defers pending exit lookups until the dashboard returns', async () => {
    const api = await prepare();
    native.getVpnStatus.mockResolvedValue({ running:true });
    await api.startCore();
    api.setVisibleTab!(null);
    await vi.advanceTimersByTimeAsync(10000);
    expect(native.probeExitIp).not.toHaveBeenCalled();
    api.setVisibleTab!('dashboard');
    await vi.advanceTimersByTimeAsync(500);
    expect(native.probeExitIp).toHaveBeenCalledTimes(1);
  });

  it('refreshes the exit once if the uplink changed during sleep before the first UI sample', async () => {
    const api = await prepare();
    api.setVisibleTab!('dashboard');
    await api.startCore();
    await vi.advanceTimersByTimeAsync(600);
    api.setVisibleTab!(null);
    const afterHandover = {running:true, networkRevision:3};
    native.getVpnStatus.mockResolvedValue(afterHandover);
    await vi.advanceTimersByTimeAsync(60000);
    expect(native.probeExitIp).toHaveBeenCalledTimes(1);
    api.setVisibleTab!('dashboard');
    await vi.advanceTimersByTimeAsync(5000);
    expect(native.probeExitIp).toHaveBeenCalledTimes(2);
  });

  it('limits health checks and log volume while preserving detailed diagnostics on demand', async () => {
    const api = await prepare();
    const config = async () => yaml.load(await api.getGeneratedConfig()) as any;
    const eco = await config();
    expect(eco).toMatchObject({'unified-delay': false, 'log-level':'warning', dns:{'cache-algorithm':'arc'}});
    for (const group of eco['proxy-groups']) {
      if (group.type !== 'select') expect(group).toMatchObject({lazy:true, timeout:3500, interval:600});
    }
    await api.updateSettings({powerSaving: false});
    expect(await config()).toMatchObject({'unified-delay':true, 'log-level':'info'});
  });

  it('moves an app between modes without disturbing other app assignments', async () => {
    const api = await prepare();
    const original = await api.updateSettings({appRouting:{scope:'exclude',packages:['org.existing'],forceProxy:false}});
    const packages = ['org.browser','org.shared'];
    const forced = await api.updateSettings(changeAppPolicy(original, packages, 'proxy'));
    expect(appChoice(forced, packages)).toBe('proxy');
    expect(forced.appRouting?.packages).toEqual(['org.existing']);
    const direct = await api.updateSettings(changeAppPolicy(forced, packages, 'direct'));
    expect(direct.appRouting?.proxyPackages).toEqual([]);
    expect(appChoice(direct, packages)).toBe('direct');
    const reset = await api.updateSettings(changeAppPolicy(direct, packages, 'rule'));
    expect(reset.appRouting?.packages).toEqual(['org.existing']);
    expect(changeAppPolicy(reset, ['org.existing'], 'rule')).toMatchObject({mode:'rule',appRouting:{scope:'all'}});
  });

  it('routes known sites first and allows unmatched domains to match local or domestic IPs', async () => {
    const api = await prepare();
    const { rules } = yaml.load(await api.getGeneratedConfig()) as any;
    expect(rules).toContain('DOMAIN-SUFFIX,lan,DIRECT');
    expect(rules).toContain('GEOSITE,cn,DIRECT');
    expect(rules).toContain('GEOSITE,geolocation-!cn,' + groups.MAIN);
    expect(rules).toContain('GEOIP,CN,DIRECT');
    expect(rules.indexOf('DOMAIN-SUFFIX,openai.com,' + groups.AI)).toBeLessThan(rules.indexOf('GEOSITE,cn,DIRECT'));
    expect(rules.indexOf('GEOSITE,cn,DIRECT')).toBeLessThan(rules.indexOf('GEOIP,CN,DIRECT'));
    expect(rules.at(-1)).toBe('MATCH,' + groups.MAIN);
  });

  it('saves the tapped domain or a single IP at the top and supports removing the override', async () => {
    const api = await prepare();
    const [host, ip] = trafficRuleKeys({host: 'WWW.Example.com.', dstIp: '203.0.113.7'});
    const [ipv6] = trafficRuleKeys({host: '2001:db8::2', dstIp: ''});
    let rules = setRoutingRule([], ip, 'DIRECT');
    rules = setRoutingRule(rules, host, 'DIRECT');
    rules = setRoutingRule(rules, ipv6, 'PROXY');
    rules = setRoutingRule(rules, host, 'PROXY');
    expect(rules.length).toBe(3);
    await api.startCore();
    await api.updateSettings({customRules: rules});
    expect(native.reloadConfig).toHaveBeenCalledOnce();
    expect(native.startVpn).toHaveBeenCalledOnce();
    vi.resetModules();
    const restored = await load();
    const config = yaml.load(await restored.getGeneratedConfig()) as any;
    expect(config.rules.slice(0,3)).toEqual([
      'DOMAIN,www.example.com,' + groups.MAIN,
      'IP-CIDR6,2001:db8::2/128,' + groups.MAIN + ',no-resolve',
      'IP-CIDR,203.0.113.7/32,DIRECT,no-resolve'
    ]);
    expect(setRoutingRule(rules, host, null)).toHaveLength(2);
    expect(trafficRuleKeys({host:'bad,REJECT',dstIp:'198.18.0.1'})).toEqual([]);
    expect(trafficRuleKeys({host:'999.5.5.5',dstIp:''})).toEqual([]);
  });

  it('re-establishes only for capture changes and restricts global mode to the chosen apps', async () => {
    const api = await prepare();
    await api.startCore();
    const packages = ['com.example.client'];
    const settings = await api.updateSettings({appRouting: {scope:'include', forceProxy:true, packages}});
    expect(settings.mode).toBe('rule');
    expect(effectiveMode(settings)).toBe('global');
    expect(native.startVpn).toHaveBeenLastCalledWith(expect.objectContaining({scope:'include', tunEnabled:true, packages}));
    const config = yaml.load(await api.getGeneratedConfig()) as any;
    expect(config.mode).toBe('global');
    expect(config['proxy-groups'].find((g:any) => g.name === 'GLOBAL').proxies).toEqual([groups.MAIN]);
    expect(config['proxy-groups'].find((g:any) => g.name === groups.MAIN).proxies).not.toContain('DIRECT');
    await api.updateSettings({appRouting: {scope:'exclude', forceProxy:false, packages}});
    expect(native.startVpn).toHaveBeenLastCalledWith(expect.objectContaining({scope:'exclude', tunEnabled:true, packages}));
    expect((yaml.load(await api.getGeneratedConfig()) as any).mode).toBe('rule');
    await api.updateSettings({tunEnabled:false});
    expect(native.startVpn).toHaveBeenLastCalledWith(expect.objectContaining({tunEnabled:false, packages:[]}));
    expect(native.reloadConfig).not.toHaveBeenCalled();
  });

  it('splits proxy, bypass and ordinary flows with independent listeners and a single reconnect', async () => {
    const api = await prepare();
    await api.updateSettings({ mode: 'direct', mixedPort: 17897, apiPort: 17898,
      customRules: [{ id:'test', type:'DOMAIN', pattern:'news.example', target:'DIRECT' }] });
    await api.startCore();
    const routing = {scope:'mixed' as const, forceProxy:false, packages:['org.direct'], proxyPackages:['org.proxy']};
    await api.updateSettings({appRouting: routing});
    expect(native.startVpn).toHaveBeenCalledTimes(2);
    expect(native.startVpn).toHaveBeenLastCalledWith(expect.objectContaining({
      scope:'mixed', packages:['org.direct'], proxyPackages:['org.proxy'], proxyPort:17899
    }));
    const config = yaml.load(await api.getGeneratedConfig()) as any;
    expect(config.mode).toBe('rule');
    expect(config.rules[0]).toBe('DOMAIN,news.example,DIRECT');
    expect(config.listeners).toContainEqual({name:'app-proxy', type:'socks', listen:'127.0.0.1',
      port:17899, udp:true, proxy:groups.MAIN});
    expect(config['proxy-groups'].find((g:any) => g.name === groups.MAIN).proxies).not.toContain('DIRECT');
    const conn = mapConnection({id:'1', start:'', upload:0, download:0, rule:'', metadata:{inboundName:'app-proxy'}});
    expect(conn.rule).toBe('应用强制代理');
    await expect(api.updateSettings({appRouting:{...routing, packages:['org.proxy']}})).rejects.toThrow('同时');
    expect(native.startVpn).toHaveBeenCalledTimes(2);
    await api.updateSettings({appRouting:{...routing, proxyPackages:['org.other']}});
    expect(native.startVpn).toHaveBeenCalledTimes(3);
    await api.updateSettings({tunEnabled:false});
    const local = yaml.load(await api.getGeneratedConfig()) as any;
    expect(local.mode).toBe('direct');
    expect(local.listeners).toBeUndefined();
    expect(native.startVpn).toHaveBeenLastCalledWith(expect.objectContaining({scope:'all',packages:[]}));
  });

  it('only creates a forced inbound when needed', async () => {
    const api = await prepare();
    await api.updateSettings({appRouting:{scope:'mixed',forceProxy:false,packages:['org.direct'],proxyPackages:[]}});
    await api.startCore();
    expect(native.startVpn).toHaveBeenLastCalledWith(expect.objectContaining({proxyPort:0}));
    expect((yaml.load(await api.getGeneratedConfig()) as any).listeners.map((l:any) => l.name)).toEqual(['exit-probe']);
    await api.updateSettings({appRouting:{scope:'mixed',forceProxy:false,packages:[],proxyPackages:['org.proxy']}});
    expect(native.startVpn).toHaveBeenLastCalledWith(expect.objectContaining({packages:[],proxyPackages:['org.proxy'],proxyPort:17897}));
  });

  it('never widens an empty include list to all apps and never commits a failed reconnect', async () => {
    const api = await prepare();
    await api.startCore();
    await expect(api.updateSettings({appRouting:{scope:'include', forceProxy:true, packages:[]}})).rejects.toThrow('至少选择');
    expect(native.startVpn).toHaveBeenCalledOnce();
    native.startVpn.mockResolvedValueOnce({ok:false});
    await expect(api.updateSettings({tunEnabled:false})).rejects.toThrow('重新连接');
    expect((await api.getSnapshot()).settings.tunEnabled).toBe(true);
  });

  it('refreshes the exit independently at startup and after a switch, discards late replies', async () => {
    const api = await prepare();
    native.getVpnStatus.mockResolvedValue({ running: true });
    let finish!: (data: { ip: string }) => void;
    native.probeExitIp.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await api.startCore();
    await vi.advanceTimersByTimeAsync(500);
    await api.selectNode(groups.MAIN, names[0]);
    await vi.advanceTimersByTimeAsync(500);
    finish({ ip: '203.0.113.2' });
    const snap = await api.getSnapshot();
    expect(snap.proxyIp?.ip).toBe('203.0.113.1');
    expect(snap.checkingExit).toBe(false);
    expect(snap.connectivity).toBeNull();
    expect(native.probeExitIp).toHaveBeenCalledTimes(2);
    const config = yaml.load(await api.getGeneratedConfig()) as any;
    const probe = config.listeners.find((l:any) => l.name === 'exit-probe');
    expect(probe).toMatchObject({type:'http',listen:'127.0.0.1',proxy:groups.MAIN});
    expect(native.probeExitIp).toHaveBeenLastCalledWith({proxyPort:probe.port});
  });

  it('uses the main node for external DoH and keeps bootstrap and direct DNS independent', async () => {
    const api = await prepare();
    const config = yaml.load(await api.getGeneratedConfig()) as any;
    expect(config.dns.fallback).toBeUndefined();
    expect(config.dns.nameserver.map((s: string) => decodeURIComponent(s.split('#')[1]))).toEqual([groups.MAIN, groups.MAIN]);
    await api.setMode('direct');
    const direct = yaml.load(await api.getGeneratedConfig()) as any;
    expect(direct.dns.nameserver).toEqual(config.dns['proxy-server-nameserver']);
    expect(direct.dns.nameserver).toEqual(direct.dns['direct-nameserver']);
  });

  it('keeps selectors independent across app restart and uses the main selector for global mode', async () => {
    const api = await prepare();
    await api.selectNode(groups.MAIN, names[1]);
    await api.selectNode(groups.AI, names[0]);
    await api.setMode('global');
    vi.resetModules();
    const restored = await load();
    const config = yaml.load(await restored.getGeneratedConfig()) as any;
    expect(config.mode).toBe('global');
    const first = (name: string) => config['proxy-groups'].find((g: any) => g.name === name).proxies[0];
    expect(first('GLOBAL')).toBe(groups.MAIN);
    expect(first(groups.MAIN)).toBe(names[1]);
    expect(first(groups.AI)).toBe(names[0]);
    expect(config.profile['store-selected']).toBe(false);
    const snap = await restored.getSnapshot();
    await restored.deleteNode(snap.nodes[1].id);
    expect((await restored.getSnapshot()).selectedNode).toBe(groups.AUTO);
  });

  it('applies routing overrides, direct DNS and URL test interval to the generated config', async () => {
    const api = await prepare();
    await api.updateSettings({
      autoTestIntervalSec: 90, directDns: 'dnspod', cnRoute: 'PROXY', defaultRoute: 'DIRECT',
      customRules: [{ id: '1', type: 'DOMAIN', pattern: 'example.cn', target: 'DIRECT' }]
    });
    const config = yaml.load(await api.getGeneratedConfig()) as any;
    expect(config.rules[0]).toBe('DOMAIN,example.cn,DIRECT');
    expect(config.rules).toContain('GEOSITE,cn,' + groups.MAIN);
    expect(config.rules).toContain('GEOIP,CN,' + groups.MAIN + ',no-resolve');
    expect(config.rules).toContain('IP-CIDR,192.168.0.0/16,DIRECT,no-resolve');
    expect(config.rules.at(-1)).toBe('MATCH,DIRECT');
    expect(config.dns['direct-nameserver']).toEqual(['https://doh.pub/dns-query']);
    expect(config.tun.enable).toBe(false);
    for (const group of config['proxy-groups']) {
      if (group.type !== 'select') expect(group.interval).toBe(90);
    }
  });

  it('does not commit rejected settings or failed switches', async () => {
    const api = await prepare();
    await api.startCore();
    native.getVpnStatus.mockResolvedValue({ running: true });
    native.reloadConfig.mockResolvedValueOnce({ ok: false });
    expect((await api.setMode('global')).ok).toBe(false);
    expect((await api.getSnapshot()).settings.mode).toBe('rule');
    await expect(api.updateSettings({ mixedPort: 9911 })).rejects.toThrow('断开');
    native.mihomoApi.mockResolvedValueOnce({ statusCode: 400, body: 'bad name' });
    expect((await api.selectNode(groups.MAIN, names[0])).ok).toBe(false);
    expect((await api.getSnapshot()).selectedNode).toBe(groups.AUTO);
  });

  it('does not use TCP results as URL latency or reload the core for a test', async () => {
    const api = await prepare();
    expect((await api.testNodeDelay(names[0])).delayMs).toBe(12);
    await api.startCore();
    native.mihomoApi.mockResolvedValueOnce({ statusCode: 504, body: '' })
      .mockResolvedValueOnce({ statusCode: 200, body: '{"delay":217}' });
    const res = await api.testAllNodes();
    expect(res.fastestNode).toBe(names[1]);
    expect(res.results[names[0]]).toBeNull();
    expect(native.tcpPing).toHaveBeenCalledTimes(1);
    expect(native.reloadConfig).not.toHaveBeenCalled();
  });

  it('reads new entries from a full ring buffer and honors the explicit warning level', async () => {
    const api = await load();
    const line = '501 23:40:42 time="2026" level=warning msg="[UDP] error: netlinkrib: permission denied"';
    native.getCoreLogs.mockResolvedValueOnce({ lines: [line] }).mockResolvedValueOnce({ lines: ['502 23:40:45 level=info ok'] });
    expect(parseMobileLog(line)).toMatchObject({ seq: 501, level: 'warn', time: '23:40:42', message: '[UDP] error: netlinkrib: permission denied' });
    await api.getLogs();
    expect(await api.getLogs()).toHaveLength(2);
    expect(native.getCoreLogs).toHaveBeenLastCalledWith({ since:501 });
  });
});
