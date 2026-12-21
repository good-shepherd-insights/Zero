/** Resource hints the browser acts on outside request interception: they open connections itself. */
// Not preload or modulepreload: those are ordinary requests, which interception answers and checks.
const HINTS = ['preconnect', 'dns-prefetch', 'prefetch', 'prerender'];

/** Pages, by content type; anything else passes through untouched. */
const PAGE = /^\s*(text\/html|application\/xhtml\+xml)\s*(;|$)/i;

/**
 * A page without connection hints: each <link> whose rel tokens name one, and <meta http-equiv=Link>,
 * are removed by HTMLRewriter, which parses the markup and decodes the page's own charset.
 * A UTF-16 page, which HTMLRewriter can't parse, is refused (undefined).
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
    .transform(response);
};
