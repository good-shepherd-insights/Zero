import {
  AiInbxMailManager,
  aiInbxEmailToRaw,
  aiInbxSending,
  aiInbxTransport,
  type AiInbxEmail,
} from './aiinbx';
import { MailSendError, outreachRefusal, type SentNow } from './types';
import { aiInbxMailbox, fakeFetch, json } from '../testing/aiinbx';
import { sqliteStorage } from '../testing/sqlite-storage';
import { parseRawMessage } from '../imap/message';
import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';

const storage = () => {
  const db = new DatabaseSync(':memory:');
  return sqliteStorage(() => db);
};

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

it('passes on the unsubscribe headers, never its own link, and names a copy the same on every try', async () => {
  const { fetcher, calls } = fakeFetch(() => json({ message_id: 'm@cold.test', suppressed: [] }));
  const copy = { from: 'me@cold.test', recipients: ['lead@prospect.test'], raw: RAW };
  const headers = {
    'List-Unsubscribe': `<https://api.test/api/public/unsubscribe/${'t'.repeat(200)}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  };
  const lines = Object.entries(headers).map(([name, value]) => `${name}: ${value}\r\n`);
  await aiInbxTransport('key', fetcher).send({
    ...copy,
    raw: lines.join('') + RAW,
    idempotencyKey: 'email:lead',
  });
  // The list an opt-out on our page goes on.
  expect(calls[0]!.body).toMatchObject({ headers, suppression_key: 'marketing' });
  expect(calls[0]!.body).not.toHaveProperty('unsubscribe');
  expect(calls[0]!.init!.headers).toMatchObject({
    Authorization: 'Bearer key',
    'Idempotency-Key': 'email:lead',
  });
  await aiInbxTransport('key', fetcher).send(copy);
  expect(calls[1]!.body).not.toHaveProperty('headers');
  // An invite, for example: it goes to someone who opted out of marketing email too.
  expect(calls[1]!.body).not.toHaveProperty('suppression_key');
  expect(calls[1]!.init!.headers).not.toHaveProperty('Idempotency-Key');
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
    const { fetcher, calls } = fakeFetch(() =>
      json({ id: 'eml_1', message_id: 'aiinbx-1@cold.test', suppressed: [] }),
    );
    const driver = aiInbxMailbox({ transport: aiInbxTransport('key', fetcher) });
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

const hoursOff = {
  id: 'pace_hours',
  space_id: 'spc_1',
  builtin: false,
  enabled: false,
  match: [{ field: 'from', pattern: '*' }],
  kind: 'hours',
  schedule: {
    timezone: 'UTC',
    windows: [{ days: [0], start_minute: 540, end_minute: 1020 }],
    jitter: { open_late_minutes: 0 },
  },
};
const limitOf = (id: string, enabled: boolean) => ({
  ...hoursOff,
  id,
  enabled,
  match: [{ field: 'from', pattern: 'me@cold.test' }],
  kind: 'limit',
  limit: { scope: 'from_address', amount: 20, per_seconds: 3600 },
});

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
    if (path === '/pacing-rules/pace_hours')
      return atCap && method === 'PATCH'
        ? json({ code: 'allowance_reached', detail: 'no rules left' }, 402)
        : json(hoursOff, 200);
    if (path.startsWith('/pacing-rules?'))
      return json({ data: [hoursOff, limitOf('pace_on', true), limitOf('pace_off', false)] }, 200);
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

  /** AI Inbx refusing to cancel `eml_a`, whose status is `status` when asked for it after. */
  const uncancelable = async (status: string | null) => {
    const { fetcher: inbox } = outreachApi();
    let refusals = 0;
    const fetcher = (async (url: string, init?: RequestInit) => {
      if (url.endsWith('/emails/eml_a/cancel')) {
        refusals += 1;
        return json({ code: 'not_scheduled', detail: 'not scheduled' }, 409);
      }
      if (!refusals || !url.endsWith('/emails/eml_a')) return inbox(url, init);
      return status === null
        ? json({}, 500)
        : json({
            message_id: 'msg_a@cold.test',
            from: { address: 'me@cold.test' },
            space_id: 'spc_1',
            status,
          });
    }) as typeof fetch;
    const using = host();
    const sending = open(fetcher, using);
    sending.record(
      { id: 'eml_a', message_id: 'm', suppressed: [], pacing: null },
      { recipients: 3, countedAt: new Date(5), scheduledAt: '2030-01-01T09:00:00Z' },
    );
    return { sending, using };
  };

  it.each([
    ['held', 'queued', undefined],
    ['sent', 'sent', 'heldEmailNotFound'],
    ['bounced', 'bounced', 'heldEmailNotFound'],
    ['unreadable', null, undefined],
    ['differently named', 'on_hold', undefined],
  ])('leaves a %s email it could not cancel as it was', async (_, status, reason) => {
    const { sending, using } = await uncancelable(status);
    const failed = await sending.cancel('eml_a').catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(MailSendError);
    expect(outreachRefusal(failed)?.refused).toBe(reason);
    // Its status could not be read: that is what failed, not the cancel.
    expect(failed).toMatchObject({
      code: status === null ? 'E_HTTP_500' : 'not_scheduled',
    });
    expect(using).toMatchObject({ released: [], unfiled: [] });
  });

  it('tidies up once after a cancel whose answer was lost, however many presses race', async () => {
    const { sending, using } = await uncancelable('canceled');
    await Promise.all([sending.cancel('eml_a'), sending.cancel('eml_a')]);
    expect(using.released).toEqual([[3, 5]]);
    // The mailbox finds nothing left to remove the second time.
    expect(new Set(using.unfiled)).toEqual(new Set(['msg_a@cold.test']));
  });

  it('removes the Sent copy of a canceled send', async () => {
    const { fetcher } = outreachApi();
    const using = host();
    await open(fetcher, using).cancel('eml_a');
    expect(using.unfiled).toEqual(['msg_a@cold.test']);
  });

  it('releases only its own held mail', async () => {
    const { fetcher, calls } = outreachApi();
    expect(await open(fetcher).sendNow(['eml_a', 'eml_b'])).toEqual([
      { id: 'eml_a', is: 'sent' },
      { id: 'eml_b', is: 'notSent', reason: 'heldEmailNotFound' },
    ]);
    expect(calls.find((c) => c.url.endsWith('/pacing-queue/release'))?.body).toEqual({
      email_ids: ['eml_a'],
    });
  });

  it.each<[string, boolean, SentNow]>([
    ['is gone', false, { id: 'eml_b', is: 'notSent', reason: 'heldEmailNotFound' }],
    [
      "may still wait, when the list can't be read again",
      true,
      { id: 'eml_b', is: 'waiting', at: null },
    ],
  ])('says which held mail went, which still waits and which %s', async (_, unread, second) => {
    const queue = ['eml_a', 'eml_b', 'eml_c'];
    const { fetcher, calls } = fakeFetch((url) => {
      if (url.includes('/pacing-queue?'))
        return unread && queue.length === 1
          ? json({}, 500)
          : json({
              data: queue.map((id) => ({
                email_id: id,
                from: 'me@cold.test',
                to: ['x@p.test'],
                subject: id,
                queued_at: 't',
              })),
              total: queue.length,
              sampled: queue.length,
            });
      if (!url.endsWith('/pacing-queue/release'))
        return json({ data: [{ space_id: 'spc_1', id: 'spc_1' }] });
      queue.splice(0, 2);
      return json({ data: ['eml_a'] });
    });
    const sending = open(fetcher);
    expect(await sending.sendNow(['eml_z'])).toEqual([
      { id: 'eml_z', is: 'notSent', reason: 'heldEmailNotFound' },
    ]);
    expect(calls.some(({ url }) => url.endsWith('/release'))).toBe(false);
    expect(await sending.sendNow(['eml_a', 'eml_b', 'eml_c'])).toEqual([
      { id: 'eml_a', is: 'sent' },
      second,
      { id: 'eml_c', is: 'waiting', at: null },
    ]);
    expect(calls.filter(({ url }) => url.includes('/pacing-queue?'))).toHaveLength(3);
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

  it('refuses a member who widens their own limit to the whole business', async () => {
    const { fetcher, calls } = outreachApi();
    const wider = { id: 'pace_mine', kind: 'limit', amount: 2, perSeconds: 86400 } as const;
    for (const scope of ['rule', 'from_domain', 'to_address', 'to_domain'] as const)
      expect(await reasonOf(open(fetcher).saveRule({ ...wider, scope }, false))).toBe(
        'ownersAndAdminsOnly',
      );
    expect(calls.some((c) => c.init?.method === 'PATCH')).toBe(false);
  });

  it('switches hours alone, for owners and admins, and reads which rules are on', async () => {
    const { fetcher, calls } = outreachApi();
    const sending = open(fetcher);
    expect(await reasonOf(sending.switchHours('pace_hours', true, false))).toBe(
      'ownersAndAdminsOnly',
    );
    expect(await reasonOf(sending.switchHours('pace_mine', false, true))).toBe('notThisMailbox');
    expect(calls.some((c) => c.init?.method === 'PATCH')).toBe(false);
    await sending.switchHours('pace_hours', true, true);
    const patch = calls.findLast((c) => c.init?.method === 'PATCH');
    expect(patch?.url).toMatch(/\/pacing-rules\/pace_hours$/);
    expect(patch?.body).toEqual({ enabled: true });
    expect(await sending.rules()).toMatchObject([
      { id: 'pace_hours', enabled: false },
      { id: 'pace_on' },
    ]);
    expect(
      await reasonOf(open(outreachApi(true).fetcher).switchHours('pace_hours', true, true)),
    ).toBe('pacingRulesFull');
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
    const paused = fakeFetch(() => json({ code: 'sending_paused', detail: 'raw words' }, 403));
    expect(await reasonOf(open(paused.fetcher).rules())).toBe('sendingPaused');
    const words = await open(answering(422))
      .rules()
      .catch((error: MailSendError) => error);
    expect((words as MailSendError).message).toContain('raw words');
    expect((words as MailSendError).refusal).toEqual({ notSent: 'providerRefused' });
    expect(outreachRefusal(new TypeError('fetch failed'))).toBeNull();
    // A server error may come after the mail went: never shown as a refusal.
    const failed = await open(answering(500))
      .sendNow(['eml_a'])
      .catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(MailSendError);
    expect(outreachRefusal(failed)).toBeNull();
  });
});
