import type { HTTPRequest } from '@cloudflare/puppeteer';
import config from './reader.json';

/**
 * Keeps the reader on the public internet. The browser opens no connection of its own: every web
 * request it makes is fetched here by the worker and handed back (servePage). That pins egress to
 * Workers fetch, which refuses private targets itself (an IP literal gets 1003, a host resolving to
 * loopback 1016, tested 2026-12-21), so a host that rebinds after our DNS check gains nothing. Our
 * own check (hostChecker) refuses private hosts before any fetch, on every redirect hop.
 */

const v4 = (ip: string) => {
  const parts = ip.split('.').map(Number);
  return parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
    ? parts
    : undefined;
};

/** [first octet, second octet min, second octet max] blocks that are not the public internet. */
const PRIVATE_V4: [number, number, number][] = [
  [0, 0, 255],
  [10, 0, 255],
  [100, 64, 127],
  [127, 0, 255],
  [169, 254, 254],
  [172, 16, 31],
  [192, 168, 168],
  [198, 18, 19],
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
    ? ip.replace(
        tail!,
        `${((four[0]! << 8) | four[1]!).toString(16)}:${((four[2]! << 8) | four[3]!).toString(16)}`,
      )
    : ip;
  const halves = text.split('::');
  if (halves.length > 2) return undefined;
  const [head = '', rest] = halves;
  const left = head ? head.split(':') : [];
  const right = rest ? rest.split(':') : [];
  const missing = 8 - left.length - right.length;
  if (rest !== undefined && missing < 1) return undefined;
  const groups = rest === undefined ? left : [...left, ...Array(missing).fill('0'), ...right];
  const parsed = groups.map((g) => (/^[0-9a-f]{1,4}$/i.test(g) ? parseInt(g, 16) : NaN));
  return parsed.length === 8 && parsed.every(Number.isFinite) ? parsed : undefined;
};

const publicV6 = (g: number[]) => {
  // IPv4-mapped (::ffff:a.b.c.d) and NAT64 (64:ff9b::a.b.c.d) carry an IPv4 address.
  const mapped = g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff;
  const nat64 = g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0);
  if (mapped || nat64) return publicV4([g[6]! >> 8, g[6]! & 255, g[7]! >> 8, g[7]! & 255]);
  // Only global unicast (2000::/3), less documentation (2001:db8::/32) and 6to4 (2002::/16).
  return (
    g[0]! >= 0x2000 && g[0]! <= 0x3fff && !(g[0] === 0x2001 && g[1] === 0xdb8) && g[0] !== 0x2002
  );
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

/** What a page may load; everything else (iframes, media, sockets, manifests) is refused. */
const LOADS = new Set(['document', 'stylesheet', 'script', 'image', 'font', 'xhr', 'fetch']);
/** Request headers worth passing on; the rest describe the browser, not the request. */
const PASSED = ['accept', 'accept-language', 'content-type', 'referer', 'user-agent'];
/**
 * Response headers that no longer hold once the worker has read and decoded the body, and `link`,
 * whose preconnect and dns-prefetch hints would make the browser connect on its own.
 */
const DROPPED = ['content-encoding', 'content-length', 'transfer-encoding', 'link'];

/**
 * Removes resource hints (preconnect, dns-prefetch, prefetch, prerender) from a page: the browser
 * acts on them outside request interception.
 * shortcut: hints a script adds later, or markup this pattern misreads, still reach the browser;
 * they open a connection but send no request. Upgrade if Browser Run takes Chromium prefs.
 */
export const withoutHints = (html: string) =>
  html.replace(
    /<link\b[^>]*\brel\s*=\s*["']?[^"'>]*\b(?:preconnect|dns-prefetch|prefetch|prerender)\b[^>]*>/gi,
    '',
  );

/**
 * Reads a body while taking each chunk from `budget.bytes`, shared by every request of a read, so
 * parallel requests can't each hold a full budget. Over budget: undefined (the budget is spent),
 * or with `cut` the bytes that fit.
 */
const readWithin = async (
  body: ReadableStream<Uint8Array> | null,
  budget: { bytes: number },
  cut = false,
) => {
  const chunks: Uint8Array[] = [];
  if (body) {
    const reader = body.getReader();
    for (let read = await reader.read(); !read.done; read = await reader.read()) {
      const fits = Math.min(read.value.byteLength, budget.bytes);
      budget.bytes -= fits;
      if (fits < read.value.byteLength) {
        await reader.cancel().catch(() => {});
        if (!cut) return undefined;
        chunks.push(read.value.subarray(0, fits));
        break;
      }
      chunks.push(read.value);
    }
  }
  const out = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.byteLength, 0));
  chunks.reduce((at, chunk) => (out.set(chunk, at), at + chunk.byteLength), 0);
  return out;
};

/** Runs at most `slots` jobs at once; the rest wait their turn. */
export const limiter = (slots: number) => {
  const waiting: (() => void)[] = [];
  return async <T>(job: () => Promise<T>) => {
    if (slots > 0) slots--;
    else await new Promise<void>((go) => waiting.push(go));
    try {
      return await job();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else slots++;
    }
  };
};

/**
 * Answers each request of a tab (interception on) from the worker: a refused one is aborted, the
 * rest are fetched here without following redirects (the browser asks again for each hop, and that
 * is checked too) and count against `budget.bytes` for the whole read.
 */
export const servePage = (
  isMainFrame: (request: HTTPRequest) => boolean,
  publicHost: (host: string) => Promise<boolean>,
  budget: { bytes: number },
  get: typeof fetch = fetch,
) => {
  const fetchSlot = limiter(config.maxParallelFetches);
  return async (request: HTTPRequest) => {
    try {
      const url = request.url();
      if (url.startsWith('data:') || url.startsWith('blob:')) return await request.continue();
      const allowed =
        LOADS.has(request.resourceType()) &&
        !(request.resourceType() === 'document' && !isMainFrame(request)) &&
        (await urlAllowed(url, publicHost));
      if (!allowed) return await request.abort('blockedbyclient');
      const headers = Object.fromEntries(
        Object.entries(request.headers()).filter(([name]) => PASSED.includes(name.toLowerCase())),
      );
      const { response, body } = await fetchSlot(async () => {
        const response = await get(url, {
          method: request.method(),
          headers,
          body: request.postData(),
          redirect: 'manual',
          signal: AbortSignal.timeout(config.pageTimeoutMs),
        });
        return { response, body: await readWithin(response.body, budget) };
      });
      if (!body) return await request.abort('blockedbyclient');
      const html =
        request.resourceType() === 'document' &&
        response.headers.get('content-type')?.includes('text/html');
      await request.respond({
        status: response.status,
        headers: Object.fromEntries(
          [...response.headers].filter(([name]) => !DROPPED.includes(name.toLowerCase())),
        ),
        // Byte for byte (Buffer's latin1 maps each byte to one char and back), so a page in any
        // charset keeps its bytes; the markup matched is ASCII.
        body: html
          ? Buffer.from(withoutHints(Buffer.from(body).toString('latin1')), 'latin1')
          : body,
      });
    } catch {
      // A request left unanswered stalls the page; one that fails is refused.
      await request.abort('blockedbyclient').catch(() => {});
    }
  };
};

/** Run in every frame before its own scripts (CDP Page.addScriptToEvaluateOnNewDocument): the ways out that interception can't see. */
export const closeSideDoors = () => {
  for (const name of ['WebSocket', 'WebTransport', 'RTCPeerConnection', 'Worker', 'SharedWorker'])
    Object.defineProperty(globalThis, name, { value: undefined, configurable: false });
  // Runs in the page, so its Navigator has serviceWorker; the worker's own types don't.
  const workers = (navigator as unknown as { serviceWorker?: object }).serviceWorker;
  if (workers)
    Object.defineProperty(workers, 'register', {
      value: () => Promise.reject(new Error('Not allowed')),
    });
};

/** `fetch` that checks the host of the URL and of each redirect, up to 5, and reads its first `maxBytes`. */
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
    if (!response.ok) return '';
    // RFC 9309 lets a crawler read only the start of a long robots.txt.
    return new TextDecoder().decode(await readWithin(response.body, { bytes: maxBytes }, true));
  }
  throw new Error('Not readable');
};
