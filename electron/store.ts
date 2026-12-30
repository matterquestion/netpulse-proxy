import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  AppSettings,
  DailyTrafficPoint,
  PROXY_GROUPS,
  ProxyNode,
  SubscriptionSource
} from '../src/shared/types';
import { todayKey } from '../src/shared/format';

export interface PersistedData {
  settings: AppSettings;
  subscriptions: SubscriptionSource[];
  nodes: ProxyNode[];
  selectedGroup: string;
  selectedNode: string;
  totalUploadBytes: number;
  totalDownloadBytes: number;
  dailyHistory: DailyTrafficPoint[];
}

function createDefaultSettings(): AppSettings {
  return {
    mixedPort: 7897,
    apiPort: 9097,
    apiSecret: crypto.randomBytes(12).toString('hex'),
    mode: 'rule',
    allowLan: false,
    systemProxyEnabled: false,
    tunEnabled: false,
    autoConnectOnLaunch: false,
    autoTestIntervalSec: 300,
    testUrl: 'http://www.gstatic.com/generate_204',
    customCorePath: '',
    customRules: []
  };
}

export class AppStore {
  private readonly filePath: string;
  private data: PersistedData;
  private saveTimer: NodeJS.Timeout | null = null;

  constructor(baseDir: string) {
    fs.mkdirSync(baseDir, { recursive: true });
    this.filePath = path.join(baseDir, 'netpulse-store.json');
    this.data = this.load();
  }

  private load(): PersistedData {
    const defaults: PersistedData = {
      settings: createDefaultSettings(),
      subscriptions: [],
      nodes: [],
      selectedGroup: PROXY_GROUPS.MAIN,
      selectedNode: PROXY_GROUPS.AUTO,
      totalUploadBytes: 0,
      totalDownloadBytes: 0,
      dailyHistory: []
    };

    if (!fs.existsSync(this.filePath)) {
      return defaults;
    }

    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<PersistedData>;
      return {
        settings: { ...defaults.settings, ...(raw.settings || {}) },
        subscriptions: Array.isArray(raw.subscriptions) ? raw.subscriptions : [],
        nodes: Array.isArray(raw.nodes) ? raw.nodes : [],
        selectedGroup: raw.selectedGroup || defaults.selectedGroup,
        selectedNode: raw.selectedNode || defaults.selectedNode,
        totalUploadBytes: Number(raw.totalUploadBytes || 0),
        totalDownloadBytes: Number(raw.totalDownloadBytes || 0),
        dailyHistory: Array.isArray(raw.dailyHistory) ? raw.dailyHistory : []
      };
    } catch {
      return defaults;
    }
  }

  public getData(): PersistedData {
    return this.data;
  }

  public updateSettings(partial: Partial<AppSettings>): AppSettings {
    this.data.settings = { ...this.data.settings, ...partial };
    this.saveNow();
    return this.data.settings;
  }

  public replaceCatalog(subscriptions: SubscriptionSource[], nodes: ProxyNode[]): void {
    this.data.subscriptions = subscriptions;
    this.data.nodes = nodes;
    this.saveNow();
  }

  public setSubscriptions(subs: SubscriptionSource[]): void {
    this.data.subscriptions = subs;
    this.saveNow();
  }

  public setNodes(nodes: ProxyNode[]): void {
    this.data.nodes = nodes;
    this.saveNow();
  }

  public setSelection(group: string, node: string): void {
    this.data.selectedGroup = group;
    this.data.selectedNode = node;
    this.saveNow();
  }

  public addTrafficDelta(upBytes: number, downBytes: number): void {
    if (upBytes <= 0 && downBytes <= 0) return;
    this.data.totalUploadBytes += upBytes;
    this.data.totalDownloadBytes += downBytes;

    const today = todayKey();
    let entry = this.data.dailyHistory.find((d) => d.date === today);
    if (!entry) {
      entry = { date: today, uploadBytes: 0, downloadBytes: 0 };
      this.data.dailyHistory.push(entry);
      if (this.data.dailyHistory.length > 30) {
        this.data.dailyHistory = this.data.dailyHistory.slice(-30);
      }
    }
    entry.uploadBytes += upBytes;
    entry.downloadBytes += downBytes;
    this.scheduleSave();
  }

  public getTodayTraffic(): { uploadBytes: number; downloadBytes: number } {
    const today = todayKey();
    const entry = this.data.dailyHistory.find((d) => d.date === today);
    return entry
      ? { uploadBytes: entry.uploadBytes, downloadBytes: entry.downloadBytes }
      : { uploadBytes: 0, downloadBytes: 0 };
  }

  public resetTrafficStats(): void {
    this.data.totalUploadBytes = 0;
    this.data.totalDownloadBytes = 0;
    this.data.dailyHistory = [];
    this.saveNow();
  }

  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveNow();
    }, 3000);
  }

  public saveNow(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    try {
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch {
      // Ignore write failures during shutdown
    }
  }
}
