// Input: https://iptoasn.com/data/ip2asn-combined.tsv.gz (PDDL 1.0)
// node scripts/build-network-index.mjs .toolchain/ip2asn-combined.tsv.gz
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

const source = gunzipSync(readFileSync(process.argv[2])).toString('utf8');
const strings = new Map();
const dictionary = [];
let length = 0;
function intern(text) {
  if (strings.has(text)) return strings.get(text);
  const bytes = Buffer.from(text + '\0');
  dictionary.push(bytes);
  strings.set(text, length);
  length += bytes.length;
  return strings.get(text);
}
intern(''); // reserved for unannounced prefixes

function parseAddress(ip) {
  if (ip.includes('.')) return Buffer.from(ip.split('.').map(Number));
  const [head, tail] = ip.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const words = [...left, ...Array(8 - left.length - right.length).fill('0'), ...right];
  return Buffer.from(words.map(w => w.padStart(4, '0')).join(''), 'hex');
}

// Each entry holds an inclusive range start and a dictionary offset (big endian).
// Insert explicit gaps so a lookup never inherits the preceding network.
function table(width) {
  const chunks = [];
  let next = Buffer.alloc(width);
  let previous = 0;
  function put(address, value) {
    if (previous === value) return;
    const row = Buffer.alloc(width + 4);
    address.copy(row);
    row.writeUInt32BE(value, width);
    chunks.push(row);
    previous = value;
  }
  return {
    append(start, end, offset) {
      if (start.compare(end) > 0 || next.compare(start) > 0) throw Error('Overlapping ranges: ' + start.toString('hex'));
      if (next.compare(start) < 0) put(next, 0);
      put(start, offset);
      next = end;
      for (let i = width - 1; i >= 0; i--) {
        next[i] = (next[i] + 1) & 255;
        if (next[i]) break;
      }
    },
    finish() {
      if (next.some(Boolean)) put(next, 0);
      return Buffer.concat(chunks);
    }
  };
}
// APNIC descriptions sometimes contain a street address. Keep recognizable
// network identifiers and localize frequent Chinese carrier names.
function networkName(description, country) {
  const [id, ...rest] = description.trim().split(' - ');
  if (country === 'CN') {
    if (/^(CHINANET[-_]|CHINATELECOM[-_])/i.test(id)) return '中国电信';
    if (/^(CNCGROUP|CHINA169|UNICOM)-/i.test(id)) return '中国联通';
    if (/^(CMNET|CHINAMOBILE)-/i.test(id)) return '中国移动';
    if (/^TENCENT-NET-/i.test(id)) return '腾讯';
    if (/^(ALIBABA|ALIYUN|ALICLOUD)-/i.test(id)) return '阿里云';
    if (/^BAIDU-/i.test(id)) return '百度';
    if (/^ERX-CERNET-/i.test(id)) return '中国教育和科研计算机网';
  }
  const name = rest.join(' - ');
  return !name || /^(No\.|\d+[ ,])|\b(Street|Avenue|Building|Road)\b/i.test(name) ? id : name;
}

const v4 = table(4), v6 = table(16);
for (const line of source.trim().split('\n')) {
  const [first, last, asn, code, description] = line.split('\t');
  const name = networkName(description, code);
  const addr = parseAddress(first);
  (addr.length === 4 ? v4 : v6).append(addr, parseAddress(last),
    Number(asn) ? intern([asn, code, name].join('\t')) : 0);
}
const ipv4 = v4.finish(), ipv6 = v6.finish();
const header = Buffer.alloc(12);
header.write('ASN1');
header.writeUInt32BE(ipv4.length / 8, 4);
header.writeUInt32BE(ipv6.length / 20, 8);
const index = Buffer.concat([header, ipv4, ipv6, ...dictionary]);
mkdirSync('public', {recursive:true});
writeFileSync('public/networks.bin', index);
console.log({networks: strings.size, ipv4: ipv4.length / 8, ipv6: ipv6.length / 20, bytes: index.length});
