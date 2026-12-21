export interface MailAssetBucket {
  get(key: string): Promise<{ text(): Promise<string> } | null>;
  put(key: string, value: string): Promise<unknown>;
}

const sha256 = async (text: string) =>
  Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))),
    (byte) => byte.toString(16).padStart(2, '0'),
  ).join('');

/** Where one mailbox's assets are kept, so they can be listed and deleted with it. */
export const assetPrefix = async (mailbox: string) => `mail-assets/v2/${await sha256(mailbox)}/`;

// Gmail attachment bytes and MIME parts are immutable for a message ID. Draft
// edits replace the underlying message ID, so changed attachments get new keys.
export class MailAssetCache {
  private inFlight = new Map<string, Promise<string | undefined>>();

  constructor(
    private bucket: MailAssetBucket,
    private mailbox: string,
  ) {}

  async read(parts: string[], load: () => Promise<string | undefined>) {
    const key = `${await assetPrefix(this.mailbox)}${await sha256(JSON.stringify(parts))}`;
    const existing = this.inFlight.get(key);
    if (existing) return existing;
    const request = this.fetch(key, load);
    this.inFlight.set(key, request);
    try {
      return await request;
    } finally {
      this.inFlight.delete(key);
    }
  }

  private async fetch(key: string, load: () => Promise<string | undefined>) {
    try {
      const cached = await this.bucket.get(key);
      if (cached) return await cached.text();
    } catch {
      // Storage availability must not prevent a provider download.
    }
    const value = await load();
    if (value !== undefined) {
      try {
        await this.bucket.put(key, value);
      } catch {
        // A successful download remains usable even if caching fails.
      }
    }
    return value;
  }
}
