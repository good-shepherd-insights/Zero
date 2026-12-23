import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { TRY_AGAIN } from '../driver/types';
import * as schema from '../../db/schema';
import type { DB } from '../../db';

const pg = new PGlite();
const db = drizzle(pg, { schema }) as unknown as DB;
await pg.exec(`CREATE TABLE mail0_organization (id text PRIMARY KEY, name text NOT NULL, postal_address text);
  CREATE TABLE mail0_member (id text PRIMARY KEY, organization_id text NOT NULL, user_id text NOT NULL, role text NOT NULL);
  CREATE TABLE mail0_organization_domain (domain text PRIMARY KEY, organization_id text NOT NULL);
  CREATE TABLE mail0_connection (id text PRIMARY KEY, provider_id text NOT NULL, user_id text NOT NULL, email text NOT NULL);
  CREATE TABLE mail0_hosted_mailbox (address text PRIMARY KEY, connection_id text NOT NULL, payer_id text);
  CREATE TABLE mail0_outreach_opt_out (organization_id text NOT NULL REFERENCES mail0_organization, address text NOT NULL, reason text NOT NULL, created_at timestamp NOT NULL, PRIMARY KEY (organization_id, address));
  INSERT INTO mail0_organization VALUES ('acme', 'Example Comfort'), ('other', 'Example Roofing'), ('new', 'Example Plumbing');
  INSERT INTO mail0_member VALUES ('1', 'acme', 'ann', 'member'), ('2', 'new', 'cy', 'owner');
  INSERT INTO mail0_organization_domain VALUES ('acme.test', 'acme'), ('new.test', 'new');
  INSERT INTO mail0_connection VALUES ('box-ann', 'aiinbx', 'ann', 'ann@acme.test');
  INSERT INTO mail0_hosted_mailbox VALUES ('ann@acme.test', 'box-ann');`);
afterAll(() => pg.close());

const run = (work: (db: DB) => unknown) => work(db);
let mailbox = { id: 'box-ann', userId: 'ann', email: 'ann@acme.test' };
vi.mock('../../env', () => ({
  env: {
    AIINBX_API_KEY: 'test-key',
    VITE_PUBLIC_BACKEND_URL: 'https://api.test',
    VITE_PUBLIC_APP_URL: 'https://app.test',
    CREDENTIALS_ENCRYPTION_KEYS: `1:${btoa('k'.repeat(32))}`,
  },
}));
vi.mock('../services', () => ({ redis: () => ({}) }));
vi.mock('../server-timing', () => ({
  withServerTiming: (_c: unknown, _name: string, work: () => unknown) => work(),
}));
vi.mock('../server-utils', () => ({
  getActiveConnection: async () => ({ ...mailbox, providerId: 'aiinbx', mailType: null }),
  withDb: run,
  withFreshDb: run,
  getZeroAgent: async () => ({}),
}));

/** A stand-in for AI Inbx: lists in pages of 100, and fails on anything but reading. */
type Item = Record<string, unknown>;
let lists: Record<string, Item[]>;
let down = false;
const entry = (address: string, space_id: string | null, reason = 'unsubscribe') => ({
  address,
  space_id,
  reason,
  created_at: '2026-12-01T10:00:00Z',
});
vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
  if ((init.method ?? 'GET') !== 'GET') throw new Error(`Not a read: ${init.method} ${input}`);
  if (down) return Response.json({ code: 'unavailable' }, { status: 503 });
  const { pathname, searchParams: query } = new URL(input);
  const list = (lists[pathname.replace('/api/v2', '')] ?? []).filter((item) =>
    Object.entries({ external_id: 'external_id', space: 'space_id', type: 'type' }).every(
      ([asked, field]) => !query.has(asked) || item[field] === query.get(asked),
    ),
  );
  const from = Number(query.get('cursor') ?? 0);
  const to = from + Number(query.get('limit'));
  return Response.json({
    data: list.slice(from, to),
    next_cursor: to < list.length ? String(to) : null,
  });
});

const { copyOptOuts } = await import('./copy-opt-outs');
const { marketingTerms } = await import('./terms');
const { openUnsubscriber } = await import('./link');
const { cleanMailHtml } = await import('../sanitize-tip-tap-html');
const { sendingRouter } = await import('../../trpc/routes/sending');
const kept = async () =>
  (
    await pg.query<{ who: string }>(
      "SELECT organization_id || ' ' || address || ' ' || reason AS who FROM mail0_outreach_opt_out ORDER BY 1",
    )
  ).rows.map(({ who }) => who);

beforeEach(async () => {
  await pg.exec('DELETE FROM mail0_outreach_opt_out');
  down = false;
  lists = {
    '/spaces': [
      { id: 'spc_1', external_id: 'acme' },
      { id: 'spc_2', external_id: 'other' },
      { id: 'spc_3', external_id: 'on-another-deployment' },
    ],
    '/suppressions': [
      entry('Lee@example.com', 'spc_1'),
      entry('kim@example.com', 'spc_1', 'complaint'),
      entry('lee@example.com', 'spc_2'),
      entry('sam@example.com', 'spc_3'),
      entry('dead@example.com', null, 'bounce'),
      entry('stray@example.com', null),
    ],
  };
});

describe('the opt-outs a provider keeps', () => {
  it('are copied to the business they are of, once', async () => {
    expect(await copyOptOuts(db)).toEqual({
      found: { unsubscribe: 2, complaint: 1 },
      added: { unsubscribe: 2, complaint: 1 },
      unowned: 1,
    });
    const all = [
      'acme kim@example.com complaint',
      'acme lee@example.com unsubscribe',
      'other lee@example.com unsubscribe',
    ];
    expect(await kept()).toEqual(all);
    expect(await copyOptOuts(db)).toMatchObject({ added: {} });
    expect(await kept()).toEqual(all);
  });

  it("are one business's when asked for one, over every page", async () => {
    for (let i = 0; i < 250; i++) lists['/suppressions']!.push(entry(`p${i}@example.com`, 'spc_1'));
    expect(await copyOptOuts(db, 'acme')).toMatchObject({
      added: { unsubscribe: 251, complaint: 1 },
    });
    expect((await kept()).every((who) => who.startsWith('acme '))).toBe(true);
  });

  it('are none for a business with no space, which is not made', async () => {
    expect(await copyOptOuts(db, 'new')).toEqual({ found: {}, added: {}, unowned: 0 });
  });
});

describe('a marketing email', () => {
  const people = ['jo@example.com', 'lee@example.com'];
  const address = (text: string | null) =>
    pg.query("UPDATE mail0_organization SET postal_address = $1 WHERE id = 'acme'", [text]);
  beforeEach(() => address('1 <Main> Street'));

  it('goes with the postal address and a link of their own to all who didn’t opt out', async () => {
    const terms = await marketingTerms('box-ann', people);
    // lee is on the provider's list alone until this send.
    expect([...terms.keys()]).toEqual(['jo@example.com']);
    const { footer, headers } = terms.get('jo@example.com')!;
    const [, page] = /href="(.*?)"/.exec(footer)!;
    const token = page!.replace('https://app.test/unsubscribe/', '');
    expect(await openUnsubscriber(token)).toEqual({
      organizationId: 'acme',
      address: 'jo@example.com',
    });
    expect(headers).toEqual({
      'List-Unsubscribe': `<https://api.test/api/public/unsubscribe/${token}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    });
    expect(footer).toContain('Example Comfort, 1 &lt;Main&gt; Street');
    expect(footer).toContain('>Unsubscribe</a>');
    // Drivers clean what they send.
    expect(cleanMailHtml(footer).replace('<br />', '<br>')).toBe(footer);
    // A second try must be the same email.
    expect(await marketingTerms('box-ann', people)).toEqual(terms);
  });

  it('is refused for good without a postal address', async () => {
    await address(null);
    await expect(marketingTerms('box-ann', people)).rejects.toMatchObject({
      fate: { is: 'notSent', reason: 'noPostalAddress' },
    });
  });

  it('waits for another try when who opted out can’t be read', async () => {
    down = true;
    await expect(marketingTerms('box-ann', people)).rejects.toMatchObject({ fate: TRY_AGAIN });
  });
});

describe('Settings', () => {
  const optOuts = (userId: string, email: string) => {
    mailbox = { id: `box-${userId}`, userId, email };
    return sendingRouter
      .createCaller({
        sessionUser: { id: userId },
        c: { res: new Response(), var: {} },
      } as never)
      .optOuts();
  };

  it('shows the whole list the first time, before any daily run', async () => {
    const list = await optOuts('ann', 'ann@acme.test');
    expect(list?.map(({ address }) => address).sort()).toEqual([
      'kim@example.com',
      'lee@example.com',
    ]);
    expect(list?.[0]?.createdAt).toBe('2026-12-01T10:00:00.000Z');
    expect(await optOuts('cy', 'cy@new.test')).toEqual([]);
  });

  it("fails, and shows no shorter list, when the provider's can't be read", async () => {
    await optOuts('ann', 'ann@acme.test');
    down = true;
    await expect(optOuts('ann', 'ann@acme.test')).rejects.toThrow();
  });
});
