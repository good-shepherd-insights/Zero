import { WorkerEntrypoint } from 'cloudflare:workers';
import { readLook, readPages } from './read';

/**
 * Reads a business's website for sign-up, called by the mail server over a service binding. Its
 * own worker, so the browser library never weighs on the mail server's bundle or startup.
 */
export class Reader extends WorkerEntrypoint {
  /** The homepage's top as a JPEG (base64), its colours and its logo. */
  look(website: string) {
    return readLook(website);
  }

  /** The homepage's text, then each wanted page's, within `seconds`. */
  pages(website: string, seconds: number) {
    return readPages(website, seconds);
  }
}

// Nothing is served over HTTP: only the service binding reaches the reader.
export default { fetch: () => new Response(null, { status: 404 }) };
export type { Page } from './read';
