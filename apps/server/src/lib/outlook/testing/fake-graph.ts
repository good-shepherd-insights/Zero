import type { LabelStorage } from '../../mail-label-store';
import type { DatabaseSync } from 'node:sqlite';

type Mail = {
  id: string;
  subject?: string;
  conversationId?: string;
  receivedDateTime?: string;
  isRead?: boolean;
  isDraft?: boolean;
  categories?: string[];
};
type BatchRequest = {
  id: string;
  method: string;
  url: string;
  headers: Record<string, string>;
  body: object;
};
type Entry =
  | Mail
  | { id: string; categories: string[] }
  | { id: string; '@removed': { reason: string } };

const DAY = 86_400_000;
export const mail = (
  id: string,
  daysAgo = 1,
  more: Partial<Mail> & Record<string, unknown> = {},
) => ({
  id,
  conversationId: `c-${id}`,
  internetMessageId: `<${id}@example.com>`,
  subject: `Subject ${id}`,
  receivedDateTime: new Date(Date.now() - daysAgo * DAY).toISOString(),
  isRead: false,
  isDraft: false,
  flag: { flagStatus: 'notFlagged' },
  ...more,
});

/** Microsoft Graph's folders and change feeds: links hold a folder and a place in its feed. */
export class FakeGraph {
  pageSize = 2;
  children: Record<string, { id: string; displayName: string }[]> = {
    '': [
      { id: 'IN', displayName: 'Posteingang' },
      { id: 'SENT', displayName: 'Gesendet' },
      { id: 'BIN', displayName: 'Papierkorb' },
      { id: 'OUT', displayName: 'Postausgang' },
      { id: 'JOBS', displayName: 'Jobs' },
    ],
    JOBS: [{ id: 'KENT', displayName: 'Kent' }],
  };
  known: Record<string, string> = {
    inbox: 'IN',
    sentitems: 'SENT',
    deleteditems: 'BIN',
    outbox: 'OUT',
  };
  mail: Record<string, Mail[]> = {};
  feed: Record<string, Entry[]> = {};
  /** Answers instead of the next matching request, once each. */
  fail: { match: RegExp; status: number; code?: string; retryAfter?: string }[] = [];
  asked: { path: string; prefer: string | null }[] = [];
  /** The emails sent as MIME, as they were written. */
  mimes: string[] = [];
  /** Older than the feeds list; only a search finds it. */
  old: Record<string, Mail[]> = {};
  private versions = new Map<string, number>();
  /** Called before each request in a batch: what happens in Outlook meanwhile. */
  meanwhile = (_request: BatchRequest) => {};
  /** Words of the text of a message, by id. */
  words: Record<string, string> = {};

  change(folder: string, ...entries: Entry[]) {
    (this.feed[folder] ??= []).push(...entries);
    const ids = new Set(entries.map(({ id }) => id));
    for (const id of ids) this.versions.set(id, (this.versions.get(id) ?? 0) + 1);
    this.mail[folder] = [
      ...(this.mail[folder] ?? []).filter(({ id }) => !ids.has(id)),
      ...entries.filter((entry): entry is Mail => 'conversationId' in entry),
    ];
  }
  move(id: string, from: string, to: string) {
    const moved = this.find(id)!.message;
    this.old[from] = (this.old[from] ?? []).filter((message) => message.id !== id);
    this.change(from, { id, '@removed': { reason: 'deleted' } });
    this.change(to, moved);
  }

  find(id: string) {
    for (const folder of [...Object.keys(this.mail), ...Object.keys(this.old)]) {
      const message = [...(this.mail[folder] ?? []), ...(this.old[folder] ?? [])].find(
        (one) => one.id === id,
      );
      if (message) return { folder, message };
    }
  }

  /** One message's own requests: read, change, move, delete, download. */
  private message(method: string, path: string, headers: Headers, body: object) {
    const [, id = '', action] = /^\/me\/messages\/([^/?]+)\/?([^?]*)/.exec(path)!;
    const found = this.find(id);
    if (!found) return { status: 404, body: { error: { code: 'ErrorItemNotFound' } } };
    const { folder, message } = found;
    const version = `W/"${this.versions.get(id) ?? 0}"`;
    if (action === '$value')
      return {
        status: 200,
        raw: `Subject: ${message.subject}\r\nMessage-ID: <${id}@example.com>\r\nFrom: ann@example.com\r\n\r\n${this.words[id] ?? 'text'}\r\n`,
      };
    if (action === 'move') {
      const { destinationId } = body as { destinationId: string };
      if (!Object.values(this.children).some((all) => all.some((one) => one.id === destinationId)))
        return { status: 404, body: { error: { code: 'ErrorItemNotFound', message: 'no' } } };
      this.move(id, folder, destinationId);
    } else if (action === 'send') {
      this.change(folder, { id, '@removed': { reason: 'deleted' } });
      this.change('SENT', { ...message, isDraft: false, isRead: true });
    } else if (method === 'DELETE') this.change(folder, { id, '@removed': { reason: 'deleted' } });
    else if (method === 'PATCH') {
      if (headers.has('if-match') && headers.get('if-match') !== version)
        return { status: 412, body: { error: { code: 'ErrorIrresolvableConflict' } } };
      this.change(folder, { ...message, ...body });
    }
    return { status: 200, body: { '@odata.etag': version, ...message } };
  }

  private batch({ requests }: { requests: BatchRequest[] }) {
    if (requests.length > 20)
      return Response.json({ error: { code: 'BadRequest' } }, { status: 400 });
    // Graph answers in any order.
    const responses = requests.map((request) => {
      this.meanwhile(request);
      const headers = new Headers(request.headers);
      this.asked.push({ path: `${request.method} ${request.url}`, prefer: headers.get('prefer') });
      const refusal = this.refusal();
      const folder = request.url.startsWith('/me/mailFolders/') && { status: 200, body: {} };
      const answer =
        refusal || folder || this.message(request.method, request.url, headers, request.body);
      return { id: request.id, ...answer };
    });
    return Response.json({ responses: responses.reverse() });
  }

  private refusal() {
    const at = this.fail.findIndex(({ match }) => match.test(this.asked.at(-1)!.path));
    if (at < 0) return undefined;
    const [{ status, code, retryAfter }] = this.fail.splice(at, 1) as [FakeGraph['fail'][0]];
    return {
      status,
      headers: retryAfter ? { 'Retry-After': retryAfter } : undefined,
      body: { error: { code, message: 'no' } },
    };
  }

  /** `$search` finds words joined by AND, OR or NOT, without brackets or fields; without it, `$filter` is a period. */
  private search(folder: string | undefined, url: URL) {
    const [text, ...not] =
      url.searchParams
        .get('$search')
        ?.slice(1, -1)
        .toLowerCase()
        .split(/ ?\bnot /) ?? [];
    const category = /categories\/any\(c:c eq '(.*)'\)/.exec(
      url.searchParams.get('$filter') ?? '',
    )?.[1];
    const [from, to] = [/ge (\S+)/, /lt (\S+)/].map(
      (bound) => bound.exec(url.searchParams.get('$filter') ?? '')?.[1],
    );
    const has = (mail: Mail, word: string) =>
      `${mail.subject} ${this.words[mail.id] ?? ''}`.toLowerCase().includes(word);
    const all = [this.mail, this.old]
      .flatMap((mail) => (folder ? (mail[folder] ?? []) : Object.values(mail).flat()))
      .filter((mail) => !category || mail.categories?.includes(category.replaceAll("''", "'")))
      .filter((mail) => !not.some((word) => has(mail, word)))
      .filter((mail) =>
        text === undefined
          ? (mail.receivedDateTime ?? '') >= (from ?? '') && mail.receivedDateTime! < (to ?? '9')
          : text
              .split(' or ')
              .some((every) => every.split(' and ').every((word) => has(mail, word))),
      )
      .sort((a, b) => b.receivedDateTime!.localeCompare(a.receivedDateTime!));
    const at = Number(url.searchParams.get('$skip'));
    const next = new URL(url);
    next.searchParams.set('$skip', String(at + this.pageSize));
    return Response.json({
      value: all.slice(at, at + this.pageSize),
      ...(all.length > at + this.pageSize && { '@odata.nextLink': next.href }),
    });
  }

  fetch = async (input: string | Request, init?: RequestInit) => {
    const url = new URL(String(typeof input === 'string' ? input : input.url));
    const isMime = new Headers(init?.headers).get('content-type') === 'text/plain';
    const body = init?.body && !isMime ? JSON.parse(String(init.body)) : {};
    if (url.pathname === '/v1.0/$batch') return this.batch(body);
    const path = decodeURIComponent(url.pathname.replace('/v1.0/me/mailFolders', ''));
    this.asked.push({
      path: path + decodeURIComponent(url.search),
      prefer: new Headers(init?.headers).get('prefer'),
    });
    const refusal = this.refusal();
    if (refusal) return Response.json(refusal.body, refusal);
    if (url.pathname === '/v1.0/me/sendMail') {
      if (isMime) this.mimes.push(Buffer.from(String(init?.body), 'base64').toString());
      const subject = isMime
        ? /^Subject: (.*)\r$/m.exec(this.mimes.at(-1)!)![1]
        : body.message.subject;
      this.change('SENT', mail('sent', 0, { subject, isRead: true }));
      return new Response(null, { status: 202 });
    }
    if (url.pathname === '/v1.0/me/messages') return this.search(undefined, url);
    if (url.pathname.startsWith('/v1.0/me/messages/')) {
      const {
        status,
        raw,
        body: answer,
      } = this.message(
        init?.method ?? 'GET',
        decodeURIComponent(url.pathname.replace('/v1.0', '')),
        new Headers(init?.headers),
        body,
      ) as { status: number; raw?: string; body?: object };
      return raw === undefined ? Response.json(answer, { status }) : new Response(raw);
    }
    const [, folder = '', kind] = path.split('/');
    if (kind === 'messages' && !path.endsWith('/delta')) return this.search(folder, url);
    const token = url.searchParams.get('$skiptoken') ?? url.searchParams.get('$deltatoken');
    const link = (name: string, value: string) =>
      `https://graph.microsoft.com/v1.0/me/mailFolders/${folder}/messages/delta?$${name}=${value}`;
    if (kind === 'messages') {
      // `list:<at>:<feed length when it began>`, or `feed:<at>`.
      const [what, at, began] = (token ?? `list:0:${this.feed[folder]?.length ?? 0}`).split(':');
      const all: Entry[] = (what === 'list' ? this.mail[folder] : this.feed[folder]) ?? [];
      const end = Number(at) + this.pageSize;
      const value = all.slice(Number(at), end);
      if (end < all.length)
        return Response.json({
          value,
          '@odata.nextLink': link('skiptoken', `${what}:${end}${began ? `:${began}` : ''}`),
        });
      const next = what === 'list' ? began : all.length;
      return Response.json({ value, '@odata.deltaLink': link('deltatoken', `feed:${next}`) });
    }
    if (!folder && init?.method === 'POST') {
      const { displayName } = body as { displayName: string };
      const made = { id: `NEW-${displayName}`, displayName };
      this.children['']!.push(made);
      return Response.json(made, { status: 201 });
    }
    if (folder && !kind)
      return this.known[folder]
        ? Response.json({ id: this.known[folder] })
        : Response.json({ error: { code: 'ErrorItemNotFound', message: 'no' } }, { status: 404 });
    return Response.json({
      value: (this.children[folder] ?? []).map((f) => ({
        ...f,
        childFolderCount: this.children[f.id]?.length ?? 0,
        totalItemCount: (this.mail[f.id]?.length ?? 0) + (this.old[f.id]?.length ?? 0),
      })),
    });
  };
}

/** A mailbox's own SQLite. */
export const storageOf = (db: DatabaseSync) => {
  const storage: LabelStorage = {
    exec: (query, ...args) => {
      const statement = db.prepare(query);
      return /^\s*(SELECT|PRAGMA)/i.test(query)
        ? (statement.all(...args) as Record<string, string | number | null>[])
        : (statement.run(...args), []);
    },
    transaction: (fn) => fn(),
  };
  return storage;
};
