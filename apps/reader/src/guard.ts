import type { HTTPRequest } from '@cloudflare/puppeteer';
import config from './reader.json';

/**
 * Keeps the reader on the public internet: a host is reached only when every address it resolves
 * to is public, checked for the first request, each redirect and each sub-request.
 * shortcut: the browser does its own DNS after our check, so a host that rebinds between the two
 * can still slip through; Browser Rendering runs outside our network, which bounds that.
 */

const v4 = (ip: string) => {
  const parts = ip.split('.').map(Number);
  return parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
    ? parts
    : undefined;
};

/** [first octet, second octet min, second octet max] blocks that are not the public internet. */
const PRIVATE_V4: [number, number, number][] = [
  [0, 0, 255], [10, 0, 255], [100, 64, 127], [127, 0, 255], [169, 254, 254], [172, 16, 31],
  [192, 168, 168], [198, 18, 19],
];
const PRIVATE_V4_24 = ['192.0.0', '192.0.2', '198.51.100', '203.0.113'];

const publicV4 = ([a, b, c]: number[]) =>
  a! < 224 &&
  !PRIVATE_V4.some(([first, low, high]) => a === first && b! >= low && b! <= high) &&
  !PRIVATE_V4_24.includes(`${a}.${b}.${c}`);

/** The eight 16-bit groups of an IPv6 address, or nothing. */
const v6 = (ip: string) => {
  const tail = ip.match(/(\d+\.\d+\.\d+\.\d+)$/)?.[1];
  const four = tail && v4(tail);
  const text = four
    ? ip.replace(tail!, `${((four[0]! << 8) | four[1]!).toString(16)}:${((four[2]! << 8) | four[3]!).toString(16)}`)
    : ip;
  const [head = '', rest] = text.split('::');
  const left = head ? head.split(':') : [];
  const right = rest ? rest.split(':') : [];
  const groups =
    rest === undefined ? left : [...left, ...Array(8 - left.length - right.length).fill('0'), ...right];
  const parsed = groups.map((g) => (/^[0-9a-f]{1,4}$/i.test(g) ? parseInt(g, 16) : NaN));
  return parsed.length === 8 && parsed.every(Number.isFinite) ? parsed : undefined;
};

const publicV6 = (g: number[]) => {
  // IPv4-mapped (::ffff:a.b.c.d) and NAT64 (64:ff9b::a.b.c.d) carry an IPv4 address.
  const mapped = g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff;
  const nat64 = g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0);
  if (mapped || nat64) return publicV4([g[6]! >> 8, g[6]! & 255, g[7]! >> 8, g[7]! & 255]);
  // Only global unicast (2000::/3), less documentation (2001:db8::/32) and 6to4 (2002::/16).
  return g[0]! >= 0x2000 && g[0]! <= 0x3fff && !(g[0] === 0x2001 && g[1] === 0xdb8) && g[0] !== 0x2002;
};

/** Whether an IP address is on the public internet. */
export const isPublicIp = (ip: string) => {
  const four = v4(ip);
  if (four) return publicV4(four);
  const six = v6(ip);
  return !!six && publicV6(six);
};

const resolve = async (host: string, type: 'A' | 'AAAA') => {
  const url = `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=${type}`;
  const response = await fetch(url, {
    headers: { accept: 'application/dns-json' },
    signal: AbortSignal.timeout(config.dnsTimeoutMs),
  });
  if (!response.ok) throw new Error('DNS lookup failed');
  const body = (await response.json()) as { Answer?: { type: number; data: string }[] };
  // 1 is A, 28 is AAAA; CNAMEs on the way are skipped.
  return (body.Answer ?? []).filter((a) => a.type === 1 || a.type === 28).map((a) => a.data);
};

/** Resolves a host once per read; true only when it has addresses and all are public. */
export const hostChecker = (lookup = resolve) => {
  const seen = new Map<string, Promise<boolean>>();
  return (host: string) => {
    const bare = host.replace(/^\[|\]$/g, '').toLowerCase();
    if (!seen.has(bare)) {
      const literal = v4(bare) || v6(bare);
      seen.set(
        bare,
        literal
          ? Promise.resolve(isPublicIp(bare))
          : Promise.all([lookup(bare, 'A'), lookup(bare, 'AAAA')])
              .then(([a, aaaa]) => [...a, ...aaaa])
              .then((ips) => ips.length > 0 && ips.every(isPublicIp))
              .catch(() => false),
      );
    }
    return seen.get(bare)!;
  };
};

/** Whether the reader may load `url`: http(s) on the default port to a public host; data and blob need no network. */
export const urlAllowed = async (url: string, publicHost: (host: string) => Promise<boolean>) => {
  if (!URL.canParse(url)) return false;
  const { protocol, port, hostname } = new URL(url);
  if (protocol === 'data:' || protocol === 'blob:') return true;
  if ((protocol !== 'https:' && protocol !== 'http:') || port !== '') return false;
  return publicHost(hostname);
};

/**
 * Answers each of a tab's requests (interception must be on): private hosts and media are refused.
 * A redirect is a new request (pptr.dev HTTPRequest), so each hop is checked too.
 */
export const guardRequest = (publicHost: (host: string) => Promise<boolean>) => async (request: HTTPRequest) => {
  const allowed =
    request.resourceType() !== 'media' && (await urlAllowed(request.url(), publicHost));
  await (allowed ? request.continue() : request.abort('blockedbyclient')).catch(() => {});
};

/** `fetch` that checks the host of the URL and of each redirect, up to 5, and reads at most `maxBytes`. */
export const guardedText = async (
  url: string,
  publicHost: (host: string) => Promise<boolean>,
  { timeoutMs, maxBytes }: { timeoutMs: number; maxBytes: number },
) => {
  const signal = AbortSignal.timeout(timeoutMs);
  let at = url;
  for (let hop = 0; hop <= 5; hop++) {
    if (!(await urlAllowed(at, publicHost))) throw new Error('Not readable');
    const response = await fetch(at, { redirect: 'manual', signal });
    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location) {
      at = new URL(location, at).href;
      continue;
    }
    if (!response.ok || !response.body) return '';
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (size < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
    }
    await reader.cancel().catch(() => {});
    return new TextDecoder().decode(Buffer.concat(chunks).subarray(0, maxBytes));
  }
  throw new Error('Not readable');
};
