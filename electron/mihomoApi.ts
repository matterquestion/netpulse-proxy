import { mapConnection, type ConnectionReport } from '../src/shared/connectionInfo';
import http from 'http';
import WebSocket from 'ws';
import { ActiveConnection, ProxyGroupState, ProxyMode } from '../src/shared/types';

export interface MihomoTrafficTick {
  up: number;
  down: number;
}

export interface MihomoConnectionsSnapshot {
  downloadTotal: number;
  uploadTotal: number;
  connections: ActiveConnection[];
}

export class MihomoApiClient {
  private port: number;
  private secret: string;
  private trafficWs: WebSocket | null = null;
  private connectionsWs: WebSocket | null = null;

  constructor(port: number, secret: string) {
    this.port = port;
    this.secret = secret;
  }

  public updateEndpoint(port: number, secret: string): void {
    this.port = port;
    this.secret = secret;
  }

  private request<T = unknown>(
    method: string,
    endpoint: string,
    body?: unknown,
    timeoutMs = 6000
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      const payload = body !== undefined ? JSON.stringify(body) : undefined;
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: this.port,
          path: endpoint,
          method,
          timeout: timeoutMs,
          headers: {
            Authorization: `Bearer ${this.secret}`,
            ...(payload
              ? {
                  'Content-Type': 'application/json',
                  'Content-Length': Buffer.byteLength(payload)
                }
              : {})
          }
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            if ((res.statusCode || 500) >= 400) {
              reject(new Error(`Mihomo API ${res.statusCode}: ${text.slice(0, 200)}`));
              return;
            }
            if (!text.trim()) {
              resolve(undefined as T);
              return;
            }
            try {
              resolve(JSON.parse(text) as T);
            } catch {
              resolve(text as T);
            }
          });
        }
      );

      req.on('error', reject);
      req.on('timeout', () => {
        req.destroy(new Error('Mihomo API request timed out'));
      });
      if (payload) req.write(payload);
      req.end();
    });
  }

  public async getVersion(): Promise<string> {
    const res = await this.request<{ version?: string }>('GET', '/version', undefined, 2500);
    return res?.version || 'unknown';
  }

  public async getProxies(): Promise<{
    groups: ProxyGroupState[];
    delays: Record<string, number | null>;
  }> {
    const res = await this.request<{
      proxies: Record<
        string,
        {
          name: string;
          type: string;
          now?: string;
          all?: string[];
          history?: Array<{ delay?: number }>;
        }
      >;
    }>('GET', '/proxies');

    const groups: ProxyGroupState[] = [];
    const delays: Record<string, number | null> = {};

    for (const [name, info] of Object.entries(res.proxies || {})) {
      if (Array.isArray(info.all) && info.all.length > 0 && name !== 'GLOBAL') {
        groups.push({
          name: info.name || name,
          type: info.type,
          now: info.now || info.all[0] || '',
          all: info.all
        });
      }
      if (Array.isArray(info.history) && info.history.length > 0) {
        const last = info.history[info.history.length - 1];
        if (typeof last?.delay === 'number') {
          delays[name] = last.delay > 0 ? last.delay : null;
        }
      }
    }

    return { groups, delays };
  }

  public async selectProxy(groupName: string, nodeName: string): Promise<void> {
    await this.request('PUT', `/proxies/${encodeURIComponent(groupName)}`, { name: nodeName });
  }

  public async testProxyDelay(
    nodeName: string,
    testUrl: string,
    timeoutMs = 5000
  ): Promise<number | null> {
    try {
      const url = `/proxies/${encodeURIComponent(nodeName)}/delay?timeout=${timeoutMs}&url=${encodeURIComponent(testUrl)}`;
      const res = await this.request<{ delay?: number }>('GET', url, undefined, timeoutMs + 1500);
      return typeof res?.delay === 'number' && res.delay > 0 ? res.delay : null;
    } catch {
      return null;
    }
  }

  public async patchConfig(patch: {
    mode?: ProxyMode;
    'allow-lan'?: boolean;
    tun?: { enable: boolean };
  }): Promise<void> {
    await this.request('PATCH', '/configs', patch);
  }

  public async reloadConfig(configPath: string): Promise<void> {
    await this.request('PUT', '/configs?force=true', { path: configPath });
  }

  public async closeConnection(id: string): Promise<void> {
    await this.request('DELETE', `/connections/${encodeURIComponent(id)}`);
  }

  public async closeAllConnections(): Promise<void> {
    await this.request('DELETE', '/connections');
  }

  public startStreams(
    onTraffic: (tick: MihomoTrafficTick) => void,
    onConnections: (snapshot: MihomoConnectionsSnapshot) => void
  ): void {
    this.stopStreams();

    const wsHeaders = { Authorization: `Bearer ${this.secret}` };

    this.trafficWs = new WebSocket(`ws://127.0.0.1:${this.port}/traffic`, { headers: wsHeaders });
    this.trafficWs.on('message', (raw) => {
      try {
        const data = JSON.parse(raw.toString()) as MihomoTrafficTick;
        onTraffic({ up: Number(data.up || 0), down: Number(data.down || 0) });
      } catch {
        // Ignore malformed frame
      }
    });
    this.trafficWs.on('error', () => {
      // Closed cleanly on core stop
    });

    this.connectionsWs = new WebSocket(`ws://127.0.0.1:${this.port}/connections`, {
      headers: wsHeaders
    });
    this.connectionsWs.on('message', (raw) => {
      try {
        const data = JSON.parse(raw.toString()) as ConnectionReport;

        const connections: ActiveConnection[] = (data.connections || []).slice(0, 150).map(mapConnection);

        onConnections({
          downloadTotal: Number(data.downloadTotal || 0),
          uploadTotal: Number(data.uploadTotal || 0),
          connections
        });
      } catch {
        // Ignore malformed frame
      }
    });
    this.connectionsWs.on('error', () => {
      // Ignore
    });
  }

  public stopStreams(): void {
    if (this.trafficWs) {
      try {
        this.trafficWs.close();
      } catch {
        // Ignore
      }
      this.trafficWs = null;
    }
    if (this.connectionsWs) {
      try {
        this.connectionsWs.close();
      } catch {
        // Ignore
      }
      this.connectionsWs = null;
    }
  }
}
