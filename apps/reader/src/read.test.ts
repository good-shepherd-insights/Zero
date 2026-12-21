import { guardedText, hostChecker, isPublicIp, limiter, servePage, urlAllowed } from './guard';
import { describe, expect, it, vi } from 'vitest';
import { robotsRules } from './robots';
import { palette } from './look';

describe('robotsRules', () => {
  it('follows the longest rule for "*", with allow winning a tie', () => {
    const allows = robotsRules(
      'User-agent: bot\nDisallow: /\n\nUser-agent: *\nDisallow: /private\nAllow: /private/open$\n',
    );
    expect(allows('https://a.example/')).toBe(true);
    expect(allows('https://a.example/private/x')).toBe(false);
    expect(allows('https://a.example/private/open')).toBe(true);
  });
});

describe('palette', () => {
  it('darkens the main colour until white reads on it, and skips see-through and unstyled ones', () => {
    const [main, highlight, background] = palette([
      'rgba(0, 0, 0, 0)',
      'rgb(0, 0, 238)',
      'rgb(232, 118, 43)',
      'rgb(238, 241, 245)',
    ]);
    expect(main).not.toBe('#e8762b');
    expect(highlight).toBe('#ffffff');
    expect(background).toBe('#eef1f5');
  });
});

describe('isPublicIp', () => {
  it('refuses private, loopback, link-local and mapped private addresses', () => {
    for (const ip of [
      '10.0.0.1',
      '127.0.0.1',
      '169.254.169.254',
      '172.16.0.1',
      '192.168.1.1',
      '100.64.0.1',
      '0.0.0.0',
      '::1',
      '::',
      'fe80::1',
      'fd00::1',
      '::ffff:127.0.0.1',
      '64:ff9b::a00:1',
      '2001:db8::1',
    ])
      expect(isPublicIp(ip), ip).toBe(false);
  });
  it('accepts public addresses', () => {
    for (const ip of ['104.16.132.229', '8.8.8.8', '2606:4700::6810:84e5', '::ffff:8.8.8.8'])
      expect(isPublicIp(ip), ip).toBe(true);
  });
});

describe('urlAllowed', () => {
  const lookup = async (host: string, type: 'A' | 'AAAA') =>
    type === 'AAAA'
      ? []
      : host === 'inside.example'
        ? ['10.0.0.5']
        : host === 'mixed.example'
          ? ['8.8.8.8', '127.0.0.1']
          : ['8.8.8.8'];
  it('needs every address of the host to be public, a web scheme and the default port', async () => {
    const check = hostChecker(lookup);
    expect(await urlAllowed('https://site.example/a', check)).toBe(true);
    expect(await urlAllowed('https://inside.example/', check)).toBe(false);
    expect(await urlAllowed('https://mixed.example/', check)).toBe(false);
    expect(await urlAllowed('http://127.0.0.1/', check)).toBe(false);
    expect(await urlAllowed('http://[::1]/', check)).toBe(false);
    expect(await urlAllowed('https://site.example:8080/', check)).toBe(false);
    expect(await urlAllowed('file:///etc/passwd', check)).toBe(false);
  });
  it('refuses a host whose lookup fails', async () => {
    const check = hostChecker(async () => {
      throw new Error('down');
    });
    expect(await urlAllowed('https://site.example/', check)).toBe(false);
  });
});

describe('isPublicIp on malformed input', () => {
  it('refuses rather than throws', () => {
    for (const ip of ['1:2:3:4:5:6:7:8::', '1::2::3', '1:2:3:4:5:6:7:8:9', '::ffff:999.1.1.1'])
      expect(isPublicIp(ip), ip).toBe(false);
  });
});

/** A browser request as servePage sees it, recording how it was answered. */
const fakeRequest = (url: string, type = 'document', main = true) => {
  const answer: {
    how?: string;
    status?: number;
    headers?: Record<string, string>;
    size?: number;
    body?: Uint8Array | string;
  } = {};
  const request = {
    url: () => url,
    resourceType: () => type,
    method: () => 'GET',
    headers: () => ({ accept: '*/*', cookie: 'x' }),
    postData: () => undefined,
    main,
    continue: async () => void (answer.how = 'continue'),
    abort: async () => void (answer.how = 'abort'),
    respond: async (r: {
      status: number;
      headers: Record<string, string>;
      body: Uint8Array | string;
    }) =>
      Object.assign(answer, {
        how: 'respond',
        status: r.status,
        headers: r.headers,
        size: typeof r.body === 'string' ? r.body.length : r.body.byteLength,
        body: r.body,
      }),
  };
  return { request: request as never, answer };
};

/** Pages as fetched: hint removal (HTMLRewriter) is tested in workerd, in hints.test.ts. */
const same = (response: Response) => response;

describe('servePage', () => {
  const lookup = async (host: string, type: 'A' | 'AAAA') =>
    type === 'AAAA' ? [] : host === 'inside.example' ? ['10.0.0.5'] : ['8.8.8.8'];
  const isMain = (request: { main: boolean }) => request.main;
  const site = (bytes: number, init: ResponseInit = {}) =>
    vi.fn<typeof fetch>(async () => new Response(new Uint8Array(bytes), init));

  it('fetches a public page itself and hands it back without encoding headers', async () => {
    const get = site(1000, {
      headers: { 'content-encoding': 'gzip', 'content-type': 'text/html' },
    });
    const { request, answer } = fakeRequest('https://site.example/');
    await servePage(
      isMain as never,
      hostChecker(lookup),
      { bytes: 5000 },
      { get, pageOf: same },
    )(request);
    expect(answer).toMatchObject({ how: 'respond', status: 200, size: 1000 });
    expect(answer.headers).toEqual({ 'content-type': 'text/html' });
  });

  it('passes a redirect back unfollowed, and refuses the next hop when it is private', async () => {
    const get = site(0, { status: 302, headers: { location: 'http://inside.example/' } });
    const check = hostChecker(lookup);
    const first = fakeRequest('https://site.example/');
    await servePage(isMain as never, check, { bytes: 5000 }, { get, pageOf: same })(first.request);
    expect(first.answer).toMatchObject({ how: 'respond', status: 302 });
    const hop = fakeRequest('http://inside.example/');
    await servePage(isMain as never, check, { bytes: 5000 }, { get, pageOf: same })(hop.request);
    expect(hop.answer.how).toBe('abort');
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('refuses private sub-requests, iframes and media without fetching them', async () => {
    const get = site(10);
    for (const [url, type, main] of [
      ['https://inside.example/a.png', 'image', true],
      ['https://site.example/frame', 'document', false],
      ['https://site.example/a.mp4', 'media', true],
      ['wss://site.example/live', 'websocket', true],
    ] as const) {
      const { request, answer } = fakeRequest(url, type, main);
      await servePage(
        isMain as never,
        hostChecker(lookup),
        { bytes: 5000 },
        { get, pageOf: same },
      )(request);
      expect(answer.how, url).toBe('abort');
    }
    expect(get).not.toHaveBeenCalled();
  });

  it('stops answering once the whole read passes its byte budget', async () => {
    const budget = { bytes: 1500 };
    const serve = servePage(isMain as never, hostChecker(lookup), budget, {
      get: site(1000),
      pageOf: same,
    });
    const first = fakeRequest('https://site.example/a.css', 'stylesheet');
    const second = fakeRequest('https://site.example/b.css', 'stylesheet');
    await serve(first.request);
    await serve(second.request);
    expect([first.answer.how, second.answer.how]).toEqual(['respond', 'abort']);
    expect(budget.bytes).toBe(0);
  });

  it('shares the budget chunk by chunk, so parallel requests never read past it together', async () => {
    const budget = { bytes: 1500 };
    const serve = servePage(isMain as never, hostChecker(lookup), budget, {
      get: site(1000),
      pageOf: same,
    });
    const requests = [1, 2, 3].map((n) =>
      fakeRequest(`https://site.example/${n}.css`, 'stylesheet'),
    );
    await Promise.all(requests.map(({ request }) => serve(request)));
    const served = requests.filter(({ answer }) => answer.how === 'respond');
    expect(served.reduce((sum, { answer }) => sum + answer.size!, 0)).toBeLessThanOrEqual(1500);
    expect(served).toHaveLength(1);
    expect(budget.bytes).toBe(0);
  });

  it('answers a preload (a font or script request) through the guard like any other', async () => {
    const get = site(10);
    const kept = fakeRequest('https://site.example/f.woff2', 'font');
    const refused = fakeRequest('https://inside.example/m.js', 'script');
    const serve = servePage(
      isMain as never,
      hostChecker(lookup),
      { bytes: 5000 },
      { get, pageOf: same },
    );
    await serve(kept.request);
    await serve(refused.request);
    expect([kept.answer.how, refused.answer.how]).toEqual(['respond', 'abort']);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('refuses a page its page check refuses (a UTF-16 page)', async () => {
    const { request, answer } = fakeRequest('https://site.example/');
    await servePage(
      isMain as never,
      hostChecker(lookup),
      { bytes: 5000 },
      {
        get: site(10),
        pageOf: () => undefined,
      },
    )(request);
    expect(answer.how).toBe('abort');
  });

  it('refuses a request whose fetch fails instead of leaving it hanging', async () => {
    const { request, answer } = fakeRequest('https://site.example/');
    await servePage(
      isMain as never,
      hostChecker(lookup),
      { bytes: 5000 },
      {
        get: async () => {
          throw new Error('reset');
        },
        pageOf: same,
      },
    )(request);
    expect(answer.how).toBe('abort');
  });
});

describe('guardedText', () => {
  it('follows a redirect only to a public host', async () => {
    const lookup = async (host: string, type: 'A' | 'AAAA') =>
      type === 'AAAA' ? [] : host === 'inside.example' ? ['127.0.0.1'] : ['8.8.8.8'];
    const get = vi.fn(
      async () =>
        new Response(null, {
          status: 301,
          headers: { location: 'https://inside.example/robots.txt' },
        }),
    );
    vi.stubGlobal('fetch', get);
    try {
      await expect(
        guardedText('https://site.example/robots.txt', hostChecker(lookup), {
          timeoutMs: 1000,
          maxBytes: 100,
        }),
      ).rejects.toThrow('Not readable');
      expect(get).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('limiter', () => {
  it('runs no more than its slots at once and runs every job', async () => {
    const run = limiter(2);
    let now = 0;
    let most = 0;
    const done = await Promise.all(
      [1, 2, 3, 4, 5].map((n) =>
        run(async () => {
          most = Math.max(most, ++now);
          await new Promise((wait) => setTimeout(wait, 5));
          now--;
          return n;
        }),
      ),
    );
    expect(done).toEqual([1, 2, 3, 4, 5]);
    expect(most).toBe(2);
  });
});
