import type { IOutgoingMessage } from '../../types';
import { Outbox, type OutboxHost } from '../outbox';
import type { CreateDraftData } from '../schemas';
import { sqliteStorage } from './sqlite-storage';
import { DatabaseSync } from 'node:sqlite';
import { vi } from 'vitest';

/** An outbox whose mailbox is made of fakes; `mail` is what `hold` holds unless told. */
export const outboxOf = (mail: IOutgoingMessage) => {
  const db = new DatabaseSync(':memory:');
  const blobs = new Map<string, string>();
  const host = {
    storage: sqliteStorage(() => db),
    mail: {
      put: async (id, email) => blobs.set(id, email),
      get: async (id) => blobs.get(id) ?? null,
      delete: async (id) => blobs.delete(id),
      list: vi.fn(async () => [] as { id: string; at: number }[]),
    },
    owner: vi.fn(async () => ({ userId: 'ann', undoSeconds: 5, connected: true })),
    open: vi.fn(async () => {}),
    send: vi.fn<OutboxHost['send']>(async () => ({ threadId: 'sent-thread' })),
    hasDraft: vi.fn(async (): Promise<boolean | null> => true),
    keepClaim: vi.fn(async () => true),
    releaseClaim: vi.fn(async () => {}),
    draftMessage: vi.fn(async () => 'draft-message'),
    saveDraft: vi.fn(
      async (draft: CreateDraftData, _home?: string): Promise<string | null> =>
        draft.id ?? 'new-draft',
    ),
    usage: vi.fn(async () => null),
    sent: vi.fn(),
    wake: vi.fn(async () => {}),
  } satisfies OutboxHost;
  const hold = async (input: Partial<Parameters<Outbox['hold']>[0]> = {}) => {
    const held = await outbox.hold({ mail, ...input });
    if ('refused' in held) throw new Error(held.refused);
    return held.id;
  };
  const outbox = new Outbox(host);
  return { host, blobs, outbox, hold };
};
