import { describe, expect, it } from 'vitest';
import yaml from 'js-yaml';
import { buildMihomoConfigYaml } from '../configBuilder';
import { detectNodeRegion } from '../region';
import { parseProxyInput, parseSubscriptionUserInfo } from '../uriParser';
import { AppSettings, PROXY_GROUPS } from '../types';

function b64(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64');
}

describe('uriParser', () => {
  it('parses JMS-style Base64 subscription with legacy SS and VMess nodes', () => {
    const legacySs = `ss://${b64('aes-256-gcm:my-secret-pass@198.51.100.10:44312')}#${encodeURIComponent('JMS LA s3 CN2 GIA')}`;
    const vmessPayload = b64(
      JSON.stringify({
        v: '2',
        ps: 'JMS LA s4 VMess',
        add: '198.51.100.11',
        port: '44313',
        id: '11111111-2222-3333-4444-555555555555',
        aid: '0',
        net: 'tcp',
        type: 'none',
        tls: ''
      })
    );
    const jmsSubBody = b64(`${legacySs}\nvmess://${vmessPayload}\n`);

    const nodes = parseProxyInput(jmsSubBody, 'sub_jms', 'JMS LA', 'jms');
    expect(nodes).toHaveLength(2);
    expect(nodes[0].protocol).toBe('ss');
    expect(nodes[0].name).toBe('JMS LA s3 CN2 GIA');
    expect(nodes[0].server).toBe('198.51.100.10');
    expect(nodes[0].port).toBe(44312);
    expect(nodes[0].mihomoConfig.cipher).toBe('aes-256-gcm');

    expect(nodes[1].protocol).toBe('vmess');
    expect(nodes[1].name).toBe('JMS LA s4 VMess');
    expect(nodes[1].mihomoConfig.uuid).toBe('11111111-2222-3333-4444-555555555555');
  });

  it('parses self-hosted VPS VLESS Reality, Trojan, and Hysteria2 URIs', () => {
    const raw = [
      'vless://aaaa1111-bbbb-cccc-dddd-eeeeffff0001@jp.myvps.example:443?encryption=none&flow=xtls-rprx-vision&security=reality&sni=www.microsoft.com&fp=chrome&pbk=PUBKEY123&sid=abcd&type=tcp#JP-VPS-Reality',
      'trojan://pass123@hk.myvps.example:443?sni=hk.myvps.example&type=tcp#HK-VPS-Trojan',
      'hy2://hy2pass@sg.myvps.example:8443?sni=sg.myvps.example&insecure=1#SG-VPS-Hy2'
    ].join('\n');

    const nodes = parseProxyInput(raw, 'vps_1', '独立 VPS', 'vps');
    expect(nodes).toHaveLength(3);
    expect(nodes[0].protocol).toBe('vless');
    expect(nodes[0].mihomoConfig.flow).toBe('xtls-rprx-vision');
    expect((nodes[0].mihomoConfig['reality-opts'] as Record<string, string>)['public-key']).toBe(
      'PUBKEY123'
    );
    expect(nodes[1].protocol).toBe('trojan');
    expect(nodes[2].protocol).toBe('hysteria2');
    expect(nodes[2].mihomoConfig['skip-cert-verify']).toBe(true);
  });

  it('parses Clash YAML subscriptions and deduplicates names', () => {
    const clashYaml = `
proxies:
  - name: Tokyo GIA
    type: ss
    server: 1.2.3.4
    port: 8388
    cipher: aes-256-gcm
    password: secret
  - name: Tokyo GIA
    type: trojan
    server: 5.6.7.8
    port: 443
    password: secret
`;
    const nodes = parseProxyInput(clashYaml, 'sub_yaml', 'YAML Sub', 'subscription');
    expect(nodes).toHaveLength(2);
    expect(nodes[0].name).toBe('Tokyo GIA');
    expect(nodes[1].name).toBe('Tokyo GIA #2');
  });

  it('parses Subscription-Userinfo header', () => {
    const info = parseSubscriptionUserInfo('upload=1024; download=2048; total=1073741824; expire=1900000000');
    expect(info.uploadBytes).toBe(1024);
    expect(info.downloadBytes).toBe(2048);
    expect(info.totalBytes).toBe(1073741824);
    expect(info.expireTimestamp).toBe(1900000000);
  });
});

describe('configBuilder', () => {
  it('generates valid Mihomo YAML with auto-test, fallback, AI VPS priority, and split routing', () => {
    const jmsNodes = parseProxyInput(
      `ss://${b64('aes-256-gcm:pass@1.1.1.1:8888')}#JMS-Node`,
      'sub1',
      'JMS',
      'jms'
    );
    const vpsNodes = parseProxyInput(
      'vless://aaaa1111-bbbb-cccc-dddd-eeeeffff0001@2.2.2.2:443?security=reality&pbk=KEY&sid=11&sni=example.com#My-VPS',
      'vps1',
      'VPS',
      'vps'
    );

    const settings: AppSettings = {
      mixedPort: 7897,
      apiPort: 9097,
      apiSecret: 'test-secret',
      mode: 'rule',
      allowLan: true,
      systemProxyEnabled: true,
      tunEnabled: false,
      autoConnectOnLaunch: false,
      autoTestIntervalSec: 300,
      testUrl: 'http://www.gstatic.com/generate_204',
      customCorePath: '',
      customRules: [
        { id: 'r1', type: 'DOMAIN-SUFFIX', pattern: 'internal.corp', target: 'DIRECT' }
      ]
    };

    const output = buildMihomoConfigYaml({
      nodes: [...jmsNodes, ...vpsNodes],
      settings,
      hasGeoipDb: true,
      hasGeositeDb: true,
      tunAvailable: true
    });

    const doc = yaml.load(output) as Record<string, unknown>;
    expect(doc['mixed-port']).toBe(7897);
    expect(doc['allow-lan']).toBe(true);
    expect(doc.mode).toBe('rule');

    const groups = doc['proxy-groups'] as Array<{ name: string; type: string; proxies: string[] }>;
    const main = groups.find((g) => g.name === PROXY_GROUPS.MAIN);
    const ai = groups.find((g) => g.name === PROXY_GROUPS.AI);
    expect(main?.proxies).toContain(PROXY_GROUPS.AUTO);
    expect(main?.proxies).toContain(PROXY_GROUPS.FALLBACK);
    // Dedicated VPS node should be first in AI group
    expect(ai?.proxies[0]).toBe('My-VPS');

    const rules = doc.rules as string[];
    expect(rules[0]).toBe('DOMAIN-SUFFIX,internal.corp,DIRECT');
    expect(rules).toContain('GEOSITE,cn,DIRECT');
    expect(rules).toContain('GEOIP,CN,DIRECT,no-resolve');
    expect(rules[rules.length - 1]).toBe(`MATCH,${PROXY_GROUPS.MAIN}`);
  });

  it('detects regions and creates regional url-test groups automatically', () => {
    expect(detectNodeRegion('JMS LA s3 CN2 GIA', 'c1s3.jamjams.net').id).toBe('us');
    expect(detectNodeRegion('Tokyo Softbank JP01', 'jp.example.com').id).toBe('jp');
    expect(detectNodeRegion('香港 GIA 01', 'hk.example.com').id).toBe('hk');
    expect(detectNodeRegion('Singapore Direct', 'sg.example.com').id).toBe('sg');

    const nodes = parseProxyInput(
      [
        `ss://${b64('aes-256-gcm:p@1.1.1.1:8888')}#JMS-LA-CN2`,
        `ss://${b64('aes-256-gcm:p@2.2.2.2:8888')}#Tokyo-JP-VPS`
      ].join('\n'),
      'mix',
      'Mix',
      'jms'
    );
    const settings: AppSettings = {
      mixedPort: 7897,
      apiPort: 9097,
      apiSecret: 's',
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
    const doc = yaml.load(
      buildMihomoConfigYaml({ nodes, settings, hasGeoipDb: true, hasGeositeDb: true })
    ) as Record<string, unknown>;
    const groups = doc['proxy-groups'] as Array<{ name: string; type: string; proxies: string[] }>;
    expect(groups.some((g) => g.name === '🇺🇸 美国自动' && g.type === 'url-test')).toBe(true);
    expect(groups.some((g) => g.name === '🇯🇵 日本自动' && g.type === 'url-test')).toBe(true);
  });
});
