import { cleanSenderName } from './driver/outgoing-mime';
import type { LabelStorage } from './mail-label-store';
import type { Sender } from '../types';
import { z } from 'zod';

type ContactMessage = {
  sender: Sender;
  to: Sender[];
  cc: Sender[] | null;
  tags?: { id: string }[];
  receivedOn?: string;
  listUnsubscribe?: string;
};
const contactSchema = z.object({ email: z.string().trim().email(), name: z.string().optional() });
const contactMessageSchema = z.object({
  sender: contactSchema,
  to: z.array(contactSchema).default([]),
  cc: z.array(contactSchema).nullable().default([]),
  tags: z.array(z.object({ id: z.string() })).optional(),
  receivedOn: z.string().optional(),
  listUnsubscribe: z.string().optional(),
});

export interface MailContact {
  email: string;
  name: string;
}

/** The mailbox the mail is of, as far as reading its mail goes. */
export interface ContactMailbox {
  email: string;
  /** Its provider says which folder mail is in (`capabilities.tagsFolders`). */
  tagsFolders: boolean;
}

/** Who is around the mailbox, read fresh by the caller. */
export interface ContactCircle {
  /** The mailbox's own addresses, never listed. */
  own: string[];
  /** The other people of its business. */
  colleagues: MailContact[];
}

const PAGE = 100;
const SUGGESTIONS = 8;
/** Threads read per run: each run blocks the mailbox for some 20 ms. */
const BACKFILL = 100;

/** Added since the first version of the table, so an older one gets them too. */
const COLUMNS = {
  /** The name the holder typed, shown instead of the one from mail. */
  typed_name: 'TEXT',
  /** When the mail that `name` is from was sent, and 1 if that was mail from here. */
  name_at: 'INTEGER NOT NULL DEFAULT 0',
  name_ours: 'INTEGER NOT NULL DEFAULT 0',
  /** When the holder last wrote to them. */
  wrote_at: 'INTEGER',
  /** When the holder added them by hand. */
  added_at: 'INTEGER',
  /** Deleted then; an email to them after that brings them back, mail from before doesn't. */
  deleted_at: 'INTEGER',
  hidden: 'INTEGER NOT NULL DEFAULT 0',
  /** 1: seen on mail that is neither spam nor a mailing list's. */
  person: 'INTEGER NOT NULL DEFAULT 0',
  /** When their newest mail in spam was sent: only later mail, or that one restored, counts. */
  spam_at: 'INTEGER NOT NULL DEFAULT 0',
  /** What a search looks in (`searchable`), kept so each keystroke needn't fold every contact. */
  folded: "TEXT NOT NULL DEFAULT ''",
};

const KNOWN = '(wrote_at IS NOT NULL OR added_at IS NOT NULL)';
const SHOWN = '(hidden = 0 AND (deleted_at IS NULL OR ifnull(wrote_at, 0) > deleted_at))';
const NEWEST = 'max(ifnull(wrote_at, 0), ifnull(added_at, 0)) DESC, email';

/** Without case or accents, so "emile" and "ÉMILE" both find "Émile". */
const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
/** A Durable Object's SQL knows only ASCII case and refuses long LIKE patterns, so this is stored. */
const searchable = ({ email, name }: MailContact) => fold(`${email}\n${name}`);

type Search = { query: string; apart: string[]; limit: number; offset?: number };

/** What one email says about a person on it. */
type Seen = {
  /** The name they gave themselves, or the one mail from here gave them. */
  name?: string;
  at: number;
  /** The mail's date is still to come, so `at` is now instead. */
  early: boolean;
  ours: boolean;
  /** It is neither spam nor a mailing list's. */
  person: boolean;
};

/** Each store belongs to a single mailbox Durable Object; no account IDs are accepted here. */
export class MailContactStore {
  /** `automated`: addresses nobody replies to, as GLOB patterns in lower case. */
  constructor(
    private storage: LabelStorage,
    private automated: () => string[] = () => [],
  ) {}

  initialize() {
    this.storage.exec(
      'CREATE TABLE IF NOT EXISTS mail_known_contacts (email TEXT PRIMARY KEY, name TEXT NOT NULL)',
    );
    this.storage.exec(
      "CREATE TABLE IF NOT EXISTS mail_contacts_backfill (id INTEGER PRIMARY KEY, cursor TEXT NOT NULL DEFAULT '', complete INTEGER NOT NULL DEFAULT 0)",
    );
    this.storage.exec('INSERT OR IGNORE INTO mail_contacts_backfill (id) VALUES (1)');
    const has = new Set(
      [...this.storage.exec('PRAGMA table_info(mail_known_contacts)')].map((column) => column.name),
    );
    const missing = Object.entries(COLUMNS).filter(([name]) => !has.has(name));
    if (!missing.length) return;
    this.storage.transaction(() => {
      for (const [name, type] of missing)
        this.storage.exec(`ALTER TABLE mail_known_contacts ADD COLUMN ${name} ${type}`);
      // Read the stored mail once more, for what the new columns say about it.
      this.storage.exec("UPDATE mail_contacts_backfill SET cursor = '', complete = 0");
      this.refold('1');
    });
  }

  /** Makes the contacts `where` lets through findable by the name they are shown under. */
  private refold(where: string, ...args: string[]) {
    const rows = [
      ...this.storage.exec(
        `SELECT email, ifnull(typed_name, name) AS name FROM mail_known_contacts WHERE ${where}`,
        ...args,
      ),
    ];
    for (const row of rows)
      this.storage.exec(
        'UPDATE mail_known_contacts SET folded = ? WHERE email = ?',
        searchable({ email: String(row.email), name: String(row.name) }),
        String(row.email),
      );
  }

  /** Learns the people on `messages`, mail of `mailbox`. */
  observe(messages: ContactMessage[], mailbox: ContactMailbox) {
    for (const message of messages) {
      const ours = isOurs(message, mailbox);
      const when = timeOf(message);
      if (ours) {
        // The composer names people by the start of their address when it knows no name.
        for (const { email, name } of [...message.to, ...(message.cc ?? [])])
          this.record(email, {
            ...when,
            name: name === email.split('@')[0] ? undefined : name,
            ours,
            person: true,
          });
        continue;
      }
      // Without folders this could be junk, which nobody wants suggested.
      if (!mailbox.tagsFolders) continue;
      const { sender } = message;
      if (hasTag(message, 'SPAM')) {
        this.distrust(sender.email, when.at);
        continue;
      }
      const seen = { ...when, ours, person: !message.listUnsubscribe };
      this.record(sender.email, { ...seen, name: sender.name });
      // The sender wrote these names, so they aren't taken.
      for (const { email } of [...message.to, ...(message.cc ?? [])]) this.record(email, seen);
    }
  }

  private record(address: string, seen: Seen) {
    const parsed = contactSchema.shape.email.safeParse(address);
    if (!parsed.success) return;
    const email = parsed.data.toLowerCase();
    const [was] = this.storage.exec('SELECT * FROM mail_known_contacts WHERE email = ?', email);
    const now = {
      name: String(was?.name ?? ''),
      name_at: Number(was?.name_at ?? 0),
      name_ours: Number(was?.name_ours ?? 0),
      wrote_at: was?.wrote_at ?? null,
      person: Number(was?.person ?? 0),
      folded: '',
    };
    const name = cleanSenderName(seen.name ?? '');
    // Once someone is written to or added, only mail from here renames them.
    const known = now.wrote_at !== null || (was?.added_at ?? null) !== null;
    const newer = !seen.early && seen.at > now.name_at;
    const renames = seen.ours ? !now.name_ours || newer : !known && !now.name_ours && newer;
    if (name && (!now.name || renames))
      Object.assign(now, { name, name_at: seen.at, name_ours: Number(seen.ours) });
    // Read again, an email dated in the future isn't newer than it was.
    if (seen.ours && !(seen.early && now.wrote_at !== null))
      now.wrote_at = Math.max(Number(now.wrote_at), seen.at);
    if (seen.person && (seen.ours || seen.at >= Number(was?.spam_at ?? 0))) now.person = 1;
    now.folded = searchable({ email, name: String(was?.typed_name ?? now.name) });
    if (was && Object.entries(now).every(([column, value]) => was[column] === value)) return;
    this.storage.exec(
      `INSERT INTO mail_known_contacts (email, name, name_at, name_ours, wrote_at, person, folded)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(email) DO UPDATE SET name = excluded.name, name_at = excluded.name_at,
         name_ours = excluded.name_ours, wrote_at = excluded.wrote_at, person = excluded.person,
         folded = excluded.folded`,
      email,
      now.name,
      now.name_at,
      now.name_ours,
      now.wrote_at,
      now.person,
      now.folded,
    );
  }

  /** Mail from `address` is in spam: it is suggested no more, unless the holder knows it. */
  private distrust(address: string, at: number) {
    this.storage.exec(
      `UPDATE mail_known_contacts SET person = 0, spam_at = max(spam_at, ?)
       WHERE email = ? AND NOT ${KNOWN}`,
      at,
      address.toLowerCase(),
    );
  }

  /** Learns from a stored thread, by the labels it has now: also that it went to spam. */
  observeThread(row: Record<string, unknown>, mailbox: ContactMailbox) {
    let latest: z.infer<typeof contactMessageSchema>;
    let labels: string[];
    try {
      latest = contactMessageSchema.parse(JSON.parse(String(row.summary_json))?.latest);
      labels = z.array(z.string()).parse(JSON.parse(String(row.latest_label_ids ?? '[]')));
    } catch {
      return; // Old or absent snapshots do not prove the contact is absent.
    }
    const ours = isOurs(latest, mailbox);
    const spam = labels.includes('SPAM');
    if (spam && !ours) latest.tags = [{ id: 'SPAM' }];
    this.observe([latest], mailbox);
    // Only a thread's latest message is stored here. One with mail of ours in it that ends on
    // someone else's message is a conversation with them.
    if (labels.includes('SENT') && !ours && !spam)
      this.record(latest.sender.email, { ...timeOf(latest), ours: true, person: true });
  }

  /** Whether the stored threads were all read (`backfill`). */
  complete() {
    const [state] = this.storage.exec('SELECT complete FROM mail_contacts_backfill WHERE id = 1');
    return !!state?.complete;
  }

  /** Learns from the stored threads, a batch per call; true once all were read. */
  backfill(mailbox: ContactMailbox, batchSize = BACKFILL) {
    if (this.complete()) return true;
    const [state] = this.storage.exec('SELECT cursor FROM mail_contacts_backfill WHERE id = 1');
    const rows = [
      ...this.storage.exec(
        `SELECT thread_id, summary_json, latest_label_ids FROM threads
         WHERE thread_id > ? ORDER BY thread_id LIMIT ?`,
        String(state?.cursor ?? ''),
        batchSize,
      ),
    ];
    for (const row of rows) this.observeThread(row, mailbox);
    const complete = rows.length < batchSize;
    this.storage.exec(
      'UPDATE mail_contacts_backfill SET cursor = ?, complete = ? WHERE id = 1',
      String(rows.at(-1)?.thread_id ?? state?.cursor ?? ''),
      Number(complete),
    );
    return complete;
  }

  /** At most `limit` contacts that match `query`, none of `apart`, after the first `offset`. */
  private contacts(
    { query, apart, limit, offset = 0 }: Search,
    where: string,
    ...args: string[]
  ): MailContact[] {
    return [
      ...this.storage.exec(
        `SELECT email, ifnull(typed_name, name) AS name FROM mail_known_contacts
         WHERE instr(folded, ?) > 0 AND email NOT IN (SELECT value FROM json_each(?)) AND ${where}
         ORDER BY ${NEWEST} LIMIT ? OFFSET ?`,
        fold(query.trim()),
        JSON.stringify(apart),
        ...args,
        limit,
        offset,
      ),
    ].map((row) => ({ email: String(row.email), name: String(row.name) }));
  }

  /** The colleagues that match `query`, without hidden ones. */
  private matching(query: string, colleagues: MailContact[]) {
    const hidden = new Set(
      [...this.storage.exec('SELECT email FROM mail_known_contacts WHERE hidden = 1')].map((row) =>
        String(row.email),
      ),
    );
    const wanted = fold(query.trim());
    return colleagues.filter(
      (colleague) => !hidden.has(colleague.email) && searchable(colleague).includes(wanted),
    );
  }

  /**
   * People for a To field: those written to first, then colleagues, then others who wrote here.
   * Never hidden ones, mailing lists or automated senders.
   */
  suggest(
    query: string,
    { own, colleagues }: ContactCircle,
  ): (MailContact & { inBusiness?: true })[] {
    const search = { query, apart: apartFrom(own, colleagues), limit: SUGGESTIONS };
    const known = [
      ...this.contacts(search, `${SHOWN} AND ${KNOWN}`),
      ...this.matching(query, colleagues).map((colleague) => ({
        ...colleague,
        inBusiness: true as const,
      })),
    ].slice(0, SUGGESTIONS);
    // Strangers are the slow ones to look through, so only for the places left.
    if (known.length === SUGGESTIONS) return known;
    const others = this.contacts(
      { ...search, limit: SUGGESTIONS - known.length },
      `${SHOWN} AND NOT ${KNOWN} AND person = 1
       AND NOT EXISTS (SELECT 1 FROM json_each(?) WHERE email GLOB value)`,
      JSON.stringify(this.automated()),
    );
    return [...known, ...others];
  }

  /** What the people at `emails` are called, as far as known. */
  names(emails: string[], { colleagues }: ContactCircle): MailContact[] {
    const known = [
      ...this.storage.exec(
        `SELECT email, ifnull(typed_name, name) AS name FROM mail_known_contacts
         WHERE email IN (SELECT value FROM json_each(?))`,
        JSON.stringify(emails),
      ),
    ].map((row) => ({ email: String(row.email), name: String(row.name) }));
    // The business says who its own people are.
    const names = new Map(
      [...known, ...colleagues.filter(({ email }) => emails.includes(email))]
        .filter(({ name }) => name)
        .map((contact) => [contact.email, contact]),
    );
    return [...names.values()];
  }

  /** The Contacts page: people written to or added by hand, newest first, or the hidden ones. */
  list(
    {
      query = '',
      hidden = false,
      offset = 0,
    }: { query?: string; hidden?: boolean; offset?: number },
    { own, colleagues }: ContactCircle,
  ) {
    const apart = apartFrom(own, hidden ? [] : colleagues);
    const rows = this.contacts(
      { query, apart, limit: PAGE + 1, offset },
      hidden ? 'hidden = 1' : `${SHOWN} AND ${KNOWN}`,
    );
    const [count] = this.storage.exec(
      'SELECT COUNT(*) AS hidden FROM mail_known_contacts WHERE hidden = 1',
    );
    return {
      people: rows.slice(0, PAGE),
      nextOffset: rows.length > PAGE ? offset + PAGE : null,
      colleagues: hidden ? [] : this.matching(query, colleagues),
      hiddenCount: Number(count?.hidden ?? 0),
    };
  }

  /**
   * Adds someone, or renames them; someone deleted or hidden comes back. Without `name` they keep
   * the one they have; an empty one leaves the name from mail.
   */
  save({ email, name }: { email: string; name?: string }) {
    this.storage.exec(
      `INSERT INTO mail_known_contacts (email, name, typed_name, added_at)
       VALUES (?1, '', nullif(?2, ''), ?3)
       ON CONFLICT(email) DO UPDATE SET
         typed_name = CASE WHEN ?4 THEN excluded.typed_name ELSE typed_name END,
         added_at = CASE WHEN ${KNOWN} AND (deleted_at IS NULL OR ifnull(wrote_at, 0) > deleted_at)
           THEN added_at ELSE excluded.added_at END,
         deleted_at = NULL, hidden = 0`,
      email,
      name ?? '',
      Date.now(),
      Number(name !== undefined),
    );
    this.refold('email = ?', email);
  }

  /** Keeps someone out of suggestions for good, whatever mail comes, until they are unhidden. */
  setHidden({ email, name }: MailContact, hidden: boolean) {
    this.storage.exec(
      `INSERT INTO mail_known_contacts (email, name, hidden) VALUES (?, ?, ?)
       ON CONFLICT(email) DO UPDATE SET hidden = excluded.hidden`,
      email,
      name,
      Number(hidden),
    );
    this.refold('email = ?', email);
  }

  /** Deletes someone until the holder writes to them again; false undoes it. */
  setDeleted(email: string, deleted: boolean) {
    this.storage.exec(
      'UPDATE mail_known_contacts SET deleted_at = ? WHERE email = ?',
      deleted ? Date.now() : null,
      email,
    );
  }

  /** The mailbox is someone else's now: what its last holder typed, hid or deleted goes. */
  forgetHolder() {
    const renamed = [
      ...this.storage.exec('SELECT email FROM mail_known_contacts WHERE typed_name IS NOT NULL'),
    ].map((row) => row.email);
    this.storage.exec(
      `UPDATE mail_known_contacts SET typed_name = NULL, hidden = 0, deleted_at = NULL
       WHERE typed_name IS NOT NULL OR hidden = 1 OR deleted_at IS NOT NULL`,
    );
    this.refold('email IN (SELECT value FROM json_each(?))', JSON.stringify(renamed));
  }
}

const apartFrom = (own: string[], colleagues: MailContact[]) => [
  ...own.map((email) => email.toLowerCase()),
  ...colleagues.map(({ email }) => email),
];

const hasTag = ({ tags }: ContactMessage, id: string) => !!tags?.some((tag) => tag.id === id);
/** Sent from the mailbox. Anyone can write its address as theirs, so a tag decides where there are. */
const isOurs = (message: ContactMessage, { email, tagsFolders }: ContactMailbox) =>
  tagsFolders
    ? hasTag(message, 'SENT')
    : message.sender.email.toLowerCase() === email.toLowerCase();

/** When it was sent; the sender chose the date, so one still to come counts as now. */
const timeOf = ({ receivedOn }: ContactMessage) => {
  const at = Date.parse(receivedOn ?? '') || 0;
  const early = at > Date.now();
  return { at: early ? Date.now() : at, early };
};

/** What the contacts route may ask of a mailbox's contacts. */
type Call = 'suggest' | 'names' | 'list' | 'save' | 'setHidden' | 'setDeleted';
export type ContactCalls = {
  [K in Call]: (...args: Parameters<MailContactStore[K]>) => ReturnType<MailContactStore[K]>;
};
