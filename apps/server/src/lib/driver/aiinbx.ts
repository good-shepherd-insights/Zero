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
import { parseRawMessage, toBase64 } from '../imap/message';
import type { ManagerConfig } from './types';
import { scrub } from '../log-error';
import { createMimeMessage } from 'mimetext';
import type { Address } from 'postal-mime';

export const AIINBX_API = 'https://api.aiinbx.com/api/v2';

/** The record of an AI Inbx mailbox: a hosted mailbox plus the AI Inbx key it sends with. */
export interface AiInbxMailboxSettings extends CloudflareMailboxSettings {
  /** A `sending` (or `full`) scope key of the AI Inbx workspace that owns the address. */
  apiKey: string;
}

/** The fields of an AI Inbx email (`GET /emails/{id}`) this driver reads. */
export interface AiInbxEmail {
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
  }[];
}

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
  (list ?? []).flatMap((entry) => entry.group ?? [entry]).map((entry) => entry.address!).filter(Boolean);

/** Sends a built message with `POST /emails`. Returns the Message-ID AI Inbx gave it. */
export const aiInbxTransport = (apiKey: string, fetcher: Fetch = fetch): MailTransport => ({
  async send({ recipients, raw }) {
    const email = await parseRawMessage(new TextEncoder().encode(raw));
    const header = (name: string) => email.headers.find((h) => h.key === name)?.value;
    const to = addresses(email.to);
    const cc = addresses(email.cc);
    const shown = new Set([...to, ...cc].map((address) => address.toLowerCase()));
    const bcc = recipients.filter((address) => !shown.has(address.toLowerCase()));
    const references = header('references')?.match(/[^\s<>]+/g);
    const response = await request<{ message_id: string; suppressed: string[] }>(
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
      response.suppressed.map((address) => address.toLowerCase()).filter((address) => asked.has(address)),
    ).size;
    if (refused >= asked.size)
      throw new MailSendError('Every recipient is suppressed', 'E_RECIPIENT_SUPPRESSED', 0);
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
  message.setHeader('Date', new Date(email.created_at).toUTCString());
  if (email.in_reply_to) message.setHeader('In-Reply-To', `<${email.in_reply_to}>`);
  if (email.reply_to.length) message.setHeader('Reply-To', email.reply_to.join(', '));
  if (email.text) message.addMessage({ contentType: 'text/plain', data: email.text });
  if (email.html || !email.text) message.addMessage({ contentType: 'text/html', data: email.html ?? '' });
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

const hex = (value: string) => new Uint8Array(value.match(/../g)!.map((byte) => parseInt(byte, 16)));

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
  for (const [name, value] of parts)
    // crypto.subtle.verify compares in constant time.
    if (name === 'v1' && value && /^([0-9a-f]{2}){32}$/i.test(value))
      if (await crypto.subtle.verify('HMAC', key, hex(value), signed)) return true;
  return false;
};

export class AiInbxMailManager extends CloudflareMailManager {
  constructor(config: ManagerConfig<AiInbxMailboxSettings>, deps?: Partial<CloudflareDriverDeps>) {
    if (!config.settings) throw new Error('AI Inbx mailbox settings are required');
    super(config, { transport: aiInbxTransport(config.settings.apiKey), ...deps });
  }

  getScope() {
    return 'aiinbx';
  }
}
