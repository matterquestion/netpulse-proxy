import { describe, expect, it } from 'vitest';
import { groupAppTraffic, policyLabel } from '../appTraffic';
import type { ActiveConnection, AppSettings } from '../types';

const browser = {uid:10012,label:'浏览器',packages:['org.browser']};
const music = {uid:10015,label:'音乐',packages:['org.player']};
const totals = [{owner:browser,upload:10000,download:74000},{owner:music,upload:12,download:130}];
function row(id:string, route:string, owner=browser) {
  return {id, owner, upload:3, download:10, route, host:'shared.example'} as ActiveConnection & {route:string};
}
describe('Grouped traffic', () => {
  it('counts both paths of one UID, preserving its full native totals across repeated polls and closures', () => {
    const rows = [row('a','代理'),row('b','直连'),row('c','代理',music)];
    for (let i=0;i<2;i++) {
      const result=groupAppTraffic(rows,totals,'','全部');
      expect(result).toHaveLength(2);
      expect(result.find(g=>g.owner.uid===browser.uid)).toMatchObject({upload:10000,download:74000,direct:1,proxy:1});
    }
    const closed = groupAppTraffic([],totals,'browser','全部');
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({rows:[],upload:10000,download:74000});
    expect(groupAppTraffic([],totals,'','代理')).toHaveLength(0);
    expect(groupAppTraffic([rows[0]],totals,'shared','代理')[0].download).toBe(74000);
  });
  it('falls back to live bytes only on older systems and does not count unknown owners as another app', () => {
    const unknown = {...row('u','直连'),owner:undefined};
    const result = groupAppTraffic([row('a','代理'),row('b','代理'),unknown],undefined,'','全部');
    expect(result).toHaveLength(2);
    expect(result.find(g=>g.owner.uid===browser.uid)).toMatchObject({upload:6,download:20});
    expect(result.find(g=>g.owner.uid===-1)?.download).toBe(10);
  });
  it('distinguishes policy from the current path', () => {
    const settings = {tunEnabled:true, mode:'rule',
      appRouting:{scope:'mixed',packages:['org.player'],proxyPackages:['org.browser'],forceProxy:false}} as AppSettings;
    expect(policyLabel(settings,browser)).toBe('强制代理');
    expect(policyLabel(settings,music)).toBe('强制直连');
    expect(policyLabel(settings,{uid:1,label:'Test',packages:['org.other']})).toBe('按规则');
    expect(policyLabel({...settings,appRouting:undefined,mode:'global'},browser)).toBe('全局代理');
  });
});
