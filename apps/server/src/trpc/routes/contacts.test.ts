import { afterAll, beforeEach, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '../../db/schema';
import type { DB } from '../../db';

const pg = new PGlite();
const db = drizzle(pg, { schema }) as unknown as DB;
const contacts = vi.fn(async (..._args: unknown[]) => ({ answer: [], reading: false }));
const getZeroAgent = vi.fn(async (..._args: unknown[]) => ({ contacts }));

vi.mock('../../env', () => ({ env: {} }));
vi.mock('../../lib/services', () => ({ redis: () => ({}) }));
// Only the fresh read is there: a cached one would let a removed member in a little longer.
vi.mock('../../lib/server-utils', () => ({
  getZeroAgent,
  withFreshDb: <T>(run: (db: DB) => Promise<T>) => run(db),
}));

const { contactsRouter } = await import('./contacts');
const as = (id: string) => contactsRouter.createCaller({ sessionUser: { id } } as never);

await pg.exec(`CREATE TABLE mail0_user (id text PRIMARY KEY, name text NOT NULL);
  CREATE TABLE mail0_member (id text PRIMARY KEY, organization_id text NOT NULL, user_id text NOT NULL, role text NOT NULL DEFAULT 'member');
  CREATE TABLE mail0_organization_domain (domain text PRIMARY KEY, organization_id text NOT NULL);
  CREATE TABLE mail0_connection (id text PRIMARY KEY, user_id text NOT NULL, email text NOT NULL, name text, provider_id text NOT NULL);
  CREATE TABLE mail0_hosted_address (address text PRIMARY KEY, connection_id text, name text, is_default boolean NOT NULL DEFAULT false, created_at timestamp NOT NULL DEFAULT now(), deleted_at timestamp);
  INSERT INTO mail0_hosted_address (address, connection_id) VALUES ('sales@acme.test', 'ann-work');
  INSERT INTO mail0_user VALUES ('ann', 'Ann'), ('bo', 'Bo Hale'), ('cy', 'Cy'), ('di', 'Di');
  INSERT INTO mail0_organization_domain VALUES ('acme.test', 'acme'), ('acme-two.test', 'acme'), ('other.test', 'other');
  INSERT INTO mail0_connection VALUES
    ('ann-work', 'ann', 'Ann@acme.test', null, 'cloudflare'),
    ('ann-home', 'ann', 'ann@home.test', null, 'google'),
    ('bo-work', 'bo', 'Bo@acme-two.test', '', 'cloudflare'),
    ('bo-home', 'bo', 'bo@home.test', null, 'google'),
    ('bo-typed', 'bo', 'ceo@acme.test', 'The CEO', 'imap'),
    ('cy-work', 'cy', 'cy@other.test', null, 'cloudflare'),
    ('di-work', 'di', 'di@acme.test', 'Di Cole', 'cloudflare');`);
beforeEach(async () => {
  vi.clearAllMocks();
  await pg.exec(`DELETE FROM mail0_member;
    INSERT INTO mail0_member VALUES ('1', 'acme', 'ann'), ('2', 'acme', 'bo'), ('3', 'other', 'cy'), ('4', 'acme', 'di')`);
});
afterAll(() => pg.close());

const annWork = { email: 'Ann@acme.test', tagsFolders: true };
/** What the mailbox's store is told about who is around it. */
const circle = (own: string, ...colleagues: { email: string; name: string }[]) => ({
  own: own === annWork.email ? [own, 'sales@acme.test'] : [own],
  colleagues,
});
const bo = { email: 'bo@acme-two.test', name: 'Bo Hale' };
const di = { email: 'di@acme.test', name: 'Di Cole' };

it('gives a business mailbox the other people of its business, by their work address', async () => {
  await as('ann').suggest({ connectionId: 'ann-work', query: ' b ' });
  expect(getZeroAgent).toHaveBeenCalledExactlyOnceWith('ann-work', { initializeAuth: false });
  expect(contacts).toHaveBeenCalledExactlyOnceWith(
    annWork,
    'suggest',
    'b',
    circle('Ann@acme.test', bo, di),
  );
});

it("keeps a person's own mailbox and their business one apart", async () => {
  await as('ann').list({ connectionId: 'ann-home' });
  const asked = { query: undefined, hidden: undefined, offset: 0 };
  expect(contacts).toHaveBeenCalledExactlyOnceWith(
    { email: 'ann@home.test', tagsFolders: true },
    'list',
    asked,
    circle('ann@home.test'),
  );
});

it('shows the business to nobody who left it, at once', async () => {
  await pg.exec("DELETE FROM mail0_member WHERE user_id IN ('ann', 'di')");
  await as('ann').suggest({ connectionId: 'ann-work', query: 'b' });
  expect(contacts).toHaveBeenLastCalledWith(annWork, 'suggest', 'b', circle('Ann@acme.test'));
  await as('bo').suggest({ connectionId: 'bo-work', query: 'b' });
  expect(contacts).toHaveBeenLastCalledWith(
    { email: 'Bo@acme-two.test', tagsFolders: true },
    'suggest',
    'b',
    circle('Bo@acme-two.test'),
  );
});

it("refuses every call on someone else's mailbox, a colleague's too", async () => {
  const connectionId = 'ann-work';
  const email = 'x@else.test';
  for (const id of ['bo', 'cy']) {
    const { list, suggest, save, setHidden, setDeleted } = as(id);
    for (const call of [
      list({ connectionId }),
      suggest({ connectionId, query: 'a' }),
      save({ connectionId, email, name: 'X' }),
      setHidden({ connectionId, email, hidden: true }),
      setDeleted({ connectionId, email, deleted: true }),
    ])
      await expect(call).rejects.toMatchObject({ reason: 'mailboxNotFound' });
  }
  expect(getZeroAgent).not.toHaveBeenCalled();
});

it('takes a full address and a clean name, and keeps the name of a hidden colleague', async () => {
  const { save, setHidden } = as('ann');
  const connectionId = 'ann-work';
  await expect(save({ connectionId, email: 'luis@chesapeake', name: '' })).rejects.toThrow();
  await save({ connectionId, email: ' Luis@Else.test ', name: 'Luis\r\nBcc: "x"' });
  expect(contacts).toHaveBeenLastCalledWith(annWork, 'save', {
    email: 'luis@else.test',
    name: 'Luis Bcc: x',
  });
  await setHidden({ connectionId, email: 'DI@acme.test', hidden: true });
  expect(contacts).toHaveBeenLastCalledWith(annWork, 'setHidden', di, true);
});

it('changes nothing about a colleague but whether they are hidden', async () => {
  const { save, setDeleted } = as('ann');
  const entry = { connectionId: 'ann-work', email: 'Di@acme.test' };
  for (const call of [save({ ...entry, name: 'X' }), setDeleted({ ...entry, deleted: true })])
    await expect(call).rejects.toMatchObject({ reason: 'contactIsColleague' });
  expect(contacts).not.toHaveBeenCalled();
});

it('says while older mail is still being read', async () => {
  contacts.mockResolvedValueOnce({ answer: [], reading: true });
  const asked = as('ann').suggest({ connectionId: 'ann-work', query: 'b' });
  expect(await asked).toEqual({ people: [], reading: true });
});
