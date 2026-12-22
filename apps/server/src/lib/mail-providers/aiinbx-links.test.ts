import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MailboxLimitError } from '../usage';
import { SignJWT } from 'jose';

const env = vi.hoisted(
  (): Record<string, string | undefined> => ({
    AIINBX_API_KEY: 'key',
    BETTER_AUTH_SECRET: 'test-secret',
    VITE_PUBLIC_APP_URL: 'https://app.test',
  }),
);
const {
  linkedThere,
  calls,
  driver,
  openHostedMailbox,
  countReceived,
  endAddOns,
  markAddOns,
  deliverMail,
  db,
} = vi.hoisted(() => {
  const rows: { next: unknown[][] } = { next: [] };
  const linkedThere: { id: string; address: string; metadata: Record<string, string> }[] = [];
  const sets: unknown[] = [];
  const chain: Record<string, unknown> = {};
  for (const step of ['select', 'from', 'innerJoin', 'where', 'update', 'for'])
    chain[step] = () => chain;
  chain.set = (values: unknown) => (sets.push(values), chain);
  chain.limit = async () => rows.next.shift() ?? [];
  chain.returning = async () => [{ payerId: 'biz' }];
  chain.transaction = (run: (tx: unknown) => unknown) => run(chain);
  return {
    linkedThere,
    calls: { rows, sets },
    db: chain,
    driver: {
      aiInbxAccountName: vi.fn(async () => 'Ann'),
      aiInbxEmailToRaw: vi.fn(async () => new Uint8Array([1])),
      aiInbxMailboxes: vi.fn(async function* () {
        yield* linkedThere;
      }),
      aiInbxLinkUrl: vi.fn(async (_key: string, _link: { metadata: { claims: string } }) => 'url'),
      aiInbxSpace: vi.fn(async () => 'spc_1'),
      aiInbxUnlink: vi.fn(async (_key: string, _id: string) => undefined),
      fetchAiInbxEmail: vi.fn(async () => ({ from: { address: 'lead@else.test' } })),
    },
    openHostedMailbox: vi.fn(async (..._args: unknown[]) => undefined),
    countReceived: vi.fn(async () => true),
    endAddOns: vi.fn(async (..._args: unknown[]) => true),
    markAddOns: vi.fn(),
    deliverMail: vi.fn(async () => undefined),
  };
});
vi.mock('../../env', () => ({ env }));
vi.mock('../driver/aiinbx', () => driver);
vi.mock('../cloudflare-mail/open-mailbox', () => ({ openHostedMailbox }));
vi.mock('../usage', async (actual) => ({
  ...(await actual<typeof import('../usage')>()),
  countReceived,
  assertMailboxAllowance: vi.fn(),
  lockMailboxes: vi.fn(),
  lockPayer: vi.fn(),
}));
vi.mock('../usage/add-ons', () => ({ clearAddOns: vi.fn(), endAddOns, markAddOns }));
vi.mock('../zitadel', () => ({ personOf: async (_db: unknown, id: string) => ({ sub: id }) }));
vi.mock('../server-utils', () => ({
  getZeroAgent: async () => ({ deliverMail }),
  withDb: (run: (db: unknown) => unknown) => run(db),
}));

const { linkApps, linkEvent, memberLeft, startLink, unlinkAddress } = await import(
  './aiinbx-links'
);

const later = vi.fn();
const mailbox = {
  id: 'c1',
  userId: 'ann',
  email: 'ann@gmail.test',
  payerId: 'biz',
  linkedId: 'mbx_1',
  account: 'google',
};
const connected = (claims: string) => ({
  type: 'mailbox.connected',
  data: {
    mailbox_id: 'mbx_1',
    address: 'Ann@Gmail.test',
    provider: 'google',
    metadata: { claims },
  },
});
const mail = (created_at = new Date().toISOString()) => ({
  type: 'email.received',
  id: 'evt_1',
  created_at,
  data: { mailbox_id: 'mbx_1', email_id: 'eml_1' },
});
const signedLink = async () => {
  await startLink('key', { userId: 'ann', payerId: 'biz', account: 'google', appId: 'app_1' });
  return driver.aiInbxLinkUrl.mock.lastCall![1].metadata.claims;
};

describe('linked accounts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    calls.rows.next = [];
    calls.sets.length = 0;
  });

  it('offers only the account kinds with an app', () => {
    expect([...linkApps({ AIINBX_LINK_APPS: 'google:app_1, yahoo:app_2, microsoft:' })]).toEqual([
      ['google', 'app_1'],
    ]);
    expect(linkApps({}).size).toBe(0);
  });

  it('opens the mailbox for whoever started the link, paid for by their business', async () => {
    const response = await linkEvent('key', connected(await signedLink()), later);
    expect(response?.status).toBe(204);
    expect(openHostedMailbox.mock.lastCall![2]).toMatchObject({
      userId: 'ann',
      address: 'ann@gmail.test',
      providerId: 'aiinbxLinked',
      linked: { payerId: 'biz', linkedId: 'mbx_1', linkedAccount: 'google' },
    });
  });

  it("opens nothing for metadata it didn't sign", async () => {
    const forged = await new SignJWT({ userId: 'ann', payerId: 'biz' })
      .setProtectedHeader({ alg: 'HS256' })
      .setAudience('aiinbx-link')
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode('other-secret'));
    for (const claims of ['', forged]) await linkEvent('key', connected(claims), later);
    expect(openHostedMailbox).not.toHaveBeenCalled();
  });

  it('brings back the mailbox of an account signed in again', async () => {
    calls.rows.next = [[mailbox]];
    await linkEvent('key', connected(await signedLink()), later);
    expect(openHostedMailbox).not.toHaveBeenCalled();
    expect(calls.sets).toMatchObject([{ accessToken: expect.any(String) }, { linkedId: 'mbx_1' }]);
  });

  it('ends a link no mailbox may use, unless another mailbox holds it', async () => {
    const event = connected(await signedLink());
    openHostedMailbox.mockRejectedValue(new MailboxLimitError());
    await linkEvent('key', event, later);
    expect(driver.aiInbxUnlink).toHaveBeenCalledWith('key', 'mbx_1');
    driver.aiInbxUnlink.mockClear();
    calls.rows.next = [[], [{ ...mailbox, userId: 'bo' }]];
    await linkEvent('key', event, later);
    expect(driver.aiInbxUnlink).not.toHaveBeenCalled();
  });

  it('files received mail, and ends the link past what is paid for', async () => {
    calls.rows.next = [[mailbox]];
    expect((await linkEvent('key', mail(), later))?.status).toBe(204);
    expect(deliverMail).toHaveBeenCalledOnce();
    expect(driver.aiInbxUnlink).not.toHaveBeenCalled();

    // Read to file it, then who pays, then again under the locks.
    calls.rows.next = [[mailbox], [mailbox], [mailbox]];
    countReceived.mockResolvedValueOnce(false);
    await linkEvent('key', mail(), later);
    expect(deliverMail).toHaveBeenCalledTimes(2);
    expect(driver.aiInbxUnlink).toHaveBeenCalledWith('key', 'mbx_1');
    expect(calls.sets).toMatchObject([{ accessToken: null }, { linkedId: null }]);
  });

  it("counts but doesn't file mail the person sent from the account itself", async () => {
    calls.rows.next = [[mailbox]];
    driver.fetchAiInbxEmail.mockResolvedValueOnce({ from: { address: 'Ann@gmail.test' } });
    await linkEvent('key', mail(), later);
    expect(deliverMail).not.toHaveBeenCalled();
    expect(countReceived).toHaveBeenCalledOnce();
  });

  it('asks for mail again while its mailbox may still be opening, then lets it go', async () => {
    expect((await linkEvent('key', mail(), later))?.status).toBe(503);
    expect((await linkEvent('key', mail('2026-01-01T00:00:00Z'), later))?.status).toBe(204);
  });

  it('finds a removed address at AI Inbx, and ends only links it started', async () => {
    const metadata = { claims: await signedLink() };
    linkedThere.push(
      { id: 'mbx_theirs', address: 'ann@gmail.test', metadata: {} },
      { id: 'mbx_other', address: 'bo@gmail.test', metadata },
      { id: 'mbx_1', address: 'Ann@gmail.test', metadata },
    );
    vi.useFakeTimers({ now: Date.now() + 30 * 86_400_000 });
    await unlinkAddress('ann@gmail.test').finally(() => vi.useRealTimers());
    expect(driver.aiInbxUnlink.mock.calls).toEqual([['key', 'mbx_1']]);
  });

  it("ends every link a business pays for someone who left it, past one's failure", async () => {
    const second = { ...mailbox, id: 'c2', linkedId: 'mbx_2' };
    calls.rows.next = [[mailbox], [second], [second], [second]];
    driver.aiInbxUnlink.mockRejectedValueOnce(new Error('down'));
    const left = { userId: 'ann', organizationId: 'biz', removedBy: 'boss' };
    endAddOns.mockResolvedValueOnce(false);
    expect(await memberLeft(left)).toBe(false);
    // Noted before the first payer goes, and asked by whoever removed them once every link is off.
    expect(markAddOns).toHaveBeenCalled();
    expect(endAddOns.mock.calls).toEqual([
      [db, { payerId: 'biz', providerId: 'aiinbxLinked', person: { sub: 'boss' } }],
    ]);
    expect(driver.aiInbxUnlink.mock.calls).toEqual([
      ['key', 'mbx_1'],
      ['key', 'mbx_2'],
    ]);
    // The first keeps its link's id, so its next email ends the link.
    expect(calls.sets).toMatchObject([
      { payerId: null },
      { payerId: null },
      { accessToken: null },
      { linkedId: null },
    ]);
  });

  it('leaves the plan alone when whoever left had nothing linked', async () => {
    expect(await memberLeft({ userId: 'bo', organizationId: 'biz', removedBy: 'boss' })).toBe(true);
    expect(endAddOns).not.toHaveBeenCalled();
  });

  it('marks an account to sign in again, and leaves other events alone', async () => {
    calls.rows.next = [[mailbox], [mailbox]];
    const event = { type: 'mailbox.needs_reauth', data: { mailbox_id: 'mbx_1' } };
    expect((await linkEvent('key', event, later))?.status).toBe(204);
    expect(calls.sets).toMatchObject([{ accessToken: null }]);
    // Signed in again meanwhile: the event is about the link before.
    calls.rows.next = [[mailbox], [{ ...mailbox, linkedId: 'mbx_new' }]];
    await linkEvent('key', event, later);
    expect(calls.sets).toHaveLength(1);
    const hosted = { ...mail(), data: { mailbox_id: null, email_id: 'eml_1' } };
    expect(await linkEvent('key', hosted, later)).toBeNull();
  });
});
