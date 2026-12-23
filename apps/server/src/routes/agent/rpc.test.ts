import { describe, expect, it, vi } from 'vitest';

vi.mock('cloudflare:workers', () => ({ RpcTarget: class {} }));
vi.mock('.', () => ({ ZeroDriver: class {} }));
vi.mock('../../lib/thread-list-page', () => ({ withThreadListSummaries: vi.fn() }));
const { DriverRpcDO } = await import('./rpc');

describe('label changes from the app and the AI tools', () => {
  it('go through the mailbox, which routes them in one place', async () => {
    const modifyLabels = vi.fn(async () => []);
    const rpc = new DriverRpcDO({ modifyLabels } as never, 'conn-1');
    await rpc.modifyLabels(['t1'], ['K_WmVyb19QcmFjdGljZQ', 'SNOOZED'], ['INBOX']);
    expect(modifyLabels).toHaveBeenCalledWith(
      ['t1'],
      ['K_WmVyb19QcmFjdGljZQ', 'SNOOZED'],
      ['INBOX'],
    );
  });
});
