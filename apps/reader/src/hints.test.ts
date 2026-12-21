import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
// miniflare is pinned to the alpha wrangler 4.149 itself pins, so tests run the workerd that deploys.
import { Miniflare } from 'miniflare';
import ts from 'typescript';

/**
 * hints.ts runs in workerd (Miniflare), the runtime it ships to, so HTMLRewriter is the real one.
 * The worker answers POST with the body and content type it was sent, passed through withoutHints;
 * a refused page (undefined, or a body that errors) answers 422.
 */
let worker: Miniflare;
beforeAll(() => {
  const hints = ts.transpileModule(
    readFileSync(new URL('./hints.ts', import.meta.url).pathname, 'utf8'),
    {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    },
  ).outputText;
  const main = `${hints}
export default {
  async fetch(request) {
    const page = withoutHints(new Response(request.body, { headers: { 'content-type': request.headers.get('x-type') } }));
    const body = await page?.arrayBuffer().catch(() => undefined);
    return body ? new Response(body) : new Response('refused', { status: 422 });
  },
};`;
  worker = new Miniflare({
    workers: [
      {
        config: {
          name: 'hints',
          // The test runtime's own newest date (workerd 1.20261006); older than wrangler.jsonc's.
          compatibilityDate: '2026-10-06',
          manifest: {
            mainModule: 'main.js',
            modules: { 'main.js': { type: 'esm', contents: main } },
          },
        },
      },
    ],
  });
});
afterAll(() => worker.dispose());

const strip = async (body: string | Uint8Array, type = 'text/html; charset=utf-8') => {
  const response = await worker.dispatchFetch('http://test/', {
    method: 'POST',
    headers: { 'x-type': type },
    body,
  });
  return response.status === 422 ? undefined : new Uint8Array(await response.arrayBuffer());
};
const text = async (html: string, type?: string) =>
  new TextDecoder().decode(await strip(html, type));

describe('withoutHints', () => {
  it('removes links whose rel tokens name a connection hint, and meta Link', async () => {
    expect(
      await text(
        `<head><link rel="preconnect" href="https://a.example"><link rel=dns-prefetch href=//b.example>` +
          `<LINK href="https://c.example/x" REL='Prefetch'><link rel="stylesheet prerender" href="/s.css">` +
          `<meta http-equiv="Link" content="<https://d.example>; rel=preconnect"></head>`,
      ),
    ).toBe('<head></head>');
  });

  it('keeps everything else, whatever its attributes say', async () => {
    const kept =
      `<head><link rel=icon href=/prefetch.css><link data-rel="preconnect" rel="stylesheet" href="/a.css">` +
      `<link rel="stylesheet" title="a > b preconnect" href="/b.css"><link rel="preload" href="/f.woff2" as="font">` +
      `<link rel="modulepreload" href="/m.js"><meta http-equiv="refresh" content="5"></head>`;
    expect(await text(kept)).toBe(kept);
  });

  it('reads the content type in any case, and XHTML too', async () => {
    const html = '<link rel="preconnect" href="https://a.example"><p>Hi</p>';
    expect(await text(html, 'TEXT/HTML')).toBe('<p>Hi</p>');
    expect(await text(html, 'application/xhtml+xml; charset=UTF-8')).toBe('<p>Hi</p>');
    expect(await text(html, 'text/css')).toBe(html);
  });

  it("keeps a page's bytes in its own charset", async () => {
    // "Café €" in windows-1252: é is E9 and € is 80.
    const page = Uint8Array.from([
      ...new TextEncoder().encode('<link rel="preconnect" href="https://a.example"><p>Caf'),
      0xe9,
      0x20,
      0x80,
      ...new TextEncoder().encode('</p>'),
    ]);
    expect(await strip(page, 'text/html; charset=windows-1252')).toEqual(
      Uint8Array.from([
        ...new TextEncoder().encode('<p>Caf'),
        0xe9,
        0x20,
        0x80,
        ...new TextEncoder().encode('</p>'),
      ]),
    );
    expect(await text('<p>Hé €</p><link rel=prefetch href=/x>')).toBe('<p>Hé €</p>');
  });

  it('refuses a UTF-16 page it cannot parse', async () => {
    expect(await strip('<p>x</p>', 'text/html; charset=UTF-16LE')).toBeUndefined();
  });

  it('refuses a page that starts with a UTF-16 byte order mark, whatever its content type says', async () => {
    const utf16 = (bom: number[]) => Uint8Array.from([...bom, 0x3c, 0, 0x70, 0, 0x3e, 0]);
    expect(await strip(utf16([0xff, 0xfe]))).toBeUndefined();
    expect(await strip(utf16([0xfe, 0xff]))).toBeUndefined();
    // A UTF-8 byte order mark is fine (compared as bytes: TextDecoder drops a BOM).
    const utf8 = new TextEncoder().encode('\ufeff<p>x</p>');
    expect(await strip(utf8)).toEqual(utf8);
  });
});
