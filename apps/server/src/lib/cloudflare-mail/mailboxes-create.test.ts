import { describe, expect, it, vi } from 'vitest';
import type { DB } from '../../db';

vi.mock('../../env', () => ({ env: {} }));

const { createHostedMailbox, MailboxTakenError } = await import('./mailboxes');

const failingDb = (error: unknown) =>
  ({ transaction: () => Promise.reject(error) }) as unknown as DB;
const input = {
  userId: 'u1',
  address: 'me@hosted.test',
  domain: 'hosted.test',
  name: null,
  providerId: 'cloudflare' as const,
};

describe('createHostedMailbox', () => {
  it('turns a unique violation from a racing create into MailboxTakenError, also when wrapped', async () => {
    await expect(createHostedMailbox(failingDb({ code: '23505' }), input)).rejects.toBeInstanceOf(
      MailboxTakenError,
    );
    const wrapped = new Error('query failed', { cause: { code: '23505' } });
    await expect(createHostedMailbox(failingDb(wrapped), input)).rejects.toBeInstanceOf(
      MailboxTakenError,
    );
  });

  it('passes any other error through', async () => {
    const other = Object.assign(new Error('down'), { code: '08006' });
    await expect(createHostedMailbox(failingDb(other), input)).rejects.toBe(other);
  });
});
