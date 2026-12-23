import {
  AiInbxMailManager,
  aiInbxEmailToRaw,
  aiInbxSending,
  aiInbxTransport,
  type AiInbxEmail,
} from './aiinbx';
import { MailSendError, outreachRefusal } from './types';
import type { LabelStorage } from '../mail-label-store';
import { parseRawMessage } from '../imap/message';
import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';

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

/** A fetch that records requests and answers from `reply`. */
const fakeFetch = (reply: (url: string, init?: RequestInit) => Response) => {
  const calls: { url: string; init?: RequestInit; body?: Record<string, unknown> }[] = [];
  const fetcher = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return reply(url, init);
  }) as typeof fetch;
  return { fetcher, calls };
};

const json = (body: unknown, status = 201) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const RAW = [
  'From: "Me" <me@cold.test>',
  'To: Lead <lead@prospect.test>',
  'Cc: boss@prospect.test',
  'Subject: Quick question',
  'Message-ID: <ours@cold.test>',
  'In-Reply-To: <earlier@prospect.test>',
  'References: <first@prospect.test> <earlier@prospect.test>',
  'MIME-Version: 1.0',
  'Content-Type: multipart/mixed; boundary="b"',
  '',
  '--b',
  'Content-Type: text/html; charset=utf-8',
  '',
  '<p>Hi</p>',
  '--b',
  'Content-Type: text/plain; name="a.txt"',
  'Content-Disposition: attachment; filename="a.txt"',
  'Content-Transfer-Encoding: base64',
  '',
  'aGVsbG8=',
  '--b--',
  '',
].join('\r\n');

describe('aiInbxTransport', () => {
  it('sends the built message as an AI Inbx send request and returns its Message-ID', async () => {
    const { fetcher, calls } = fakeFetch(() =>
      json({ id: 'eml_1', message_id: 'aiinbx-1@cold.test', suppressed: [] }),
    );
    const result = await aiInbxTransport('key', fetcher).send({
      from: 'me@cold.test',
      recipients: ['lead@prospect.test', 'boss@prospect.test', 'hidden@prospect.test'],
      raw: RAW,
    });
    expect(result).toEqual({ messageIds: ['aiinbx-1@cold.test'] });
    expect(calls[0]!.url).toBe('https://api.aiinbx.com/api/v2/emails');
    expect(calls[0]!.init!.method).toBe('POST');
    expect(calls[0]!.init!.headers).toMatchObject({ Authorization: 'Bearer key' });
    expect(calls[0]!.body).toEqual({
      from: { name: 'Me', address: 'me@cold.test' },
      to: ['lead@prospect.test'],
      cc: ['boss@prospect.test'],
      bcc: ['hidden@prospect.test'],
      subject: 'Quick question',
      html: '<p>Hi</p>',
      in_reply_to: '<earlier@prospect.test>',
      references: ['first@prospect.test', 'earlier@prospect.test'],
      attachments: [{ filename: 'a.txt', content_type: 'text/plain', content: 'aGVsbG8=' }],
    });
  });

  it('leaves out a sender name it does not have (AI Inbx rejects an empty one)', async () => {
    const { fetcher, calls } = fakeFetch(() => json({ message_id: 'm@cold.test', suppressed: [] }));
    await aiInbxTransport('key', fetcher).send({
      from: 'me@cold.test',
      recipients: ['lead@prospect.test'],
      raw: RAW.replace('"Me" <me@cold.test>', 'me@cold.test'),
    });
    expect(calls[0]!.body?.from).toEqual({ address: 'me@cold.test' });
  });

  it('reports AI Inbx problem codes and fully suppressed sends as MailSendError', async () => {
    const failing = fakeFetch(() =>
      json({ code: 'allowance_reached', detail: 'Out of emails' }, 402),
    );
    const error = await aiInbxTransport('key', failing.fetcher)
      .send({ from: 'me@cold.test', recipients: ['lead@prospect.test'], raw: RAW })
      .catch((e) => e);
    expect(error).toBeInstanceOf(MailSendError);
    expect(error).toMatchObject({
      code: 'allowance_reached',
      fate: { is: 'notSent' },
      status: 402,
    });
    // A timeout may have sent it, so it isn't marked as refused.
    const timedOut = fakeFetch(() =>
      json({ code: 'timeout', issues: [{ to: 'lead@prospect.test' }] }, 408),
    );
    const late = await aiInbxTransport('key', timedOut.fetcher)
      .send({ from: 'me@cold.test', recipients: ['lead@prospect.test'], raw: RAW })
      .catch((e) => e);
    expect(late.fate).toEqual({ is: 'maybeSent' });
    expect(late.message).not.toContain('lead@prospect.test');

    const suppressed = fakeFetch(() =>
      json({ message_id: 'x@cold.test', suppressed: ['lead@prospect.test'] }),
    );
    await expect(
      aiInbxTransport('key', suppressed.fetcher).send({
        from: 'me@cold.test',
        recipients: ['lead@prospect.test'],
        raw: RAW,
      }),
    ).rejects.toMatchObject({ code: 'E_RECIPIENT_SUPPRESSED', fate: { is: 'notSent' } });

    const someSuppressed = fakeFetch(() =>
      json({
        message_id: 'y@cold.test',
        suppressed: ['lead@prospect.test', 'LEAD@prospect.test', 'stranger@else.test'],
      }),
    );
    await expect(
      aiInbxTransport('key', someSuppressed.fetcher).send({
        from: 'me@cold.test',
        recipients: ['lead@prospect.test', 'other@prospect.test'],
        raw: RAW,
      }),
    ).resolves.toMatchObject({ refused: 1 });
  });
});

describe('aiInbxTransport with unsubscribe', () => {
  const send = (fetcher: typeof fetch) =>
    aiInbxTransport('key', fetcher, { unsubscribe: true }).send({
      from: 'me@cold.test',
      recipients: ['lead@prospect.test', 'boss@prospect.test', 'LEAD@prospect.test'],
      raw: RAW,
    });

  it('sends each distinct recipient their own copy, marked for one-click unsubscribe', async () => {
    let n = 0;
    const { fetcher, calls } = fakeFetch(() =>
      json({ message_id: `m${++n}@cold.test`, suppressed: [] }),
    );
    expect(await send(fetcher)).toEqual({ messageIds: ['m1@cold.test', 'm2@cold.test'] });
    expect(calls.map((call) => call.body?.to)).toEqual([
      ['lead@prospect.test'],
      ['boss@prospect.test'],
    ]);
    for (const { body } of calls) {
      expect(body).toMatchObject({ unsubscribe: true, subject: 'Quick question' });
      expect(body).not.toHaveProperty('cc');
      expect(body).not.toHaveProperty('bcc');
    }
  });

  it('counts suppressed copies as refused and fails only when every copy is', async () => {
    const some = fakeFetch((_, init) =>
      String(init!.body).includes('lead@')
        ? json({ message_id: 'x@cold.test', suppressed: ['lead@prospect.test'] })
        : json({ message_id: 'y@cold.test', suppressed: [] }),
    );
    expect(await send(some.fetcher)).toEqual({ messageIds: ['y@cold.test'], refused: 1 });
    const all = fakeFetch((_, init) =>
      json({ message_id: 'z@cold.test', suppressed: JSON.parse(String(init!.body)).to }),
    );
    await expect(send(all.fetcher)).rejects.toMatchObject({ code: 'E_RECIPIENT_SUPPRESSED' });
  });

  it('reports the copies already sent when a later one fails, so a retry skips them', async () => {
    const { fetcher } = fakeFetch((_, init) =>
      String(init!.body).includes('boss@')
        ? json({ code: 'allowance_reached', detail: 'Out of emails' }, 402)
        : json({ message_id: 'm1@cold.test', suppressed: [] }),
    );
    await expect(send(fetcher)).rejects.toMatchObject({
      code: 'allowance_reached',
      fate: { is: 'partly', reached: ['lead@prospect.test'], rest: 'notSent' },
    });
    const late = fakeFetch((_, init) =>
      String(init!.body).includes('boss@')
        ? json({ code: 'timeout' }, 408)
        : json({ message_id: 'm1@cold.test', suppressed: [] }),
    );
    await expect(send(late.fetcher)).rejects.toMatchObject({
      fate: { is: 'partly', reached: ['lead@prospect.test'], rest: 'maybeSent' },
      messageIds: ['m1@cold.test'],
    });
  });
});

const received: AiInbxEmail = {
  id: 'eml_00000000000000000000000000000001',
  message_id: 'reply-1@prospect.test',
  in_reply_to: 'aiinbx-1@cold.test',
  from: { name: 'Lead', address: 'lead@prospect.test' },
  to: ['me@cold.test'],
  cc: [],
  reply_to: [],
  subject: 'Re: Quick question',
  html: '<p>Sounds good</p>',
  text: 'Sounds good',
  created_at: '2026-12-14T10:00:00Z',
  attachments: [
    {
      filename: 'deck.pdf',
      content_type: 'application/pdf',
      cid: null,
      download_url: 'https://files.test/deck',
      preparation: null,
    },
  ],
};

const hosts = ['files.test'];

describe('aiInbxEmailToRaw', () => {
  it('refuses an attachment link that is malformed, not https or on a host not allowed', async () => {
    const { fetcher } = fakeFetch(() => new Response('PDFBYTES'));
    for (const link of ['http://files.test/deck', 'https://evil.test/deck', 'not a url']) {
      const attachment = { ...received.attachments[0]!, download_url: link };
      await expect(
        aiInbxEmailToRaw({ ...received, attachments: [attachment] }, hosts, fetcher),
      ).rejects.toThrow('link not allowed');
    }
  });

  it('rebuilds a received email as MIME, attachments included', async () => {
    const { fetcher, calls } = fakeFetch(() => new Response('PDFBYTES'));
    const email = await parseRawMessage(await aiInbxEmailToRaw(received, hosts, fetcher));
    expect(email.messageId).toBe('<reply-1@prospect.test>');
    expect(email.inReplyTo).toBe('<aiinbx-1@cold.test>');
    expect(email.from).toMatchObject({ name: 'Lead', address: 'lead@prospect.test' });
    expect(email.subject).toBe('Re: Quick question');
    expect(email.text?.trim()).toBe('Sounds good');
    expect(email.html).toContain('<p>Sounds good</p>');
    expect(email.attachments).toHaveLength(1);
    expect(new TextDecoder().decode(email.attachments[0]!.content as ArrayBuffer)).toBe('PDFBYTES');
    // The signed URL is fetched without the API key.
    expect(calls[0]!.init).toEqual({ redirect: 'manual' });
  });

  it('fails a download by attachment number, never its filename', async () => {
    const { fetcher } = fakeFetch(() => new Response('', { status: 403 }));
    await expect(aiInbxEmailToRaw(received, hosts, fetcher)).rejects.toThrow(
      /^Attachment 0 download: HTTP 403$/,
    );
  });
});

describe('AiInbxMailManager', () => {
  it('sends through AI Inbx and threads the reply AI Inbx delivers back', async () => {
    const blobs = new Map<string, Uint8Array>();
    const { fetcher, calls } = fakeFetch(() =>
      json({ id: 'eml_1', message_id: 'aiinbx-1@cold.test', suppressed: [] }),
    );
    const driver = new AiInbxMailManager(
      {
        auth: { userId: 'u', accessToken: '', refreshToken: '', email: 'me@cold.test' },
        storage: storage(),
        settings: {
          connectionId: 'c1',
          address: 'me@cold.test',
          displayName: 'Me',
          readStatus: async () => 'active',
          sendPool: {
            reserve: async () => null,
            release: async () => {},
            usage: async () => ({
              plan: { id: 'free', price: { amount: 0, currency: 'USD' } },
              sentToday: 0,
              dailyLimit: 10,
              sentThisMonth: 0,
              monthlyLimit: 100,
            }),
          },
          pauseRule: () => undefined,
          searchBackfill: { batch: 25, intervalMs: 0, attempts: 3 },
          apiKey: 'key',
          spaceKey: 'org_1',
          limits: { queueSample: 2000, pageSize: 100, maxItems: 1000, heldDays: 31 },
        },
      },
      {
        blobs: {
          get: async (key) => blobs.get(key) ?? null,
          put: async (key, value) => void blobs.set(key, value),
          delete: async (key) => void blobs.delete(key),
        },
        transport: aiInbxTransport('key', fetcher),
      },
    );
    expect(driver.getScope()).toBe('aiinbx');

    const sent = await driver.create({
      to: [{ email: 'lead@prospect.test', name: 'Lead' }],
      subject: 'Quick question',
      message: '<p>Hi</p>',
      attachments: [],
      headers: {},
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body?.from).toEqual({ name: 'Me', address: 'me@cold.test' });

    const reply = await driver.deliver(
      await aiInbxEmailToRaw({ ...received, attachments: [] }, hosts, fetcher),
    );
    expect(reply.threadId).toBe((sent as { threadId?: string }).threadId);
    expect((await driver.get(reply.threadId)).messages).toHaveLength(2);

    // A draft may have no recipient or subject yet.
    const { id } = await driver.createDraft({
      id: null,
      threadId: null,
      fromEmail: null,
      to: '',
      subject: '',
      message: '<p>v1</p>',
    });
    expect(await driver.getDraft(id!)).toMatchObject({ to: [], subject: '' });
  });

  it('refuses to start without AI Inbx settings', () => {
    expect(
      () =>
        new AiInbxMailManager({
          auth: { userId: 'u', accessToken: '', refreshToken: '', email: 'me@cold.test' },
          storage: storage(),
        }),
    ).toThrow('AI Inbx mailbox settings are required');
  });
});

/** The reason the app shows for a failed outreach call; undefined when it doesn't fail. */
const reasonOf = (call: Promise<unknown>) =>
  call.then(
    () => undefined,
    (error: unknown) => outreachRefusal(error)?.refused,
  );

/** An AI Inbx stand-in for one business space holding mail of two mailboxes. */
const outreachApi = (atCap = false) =>
  fakeFetch((url, init) => {
    const path = url.replace('https://api.aiinbx.com/api/v2', '');
    const method = init?.method ?? 'GET';
    if (atCap && path === '/pacing-rules' && method === 'POST')
      return json({ code: 'allowance_reached', detail: 'no rules left' }, 402);
    if (path.startsWith('/spaces?'))
      return json({ data: [{ id: 'spc_1' }], next_cursor: null }, 200);
    if (path.startsWith('/addresses?'))
      return json({ data: [{ space_id: 'spc_1' }], next_cursor: null }, 200);
    if (path.startsWith('/pacing-queue?'))
      return json(
        {
          data: [
            {
              email_id: 'eml_a',
              from: 'Me <me@cold.test>',
              to: ['x@p.test'],
              subject: 'A',
              queued_at: 't',
            },
            {
              email_id: 'eml_b',
              from: 'other@cold.test',
              to: ['y@p.test'],
              subject: 'B',
              queued_at: 't',
            },
          ],
          total: 2,
          sampled: 2,
        },
        200,
      );
    if (path === '/pacing-queue/release')
      return json({ data: JSON.parse(String(init!.body)).email_ids }, 200);
    if (path === '/emails/eml_a')
      return json(
        { message_id: 'msg_a@cold.test', from: { address: 'me@cold.test' }, space_id: 'spc_1' },
        200,
      );
    if (path === '/emails/eml_a/cancel') return json({}, 200);
    if (path === '/emails/eml_b')
      return json({ from: { address: 'other@cold.test' }, space_id: 'spc_1' }, 200);
    if (path === '/pacing-rules/pace_other')
      return json(
        {
          id: 'pace_other',
          space_id: 'spc_2',
          builtin: false,
          match: [{ field: 'from', pattern: '*' }],
          kind: 'limit',
        },
        200,
      );
    if (path === '/pacing-rules' && method === 'POST') return json({ id: 'pace_new' });
    if (path === '/pacing-rules/pace_mine')
      return method === 'DELETE'
        ? new Response(null, { status: 204 })
        : json(
            {
              id: 'pace_mine',
              space_id: 'spc_1',
              builtin: false,
              match: [{ field: 'from', pattern: 'me@cold.test' }],
              kind: 'limit',
            },
            200,
          );
    if (path === `/emails/${received.id}`)
      return json({ ...received, to: ['someone@else.test'], space_id: 'spc_1' }, 200);
    if (url === 'https://files.test/deck') return new Response('PDFBYTES');
    return json({ detail: `unexpected ${method} ${path}` }, 500);
  });

describe('aiInbxSending', () => {
  const settings = {
    apiKey: 'key',
    spaceKey: 'org_1',
    address: 'me@cold.test',
    limits: { queueSample: 2000, pageSize: 100, maxItems: 1000, heldDays: 31 },
  };
  const host = (readRaw = async (): Promise<Uint8Array | undefined> => undefined) => {
    const released: [number, number][] = [];
    const unfiled: string[] = [];
    return {
      released,
      unfiled,
      readRaw,
      unfile: async (messageId: string) => void unfiled.push(messageId),
      release: async (recipients: number, at: Date) =>
        void released.push([recipients, at.getTime()]),
    };
  };
  const open = (fetcher: typeof fetch, using = host()) =>
    aiInbxSending(settings, storage(), using, fetcher);

  it("lists only this mailbox's held mail, with the reason its send reported", async () => {
    const { fetcher } = outreachApi();
    const sending = open(fetcher);
    sending.record({
      id: 'eml_a',
      message_id: 'm',
      suppressed: [],
      pacing: {
        held_by: { kind: 'hours', rule_id: 'pace_h' },
        estimated_send_at: '2026-12-16T14:00:00Z',
      },
    });
    expect(await sending.held()).toEqual([
      {
        id: 'eml_a',
        to: ['x@p.test'],
        subject: 'A',
        queuedAt: 't',
        heldBy: { kind: 'hours', ruleId: 'pace_h' },
        estimatedSendAt: '2026-12-16T14:00:00Z',
      },
    ]);
  });

  it('gives back what a send for later counted when it is canceled', async () => {
    const { fetcher, calls } = outreachApi();
    const using = host();
    const sending = open(fetcher, using);
    const at = new Date('2026-12-16T10:00:00Z');
    sending.record(
      { id: 'eml_a', message_id: 'm', suppressed: [], pacing: null },
      { recipients: 3, countedAt: at, scheduledAt: '2026-12-20T09:00:00Z' },
    );
    await sending.cancel('eml_a');
    expect(calls.some((c) => c.url.endsWith('/emails/eml_a/cancel'))).toBe(true);
    expect(using.released).toEqual([[3, at.getTime()]]);
    await sending.cancel('eml_a');
    expect(using.released).toHaveLength(1);
  });

  it('still refunds a send set far ahead, past the held-reason retention', async () => {
    const { fetcher } = outreachApi();
    const using = host();
    const sending = open(fetcher, using);
    const day = 86_400_000;
    const countedAt = new Date(Date.now() - 35 * day);
    const scheduledAt = new Date(countedAt.getTime() + 40 * day).toISOString();
    sending.record(
      { id: 'eml_a', message_id: 'm', suppressed: [], pacing: null },
      { recipients: 2, countedAt, scheduledAt },
    );
    // A later send for later purges what has gone, which eml_a has not.
    sending.record(
      { id: 'eml_c', message_id: 'm2', suppressed: [], pacing: null },
      { recipients: 1, countedAt: new Date(), scheduledAt },
    );
    await sending.cancel('eml_a');
    expect(using.released).toEqual([[2, countedAt.getTime()]]);
  });

  it('adds scheduled_at to a table made before it, keeping its rows refundable', async () => {
    const { fetcher } = outreachApi();
    const store = storage();
    const countedAt = Date.now() - 86_400_000;
    store.exec(`CREATE TABLE aiinbx_scheduled (
      email_id TEXT PRIMARY KEY, recipients INTEGER NOT NULL, counted_at INTEGER NOT NULL
    )`);
    store.exec('INSERT INTO aiinbx_scheduled VALUES (?, ?, ?)', 'eml_a', 4, countedAt);
    const using = host();
    const sending = aiInbxSending(settings, store, using, fetcher);
    aiInbxSending(settings, store, using, fetcher);
    // Opening again changes nothing: one scheduled_at column, the backfilled time kept.
    expect(
      [...store.exec('PRAGMA table_info(aiinbx_scheduled)')].filter(
        (c) => c.name === 'scheduled_at',
      ),
    ).toHaveLength(1);
    expect(store.exec('SELECT scheduled_at FROM aiinbx_scheduled')).toEqual([
      { scheduled_at: countedAt + settings.limits.heldDays * 86_400_000 },
    ]);
    sending.record(
      { id: 'eml_c', message_id: 'm2', suppressed: [], pacing: null },
      { recipients: 1, countedAt: new Date(), scheduledAt: '2030-01-01T09:00:00Z' },
    );
    await sending.cancel('eml_a');
    expect(using.released).toEqual([[4, countedAt]]);
  });

  it('keeps a rescheduled send refundable until its new time', async () => {
    const { fetcher } = outreachApi();
    const using = host();
    const sending = open(fetcher, using);
    const countedAt = new Date();
    sending.record(
      { id: 'eml_a', message_id: 'm', suppressed: [], pacing: null },
      { recipients: 2, countedAt, scheduledAt: new Date(Date.now() - 1000).toISOString() },
    );
    await sending.reschedule('eml_a', new Date(Date.now() + 86_400_000).toISOString());
    // A later send for later purges what is due, which eml_a no longer is.
    sending.record(
      { id: 'eml_c', message_id: 'm2', suppressed: [], pacing: null },
      { recipients: 1, countedAt, scheduledAt: '2030-01-01T09:00:00Z' },
    );
    await sending.cancel('eml_a');
    expect(using.released).toEqual([[2, countedAt.getTime()]]);
  });

  it('refuses a reschedule to a time that is not one, before asking AI Inbx', async () => {
    const { fetcher, calls } = outreachApi();
    await expect(open(fetcher).reschedule('eml_a', 'soon')).rejects.toThrow('Not a time');
    expect(calls).toEqual([]);
  });

  it('deletes its own rule, which AI Inbx answers with 204 and no body', async () => {
    const { fetcher, calls } = outreachApi();
    await open(fetcher).deleteRule('pace_mine', false);
    expect(calls.at(-1)).toMatchObject({ init: { method: 'DELETE' } });
  });

  it('removes the Sent copy of a canceled send', async () => {
    const { fetcher } = outreachApi();
    const using = host();
    await open(fetcher, using).cancel('eml_a');
    expect(using.unfiled).toEqual(['msg_a@cold.test']);
  });

  it('releases only its own held mail', async () => {
    const { fetcher, calls } = outreachApi();
    expect(await open(fetcher).sendNow(['eml_a', 'eml_b'])).toEqual(['eml_a']);
    expect(calls.find((c) => c.url.endsWith('/pacing-queue/release'))?.body).toEqual({
      email_ids: ['eml_a'],
    });
  });

  it("refuses another mailbox's email and another space's rule", async () => {
    const { fetcher, calls } = outreachApi();
    const sending = open(fetcher);
    expect(await reasonOf(sending.cancel('eml_b'))).toBe('notThisMailbox');
    expect(await reasonOf(sending.deleteRule('pace_other', true))).toBe('notThisMailbox');
    expect(calls.some((c) => c.init?.method === 'DELETE' || c.url.endsWith('/cancel'))).toBe(false);
  });

  it('keeps per-mailbox pace for the member and whole-business rules for owners and admins', async () => {
    const { fetcher, calls } = outreachApi();
    const sending = open(fetcher);
    await sending.saveRule(
      { kind: 'limit', scope: 'from_address', amount: 20, perSeconds: 3600 },
      false,
    );
    expect(calls.find((c) => c.url.endsWith('/pacing-rules'))?.body).toMatchObject({
      kind: 'limit',
      space_id: 'spc_1',
      match: [{ field: 'from', pattern: 'me@cold.test' }],
      limit: { scope: 'from_address', amount: 20, per_seconds: 3600 },
    });
    const business = { kind: 'limit', scope: 'to_domain', amount: 2, perSeconds: 86400 } as const;
    expect(await reasonOf(sending.saveRule(business, false))).toBe('ownersAndAdminsOnly');
    await sending.saveRule(business, true);
    expect(calls.findLast((c) => c.url.endsWith('/pacing-rules'))?.body).toMatchObject({
      match: [{ field: 'from', pattern: '*' }],
    });
  });

  it("won't read attachment text of an email this mailbox wasn't on", async () => {
    const { fetcher } = outreachApi();
    const raw = await aiInbxEmailToRaw(received, hosts, fetcher);
    const sending = open(
      fetcher,
      host(async () => raw),
    );
    expect(await reasonOf(sending.attachmentText('m1', '0'))).toBe('notThisMailbox');
  });

  it('explains the plan rule cap', async () => {
    const { fetcher } = outreachApi(true);
    const rule = { kind: 'limit', scope: 'from_address', amount: 1, perSeconds: 60 } as const;
    expect(await reasonOf(open(fetcher).saveRule(rule, false))).toBe('pacingRulesFull');
  });

  it("shows the general refusal for one it doesn't know, and only refusals", async () => {
    const answering = (status: number) =>
      fakeFetch(() => json({ code: 'something_new', detail: 'raw words' }, status)).fetcher;
    expect(await reasonOf(open(answering(422)).rules())).toBe('providerRefused');
    expect(await reasonOf(open(answering(429)).rules())).toBe('rateLimited');
    expect(outreachRefusal(new TypeError('fetch failed'))).toBeNull();
    // A server error may come after the mail went: never shown as a refusal.
    const failed = await open(answering(500))
      .sendNow(['eml_a'])
      .catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(MailSendError);
    expect(outreachRefusal(failed)).toBeNull();
  });
});
