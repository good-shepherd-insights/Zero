import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MailContactStore } from './mail-contact-store';
import type { LabelStorage } from './mail-label-store';
import { DatabaseSync } from 'node:sqlite';
import type { Sender } from '../types';

const dbs: DatabaseSync[] = [];
function setup() {
  const db = new DatabaseSync(':memory:');
  dbs.push(db);
  const storage: LabelStorage = {
    exec(query, ...args) {
      const statement = db.prepare(query);
      return /^\s*(SELECT|PRAGMA)/i.test(query)
        ? (statement.all(...args) as Record<string, string | number | null>[])
        : (statement.run(...args), []);
    },
    transaction(run) {
      db.exec('BEGIN');
      try {
        const result = run();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
  db.exec(
    'CREATE TABLE threads (thread_id TEXT PRIMARY KEY, summary_json TEXT, latest_label_ids TEXT)',
  );
  const open = () => {
    const store = new MailContactStore(storage, () => ['noreply*@*']);
    store.initialize();
    return store;
  };
  return { db, store: open(), open };
}
beforeEach(() => void vi.useFakeTimers({ now: at(20) }));
afterEach(() => {
  vi.useRealTimers();
  for (const db of dbs.splice(0)) db.close();
});

const me = { email: 'me@biz.test', tagsFolders: true };
/** The mailbox's people, for a store asked by it. */
const circle = (...colleagues: Sender[]) => ({
  own: [me.email],
  colleagues: colleagues.map(({ email, name = '' }) => ({ email, name })),
});
const nobody = circle();
const at = (day: number) => new Date(Date.UTC(2026, 11, day));
const person = (name: string, email = `${name.toLowerCase()}@else.test`) => ({ email, name });
/** Mail from `sender` to me, or from me to `to`. */
const from = (sender: Sender, day = 1, more = {}) => ({
  sender,
  to: [person('', me.email)],
  cc: [],
  receivedOn: at(day).toISOString(),
  ...more,
});
const to = (day: number, ...people: Sender[]) => ({
  ...from(person('Me', me.email), day),
  to: people,
  tags: [{ id: 'SENT' }],
});
const emails = (people: { email: string }[]) => people.map(({ email }) => email.split('@')[0]);

describe('a mailbox keeps contacts', () => {
  it('suggests people written to first, then colleagues, then others who wrote', () => {
    const { store } = setup();
    store.observe(
      [
        from(person('Pratt')),
        from(person('Promo'), 1, { listUnsubscribe: '<https://x.test>' }),
        from(person('Pro', 'noreply-pr@else.test')),
        from(person('Prize'), 1, { tags: [{ id: 'SPAM' }] }),
        to(2, person('Prestige')),
        to(3, person('Priya'), person('Preston', 'preston@biz.test')),
      ],
      me,
    );
    const colleagues = [
      person('Preston Hale', 'preston@biz.test'),
      person('Dana', 'dana@biz.test'),
    ];
    const found = store.suggest('pr', circle(...colleagues));
    expect(emails(found)).toEqual(['priya', 'prestige', 'preston', 'pratt']);
    expect(found.filter((contact) => contact.inBusiness)).toEqual([
      { email: 'preston@biz.test', name: 'Preston Hale', inBusiness: true },
    ]);
    // Written to once, a mailing list or automated address is someone the person chose.
    store.observe([to(4, person('Promo'))], me);
    expect(emails(store.suggest('pr', nobody))[0]).toBe('promo');
    expect(store.suggest('me@', nobody)).toEqual([]);
    expect(store.suggest('%', nobody)).toEqual([]);
  });

  it('knows sent mail by its label too, where it went out from another address', () => {
    const { store } = setup();
    const alias = { ...to(2, person('Priya')), sender: person('Me', 'alias@biz.test') };
    store.observe([{ ...alias, tags: [{ id: 'SENT' }] }], me);
    expect(emails(store.list({}, nobody).people)).toEqual(['priya']);
  });

  it('lists people written to or added, newest first, with colleagues apart', () => {
    const { store } = setup();
    store.observe([from(person('Stranger')), to(3, person('Carla')), to(5, person('Priya'))], me);
    store.observe([to(1, person('Priya'))], me);
    store.save(person('Luis'));
    const dana = person('Dana', 'dana@biz.test');
    store.observe([to(6, dana)], me);
    expect(store.list({}, circle(dana))).toEqual({
      people: [person('Luis'), person('Priya'), person('Carla')],
      nextOffset: null,
      colleagues: [dana],
      hiddenCount: 0,
    });
    expect(emails(store.list({ query: 'CARLA' }, circle(dana)).people)).toEqual(['carla']);
    expect(store.list({ query: 'carla' }, circle(dana)).colleagues).toEqual([]);
  });

  it('pages a long list', () => {
    const { store } = setup();
    const people = Array.from({ length: 101 }, (_, i) => person(`p${String(i).padStart(3, '0')}`));
    store.observe([to(1, ...people)], me);
    const first = store.list({}, nobody);
    expect(first.people).toHaveLength(100);
    expect(emails(store.list({ offset: first.nextOffset! }, nobody).people)).toEqual(['p100']);
  });

  it('takes names from mail sent here, else only from the sender, and keeps a typed one', () => {
    const { store } = setup();
    const name = (email: string) =>
      store.suggest(email, nobody).find((contact) => contact.email === email)?.name;
    const [dana, stranger] = ['d@else.test', 's@else.test'];
    // Whom nobody here wrote to is named by their own mail, the newest, never by someone else's.
    const cc = [person('Fake', stranger)];
    store.observe([from(person('Else'), 9, { cc })], me);
    expect(name(stranger)).toBe('');
    store.observe([from(person('New', stranger), 3), from(person('Old', stranger), 2)], me);
    expect(name(stranger)).toBe('New');

    // The composer writes `d` when it knows no name; their own mail may fill that in, once.
    store.observe([to(3, person('d', dana))], me);
    expect(name(dana)).toBe('');
    store.observe([from(person('Dana', dana), 4), from(person('Evil', dana), 5)], me);
    expect(name(dana)).toBe('Dana');
    store.observe([to(7, person('Dana Cole', dana)), to(6, person('Dan', dana))], me);
    expect(name(dana)).toBe('Dana Cole');
    store.save({ email: dana, name: 'Dee' });
    store.observe([to(8, person('Dana C', dana))], me);
    expect(name(dana)).toBe('Dee');
    store.save({ email: dana });
    expect(name(dana)).toBe('Dee');
    store.save({ email: dana, name: '' });
    expect(name(dana)).toBe('Dana C');
    // A list of addresses gets the same names; a colleague's comes from the business.
    const bo = person('Bo Biz', 'bo@biz.test');
    store.save({ email: bo.email, name: 'Bobby' });
    store.setHidden(person('', dana), true);
    expect(store.names([dana, bo.email, 'no@else.test'], circle(bo, person('Di')))).toEqual([
      bo,
      person('Dana C', dana),
    ]);
  });

  it('believes the provider about what was sent, not the sender', () => {
    const { store } = setup();
    const evil = person('Dana Cole', 'attacker@evil.test');
    const forged = { ...from(person('Me', me.email)), to: [evil], tags: [{ id: 'INBOX' }] };
    store.observe([to(1, person('Dana'))], me);
    store.observe([forged], me);
    expect(emails(store.suggest('dana', nobody))).toEqual(['dana']);
    expect(emails(store.list({}, nobody).people)).toEqual(['dana']);
    // One that doesn't say is believed about its own address, and strangers' mail may be junk.
    const outlook = { email: me.email, tagsFolders: false };
    const { store: other } = setup();
    const sent = { ...to(1, person('Dana')), tags: [] };
    other.observe([sent, from(person('Danger'))], outlook);
    expect(emails(other.suggest('dan', nobody))).toEqual(['dana']);
  });

  it('stops suggesting a stranger whose mail goes to spam, until it is restored', () => {
    const { db, store } = setup();
    const row = (sender: Sender, day: number, ...labels: string[]) => ({
      summary_json: JSON.stringify({ latest: from(sender, day, { tags: [{ id: 'INBOX' }] }) }),
      latest_label_ids: JSON.stringify(labels),
    });
    const [spammer, friend] = [person('Spammer'), person('Friend')];
    store.observe([from(spammer, 3), from(spammer, 2), from(friend, 3), to(1, friend)], me);
    for (const who of [spammer, friend]) store.observeThread(row(who, 3, 'SPAM'), me);
    expect(emails(store.suggest('else', nobody))).toEqual(['friend']);
    // Reading their older mail again changes nothing.
    store.observe([from(spammer, 2)], me);
    expect(emails(store.suggest('else', nobody))).toEqual(['friend']);
    store.observeThread(row(spammer, 3, 'INBOX'), me);
    expect(emails(store.suggest('else', nobody))).toEqual(['friend', 'spammer']);
    // Junked since it was stored: the labels now count, not the message's then.
    const junk = row(person('Junk'), 4, 'SPAM');
    db.prepare('INSERT INTO threads VALUES (?, ?, ?)').run('1', ...Object.values(junk));
    store.backfill(me);
    expect(store.suggest('junk', nobody)).toEqual([]);
  });

  it('finds long, accented and any-case text', () => {
    const { store } = setup();
    const long = 'x'.repeat(60);
    store.observe([to(1, person('Émile Zola', 'z@else.test'), person(long))], me);
    for (const query of ['émile', 'EMILE', 'Émile'.normalize('NFD')])
      expect(emails(store.suggest(query, nobody))).toEqual(['z']);
    expect(emails(store.suggest(long, nobody))).toEqual([long]);
    expect(emails(store.suggest('zoë', circle(person('Zoe'))))).toEqual(['zoe']);
  });

  it('forgets what the last holder typed, hid and deleted, and keeps whom they added', () => {
    const { store } = setup();
    store.observe([to(1, person('Rick'), person('Sam'), person('Priya'))], me);
    store.save({ email: 'rick@else.test', name: 'Annoying Rick' });
    store.save({ email: 'luis@else.test', name: 'My Luis' });
    store.setHidden(person('Sam'), true);
    store.setDeleted('priya@else.test', true);
    store.forgetHolder();
    expect(store.list({}, nobody)).toMatchObject({
      people: [
        { email: 'luis@else.test', name: '' },
        person('Priya'),
        person('Rick'),
        person('Sam'),
      ],
      hiddenCount: 0,
    });
  });

  it('can delete someone whose mail is dated in the future', () => {
    const { store } = setup();
    const sent = { ...to(1, person('Priya')), receivedOn: '2099-01-01T00:00:00Z' };
    store.observe([sent], me);
    store.setDeleted('priya@else.test', true);
    vi.setSystemTime(at(25));
    store.observe([sent], me);
    expect(store.list({}, nobody).people).toEqual([]);
    store.observe([to(24, person('Priya'))], me);
    expect(emails(store.list({}, nobody).people)).toEqual(['priya']);
  });

  it('brings a deleted person back only when they are written to again', () => {
    const { store } = setup();
    const sent = to(5, person('Priya'));
    store.observe([sent], me);
    store.setDeleted('priya@else.test', true);
    store.observe([sent, from(person('Priya'), 21)], me);
    expect(store.list({}, nobody).people).toEqual([]);
    expect(store.suggest('pri', nobody)).toEqual([]);
    store.setDeleted('priya@else.test', false);
    expect(emails(store.list({}, nobody).people)).toEqual(['priya']);
    store.setDeleted('priya@else.test', true);
    vi.setSystemTime(at(22));
    store.observe([to(21, person('Priya'))], me);
    expect(emails(store.suggest('pri', nobody))).toEqual(['priya']);
  });

  it('keeps a hidden person out whatever mail comes, until unhidden', () => {
    const { store } = setup();
    const [rick, dana] = [person('Rick'), person('Dana', 'dana@biz.test')];
    store.observe([to(1, rick)], me);
    for (const who of [rick, dana]) store.setHidden(who, true);
    store.observe([to(21, rick)], me);
    expect(store.suggest('else.test', circle(dana))).toEqual([]);
    expect(store.list({}, circle(dana))).toMatchObject({
      people: [],
      colleagues: [],
      hiddenCount: 2,
    });
    expect(store.list({ hidden: true }, circle(dana)).people).toEqual([rick, dana]);
    store.setHidden(rick, false);
    expect(emails(store.suggest('rick', nobody))).toEqual(['rick']);
    // Added by hand, she is wanted again.
    store.save({ ...dana, name: 'Dee' });
    expect(store.list({}, nobody).people).toEqual([{ ...dana, name: 'Dee' }, rick]);
    expect(store.list({}, nobody).hiddenCount).toBe(0);
  });

  it('reads stored mail in batches, once more for a list from before these columns', () => {
    const { db, store, open } = setup();
    db.exec(`DROP TABLE mail_known_contacts;
      CREATE TABLE mail_known_contacts (email TEXT PRIMARY KEY, name TEXT NOT NULL);
      INSERT INTO mail_known_contacts VALUES ('old@else.test', 'Old');
      UPDATE mail_contacts_backfill SET complete = 1`);
    const upgraded = open();
    const add = (id: string, latest: object, labels: string[]) =>
      db
        .prepare('INSERT INTO threads VALUES (?, ?, ?)')
        .run(id, JSON.stringify({ v: 1, latest }), JSON.stringify(labels));
    // Sent from another address of the mailbox, which is nobody's contact.
    const alias = { sender: person('Me', 'alias@biz.test'), tags: [{ id: 'SENT' }] };
    add('1', { ...to(2, person('Priya')), ...alias }, ['SENT']);
    // Mike's answer is the latest, in a thread this mailbox wrote in.
    add('2', from(person('Mike'), 4), ['INBOX', 'SENT']);
    add('3', from(person('Stranger'), 5), ['INBOX']);
    db.exec("INSERT INTO threads VALUES ('4', NULL, NULL)");
    expect(upgraded.backfill(me, 2)).toBe(false);
    expect(upgraded.backfill(me, 2)).toBe(false);
    expect(upgraded.backfill(me, 2)).toBe(true);
    expect(emails(upgraded.list({}, nobody).people)).toEqual(['mike', 'priya']);
    open();
    expect(store.backfill(me)).toBe(true);
  });

  it('finds people by the name they are shown under, and no other', () => {
    const { db, store, open } = setup();
    const finds = (query: string, by = store) => emails(by.suggest(query, nobody));
    store.observe([to(1, person('Émile', 'e1@else.test'))], me);
    store.save({ email: 'e1@else.test', name: 'Zoë' });
    expect([finds('emile'), finds('ZOE')]).toEqual([[], ['e1']]);
    store.observe([to(2, person('Emil', 'e1@else.test'))], me);
    expect([finds('emil'), finds('zoe')]).toEqual([[], ['e1']]);
    store.forgetHolder();
    expect([finds('emil'), finds('zoe')]).toEqual([['e1'], []]);
    // A list from before searches had their own column.
    db.exec('ALTER TABLE mail_known_contacts DROP COLUMN folded');
    expect(finds('EMIL', open())).toEqual(['e1']);
  });

  it('refuses what is not an address, and shares nothing with another mailbox', () => {
    const [{ store }, { store: other }] = [setup(), setup()];
    store.observe([to(1, person('Sam', 'invalid'), person('Sam'))], me);
    expect(emails(store.suggest('sam', nobody))).toEqual(['sam']);
    expect(other.suggest('sam', nobody)).toEqual([]);
  });
});
