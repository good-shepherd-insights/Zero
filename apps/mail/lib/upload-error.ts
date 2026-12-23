import { m } from '@/paraglide/messages';

/** What a failed chat upload says, in the user's language; no status means no answer came (offline). */
export function uploadErrorText(status: number | undefined, name: string, maxBytes: number) {
  if (status === 413) return m['chat.attachments.tooLarge']({ name, size: maxBytes / 1024 / 1024 });
  if (status === 415) return m['chat.attachments.unsupported']({ name });
  if (status === 429) return m['errors.rateLimited']();
  return m['chat.attachments.uploadFailed']({ name });
}
