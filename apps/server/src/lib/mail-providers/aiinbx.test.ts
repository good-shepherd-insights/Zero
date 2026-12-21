import { beforeEach, describe, expect, it, vi } from 'vitest';

const deliverMail = vi.fn(async () => ({ threadId: 't', created: true }));
const findMailboxesByAddress = vi.fn();
const fetchAiInbxEmail = vi.fn(async () => ({}));

const env = vi.hoisted((): Record<string, string | undefined> => ({}));
vi.mock('../../env', () => ({ env }));
vi.mock('../server-utils', () => ({
  getZeroAgent: async () => ({ deliverMail }),
  withDb: (run: (db: unknown) => unknown) => run({}),
}));
vi.mock('./cloudflare', () => ({
  cloudflare: { capabilities: {} },
  hostedMailboxHooks: () => ({}),
}));
vi.mock('../cloudflare-mail/mailboxes', () => ({
  findMailboxesByAddress: (...args: unknown[]) => findMailboxesByAddress(...args),
  hostedSettingsFor: vi.fn(),
}));
vi.mock('../driver/aiinbx', async (actual) => ({
  ...(await actual<typeof import('../driver/aiinbx')>()),
  fetchAiInbxEmail: (...args: unknown[]) => fetchAiInbxEmail(...(args as [])),
  aiInbxEmailToRaw: async () => new Uint8Array([1]),
}));

const ctx = { waitUntil: vi.fn() };
const { aiinbx } = await import('./aiinbx');

const signed = async (body: string, secret = 'whsec_test') => {
  const t = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}.${body}`));
  return new Request('https://api.test/inbound/aiinbx', {
    method: 'POST',
    body,
    headers: { 'AIInbx-Signature': `t=${t},v1=${Buffer.from(mac).toString('hex')}` },
  });
};

const received = JSON.stringify({
  id: 'evt_1',
  type: 'email.received',
  data: { email_id: 'eml_1', delivered_to: ['Me@Cold.test'] },
});

describe('AI Inbx inbound webhook', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(env, { AIINBX_API_KEY: 'key', AIINBX_WEBHOOK_SECRET: 'whsec_test' });
  });

  it('answers 400 to a signed body that is not a received event', async () => {
    for (const body of ['not json', JSON.stringify({ type: 'email.received', data: {} })])
      expect((await aiinbx.inbound!.webhook!(await signed(body), ctx)).status).toBe(400);
    expect(deliverMail).not.toHaveBeenCalled();
  });

  it('files a received email in every mailbox it was delivered to', async () => {
    findMailboxesByAddress.mockResolvedValue([{ connectionId: 'c1', address: 'me@cold.test' }]);
    const response = await aiinbx.inbound!.webhook!(await signed(received), ctx);
    expect(response.status).toBe(204);
    expect(findMailboxesByAddress).toHaveBeenCalledWith({}, ['me@cold.test'], aiinbx.id);
    expect(fetchAiInbxEmail).toHaveBeenCalledWith('key', 'eml_1');
    expect(deliverMail).toHaveBeenCalledWith(new Uint8Array([1]));
  });

  it('rejects a bad signature and files nothing', async () => {
    const response = await aiinbx.inbound!.webhook!(await signed(received, 'whsec_wrong'), ctx);
    expect(response.status).toBe(401);
    expect(deliverMail).not.toHaveBeenCalled();
  });

  it('acknowledges other events and mail for addresses that are not ours', async () => {
    findMailboxesByAddress.mockResolvedValue([]);
    expect((await aiinbx.inbound!.webhook!(await signed(received), ctx)).status).toBe(204);
    const sent = JSON.stringify({ id: 'evt_2', type: 'email.sent', data: {} });
    expect((await aiinbx.inbound!.webhook!(await signed(sent), ctx)).status).toBe(204);
    expect(deliverMail).not.toHaveBeenCalled();
  });

  it('answers 503 until its secrets are set', async () => {
    env.AIINBX_WEBHOOK_SECRET = undefined;
    const response = await aiinbx.inbound!.webhook!(await signed(received), ctx);
    expect(response.status).toBe(503);
  });
});
