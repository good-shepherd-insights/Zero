/** Resource hints the browser acts on outside request interception: they open connections itself. */
// Not preload or modulepreload: those are ordinary requests, which interception answers and checks.
const HINTS = ['preconnect', 'dns-prefetch', 'prefetch', 'prerender'];

/** Pages, by content type; anything else passes through untouched. */
const PAGE = /^\s*(text\/html|application\/xhtml\+xml)\s*(;|$)/i;

/**
 * A page without connection hints: each <link> whose rel tokens name one, and <meta http-equiv=Link>,
 * are removed by HTMLRewriter, which parses the markup and decodes the page's own charset.
 * A UTF-16 page, which HTMLRewriter can't parse, is refused: undefined when its content type says so,
 * and a body that errors when it starts with a UTF-16 byte order mark.
 * shortcut: hints a script adds later still reach the browser; they open a connection but send no
 * request. Upgrade if Browser Run takes Chromium prefs.
 */
export const withoutHints = (response: Response): Response | undefined => {
  const type = response.headers.get('content-type') ?? '';
  if (!PAGE.test(type)) return response;
  if (/charset\s*=\s*"?utf-16/i.test(type)) return undefined;
  return new HTMLRewriter()
    .on('link[rel]', {
      element(link) {
        const rel = (link.getAttribute('rel') ?? '').toLowerCase().split(/\s+/);
        if (rel.some((token) => HINTS.includes(token))) link.remove();
      },
    })
    .on('meta[http-equiv]', {
      element(meta) {
        if (meta.getAttribute('http-equiv')?.trim().toLowerCase() === 'link') meta.remove();
      },
    })
    .transform(new Response(response.body?.pipeThrough(refusingUtf16Bom()), response));
};

/** Passes bytes through, erroring if the first two are a UTF-16 byte order mark (FF FE or FE FF). */
const refusingUtf16Bom = () => {
  const head: number[] = [];
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, out) {
      if (head.length < 2) {
        head.push(...chunk.subarray(0, 2 - head.length));
        const [a, b] = head;
        if ((a === 0xff && b === 0xfe) || (a === 0xfe && b === 0xff))
          return out.error(new Error('UTF-16 page refused'));
      }
      out.enqueue(chunk);
    },
  });
};
