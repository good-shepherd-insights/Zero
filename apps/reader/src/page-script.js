// @ts-nocheck: this runs inside the visited page, where the DOM is; the server has no DOM types.

/**
 * What a visitor sees on the open page: its text and tel:/mailto: links, the colours of its most
 * prominent parts, its logo and its links. Sent to the browser as source, so it uses nothing from
 * outside itself.
 */
export function readPage() {
  const contact = [...document.querySelectorAll('a[href^="tel:"], a[href^="mailto:"]')].map((a) =>
    a.href.replace(/\?.*$/, '').replace(/%20/g, ' '),
  );
  return {
    url: location.href,
    text: [document.body.innerText.slice(0, 30000), ...[...new Set(contact)].slice(0, 20)].join(
      '\n',
    ),
    colours: [
      ...[
        'header',
        'nav',
        '[class*=header i]',
        'button, [class*=btn i], [class*=button i], a[role=button]',
      ].flatMap((part) =>
        [...document.querySelectorAll(part)]
          .slice(0, 12)
          .map((el) => getComputedStyle(el).backgroundColor),
      ),
      ...[...document.querySelectorAll('h1, h2, a')]
        .slice(0, 30)
        .map((el) => getComputedStyle(el).color),
      ...[...document.querySelectorAll('section, footer, body')]
        .slice(0, 12)
        .map((el) => getComputedStyle(el).backgroundColor),
    ],
    logo: [...document.images].find(
      (img) =>
        img.currentSrc !== '' &&
        (/logo/i.test(`${img.className} ${img.id} ${img.alt} ${img.src}`) ||
          img.closest('header') !== null) &&
        img.getBoundingClientRect().top < 400,
    )?.currentSrc,
    links: [...document.querySelectorAll('a[href]')].map((a) => ({
      url: a.href.replace(/#.*$/, ''),
      text: a.innerText.trim(),
    })),
  };
}
