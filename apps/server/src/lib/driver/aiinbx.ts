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
  MailSendError,
  NOT_SENT,
  TRY_AGAIN,
  type MailTransport,
  type AttachmentText,
  type HeldSend,
  type SentNow,
  type ManagerConfig,
  type OptOut,
  type OutreachSending,
  type SendingRule,
  type SendingRuleInput,
  type SendRefusal,
} from './types';
import {
  CloudflareMailManager,
  type CloudflareDriverDeps,
  type HostedMailboxSettings,
} from './cloudflare';
import { parseRawMessage, toBase64 } from '../imap/message';
import type { LabelStorage } from '../mail-label-store';
import { logError, scrub } from '../log-error';
import { createMimeMessage } from 'mimetext';
import type { Address } from 'postal-mime';
import { notStarted } from './send-fate';

const AIINBX_API = 'https://api.aiinbx.com/api/v2';

/** The record of an AI Inbx mailbox: a hosted mailbox plus the AI Inbx key it sends with. */
interface AiInbxMailboxSettings extends HostedMailboxSettings {
  /** A `sending` (or `full`) scope key of the AI Inbx workspace that owns the address. */
  apiKey: string;
  /** Held mail read per queue snapshot (AI Inbx allows 1–2000), items per list page (1–100). */
  limits: {
    queueSample: number;
    pageSize: number;
    maxItems: number;
    /** Days a held send's saved reason is kept; past them it is assumed gone. */
    heldDays: number;
  };
  /**
   * The business the mailbox belongs to: its AI Inbx space's `external_id`. Each business has
   * its own space, so its pace rules, opt-outs and sender reputation reach its mail alone.
   * Null for a mailbox of no business: it gets no space and no outreach settings.
   */
  spaceKey: string | null;
  /** The account was linked into the business's space, so its address is never assigned one. */
  linked?: boolean;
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

/** What a send counted against the pool, for a refund if it is canceled before it goes. */
type ScheduledCount = { recipients: number; countedAt: Date; scheduledAt: string };

/** The header filed received mail carries, naming its AI Inbx email (for attachment text). */
const EMAIL_ID_HEADER = 'X-AIInbx-Email-Id';

type Fetch = typeof fetch;

/** Calls AI Inbx and returns the successful response; a failure throws its problem. */
const respond = async (
  apiKey: string,
  path: string,
  init: RequestInit,
  fetcher: Fetch,
): Promise<Response> => {
  const response = await fetcher(`${AIINBX_API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      ...init.headers,
    },
  });
  if (response.ok) return response;
  // Errors are RFC 9457 problem documents carrying a stable `code`.
  const problem = (await response.json().catch(() => ({}))) as {
    code?: string;
    detail?: string;
    issues?: unknown;
  };
  const error = new MailSendError(
    // Logged: problem details can name recipients.
    scrub(
      `AI Inbx ${init.method ?? 'GET'} ${path} failed (${response.status}): ${problem.detail ?? response.statusText}${problem.issues ? ` ${JSON.stringify(problem.issues)}` : ''}`,
    ),
    problem.code ?? `E_HTTP_${response.status}`,
    // Refused outright, so nothing was sent; other failures (a timeout, a conflict) may have.
    response.status === 429
      ? TRY_AGAIN
      : REFUSED_STATUSES.has(response.status)
        ? NOT_SENT
        : undefined,
    [],
    problem.code === 'sending_paused' ? { reason: 'sendingPaused' } : {},
  );
  error.status = response.status;
  throw error;
};

/** A call to AI Inbx's API whose success carries a JSON body; a failure throws its problem. */
export const aiInbxApi = async <T>(
  apiKey: string,
  path: string,
  init: RequestInit = {},
  fetcher: Fetch = fetch,
) => (await respond(apiKey, path, init, fetcher)).json() as Promise<T>;

/** A refusal of an outreach call, with the reason the app explains it by. */
const refused = (message: string, code: string, reason: SendRefusal['notSent']) =>
  new MailSendError(message, code, NOT_SENT, [], { reason });

/** Statuses of an email that is on its way or was given up; no other is known to be over. */
const GONE_STATUSES = new Set(['sent', 'delivered', 'bounced', 'complained', 'failed']);

/** Statuses AI Inbx answers before sending anything. */
const REFUSED_STATUSES = new Set([400, 401, 402, 403, 413, 422]);

/** Headers of ours it writes on the email as they are; those of a conversation are its own fields. */
const PASSED_HEADERS = ['List-Unsubscribe', 'List-Unsubscribe-Post'];
/**
 * The AI Inbx list marketing copies are checked against, again when a scheduled one leaves. Mail
 * the app itself writes names no list, so an opt-out on this one doesn't stop it.
 */
const MARKETING_LIST = 'marketing';

const addresses = (list: Address[] | undefined) =>
  (list ?? [])
    .flatMap((entry) => entry.group ?? [entry])
    .map((entry) => entry.address!)
    .filter(Boolean);

/**
 * Sends a built message with `POST /emails`. Returns the Message-IDs AI Inbx gave it, after
 * `before` (the mailbox's space) and with the response handed to `sent` (its pacing).
 */
export const aiInbxTransport = (
  apiKey: string,
  fetcher: Fetch = fetch,
  hooks: {
    before?: () => Promise<unknown>;
    sent?: (email: AiInbxSent, scheduled: ScheduledCount | null) => void;
  } = {},
): MailTransport => ({
  async send({ recipients, raw, scheduledAt, countedAt, idempotencyKey }) {
    await hooks.before?.();
    const email = await parseRawMessage(new TextEncoder().encode(raw));
    const header = (name: string) => email.headers.find((h) => h.key === name)?.value;
    const to = addresses(email.to);
    const cc = addresses(email.cc);
    const shown = new Set([...to, ...cc].map((address) => address.toLowerCase()));
    const bcc = recipients.filter((address) => !shown.has(address.toLowerCase()));
    const passed = PASSED_HEADERS.flatMap((name) => {
      const value = header(name.toLowerCase());
      return value ? [[name, value]] : [];
    });
    const references = header('references')?.match(/[^\s<>]+/g);
    const message = {
      from: email.from?.address && {
        ...(email.from.name && { name: email.from.name }),
        address: email.from.address,
      },
      ...(email.replyTo?.length && { reply_to: addresses(email.replyTo) }),
      subject: email.subject ?? '',
      ...(email.html && { html: email.html }),
      ...(email.text && { text: email.text }),
      ...(header('in-reply-to') && { in_reply_to: header('in-reply-to') }),
      ...(references?.length && { references }),
      // Only a marketing copy has them.
      ...(passed.length && {
        headers: Object.fromEntries(passed),
        suppression_key: MARKETING_LIST,
      }),
      ...(scheduledAt && { scheduled_at: scheduledAt }),
      ...(email.attachments.length && {
        attachments: email.attachments.map((attachment) => ({
          filename: attachment.filename ?? 'attachment',
          content_type: attachment.mimeType,
          content: toBase64(attachment.content),
          ...(attachment.contentId && { cid: attachment.contentId.replace(/^<|>$/g, '') }),
        })),
      }),
    };
    const response = await aiInbxApi<AiInbxSent>(
      apiKey,
      '/emails',
      {
        method: 'POST',
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {},
        body: JSON.stringify({
          ...message,
          to,
          ...(cc.length && { cc }),
          ...(bcc.length && { bcc }),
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
      throw new MailSendError('Every recipient is suppressed', 'E_RECIPIENT_SUPPRESSED', NOT_SENT);
    hooks.sent?.(
      response,
      scheduledAt && countedAt
        ? { recipients: recipients.length - refused, countedAt, scheduledAt }
        : null,
    );
    return { messageIds: [response.message_id], ...(refused && { refused }) };
  },
});

/** The page where a person signs in to the Gmail or Outlook account they are linking; one use. */
export const aiInbxLinkUrl = async (
  apiKey: string,
  link: {
    provider: string;
    app_id: string;
    space_id: string;
    return_to: string;
    metadata: Record<string, string>;
    backfill_days: number;
    /** Set to sign the same account in again. */
    mailbox_id?: string;
  },
) =>
  (
    await aiInbxApi<{ url: string }>(
      apiKey,
      '/mailboxes/connect',
      { method: 'POST', body: JSON.stringify(link) },
      fetch,
    )
  ).url;

/** Everything on one of AI Inbx's lists, page by page. */
export async function* aiInbxPages<T>(
  apiKey: string,
  path: string,
  filter: Record<string, string> = {},
) {
  let cursor: string | null = null;
  do {
    const query = new URLSearchParams({ ...filter, limit: '100', ...(cursor && { cursor }) });
    const page: Page<T> = await aiInbxApi(apiKey, `${path}?${query}`);
    yield* page.data;
    cursor = page.next_cursor;
  } while (cursor);
}

/** Every Gmail and Outlook account linked in the AI Inbx workspace. */
export const aiInbxMailboxes = (apiKey: string) =>
  aiInbxPages<{ id: string; address: string; metadata: Record<string, string> }>(
    apiKey,
    '/mailboxes',
  );

/**
 * The opt-outs AI Inbx keeps: `organizationId`'s, or everyone's, each with the business whose space
 * it is in and null for the list every space shares. Reads only, so it makes no space.
 */
export const aiInbxOptOuts = async (apiKey: string, organizationId?: string) => {
  const businesses = new Map<string, string | null>();
  for await (const space of aiInbxPages<{ id: string; external_id: string | null }>(
    apiKey,
    '/spaces',
    organizationId ? { external_id: organizationId } : {},
  ))
    businesses.set(space.id, space.external_id);
  const [space] = businesses.keys();
  if (organizationId && !space) return [];
  const optOuts: (OptOut & { organizationId: string | null })[] = [];
  for await (const entry of aiInbxPages<{
    address: string;
    reason: OptOut['reason'];
    space_id: string | null;
    created_at: string;
  }>(apiKey, '/suppressions', organizationId ? { space: space! } : {}))
    optOuts.push({
      address: entry.address,
      reason: entry.reason,
      createdAt: entry.created_at,
      organizationId: (entry.space_id && businesses.get(entry.space_id)) || null,
    });
  return optOuts;
};

/** Entries AI Inbx takes in one call. */
const OPT_OUT_BATCH = 1000;

/**
 * Puts addresses on `organizationId`'s list for marketing copies, so one already scheduled doesn't
 * leave. Again changes nothing. A business without a space has no mail there, and none is made.
 */
export const addAiInbxOptOuts = async (
  apiKey: string,
  organizationId: string,
  addresses: string[],
) => {
  const space = await findSpace(apiKey, organizationId);
  if (!space) return;
  for (let i = 0; i < addresses.length; i += OPT_OUT_BATCH)
    await aiInbxApi(apiKey, '/suppressions', {
      method: 'POST',
      body: JSON.stringify({
        addresses: addresses.slice(i, i + OPT_OUT_BATCH),
        key: MARKETING_LIST,
        // `optional` would stop only mail with AI Inbx's own unsubscribe link.
        scope: 'all',
        space_id: space,
      }),
    });
};

/** The name on a linked account. */
export const aiInbxAccountName = async (apiKey: string, linkedId: string) =>
  (
    await aiInbxApi<{ name: string | null }>(
      apiKey,
      `/mailboxes/${encodeURIComponent(linkedId)}`,
      {},
      fetch,
    )
  ).name;

/** Ends a link: AI Inbx stops reading the account and drops its credentials. Idempotent. */
export const aiInbxUnlink = (apiKey: string, linkedId: string) =>
  respond(apiKey, `/mailboxes/${encodeURIComponent(linkedId)}`, { method: 'DELETE' }, fetch).catch(
    (error: unknown) => {
      if (!(error instanceof MailSendError && error.status === 404)) throw error;
    },
  );

/** Reads one email (`GET /emails/{id}`), e.g. the one an `email.received` event names. */
export const fetchAiInbxEmail = (apiKey: string, emailId: string, fetcher: Fetch = fetch) =>
  aiInbxApi<AiInbxEmail>(apiKey, `/emails/${encodeURIComponent(emailId)}`, {}, fetcher);

/**
 * Rebuilds a received AI Inbx email as RFC 5322, for `deliver()`. `hosts`: where attachment
 * links may point, each an exact host or a `.suffix`; any other link is refused, since the
 * fetch runs inside our worker.
 */
export const aiInbxEmailToRaw = async (
  email: AiInbxEmail,
  hosts: string[],
  fetcher: Fetch = fetch,
) => {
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
    const url = URL.canParse(attachment.download_url) ? new URL(attachment.download_url) : null;
    const host = url?.hostname ?? '';
    const refused = !url
      ? 'malformed'
      : url.protocol !== 'https:'
        ? 'not-https'
        : !hosts.some((h) => (h.startsWith('.') ? host.endsWith(h) : host === h))
          ? 'host-not-allowed'
          : null;
    if (refused || !url) {
      // A refused host is the one to add to AIINBX_ATTACHMENT_HOSTS; AI Inbx retries.
      logError('aiinbx attachment link refused', `${refused} host=${host}`, undefined, {
        level: 'warn',
      });
      throw new Error(`Attachment ${index} download: link not allowed`);
    }
    // 'manual' (our compatibility date predates 'error'): a redirect is not ok, so it is refused.
    const response = await fetcher(url.href, { redirect: 'manual' });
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

type Page<T> = { data: T[]; next_cursor: string | null };

type AiInbxRule = {
  id: string;
  space_id: string | null;
  builtin: boolean;
  enabled: boolean;
  match: { field: string; pattern: string }[];
} & (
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

const findSpace = async (apiKey: string, key: string, fetcher: Fetch = fetch) =>
  (
    await aiInbxApi<Page<{ id: string }>>(
      apiKey,
      `/spaces?external_id=${encodeURIComponent(key)}`,
      {},
      fetcher,
    )
  ).data[0]?.id;

/**
 * The id of `key`'s space, made on first use. AI Inbx keeps `external_id` unique in the workspace
 * (409 `external_id_taken`, docs.aiinbx.com/guides/spaces), so two mailboxes opening it at once
 * make one space.
 */
export const aiInbxSpace = async (apiKey: string, key: string, fetcher: Fetch = fetch) => {
  const found = await findSpace(apiKey, key, fetcher);
  if (found) return found;
  const body = JSON.stringify({ name: key, external_id: key });
  try {
    return (await aiInbxApi<{ id: string }>(apiKey, '/spaces', { method: 'POST', body }, fetcher))
      .id;
  } catch (error) {
    // Another mailbox of the business made it first.
    const made =
      error instanceof MailSendError &&
      error.code === 'external_id_taken' &&
      (await findSpace(apiKey, key, fetcher));
    if (made) return made;
    throw error;
  }
};

const addressIn = (value: string) => (value.match(/<([^>]+)>/)?.[1] ?? value).trim().toLowerCase();

/**
 * Outreach sending for one AI Inbx mailbox, inside its business's space. Rules are the space's:
 * they reach every mailbox of the business, and per-mailbox limits use the `from_address` scope.
 * Whatever is read or changed is checked to be this mailbox's mail or this space's rule first.
 */
export const aiInbxSending = (
  settings: Pick<AiInbxMailboxSettings, 'apiKey' | 'spaceKey' | 'address' | 'limits' | 'linked'>,
  storage: LabelStorage,
  host: {
    readRaw: (messageId: string) => Promise<Uint8Array | undefined>;
    /** Gives back sends counted `at` that will never go (the mailbox's send pool). */
    release: (recipients: number, at: Date) => Promise<void>;
    /** Removes the Sent copy of a send that will never go, by its Message-ID. */
    unfile: (messageId: string) => Promise<void>;
  },
  fetcher: Fetch = fetch,
) => {
  const call = (path: string, init: RequestInit = {}) =>
    respond(settings.apiKey, path, init, fetcher);
  const api = <T>(path: string, init: RequestInit = {}) =>
    aiInbxApi<T>(settings.apiKey, path, init, fetcher);
  const post = <T>(path: string, body: unknown, method = 'POST') =>
    api<T>(path, { method, body: JSON.stringify(body) });
  const address = addressIn(settings.address);
  const ours = (from: string) => addressIn(from) === address;

  storage.exec(`CREATE TABLE IF NOT EXISTS aiinbx_held (
    email_id TEXT PRIMARY KEY, kind TEXT NOT NULL, rule_id TEXT NOT NULL,
    estimated_send_at TEXT, recorded_at INTEGER NOT NULL
  )`);
  // What each send for later counted against the pool, refunded if it is canceled.
  storage.exec(`CREATE TABLE IF NOT EXISTS aiinbx_scheduled (
    email_id TEXT PRIMARY KEY, recipients INTEGER NOT NULL, counted_at INTEGER NOT NULL,
    scheduled_at INTEGER NOT NULL
  )`);
  // Tables from before scheduled_at: their rows keep the old purge, counted_at + heldDays.
  if (
    ![...storage.exec('PRAGMA table_info(aiinbx_scheduled)')].some(
      (column) => column.name === 'scheduled_at',
    )
  ) {
    storage.exec('ALTER TABLE aiinbx_scheduled ADD COLUMN scheduled_at INTEGER NOT NULL DEFAULT 0');
    storage.exec(
      'UPDATE aiinbx_scheduled SET scheduled_at = counted_at + ?',
      settings.limits.heldDays * 86_400_000,
    );
  }
  /** Every list page by page, up to `maxItems`. */
  const all = async <T>(path: string) => {
    const items: T[] = [];
    let cursor: string | null = null;
    do {
      const page: Page<T> = await api<Page<T>>(
        `${path}&limit=${settings.limits.pageSize}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      );
      items.push(...page.data);
      cursor = page.next_cursor;
    } while (cursor && items.length < settings.limits.maxItems);
    return items.slice(0, settings.limits.maxItems);
  };
  const inSpace = async () => `space=${encodeURIComponent(await space())}`;

  /** The business's space, with this address assigned to it. */
  const openSpace = async () => {
    const key = settings.spaceKey;
    if (!key)
      throw refused('Not this mailbox: it belongs to no business', 'not_found', 'notThisMailbox');
    const id = await aiInbxSpace(settings.apiKey, key, fetcher);
    if (settings.linked) return id;
    const assigned = await api<Page<{ space_id: string | null }>>(
      `/addresses?address=${encodeURIComponent(address)}`,
    );
    const current = assigned.data[0]?.space_id ?? null;
    // Assign once; an address already in another space is never moved.
    if (current === null) await post('/addresses', { address, space_id: id });
    else if (current !== id)
      throw refused(
        'Not this mailbox: its address is in another space',
        'not_found',
        'notThisMailbox',
      );
    return id;
  };
  let spacePromise: Promise<string> | undefined;
  const space = () =>
    (spacePromise ??= openSpace().catch((error) => {
      spacePromise = undefined;
      throw error;
    }));

  const ownEmail = async (id: string) => {
    const email = await api<{
      message_id: string;
      from: { address: string };
      space_id: string | null;
      status: string;
    }>(`/emails/${encodeURIComponent(id)}`);
    if (!ours(email.from.address) || email.space_id !== (await space()))
      throw refused('Not this mailbox’s email', 'not_found', 'notThisMailbox');
    return email;
  };
  /** Rules of the business's space: its whole mail (`*`), or one mailbox's (its address). */
  const reach = (rule: AiInbxRule) => {
    const [only] = rule.match;
    if (rule.match.length !== 1 || only!.field !== 'from') return null;
    if (only!.pattern === '*') return 'business';
    return addressIn(only!.pattern) === address ? 'mailbox' : null;
  };
  /** Per-mailbox pace is the only rule a member keeps for themself; the rest are the business's. */
  const reachOf = (rule: SendingRuleInput) =>
    rule.kind === 'limit' && rule.scope === 'from_address' ? 'mailbox' : 'business';
  const mayChange = (reachOfRule: 'business' | 'mailbox', managesBusiness: boolean) => {
    if (reachOfRule === 'business' && !managesBusiness)
      throw refused(
        'Only owners and admins change sending for the whole business',
        'forbidden',
        'ownersAndAdminsOnly',
      );
  };
  const ownRule = async (id: string, managesBusiness: boolean) => {
    const rule = await api<AiInbxRule>(`/pacing-rules/${encodeURIComponent(id)}`);
    const reached = reach(rule);
    if (rule.space_id !== (await space()) || rule.builtin || !reached)
      throw refused('Not this business’s rule', 'not_found', 'notThisMailbox');
    mayChange(reached, managesBusiness);
    return rule;
  };
  /** At the plan's rule cap AI Inbx answers 402 `allowance_reached`. */
  const atCap = (error: unknown): never => {
    if (error instanceof MailSendError && error.code === 'allowance_reached')
      throw refused(error.message, error.code, 'pacingRulesFull');
    throw error;
  };

  const toRule = (rule: AiInbxRule, reached: 'business' | 'mailbox'): SendingRule =>
    rule.kind === 'hours'
      ? {
          id: rule.id,
          kind: 'hours',
          reach: 'business',
          enabled: rule.enabled,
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
          reach: reached,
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
    /** After each send: keeps why it is held (the queue does not say) and what a send for later counted. */
    record(email: AiInbxSent, scheduled?: ScheduledCount | null): void;
  } = {
    space,
    record(email, scheduled) {
      if (scheduled && scheduled.recipients > 0) {
        // Gone by now, so no longer cancelable.
        storage.exec('DELETE FROM aiinbx_scheduled WHERE scheduled_at < ?', Date.now());
        storage.exec(
          'INSERT OR REPLACE INTO aiinbx_scheduled VALUES (?, ?, ?, ?)',
          email.id,
          scheduled.recipients,
          scheduled.countedAt.getTime(),
          Date.parse(scheduled.scheduledAt),
        );
      }
      const pacing = email.pacing;
      const held = pacing?.held_by;
      if (!pacing || !held || held.kind === 'ready') return;
      const now = Date.now();
      storage.exec(
        'DELETE FROM aiinbx_held WHERE recorded_at < ?',
        now - settings.limits.heldDays * 86_400_000,
      );
      storage.exec(
        'INSERT OR REPLACE INTO aiinbx_held VALUES (?, ?, ?, ?, ?)',
        email.id,
        held.kind,
        held.rule_id,
        pacing.estimated_send_at,
        now,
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
      }>(`/pacing-queue?limit=${settings.limits.queueSample}&${await inSpace()}`);
      const reasons = new Map(
        [...storage.exec('SELECT * FROM aiinbx_held')].map((row) => [String(row.email_id), row]),
      );
      // Whole queue seen: forget the reasons of mail that has gone.
      if (queue.sampled >= queue.total) {
        const still = new Set(queue.data.map((item) => item.email_id));
        for (const id of reasons.keys())
          if (!still.has(id)) storage.exec('DELETE FROM aiinbx_held WHERE email_id = ?', id);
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
              ? {
                  kind: reason.kind === 'limit' ? 'limit' : 'hours',
                  ruleId: String(reason.rule_id),
                }
              : null,
            estimatedSendAt:
              typeof reason?.estimated_send_at === 'string' ? reason.estimated_send_at : null,
          };
        });
    },

    async sendNow(ids) {
      const held = await sending.held();
      const mine = ids.filter((id) => held.some((item) => item.id === id));
      const { data: went } = mine.length
        ? await post<{ data: string[] }>('/pacing-queue/release', { email_ids: mine })
        : { data: [] };
      for (const id of went) storage.exec('DELETE FROM aiinbx_held WHERE email_id = ?', id);
      // Unread, those it did not release count as still held: some went, so this may not fail.
      const left = went.length < mine.length ? await sending.held().catch(() => held) : [];
      return ids.map((id): SentNow => {
        if (went.includes(id)) return { id, is: 'sent' };
        const still = left.find((item) => item.id === id);
        return still
          ? { id, is: 'waiting', at: still.estimatedSendAt }
          : { id, is: 'notSent', reason: 'heldEmailNotFound' };
      });
    },

    async scheduled() {
      const emails = await all<{
        id: string;
        from: { address: string };
        to: string[];
        subject: string;
        scheduled_at: string;
      }>(`/emails?${await inSpace()}&status=scheduled&direction=outbound`);
      return emails
        .filter((email) => ours(email.from.address))
        .map((email) => ({
          id: email.id,
          to: email.to,
          subject: email.subject,
          scheduledAt: email.scheduled_at,
        }));
    },

    async reschedule(id, at) {
      const time = Date.parse(at);
      if (Number.isNaN(time)) throw new MailSendError('Not a time', 'E_VALIDATION_ERROR', NOT_SENT);
      await ownEmail(id);
      await post(`/emails/${encodeURIComponent(id)}`, { scheduled_at: at }, 'PATCH');
      storage.exec('UPDATE aiinbx_scheduled SET scheduled_at = ? WHERE email_id = ?', time, id);
    },

    async cancel(id) {
      const email = await ownEmail(id);
      await post(`/emails/${encodeURIComponent(id)}/cancel`, {}).catch(async (error: unknown) => {
        if (!(error instanceof MailSendError) || error.code !== 'not_scheduled') throw error;
        const { status } = await ownEmail(id);
        // Canceled before, by a press whose answer was lost or came second: tidy up as if now.
        if (status === 'canceled') return;
        throw GONE_STATUSES.has(status)
          ? refused(error.message, error.code, 'heldEmailNotFound')
          : error;
      });
      // Canceled is final: failing to tidy up after it must not report a failed cancel.
      const warn = (what: string) => (error: unknown) =>
        logError(what, error, undefined, { level: 'warn' });
      await host.unfile(email.message_id).catch(warn('AI Inbx cancel unfile'));
      const [counted] = storage.exec('SELECT * FROM aiinbx_scheduled WHERE email_id = ?', id);
      if (!counted) return;
      storage.exec('DELETE FROM aiinbx_scheduled WHERE email_id = ?', id);
      await host
        .release(Number(counted.recipients), new Date(Number(counted.counted_at)))
        .catch(warn('AI Inbx cancel refund'));
    },

    async rules() {
      const rules = await all<AiInbxRule>(`/pacing-rules?${await inSpace()}`);
      return rules.flatMap((rule) => {
        const reached = reach(rule);
        // A limit switched off at AI Inbx holds nothing and takes none of the plan's rules, so
        // leaving it out hides nothing that could be freed here.
        const off = rule.kind === 'limit' && !rule.enabled;
        return !rule.builtin && !off && reached ? [toRule(rule, reached)] : [];
      });
    },

    async saveRule(rule, managesBusiness) {
      const reached = reachOf(rule);
      mayChange(reached, managesBusiness);
      const match = [{ field: 'from', pattern: reached === 'business' ? '*' : address }];
      const body = { ...fromRule(rule), match };
      if (rule.id) {
        await ownRule(rule.id, managesBusiness);
        await post(`/pacing-rules/${encodeURIComponent(rule.id)}`, body, 'PATCH').catch(atCap);
      } else
        await post('/pacing-rules', {
          ...body,
          kind: rule.kind,
          enabled: true,
          name:
            rule.kind === 'hours'
              ? 'Sending hours'
              : `${rule.amount} per ${rule.perSeconds}s by ${rule.scope}`,
          space_id: await space(),
        }).catch(atCap);
    },

    async switchHours(id, enabled, managesBusiness) {
      const rule = await ownRule(id, managesBusiness);
      if (rule.kind !== 'hours') throw refused('Not sending hours', 'not_found', 'notThisMailbox');
      await post(`/pacing-rules/${encodeURIComponent(id)}`, { enabled }, 'PATCH').catch(atCap);
    },

    async deleteRule(id, managesBusiness) {
      await ownRule(id, managesBusiness);
      // DELETE answers 204 with no body.
      await call(`/pacing-rules/${encodeURIComponent(id)}`, { method: 'DELETE' });
    },

    async attachmentText(messageId, attachmentId) {
      const raw = await host.readRaw(messageId);
      if (!raw) return null;
      const parsed = await parseRawMessage(raw);
      const emailId = parsed.headers.find((h) => h.key === EMAIL_ID_HEADER.toLowerCase())?.value;
      const attachment = parsed.attachments[Number(attachmentId)];
      // Mail filed before the header existed, or not from AI Inbx, has no prepared text.
      if (!emailId || !attachment) return null;
      const email = await api<AiInbxEmail & { space_id: string | null }>(
        `/emails/${encodeURIComponent(emailId.trim())}`,
      );
      // The header is ours, but the key reads every space: check the email is this mailbox's.
      const people = [email.from.address, ...email.to, ...email.cc].map(addressIn);
      if (email.space_id !== (await space()) || !people.includes(address))
        throw refused('Not this mailbox’s email', 'not_found', 'notThisMailbox');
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
        // A send outside the space would miss the business's rules: try, but never block mail the
        // app itself writes on it. Marketing mail needs it (`checkCopies`).
        before: () =>
          holder
            .sending!.space()
            .catch((error) => logError('AI Inbx space', error, undefined, { level: 'warn' })),
        sent: (email, scheduled) => holder.sending!.record(email, scheduled),
      }),
      ...deps,
    });
    this.sending = holder.sending = aiInbxSending(settings, config.storage, {
      readRaw: async (messageId) => {
        const message = this.store.message(messageId);
        return message ? (await this.rawMessages([message])).get(message.key) : undefined;
      },
      release: (recipients, at) => settings.sendPool.release(recipients, at),
      unfile: (messageId) => this.unfileSent(messageId),
    });
  }

  /** Outside the space, a second try would not be known as the same email. */
  async checkCopies(recipients: string[], scheduledAt?: string) {
    await this.sending.space().catch((error: unknown) => {
      const known = error instanceof MailSendError && error.refusal?.notSent === 'notThisMailbox';
      if (known) throw error;
      return notStarted('Could not open the space')(error);
    });
    return super.checkCopies(recipients, scheduledAt);
  }

  getScope() {
    return 'aiinbx';
  }
}
