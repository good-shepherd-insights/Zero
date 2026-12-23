import { closeSideDoors, guardedText, hostChecker, servePage } from './guard';
import type { Page as Tab } from '@cloudflare/puppeteer';
import { readPage } from './page-script.js';
import { robotsRules } from './robots';
import { withPage } from './browsers';
import config from './reader.json';
import { palette } from './look';

/** One page as read: `name` is the link text that led to it, none for the homepage. */
export type Page = { url: string; name?: string; text: string };

/** Pages worth reading after the homepage, found by link text, then by path. */
const WANTED = [/contact/i, /about|who we are/i, /^(our )?services$/i];

/** The browser window; the look's picture is its top 490 pixels. */
const VIEWPORT = { width: 1440, height: 810 };

const visit = async (tab: Tab, url: string, timeout: number) => {
  const response = await tab.goto(url, { waitUntil: 'domcontentloaded', timeout });
  if (!response?.ok()) throw new Error('Not readable');
  // A page that draws its text with scripts may still be loading: read once the network has been
  // quiet for a moment, or carry on if it never goes quiet.
  await tab
    .waitForNetworkIdle({ idleTime: config.settleIdleMs, timeout: config.settleTimeoutMs })
    .catch(() => {});
  const page = await tab.evaluate(readPage);
  return { ...page, links: page.links.slice(0, config.maxLinks) };
};

const homeOf = async (tab: Tab, website: string) => {
  const start = `https://${website}/`;
  const publicHost = hostChecker();
  // Checked here too, so a private host is refused before a browser loads anything.
  if (!(await publicHost(website))) throw new Error('Not readable');
  const robots = await guardedText(new URL('/robots.txt', start).href, publicHost, {
    timeoutMs: config.robotsTimeoutMs,
    maxBytes: config.robotsMaxBytes,
  }).catch(() => '');
  const allows = robotsRules(robots);
  if (!allows(start)) throw new Error('Not readable');
  await tab.setBypassServiceWorker(true);
  await tab.evaluateOnNewDocument(closeSideDoors);
  // Sockets skip request interception, so the network layer refuses them.
  const cdp = await tab.createCDPSession();
  await cdp.send('Network.enable');
  await cdp.send('Network.setBlockedURLs', { urls: ['ws://*', 'wss://*'] });
  await tab.setRequestInterception(true);
  const budget = { bytes: config.maxReadBytes };
  tab.on(
    'request',
    servePage((request) => request.frame() === tab.mainFrame(), publicHost, budget),
  );
  await tab.setViewport(VIEWPORT);
  return { home: await visit(tab, start, config.homeTimeoutMs), allows };
};

/** The homepage's look: the top of it as a JPEG (base64), its colours and its logo. */
export const readLook = (website: string) =>
  withPage(async (tab) => {
    const { home } = await homeOf(tab, website);
    const picture = await tab.screenshot({
      type: 'jpeg',
      quality: 70,
      encoding: 'base64',
      clip: { x: 0, y: 0, width: VIEWPORT.width, height: 490 },
    });
    const logo =
      home.logo?.startsWith('https://') && home.logo.length <= 2000 ? home.logo : undefined;
    return { picture, colours: palette(home.colours), logo };
  });

/** The homepage's text, then each wanted page's, within `seconds`. */
export const readPages = (website: string, seconds: number) =>
  withPage(async (tab) => {
    const started = Date.now();
    const { home, allows } = await homeOf(tab, website);
    const host = new URL(home.url).host;
    const links = home.links.filter(
      ({ url }) =>
        URL.canParse(url) && new URL(url).host === host && url !== home.url && allows(url),
    );
    const next = WANTED.flatMap(
      (name) =>
        links.find((link) => name.test(link.text)) ??
        links.find((link) => name.test(new URL(link.url).pathname)) ??
        [],
    );
    const pages: Page[] = [{ url: home.url, text: home.text }];
    for (const link of next) {
      if (Date.now() - started > seconds * 1000) break;
      if (pages.some((page) => page.url === link.url)) continue;
      // One page failing costs its facts, not the read.
      const page = await visit(tab, link.url, config.pageTimeoutMs).catch(() => undefined);
      if (page) pages.push({ url: page.url, name: link.text || undefined, text: page.text });
    }
    return pages;
  });
