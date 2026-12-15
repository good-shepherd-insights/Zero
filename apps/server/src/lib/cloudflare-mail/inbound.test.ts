import { handleInboundEmail } from './inbound';
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ mailbox: undefined as { connectionId: string } | undefined }));
vi.mock('../../db', () => ({ createDb: () => ({ db: {}, conn: { end: async () => {} } }) }));
vi.mock('./mailboxes', () => ({ findMailboxByAddress: async () => mocks.mailbox }));
vi.mock('../server-utils', () => ({ getZeroAgent: vi.fn() }));

const message = () =>
  ({ to: 'Nobody@Biz.test', rawSize: 10, setReject: vi.fn() }) as unknown as ForwardableEmailMessage;

describe('Cloudflare inbound email', () => {
  it('declines an address with no hosted mailbox, leaving the reject to the caller', async () => {
    const email = message();
    expect(await handleInboundEmail(email, { HYPERDRIVE: { connectionString: '' } } as never)).toBe(false);
    expect(email.setReject).not.toHaveBeenCalled();
  });
});
