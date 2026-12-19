import puppeteer, { type BrowserWorker, type Page } from '@cloudflare/puppeteer';
import { env } from 'cloudflare:workers';

/** One way to get a headless browser. Adding one is one entry in BROWSERS. */
type BrowserProvider = {
  id: string;
  /** Whether this deployment has the browser configured. */
  available(): boolean;
  launch(): Promise<{ newPage(): Promise<Page>; close(): Promise<void> }>;
};

/** The worker's bindings (wrangler.jsonc); declared here so the mail server's types read it too. */
const bindings = env as { BROWSER?: BrowserWorker };

/** Cloudflare Browser Rendering, through the worker's `browser` binding (wrangler.jsonc). */
const cloudflare: BrowserProvider = {
  id: 'cloudflare',
  available: () => !!bindings.BROWSER,
  launch: () => puppeteer.launch(bindings.BROWSER!),
};

/** Tried in order; the first this deployment has is used. */
const BROWSERS: readonly BrowserProvider[] = [cloudflare];

/** Runs `work` in one fresh tab of the first browser available, closed afterwards. */
export const withPage = async <T>(work: (page: Page) => Promise<T>): Promise<T> => {
  const provider = BROWSERS.find((candidate) => candidate.available());
  if (!provider) throw new Error('No browser is configured');
  const browser = await provider.launch();
  try {
    return await work(await browser.newPage());
  } finally {
    // An open browser counts against the account's concurrency until it idles out.
    await browser.close().catch(() => {});
  }
};
