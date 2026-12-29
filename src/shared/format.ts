export function formatBytes(bytes: number, decimals = 1): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const k = 1024;
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), units.length - 1);
  const val = bytes / Math.pow(k, i);
  return `${val.toFixed(i === 0 ? 0 : decimals)} ${units[i]}`;
}

export function formatSpeed(bytesPerSec: number): string {
  return `${formatBytes(bytesPerSec)}/s`;
}

export function formatDelay(delayMs: number | null | undefined): string {
  if (delayMs === undefined) return '未测';
  if (delayMs === null || delayMs <= 0) return '超时';
  return `${Math.round(delayMs)} ms`;
}

export function delayColorClass(delayMs: number | null | undefined): string {
  if (delayMs === undefined) return 'text-slate-400';
  if (delayMs === null || delayMs <= 0) return 'text-rose-400';
  if (delayMs <= 90) return 'text-emerald-400';
  if (delayMs <= 190) return 'text-amber-400';
  return 'text-orange-400';
}

export function countryCodeToFlag(code: string | undefined): string {
  if (!code || code.length !== 2) return '🌐';
  const upper = code.toUpperCase();
  const points = [...upper].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65);
  return String.fromCodePoint(...points);
}

export function todayKey(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
