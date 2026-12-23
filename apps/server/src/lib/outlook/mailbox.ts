/**
 * An Outlook mailbox as the app sees it. Lists and labels are answered from the index that
 * OutlookSync keeps; a message's text comes from Microsoft Graph, with a copy kept in object
 * storage; changes go to Graph first and then into the index.
 *
 * A folder is a label that moves mail. A tag is an Outlook category.
 */
import { FIELDS, isMissing, LASTING_IDS, OutlookSync, type GraphFailure, type Page } from './sync';
import { indexedThreads, isCacheable, ReadPause, readThread } from '../imap/indexed-mail';
import { attachmentPayload, attachmentPayloads, parseRawMessage } from '../imap/message';
import { keywordForName, keywordFromLabelId, keywordLabelId } from '../imap/keywords';
import { SYSTEM_FOLDER_LABELS, type SystemFolderLabel } from '../imap/folders';
import { ResponseType, type Client } from '@microsoft/microsoft-graph-client';
import type { MailFolder, Message } from '@microsoft/microsoft-graph-types';
import type { IGetThreadsResponse, LabelRefusal } from '../driver/types';
import { ImapIndexStore, type StoredMessage } from '../imap/imap-store';
import { translateOutlookSearch, type OutlookSearch } from './search';
import { hasFlag, LOCAL_LABEL_TERMS } from '../imap/message-tags';
import { compileLocalLabelQuery } from '../mail-search-overlay';
import type { LabelStorage } from '../mail-label-store';
import { FOLDER_ALIASES } from '../imap/search';
import { planMoves } from '../imap/moves';
import type { Label } from '../../types';
import config from './mailbox.json';

/** Where copies of whole messages are kept, by their number in the index. */
export interface RawCopies {
  get(uid: number): Promise<Uint8Array | null>;
  put(uid: number, raw: Uint8Array): Promise<void>;
  drop(uids: number[]): Promise<void>;
}

type Request = { method: string; url: string; headers?: Record<string, string>; body?: unknown };
type Answer = { status: number; headers?: Record<string, string>; body?: Message & BodyError };
type BodyError = { error?: { code?: string; message?: string }; '@odata.etag'?: string };

/** Where a search goes on: which of its folders, how much of it was seen, and Graph's link. */
interface SearchPlace {
  at: number;
  seen: number;
  /** Graph stopped at its limit in a folder, so there may be more. */
  cut: boolean;
  link?: string;
}

const GRAPH = 'https://graph.microsoft.com/';

const FLAGS = {
  UNREAD: { flag: '\\Seen', body: (on: boolean) => ({ isRead: !on }) },
  STARRED: {
    flag: '\\Flagged',
    body: (on: boolean): Message => ({ flag: { flagStatus: on ? 'flagged' : 'notFlagged' } }),
  },
  IMPORTANT: {
    flag: '$Important',
    body: (on: boolean): Message => ({ importance: on ? 'high' : 'normal' }),
  },
};

const failure = ({ status, body }: Answer) =>
  Object.assign(new Error(body?.error?.message ?? `Outlook answered ${status}`), {
    statusCode: status,
    code: body?.error?.code,
  });
const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export class OutlookMailbox {
  readonly store: ImapIndexStore;
  readonly sync: OutlookSync;

  constructor(
    private graph: Client,
    storage: LabelStorage,
    private raws: RawCopies,
  ) {
    this.store = new ImapIndexStore(storage);
    this.store.initialize();
    this.sync = new OutlookSync(graph, this.store, storage, (uids) => raws.drop(uids));
  }

  // ---------------------------------------------------------------- Graph

  /** Several requests at once; each is answered on its own, whatever became of the others. */
  private async batch(requests: Request[]) {
    const answers: Answer[] = [];
    let waiting = requests.map((_, index) => index);
    for (let tries = 1; waiting.length; tries++) {
      const busy: number[] = [];
      let wait = 1;
      for (let at = 0; at < waiting.length; at += config.batchSize) {
        const { responses }: { responses: (Answer & { id: string })[] } = await this.graph
          .api('/$batch')
          .post({
            requests: waiting.slice(at, at + config.batchSize).map((index) => ({
              id: String(index),
              ...requests[index],
              // Graph applies none of the batch's own headers to the requests in it.
              headers: {
                'Content-Type': 'application/json',
                Prefer: LASTING_IDS,
                ...requests[index]!.headers,
              },
            })),
          });
        for (const { id, ...answer } of responses) {
          answers[Number(id)] = answer;
          if (![429, 503, 504].includes(answer.status)) continue;
          busy.push(Number(id));
          wait = Math.max(wait, Number(new Headers(answer.headers).get('retry-after')) || 0);
        }
      }
      if (tries >= config.tries || wait > config.longestWaitSeconds) break;
      if (busy.length) await new Promise((resolve) => setTimeout(resolve, wait * 1000));
      waiting = busy;
    }
    return answers;
  }

  /** Changes messages, and the index for each that was changed. Throws if any could not be. */
  private async change(
    uids: number[],
    request: (uid: number) => Omit<Request, 'url'> & { action?: string },
    done: (uid: number) => void,
  ) {
    const numbers = [...new Set(uids)];
    const answers = await this.batch(
      numbers.map((uid) => {
        const { action = '', ...rest } = request(uid);
        return { ...rest, url: `/me/messages/${this.sync.idOf(uid)}${action}` };
      }),
    );
    const missing: number[] = [];
    numbers.forEach((uid, index) => {
      const { status } = answers[index]!;
      if (status < 300) done(uid);
      else if (status === 404) missing.push(uid);
    });
    const gone = await this.dropDeleted(missing);
    const failed = answers.find(({ status }, i) => status >= 300 && !gone.has(numbers[i]!));
    if (failed) throw failure(failed);
  }

  /**
   * After a 404: deleted in Outlook a moment ago, or was it the folder it should go to? Asks for
   * each, and for the inbox: a mailbox that was just moved answers as if every message were gone.
   */
  private async dropDeleted(uids: number[]) {
    if (!uids.length) return new Set<number>();
    const [inbox, ...answers] = await this.batch([
      { method: 'GET', url: '/me/mailFolders/inbox?$select=id' },
      ...uids.map((uid) => ({
        method: 'GET',
        url: `/me/messages/${this.sync.idOf(uid)}?$select=id`,
      })),
    ]);
    const there = inbox!.status < 300;
    const gone = uids.filter((_, index) => there && isMissing(failure(answers[index]!)));
    for (const uid of gone) this.sync.deleted(uid);
    return new Set(gone);
  }

  // ---------------------------------------------------------------- reading

  private reads = new ReadPause();
  get readsPaused() {
    return this.sync.paused || this.reads.on;
  }

  private rawsOf = async (messages: StoredMessage[]) => {
    const raws = new Map<string, Uint8Array>();
    const read = async ({ key, locations }: StoredMessage) => {
      const [location] = locations;
      if (!location) return;
      const { uid, flags } = location;
      // A draft keeps its number while it is written, so a copy of it would be out of date.
      const draft = hasFlag(flags, '\\Draft');
      // The copies only save time: without them the mail comes from Graph.
      const kept = draft ? null : await this.raws.get(uid).catch(() => null);
      if (kept) return raws.set(key, kept);
      try {
        const raw = new Uint8Array(
          (await this.graph
            .api(`/me/messages/${this.sync.idOf(uid)}/$value`)
            .responseType(ResponseType.ARRAYBUFFER)
            .get()) as ArrayBuffer,
        );
        raws.set(key, raw);
        if (!draft && isCacheable(raw)) await this.raws.put(uid, raw).catch(() => {});
      } catch (error) {
        if ((error as GraphFailure).statusCode === 404) {
          const gone = await this.dropDeleted([uid]).catch(() => undefined);
          if (gone?.has(uid)) return;
        }
        this.sync.pauseIfBusy(error);
        this.reads.start();
        throw error;
      }
    };
    for (let at = 0; at < messages.length; at += config.downloadsAtOnce)
      await Promise.all(messages.slice(at, at + config.downloadsAtOnce).map(read));
    return raws;
  };

  thread(threadId: string) {
    return readThread(this.store, threadId, this.rawsOf);
  }

  private async email(key: string) {
    const message = this.store.message(key);
    const raw = message && (await this.rawsOf([message])).get(key);
    return raw && parseRawMessage(raw);
  }

  async attachments(key: string, includeInline?: boolean) {
    const email = await this.email(key);
    return email ? attachmentPayloads(email, includeInline) : [];
  }

  async attachment(key: string, id: string) {
    const email = await this.email(key);
    return email ? attachmentPayload(email, id)?.body : undefined;
  }

  /** Graph's id of the message with this key in the index. */
  graphId(key: string) {
    const uid = this.store.message(key)?.locations[0]?.uid;
    return uid === undefined ? undefined : this.sync.idOf(uid);
  }

  /** What an answer to the message with this key says it answers. */
  answerHeaders(key: string): Record<string, string> {
    const id = this.store.message(key)?.messageId;
    return id ? { 'In-Reply-To': `<${id}>`, References: `<${id}>` } : {};
  }

  /** A thread's drafts, by Graph's ids: what the draft calls take. */
  threadDrafts(threadId: string) {
    return this.store
      .threadMessages(threadId)
      .filter(({ locations }) => locations.some(({ flags }) => hasFlag(flags, '\\Draft')))
      .flatMap(({ key }) => {
        const draftId = this.graphId(key);
        return draftId ? [{ draftId, messageId: key }] : [];
      });
  }

  count() {
    const names: Record<SystemFolderLabel, string> = {
      INBOX: 'inbox',
      SENT: 'sent',
      DRAFT: 'drafts',
      SPAM: 'spam',
      TRASH: 'trash',
      ARCHIVE: 'archive',
    };
    const counts = new Map(this.store.folderCounts().map((row) => [row.folder, row]));
    const labels = new Map<string, { label: string; count: number }>();
    for (const { path, labelId } of this.store.folders()) {
      const label = names[labelId as SystemFolderLabel] ?? this.sync.folderName(path);
      const totals = ['SENT', 'DRAFT', 'ARCHIVE'].includes(labelId);
      const { total = 0, unseen = 0 } = counts.get(path) ?? {};
      // Deleted Items and Junk Email count with the folders inside them.
      const count = (labels.get(labelId)?.count ?? 0) + (totals ? total : unseen);
      labels.set(labelId, { label: label.toLowerCase(), count });
    }
    return [...labels].map(([labelId, row]) => ({ labelId, ...row }));
  }

  // ---------------------------------------------------------------- lists and search

  /** The label a folder, tag or label id stands for. */
  private labelId = (name: string) => {
    const label = FOLDER_ALIASES[name.toLowerCase()] ?? name.toUpperCase();
    if ((SYSTEM_FOLDER_LABELS as string[]).includes(label)) return label;
    const folder = this.store
      .folders()
      .find(({ path, labelId }) => labelId === label || sameName(this.sync.folderName(path), name));
    if (folder) return folder.labelId;
    const tag = keywordFromLabelId(name) ?? this.store.keywordByName(name);
    return tag && keywordLabelId(tag);
  };

  async list({
    folder,
    query = '',
    maxResults = 50,
    labelIds = [],
    pageToken,
  }: {
    folder: string;
    query?: string;
    maxResults?: number;
    labelIds?: string[];
    pageToken?: string | number;
  }): Promise<IGetThreadsResponse> {
    const page = { maxResults, offset: Number(pageToken) || 0 };
    const local = query.trim() ? compileLocalLabelQuery(query, LOCAL_LABEL_TERMS) : undefined;
    if (local) return indexedThreads(this.store, labelIds, page, local);
    const labels = (labelIds.length ? labelIds : [folder]).map(this.labelId);
    if (!labels.every((label) => label !== undefined)) return { threads: [], nextPageToken: null };
    if (!query.trim()) return indexedThreads(this.store, labels, page);
    const next = pageToken ? String(pageToken) : undefined;
    return this.search(translateOutlookSearch(query), folder, labels, maxResults, next);
  }

  /** Asks Graph, which has all mail; what it finds is put in the index, so it can be opened. */
  private async search(
    search: OutlookSearch,
    folder: string,
    labels: string[],
    maxResults: number,
    pageToken?: string,
  ): Promise<IGetThreadsResponse> {
    const ignored = search.ignoredOperators.length && { ignoredOperators: search.ignoredOperators };
    const nothing = { threads: [], nextPageToken: null };
    if (search.unsupported) return { ...nothing, incomplete: true };
    if (search.hopeless) return { ...nothing, ...ignored };
    if (!this.store.folders().length) await this.sync.refreshFolders();
    const isTag = (label: string) => keywordFromLabelId(label) !== null;
    const named = search.folder ? [this.labelId(search.folder)] : [];
    const place = [...named, ...labels, this.labelId(folder)].find(
      (label) => !label || !isTag(label),
    );
    const folders = this.store.folders().filter(({ labelId }) => labelId === place);
    const tags = labels.filter(isTag);
    let { at, seen, cut, link }: SearchPlace = pageToken
      ? JSON.parse(pageToken)
      : { at: 0, seen: 0, cut: false };
    // It came through the browser, and the request to it carries the mailbox's login.
    if (link !== undefined && !String(link).startsWith(GRAPH)) throw new Error('Invalid page');
    const signal = AbortSignal.timeout(config.searchSeconds * 1000);
    const threads = new Set<string>();
    let read = 0;
    let path: string | undefined = folders[at]?.path;
    while (path && threads.size < maxResults && read < config.searchedMax) {
      const page: Page<Message> | undefined = await this.graph
        .api(link ?? this.searchUrl(path, search))
        .option('signal', signal)
        .get()
        .catch((error: unknown) => {
          if (!signal.aborted) throw error;
        });
      if (!page) {
        // Too slow: what was found until then, and no more.
        path = undefined;
        cut = true;
        break;
      }
      read += page.value.length;
      seen += page.value.length;
      for (const message of page.value) {
        const found = new Set(this.sync.tagsOf(path, message));
        if (!tags.every((tag) => found.has(tag))) continue;
        if (!search.matches(message, found, this.labelId)) continue;
        threads.add(this.sync.file(path, message));
      }
      link = page['@odata.nextLink'];
      if (link) continue;
      cut ||= !!search.text && seen >= config.searchedMax;
      seen = 0;
      path = folders[++at]?.path;
    }
    // Nothing fits among the newest matches.
    if (!threads.size && !pageToken && (path || cut))
      return { ...nothing, incomplete: true, ...ignored };
    return {
      threads: [...threads].map((id) => ({ id, historyId: null })),
      nextPageToken: path ? JSON.stringify({ at, seen, cut, link } satisfies SearchPlace) : null,
      ...(cut && { incomplete: true }),
      ...ignored,
    };
  }

  private searchUrl(path: string, { text, after, before }: OutlookSearch) {
    const period = [
      after !== undefined && `receivedDateTime ge ${new Date(after).toISOString()}`,
      before !== undefined && `receivedDateTime lt ${new Date(before).toISOString()}`,
    ].filter(Boolean);
    const url = new URL(`${GRAPH}v1.0/me/mailFolders/${encodeURIComponent(path)}/messages`);
    const ask = (name: string, value: string) =>
      (url.search += `${url.search ? '&' : ''}${name}=${encodeURIComponent(value)}`);
    ask('$select', `${FIELDS},lastModifiedDateTime`);
    ask('$top', String(config.pageSize));
    if (text) ask('$search', `"${text}"`);
    else {
      // Graph wants what is sorted by to be in the filter too.
      ask('$filter', period.join(' and ') || 'receivedDateTime ge 1900-01-01T00:00:00Z');
      ask('$orderby', 'receivedDateTime desc');
    }
    return url.href;
  }

  /** What a list of this folder leaves out. */
  folderState(folder: string) {
    const label = this.labelId(folder);
    const folders = this.store.folders().filter(({ labelId }) => labelId === label);
    return this.sync.stateOf(folders.map(({ path }) => path));
  }

  // ---------------------------------------------------------------- changes

  private locations(threadIds: string[]) {
    const labels = new Map(this.store.folders().map(({ path, labelId }) => [path, labelId]));
    return threadIds.flatMap((id) =>
      this.store
        .threadMessages(id)
        .flatMap(({ locations }) => locations)
        .filter(({ flags }) => !hasFlag(flags, '\\Draft'))
        .map((location) => ({ ...location, label: labels.get(location.folder) })),
    );
  }

  async modifyLabels(
    threadIds: string[],
    { addLabels, removeLabels }: { addLabels: string[]; removeLabels: string[] },
  ) {
    for (const [label, { flag, body }] of Object.entries(FLAGS)) {
      const on = addLabels.includes(label);
      if (!on && !removeLabels.includes(label)) continue;
      const change = body(on);
      const has = label === 'UNREAD' ? !on : on;
      const uids = this.locations(threadIds)
        // The app never shows sent mail as unread.
        .filter(
          ({ label: folder, flags }) =>
            hasFlag(flags, flag) !== has && !(label === 'UNREAD' && on && folder === 'SENT'),
        )
        .map(({ uid }) => uid);
      await this.change(
        uids,
        () => ({ method: 'PATCH', body: change }),
        (uid) => this.sync.changed(uid, change),
      );
    }
    await this.applyTags(threadIds, addLabels, removeLabels);
    for (const { to, from } of planMoves(this.store, threadIds, { addLabels, removeLabels }))
      await this.move(from, to);
  }

  /** The folder with this label; for Trash and Spam the folder itself, not one inside it. */
  private folderOf(label: string) {
    const isSystem = (SYSTEM_FOLDER_LABELS as string[]).includes(label);
    return this.store
      .folders()
      .find(({ system, labelId }) => (isSystem ? system : labelId) === label);
  }

  private async move(from: { folder: string; uid: number }[], label: string) {
    if (!this.folderOf(label)) await this.sync.refreshFolders();
    const destination = this.folderOf(label)?.path;
    if (!destination) throw new Error('This mailbox has no folder for that');
    const folders = new Map(from.map(({ uid, folder }) => [uid, folder]));
    await this.change(
      [...folders.keys()],
      () => ({ method: 'POST', action: '/move', body: { destinationId: destination } }),
      (uid) => this.sync.moved(uid, folders.get(uid)!, destination),
    );
  }

  /** Returns the added labels that are no tags of this mailbox. */
  async applyTags(threadIds: string[], addLabels: string[], removeLabels: string[]) {
    const nameOf = (label: string) => {
      const keyword = keywordFromLabelId(label);
      return keyword ? this.store.keywordLabel(keyword)?.name : undefined;
    };
    const add = addLabels.map(nameOf).filter((name) => name !== undefined);
    const remove = removeLabels.map(nameOf).filter((name) => name !== undefined);
    if (add.length || remove.length)
      await this.changeCategories(
        this.locations(threadIds).map(({ uid }) => uid),
        (now) => [
          ...now.filter((name) => !remove.some((gone) => sameName(gone, name))),
          ...add.filter((name) => !now.some((there) => sameName(there, name))),
        ],
      );
    return { unsupported: addLabels.filter((label) => nameOf(label) === undefined) };
  }

  /**
   * Graph replaces a message's categories as a whole. So they are read first, and written only if
   * the message is still the one that was read: what the person sets in Outlook meanwhile stays.
   */
  private async changeCategories(uids: number[], next: (now: string[]) => string[]) {
    let waiting = [...new Set(uids)];
    for (let tries = 1; waiting.length; tries++) {
      const read = await this.batch(
        waiting.map((uid) => ({
          method: 'GET',
          url: `/me/messages/${this.sync.idOf(uid)}?$select=categories`,
        })),
      );
      const gone = await this.dropDeleted(waiting.filter((_, i) => read[i]!.status === 404));
      const writes: { uid: number; categories: string[]; version: string }[] = [];
      waiting.forEach((uid, index) => {
        if (gone.has(uid)) return;
        const answer = read[index]!;
        const version = answer.body?.['@odata.etag'];
        if (answer.status >= 300 || !version) throw failure(answer);
        const now = answer.body?.categories ?? [];
        const categories = next(now);
        if (JSON.stringify(categories) === JSON.stringify(now))
          this.sync.changed(uid, { categories });
        else writes.push({ uid, categories, version });
      });
      const written = await this.batch(
        writes.map(({ uid, categories, version }) => ({
          method: 'PATCH',
          url: `/me/messages/${this.sync.idOf(uid)}`,
          headers: { 'If-Match': version },
          body: { categories },
        })),
      );
      const lost = await this.dropDeleted(
        writes.filter((_, i) => written[i]!.status === 404).map(({ uid }) => uid),
      );
      waiting = [];
      let failed: Answer | undefined;
      writes.forEach(({ uid, categories }, index) => {
        const answer = written[index]!;
        if (answer.status < 300) this.sync.changed(uid, { categories });
        else if (lost.has(uid)) return;
        else if (answer.status === 412 && tries < config.tries) waiting.push(uid);
        else failed = answer;
      });
      if (failed) throw failure(failed);
    }
  }

  /** Deletes a thread, or one message by its key, for good. */
  async delete(id: string) {
    const thread = this.store.threadMessages(id);
    const messages = thread.length ? thread : [this.store.message(id)];
    await this.remove(
      messages.flatMap((message) => message?.locations ?? []).map(({ uid }) => uid),
    );
  }

  private remove(uids: number[]) {
    return this.change(
      uids,
      () => ({ method: 'DELETE' }),
      (uid) => this.sync.deleted(uid),
    );
  }

  async deleteAllSpam() {
    // Not from the index: junk older than it goes too. Listed to the end before any is deleted,
    // because Graph may go on listing what is gone.
    const ids = new Set<string>();
    for (const { path, labelId } of this.store.folders()) {
      if (labelId !== 'SPAM') continue;
      let link: string | undefined =
        `/me/mailFolders/${path}/messages?$select=id&$top=${config.pageSize}`;
      while (link) {
        const page: Page<Message> = await this.graph.api(link).get();
        for (const { id } of page.value) ids.add(id!);
        link = page['@odata.nextLink'];
      }
    }
    await this.remove([...ids].map((id) => this.sync.numberOf(id)));
    const count = ids.size;
    return { success: true, message: `Deleted ${count} spam messages`, count };
  }

  // ---------------------------------------------------------------- labels

  labels(): Label[] {
    const folders = this.store
      .folders()
      .filter(({ labelId }) => !(SYSTEM_FOLDER_LABELS as string[]).includes(labelId))
      .map(({ path, labelId }) => ({
        id: labelId,
        name: this.sync.folderName(path),
        type: 'user',
      }));
    const tags = this.store
      .keywordLabels()
      .map(({ keyword, name }) => ({ id: keywordLabelId(keyword), name, type: 'user' }));
    return [...folders, ...tags];
  }

  label(id: string): Label {
    const label = this.labels().find((known) => known.id === id);
    if (label) return label;
    if ((SYSTEM_FOLDER_LABELS as string[]).includes(id)) return { id, name: id, type: 'system' };
    throw new Error(`Label ${id} not found`);
  }

  async createLabel(name: string, kind?: 'tag' | 'folder') {
    if (kind === 'tag') {
      // Outlook has it once a message carries it.
      if (this.store.keywordByName(name)) return;
      const keyword = keywordForName(name, (taken) => !!this.store.keywordLabel(taken));
      this.store.registerKeyword(keyword, name);
      return;
    }
    await this.graph.api('/me/mailFolders').post({ displayName: name });
    await this.sync.refreshFolders();
  }

  /** A person's own folder, by its label. */
  private ownFolder(id: string) {
    const folder = this.folderOf(id);
    if (!folder || folder.system) throw new Error(`Label ${id} not found`);
    return `/me/mailFolders/${folder.path}`;
  }

  /**
   * Replaces a category, or takes it off without `next`, on every message that has it: also those
   * older than the index, where a search would find it again. Refuses before anything is changed.
   */
  private async changeTag(
    keyword: string,
    category: string,
    next?: string,
  ): Promise<LabelRefusal | void> {
    const uids = new Set(this.store.keywordLocations(keyword).map(({ uid }) => uid));
    const has = `categories/any(c:c eq '${category.replaceAll("'", "''")}')`;
    let link: string | undefined =
      `/me/messages?$select=id&$top=${config.pageSize}&$filter=${encodeURIComponent(has)}`;
    for (let read = 0; link && read <= config.taggedMax; read += config.pageSize) {
      const page: Page<Message> = await this.graph.api(link).get();
      for (const { id } of page.value) uids.add(this.sync.numberOf(id!));
      link = page['@odata.nextLink'];
    }
    // shortcut: refused above a limit, do it in the background when people need more.
    if (link || uids.size > config.taggedMax)
      return { refused: 'labelOnTooMany', params: { name: category, max: config.taggedMax } };
    await this.changeCategories([...uids], (now) => {
      const others = now.filter((name) => !sameName(name, category));
      if (others.length === now.length || !next) return others;
      return [...others.filter((name) => !sameName(name, next)), next];
    });
  }

  async renameLabel(id: string, name: string): Promise<LabelRefusal | void> {
    const keyword = keywordFromLabelId(id);
    if (keyword) {
      const old = this.label(id).name;
      const taken = this.store.keywordByName(name);
      if (taken && taken !== keyword) {
        // One category in Outlook is one label here, so the two become one.
        const refused = await this.changeTag(keyword, old, this.store.keywordLabel(taken)!.name);
        if (!refused) this.store.forgetKeyword(keyword);
        return refused;
      }
      // First, so the new category is known as this tag wherever it turns up.
      this.store.renameKeyword(keyword, name);
      let done = false;
      try {
        const refused = await this.changeTag(keyword, old, name);
        done = !refused;
        return refused;
      } finally {
        if (!done) this.store.renameKeyword(keyword, old);
      }
    }
    const displayName = name.split('/').at(-1);
    await this.graph.api(this.ownFolder(id)).patch({ displayName } satisfies MailFolder);
    await this.sync.refreshFolders();
  }

  async deleteLabel(id: string): Promise<LabelRefusal | void> {
    const keyword = keywordFromLabelId(id);
    if (keyword) {
      const { name } = this.label(id);
      const refused = await this.changeTag(keyword, name);
      if (!refused) this.store.forgetKeyword(keyword);
      return refused;
    }
    await this.graph.api(this.ownFolder(id)).delete();
    await this.sync.refreshFolders();
  }
}
