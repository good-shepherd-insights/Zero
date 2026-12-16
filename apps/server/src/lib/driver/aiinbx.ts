/**
 * MailManager for mailboxes that send and receive through AI Inbx (`providerId = 'aiinbx'`),
 * the cold email product. API: https://docs.aiinbx.com (OpenAPI: https://aiinbx.com/openapi.json).
 *
 * It is the hosted mailbox (./cloudflare.ts: local index, R2 copies, folders, drafts, labels)
 * with AI Inbx as the transport, so nothing it sends goes through Cloudflare Email Sending.
 * AI Inbx takes and gives JSON, not MIME: `aiInbxTransport` turns the built message into a
 * send request, and `aiInbxEmailToRaw` turns a received email back into MIME for `deliver()`.
 * Pacing and sending hours are AI Inbx pacing rules on the account, applied to every send.
 */
import {
  CloudflareMailManager,
  MailSendError,
  type CloudflareDriverDeps,
  type CloudflareMailboxSettings,
  type MailTransport,
} from './cloudflare';
import type {
  AttachmentText,
  HeldSend,
  ManagerConfig,
  OptOut,
  OutreachSending,
  SendingRule,
  SendingRuleInput,
} from './types';
import { parseRawMessage, toBase64 } from '../imap/message';
import type { LabelStorage } from '../mail-label-store';
import { logError, scrub } from '../log-error';
import { createMimeMessage } from 'mimetext';
import type { Address } from 'postal-mime';

export const AIINBX_API = 'https://api.aiinbx.com/api/v2';

/** The record of an AI Inbx mailbox: a hosted mailbox plus the AI Inbx key it sends with. */
export interface AiInbxMailboxSettings extends CloudflareMailboxSettings {
  /** A `sending` (or `full`) scope key of the AI Inbx workspace that owns the address. */
  apiKey: string;
  /**
   * The business the mailbox belongs to: its AI Inbx space's `external_id`. Each business has
   * its own space, so its pace rules, opt-outs and sender reputation reach its mail alone.
   */
  spaceKey: string;
}

/** The fields of an AI Inbx email (`GET /emails/{id}`) this driver reads. */
export interface AiInbxEmail {
  id: string;
  message_id: string;
  in_reply_to: string | null;
  from: { name: string | null; address: string };
  to: string[];
  cc: string[];
  reply_to: string[];
  subject: string;
  html: string | null;
  text: string | null;
  created_at: string;
  attachments: {
    filename: string;
    content_type: string;
    cid: string | null;
    download_url: string | null;
    preparation: {
      status: AttachmentText['status'];
      pages: number | null;
      /** Signed storage URL of the prepared text. */
      content_url: string | null;
    } | null;
  }[];
}

/** The fields of a send response (`POST /emails`) this driver reads. */
interface AiInbxSent {
  id: string;
  message_id: string;
  suppressed: string[];
  pacing: {
    held_by: { kind: 'ready' } | { kind: 'hours' | 'limit'; rule_id: string };
    estimated_send_at: string | null;
  } | null;
}

/** The header filed received mail carries, naming its AI Inbx email (for attachment text). */
export const EMAIL_ID_HEADER = 'X-AIInbx-Email-Id';

type Fetch = typeof fetch;

const request = async <T>(
  apiKey: string,
  path: string,
  init: RequestInit,
  fetcher: Fetch,
): Promise<T> => {
  const response = await fetcher(`${AIINBX_API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
  });
  if (response.ok) return response.json() as Promise<T>;
  // Errors are RFC 9457 problem documents carrying a stable `code`.
  const problem = (await response.json().catch(() => ({}))) as {
    code?: string;
    detail?: string;
    issues?: unknown;
  };
  throw new MailSendError(
    // Logged: problem details can name recipients.
    scrub(
      `AI Inbx ${init.method ?? 'GET'} ${path} failed (${response.status}): ${problem.detail ?? response.statusText}${problem.issues ? ` ${JSON.stringify(problem.issues)}` : ''}`,
    ),
    problem.code ?? `E_HTTP_${response.status}`,
    // Refused outright, so nothing was sent; other failures (a timeout, a conflict) may have.
    REFUSED_STATUSES.has(response.status) ? 0 : undefined,
  );
};

/** Statuses AI Inbx answers before sending anything. */
const REFUSED_STATUSES = new Set([400, 401, 402, 403, 413, 422, 429]);

const addresses = (list: Address[] | undefined) =>
  (list ?? [])
    .flatMap((entry) => entry.group ?? [entry])
    .map((entry) => entry.address!)
    .filter(Boolean);

/**
 * Sends a built message with `POST /emails`. Returns the Message-ID AI Inbx gave it, after
 * `before` (the mailbox's space) and with the response handed to `sent` (its pacing).
 */
export const aiInbxTransport = (
  apiKey: string,
  fetcher: Fetch = fetch,
  hooks: { before?: () => Promise<unknown>; sent?: (email: AiInbxSent) => void } = {},
): MailTransport => ({
  async send({ recipients, raw, scheduledAt }) {
    await hooks.before?.();
    const email = await parseRawMessage(new TextEncoder().encode(raw));
    const header = (name: string) => email.headers.find((h) => h.key === name)?.value;
    const to = addresses(email.to);
    const cc = addresses(email.cc);
    const shown = new Set([...to, ...cc].map((address) => address.toLowerCase()));
    const bcc = recipients.filter((address) => !shown.has(address.toLowerCase()));
    const references = header('references')?.match(/[^\s<>]+/g);
    const response = await request<AiInbxSent>(
      apiKey,
      '/emails',
      {
        method: 'POST',
        body: JSON.stringify({
          from: email.from?.address && {
            ...(email.from.name && { name: email.from.name }),
            address: email.from.address,
          },
          to,
          ...(cc.length && { cc }),
          ...(bcc.length && { bcc }),
          ...(email.replyTo?.length && { reply_to: addresses(email.replyTo) }),
          subject: email.subject ?? '',
          ...(email.html && { html: email.html }),
          ...(email.text && { text: email.text }),
          ...(header('in-reply-to') && { in_reply_to: header('in-reply-to') }),
          ...(references?.length && { references }),
          ...(scheduledAt && { scheduled_at: scheduledAt }),
          ...(email.attachments.length && {
            attachments: email.attachments.map((attachment) => ({
              filename: attachment.filename ?? 'attachment',
              content_type: attachment.mimeType,
              content: toBase64(attachment.content),
              ...(attachment.contentId && { cid: attachment.contentId.replace(/^<|>$/g, '') }),
            })),
          }),
        }),
      },
      fetcher,
    );
    // Only distinct addresses this send asked for, whatever the list holds.
    const asked = new Set(recipients.map((address) => address.toLowerCase()));
    const refused = new Set(
      response.suppressed
        .map((address) => address.toLowerCase())
        .filter((address) => asked.has(address)),
    ).size;
    if (refused >= asked.size)
      throw new MailSendError('Every recipient is suppressed', 'E_RECIPIENT_SUPPRESSED', 0);
    hooks.sent?.(response);
    return { messageIds: [response.message_id], ...(refused && { refused }) };
  },
});

/** Reads one email (`GET /emails/{id}`), e.g. the one an `email.received` event names. */
export const fetchAiInbxEmail = (apiKey: string, emailId: string, fetcher: Fetch = fetch) =>
  request<AiInbxEmail>(apiKey, `/emails/${encodeURIComponent(emailId)}`, {}, fetcher);

/** Rebuilds a received AI Inbx email as RFC 5322, for `deliver()`. */
export const aiInbxEmailToRaw = async (email: AiInbxEmail, fetcher: Fetch = fetch) => {
  const message = createMimeMessage();
  message.setSender({ name: email.from.name ?? undefined, addr: email.from.address });
  if (email.to.length) message.setTo(email.to);
  if (email.cc.length) message.setCc(email.cc);
  message.setSubject(email.subject);
  message.setHeader('Message-ID', `<${email.message_id}>`);
  // Set here, never copied from the sender, so it can't be forged by incoming mail.
  message.setHeader(EMAIL_ID_HEADER, email.id);
  message.setHeader('Date', new Date(email.created_at).toUTCString());
  if (email.in_reply_to) message.setHeader('In-Reply-To', `<${email.in_reply_to}>`);
  if (email.reply_to.length) message.setHeader('Reply-To', email.reply_to.join(', '));
  if (email.text) message.addMessage({ contentType: 'text/plain', data: email.text });
  if (email.html || !email.text)
    message.addMessage({ contentType: 'text/html', data: email.html ?? '' });
  for (const [index, attachment] of email.attachments.entries()) {
    // Signed storage URL: it refuses an Authorization header, so the key is not sent.
    if (!attachment.download_url) continue;
    const response = await fetcher(attachment.download_url);
    if (!response.ok) throw new Error(`Attachment ${index} download: HTTP ${response.status}`);
    message.addAttachment({
      filename: attachment.filename,
      contentType: attachment.content_type,
      data: toBase64(await response.arrayBuffer()),
      ...(attachment.cid && {
        inline: true,
        headers: { 'Content-ID': `<${attachment.cid}>` },
      }),
    });
  }
  return new TextEncoder().encode(message.asRaw());
};

const hex = (value: string) =>
  new Uint8Array(value.match(/../g)!.map((byte) => parseInt(byte, 16)));

/**
 * Checks an `AIInbx-Signature: t=<unix>,v1=<hex>[,v1=…]` header: HMAC-SHA256 of `<t>.<raw body>`
 * with the endpoint secret, any `v1` may match (secret rotation), within five minutes.
 */
export const verifyAiInbxSignature = async (
  secret: string,
  header: string | null | undefined,
  rawBody: string,
  now = Date.now(),
) => {
  const parts = (header ?? '').split(',').map((part) => part.trim().split('=', 2));
  const timestamp = parts.find(([key]) => key === 't')?.[1] ?? '';
  if (!/^\d+$/.test(timestamp) || Math.abs(now / 1000 - Number(timestamp)) > 300) return false;
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  const signed = encoder.encode(`${timestamp}.${rawBody}`);
  // crypto.subtle.verify compares in constant time.
  for (const [name, value] of parts)
    if (name === 'v1' && value && /^([0-9a-f]{2}){32}$/i.test(value))
      if (await crypto.subtle.verify('HMAC', key, hex(value), signed)) return true;
  return false;
};

type Page<T> = { data: T[]; next_cursor: string | null };

type AiInbxRule = { id: string; space_id: string | null; builtin: boolean } & (
  | {
      kind: 'hours';
      schedule: {
        timezone: string;
        windows: { days: number[]; start_minute: number; end_minute: number }[];
        jitter: { open_late_minutes: number };
      };
    }
  | {
      kind: 'limit';
      limit: {
        scope: Extract<SendingRule, { kind: 'limit' }>['scope'];
        amount: number;
        per_seconds: number;
      };
    }
);

const addressIn = (value: string) => (value.match(/<([^>]+)>/)?.[1] ?? value).trim().toLowerCase();

/**
 * Outreach sending for one AI Inbx mailbox, inside its business's space. Rules are the space's:
 * they reach every mailbox of the business, and per-mailbox limits use the `from_address` scope.
 * Whatever is read or changed is checked to be this mailbox's mail or this space's rule first.
 */
export const aiInbxSending = (
  settings: Pick<AiInbxMailboxSettings, 'apiKey' | 'spaceKey' | 'address'>,
  storage: LabelStorage,
  readRaw: (messageId: string) => Promise<Uint8Array | undefined>,
  fetcher: Fetch = fetch,
) => {
  const api = <T>(path: string, init: RequestInit = {}) =>
    request<T>(settings.apiKey, path, init, fetcher);
  const post = <T>(path: string, body: unknown, method = 'POST') =>
    api<T>(path, { method, body: JSON.stringify(body) });
  const address = addressIn(settings.address);
  const ours = (from: string) => addressIn(from) === address;

  storage.exec(`CREATE TABLE IF NOT EXISTS aiinbx_pacing (
    email_id TEXT PRIMARY KEY, kind TEXT NOT NULL, rule_id TEXT NOT NULL, estimated_send_at TEXT
  )`);

  const findSpace = () =>
    api<Page<{ id: string }>>(`/spaces?external_id=${encodeURIComponent(settings.spaceKey)}`).then(
      (page) => page.data[0]?.id,
    );
  /** The business's space, made on first use, with this address assigned to it. */
  const openSpace = async () => {
    const id =
      (await findSpace()) ??
      (
        await post<{ id: string }>('/spaces', {
          name: settings.spaceKey,
          external_id: settings.spaceKey,
        }).catch(async (error) => {
          // Another mailbox of the business made it first.
          if (error instanceof MailSendError && error.code === 'external_id_taken') {
            const found = await findSpace();
            if (found) return { id: found };
          }
          throw error;
        })
      ).id;
    const assigned = await api<Page<{ space_id: string | null }>>(
      `/addresses?address=${encodeURIComponent(address)}`,
    );
    if (assigned.data[0]?.space_id !== id) await post('/addresses', { address, space_id: id });
    return id;
  };
  let spacePromise: Promise<string> | undefined;
  const space = () =>
    (spacePromise ??= openSpace().catch((error) => {
      spacePromise = undefined;
      throw error;
    }));

  const ownEmail = async (id: string) => {
    const email = await api<{ from: { address: string }; space_id: string | null }>(
      `/emails/${encodeURIComponent(id)}`,
    );
    if (!ours(email.from.address) || email.space_id !== (await space()))
      throw new MailSendError('Not this mailbox’s email', 'not_found', 0);
  };
  const ownRule = async (id: string) => {
    const rule = await api<AiInbxRule>(`/pacing-rules/${encodeURIComponent(id)}`);
    if (rule.space_id !== (await space()) || rule.builtin)
      throw new MailSendError('Not this business’s rule', 'not_found', 0);
  };

  const toRule = (rule: AiInbxRule): SendingRule =>
    rule.kind === 'hours'
      ? {
          id: rule.id,
          kind: 'hours',
          timezone: rule.schedule.timezone,
          windows: rule.schedule.windows.map((w) => ({
            days: w.days,
            startMinute: w.start_minute,
            endMinute: w.end_minute,
          })),
          jitterMinutes: rule.schedule.jitter.open_late_minutes,
        }
      : {
          id: rule.id,
          kind: 'limit',
          scope: rule.limit.scope,
          amount: rule.limit.amount,
          perSeconds: rule.limit.per_seconds,
        };
  const fromRule = (rule: SendingRuleInput) =>
    rule.kind === 'hours'
      ? {
          schedule: {
            timezone: rule.timezone,
            windows: rule.windows.map((w) => ({
              days: w.days,
              start_minute: w.startMinute,
              end_minute: w.endMinute,
            })),
            // Drift both ways at opening and closing, so edges don't all land on the hour.
            jitter: {
              open_early_minutes: rule.jitterMinutes,
              open_late_minutes: rule.jitterMinutes,
              close_early_minutes: rule.jitterMinutes,
              close_late_minutes: rule.jitterMinutes,
            },
          },
        }
      : { limit: { scope: rule.scope, amount: rule.amount, per_seconds: rule.perSeconds } };

  const sending: OutreachSending & {
    /** Before each send: the mail must leave inside the business's space. */
    space: typeof space;
    /** After each send: keeps why it is held, which the queue does not say. */
    record(email: AiInbxSent): void;
  } = {
    space,
    record(email) {
      const held = email.pacing?.held_by;
      if (!held || held.kind === 'ready') return;
      storage.exec(
        'INSERT OR REPLACE INTO aiinbx_pacing VALUES (?, ?, ?, ?)',
        email.id,
        held.kind,
        held.rule_id,
        email.pacing!.estimated_send_at,
      );
    },

    async held() {
      const queue = await api<{
        data: {
          email_id: string;
          from: string;
          to: string[];
          subject: string;
          queued_at: string;
        }[];
        total: number;
        sampled: number;
      }>(`/pacing-queue?limit=2000&space=${await space()}`);
      const reasons = new Map(
        [...storage.exec('SELECT * FROM aiinbx_pacing')].map((row) => [String(row.email_id), row]),
      );
      // Whole queue seen: forget the reasons of mail that has gone.
      if (queue.sampled >= queue.total) {
        const still = new Set(queue.data.map((item) => item.email_id));
        for (const id of reasons.keys())
          if (!still.has(id)) storage.exec('DELETE FROM aiinbx_pacing WHERE email_id = ?', id);
      }
      return queue.data
        .filter((item) => ours(item.from))
        .map((item): HeldSend => {
          const reason = reasons.get(item.email_id);
          return {
            id: item.email_id,
            to: item.to,
            subject: item.subject,
            queuedAt: item.queued_at,
            heldBy: reason
              ? { kind: reason.kind as 'hours' | 'limit', ruleId: String(reason.rule_id) }
              : null,
            estimatedSendAt: (reason?.estimated_send_at as string | null) ?? null,
          };
        });
    },

    async sendNow(ids) {
      const held = new Set((await sending.held()).map((item) => item.id));
      const mine = ids.filter((id) => held.has(id));
      if (!mine.length) return [];
      const { data } = await post<{ data: string[] }>('/pacing-queue/release', { email_ids: mine });
      for (const id of data) storage.exec('DELETE FROM aiinbx_pacing WHERE email_id = ?', id);
      return data;
    },

    async scheduled() {
      // shortcut: first 100 only; page with next_cursor when a mailbox schedules more.
      const page = await api<
        Page<{
          id: string;
          from: { address: string };
          to: string[];
          subject: string;
          scheduled_at: string;
        }>
      >(`/emails?space=${await space()}&status=scheduled&direction=outbound&limit=100`);
      return page.data
        .filter((email) => ours(email.from.address))
        .map((email) => ({
          id: email.id,
          to: email.to,
          subject: email.subject,
          scheduledAt: email.scheduled_at,
        }));
    },

    async reschedule(id, at) {
      await ownEmail(id);
      await post(`/emails/${encodeURIComponent(id)}`, { scheduled_at: at }, 'PATCH');
    },

    async cancel(id) {
      await ownEmail(id);
      await post(`/emails/${encodeURIComponent(id)}/cancel`, {});
    },

    async rules() {
      const page = await api<Page<AiInbxRule>>(`/pacing-rules?limit=100&space=${await space()}`);
      return page.data.filter((rule) => !rule.builtin).map(toRule);
    },

    async saveRule(rule) {
      const body = { ...fromRule(rule), match: [{ field: 'from', pattern: '*' }] };
      if (rule.id) {
        await ownRule(rule.id);
        await post(`/pacing-rules/${encodeURIComponent(rule.id)}`, body, 'PATCH');
      } else
        await post('/pacing-rules', {
          ...body,
          kind: rule.kind,
          name:
            rule.kind === 'hours'
              ? 'Sending hours'
              : `${rule.amount} per ${rule.perSeconds}s by ${rule.scope}`,
          space_id: await space(),
        });
    },

    async deleteRule(id) {
      await ownRule(id);
      await api(`/pacing-rules/${encodeURIComponent(id)}`, { method: 'DELETE' });
    },

    async optOuts() {
      // shortcut: first 100 only; page with next_cursor for a longer list.
      const page = await api<
        Page<{ address: string; reason: OptOut['reason']; created_at: string }>
      >(`/suppressions?limit=100&space=${await space()}`);
      return page.data.map((entry) => ({
        address: entry.address,
        reason: entry.reason,
        createdAt: entry.created_at,
      }));
    },

    async attachmentText(messageId, attachmentId) {
      const raw = await readRaw(messageId);
      if (!raw) return null;
      const parsed = await parseRawMessage(raw);
      const emailId = parsed.headers.find((h) => h.key === EMAIL_ID_HEADER.toLowerCase())?.value;
      const attachment = parsed.attachments[Number(attachmentId)];
      // Mail filed before the header existed, or not from AI Inbx, has no prepared text.
      if (!emailId || !attachment) return null;
      // The stored message is this mailbox's, so the email it names is too.
      const email = await fetchAiInbxEmail(settings.apiKey, emailId.trim(), fetcher);
      const sameName = parsed.attachments
        .slice(0, Number(attachmentId))
        .filter((a) => a.filename === attachment.filename).length;
      const prepared = email.attachments.filter((a) => a.filename === attachment.filename)[sameName]
        ?.preparation;
      if (!prepared) return null;
      let text: string | null = null;
      if (prepared.content_url) {
        // Signed storage URL: it refuses an Authorization header, so the key is not sent.
        const response = await fetcher(prepared.content_url);
        if (response.ok) text = await response.text();
        else
          logError('AI Inbx attachment text', new Error(`HTTP ${response.status}`), undefined, {
            level: 'warn',
          });
      }
      return { status: prepared.status, pages: prepared.pages, text };
    },
  };
  return sending;
};

export class AiInbxMailManager extends CloudflareMailManager {
  sending: ReturnType<typeof aiInbxSending>;

  constructor(config: ManagerConfig<AiInbxMailboxSettings>, deps?: Partial<CloudflareDriverDeps>) {
    if (!config.settings) throw new Error('AI Inbx mailbox settings are required');
    if (!config.storage) throw new Error('AI Inbx mailbox driver requires mailbox storage');
    const settings = config.settings;
    // `this` isn't usable before super(): the transport reaches `sending` through this holder.
    const holder: { sending?: ReturnType<typeof aiInbxSending> } = {};
    super(config, {
      transport: aiInbxTransport(settings.apiKey, fetch, {
        // A send outside the space would miss the business's rules: try, but never block mail on it.
        before: () =>
          holder
            .sending!.space()
            .catch((error) => logError('AI Inbx space', error, undefined, { level: 'warn' })),
        sent: (email) => holder.sending!.record(email),
      }),
      ...deps,
    });
    this.sending = holder.sending = aiInbxSending(settings, config.storage, async (messageId) => {
      const message = this.store.message(messageId);
      return message ? (await this.rawMessages([message])).get(message.key) : undefined;
    });
  }

  getScope() {
    return 'aiinbx';
  }
}
