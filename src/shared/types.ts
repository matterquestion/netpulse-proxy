export type ProxyProtocol = 'ss' | 'vmess' | 'vless' | 'trojan' | 'hysteria2' | 'tuic';

export type ProxyMode = 'rule' | 'global' | 'direct';

export type NodeSourceType = 'jms' | 'subscription' | 'vps';

export interface ProxyNode {
  id: string;
  name: string;
  protocol: ProxyProtocol;
  server: string;
  port: number;
  sourceId: string;
  sourceName: string;
  sourceType: NodeSourceType;
  /** Raw Mihomo-compatible proxy object */
  mihomoConfig: Record<string, unknown>;
  delayMs?: number | null;
  delayKind?: 'url' | 'tcp';
  lastTestedAt?: number;
}

export interface SubscriptionSource {
  id: string;
  name: string;
  url: string;
  sourceType: NodeSourceType;
  nodeCount: number;
  updatedAt?: number;
  lastError?: string | null;
  /** Optional usage info parsed from Subscription-Userinfo header */
  uploadBytes?: number;
  downloadBytes?: number;
  totalBytes?: number;
  expireTimestamp?: number;
}

export interface CustomRuleItem {
  id: string;
  pattern: string;
  type: 'DOMAIN-SUFFIX' | 'DOMAIN-KEYWORD' | 'DOMAIN' | 'IP-CIDR';
  target: 'PROXY' | 'DIRECT' | 'AI' | 'REJECT';
}

export interface AndroidApp {
  packageName: string;
  label: string;
  uid?: number;
  supportsUidRouting?: boolean;
}

export interface AppRouting {
  scope: 'all' | 'include' | 'exclude' | 'mixed';
  // In mixed mode packages bypass the VPN. proxyPackages use its dedicated inbound.
  proxyPackages?: string[];
  packages: string[];
  forceProxy: boolean;
}

export interface AppSettings {
  mixedPort: number;
  apiPort: number;
  apiSecret: string;
  mode: ProxyMode;
  allowLan: boolean;
  systemProxyEnabled: boolean;
  tunEnabled: boolean;
  appRouting?: AppRouting;
  autoConnectOnLaunch: boolean;
  autoTestIntervalSec: number;
  powerSaving?: boolean;
  cnRoute?: 'DIRECT' | 'PROXY';
  defaultRoute?: 'DIRECT' | 'PROXY';
  directDns?: 'auto' | 'alidns' | 'dnspod';
  testUrl: string;
  customCorePath: string;
  customRules: CustomRuleItem[];
}

export interface DailyTrafficPoint {
  date: string; // YYYY-MM-DD
  uploadBytes: number;
  downloadBytes: number;
}

export interface AppUsage {
  owner: ConnectionOwner;
  upload: number;
  download: number;
}

export interface TrafficStats {
  appUsage?: AppUsage[];
  upSpeedBps: number;
  downSpeedBps: number;
  sessionUploadBytes: number;
  sessionDownloadBytes: number;
  todayUploadBytes: number;
  todayDownloadBytes: number;
  totalUploadBytes: number;
  totalDownloadBytes: number;
  activeConnections: number;
  dailyHistory: DailyTrafficPoint[];
}

export interface GeoIpInfo {
  ip: string;
  country: string;
  countryCode: string;
  region: string;
  city: string;
  isp: string;
  asn?: string;
  org?: string;
  checkedAt: number;
  viaProxy: boolean;
  error?: string;
}

export interface ConnectivityTargetResult {
  id: string;
  name: string;
  url: string;
  viaProxy: boolean;
  reachable: boolean;
  latencyMs: number | null;
  statusCode?: number;
  error?: string;
}

export interface ConnectivityReport {
  checkedAt: number;
  proxyReachable: boolean;
  directReachable: boolean;
  targets: ConnectivityTargetResult[];
}

export interface CoreStatus {
  installed: boolean;
  running: boolean;
  corePath: string;
  version: string | null;
  geoipInstalled: boolean;
  isAdmin: boolean;
  platform: 'windows' | 'android' | 'web';
  lastError: string | null;
  downloading: boolean;
  downloadProgress: number;
  downloadMessage: string;
}

export interface ProxyGroupState {
  name: string;
  type: string;
  now: string;
  all: string[];
}

export interface ConnectionOwner {
  uid: number;
  label: string;
  packages?: string[];
}

export interface ServerLocation {
  ip: string;
  countryCode: string;
}

export interface ActiveConnection {
  owner?: ConnectionOwner;
  id: string;
  host: string;
  dstIp: string;
  dstPort: string;
  network: string;
  inbound?: string;
  countryCode?: string;
  ipAsn?: string;
  rule: string;
  chains: string[];
  upload: number;
  download: number;
  start: string;
}

export interface LogEntry {
  id: string;
  time: string;
  level: 'info' | 'warn' | 'error' | 'debug';
  source: 'core' | 'app';
  message: string;
}

export interface AppStateSnapshot {
  core: CoreStatus;
  settings: AppSettings;
  subscriptions: SubscriptionSource[];
  nodes: ProxyNode[];
  groups: ProxyGroupState[];
  selectedGroup: string;
  selectedNode: string;
  traffic: TrafficStats;
  proxyIp: GeoIpInfo | null;
  checkingExit?: boolean;
  directIp: GeoIpInfo | null;
  connectivity: ConnectivityReport | null;
}

export const PROXY_GROUPS = {
  MAIN: '🚀 节点选择',
  AUTO: '⚡ 自动测速',
  FALLBACK: '🛡️ 故障切换',
  AI: '🤖 AI 专用'
} as const;
