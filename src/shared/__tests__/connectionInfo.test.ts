import { readFileSync } from 'node:fs';
import { it, expect, describe } from 'vitest';
import { describeConnection, mapConnection, networkLookup } from '../connectionInfo';

const lookup = networkLookup(readFileSync('public/networks.bin'));
const base = { id: 'a', start: '', upload: 2, download: 8, rule: 'MATCH', chains: ['test', 'auto'] };

describe('connection information', () => {
  it('distinguishes website service, ASN and proxy chain', () => {
    const c = mapConnection({ ...base, metadata: {
      destinationIP: '1.1.1.1', network: 'udp', type: 'Socks5', host: 'api.openai.com'
    } });
    expect(describeConnection(c, lookup)).toMatchObject({
      company: expect.stringMatching(/cloudflare/i), asn: 'AS13335', service: 'OpenAI',
      route: '代理', chain: 'auto → test', protocol: 'UDP · Socks5'
    });
  });

  it('uses offline IPv4/IPv6 ranges and falls back to the direct remote IP', () => {
    for (const addr of ['8.8.8.8:443', '[2001:4860:4860::8888]:443', '::ffff:8.8.8.8']) {
      const c = mapConnection({ ...base, chains: ['DIRECT'], metadata: { remoteDestination: addr } });
      expect(describeConnection(c, lookup)).toMatchObject({ company: expect.stringMatching(/google/i), country: '美国', route: '直连' });
    }
  });

  it('never locates a site by the address of its proxy or a misleading domain suffix', () => {
    const c = mapConnection({ ...base, metadata: { host: 'notgoogle.com', remoteDestination: '8.8.8.8:443' } });
    expect(describeConnection(c, lookup)).toMatchObject({ country: '归属未知', service: undefined, company: '' });
  });

  it('does not give a national attribution to private or mapped addresses', () => {
    for (const addr of ['192.168.1.2', '10.10.0.7', 'fc00::4', '198.18.0.5']) {
      const c = mapConnection({ ...base, metadata: { destinationIP: addr, destinationGeoIP: ['CN'] } });
      expect(describeConnection(c, lookup).country).toMatch(/内网|映射地址/);
    }
  });

  it('retains kernel data when the index is missing', () => {
    const c = mapConnection({ ...base, metadata: { host: 'www.qq.com', destinationGeoIP: ['cn'], destinationIPASN: 'AS123' } });
    expect(describeConnection(c)).toMatchObject({ company: 'AS123', country: '中国', service: '腾讯' });
  });

  it('uses a recognizable network name for an address-only ASN description', () => {
    const c = mapConnection({ ...base, metadata: { destinationIP: '119.29.29.29' } });
    expect(describeConnection(c, lookup)).toMatchObject({ company: '腾讯', country: '中国' });
  });
});
