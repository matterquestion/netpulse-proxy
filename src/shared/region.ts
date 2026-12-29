export type RegionId = 'hk' | 'jp' | 'tw' | 'sg' | 'us' | 'kr' | 'eu' | 'other';

export interface RegionMeta {
  id: RegionId;
  label: string;
  flag: string;
  groupName: string;
}

export const REGIONS: Record<RegionId, RegionMeta> = {
  hk: { id: 'hk', label: '香港', flag: '🇭🇰', groupName: '🇭🇰 香港自动' },
  jp: { id: 'jp', label: '日本', flag: '🇯🇵', groupName: '🇯🇵 日本自动' },
  tw: { id: 'tw', label: '台湾', flag: '🇹🇼', groupName: '🇹🇼 台湾自动' },
  sg: { id: 'sg', label: '新加坡', flag: '🇸🇬', groupName: '🇸🇬 新加坡自动' },
  kr: { id: 'kr', label: '韩国', flag: '🇰🇷', groupName: '🇰🇷 韩国自动' },
  us: { id: 'us', label: '美国', flag: '🇺🇸', groupName: '🇺🇸 美国自动' },
  eu: { id: 'eu', label: '欧洲', flag: '🇪🇺', groupName: '🇪🇺 欧洲自动' },
  other: { id: 'other', label: '其他', flag: '🌐', groupName: '🌐 其他地区' }
};

export const REGION_ORDER: RegionId[] = ['hk', 'jp', 'tw', 'sg', 'kr', 'us', 'eu', 'other'];

export function detectNodeRegion(name: string, server = ''): RegionMeta {
  const text = `${name} ${server}`.toLowerCase();

  if (/香港|hong\s*kong|\bhk\b|hk\d|hkg|🇭🇰/.test(text)) return REGIONS.hk;
  if (/日本|东京|大阪|软银|japan|tokyo|osaka|\bjp\b|jp\d|nrt|kix|tyo|iij|softbank|🇯🇵/.test(text))
    return REGIONS.jp;
  if (/台湾|台北|高雄|taiwan|taipei|\btw\b|tpe|🇹🇼/.test(text)) return REGIONS.tw;
  if (/新加坡|狮城|singapore|\bsg\b|sgp|\bsin\b|🇸🇬/.test(text)) return REGIONS.sg;
  if (/韩国|首尔|korea|seoul|\bkr\b|icn|🇰🇷/.test(text)) return REGIONS.kr;
  if (
    /美国|洛杉矶|圣何塞|西雅图|美西|美东|纽约|硅谷|达拉斯|芝加哥|united\s*states|\busa?\b|los\s*angeles|san\s*jose|seattle|\blax\b|\bsjc\b|\bsea\b|\bnyc\b|\bla\b|🇺🇸/.test(
      text
    )
  )
    return REGIONS.us;
  if (
    /欧洲|德国|英国|荷兰|法国|法兰克福|伦敦|阿姆斯特丹|europe|germany|frankfurt|london|netherlands|amsterdam|france|paris|\bde\b|\buk\b|\bgb\b|\bnl\b|\bfr\b|🇪🇺|🇩🇪|🇬🇧|🇳🇱|🇫🇷/.test(
      text
    )
  )
    return REGIONS.eu;

  return REGIONS.other;
}
