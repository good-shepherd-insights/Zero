/**
 * A mailbox's id for a thread or message vector. Mail ids repeat across mailboxes (one email
 * delivered to two, or the Sent and Inbox copies of an internal one), and Vectorize ids share one
 * space per index, so the id carries the mailbox. Vectorize caps ids at 64 bytes
 * (https://developers.cloudflare.com/vectorize/platform/limits/), so it is the SHA-256 in hex.
 */
export const vectorId = async (connectionId: string, id: string) => {
  const bytes = new TextEncoder().encode(JSON.stringify([connectionId, id]));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
};

/** A vector's metadata, only when the vector was written for `connectionId`. */
export const ownMetadata = (
  vector: Pick<VectorizeVector, 'metadata'> | undefined,
  connectionId: string,
) => (vector?.metadata?.connection === connectionId ? vector.metadata : undefined);
