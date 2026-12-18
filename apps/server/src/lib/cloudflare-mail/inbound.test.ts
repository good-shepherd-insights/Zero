import { describe, expect, it, vi } from 'vitest';
import { handleInboundEmail } from './inbound';

const mocks = vi.hoisted(() => ({ find: vi.fn(async () => [] as { connectionId: string }[]) }));
vi.mock('../../db', () => ({ createDb: () => ({ db: {}, conn: { end: async () => {} } }) }));
vi.mock('./mailboxes', () => ({ findMailboxesByAddress: mocks.find }));
vi.mock('../server-utils', () => ({ getZeroAgent: vi.fn() }));

const message = () =>
  ({
    to: 'Nobody@Biz.test',
    rawSize: 10,
    setReject: vi.fn(),
  }) as unknown as ForwardableEmailMessage;

describe('Cloudflare inbound email', () => {
  it('declines an address with no hosted mailbox, leaving the reject to the caller', async () => {
    const email = message();
    expect(await handleInboundEmail(email, { HYPERDRIVE: { connectionString: '' } } as never)).toBe(
      false,
    );
    expect(email.setReject).not.toHaveBeenCalled();
    // Only Cloudflare mailboxes take Routing mail: another provider's at the address gets none.
    expect(mocks.find).toHaveBeenCalledWith({}, ['nobody@biz.test'], 'cloudflare');
  });
});
