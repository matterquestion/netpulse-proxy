import http from 'http';
import https from 'https';
import tls from 'tls';
import {
  ConnectivityReport,
  ConnectivityTargetResult,
  GeoIpInfo
} from '../src/shared/types';

interface HttpResponseResult {
  statusCode: number;
  body: string;
  headers: http.IncomingHttpHeaders;
  latencyMs: number;
}

/**
 * Performs an HTTP(S) GET either directly or routed through the local HTTP CONNECT proxy.
 */
export function httpGetFlexible(
  targetUrl: string,
  options: { proxyPort?: number | null; timeoutMs?: number; headers?: Record<string, string> } = {}
): Promise<HttpResponseResult> {
  const timeoutMs = options.timeoutMs ?? 8000;
  const startedAt = Date.now();
  const parsed = new URL(targetUrl);
  const isHttps = parsed.protocol === 'https:';
  const defaultPort = isHttps ? 443 : 80;
  const targetPort = Number(parsed.port || defaultPort);
  const reqHeaders: Record<string, string> = {
    'User-Agent': 'NetPulseProxy/1.0',
    Accept: '*/*',
    Connection: 'close',
    ...(options.headers || {})
  };

  if (!options.proxyPort) {
    return new Promise((resolve, reject) => {
      const mod = isHttps ? https : http;
      const req = mod.request(
        {
          hostname: parsed.hostname,
          port: targetPort,
          path: parsed.pathname + parsed.search,
          method: 'GET',
          headers: reqHeaders,
          timeout: timeoutMs
        },
        (res) => {
          if (
            res.statusCode &&
            res.statusCode >= 300 &&
            res.statusCode < 400 &&
            res.headers.location &&
            res.headers.location.startsWith('http')
          ) {
            res.resume();
            httpGetFlexible(res.headers.location, options).then(resolve, reject);
            return;
          }
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            resolve({
              statusCode: res.statusCode || 0,
              body: Buffer.concat(chunks).toString('utf8'),
              headers: res.headers,
              latencyMs: Date.now() - startedAt
            });
          });
        }
      );
      req.on('error', reject);
      req.on('timeout', () => req.destroy(new Error('Request timeout')));
      req.end();
    });
  }

  const proxyPort = options.proxyPort;

  // Plain HTTP through HTTP proxy
  if (!isHttps) {
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: proxyPort,
          path: targetUrl,
          method: 'GET',
          headers: { ...reqHeaders, Host: parsed.host },
          timeout: timeoutMs
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            resolve({
              statusCode: res.statusCode || 0,
              body: Buffer.concat(chunks).toString('utf8'),
              headers: res.headers,
              latencyMs: Date.now() - startedAt
            });
          });
        }
      );
      req.on('error', reject);
      req.on('timeout', () => req.destroy(new Error('Proxy HTTP timeout')));
      req.end();
    });
  }

  // HTTPS through HTTP CONNECT tunnel
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (err?: Error, value?: HttpResponseResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(value!);
    };

    const connectReq = http.request({
      hostname: '127.0.0.1',
      port: proxyPort,
      method: 'CONNECT',
      path: `${parsed.hostname}:${targetPort}`
    });

    const timer = setTimeout(() => {
      connectReq.destroy();
      done(new Error('Proxy CONNECT timeout'));
    }, timeoutMs);

    connectReq.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        done(new Error(`Proxy CONNECT failed (${res.statusCode})`));
        return;
      }

      const tlsSocket = tls.connect({
        socket,
        servername: parsed.hostname
      });

      const httpsReq = https.request(
        {
          hostname: parsed.hostname,
          port: targetPort,
          path: parsed.pathname + parsed.search,
          method: 'GET',
          headers: reqHeaders,
          createConnection: () => tlsSocket
        },
        (httpsRes) => {
          const chunks: Buffer[] = [];
          httpsRes.on('data', (c: Buffer) => chunks.push(c));
          httpsRes.on('end', () => {
            done(undefined, {
              statusCode: httpsRes.statusCode || 0,
              body: Buffer.concat(chunks).toString('utf8'),
              headers: httpsRes.headers,
              latencyMs: Date.now() - startedAt
            });
          });
        }
      );

      httpsReq.on('error', (err) => done(err));
      httpsReq.end();
    });

    connectReq.on('error', (err) => done(err));
    connectReq.end();
  });
}

export async function probeGeoIp(viaProxy: boolean, proxyPort?: number | null): Promise<GeoIpInfo> {
  const checkedAt = Date.now();
  const effectivePort = viaProxy ? proxyPort : null;

  const providers: Array<{
    url: string;
    parse: (json: Record<string, unknown>) => Omit<GeoIpInfo, 'checkedAt' | 'viaProxy'> | null;
  }> = [
    {
      url: 'https://ipwho.is/',
      parse: (d) => {
        if (d.success === false || !d.ip) return null;
        const conn = (d.connection || {}) as Record<string, unknown>;
        return {
          ip: String(d.ip),
          country: String(d.country || ''),
          countryCode: String(d.country_code || ''),
          region: String(d.region || ''),
          city: String(d.city || ''),
          isp: String(conn.isp || conn.org || ''),
          asn: conn.asn ? `AS${conn.asn}` : undefined,
          org: String(conn.org || '')
        };
      }
    },
    {
      url: 'http://ip-api.com/json/?lang=zh-CN',
      parse: (d) => {
        if (d.status !== 'success' || !d.query) return null;
        return {
          ip: String(d.query),
          country: String(d.country || ''),
          countryCode: String(d.countryCode || ''),
          region: String(d.regionName || ''),
          city: String(d.city || ''),
          isp: String(d.isp || d.org || ''),
          asn: String(d.as || ''),
          org: String(d.org || '')
        };
      }
    },
    {
      url: 'https://ipinfo.io/json',
      parse: (d) => {
        if (!d.ip) return null;
        return {
          ip: String(d.ip),
          country: String(d.country || ''),
          countryCode: String(d.country || ''),
          region: String(d.region || ''),
          city: String(d.city || ''),
          isp: String(d.org || ''),
          org: String(d.org || '')
        };
      }
    }
  ];

  let lastError = '无法获取出口 IP 信息';
  for (const provider of providers) {
    try {
      const res = await httpGetFlexible(provider.url, {
        proxyPort: effectivePort,
        timeoutMs: 7000
      });
      if (res.statusCode >= 200 && res.statusCode < 300) {
        const json = JSON.parse(res.body) as Record<string, unknown>;
        const parsed = provider.parse(json);
        if (parsed) {
          return { ...parsed, checkedAt, viaProxy };
        }
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  }

  return {
    ip: '--',
    country: '检测失败',
    countryCode: '',
    region: '',
    city: '',
    isp: '',
    checkedAt,
    viaProxy,
    error: lastError
  };
}

export async function probeConnectivity(proxyPort: number | null): Promise<ConnectivityReport> {
  const specs: Array<{ id: string; name: string; url: string; viaProxy: boolean }> = [
    {
      id: 'google',
      name: 'Google',
      url: 'https://www.gstatic.com/generate_204',
      viaProxy: true
    },
    {
      id: 'github',
      name: 'GitHub',
      url: 'https://api.github.com/zen',
      viaProxy: true
    },
    {
      id: 'openai',
      name: 'OpenAI / ChatGPT',
      url: 'https://chatgpt.com/cdn-cgi/trace',
      viaProxy: true
    },
    {
      id: 'claude',
      name: 'Claude / Anthropic',
      url: 'https://claude.ai/cdn-cgi/trace',
      viaProxy: true
    },
    {
      id: 'youtube',
      name: 'YouTube',
      url: 'https://www.youtube.com/generate_204',
      viaProxy: true
    },
    {
      id: 'cn_direct',
      name: '国内直连 (Baidu)',
      url: 'https://www.baidu.com/favicon.ico',
      viaProxy: false
    }
  ];

  const targets: ConnectivityTargetResult[] = await Promise.all(
    specs.map(async (spec) => {
      if (spec.viaProxy && !proxyPort) {
        return {
          ...spec,
          reachable: false,
          latencyMs: null,
          error: '代理内核未运行'
        };
      }
      try {
        const res = await httpGetFlexible(spec.url, {
          proxyPort: spec.viaProxy ? proxyPort : null,
          timeoutMs: 6500
        });
        const reachable = res.statusCode > 0 && res.statusCode < 500;
        return {
          ...spec,
          reachable,
          latencyMs: res.latencyMs,
          statusCode: res.statusCode
        };
      } catch (err) {
        return {
          ...spec,
          reachable: false,
          latencyMs: null,
          error: err instanceof Error ? err.message : String(err)
        };
      }
    })
  );

  const proxyReachable = targets.some((t) => t.viaProxy && t.reachable);
  const directReachable = targets.some((t) => !t.viaProxy && t.reachable);

  return {
    checkedAt: Date.now(),
    proxyReachable,
    directReachable,
    targets
  };
}
