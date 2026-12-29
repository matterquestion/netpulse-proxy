import yaml from 'js-yaml';
import { NodeSourceType, ProxyNode, ProxyProtocol } from './types';

function decodeBase64Flexible(input: string): string {
  const cleaned = input.trim().replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '');
  const padLen = cleaned.length % 4;
  const padded = padLen === 0 ? cleaned : cleaned + '='.repeat(4 - padLen);
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(padded, 'base64').toString('utf8');
  }
  const binary = atob(padded);
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  return new TextDecoder('utf-8').decode(bytes);
}

function safeDecodeURIComponent(str: string): string {
  try {
    return decodeURIComponent(str);
  } catch {
    return str;
  }
}

function makeNodeId(prefix: string, server: string, port: number, index: number): string {
  const slug = `${server}_${port}_${index}`.replace(/[^a-zA-Z0-9_-]/g, '');
  return `${prefix}_${slug}_${Math.random().toString(36).slice(2, 7)}`;
}

function ensureUniqueName(baseName: string, used: Set<string>): string {
  let clean = baseName.replace(/[\r\n\t]+/g, ' ').trim();
  if (!clean) clean = 'Unnamed Node';
  if (!used.has(clean)) {
    used.add(clean);
    return clean;
  }
  let counter = 2;
  while (used.has(`${clean} #${counter}`)) {
    counter++;
  }
  const unique = `${clean} #${counter}`;
  used.add(unique);
  return unique;
}

function parseSsUri(
  uri: string,
  sourceId: string,
  sourceName: string,
  sourceType: NodeSourceType,
  index: number
): ProxyNode | null {
  try {
    const raw = uri.slice('ss://'.length).trim();
    const hashIdx = raw.indexOf('#');
    const namePart = hashIdx >= 0 ? safeDecodeURIComponent(raw.slice(hashIdx + 1)) : '';
    let body = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw;

    let queryPart = '';
    const qIdx = body.indexOf('?');
    if (qIdx >= 0) {
      queryPart = body.slice(qIdx + 1);
      body = body.slice(0, qIdx);
    }

    let cipher = '';
    let password = '';
    let server = '';
    let port = 0;

    if (body.includes('@')) {
      const atIdx = body.lastIndexOf('@');
      const userInfoRaw = body.slice(0, atIdx);
      const hostPort = body.slice(atIdx + 1);

      let userInfo = safeDecodeURIComponent(userInfoRaw);
      if (!userInfo.includes(':')) {
        userInfo = decodeBase64Flexible(userInfoRaw);
      }
      const colonIdx = userInfo.indexOf(':');
      if (colonIdx < 0) return null;
      cipher = userInfo.slice(0, colonIdx);
      password = userInfo.slice(colonIdx + 1);

      const hostMatch = hostPort.match(/^\[([^\]]+)\]:(\d+)$/) || hostPort.match(/^([^:]+):(\d+)$/);
      if (!hostMatch) return null;
      server = hostMatch[1];
      port = Number(hostMatch[2]);
    } else {
      // Legacy ss://base64(method:password@host:port) — very common in JMS subscriptions!
      const decoded = decodeBase64Flexible(body);
      const atIdx = decoded.lastIndexOf('@');
      if (atIdx < 0) return null;
      const userInfo = decoded.slice(0, atIdx);
      const hostPort = decoded.slice(atIdx + 1);
      const colonIdx = userInfo.indexOf(':');
      if (colonIdx < 0) return null;
      cipher = userInfo.slice(0, colonIdx);
      password = userInfo.slice(colonIdx + 1);

      const hostMatch = hostPort.match(/^\[([^\]]+)\]:(\d+)$/) || hostPort.match(/^([^:]+):(\d+)$/);
      if (!hostMatch) return null;
      server = hostMatch[1];
      port = Number(hostMatch[2]);
    }

    if (!server || !port || !cipher) return null;

    const name = namePart || `SS ${server}:${port}`;
    const mihomoConfig: Record<string, unknown> = {
      name,
      type: 'ss',
      server,
      port,
      cipher,
      password,
      udp: true
    };

    if (queryPart) {
      const params = new URLSearchParams(queryPart);
      const pluginRaw = params.get('plugin');
      if (pluginRaw) {
        const parts = pluginRaw.split(';');
        const pluginName = parts[0];
        const pluginOpts: Record<string, unknown> = {};
        for (const p of parts.slice(1)) {
          const [k, v] = p.split('=');
          if (k) pluginOpts[k] = v ?? true;
        }
        if (pluginName.includes('obfs')) {
          mihomoConfig.plugin = 'obfs';
          mihomoConfig['plugin-opts'] = {
            mode: pluginOpts.obfs || 'http',
            host: pluginOpts['obfs-host'] || ''
          };
        } else if (pluginName.includes('v2ray-plugin')) {
          mihomoConfig.plugin = 'v2ray-plugin';
          mihomoConfig['plugin-opts'] = pluginOpts;
        }
      }
    }

    return {
      id: makeNodeId('ss', server, port, index),
      name,
      protocol: 'ss',
      server,
      port,
      sourceId,
      sourceName,
      sourceType,
      mihomoConfig
    };
  } catch {
    return null;
  }
}

function parseVmessUri(
  uri: string,
  sourceId: string,
  sourceName: string,
  sourceType: NodeSourceType,
  index: number
): ProxyNode | null {
  try {
    const encoded = uri.slice('vmess://'.length).trim();
    const jsonStr = decodeBase64Flexible(encoded);
    const data = JSON.parse(jsonStr) as Record<string, unknown>;

    const server = String(data.add || '').trim();
    const port = Number(data.port || 0);
    const uuid = String(data.id || '').trim();
    if (!server || !port || !uuid) return null;

    const name = String(data.ps || `VMess ${server}:${port}`).trim();
    const net = String(data.net || 'tcp').toLowerCase();
    const tlsEnabled = String(data.tls || '').toLowerCase() === 'tls';

    const mihomoConfig: Record<string, unknown> = {
      name,
      type: 'vmess',
      server,
      port,
      uuid,
      alterId: Number(data.aid || 0),
      cipher: String(data.scy || 'auto'),
      udp: true,
      tls: tlsEnabled
    };

    if (tlsEnabled) {
      const sni = String(data.sni || data.host || '').trim();
      if (sni) mihomoConfig.servername = sni;
      if (data.fp) mihomoConfig['client-fingerprint'] = String(data.fp);
    }

    if (net === 'ws') {
      mihomoConfig.network = 'ws';
      const wsOpts: Record<string, unknown> = {
        path: String(data.path || '/')
      };
      if (data.host) {
        wsOpts.headers = { Host: String(data.host) };
      }
      mihomoConfig['ws-opts'] = wsOpts;
    } else if (net === 'grpc') {
      mihomoConfig.network = 'grpc';
      mihomoConfig['grpc-opts'] = {
        'grpc-service-name': String(data.path || '')
      };
    } else if (net === 'h2') {
      mihomoConfig.network = 'h2';
      mihomoConfig['h2-opts'] = {
        host: data.host ? [String(data.host)] : [],
        path: String(data.path || '/')
      };
    }

    return {
      id: makeNodeId('vmess', server, port, index),
      name,
      protocol: 'vmess',
      server,
      port,
      sourceId,
      sourceName,
      sourceType,
      mihomoConfig
    };
  } catch {
    return null;
  }
}

function parseVlessUri(
  uri: string,
  sourceId: string,
  sourceName: string,
  sourceType: NodeSourceType,
  index: number
): ProxyNode | null {
  try {
    const url = new URL(uri);
    const uuid = decodeURIComponent(url.username);
    const server = url.hostname.replace(/^\[|\]$/g, '');
    const port = Number(url.port || 443);
    if (!uuid || !server || !port) return null;

    const params = url.searchParams;
    const name = url.hash ? safeDecodeURIComponent(url.hash.slice(1)) : `VLESS ${server}:${port}`;
    const security = (params.get('security') || '').toLowerCase();
    const network = (params.get('type') || 'tcp').toLowerCase();
    const flow = params.get('flow') || '';
    const sni = params.get('sni') || params.get('host') || '';
    const fp = params.get('fp') || 'chrome';

    const mihomoConfig: Record<string, unknown> = {
      name,
      type: 'vless',
      server,
      port,
      uuid,
      udp: true,
      tls: security === 'tls' || security === 'reality',
      network
    };

    if (flow) mihomoConfig.flow = flow;
    if (sni) mihomoConfig.servername = sni;
    if (fp && (security === 'tls' || security === 'reality')) {
      mihomoConfig['client-fingerprint'] = fp;
    }

    if (security === 'reality') {
      const pbk = params.get('pbk') || '';
      const sid = params.get('sid') || '';
      mihomoConfig['reality-opts'] = {
        'public-key': pbk,
        'short-id': sid
      };
    }

    if (params.get('allowInsecure') === '1' || params.get('insecure') === '1') {
      mihomoConfig['skip-cert-verify'] = true;
    }

    if (network === 'ws') {
      const wsOpts: Record<string, unknown> = {
        path: params.get('path') || '/'
      };
      const host = params.get('host');
      if (host) wsOpts.headers = { Host: host };
      mihomoConfig['ws-opts'] = wsOpts;
    } else if (network === 'grpc') {
      mihomoConfig['grpc-opts'] = {
        'grpc-service-name': params.get('serviceName') || params.get('path') || ''
      };
    }

    return {
      id: makeNodeId('vless', server, port, index),
      name,
      protocol: 'vless',
      server,
      port,
      sourceId,
      sourceName,
      sourceType,
      mihomoConfig
    };
  } catch {
    return null;
  }
}

function parseTrojanUri(
  uri: string,
  sourceId: string,
  sourceName: string,
  sourceType: NodeSourceType,
  index: number
): ProxyNode | null {
  try {
    const url = new URL(uri);
    const password = decodeURIComponent(url.username);
    const server = url.hostname.replace(/^\[|\]$/g, '');
    const port = Number(url.port || 443);
    if (!password || !server || !port) return null;

    const params = url.searchParams;
    const name = url.hash ? safeDecodeURIComponent(url.hash.slice(1)) : `Trojan ${server}:${port}`;
    const network = (params.get('type') || 'tcp').toLowerCase();
    const sni = params.get('sni') || params.get('peer') || '';

    const mihomoConfig: Record<string, unknown> = {
      name,
      type: 'trojan',
      server,
      port,
      password,
      udp: true
    };

    if (sni) mihomoConfig.sni = sni;
    if (params.get('allowInsecure') === '1' || params.get('insecure') === '1') {
      mihomoConfig['skip-cert-verify'] = true;
    }
    if (params.get('fp')) {
      mihomoConfig['client-fingerprint'] = params.get('fp');
    }

    if (network === 'ws') {
      mihomoConfig.network = 'ws';
      mihomoConfig['ws-opts'] = {
        path: params.get('path') || '/',
        ...(params.get('host') ? { headers: { Host: params.get('host') } } : {})
      };
    } else if (network === 'grpc') {
      mihomoConfig.network = 'grpc';
      mihomoConfig['grpc-opts'] = {
        'grpc-service-name': params.get('serviceName') || ''
      };
    }

    return {
      id: makeNodeId('trojan', server, port, index),
      name,
      protocol: 'trojan',
      server,
      port,
      sourceId,
      sourceName,
      sourceType,
      mihomoConfig
    };
  } catch {
    return null;
  }
}

function parseHysteria2Uri(
  uri: string,
  sourceId: string,
  sourceName: string,
  sourceType: NodeSourceType,
  index: number
): ProxyNode | null {
  try {
    const normalized = uri.replace(/^hy2:\/\//i, 'hysteria2://');
    const url = new URL(normalized);
    const password = decodeURIComponent(url.username);
    const server = url.hostname.replace(/^\[|\]$/g, '');
    const port = Number(url.port || 443);
    if (!password || !server || !port) return null;

    const params = url.searchParams;
    const name = url.hash ? safeDecodeURIComponent(url.hash.slice(1)) : `Hy2 ${server}:${port}`;
    const sni = params.get('sni') || '';
    const obfs = params.get('obfs') || '';
    const obfsPassword = params.get('obfs-password') || '';

    const mihomoConfig: Record<string, unknown> = {
      name,
      type: 'hysteria2',
      server,
      port,
      password
    };

    if (sni) mihomoConfig.sni = sni;
    if (params.get('insecure') === '1' || params.get('allowInsecure') === '1') {
      mihomoConfig['skip-cert-verify'] = true;
    }
    if (obfs) {
      mihomoConfig.obfs = obfs;
      if (obfsPassword) mihomoConfig['obfs-password'] = obfsPassword;
    }

    return {
      id: makeNodeId('hy2', server, port, index),
      name,
      protocol: 'hysteria2',
      server,
      port,
      sourceId,
      sourceName,
      sourceType,
      mihomoConfig
    };
  } catch {
    return null;
  }
}

function parseClashYaml(
  content: string,
  sourceId: string,
  sourceName: string,
  sourceType: NodeSourceType
): ProxyNode[] {
  try {
    const parsed = yaml.load(content) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.proxies)) {
      return [];
    }
    const supported: Set<string> = new Set(['ss', 'vmess', 'vless', 'trojan', 'hysteria2', 'tuic']);
    const nodes: ProxyNode[] = [];
    parsed.proxies.forEach((rawProxy, index) => {
      if (!rawProxy || typeof rawProxy !== 'object') return;
      const p = rawProxy as Record<string, unknown>;
      const type = String(p.type || '').toLowerCase();
      if (!supported.has(type)) return;
      const server = String(p.server || '').trim();
      const port = Number(p.port || 0);
      if (!server || !port) return;
      const name = String(p.name || `${type.toUpperCase()} ${server}:${port}`).trim();
      nodes.push({
        id: makeNodeId(type, server, port, index),
        name,
        protocol: type as ProxyProtocol,
        server,
        port,
        sourceId,
        sourceName,
        sourceType,
        mihomoConfig: { ...p, name }
      });
    });
    return nodes;
  } catch {
    return [];
  }
}

export function parseProxyInput(
  rawContent: string,
  sourceId: string,
  sourceName: string,
  sourceType: NodeSourceType,
  existingNames: Iterable<string> = []
): ProxyNode[] {
  const trimmed = rawContent.trim();
  if (!trimmed) return [];

  const usedNames = new Set<string>(existingNames);

  // 1. Try Clash / Mihomo YAML format first if it looks like YAML
  if (trimmed.includes('proxies:')) {
    const yamlNodes = parseClashYaml(trimmed, sourceId, sourceName, sourceType);
    if (yamlNodes.length > 0) {
      return yamlNodes.map((n) => {
        const unique = ensureUniqueName(n.name, usedNames);
        return { ...n, name: unique, mihomoConfig: { ...n.mihomoConfig, name: unique } };
      });
    }
  }

  // 2. Determine if input is already URI lines or a Base64-encoded subscription payload (like JMS)
  let textToScan = trimmed;
  const hasKnownScheme = /(ss|vmess|vless|trojan|hysteria2|hy2):\/\//i.test(trimmed);
  if (!hasKnownScheme) {
    try {
      const decoded = decodeBase64Flexible(trimmed);
      if (/(ss|vmess|vless|trojan|hysteria2|hy2):\/\//i.test(decoded)) {
        textToScan = decoded;
      }
    } catch {
      // Not valid base64
    }
  }

  const lines = textToScan
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));

  const nodes: ProxyNode[] = [];
  lines.forEach((line, index) => {
    let parsed: ProxyNode | null = null;
    if (/^ss:\/\//i.test(line)) {
      parsed = parseSsUri(line, sourceId, sourceName, sourceType, index);
    } else if (/^vmess:\/\//i.test(line)) {
      parsed = parseVmessUri(line, sourceId, sourceName, sourceType, index);
    } else if (/^vless:\/\//i.test(line)) {
      parsed = parseVlessUri(line, sourceId, sourceName, sourceType, index);
    } else if (/^trojan:\/\//i.test(line)) {
      parsed = parseTrojanUri(line, sourceId, sourceName, sourceType, index);
    } else if (/^(hysteria2|hy2):\/\//i.test(line)) {
      parsed = parseHysteria2Uri(line, sourceId, sourceName, sourceType, index);
    }
    if (parsed) {
      const unique = ensureUniqueName(parsed.name, usedNames);
      parsed.name = unique;
      parsed.mihomoConfig = { ...parsed.mihomoConfig, name: unique };
      nodes.push(parsed);
    }
  });

  return nodes;
}

export function parseSubscriptionUserInfo(header: string | null | undefined): {
  uploadBytes?: number;
  downloadBytes?: number;
  totalBytes?: number;
  expireTimestamp?: number;
} {
  if (!header) return {};
  const result: {
    uploadBytes?: number;
    downloadBytes?: number;
    totalBytes?: number;
    expireTimestamp?: number;
  } = {};
  for (const part of header.split(';')) {
    const [k, v] = part.trim().split('=');
    const num = Number(v);
    if (!Number.isFinite(num)) continue;
    if (k === 'upload') result.uploadBytes = num;
    if (k === 'download') result.downloadBytes = num;
    if (k === 'total') result.totalBytes = num;
    if (k === 'expire') result.expireTimestamp = num;
  }
  return result;
}
