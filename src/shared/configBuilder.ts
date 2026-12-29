import { capturePolicy, effectiveMode, exitPort } from './routing';
import yaml from 'js-yaml';
import { detectNodeRegion, REGION_ORDER, REGIONS, RegionId } from './region';
import { AppSettings, PROXY_GROUPS, ProxyNode } from './types';

const AI_DOMAINS = [
  'openai.com',
  'chatgpt.com',
  'oaistatic.com',
  'oaiusercontent.com',
  'anthropic.com',
  'claude.ai',
  'gemini.google.com',
  'generativelanguage.googleapis.com',
  'aistudio.google.com',
  'cursor.sh',
  'cursor.com',
  'perplexity.ai',
  'x.ai',
  'grok.com'
];

const CN_DIRECT_DOMAINS = [
  'cn',
  'baidu.com',
  'bdstatic.com',
  'baidupcs.com',
  'qq.com',
  'qpic.cn',
  'gtimg.cn',
  'weixin.qq.com',
  'wechat.com',
  'tenpay.com',
  'taobao.com',
  'tmall.com',
  'alicdn.com',
  'aliyun.com',
  'aliyuncs.com',
  'alipay.com',
  'alipayobjects.com',
  '1688.com',
  'amap.com',
  'jd.com',
  '360buyimg.com',
  'pinduoduo.com',
  'yangkeduo.com',
  'bilibili.com',
  'bilivideo.com',
  'hdslb.com',
  'zhihu.com',
  'zhimg.com',
  'douyin.com',
  'douyinpic.com',
  'douyinvod.com',
  'bytedance.com',
  'byteimg.com',
  'toutiao.com',
  'ixigua.com',
  'kuaishou.com',
  'xiaohongshu.com',
  'xhscdn.com',
  '163.com',
  '126.com',
  '126.net',
  'netease.com',
  'sina.com.cn',
  'weibo.com',
  'weibocdn.com',
  'mi.com',
  'xiaomi.com',
  'huawei.com',
  'hicloud.com',
  'meituan.com',
  'dianping.com',
  'didiglobal.com',
  'ctrip.com',
  '12306.cn',
  'iqiyi.com',
  'youku.com',
  'mgtv.com',
  'feishu.cn',
  'dingtalk.com',
  'wps.cn',
  'csdn.net',
  'gitee.com',
  'cmbchina.com',
  'icbc.com.cn',
  'ccb.com',
  'boc.cn',
  'abchina.com',
  '10086.cn',
  '10010.com',
  '189.cn'
];

const PRIVATE_CIDRS = [
  '127.0.0.0/8',
  '10.0.0.0/8',
  '172.16.0.0/12',
  '192.168.0.0/16',
  '169.254.0.0/16',
  '224.0.0.0/4',
  'fc00::/7',
  'fe80::/10'
];

export interface BuildConfigOptions {
  nodes: ProxyNode[];
  settings: AppSettings;
  hasGeoipDb: boolean;
  hasGeositeDb?: boolean;
  tunAvailable?: boolean;
  mobileSelection?: { main: string; ai: string };
}

export function mobileGroups(nodes: ProxyNode[], main: string, ai: string) {
  const names = nodes.map(n => n.name);
  const regions = new Set(nodes.map(n => detectNodeRegion(n.name, n.server).id));
  const regional = REGION_ORDER.filter(id => id !== 'other' && regions.has(id)).map(id => REGIONS[id].groupName);
  const mainOptions = [PROXY_GROUPS.AUTO, PROXY_GROUPS.FALLBACK, ...regional, ...names];
  const aiOptions = [PROXY_GROUPS.MAIN, ...regional, ...names];
  return [
    { name: PROXY_GROUPS.MAIN, type: 'Selector', all: mainOptions, now: mainOptions.includes(main) ? main : PROXY_GROUPS.AUTO },
    { name: PROXY_GROUPS.AI, type: 'Selector', all: aiOptions, now: aiOptions.includes(ai) ? ai : PROXY_GROUPS.MAIN }
  ];
}

export function buildMihomoConfigYaml(options: BuildConfigOptions): string {
  const { nodes, settings, hasGeoipDb, hasGeositeDb = false, tunAvailable = true } = options;

  const nodeNames = nodes.map((n) => n.name);
  const proxies = nodes.map((n) => ({
    ...n.mihomoConfig,
    name: n.name
  }));

  const vpsNames = nodes.filter((n) => n.sourceType === 'vps').map((n) => n.name);
  const testUrl = settings.testUrl || 'http://www.gstatic.com/generate_204';
  const interval = Math.max(60, settings.autoTestIntervalSec || 300);

  // Group nodes by detected geographic region
  const regionMap = new Map<RegionId, string[]>();
  for (const node of nodes) {
    const region = detectNodeRegion(node.name, node.server);
    const list = regionMap.get(region.id) || [];
    list.push(node.name);
    regionMap.set(region.id, list);
  }

  const regionalGroups: Record<string, unknown>[] = [];
  const regionalGroupNames: string[] = [];

  for (const regionId of REGION_ORDER) {
    if (regionId === 'other') continue;
    const regionNodes = regionMap.get(regionId);
    if (!regionNodes || regionNodes.length === 0) continue;
    const meta = REGIONS[regionId];
    regionalGroupNames.push(meta.groupName);
    regionalGroups.push({
      name: meta.groupName,
      type: 'url-test',
      proxies: regionNodes,
      url: testUrl,
      interval,
      tolerance: 50
    });
  }

  const proxyGroups: Record<string, unknown>[] = [
    {
      name: PROXY_GROUPS.MAIN,
      type: 'select',
      proxies:
        nodeNames.length > 0
          ? [PROXY_GROUPS.AUTO, PROXY_GROUPS.FALLBACK, ...regionalGroupNames, ...nodeNames, 'DIRECT']
          : ['DIRECT']
    },
    {
      name: PROXY_GROUPS.AUTO,
      type: 'url-test',
      proxies: nodeNames.length > 0 ? nodeNames : ['DIRECT'],
      url: testUrl,
      interval,
      tolerance: 50
    },
    {
      name: PROXY_GROUPS.FALLBACK,
      type: 'fallback',
      proxies: nodeNames.length > 0 ? nodeNames : ['DIRECT'],
      url: testUrl,
      interval
    },
    {
      name: PROXY_GROUPS.AI,
      type: 'select',
      proxies:
        nodeNames.length > 0
          ? [
              ...vpsNames,
              PROXY_GROUPS.MAIN,
              ...regionalGroupNames.filter((g) => !g.includes('香港')),
              ...nodeNames.filter((n) => !vpsNames.includes(n))
            ]
          : [PROXY_GROUPS.MAIN, 'DIRECT']
    },
    ...regionalGroups
  ];

  const mobile = options.mobileSelection;
  const saving = !!mobile && settings.powerSaving !== false;
  if (mobile) {
    for (const group of proxyGroups) {
      if (group.type === 'select') continue;
      Object.assign(group, { lazy: true, timeout: 3500, 'max-failed-times': 2 });
    }
  }
  const mode = mobile ? effectiveMode(settings) : settings.mode;
  if (mobile) {
    // Use one source of truth on cold start and after a reload, even without a cache.
    const selectors = mobileGroups(nodes, mobile.main, mobile.ai);
    for (const group of selectors) {
      const target = proxyGroups.find(g => g.name === group.name)!;
      target.proxies = nodes.length ? [group.now, ...group.all.filter(n => n !== group.now)] : ['DIRECT'];
    }
    proxyGroups.push({ name: 'GLOBAL', type: 'select', proxies: [PROXY_GROUPS.MAIN] });
  }

  const rules: string[] = [];

  // 1. User custom rules take highest priority
  for (const rule of settings.customRules) {
    const pattern = rule.pattern.trim();
    if (!pattern) continue;
    const target =
      rule.target === 'PROXY'
        ? PROXY_GROUPS.MAIN
        : rule.target === 'AI'
          ? PROXY_GROUPS.AI
          : rule.target;
    const suffix = rule.type === 'IP-CIDR' ? ',no-resolve' : '';
    const type = rule.type === 'IP-CIDR' && pattern.includes(':') ? 'IP-CIDR6' : rule.type;
    rules.push(`${type},${pattern},${target}${suffix}`);
  }

  // 2. Local & Private networks -> DIRECT
  rules.push('DOMAIN-SUFFIX,local,DIRECT');
  rules.push('DOMAIN-SUFFIX,localhost,DIRECT');
  if (mobile) rules.push('DOMAIN-SUFFIX,lan,DIRECT', 'DOMAIN-SUFFIX,home.arpa,DIRECT');
  if (hasGeositeDb) {
    rules.push('GEOSITE,private,DIRECT');
  }
  for (const cidr of PRIVATE_CIDRS) {
    const ruleType = cidr.includes(':') ? 'IP-CIDR6' : 'IP-CIDR';
    rules.push(`${ruleType},${cidr},DIRECT,no-resolve`);
  }

  // 3. Dedicated AI Services -> AI Group (allows pinning clean VPS or non-HK region)
  for (const domain of AI_DOMAINS) {
    rules.push(`DOMAIN-SUFFIX,${domain},${PROXY_GROUPS.AI}`);
  }

  const cn = settings.cnRoute === 'PROXY' ? PROXY_GROUPS.MAIN : 'DIRECT';
  if (hasGeositeDb) {
    rules.push(`GEOSITE,cn,${cn}`);
  }
  for (const domain of CN_DIRECT_DOMAINS) {
    rules.push(`DOMAIN-SUFFIX,${domain},${cn}`);
  }
  // MapDNS supplies a hostname. Resolve only unclassified destinations so
  // domestic IPs still match even when the domain isn't in geosite.
  const auto = mobile && mode === 'rule' && cn === 'DIRECT' && settings.defaultRoute !== 'DIRECT';
  if (auto && hasGeositeDb) rules.push('GEOSITE,geolocation-!cn,' + PROXY_GROUPS.MAIN);
  if (hasGeoipDb) {
    if (auto) {
      rules.push('IP-CIDR,10.0.0.0/8,DIRECT', 'IP-CIDR,172.16.0.0/12,DIRECT,no-resolve',
        'IP-CIDR,192.168.0.0/16,DIRECT,no-resolve', 'GEOIP,CN,DIRECT');
    } else rules.push(`GEOIP,CN,${cn},no-resolve`);
  }

  rules.push(`MATCH,${settings.defaultRoute === 'DIRECT' ? 'DIRECT' : PROXY_GROUPS.MAIN}`);

  const dnsConfig: Record<string, unknown> = {
    enable: true,
    listen: '127.0.0.1:1053',
    ipv6: false,
    'enhanced-mode': tunAvailable ? 'fake-ip' : 'redir-host',
    ...(tunAvailable
      ? {
          'fake-ip-range': '198.18.0.1/16',
          'fake-ip-filter': [
            '*.lan',
            '*.local',
            'localhost.ptlogin2.qq.com',
            '+.msftconnecttest.com',
            '+.msftncsi.com',
            'time.*.com',
            'ntp.*.com'
          ]
        }
      : {}),
    'default-nameserver': ['223.5.5.5', '119.29.29.29'],
    nameserver: ['223.5.5.5', '119.29.29.29', 'https://dns.alidns.com/dns-query'],
    fallback: ['https://1.1.1.1/dns-query', 'https://dns.google/dns-query'],
    'fallback-filter': {
      geoip: hasGeoipDb,
      'geoip-code': 'CN',
      ...(hasGeositeDb ? { geosite: ['gfw'] } : {}),
      ipcidr: ['240.0.0.0/4']
    }
  };

  if (hasGeositeDb) {
    dnsConfig['nameserver-policy'] = {
      'geosite:cn,private': ['https://dns.alidns.com/dns-query', 'https://doh.pub/dns-query']
    };
  }

  if (mobile) {
    const ali = 'https://dns.alidns.com/dns-query';
    const tencent = 'https://doh.pub/dns-query';
    const resolvers = settings.directDns === 'alidns' ? [ali] :
      settings.directDns === 'dnspod' ? [tencent] : [ali, tencent];
    // Avoid direct outbound DoH to 1.1.1.1. Bootstrap proxy hosts independently
    // so resolving the remote DNS service cannot require its own tunnel.
    const useProxyDns = nodes.length > 0 && (mode === 'global' ||
      (mode === 'rule' && settings.defaultRoute !== 'DIRECT'));
    const viaMain = '#' + encodeURIComponent(PROXY_GROUPS.MAIN);
    dnsConfig.nameserver = useProxyDns
      ? ['https://dns.google/dns-query' + viaMain, 'https://cloudflare-dns.com/dns-query' + viaMain]
      : resolvers;
    delete dnsConfig.fallback;
    delete dnsConfig['fallback-filter'];
    // Keep frequently used answers in cache when a burst of new hosts arrives.
    dnsConfig['cache-algorithm'] = 'arc';
    dnsConfig['direct-nameserver'] = resolvers;
    dnsConfig['proxy-server-nameserver'] = resolvers;
    if (hasGeositeDb) {
      dnsConfig['nameserver-policy'] = mode === 'global' || settings.cnRoute === 'PROXY'
        ? { 'geosite:private': resolvers }
        : { 'geosite:cn,private': resolvers };
    }
  }

  const appPort = mobile && capturePolicy(settings).proxyPort;
  const listeners = [];
  if (appPort) listeners.push({
    name: 'app-proxy', type: 'socks', listen: '127.0.0.1', port: appPort, udp: true,
    proxy: PROXY_GROUPS.MAIN
  });
  if (mobile && nodes.length && mode === 'rule') listeners.push({
    name: 'exit-probe', type: 'http', listen: '127.0.0.1', port: exitPort(settings),
    proxy: PROXY_GROUPS.MAIN
  });

  const config: Record<string, unknown> = {
    ...(listeners.length ? { listeners } : {}),
    'mixed-port': settings.mixedPort,
    'allow-lan': settings.allowLan,
    'bind-address': settings.allowLan ? '*' : '127.0.0.1',
    mode,
    'log-level': saving ? 'warning' : 'info',
    ipv6: false,
    'external-controller': `127.0.0.1:${settings.apiPort}`,
    secret: settings.apiSecret,
    'unified-delay': !saving,
    'tcp-concurrent': true,
    'find-process-mode': tunAvailable ? 'strict' : 'off',
    ...(hasGeositeDb ? { 'geodata-loader': 'standard' } : {}),
    profile: {
      'store-selected': !mobile,
      'store-fake-ip': true
    },
    dns: dnsConfig,
    tun: {
      enable: Boolean(settings.tunEnabled && tunAvailable),
      stack: 'mixed',
      'auto-route': true,
      'auto-detect-interface': true,
      'dns-hijack': ['any:53']
    },
    proxies,
    'proxy-groups': proxyGroups,
    rules
  };

  return yaml.dump(config, {
    lineWidth: 160,
    noRefs: true,
    quotingType: '"'
  });
}
