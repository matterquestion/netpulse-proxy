import type { RefreshResult } from '../src/shared/subscriptions';
import { contextBridge, ipcRenderer } from 'electron';
import {
  ActiveConnection,
  AppSettings,
  AppStateSnapshot,
  ConnectivityReport,
  GeoIpInfo,
  LogEntry,
  NodeSourceType,
  ProxyMode,
  TrafficStats
} from '../src/shared/types';

export interface NetPulseApi {
  setVisibleTab?: (tab: 'dashboard' | 'nodes' | 'traffic' | 'settings' | 'logs' | null) => void;
  openVpnSettings?: () => Promise<void>;
  locateServers?: (hosts: string[]) => Promise<Record<string, import('../src/shared/types').ServerLocation>>;
  listAndroidApps?: () => Promise<import('../src/shared/types').AndroidApp[]>;
  readNetworkIndex?: () => Promise<Uint8Array>;
  getSnapshot: () => Promise<AppStateSnapshot>;
  getLogs: () => Promise<LogEntry[]>;
  clearLogs: () => Promise<void>;
  downloadCore: () => Promise<{ ok: boolean; error?: string }>;
  importCoreFile: () => Promise<{ ok: boolean; path?: string; error?: string }>;
  startCore: () => Promise<{ ok: boolean; error?: string }>;
  stopCore: () => Promise<{ ok: boolean; error?: string }>;
  setSystemProxy: (enabled: boolean) => Promise<{ ok: boolean; error?: string }>;
  setTunEnabled: (enabled: boolean) => Promise<{ ok: boolean; needsAdmin?: boolean; error?: string }>;
  relaunchAsAdmin: () => Promise<{ ok: boolean; error?: string }>;
  setMode: (mode: ProxyMode) => Promise<{ ok: boolean; error?: string }>;
  updateSettings: (partial: Partial<AppSettings>) => Promise<AppSettings>;
  addSubscriptionUrl: (payload: {
    name: string;
    url: string;
    sourceType: NodeSourceType;
  }) => Promise<{ ok: boolean; count?: number; error?: string }>;
  refreshSubscription: (id?: string) => Promise<RefreshResult>;
  deleteSubscription: (id: string) => Promise<{ ok: boolean }>;
  importRawNodes: (payload: {
    name: string;
    content: string;
    sourceType: NodeSourceType;
  }) => Promise<{ ok: boolean; count?: number; error?: string }>;
  deleteNode: (id: string) => Promise<{ ok: boolean }>;
  selectNode: (groupName: string, nodeName: string) => Promise<{ ok: boolean; error?: string }>;
  testNodeDelay: (nodeName: string) => Promise<{ delayMs: number | null }>;
  testAllNodes: () => Promise<{ results: Record<string, number | null>; fastestNode: string | null }>;
  probeNetwork: () => Promise<{
    proxyIp: GeoIpInfo | null;
    directIp: GeoIpInfo | null;
    connectivity: ConnectivityReport;
  }>;
  closeConnection: (id: string) => Promise<void>;
  closeAllConnections: () => Promise<void>;
  resetTrafficStats: () => Promise<void>;
  getGeneratedConfig: () => Promise<string>;
  onStateChange: (cb: (snapshot: AppStateSnapshot) => void) => () => void;
  onTrafficUpdate: (cb: (traffic: TrafficStats) => void) => () => void;
  onConnectionsUpdate: (cb: (connections: ActiveConnection[]) => void) => () => void;
  onLogEntry: (cb: (entry: LogEntry) => void) => () => void;
}

const api: NetPulseApi = {
  readNetworkIndex: () => ipcRenderer.invoke('netpulse:networkIndex'),
  getSnapshot: () => ipcRenderer.invoke('netpulse:getSnapshot'),
  getLogs: () => ipcRenderer.invoke('netpulse:getLogs'),
  clearLogs: () => ipcRenderer.invoke('netpulse:clearLogs'),
  downloadCore: () => ipcRenderer.invoke('netpulse:downloadCore'),
  importCoreFile: () => ipcRenderer.invoke('netpulse:importCoreFile'),
  startCore: () => ipcRenderer.invoke('netpulse:startCore'),
  stopCore: () => ipcRenderer.invoke('netpulse:stopCore'),
  setSystemProxy: (enabled) => ipcRenderer.invoke('netpulse:setSystemProxy', enabled),
  setTunEnabled: (enabled) => ipcRenderer.invoke('netpulse:setTunEnabled', enabled),
  relaunchAsAdmin: () => ipcRenderer.invoke('netpulse:relaunchAsAdmin'),
  setMode: (mode) => ipcRenderer.invoke('netpulse:setMode', mode),
  updateSettings: (partial) => ipcRenderer.invoke('netpulse:updateSettings', partial),
  addSubscriptionUrl: (payload) => ipcRenderer.invoke('netpulse:addSubscriptionUrl', payload),
  refreshSubscription: (id) => ipcRenderer.invoke('netpulse:refreshSubscription', id),
  deleteSubscription: (id) => ipcRenderer.invoke('netpulse:deleteSubscription', id),
  importRawNodes: (payload) => ipcRenderer.invoke('netpulse:importRawNodes', payload),
  deleteNode: (id) => ipcRenderer.invoke('netpulse:deleteNode', id),
  selectNode: (groupName, nodeName) => ipcRenderer.invoke('netpulse:selectNode', groupName, nodeName),
  testNodeDelay: (nodeName) => ipcRenderer.invoke('netpulse:testNodeDelay', nodeName),
  testAllNodes: () => ipcRenderer.invoke('netpulse:testAllNodes'),
  probeNetwork: () => ipcRenderer.invoke('netpulse:probeNetwork'),
  closeConnection: (id) => ipcRenderer.invoke('netpulse:closeConnection', id),
  closeAllConnections: () => ipcRenderer.invoke('netpulse:closeAllConnections'),
  resetTrafficStats: () => ipcRenderer.invoke('netpulse:resetTrafficStats'),
  getGeneratedConfig: () => ipcRenderer.invoke('netpulse:getGeneratedConfig'),
  onStateChange: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, data: AppStateSnapshot) => cb(data);
    ipcRenderer.on('netpulse:state', listener);
    return () => ipcRenderer.removeListener('netpulse:state', listener);
  },
  onTrafficUpdate: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, data: TrafficStats) => cb(data);
    ipcRenderer.on('netpulse:traffic', listener);
    return () => ipcRenderer.removeListener('netpulse:traffic', listener);
  },
  onConnectionsUpdate: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, data: ActiveConnection[]) => cb(data);
    ipcRenderer.on('netpulse:connections', listener);
    return () => ipcRenderer.removeListener('netpulse:connections', listener);
  },
  onLogEntry: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, data: LogEntry) => cb(data);
    ipcRenderer.on('netpulse:log', listener);
    return () => ipcRenderer.removeListener('netpulse:log', listener);
  }
};

contextBridge.exposeInMainWorld('netpulse', api);
