import type { ActiveConnection } from './types';
import type { RuleKey } from './routing';

interface RawConnection {
  id: string;
  upload: number;
  download: number;
  start: string;
  rule: string;
  rulePayload?: string;
  chains?: string[];
  metadata?: {
    host?: string;
    sniffHost?: string;
    destinationIP?: string;
    destinationPort?: string;
    destinationGeoIP?: string[];
    destinationIPASN?: string;
    remoteDestination?: string;
    network?: string;
    type?: string;
    inboundName?: string;
    inboundPort?: string;
    sourceIP?: string;
    sourcePort?: string;
  };
}

export interface ConnectionReport {
  uploadTotal?: number;
  downloadTotal?: number;
  connections?: RawConnection[];
}

function addressBytes(ip: string): Uint8Array | undefined {
  if (!ip) return;
  if (!ip.includes(':')) {
    const octets = ip.split('.');
    if (octets.length !== 4 || octets.some(n => !/^\d{1,3}$/.test(n) || Number(n) > 255)) return;
    return Uint8Array.from(octets, Number);
  }
  const mapped = ip.match(/^::ffff:(\d+\..+)$/i);
  if (mapped) return addressBytes(mapped[1]);
  const halves = ip.split('::');
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves[1] ? halves[1].split(':') : [];
  const zeros = 8 - left.length - right.length;
  if (halves.length > 2 || (halves.length === 1 ? zeros !== 0 : zeros < 1)) return;
  const words = [...left, ...Array(zeros).fill('0'), ...right];
  if (words.some(w => !/^[a-f0-9]{1,4}$/i.test(w))) return;
  const out = new Uint8Array(16);
  words.forEach((w, i) => {
    const num = parseInt(w, 16);
    out[2 * i] = num >> 8;
    out[2 * i + 1] = num;
  });
  return out.slice(0, 10).every(b => b === 0) && out[10] === 255 && out[11] === 255 ? out.slice(12) : out;
}

function specialAddress(bytes: Uint8Array) {
  const [a, b] = bytes;
  if (bytes.length === 4) {
    if (a === 198 && (b === 18 || b === 19)) return '映射地址';
    if (a === 127) return '本机';
    if (a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) ||
        (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127)) return '内网';
    if (a === 0 || a >= 224) return '保留地址';
  } else {
    if (bytes.slice(0, 15).every(b => !b) && bytes[15] === 1) return '本机';
    if ((a & 254) === 252 || (a === 254 && (b & 192) === 128)) return '内网';
    if (a === 255 || bytes.every(b => !b)) return '保留地址';
  }
}

export function trafficRuleKeys(c: Pick<ActiveConnection, 'host' | 'dstIp'>): RuleKey[] {
  const keys: RuleKey[] = [];
  const host = c.host.trim().toLowerCase().replace(/\.$/, '');
  if (!addressBytes(host) && !/^[\d.]+$/.test(host) && host.length <= 253 &&
      host.split('.').every(label => /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/.test(label))) {
    keys.push({ type: 'DOMAIN', pattern: host });
  }
  const ip = (c.dstIp || host).toLowerCase();
  const bytes = addressBytes(ip);
  if (bytes && !['映射地址', '保留地址', '本机'].includes(specialAddress(bytes) || '')) {
    const pattern = bytes.length === 4 ? bytes.join('.') + '/32' : ip + '/128';
    keys.push({ type: 'IP-CIDR', pattern });
  }
  return keys;
}

export function ownerQuery(c: RawConnection) {
  const m = c.metadata;
  if (m?.type !== 'Socks5' || m.sourceIP !== '127.0.0.1') return [];
  const proto = m.network === 'tcp' ? 6 : m.network === 'udp' ? 17 : 0;
  const port = Number(m.sourcePort), listener = Number(m.inboundPort);
  const start = Date.parse(c.start);
  if (!proto || !port || !listener || !Number.isFinite(start)) return [];
  return [{ id: c.id, proto, port, listener, start }];
}

export function mapConnection(c: RawConnection): ActiveConnection {
  const m = c.metadata || {};
  const chains = c.chains || [];
  // For proxied sockets remoteDestination can be the proxy server itself.
  const direct = chains[0]?.toUpperCase() === 'DIRECT';
  const remote = direct ? m.remoteDestination?.replace(/^\[([^\]]+)\](?::\d+)?$/, '$1')
    .replace(/^([\d.]+):\d+$/, '$1') : '';
  const dstIp = m.destinationIP || (remote && addressBytes(remote) ? remote : '');
  return {
    id: c.id, host: m.host || m.sniffHost || dstIp || '未知目标', dstIp,
    dstPort: String(m.destinationPort || ''), network: m.network || '', inbound: m.type,
    countryCode: m.destinationGeoIP?.find(code => /^[a-z]{2}$/i.test(code))?.toUpperCase(),
    ipAsn: m.destinationIPASN,
    rule: m.inboundName === 'app-proxy' ? '应用强制代理' : c.rulePayload ? c.rule + '(' + c.rulePayload + ')' : c.rule || '—',
    chains, upload: Number(c.upload || 0), download: Number(c.download || 0), start: c.start || ''
  };
}

// See scripts/build-network-index.mjs. Search directly in the buffer and decode
// only the matched record. No per-connection DNS queries or external IP lookups.
export function networkLookup(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count4 = view.getUint32(4), count6 = view.getUint32(8);
  const start6 = 12 + count4 * 8, dictionary = start6 + count6 * 20;
  if (view.getUint32(0) !== 0x41534e31 || dictionary >= bytes.length) throw Error('归属库格式错误');
  const decoder = new TextDecoder();
  return (ip: Uint8Array) => {
    const v4 = ip.length === 4, base = v4 ? 12 : start6, size = ip.length + 4;
    let lo = 0, hi = v4 ? count4 : count6;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const row = base + mid * size;
      let cmp = 0;
      for (let i = 0; i < ip.length && !cmp; i++) cmp = bytes[row + i] - ip[i];
      if (cmp <= 0) lo = mid + 1;
      else hi = mid;
    }
    if (!lo) return;
    const offset = view.getUint32(base + lo * size - 4);
    if (!offset) return;
    const start = dictionary + offset;
    const end = bytes.indexOf(0, start);
    if (end < start) return;
    const [asn, code, company] = decoder.decode(bytes.subarray(start, end)).split('\t');
    return { asn: 'AS' + asn, code, company };
  };
}

const services = new Map<string, string>();
for (const [name, domains] of [
  ['腾讯', 'qq.com weixin.qq.com wechat.com tencent.com gtimg.com gtimg.cn qpic.cn tenpay.com'],
  ['阿里巴巴', 'taobao.com alibaba.com alicdn.com tmall.com aliyun.com aliyuncs.com'],
  ['蚂蚁集团', 'alipay.com alipayobjects.com'],
  ['百度', 'baidu.com baidubce.com bdstatic.com baidupcs.com'],
  ['字节跳动', 'bytedance.com douyin.com douyincdn.com douyinvod.com byteimg.com toutiao.com tiktok.com tiktokcdn.com'],
  ['哔哩哔哩', 'bilibili.com bilivideo.com hdslb.com biliapi.net'],
  ['京东', 'jd.com 360buyimg.com'], ['网易', '163.com 126.net netease.com'],
  ['小米', 'mi.com xiaomi.com miui.com'], ['华为', 'huawei.com hicloud.com huawei.cn'],
  ['小红书', 'xiaohongshu.com xhscdn.com'], ['美团', 'meituan.com dianping.com'],
  ['Google', 'google.com googleapis.com gstatic.com googleusercontent.com android.com google.cn'],
  ['YouTube · Google', 'youtube.com googlevideo.com ytimg.com youtu.be'],
  ['OpenAI', 'openai.com chatgpt.com oaistatic.com oaiusercontent.com'],
  ['Anthropic', 'anthropic.com claude.ai'], ['GitHub', 'github.com githubusercontent.com githubassets.com'],
  ['Microsoft', 'microsoft.com windows.com windowsupdate.com live.com bing.com office.com'],
  ['Apple', 'apple.com icloud.com mzstatic.com'], ['Meta', 'facebook.com instagram.com whatsapp.com fbcdn.net'],
  ['Amazon', 'amazon.com amazon.cn'], ['AWS', 'amazonaws.com cloudfront.net'],
  ['Cloudflare', 'cloudflare.com cloudflare-dns.com'], ['Telegram', 'telegram.org t.me'],
  ['Netflix', 'netflix.com nflxvideo.net'], ['X', 'x.com twitter.com twimg.com']
]) {
  for (const d of domains.split(' ')) services.set(d, name);
}

function serviceFor(host: string) {
  const parts = host.toLowerCase().replace(/\.$/, '').split('.');
  while (parts.length > 1) {
    const found = services.get(parts.join('.'));
    if (found) return found;
    parts.shift();
  }
}

const countries = typeof Intl.DisplayNames === 'function' ? new Intl.DisplayNames(['zh-CN'], { type: 'region' }) : null;
export function countryLabel(code?: string) {
  return code && /^[A-Z]{2}$/.test(code) ? countries?.of(code) || code : '';
}

export function describeConnection(c: ActiveConnection, lookup?: ReturnType<typeof networkLookup>) {
  const ip = addressBytes(c.dstIp) || addressBytes(c.host);
  const special = ip && specialAddress(ip);
  const info = ip && !special ? lookup?.(ip) : undefined;
  const code = special ? '' : c.countryCode || info?.code;
  const country = special || countryLabel(code) || '归属未知';
  const service = serviceFor(c.host);
  const company = special ? '' : info?.company || c.ipAsn || '';
  const exit = c.chains[0]?.toUpperCase();
  const route = !exit ? '未知' : exit === 'DIRECT' ? '直连' : exit.startsWith('REJECT') ? '拦截' : '代理';
  const protocol = [c.network?.toUpperCase(), c.inbound].filter(Boolean).join(' · ');
  const chain = [...c.chains].reverse().join(' → ');
  return { country, code, service, company, asn: info?.asn, route, protocol, chain, special };
}
