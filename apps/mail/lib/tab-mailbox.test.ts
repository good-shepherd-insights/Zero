import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { createTRPCClient, httpBatchLink } from '@trpc/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AppRouter } from '@zero/server/trpc';
import superjson from 'superjson';

const store = new Map<string, string>();
vi.stubGlobal('sessionStorage', {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => store.set(key, value),
  removeItem: (key: string) => store.delete(key),
});

type Answers = Record<string, () => unknown>;
let tab: typeof import('./tab-mailbox');
let client: QueryClient;
let calls: string[] = [];
const refused = (reason: string) => Object.assign(new Error(reason), { data: { reason } });
const key = (call: string) => [call.split('.')];
/** Loads the page: only what the tab stored is left. Returns a way to show a call's data. */
const load = async (answers: Answers) => {
  client?.clear();
  vi.resetModules();
  tab = await import('./tab-mailbox');
  calls = [];
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  tab.followMailbox(client);
  return (call: string, options = {}) => {
    const queryFn = async () => {
      calls.push(call);
      return answers[call]!();
    };
    new QueryObserver(client, { queryKey: key(call), queryFn, ...options }).subscribe(() => {});
  };
};
const open = (id: string) => async () => {
  await client
    .getMutationCache()
    .build(client, {
      mutationKey: key('connections.setDefault'),
      mutationFn: async (_input: { connectionId: string }) => ({}),
    })
    .execute({ connectionId: id });
};
const settle = () => new Promise((done) => setTimeout(done, 60));
const snapshot = () => tab.taggedCache({ timestamp: 1, buster: '', clientState: {} as never });
const times = (call: string) => calls.filter((name) => name === call).length;

beforeEach(() => store.clear());
afterEach(() => client.clear());

it('names none in a new tab, then the one the server says, also after a reload', async () => {
  let show = await load({ 'connections.getDefault': () => ({ id: 'shop' }) });
  expect(tab.mailboxHeader()).toEqual({});
  show('connections.getDefault');
  await settle();
  expect(tab.mailboxHeader()).toEqual({ 'X-Mailbox-Id': 'shop' });
  expect(times('connections.getDefault')).toBe(1);
  show = await load({ 'connections.getDefault': () => ({ id: 'shop' }) });
  expect(tab.mailboxHeader()).toEqual({ 'X-Mailbox-Id': 'shop' });
});

it('a switch here: names the new one at once, and saves no data as its own before it answers', async () => {
  let id = 'shop';
  const show = await load({ 'connections.getDefault': () => ({ id }) });
  show('connections.getDefault');
  await settle();
  const old = snapshot();
  expect(tab.ownCache(old)).toBe(old);
  await open('home')();
  expect(tab.mailboxHeader()).toEqual({ 'X-Mailbox-Id': 'home' });
  expect(tab.ownCache(old)).toBeUndefined();
  expect(snapshot().mailbox).toBeNull();
  expect(tab.ownCache(snapshot())).toBeUndefined();
  id = 'home';
  await client.resetQueries();
  expect(tab.ownCache(snapshot())?.mailbox).toBe('home');
});

it('an answer still on its way during a switch is not kept', async () => {
  let answer = (_folders: string[]) => {};
  const slow = new Promise<string[]>((done) => (answer = done));
  let folders: () => unknown = () => slow;
  const show = await load({
    'connections.getDefault': () => ({ id: 'home' }),
    'labels.list': () => folders(),
  });
  show('labels.list');
  await open('home')();
  folders = () => ['Holidays'];
  await client.cancelQueries(); // as the switcher does
  await client.resetQueries();
  answer(['Invoices']);
  await settle();
  expect(client.getQueryData(key('labels.list'))).toEqual(['Holidays']);
});

it("its mailbox is gone: moves to the server's, drops the old addresses at once, reads the rest again", async () => {
  store.set('tab-mailbox', 'shop');
  let gone = false;
  let slow = Promise.resolve();
  const show = await load({
    'connections.getDefault': () => ({ id: gone ? 'home' : 'shop' }),
    'mail.getEmailAliases': async () => {
      await slow;
      return [gone ? 'home@x.test' : 'service@x.test'];
    },
    'mail.get': async () => {
      await slow;
      if (gone) throw refused('unexpected'); // as Gmail does for another mailbox's email
      return 'open email';
    },
    'mail.count': () => {
      if (gone && store.get('tab-mailbox') === 'shop') throw refused('openMailboxGone');
      return gone ? 'home' : 'shop';
    },
  });
  for (const call of ['connections.getDefault', 'mail.count', 'mail.get']) show(call);
  show('mail.getEmailAliases', { initialData: [], staleTime: 0 });
  client.setQueryData(key('notes.list'), ['shop']);
  await settle();
  expect(client.getQueryData(key('mail.getEmailAliases'))).toEqual(['service@x.test']);

  gone = true;
  let answer = () => {};
  slow = new Promise((done) => (answer = done));
  await client.invalidateQueries({ queryKey: key('mail.count') });
  await settle();
  expect(tab.mailboxHeader()).toEqual({ 'X-Mailbox-Id': 'home' });
  // Requests go to the new one now, so the old one's addresses must not be there to send from.
  expect(client.getQueryData(key('mail.getEmailAliases'))).toEqual([]);
  // Nor its open email, which the new one may refuse to know: a reply to it couldn't be sent.
  expect(client.getQueryData(key('mail.get'))).toBeUndefined();
  answer();
  await settle();
  expect(client.getQueryData(key('mail.getEmailAliases'))).toEqual(['home@x.test']);
  expect(client.getQueryData(key('mail.count'))).toBe('home');
  expect(client.getQueryData(key('notes.list'))).toBeUndefined();
  expect(times('connections.getDefault')).toBe(2);
});

it.each(['openMailboxGone', 'unexpected'])(
  'asks once, not in a loop, when even the open mailbox answers %s',
  async (reason) => {
    const refuse = (why: string) => () => {
      throw refused(why);
    };
    const show = await load({
      'connections.getDefault': refuse(reason),
      'mail.count': refuse('openMailboxGone'),
    });
    show('connections.getDefault');
    show('mail.count');
    await settle();
    await settle();
    // Its own first try, and one more for the refused count.
    expect(times('connections.getDefault')).toBeLessThanOrEqual(2);
    expect(times('mail.count')).toBe(1);
  },
);

it("another mailbox's refusal, such as a contact's, does not ask again", async () => {
  const show = await load({
    'connections.getDefault': () => ({ id: 'shop' }),
    'contacts.list': () => {
      throw refused('mailboxNotFound');
    },
  });
  show('connections.getDefault');
  show('contacts.list');
  await settle();
  expect(times('connections.getDefault')).toBe(1);
});

it('keeps no mailbox for whoever signs in next', async () => {
  store.set('tab-mailbox', 'shop');
  const show = await load({ 'connections.getDefault': () => null });
  show('connections.getDefault');
  await settle();
  expect(tab.mailboxHeader()).toEqual({});
  expect(times('connections.getDefault')).toBe(1);
});

/** The app's own way of asking, on a server that notes which mailbox each request names. */
const server = () => {
  const requests: string[] = [];
  const fetch = async (url: unknown, options?: { headers?: unknown }) => {
    const { 'X-Mailbox-Id': mailbox } = options!.headers as Record<string, string>;
    requests.push(`${String(url).match(/trpc\/([\w.]+)/)![1]} in ${mailbox}`);
    await new Promise((done) => setTimeout(done, 20));
    return Response.json([{ result: { data: superjson.serialize({}) } }]);
  };
  const link = httpBatchLink({
    transformer: superjson,
    url: 'http://server/api/trpc',
    methodOverride: 'POST',
    maxItems: 1,
    headers: tab.mailboxHeader,
    fetch,
  });
  return { requests, api: createTRPCClient<AppRouter>({ links: [link] }) };
};
const archive = { threadId: ['t0'], addLabels: [], removeLabels: ['INBOX'] };

it('a request goes to the mailbox it names, also beside one that names none', async () => {
  store.set('tab-mailbox', 'shop');
  await load({});
  const { requests, api } = server();
  const draft = { to: '', subject: '', message: 'x', id: null, threadId: null, fromEmail: null };
  await Promise.all([
    api.drafts.create.mutate(draft, { context: { mailbox: 'home' } }),
    api.drafts.create.mutate(draft),
    api.drafts.create.mutate(draft, { context: { mailbox: null } }),
  ]);
  expect(requests).toEqual([
    'drafts.create in home',
    'drafts.create in shop',
    'drafts.create in shop',
  ]);
});

it('a switch sends what waits for its Undo time first, in the mailbox it belongs to, once', async () => {
  const show = await load({ 'connections.getDefault': () => ({ id: 'shop' }) });
  show('connections.getDefault');
  await settle();
  const { requests, api } = server();
  const drop = vi.fn();
  const wait = () => {
    const send = async () => done() && (await api.mail.modifyLabels.mutate(archive));
    const done = tab.untilSwitch({ send, drop: () => done() && drop() });
    return { send, done };
  };
  const sent = wait();
  const undone = wait();
  expect(undone.done()).toBe(true);
  tab.untilSwitch({ send: () => Promise.reject(new Error('offline')), drop: () => {} });
  let late: ReturnType<typeof wait>;
  await client
    .getMutationCache()
    .build(client, {
      mutationKey: key('connections.setDefault'),
      mutationFn: (input: { connectionId: string }) => {
        late = wait();
        return api.connections.setDefault.mutate(input);
      },
    })
    .execute({ connectionId: 'home' });
  // Taken while the switch was on its way: its mailbox is no longer shown when its time comes.
  expect(drop).toHaveBeenCalledOnce();
  await sent.send();
  await undone.send();
  await late!.send();
  await api.mail.modifyLabels.mutate(archive);
  expect(requests).toEqual([
    'mail.modifyLabels in shop',
    'connections.setDefault in shop',
    'mail.modifyLabels in home',
  ]);
});

it('what waits is dropped when its mailbox is gone', async () => {
  let id = 'shop';
  const show = await load({ 'connections.getDefault': () => ({ id }) });
  show('connections.getDefault');
  await settle();
  const send = vi.fn(async () => {});
  const drop = vi.fn();
  tab.untilSwitch({ send, drop });
  id = 'home';
  await client.invalidateQueries({ queryKey: key('connections.getDefault') });
  await settle();
  expect(tab.tabMailbox()).toBe('home');
  expect([send.mock.calls.length, drop.mock.calls.length]).toEqual([0, 1]);
});
