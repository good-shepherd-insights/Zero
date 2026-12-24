import { assertSendable, CloudflareMailManager, type SearchBackfillLimits } from './cloudflare';
import type { ExtraAddress } from '../cloudflare-mail/extra-addresses';
import { MailSendError, NOT_SENT, type MailTransport } from './types';
import type { MailboxStatus } from '../cloudflare-mail/mailboxes';
import { bounceNotice } from '../cloudflare-mail/bounce-notice';
import type { LabelStorage } from '../mail-label-store';
import type { IOutgoingMessage } from '../../types';
import { describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import type { SendPool } from '../usage';
import { fateOf } from './send-fate';

// Off: search takes the in-memory scan, so the SQL path can be checked against it.
const searchSql = vi.hoisted(() => ({ on: true }));
vi.mock('./hosted-search', async (original) => {
  const { hostedSearchSql } = await original<typeof import('./hosted-search')>();
  return {
    hostedSearchSql: (...args: Parameters<typeof hostedSearchSql>) =>
      searchSql.on ? hostedSearchSql(...args) : null,
  };
});

const storage = (): LabelStorage => {
  const db = new DatabaseSync(':memory:');
  return {
    exec: (query, ...args) => {
      const statement = db.prepare(query);
      return /^\s*(SELECT|PRAGMA)/i.test(query)
        ? (statement.all(...args) as Record<string, string | number | null>[])
        : (statement.run(...args), []);
    },
    transaction: (fn) => {
      db.exec('BEGIN');
      try {
        fn();
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
};

const raw = (headers: Record<string, string>, body = 'Hello there') =>
  new TextEncoder().encode(
    Object.entries(headers)
      .map(([name, value]) => `${name}: ${value}`)
      .join('\r\n') + `\r\nContent-Type: text/plain\r\n\r\n${body}\r\n`,
  );

/** An in-memory send pool; lib/usage's Postgres one is tested there. */
const fakePool = (dailyLimit: number, monthlyLimit: number, sentThisMonth = 0): SendPool => {
  const usage = {
    plan: { id: 'free', price: { amount: 0, currency: 'USD' } },
    sentToday: 0,
    dailyLimit,
    sentThisMonth,
    monthlyLimit,
  };
  return {
    reserve: async (n) => {
      if (usage.sentToday + n > dailyLimit) return 'day';
      if (usage.sentThisMonth + n > monthlyLimit) return 'month';
      usage.sentToday += n;
      usage.sentThisMonth += n;
      return null;
    },
    release: async (n) => {
      usage.sentToday -= n;
      usage.sentThisMonth -= n;
    },
    usage: async () => ({ ...usage }),
  };
};

const guarded = (status: () => MailboxStatus | null, pool: SendPool): SendPool => ({
  ...pool,
  reserve: async (recipients, at) => {
    assertSendable(status());
    return pool.reserve(recipients, at);
  },
});

const setup = (
  options: {
    limit?: number;
    monthly?: number;
    sentThisMonth?: number;
    transport?: MailTransport;
    searchBackfill?: Partial<SearchBackfillLimits>;
    fullText?: { bodyMaxChars: number };
    storage?: LabelStorage;
    extraAddresses?: () => Promise<ExtraAddress[]>;
    /** false: a provider with no hosted mailboxes of its own. */
    local?: false;
  } = {},
) => {
  const blobs = new Map<string, Uint8Array>();
  const held: { begin: () => void; end: Promise<unknown> }[] = [];
  /** Stops the next write to storage: `begun` once it is there, until `end` is called with why. */
  const hold = () => {
    let begin!: () => void, end!: (error?: Error) => void;
    const begun = new Promise<void>((resolve) => (begin = resolve));
    const ended = new Promise<void>((resolve, reject) => {
      end = (error) => (error ? reject(error) : resolve());
    });
    held.push({ begin, end: ended });
    return { begun, end };
  };
  const sent: { from: string; recipients: string[]; raw: string }[] = [];
  const local: string[] = [];
  const localRaws: string[] = [];
  // The mailbox record's status; tests change it under a driver that is already built.
  const mailbox: { status: MailboxStatus | null } = { status: 'active' };
  const driver = new CloudflareMailManager(
    {
      auth: { userId: 'u', accessToken: '', refreshToken: '', email: 'me@biz.test' },
      storage: options.storage ?? storage(),
      settings: {
        connectionId: 'c1',
        address: 'me@biz.test',
        displayName: 'Me',
        readStatus: async () => mailbox.status,
        pauseRule: () => ({ problems: 3, days: 7 }),
        extraAddresses: options.extraAddresses,
        // Refuses as the hosted pool's guard does (mail-providers/cloudflare.ts).
        sendPool: guarded(
          () => mailbox.status,
          fakePool(options.limit ?? 10, options.monthly ?? 100, options.sentThisMonth),
        ),
        ...(options.local !== false && {
          local: {
            deliver: async (recipients, raw) => {
              localRaws.push(new TextDecoder().decode(raw));
              const hosted = recipients.filter((recipient) => recipient.endsWith('@biz.test'));
              local.push(...hosted);
              return hosted;
            },
            recipients: async (recipients) =>
              recipients.filter((recipient) => recipient.endsWith('@biz.test')),
          },
        }),
        searchBackfill: { batch: 25, intervalMs: 0, attempts: 3, ...options.searchBackfill },
        fullText: options.fullText,
      },
    },
    {
      blobs: {
        get: async (key) => blobs.get(key) ?? null,
        put: async (key, value) => {
          const stop = held.shift();
          stop?.begin();
          await stop?.end;
          blobs.set(key, value);
        },
        delete: async (key) => void blobs.delete(key),
      },
      transport: options.transport ?? {
        send: async (input) => {
          sent.push(input);
          return { messageIds: input.recipients.map((_, i) => `cf${sent.length}-${i}@biz.test`) };
        },
      },
    },
  );
  return { driver, blobs, hold, sent, local, localRaws, mailbox };
};

const outgoing = (overrides: Partial<IOutgoingMessage> = {}): IOutgoingMessage => ({
  to: [{ email: 'friend@else.test', name: 'Friend' }],
  subject: 'Re: Quote',
  message: '<p>Sure</p>',
  attachments: [],
  headers: {},
  ...overrides,
});

describe('CloudflareMailManager', () => {
  it('delivers inbound mail idempotently and reads it back as an unread inbox thread', async () => {
    const { driver, blobs } = setup();
    const message = raw({
      From: 'Friend <friend@else.test>',
      To: 'me@biz.test',
      Subject: 'Quote',
      'Message-ID': '<q1@else.test>',
      Date: 'Mon, 14 Dec 2026 10:00:00 +0000',
    });
    const first = await driver.deliver(message);
    const again = await driver.deliver(message);
    expect(first.created).toBe(true);
    expect(again).toEqual({ threadId: first.threadId, created: false });
    expect(blobs.size).toBe(1);
    expect(driver.takeNewMailThreads()).toEqual([first.threadId]);

    const thread = await driver.get(first.threadId);
    expect(thread.messages).toHaveLength(1);
    expect(thread.hasUnread).toBe(true);
    expect(thread.labels.map((label) => label.id)).toContain('INBOX');
    const listed = await driver.list({ folder: 'inbox' });
    expect(listed.threads.map((t) => t.id)).toEqual([first.threadId]);
    expect((await driver.count()).find((c) => c.labelId === 'INBOX')?.count).toBe(1);

    await driver.markAsRead([first.threadId]);
    await driver.modifyLabels([first.threadId], { addLabels: [], removeLabels: ['INBOX'] });
    expect((await driver.list({ folder: 'inbox' })).threads).toEqual([]);
    expect((await driver.list({ folder: 'archive' })).threads.map((t) => t.id)).toEqual([
      first.threadId,
    ]);
    expect((await driver.get(first.threadId)).hasUnread).toBe(false);

    await driver.delete(first.threadId);
    expect(blobs.size).toBe(0);
  });

  it('leaves mail that is delivered again where the person moved it', async () => {
    const { driver } = setup();
    const notice = bounceNotice({ id: 'ev1', sender: 'me@biz.test', at: '2026-12-14T10:00:00Z' });
    const { threadId } = await driver.deliver(notice);
    const listed = async (folder: string) =>
      (await driver.list({ folder })).threads.map((thread) => thread.id);
    expect(await driver.deliver(notice)).toEqual({ threadId, created: false });
    expect(await listed('inbox')).toEqual([threadId]);
    expect((await driver.get(threadId)).messages).toHaveLength(1);
    for (const [folder, addLabels, removeLabels] of [
      ['archive', [], ['INBOX']],
      ['trash', ['TRASH'], []],
    ] as [string, string[], string[]][]) {
      await driver.modifyLabels([threadId], { addLabels, removeLabels });
      expect(await driver.deliver(notice)).toEqual({ threadId, created: false });
      expect([await listed('inbox'), await listed(folder)]).toEqual([[], [threadId]]);
    }
  });

  it('files mail in the Inbox even when a draft has the same bytes', async () => {
    const { driver, blobs } = setup();
    const { id } = await driver.createDraft({
      to: 'a@else.test',
      subject: 'S',
      message: 'x',
    } as never);
    const { threadId } = await driver.deliver([...blobs.values()][0]!);
    expect((await driver.list({ folder: 'inbox' })).threads.map((t) => t.id)).toEqual([threadId]);
    expect(driver.hasDraft(id!)).toBe(true);
  });

  it('files a bounce notice once, beside the email that bounced for any of its recipients', async () => {
    const { driver } = setup();
    const { threadId } = await driver.create(
      outgoing({ subject: 'Quote', to: [{ email: 'a@else.test' }, { email: 'b@else.test' }] }),
    );
    const notice = (messageId: string, id: string) =>
      driver.deliver(
        bounceNotice({ id, messageId, sender: 'me@biz.test', recipient: 'x@else.test' }),
      );
    // Each recipient's copy had its own id.
    expect((await notice('cf1-0@biz.test', 'ev1')).threadId).toBe(threadId);
    expect((await notice('cf1-1@biz.test', 'ev2')).threadId).toBe(threadId);
    expect(await notice('cf1-1@biz.test', 'ev2')).toEqual({ threadId, created: false });
    expect((await driver.get(threadId!)).messages).toHaveLength(3);
    // An id that matches nothing here: still told, on its own.
    const other = await notice('unknown@biz.test', 'ev3');
    expect(other.created).toBe(true);
    expect(other.threadId).not.toBe(threadId);
  });

  it('sends a threaded reply, files it in Sent, and enforces the daily cap', async () => {
    const { driver, sent } = setup({ limit: 1 });
    const { threadId } = await driver.deliver(
      raw({ From: 'friend@else.test', Subject: 'Quote', 'Message-ID': '<q1@else.test>' }),
    );
    const result = await driver.create(outgoing({ threadId }));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.recipients).toEqual(['friend@else.test']);
    expect(sent[0]!.raw).toMatch(/In-Reply-To: <q1@else\.test>/);
    expect(result.threadId).toBe(threadId);
    const messages = (await driver.get(threadId)).messages;
    expect(messages).toHaveLength(2);
    // The sent copy carries the provider's Message-ID, so the friend's reply threads.
    expect(messages.map((message) => message.messageId)).toContain('<cf1-0@biz.test>');
    const reply = await driver.deliver(
      raw({
        From: 'friend@else.test',
        Subject: 'Re: Quote',
        'Message-ID': '<q2@else.test>',
        'In-Reply-To': '<cf1-0@biz.test>',
      }),
    );
    expect(reply.threadId).toBe(threadId);
    await expect(driver.create(outgoing())).rejects.toThrow(/Daily sending limit/);
    await expect(driver.sendingStatus()).resolves.toEqual({
      active: true,
      pending: false,
      plan: { id: 'free', price: { amount: 0, currency: 'USD' } },
      sentToday: 1,
      dailyLimit: 1,
      sentThisMonth: 1,
      monthlyLimit: 100,
    });
  });

  it('reads the mailbox status fresh, and sends nothing the pool refuses', async () => {
    const { driver, sent, mailbox } = setup();
    mailbox.status = 'suspended';
    await expect(driver.create(outgoing())).rejects.toThrow(/Sending is suspended/);
    await expect(driver.sendingStatus()).resolves.toMatchObject({
      active: false,
      paused: { problems: 3, days: 7 },
    });
    mailbox.status = 'pending';
    await expect(driver.create(outgoing())).rejects.toThrow(/sends once its domain is live/);
    await expect(driver.sendingStatus()).resolves.toMatchObject({
      active: false,
      pending: true,
      paused: undefined,
    });
    mailbox.status = 'active';
    await driver.create(outgoing());
    await expect(driver.sendingStatus()).resolves.toMatchObject({
      active: true,
      paused: undefined,
    });
    // A mailbox whose record is gone sends nothing.
    mailbox.status = null;
    await expect(driver.create(outgoing())).rejects.toThrow(/no longer exists/);
    await expect(driver.sendingStatus()).resolves.toMatchObject({ active: false });
    expect(sent).toHaveLength(1);
  });

  it('refuses a send past the monthly cap', async () => {
    const { driver, sent } = setup({ monthly: 3, sentThisMonth: 2 });
    await driver.create(outgoing());
    expect(sent).toHaveLength(1);
    await expect(driver.create(outgoing())).rejects.toThrow(/Monthly sending limit/);
    await expect(driver.sendingStatus()).resolves.toMatchObject({ sentToday: 1, sentThisMonth: 3 });
  });

  it('sends from the address asked for if the mailbox has it, else from the default', async () => {
    let extras: ExtraAddress[] = [
      { email: 'sales@two.test', name: 'Biz Sales', isDefault: true },
      { email: 'help@biz.test', name: null, isDefault: false },
    ];
    const { driver, sent } = setup({ limit: 10, extraAddresses: async () => extras });
    const from = async (fromEmail?: string) => {
      const { threadId } = await driver.create(outgoing({ fromEmail }));
      const { sender } = (await driver.get(threadId!)).latest!;
      return [sent.at(-1)!.from, sender.name, sender.email];
    };
    expect(await from()).toEqual(['sales@two.test', 'Biz Sales', 'sales@two.test']);
    // The name is the one kept here, whatever the app sent.
    expect(await from('CEO <Help@biz.test>')).toEqual(['help@biz.test', 'Me', 'help@biz.test']);
    expect(await from('me@biz.test')).toEqual(['me@biz.test', 'Me', 'me@biz.test']);
    expect(sent[0]!.raw).toMatch(/^Message-ID: <[^@]+@two\.test>/im);
    expect(await driver.getEmailAliases()).toEqual([
      { email: 'me@biz.test', name: 'Me', primary: true, isDefault: false },
      { email: 'sales@two.test', name: 'Biz Sales', primary: false, isDefault: true },
      { email: 'help@biz.test', name: 'Me', primary: false, isDefault: false },
    ]);

    // Deleted since: refused at once, and never sent from another address instead.
    extras = [];
    await expect(from('sales@two.test')).rejects.toMatchObject({
      originalError: { code: 'E_SENDER_NOT_OWN', refusal: { notSent: 'addressNotFound' } },
    });
    expect(sent).toHaveLength(3);
  });

  it('sends a draft from the address it was written as, when the caller names none', async () => {
    const { driver, sent } = setup({
      extraAddresses: async () => [{ email: 'sales@biz.test', name: null, isDefault: true }],
    });
    const { id } = await driver.createDraft({
      to: 'friend@else.test',
      subject: 'Draft',
      message: '<p>v1</p>',
      fromEmail: 'me@biz.test',
    } as never);
    await driver.sendDraft(id!, outgoing());
    expect(sent.at(-1)!.from).toBe('me@biz.test');
  });

  it('keeps a reply draft that is opened, saved and sent again in its conversation', async () => {
    const { driver } = setup();
    const { threadId } = await driver.deliver(
      raw({ From: 'a@else.test', 'Message-ID': '<q1@else.test>' }),
    );
    const draft = { to: 'a@else.test', subject: 'Re: Q', message: '<p>v1</p>' };
    const reply = { threadId, inReplyTo: '<q1@else.test>', references: '<q1@else.test>' };
    const { id } = await driver.createDraft({ ...draft, ...reply } as never);
    const conversation = async () => {
      const { threadId, inReplyTo, references } = await driver.getDraft(id!);
      return { threadId, inReplyTo, references };
    };
    const opened = await conversation();
    expect(opened).toEqual(reply);
    await driver.createDraft({ ...draft, id, ...opened } as never);
    expect(await conversation()).toEqual(reply);
    const headers = { 'In-Reply-To': opened.inReplyTo!, References: opened.references! };
    const sent = await driver.sendDraft(id!, outgoing({ threadId: opened.threadId, headers }));
    expect(sent.threadId).toBe(threadId);

    // The app tells a reply by this: any other draft answers nothing.
    const alone = await driver.createDraft(draft as never);
    expect((await driver.getDraft(alone.id!)).inReplyTo).toBeUndefined();
  });

  it('keeps a draft that has no recipient or subject yet', async () => {
    const { driver } = setup();
    const { id } = await driver.createDraft({
      to: '',
      subject: '',
      message: '<p>v1</p>',
      attachments: [{ name: 'a.txt', type: 'text/plain', base64: 'YQ==' }],
    } as never);
    const draft = await driver.getDraft(id!);
    expect(draft).toMatchObject({ to: [], subject: '', attachments: [{ filename: 'a.txt' }] });
    expect(draft.content).toContain('v1');
  });

  it('answers a thread from the address its last message was sent to', async () => {
    const { driver, sent } = setup({
      limit: 10,
      extraAddresses: async () => [
        { email: 'sales@biz.test', name: null, isDefault: true },
        { email: 'help@biz.test', name: null, isDefault: false },
      ],
    });
    const mail = (id: string, to: string, more = {}) =>
      driver.deliver(
        raw({
          From: 'friend@else.test',
          Subject: 'Q',
          'Message-ID': `<${id}@else.test>`,
          ...more,
          To: to,
        }),
      );
    const { threadId } = await mail('h1', 'me@biz.test');
    await mail('h2', 'x@else.test, Help <HELP@biz.test>', { 'In-Reply-To': '<h1@else.test>' });
    await driver.create(outgoing({ threadId }));
    // Its own answer in between, to someone else, changes nothing.
    await driver.create(outgoing({ threadId }));
    const { id } = await driver.createDraft({
      to: 'friend@else.test',
      subject: 'Re: Q',
      message: '<p>v1</p>',
      threadId,
    } as never);
    expect((await driver.getDraft(id!)).fromEmail).toBe('help@biz.test');
    await driver.create(outgoing({ threadId, fromEmail: 'me@biz.test' }));
    await driver.create(outgoing());
    expect(sent.map(({ from }) => from)).toEqual([
      'help@biz.test',
      'help@biz.test',
      'me@biz.test',
      'sales@biz.test',
    ]);
  });

  it('finds Sent mail by any of its addresses, in either search', async () => {
    const { driver } = setup({
      extraAddresses: async () => [{ email: 'sales@biz.test', name: null, isDefault: true }],
    });
    const { threadId } = await driver.create(outgoing());
    for (searchSql.on of [false, true])
      for (const query of ['from:sales@biz.test', 'from:me@biz.test'])
        expect((await driver.list({ folder: 'sent', query })).threads).toEqual([
          { id: threadId, historyId: null },
        ]);
  });

  it('sends nothing while its addresses cannot be read, and still saves the draft', async () => {
    const { driver, sent } = setup({ extraAddresses: () => Promise.reject(new Error('down')) });
    await expect(driver.create(outgoing())).rejects.toMatchObject({
      originalError: { fate: { is: 'retryAt' } },
    });
    expect(sent).toEqual([]);
    vi.spyOn(console, 'warn').mockImplementationOnce(() => {});
    const { id } = await driver.createDraft({
      to: 'friend@else.test',
      subject: 'Draft',
      message: '<p>v1</p>',
      fromEmail: 'sales@two.test',
    } as never);
    expect((await driver.getDraft(id!)).fromEmail).toBe('me@biz.test');
  });

  it('files one copy of mail sent to its own extra address, and sends it nowhere', async () => {
    const { driver, sent, local } = setup({
      extraAddresses: async () => [{ email: 'help@biz.test', name: null, isDefault: false }],
    });
    await driver.create(outgoing({ to: [{ email: 'Help@biz.test' }, { email: 'me@biz.test' }] }));
    expect((await driver.list({ folder: 'inbox' })).threads).toHaveLength(1);
    expect([sent, local]).toEqual([[], []]);
  });

  it('files mail sent to itself in Inbox without sending it out', async () => {
    const { driver, sent } = setup();
    const { threadId } = await driver.create(outgoing({ to: [{ email: 'me@biz.test' }] }));
    expect(sent).toHaveLength(0);
    const inbox = await driver.list({ folder: 'inbox' });
    expect(inbox.threads.map((thread) => thread.id)).toContain(threadId);
  });

  it('brings mail sent to yourself back to the Inbox after Bin, its Sent copy kept', async () => {
    const { driver } = setup();
    const { threadId } = await driver.create(
      outgoing({ to: [{ email: 'me@biz.test' }], subject: 'Note to self' }),
    );
    const ids = async (folder: string) => (await driver.list({ folder })).threads.map((t) => t.id);
    await driver.modifyLabels([threadId!], { addLabels: ['TRASH'], removeLabels: ['INBOX'] });
    await driver.modifyLabels([threadId!], { addLabels: ['INBOX'], removeLabels: ['TRASH'] });
    expect(await ids('inbox')).toEqual([threadId]);
    expect(await ids('sent')).toEqual([threadId]);
    expect(await ids('trash')).toEqual([]);
    expect((await driver.get(threadId!)).messages).toHaveLength(1);
  });

  it('hands hosted recipients over directly and sends only the rest out', async () => {
    const { driver, sent, local } = setup();
    await driver.create(
      outgoing({ to: [{ email: 'colleague@biz.test' }, { email: 'friend@else.test' }] }),
    );
    expect(local).toEqual(['colleague@biz.test']);
    expect(sent.map((input) => input.recipients)).toEqual([['friend@else.test']]);
  });

  it('names its Bcc recipients to nobody but the sender', async () => {
    // A Message-ID may hold these letters too.
    vi.spyOn(crypto, 'randomUUID').mockReturnValueOnce('0000bcc0-0000-4000-8000-000000000000');
    const { driver, blobs, sent, local, localRaws } = setup();
    await driver.create(
      outgoing({ bcc: [{ email: 'colleague@biz.test' }, { email: 'hidden@else.test' }] }),
    );
    expect(local).toEqual(['colleague@biz.test']);
    expect(sent.map((input) => input.recipients)).toEqual([
      ['friend@else.test', 'hidden@else.test'],
    ]);
    const handedOver = [...localRaws, ...sent.map(({ raw }) => raw)];
    expect(handedOver).toHaveLength(2);
    for (const raw of handedOver) {
      expect(raw).toMatch(/^To: .*friend@else\.test/m);
      expect(raw).toContain('0000bcc0');
      expect(raw).not.toMatch(/^bcc:|colleague@|hidden@/im);
    }
    // Written over two lines, which is how mail with two of them went out.
    const [kept] = [...blobs.values()].map((raw) => new TextDecoder().decode(raw));
    expect(kept).toContain('\r\nBcc: <colleague@biz.test>,\r\n <hidden@else.test>\r\n');
  });

  it('says why a mailbox may not send', () => {
    const reasonOf = (status: MailboxStatus | null) => {
      try {
        assertSendable(status);
      } catch (error) {
        return (error as MailSendError).refusal?.notSent;
      }
    };
    expect(reasonOf('active')).toBeUndefined();
    expect(reasonOf('pending')).toBe('domainNotLive');
    expect(reasonOf('suspended')).toBe('sendingPaused');
    expect(reasonOf(null)).toBe('mailboxNotFound');
  });

  it('refuses a send for later to self or hosted mailboxes, which would get it now', async () => {
    const { driver, sent, local } = setup();
    for (const email of ['colleague@biz.test', 'me@biz.test'])
      await expect(
        driver.create(
          outgoing({
            to: [{ email }, { email: 'friend@else.test' }],
            scheduledAt: '2030-01-01T09:00:00Z',
          }),
        ),
      ).rejects.toMatchObject({ originalError: { refusal: { notSent: 'scheduleOutsideOnly' } } });
    expect(local).toEqual([]);
    expect(sent).toEqual([]);
    await driver.create(
      outgoing({ to: [{ email: 'friend@else.test' }], scheduledAt: '2030-01-01T09:00:00Z' }),
    );
    expect(sent.map((input) => input.recipients)).toEqual([['friend@else.test']]);
  });

  it('sends a send for later to everyone through the transport when nothing is hosted', async () => {
    const { driver, sent, local } = setup({ local: false });
    await driver.create(
      outgoing({ to: [{ email: 'colleague@biz.test' }], scheduledAt: '2030-01-01T09:00:00Z' }),
    );
    expect(local).toEqual([]);
    expect(sent.map((input) => input.recipients)).toEqual([['colleague@biz.test']]);
  });

  it('removes only the Sent copy filed under a Message-ID', async () => {
    const { driver } = setup();
    await driver.create(outgoing());
    await driver.create(outgoing({ subject: 'Other' }));
    const sentFolder = () => driver.list({ folder: 'sent' });
    expect((await sentFolder()).threads).toHaveLength(2);
    await driver['unfileSent']('<cf1-0@biz.test>');
    expect((await sentFolder()).threads).toHaveLength(1);
  });

  it('gives the reason for a refused send and counts nothing as sent', async () => {
    const transport = {
      send: vi.fn(async () => {
        throw new MailSendError('suppressed', 'E_RECIPIENT_SUPPRESSED', NOT_SENT);
      }),
    };
    const { driver } = setup({ transport });
    await expect(driver.create(outgoing())).rejects.toMatchObject({
      message: 'suppressed',
      originalError: { code: 'E_RECIPIENT_SUPPRESSED', fate: NOT_SENT },
    });
    // Nothing went out, so nothing is counted.
    await expect(driver.sendingStatus()).resolves.toMatchObject({ sentToday: 0, sentThisMonth: 0 });
  });

  it('gives back only the recipients a failed send never reached, and the self copy', async () => {
    const transport = {
      send: vi.fn(async () => {
        throw new MailSendError(
          'second failed',
          'E_DELIVERY_FAILED',
          { is: 'partly', reached: ['a@else.test'], rest: 'notSent' },
          ['cf-a@else.test'],
        );
      }),
    };
    const { driver } = setup({ transport });
    const to = [{ email: 'a@else.test' }, { email: 'b@else.test' }, { email: 'me@biz.test' }];
    const error = await driver.create(outgoing({ to })).catch((thrown) => thrown);
    expect(error.message).toMatch(/Sent to 1 of 2 .*second failed/);
    expect(error.originalError.fate).toEqual({
      is: 'partly',
      reached: ['a@else.test'],
      rest: 'notSent',
    });
    await expect(driver.sendingStatus()).resolves.toMatchObject({ sentToday: 1 });
    // The one who got it is on record, so a retry can leave them out; no self copy was filed.
    expect((await driver.list({ folder: 'sent' })).threads).toHaveLength(1);
    expect((await driver.list({ folder: 'inbox' })).threads).toHaveLength(0);
  });

  it('files a partial send that reached only hosted mailboxes under its own Message-ID', async () => {
    const transport = {
      send: vi.fn(async () => {
        throw new MailSendError('outside failed', 'E_DELIVERY_FAILED', NOT_SENT);
      }),
    };
    const { driver, blobs } = setup({ transport });
    const to = [{ email: 'colleague@biz.test' }, { email: 'a@else.test' }];
    await expect(driver.create(outgoing({ to }))).rejects.toThrow(/Sent to 1 of 2/);
    expect((await driver.list({ folder: 'sent' })).threads).toHaveLength(1);
    const filed = new TextDecoder().decode([...blobs.values()][0]);
    expect(filed).toMatch(/^Message-ID: <[^>\s]+@[^>\s]+>$/im);
    expect(filed).not.toContain('undefined');
  });

  it('files no Sent copy when a send reached no one', async () => {
    const transport = {
      send: vi.fn(async () => {
        throw new MailSendError('refused', 'E_DELIVERY_FAILED', NOT_SENT);
      }),
    };
    const { driver } = setup({ transport, local: false });
    await expect(driver.create(outgoing())).rejects.toThrow(/^refused$/);
    expect((await driver.list({ folder: 'sent' })).threads).toHaveLength(0);
  });

  it('gives back every self copy when a send fails', async () => {
    const transport = {
      send: vi.fn(async () => {
        throw new MailSendError('refused', 'E_DELIVERY_FAILED', NOT_SENT);
      }),
    };
    const { driver } = setup({ transport });
    const send = outgoing({
      to: [{ email: 'me@biz.test' }, { email: 'a@else.test' }],
      cc: [{ email: 'Me@biz.test' }],
    });
    await expect(driver.create(send)).rejects.toThrow('refused');
    await expect(driver.sendingStatus()).resolves.toMatchObject({ sentToday: 0 });
  });

  it('gives back recipients the transport refused without sending', async () => {
    const transport = { send: vi.fn(async () => ({ messageIds: ['m1'], refused: 1 })) };
    const { driver } = setup({ transport });
    await driver.create(outgoing({ to: [{ email: 'a@else.test' }, { email: 'b@else.test' }] }));
    await expect(driver.sendingStatus()).resolves.toMatchObject({ sentToday: 1 });
  });

  it('keeps the count when the transport cannot say what it sent', async () => {
    const transport = { send: vi.fn(async () => Promise.reject(new Error('timeout'))) };
    const { driver } = setup({ transport });
    await expect(driver.create(outgoing())).rejects.toThrow('timeout');
    await expect(driver.sendingStatus()).resolves.toMatchObject({ sentToday: 1 });
  });

  it('keeps one draft per Message-ID and removes it on send', async () => {
    const { driver } = setup();
    const { id } = await driver.createDraft({
      to: 'friend@else.test',
      subject: 'Draft',
      message: '<p>v1</p>',
    } as never);
    await driver.createDraft({
      id: id!,
      to: 'friend@else.test',
      subject: 'Draft',
      message: '<p>v2</p>',
    } as never);
    const drafts = await driver.listDrafts({});
    expect(drafts.threads).toHaveLength(1);
    expect((await driver.getDraft(id!)).content).toContain('v2');
    await driver.sendDraft(id!, outgoing());
    expect((await driver.listDrafts({})).threads).toHaveLength(0);
  });

  describe('a draft that is saved again', () => {
    const draft = { to: 'friend@else.test', subject: 'Draft', message: '<p>v1</p>' };
    const saved = async () => {
      const made = setup();
      const { id } = await made.driver.createDraft(draft as never);
      const again = () =>
        made.driver.createDraft({ ...draft, id: id!, message: '<p>v2</p>' } as never);
      return { ...made, id: id!, again };
    };

    it('can be read all the while', async () => {
      const { driver, blobs, id, again } = await saved();
      const during: unknown[] = [];
      const set = vi.spyOn(blobs, 'set').mockImplementation((...args) => {
        during.push(driver.hasDraft(id), driver.getDraft(id));
        return Map.prototype.set.apply(blobs, args) as typeof blobs;
      });
      expect(await again()).toMatchObject({ id });
      expect(await Promise.all(during)).toEqual([true, expect.objectContaining({ id })]);
      set.mockRestore();
      expect((await driver.getDraft(id)).content).toContain('v2');
      await driver.deleteDraft(id);
      expect(driver.hasDraft(id)).toBe(false);
    });

    it('stays as it was when its new version can not be stored', async () => {
      const { driver, blobs, id, again } = await saved();
      const set = vi.spyOn(blobs, 'set').mockImplementation(() => {
        throw new Error('storage is down');
      });
      await expect(again()).rejects.toThrow('storage is down');
      set.mockRestore();
      expect((await driver.getDraft(id)).content).toContain('v1');
      expect((await driver.listDrafts({})).threads).toHaveLength(1);
    });

    /** Does `act` while a new version of the draft is being stored, and gives that save's end. */
    const meanwhile = async (
      { hold, again }: Awaited<ReturnType<typeof saved>>,
      act: () => Promise<unknown>,
    ) => {
      const write = hold();
      const save = again().catch((error: unknown) => fateOf(error));
      await write.begun;
      await act();
      write.end();
      return save;
    };
    const GONE = { is: 'notSent', reason: 'draftGone' };

    it.each(['deleted', 'sent'] as const)('stays away when it was %s meanwhile', async (how) => {
      const made = await saved();
      const { driver, blobs, id } = made;
      const act = () =>
        how === 'sent' ? driver.sendDraft(id, outgoing()) : driver.deleteDraft(id);
      expect(await meanwhile(made, act)).toEqual(GONE);
      expect((await driver.listDrafts({})).threads).toEqual([]);
      expect(blobs.size).toBe(how === 'sent' ? 1 : 0);
    });

    it('stays away when it was sent while two saves were waiting', async () => {
      const made = await saved();
      const { driver, id, again } = made;
      let second!: Promise<unknown>;
      const first = await meanwhile(made, () => {
        second = again().catch((error: unknown) => fateOf(error));
        return driver.sendDraft(id, outgoing());
      });
      expect([first, await second]).toEqual([GONE, GONE]);
      expect((await driver.listDrafts({})).threads).toEqual([]);
    });

    it('stays a draft when its conversation goes to the Bin meanwhile', async () => {
      const made = await saved();
      const { driver, id } = made;
      const { threadId } = await driver.getDraft(id);
      const act = () =>
        driver.modifyLabels([threadId!], { addLabels: ['TRASH'], removeLabels: [] });
      expect(await meanwhile(made, act)).toMatchObject({ id });
      expect((await driver.getDraft(id)).content).toContain('v2');
    });

    it('leaves the same mail in the Inbox readable when it was deleted meanwhile', async () => {
      const made = await saved();
      const { driver, blobs, id } = made;
      const { threadId } = await driver.deliver([...blobs.values()][0]!);
      const act = () => driver.deleteDraft(id);
      // Mail as well as a draft: what is written goes into a draft of its own.
      const end = await meanwhile(made, act);
      expect(end).toMatchObject({ id: expect.not.stringContaining(id) });
      expect((await driver.get(threadId)).messages[0]?.decodedBody).toContain('v1');
    });

    it('leaves it readable also when it came while the draft was being saved', async () => {
      const made = await saved();
      const { driver, blobs, id } = made;
      const [bytes] = blobs.values();
      let threadId = '';
      const end = await meanwhile(made, async () => {
        ({ threadId } = await driver.deliver(bytes!));
        await driver.deleteDraft(id);
      });
      expect(end).toEqual(GONE);
      expect((await driver.get(threadId)).messages).toHaveLength(1);
    });

    it.each(['takes longer', 'fails', 'never ends'])(
      'holds what was saved last when an earlier save %s',
      async (how) => {
        const { driver, id, hold } = await saved();
        const save = (message: string) => driver.createDraft({ ...draft, id, message } as never);
        const write = hold();
        const earlier = save('<p>v2</p>').catch((error: Error) => error.message);
        await write.begun;
        vi.useFakeTimers();
        const last = save('<p>v3</p>');
        // More than the later one needs, if nothing makes it wait.
        if (how !== 'never ends') await vi.advanceTimersByTimeAsync(100);
        if (how === 'takes longer') write.end();
        if (how === 'fails') write.end(new Error('storage is down'));
        if (how === 'never ends') await vi.advanceTimersByTimeAsync(10_000);
        vi.useRealTimers();
        await last;
        if (how === 'fails') expect(await earlier).toBe('storage is down');
        expect((await driver.getDraft(id)).content).toContain('v3');
        expect((await driver.listDrafts({})).threads).toHaveLength(1);
      },
    );
  });

  it('makes a folder, which is listed and opens', async () => {
    const { driver } = setup();
    await driver.createLabel({ name: 'Quotes' });
    const quotes = (await driver.getUserLabels()).find(({ name }) => name === 'Quotes')!;
    const listed = async () =>
      (await driver.list({ folder: 'inbox', labelIds: [quotes.id] })).threads.map(({ id }) => id);
    expect(await listed()).toEqual([]);
    const { threadId } = await driver.deliver(raw({ From: 'a@else.test' }));
    await driver.modifyLabels([threadId], { addLabels: [quotes.id], removeLabels: [] });
    expect(await listed()).toEqual([threadId]);
  });

  it('files delivered mail with the tag labels it arrives with', async () => {
    const { driver } = setup();
    await driver.createLabel({ name: 'Practice' });
    const label = (await driver.getUserLabels()).find((l) => l.name === 'Practice')!;
    const { threadId } = await driver.deliver(
      raw({ From: 'a@else.test', 'Message-ID': '<p@else.test>' }, 'hi'),
      [label.id],
    );
    expect((await driver.get(threadId)).messages[0]!.tags).toContainEqual(
      expect.objectContaining({ id: label.id, name: 'Practice' }),
    );
  });

  it('brings archived mail back to the inbox when INBOX is added (unarchive, snooze waking)', async () => {
    const { driver } = setup();
    const { threadId } = await driver.deliver(raw({ From: 'a@else.test' }, 'body'));
    await driver.modifyLabels([threadId], { addLabels: [], removeLabels: ['INBOX'] });
    expect((await driver.list({ folder: 'inbox' })).threads).toHaveLength(0);
    await driver.modifyLabels([threadId], { addLabels: ['INBOX'], removeLabels: [] });
    expect((await driver.list({ folder: 'inbox' })).threads.map((t) => t.id)).toEqual([threadId]);
    expect((await driver.list({ folder: 'archive' })).threads).toHaveLength(0);
  });

  it('bins and reports archived mail too, as the app sends it (with INBOX removed)', async () => {
    const { driver } = setup();
    for (const folder of ['trash', 'spam'] as const) {
      const { threadId } = await driver.deliver(raw({ From: `${folder}@else.test` }, 'body'));
      await driver.modifyLabels([threadId], { addLabels: [], removeLabels: ['INBOX'] });
      await driver.modifyLabels([threadId], {
        addLabels: [folder.toUpperCase()],
        removeLabels: ['INBOX'],
      });
      expect((await driver.list({ folder })).threads.map((t) => t.id)).toEqual([threadId]);
      expect((await driver.list({ folder: 'archive' })).threads).toHaveLength(0);
    }
  });

  it('keeps your own replies in Sent through Bin, Spam and restore; sent-only mail goes back to Sent', async () => {
    const { driver } = setup();
    const ids = async (folder: string) => (await driver.list({ folder })).threads.map((t) => t.id);
    for (const label of ['TRASH', 'SPAM']) {
      const folder = label === 'TRASH' ? 'trash' : 'spam';
      const { threadId } = await driver.deliver(
        raw({ From: `${folder}@else.test`, Subject: `Quote ${label}` }),
      );
      await driver.create(outgoing({ threadId }));
      await driver.modifyLabels([threadId], { addLabels: [label], removeLabels: ['INBOX'] });
      expect(await ids(folder)).toContain(threadId);
      expect(await ids('sent')).toContain(threadId);
      await driver.modifyLabels([threadId], { addLabels: ['INBOX'], removeLabels: [label] });
      expect(await ids('inbox')).toContain(threadId);
      expect(await ids('sent')).toContain(threadId);
      expect(await ids(folder)).not.toContain(threadId);

      const sentOnly = (await driver.create(outgoing({ subject: `Only mine ${label}` }))).threadId!;
      await driver.modifyLabels([sentOnly], { addLabels: [label], removeLabels: ['INBOX'] });
      expect(await ids(folder)).toContain(sentOnly);
      expect(await ids('sent')).not.toContain(sentOnly);
      await driver.modifyLabels([sentOnly], { addLabels: ['INBOX'], removeLabels: [label] });
      expect(await ids('sent')).toContain(sentOnly);
      expect(await ids('inbox')).not.toContain(sentOnly);
    }
  });

  it('never lets mail reusing a stored Message-ID replace that message, nor a draft write over mail', async () => {
    const { driver } = setup();
    const original = await driver.deliver(
      raw({ From: 'a@else.test', 'Message-ID': '<x@else.test>' }, 'original'),
    );
    await driver.modifyLabels([original.threadId], { addLabels: ['ARCHIVE'], removeLabels: [] });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const forged = raw({ From: 'evil@else.test', 'Message-ID': '<x@else.test>' }, 'forged');
    await driver.deliver(forged);
    // A redelivery of the other mail files nothing more.
    expect((await driver.deliver(forged)).created).toBe(false);
    warn.mockRestore();
    const read = async () => (await driver.get(original.threadId)).messages[0]!.decodedBody;
    expect(await read()).toContain('original');
    // Both are kept: the other mail in the inbox under its own key, the original only archived.
    const inbox = (await driver.list({ folder: 'inbox' })).threads;
    expect(inbox).toHaveLength(1);
    const inboxBodies = (await driver.get(inbox[0]!.id)).messages.map(
      (message) => message.decodedBody,
    );
    expect(inboxBodies.join()).toContain('forged');
    expect(inboxBodies.join()).not.toContain('original');
    const [message] = (await driver.get(original.threadId)).messages;
    await driver.createDraft({
      id: message!.id,
      to: 'b@else.test',
      subject: 'D',
      message: '<p>draft</p>',
    } as never);
    expect(await read()).toContain('original');
  });

  it('filters list queries from the index by address fields, subject, words, dates, OR and labels', async () => {
    const { driver, blobs } = setup();
    const canva = await driver.deliver(
      raw({
        From: 'Canva <news@canva.com>',
        To: 'me@biz.test',
        Cc: 'Team <team@biz.test>',
        Subject: 'Your design',
        'Message-ID': '<c1@canva.com>',
        Date: 'Mon, 01 Jun 2026 10:00:00 +0000',
      }),
    );
    const bob = await driver.deliver(
      raw({
        From: 'bob@else.test',
        To: 'other@biz.test',
        Subject: 'Lunch plans',
        'Message-ID': '<b1@else.test>',
        Date: 'Tue, 01 Dec 2026 10:00:00 +0000',
      }),
    );
    const sent = await driver.create(
      outgoing({ to: [{ email: 'carol@else.test', name: 'Carol' }], subject: 'Contract' }),
    );
    await driver.markAsRead([bob.threadId]);
    // New mail is indexed with search fields; the backfill pass finds nothing to fill.
    await expect(driver.syncMailbox()).resolves.toEqual({ complete: true, fetched: 0 });
    const reads = vi.spyOn(blobs, 'get');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const list = (query: string) => driver.list({ folder: 'inbox', query });
    const ids = async (query: string) =>
      (await list(query)).threads.map((thread) => thread.id).sort();
    const sorted = (...threads: string[]) => threads.sort();

    expect(await ids('from:canva.com')).toEqual([canva.threadId]);
    expect(await ids('from:canva OR from:bob')).toEqual(sorted(canva.threadId, bob.threadId));
    // Sent mail is from this mailbox.
    expect(await ids('from:me@biz.test')).toEqual([sent.threadId]);
    expect(await ids('subject:(lunch plans)')).toEqual([bob.threadId]);
    expect(await ids('"your design"')).toEqual([canva.threadId]);
    expect(await ids('canva')).toEqual([canva.threadId]);
    expect(await ids('after:2026/11/01 is:read')).toEqual(sorted(bob.threadId, sent.threadId!));
    expect(await ids('after:2026/11/01 is:read in:inbox')).toEqual([bob.threadId]);
    expect(await ids('before:2026/07/01')).toEqual([canva.threadId]);
    expect(await ids('-from:canva is:unread')).toEqual([]);
    expect(await ids('to:carol@else.test')).toEqual([sent.threadId]);
    expect(await ids('cc:team@biz.test')).toEqual([canva.threadId]);
    expect(await ids('to:other@biz.test OR cc:team')).toEqual(sorted(canva.threadId, bob.threadId));
    expect(await ids('has:attachment')).toEqual([]);
    expect(await ids('-has:attachment from:bob')).toEqual([bob.threadId]);
    expect((await list('from:bob')).ignoredOperators).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();

    // An unsupported operator is reported, and never dropped to widen the query.
    await expect(list('filename:x.pdf from:bob')).resolves.toEqual({
      threads: [],
      nextPageToken: null,
      ignoredOperators: ['filename'],
    });
    // One that cannot decide a message only where the rest of the query already does.
    expect(await ids('filename:x.pdf OR from:bob')).toEqual([bob.threadId]);

    // A mailbox whose search-field backfill is not complete: those operators decide no message
    // (no partial or widened results), and the page names them, without addresses.
    driver.config.storage!.exec(
      `UPDATE imap_messages SET to_addrs = NULL, cc_addrs = NULL, bcc_addrs = NULL,
       has_attachment = NULL WHERE subject = 'Lunch plans'`,
    );
    driver.config.storage!.exec("UPDATE imap_search_backfill SET cursor = '', complete = 0");
    // `to:carol lunch` must not run as `lunch`, which matches Bob's thread.
    expect(await ids('lunch')).toEqual([bob.threadId]);
    await expect(list('to:carol@else.test lunch')).resolves.toEqual({
      threads: [],
      nextPageToken: null,
      ignoredOperators: ['to'],
    });
    await expect(list('cc:team has:attachment')).resolves.toMatchObject({
      threads: [],
      ignoredOperators: ['cc', 'has'],
    });
    // Operators that decide it are still answered, with no notice.
    expect(await list('from:bob')).toEqual({
      threads: [{ id: bob.threadId, historyId: null }],
      nextPageToken: null,
    });
    expect(warn).toHaveBeenLastCalledWith('[Cloudflare Driver] search could not apply operators', {
      ignoredOperators: ['cc', 'has'],
    });
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/@/);
    // Search never reads stored messages.
    expect(reads).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('answers search in SQL exactly as the in-memory scan does, labels and paging included', async () => {
    const { driver } = setup();
    const at = (day: number) => `Mon, ${day} Jun 2026 10:00:00 +0000`;
    const ann = await driver.deliver(
      raw({
        From: 'Ann <ann@else.test>',
        To: 'me@biz.test',
        Subject: 'Invoice',
        'Message-ID': '<a1@else.test>',
        Date: at(1),
      }),
    );
    const bob = await driver.deliver(
      raw({
        From: 'bob@else.test',
        To: 'me@biz.test',
        Cc: 'cc@else.test',
        Subject: 'Lunch',
        'Message-ID': '<b1@else.test>',
        Date: 'Tue, 2 Jun 2026 00:00:00 +0000',
      }),
    );
    const spam = await driver.deliver(
      raw({
        From: 'spam@else.test',
        To: 'me@biz.test',
        Subject: 'Win',
        'Message-ID': '<s1@else.test>',
        Date: at(3),
      }),
    );
    const sent = await driver.create(outgoing({ subject: 'Invoice follow-up' }));
    await driver.createDraft({
      to: 'x@else.test',
      subject: 'Draft note',
      message: '<p>d</p>',
    } as never);
    await driver.createLabel({ name: 'Clients' });
    const [clients] = await driver.getUserLabels();
    await driver.applyTagLabels([ann.threadId, sent.threadId!], [clients!.id], []);
    await driver.modifyLabels([bob.threadId], {
      addLabels: ['STARRED', 'IMPORTANT'],
      removeLabels: ['UNREAD'],
    });
    await driver.modifyLabels([spam.threadId], { addLabels: ['SPAM'], removeLabels: [] });
    // A sent copy marked unread is still not "unread".
    await driver.markAsUnread([sent.threadId!]);
    // Search fields complete, so to:/cc:/has: are answered too.
    await driver.syncMailbox();

    const cases: [string, string[]][] = [
      ['', [clients!.id]],
      ['is:unread', []],
      ['is:read -in:spam', []],
      ['is:starred OR is:important', []],
      ['is:unstarred in:inbox', []],
      ['in:sent', []],
      ['is:draft', []],
      ['in:spam', []],
      ['invoice', []],
      ['from:me@biz.test', []],
      ['from:(ann else)', []],
      ['-from:bob cc:else', []],
      ['to:me@biz.test -subject:win', []],
      ['after:2026/06/02 before:2026/06/03', []],
      // Bob's mail is at midnight on the 2nd: after: includes it, before: does not.
      ['after:2026/06/02', []],
      ['before:2026/06/02', []],
      ['newer_than:1d', []],
      ['to:me', []],
      ['invoice', [clients!.id]],
      ['{from:ann subject:lunch} -has:attachment', []],
    ];
    const run = (query: string, labelIds: string[], pageToken?: string) =>
      driver.list({ folder: 'inbox', query, labelIds, maxResults: 2, pageToken });
    const pages = async (query: string, labelIds: string[]) => {
      const ids: string[] = [];
      for (let token: string | undefined, n = 0; n < 5; n++) {
        const page = await run(query, labelIds, token);
        ids.push(...page.threads.map((thread) => thread.id));
        if (!page.nextPageToken) break;
        token = page.nextPageToken;
      }
      return ids;
    };
    const viaSql = vi.spyOn(
      (driver as unknown as { store: { threadsMatching: () => string[] } }).store,
      'threadsMatching',
    );
    let found = 0;
    for (const [query, labelIds] of cases) {
      searchSql.on = true;
      viaSql.mockClear();
      const fromSql = await pages(query, labelIds);
      expect(viaSql, query).toHaveBeenCalled();
      found += fromSql.length;
      searchSql.on = false;
      expect(fromSql, `${query} ${labelIds}`).toEqual(await pages(query, labelIds));
    }
    searchSql.on = true;
    // The cases match a fair share of mail, not nothing.
    expect(found).toBeGreaterThan(cases.length);
    expect(await pages('', [clients!.id])).toEqual([sent.threadId, ann.threadId]);
  });

  it('backfills search fields in bounded, resumable, idempotent passes', async () => {
    const { driver, blobs } = setup();
    for (let i = 0; i < 30; i++)
      await driver.deliver(
        raw({
          From: 'friend@else.test',
          To: i === 29 ? 'Last <last@biz.test>' : 'me@biz.test',
          Subject: `Note ${i}`,
          'Message-ID': `<n${i}@else.test>`,
        }),
      );
    const storage = driver.config.storage!;
    // As if indexed before search fields existed.
    storage.exec(
      'UPDATE imap_messages SET to_addrs = NULL, cc_addrs = NULL, bcc_addrs = NULL, has_attachment = NULL',
    );
    storage.exec("UPDATE imap_search_backfill SET cursor = '', complete = 0");
    const reads = vi.spyOn(blobs, 'get');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ids = async (query: string) =>
      (await driver.list({ folder: 'inbox', query })).threads.length;

    // Not complete: to: decides no thread, and is reported.
    expect(await ids('to:last@biz.test')).toBe(0);
    expect(reads).not.toHaveBeenCalled();

    // A pass reads one bounded batch and resumes where it stopped.
    expect((await driver.syncMailbox()).complete).toBe(false);
    expect(reads).toHaveBeenCalledTimes(25);
    expect(await ids('to:last@biz.test')).toBe(0);
    expect((await driver.syncMailbox()).complete).toBe(true);
    expect(reads).toHaveBeenCalledTimes(30);
    expect(new Set(reads.mock.calls.map(([key]) => key)).size).toBe(30);
    expect(await ids('to:last@biz.test')).toBe(1);

    // Done: further passes do nothing; a rerun from the start skips filled rows.
    expect((await driver.syncMailbox()).complete).toBe(true);
    storage.exec("UPDATE imap_search_backfill SET cursor = '', complete = 0");
    expect((await driver.syncMailbox()).complete).toBe(false);
    expect((await driver.syncMailbox()).complete).toBe(true);
    expect(reads).toHaveBeenCalledTimes(30);
    warn.mockRestore();
  });

  it('recalls threads by keyword and by shared sender, in brief', async () => {
    const { driver } = setup({ fullText: { bodyMaxChars: 100 } });
    const mail = (id: string, from: string, body: string) =>
      driver.deliver(
        raw({ From: from, To: 'me@biz.test', Subject: id, 'Message-ID': `<${id}@x>` }, body),
      );
    const a = await mail('a', 'ann@x.test', 'the invoice');
    const b = await mail('b', 'ann@x.test', 'lunch');
    await mail('c', 'bo@x.test', 'hello');
    expect(driver.recallThreads({ words: ['invoice'], threadId: b.threadId, limit: 5 })).toEqual({
      keyword: [a.threadId],
      graph: [a.threadId],
    });
    expect(driver.threadBriefs([a.threadId, 'gone'])).toMatchObject([
      { threadId: a.threadId, subject: 'a', sender: 'ann@x.test' },
    ]);
  });

  it('matches body words once the keyword index is filled, keeping to: while it fills', async () => {
    const { driver } = setup({ fullText: { bodyMaxChars: 100 } });
    const found = async (query: string) =>
      (await driver.list({ folder: 'inbox', query })).threads.length;
    await driver.deliver(
      raw({ To: 'me@biz.test', Subject: 'Hi', 'Message-ID': '<b1@x>' }, 'the café bill'),
    );
    expect((await driver.syncMailbox()).complete).toBe(true);
    expect(await found('cafe')).toBe(1);
    // As if the index was turned on after this mail arrived.
    const storage = driver.config.storage!;
    storage.exec('DELETE FROM mail_fts');
    storage.exec("UPDATE imap_search_backfill SET cursor = '', complete = 0 WHERE id = 2");
    expect(await found('cafe')).toBe(0);
    expect(await found('hi')).toBe(1);
    expect(await found('to:me@biz.test')).toBe(1);
    expect((await driver.syncMailbox()).complete).toBe(true);
    expect(await found('cafe')).toBe(1);
    // Turned off, the index is marked for a refill when it comes back on.
    setup({ storage });
    expect([...storage.exec('SELECT complete FROM imap_search_backfill WHERE id = 2')]).toEqual([
      { complete: 0 },
    ]);
  });

  it('takes its backfill limits from settings and resumes from the stored cursor', async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 15) });
    try {
      const shared = storage();
      const limits = { batch: 4, intervalMs: 60_000 };
      const first = setup({ storage: shared, searchBackfill: limits });
      for (let i = 0; i < 10; i++)
        await first.driver.deliver(
          raw({ From: 'friend@else.test', To: 'me@biz.test', 'Message-ID': `<r${i}@else.test>` }),
        );
      shared.exec('UPDATE imap_messages SET to_addrs = NULL');
      shared.exec("UPDATE imap_search_backfill SET cursor = '', complete = 0");
      const firstReads = vi.spyOn(first.blobs, 'get');

      expect((await first.driver.syncMailbox()).complete).toBe(false);
      expect(firstReads).toHaveBeenCalledTimes(4);
      // Sooner than the interval: no reads, however often the sync loop calls.
      expect((await first.driver.syncMailbox()).complete).toBe(false);
      expect(firstReads).toHaveBeenCalledTimes(4);

      // A new driver on the same storage (the DO restarted) resumes after the stored cursor.
      const second = setup({ storage: shared, searchBackfill: limits });
      for (const [key, value] of first.blobs) second.blobs.set(key, value);
      const secondReads = vi.spyOn(second.blobs, 'get');
      expect((await second.driver.syncMailbox()).complete).toBe(false);
      vi.advanceTimersByTime(60_000);
      expect((await second.driver.syncMailbox()).complete).toBe(true);
      expect(secondReads).toHaveBeenCalledTimes(6);
      const keys = [...firstReads.mock.calls, ...secondReads.mock.calls].map(([key]) => key);
      expect(new Set(keys).size).toBe(10);
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries an unreadable message a bounded number of passes, then skips it', async () => {
    const { driver, blobs } = setup();
    for (let i = 0; i < 2; i++)
      await driver.deliver(
        raw({ From: 'friend@else.test', To: 'me@biz.test', 'Message-ID': `<u${i}@else.test>` }),
      );
    const storage = driver.config.storage!;
    storage.exec('UPDATE imap_messages SET to_addrs = NULL');
    storage.exec("UPDATE imap_search_backfill SET cursor = '', complete = 0");
    const [bad] = [...blobs.keys()];
    const get = blobs.get.bind(blobs);
    const reads = vi.spyOn(blobs, 'get').mockImplementation((key) => {
      if (key === bad) throw new Error('R2 unavailable');
      return get(key);
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    // Failed passes do not throw (no sync error) and only re-read the rows still missing.
    await expect(driver.syncMailbox()).resolves.toEqual({ complete: false, fetched: 0 });
    expect(reads).toHaveBeenCalledTimes(2);
    expect((await driver.syncMailbox()).complete).toBe(false);
    expect(reads).toHaveBeenCalledTimes(3);
    expect(warn).not.toHaveBeenCalled();
    // The last attempt skips it, logs its key, and the backfill completes.
    expect((await driver.syncMailbox()).complete).toBe(true);
    expect(reads).toHaveBeenCalledTimes(4);
    expect(warn).toHaveBeenCalledWith(
      '[Cloudflare Driver] search backfill skipped unreadable messages',
      { keys: [bad!.replace(/^.*\/|\.eml$/g, '')] },
    );
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/@/);
    warn.mockRestore();
  });
});
