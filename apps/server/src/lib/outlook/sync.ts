/**
 * Keeps an Outlook mailbox's index (ImapIndexStore, in the mailbox's own SQLite) up to date from
 * Microsoft Graph. Each folder has a change feed: Graph gives a link to what changed since, saved
 * after each page, so a pass that stops anywhere goes on from there. Applying a page twice changes
 * nothing.
 *
 * Graph names messages with text and the index numbers them, so this keeps a number for each, for
 * good. It asks for ids that stay the same when a message moves.
 */
import { normalizeMessageId, stableId, type ImapIndexStore } from '../imap/imap-store';
import { RetryHandlerOptions, type Client } from '@microsoft/microsoft-graph-client';
import { SYSTEM_FOLDER_LABELS, type SystemFolderLabel } from '../imap/folders';
import type { MailFolder, Message } from '@microsoft/microsoft-graph-types';
import { hasFlag, messageTags } from '../imap/message-tags';
import type { LabelStorage } from '../mail-label-store';
import type { FolderState } from '../driver/types';
import { keywordForName } from '../imap/keywords';
import { logError } from '../log-error';
import config from './sync.json';

/** Graph's names for the folders every mailbox has, whatever language it shows them in. */
const WELL_KNOWN: Record<SystemFolderLabel, string> = {
  INBOX: 'inbox',
  SENT: 'sentitems',
  DRAFT: 'drafts',
  SPAM: 'junkemail',
  TRASH: 'deleteditems',
  ARCHIVE: 'archive',
};
/** Mail on its way out, and Outlook's own logs. */
const SKIPPED = ['outbox', 'syncissues'];

/** Ids that stay the same when a message moves, the only ones the index knows. */
export const LASTING_IDS = 'IdType="ImmutableId"';
const PREFER = `${LASTING_IDS}, odata.maxpagesize=${config.pageSize}`;
/** What the index keeps of a message. */
export const FIELDS =
  'conversationId,internetMessageId,subject,receivedDateTime,isRead,isDraft,flag,importance,categories';

/** A change may carry only the fields that changed. */
type Change = Message & { '@removed'?: unknown };
export type Page<T> = { value: T[]; '@odata.nextLink'?: string; '@odata.deltaLink'?: string };
export type GraphFailure = { statusCode?: number; code?: string | null; headers?: Headers };

interface Folder {
  path: string;
  since: string;
  link: string | null;
  /** `new`: its first listing isn't finished, so what it lists is old mail. */
  state: 'new' | 'relisting' | 'current';
}

const isExpired = ({ statusCode, code }: GraphFailure) =>
  statusCode === 410 || /^(syncState|resync)/i.test(code ?? '');
/** Any other 404 is about the whole mailbox: no licence, or not in Microsoft 365. */
export const isMissing = ({ statusCode, code }: GraphFailure) =>
  statusCode === 404 && (code === 'ErrorItemNotFound' || code === 'ErrorFolderNotFound');
const isBusy = ({ statusCode }: GraphFailure) =>
  statusCode === 429 || statusCode === 503 || statusCode === 504;

/**
 * What can change of a message besides its flags; copies of one email differ in their date. Of a
 * draft anything can, and the list shows who it is to.
 */
const filedAs = (message: Message) =>
  JSON.stringify([
    message.internetMessageId,
    message.subject,
    message.receivedDateTime,
    message.isDraft && message.lastModifiedDateTime,
  ]);

/** Upper case, because the app writes folder ids that way in addresses. */
const labelIdOf = (path: string) => `F_${stableId('', path).toUpperCase()}`;

export class OutlookSync {
  /** The person's own folders that Graph won't list; asked again when the folders are. */
  private refused = new Set<string>();

  constructor(
    private graph: Client,
    private store: ImapIndexStore,
    private storage: LabelStorage,
    /** Called before the numbers of messages that are nowhere any more are dropped. */
    private onForgotten: (uids: number[]) => Promise<void> = async () => {},
  ) {
    // `link`: where to go on in the folder's change feed; none starts a new listing.
    // `total`: how many messages Graph counts in it, until `older` (more than the index has) is
    // worked out from it. `read_at`: when its feed was last read to the end.
    storage.exec(`CREATE TABLE IF NOT EXISTS outlook_folders (
      path TEXT PRIMARY KEY, name TEXT NOT NULL, since TEXT NOT NULL, link TEXT,
      state TEXT NOT NULL DEFAULT 'new', total INTEGER, older INTEGER, read_at INTEGER
    )`);
    // AUTOINCREMENT: the number of a forgotten message is never given to another.
    // `filed`: what the index was last given of it, see filedAs.
    storage.exec(`CREATE TABLE IF NOT EXISTS outlook_messages (
      uid INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, filed TEXT
    )`);
    // Kept here because the mailbox is unloaded between passes.
    storage.exec(
      'CREATE TABLE IF NOT EXISTS outlook_passes (id INTEGER PRIMARY KEY, done INTEGER NOT NULL)',
    );
    storage.exec('INSERT OR IGNORE INTO outlook_passes VALUES (1, 0)');
    storage.exec(
      'CREATE TABLE IF NOT EXISTS outlook_pause (id INTEGER PRIMARY KEY, until INTEGER NOT NULL)',
    );
    // Left the folder, or not in its new listing so far. Dropped after a pass in which no folder
    // was down, so a message that only moved is found in its new folder first. `looked`: found
    // nowhere, and the folders were read again since.
    storage.exec(`CREATE TABLE IF NOT EXISTS outlook_gone (
      folder TEXT NOT NULL, uid INTEGER NOT NULL, looked INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (folder, uid)
    )`);
  }

  private rows<T>(sql: string, ...args: (string | number)[]) {
    return [...this.storage.exec(sql, ...args)] as T[];
  }

  /** One bounded pass. `complete` is false while more is waiting. */
  async run(): Promise<{ complete: boolean; fetched: number }> {
    const result = { complete: false, fetched: 0 };
    if (this.paused) return result;
    this.endPause();
    try {
      const [passes] = this.rows<{ done: number }>('SELECT done FROM outlook_passes');
      if (passes!.done % config.foldersEvery === 0) {
        await this.refreshFolders();
        await this.forgetMessages();
      }
      this.storage.exec('UPDATE outlook_passes SET done = done + 1');
      let pages = config.pagesPerPass;
      let failed: unknown;
      let down = false;
      for (const folder of this.folders()) {
        if (this.refused.has(folder.path)) continue;
        try {
          for (let more = true; more; ) {
            const page = await this.nextPage(folder);
            result.fetched += page.value.length;
            more = !!page['@odata.nextLink'];
            if (more && --pages <= 0) return result;
          }
        } catch (error) {
          const failure = error as GraphFailure;
          // Without a status it is the login or the network; those and a refusal end the pass.
          if (!(Number(failure.statusCode) > 0) || failure.statusCode === 401 || isBusy(failure))
            throw error;
          // One broken folder must not stop the others. Mail may have moved into it, so none is gone.
          const broken = failure.statusCode === 404 || Number(failure.statusCode) >= 500;
          down ||= broken;
          // One just deleted is forgotten soon.
          if (isMissing(failure)) continue;
          // A refusal of the person's own folder lasts, so it is no reason to call the mailbox broken.
          if (!broken && !this.store.folder(folder.path)?.system) {
            this.refused.add(folder.path);
            const { statusCode: status, code } = failure;
            console.warn('[Outlook] a folder was refused', { status, code });
          } else failed = error;
        }
      }
      // A refusal lasts, so what is gone does not wait for it.
      const look = !down && this.isNowhere();
      if (look) {
        // It may be in a new folder, or in one this pass read before it moved: one more pass.
        await this.refreshFolders();
        this.storage.exec('UPDATE outlook_gone SET looked = 1');
      } else if (!down) this.dropGone();
      if (failed) throw failed;
      if (look) return result;
      return { ...result, complete: true };
    } catch (error) {
      if (!this.pauseIfBusy(error)) throw error;
      return result;
    }
  }

  /** How much longer Graph wants no calls, if it does. */
  get pauseMs() {
    const [pause] = this.rows<{ until: number }>('SELECT until FROM outlook_pause');
    const left = pause ? pause.until - Date.now() : 0;
    return left > 0 ? left : undefined;
  }

  get paused() {
    return this.pauseMs !== undefined;
  }

  /** Whether Graph is too busy; then nothing is asked for as long as it wants. */
  pauseIfBusy(error: unknown) {
    const failure = Object(error) as GraphFailure;
    if (!isBusy(failure)) return false;
    const asked = Number(failure.headers?.get('retry-after'));
    const seconds = asked > 0 ? Math.min(asked, config.longestPauseSeconds) : config.pauseSeconds;
    const until = Date.now() + Math.ceil(seconds * 1000);
    this.storage.exec('INSERT OR REPLACE INTO outlook_pause VALUES (1, ?)', until);
    return true;
  }

  endPause() {
    this.storage.exec('DELETE FROM outlook_pause');
  }

  private get<T>(path: string): Promise<T> {
    // Once: the next pass tries again, when Graph says it may.
    return this.graph
      .api(path)
      .header('Prefer', PREFER)
      .middlewareOptions([new RetryHandlerOptions(undefined, 0)])
      .get();
  }

  // ---------------------------------------------------------------- folders

  private folders(): Folder[] {
    const place = new Map(
      this.store.folders().map(({ path, system }) => {
        const at = SYSTEM_FOLDER_LABELS.indexOf(system as SystemFolderLabel);
        return [path, at < 0 ? SYSTEM_FOLDER_LABELS.length : at];
      }),
    );
    return this.rows<Folder>(
      'SELECT path, since, link, state FROM outlook_folders ORDER BY name',
    ).sort((a, b) => place.get(a.path)! - place.get(b.path)!);
  }

  private async folderId(wellKnown: string) {
    return this.get<MailFolder>(`/me/mailFolders/${wellKnown}?$select=id`).then(
      ({ id }) => id,
      (error: GraphFailure) => {
        // Not every mailbox has an archive or a log folder.
        if (isMissing(error)) return undefined;
        throw error;
      },
    );
  }

  /** A folder's name with its parents' (`Jobs/Kent`). */
  folderName(path: string) {
    return this.rows<{ name: string }>('SELECT name FROM outlook_folders WHERE path = ?', path)[0]
      ?.name;
  }

  async refreshFolders() {
    this.refused.clear();
    const system = new Map<string | undefined, SystemFolderLabel>();
    const before = new Map(this.store.folders().map(({ path, system }) => [system, path]));
    // One found before stays what it was: a new label would drop its mail and import it again.
    for (const label of SYSTEM_FOLDER_LABELS)
      system.set((await this.folderId(WELL_KNOWN[label])) ?? before.get(label), label);
    const skipped = new Set<string | undefined>();
    for (const name of SKIPPED) skipped.add(await this.folderId(name));

    const found = new Map<string, { name: string; labelId: string; total: number }>();
    const list = async (path: string, prefix: string, within?: string) => {
      for (let next: string | undefined = path; next; ) {
        const page: Page<MailFolder> = await this.get(next);
        for (const { id, displayName, childFolderCount, totalItemCount } of page.value) {
          if (!id || skipped.has(id)) continue;
          const name = `${prefix}${displayName}`;
          const labelId = system.get(id) ?? within ?? labelIdOf(id);
          found.set(id, { name, labelId, total: totalItemCount ?? 0 });
          // A folder inside Deleted Items or Junk Email holds deleted mail or junk.
          const inherited = labelId === 'TRASH' || labelId === 'SPAM' ? labelId : undefined;
          if (childFolderCount)
            await list(`/me/mailFolders/${id}/childFolders`, `${name}/`, inherited);
        }
        next = page['@odata.nextLink'];
      }
    };
    await list('/me/mailFolders', '');

    // A folder moved in or out of Deleted Items is filed again, so its mail gets the new label.
    for (const { path, labelId } of this.store.folders())
      if (found.get(path)?.labelId !== labelId) {
        this.store.resetFolder(path, { forget: true });
        this.storage.exec('DELETE FROM outlook_folders WHERE path = ?', path);
        this.storage.exec('DELETE FROM outlook_gone WHERE folder = ?', path);
      }
    const since = new Date(Date.now() - config.days * 86_400_000).toISOString();
    for (const [path, { name, labelId, total }] of found) {
      this.store.upsertFolder({
        path,
        labelId,
        system: system.get(path) ?? null,
        delimiter: '/',
        skip: false,
      });
      this.storage.exec(
        `INSERT INTO outlook_folders (path, name, since, total) VALUES (?, ?, ?, ?)
         ON CONFLICT(path) DO UPDATE SET name = excluded.name, total = excluded.total`,
        path,
        name,
        since,
        total,
      );
    }
  }

  // ---------------------------------------------------------------- messages

  /** Applies the next page of a folder's change feed, then saves where to go on. */
  private async nextPage(folder: Folder): Promise<Page<Change>> {
    const { path, since } = folder;
    let page: Page<Change>;
    try {
      page = await this.get(
        folder.link ??
          encodeURI(
            `/me/mailFolders/${path}/messages/delta?$select=${FIELDS}&$filter=receivedDateTime ge ${since}&$orderby=receivedDateTime desc`,
          ),
      );
    } catch (error) {
      if (!folder.link || !isExpired(error as GraphFailure)) throw error;
      this.relist(folder);
      return this.nextPage(folder);
    }
    // No await from here on, so SQLite keeps all of it or none.
    for (const change of page.value) this.apply(folder, change);
    folder.link = page['@odata.nextLink'] ?? page['@odata.deltaLink'] ?? null;
    if (page['@odata.deltaLink']) {
      if (folder.state !== 'current') this.keepUnlisted(path);
      folder.state = 'current';
      this.finished(path);
    }
    this.save(folder);
    return page;
  }

  /** The feed was read to the end, so the index has all it lists: what Graph counts beyond is older. */
  private finished(path: string) {
    this.storage.exec(
      `UPDATE outlook_folders SET read_at = ?2, total = NULL, older = CASE
         WHEN total IS NULL THEN older
         ELSE total > (SELECT COUNT(*) FROM imap_locations l WHERE l.folder = ?1 AND NOT EXISTS (
           SELECT 1 FROM outlook_gone g WHERE g.folder = l.folder AND g.uid = l.uid)) END
       WHERE path = ?1`,
      path,
      Date.now(),
    );
  }

  /** What Outlook has in these folders that the index doesn't: older mail, or newer. */
  stateOf(paths: string[]): FolderState {
    const [row] = this.rows<{ older: number | null; readAt: number | null }>(
      `SELECT MAX(older) AS older, MIN(read_at) AS readAt FROM outlook_folders
       WHERE path IN (SELECT value FROM json_each(?))`,
      JSON.stringify(paths),
    );
    const { older, readAt } = row!;
    const stuck = readAt !== null && readAt < Date.now() - config.stuckMinutes * 60_000;
    return {
      ...(older && { older: true }),
      ...(stuck && { stuckSince: new Date(readAt).toISOString() }),
    };
  }

  private save({ path, link, state }: Folder) {
    this.storage.exec(
      'UPDATE outlook_folders SET link = ?, state = ? WHERE path = ?',
      link,
      state,
      path,
    );
  }

  /** The folder's saved link expired: list it again; what is not listed any more is gone. */
  private relist(folder: Folder) {
    folder.link = null;
    if (folder.state === 'current') folder.state = 'relisting';
    this.storage.exec(
      `INSERT OR IGNORE INTO outlook_gone (folder, uid) SELECT l.folder, l.uid FROM imap_locations l
       JOIN imap_messages m ON m.key = l.key WHERE l.folder = ? AND m.date >= ?`,
      folder.path,
      Date.parse(folder.since),
    );
    this.save(folder);
  }

  /** Asked for a period, Graph lists the newest `listedMax` at most: older mail is not gone. */
  private keepUnlisted(path: string) {
    const dates = this.rows<{ date: number }>(
      `SELECT m.date FROM imap_locations l JOIN imap_messages m ON m.key = l.key
       WHERE l.folder = ? AND NOT EXISTS (
         SELECT 1 FROM outlook_gone g WHERE g.folder = l.folder AND g.uid = l.uid)
       ORDER BY m.date DESC LIMIT ?`,
      path,
      config.listedMax,
    );
    if (dates.length < config.listedMax) return;
    this.storage.exec(
      `DELETE FROM outlook_gone WHERE folder = ?1 AND uid IN (
         SELECT l.uid FROM imap_locations l JOIN imap_messages m ON m.key = l.key
         WHERE l.folder = ?1 AND m.date < ?2)`,
      path,
      dates.at(-1)!.date,
    );
  }

  private flagsOf(change: Change, before: string[] = []) {
    const { isRead, isDraft, flag, importance, categories } = change;
    const flags = Object.entries({
      '\\Seen': isRead,
      '\\Draft': isDraft,
      '\\Flagged': flag && flag.flagStatus === 'flagged',
      $Important: importance && importance === 'high',
    })
      .filter(([name, on]) => on ?? hasFlag(before, name))
      .map(([name]) => name);
    const tags =
      categories?.map((name) => this.tagOf(name)) ??
      before.filter((name) => this.store.keywordLabel(name));
    return [...new Set([...flags, ...tags])];
  }

  /** The tag label of an Outlook category; one seen for the first time becomes a label. */
  private tagOf(category: string) {
    const known = this.store.keywordByName(category);
    if (known) return known;
    const keyword = keywordForName(category, (taken) => !!this.store.keywordLabel(taken));
    this.store.registerKeyword(keyword, category, 'server');
    return keyword;
  }

  /** The number the index knows a message by. */
  numberOf(id: string) {
    this.storage.exec('INSERT OR IGNORE INTO outlook_messages (id) VALUES (?)', id);
    return this.rows<{ uid: number }>('SELECT uid FROM outlook_messages WHERE id = ?', id)[0]!.uid;
  }

  /** Graph's id of a message. */
  idOf(uid: number) {
    const [row] = this.rows<{ id: string }>('SELECT id FROM outlook_messages WHERE uid = ?', uid);
    // A pass may forget the number of a message that is not in the index at any moment.
    if (!row) throw new Error('This message is no longer known');
    return row.id;
  }

  private locationsOf(uid: number) {
    const [row] = this.rows<{ key: string }>('SELECT key FROM imap_locations WHERE uid = ?', uid);
    const message = row && this.store.message(row.key);
    return message?.locations.filter((location) => location.uid === uid) ?? [];
  }

  /** A change made here, so the index has it before Graph reports it. */
  changed(uid: number, change: Change) {
    for (const { folder, flags } of this.locationsOf(uid))
      this.store.updateFlags(folder, uid, this.flagsOf(change, flags));
  }

  moved(uid: number, from: string, to: string) {
    this.store.relocate({ folder: from, uid }, { folder: to, uid });
    this.storage.exec('DELETE FROM outlook_gone WHERE folder = ? AND uid = ?', to, uid);
  }

  deleted(uid: number) {
    for (const { folder } of this.locationsOf(uid)) this.store.removeLocations(folder, [uid]);
  }

  /** The labels a message of this folder has, whether it is in the index or not. */
  tagsOf(folder: string, message: Message) {
    const location = { folder, uid: 0, size: 0, flags: this.flagsOf(message) };
    const { tags } = messageTags(this.store, {
      locations: [location],
      category: null,
      threadCategory: null,
    });
    return tags.map(({ id }) => id);
  }

  /** Puts a message found by a search in the index; returns its thread. */
  file(path: string, message: Message) {
    const folder = this.folders().find((known) => known.path === path)!;
    const uid = this.numberOf(message.id!);
    const same = 'SELECT 1 FROM outlook_messages WHERE uid = ? AND filed = ?';
    // An open search asks again after each change in the index, so finding what it has is none.
    if (this.rows(same, uid, filedAs(message)).length && this.store.hasLocation(path, uid))
      this.store.updateFlags(path, uid, this.flagsOf(message));
    else this.apply(folder, message);
    // The feeds don't tell when older mail moves, so its last place may be out of date.
    if (Date.parse(message.receivedDateTime!) < Date.parse(folder.since))
      for (const { folder: other } of this.locationsOf(uid))
        if (other !== path) this.store.removeLocations(other, [uid]);
    return this.store.message(this.store.keyAt(path, uid)!)!.threadId;
  }

  private async forgetMessages() {
    const nowhere = 'uid NOT IN (SELECT uid FROM imap_locations)';
    const uids = this.rows<{ uid: number }>(
      `SELECT uid FROM outlook_messages WHERE ${nowhere} LIMIT 1000`,
    ).map(({ uid }) => uid);
    if (!uids.length) return;
    try {
      await this.onForgotten(uids);
    } catch (error) {
      // They keep their numbers, so the next time finds them again.
      return logError('outlook copies', error);
    }
    this.storage.exec(
      `DELETE FROM outlook_messages WHERE ${nowhere} AND uid IN (SELECT value FROM json_each(?))`,
      JSON.stringify(uids),
    );
  }

  private apply({ path, state, since }: Folder, change: Change) {
    const uid = this.numberOf(change.id!);
    if (change['@removed']) {
      if (this.store.hasLocation(path, uid))
        this.storage.exec(
          'INSERT OR IGNORE INTO outlook_gone (folder, uid) VALUES (?, ?)',
          path,
          uid,
        );
      return;
    }
    const { conversationId, internetMessageId, subject, receivedDateTime } = change;
    if (!conversationId) {
      // Only what changed. A message this index doesn't have is older than what it lists.
      const key = this.store.keyAt(path, uid);
      const before =
        key && this.store.message(key)?.locations.find((l) => l.folder === path && l.uid === uid);
      if (before) this.store.updateFlags(path, uid, this.flagsOf(change, before.flags));
      return;
    }
    this.storage.exec('DELETE FROM outlook_gone WHERE folder = ? AND uid = ?', path, uid);
    const { threadId, created } = this.store.upsertMessage({
      folder: path,
      uidValidity: 1,
      uid,
      flags: this.flagsOf(change),
      conversationId,
      headers: {
        messageId: normalizeMessageId(internetMessageId),
        inReplyTo: null,
        references: [],
        subject: subject ?? '',
        date: receivedDateTime ? Date.parse(receivedDateTime) : null,
      },
    });
    this.storage.exec('UPDATE outlook_messages SET filed = ? WHERE uid = ?', filedAs(change), uid);
    const folder = this.store.folder(path);
    const receives = folder?.system === 'INBOX' || folder?.labelId === labelIdOf(path);
    // Older mail reaches the index when it is moved here, or found by a search.
    const recent = !!receivedDateTime && Date.parse(receivedDateTime) >= Date.parse(since);
    if (created && recent && state !== 'new' && receives && !change.isDraft)
      this.store.recordNewMail(threadId);
  }

  /** Whether a message is gone from its folder, in no other, and not looked for yet. */
  private isNowhere() {
    return !!this.rows(
      `SELECT 1 FROM outlook_gone g JOIN imap_locations l ON l.folder = g.folder AND l.uid = g.uid
       WHERE g.looked = 0 AND NOT EXISTS (
         SELECT 1 FROM imap_locations o WHERE o.key = l.key AND o.folder <> l.folder) LIMIT 1`,
    ).length;
  }

  private dropGone() {
    // A folder still being listed has not shown all it holds.
    for (const { folder, uid } of this.rows<{ folder: string; uid: number }>(
      `SELECT folder, uid FROM outlook_gone
       WHERE folder IN (SELECT path FROM outlook_folders WHERE state = 'current')`,
    )) {
      this.store.removeLocations(folder, [uid]);
      this.storage.exec('DELETE FROM outlook_gone WHERE folder = ? AND uid = ?', folder, uid);
    }
  }
}
