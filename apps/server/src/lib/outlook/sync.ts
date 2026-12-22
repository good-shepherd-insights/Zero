/**
 * Keeps an Outlook mailbox's index (ImapIndexStore, in the mailbox's own SQLite) up to date from
 * Microsoft Graph. Each folder has a change feed: Graph gives a link to what changed since, saved
 * after each page, so a pass that stops anywhere goes on from there. Applying a page twice changes
 * nothing.
 *
 * Graph names messages with text and the index numbers them, so this keeps a number for each, for
 * good. It asks for ids that stay the same when a message moves.
 */
import { SYSTEM_FOLDER_LABELS, folderLabelId, type SystemFolderLabel } from '../imap/folders';
import { RetryHandlerOptions, type Client } from '@microsoft/microsoft-graph-client';
import { normalizeMessageId, type ImapIndexStore } from '../imap/imap-store';
import type { MailFolder, Message } from '@microsoft/microsoft-graph-types';
import type { LabelStorage } from '../mail-label-store';
import { hasFlag } from '../imap/message-tags';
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

const PREFER = `IdType="ImmutableId", odata.maxpagesize=${config.pageSize}`;
const FIELDS = 'conversationId,internetMessageId,subject,receivedDateTime,isRead,isDraft,flag';

/** A change may carry only the fields that changed. */
type Change = Message & { '@removed'?: unknown };
type Page<T> = { value: T[]; '@odata.nextLink'?: string; '@odata.deltaLink'?: string };
type GraphFailure = { statusCode?: number; code?: string | null; headers?: Headers };

interface Folder {
  path: string;
  since: string;
  link: string | null;
  /** `new`: its first listing isn't finished, so what it lists is old mail. */
  state: 'new' | 'relisting' | 'current';
}

const isExpired = ({ statusCode, code }: GraphFailure) =>
  statusCode === 410 || /^(syncState|resync)/i.test(code ?? '');
const isBusy = ({ statusCode }: GraphFailure) =>
  statusCode === 429 || statusCode === 503 || statusCode === 504;

const flagsOf = ({ isRead, isDraft, flag }: Change, before: string[] = []) =>
  Object.entries({
    '\\Seen': isRead,
    '\\Draft': isDraft,
    '\\Flagged': flag && flag.flagStatus === 'flagged',
  })
    .filter(([name, on]) => on ?? hasFlag(before, name))
    .map(([name]) => name);

export class OutlookSync {
  private passes = 0;
  /** Graph asked for no more calls until then (epoch ms). */
  private pausedUntil = 0;

  constructor(
    private graph: Client,
    private store: ImapIndexStore,
    private storage: LabelStorage,
  ) {
    // `link`: where to go on in the folder's change feed; none starts a new listing.
    storage.exec(`CREATE TABLE IF NOT EXISTS outlook_folders (
      path TEXT PRIMARY KEY, name TEXT NOT NULL, since TEXT NOT NULL, link TEXT,
      state TEXT NOT NULL DEFAULT 'new'
    )`);
    storage.exec(
      'CREATE TABLE IF NOT EXISTS outlook_messages (uid INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE)',
    );
    // Left the folder, or not in its new listing so far. Dropped once every folder is up to date, so
    // a message that only moved is found in its new folder first.
    storage.exec(`CREATE TABLE IF NOT EXISTS outlook_gone (
      folder TEXT NOT NULL, uid INTEGER NOT NULL, PRIMARY KEY (folder, uid)
    )`);
  }

  private rows<T>(sql: string, ...args: (string | number)[]) {
    return [...this.storage.exec(sql, ...args)] as T[];
  }

  /** One bounded pass. `complete` is false while more is waiting. */
  async run(): Promise<{ complete: boolean; fetched: number }> {
    const result = { complete: false, fetched: 0 };
    if (Date.now() < this.pausedUntil) return result;
    try {
      if (this.passes % config.foldersEvery === 0) await this.refreshFolders();
      this.passes++;
      let pages = config.pagesPerPass;
      let failed: unknown;
      for (const folder of this.folders()) {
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
          // One broken folder must not stop the others. One just deleted is forgotten soon.
          if (failure.statusCode !== 404) failed = error;
        }
      }
      this.dropGone();
      if (failed) throw failed;
      return { ...result, complete: true };
    } catch (error) {
      if (!isBusy(error as GraphFailure)) throw error;
      const seconds = Number((error as GraphFailure).headers?.get('retry-after'));
      this.pausedUntil = Date.now() + (seconds > 0 ? seconds * 1000 : 60_000);
      return result;
    }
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
        if (error.statusCode === 404) return undefined;
        throw error;
      },
    );
  }

  private async refreshFolders() {
    const system = new Map<string | undefined, SystemFolderLabel>();
    for (const label of SYSTEM_FOLDER_LABELS)
      system.set(await this.folderId(WELL_KNOWN[label]), label);
    const skipped = new Set<string | undefined>();
    for (const name of SKIPPED) skipped.add(await this.folderId(name));

    const found = new Map<string, { name: string; labelId: string }>();
    const list = async (path: string, prefix: string, within?: string) => {
      for (let next: string | undefined = path; next; ) {
        const page: Page<MailFolder> = await this.get(next);
        for (const { id, displayName, childFolderCount } of page.value) {
          if (!id || skipped.has(id)) continue;
          const name = `${prefix}${displayName}`;
          const labelId = system.get(id) ?? within ?? folderLabelId(id);
          found.set(id, { name, labelId });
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
    for (const [path, { name, labelId }] of found) {
      this.store.upsertFolder({
        path,
        labelId,
        system: system.get(path) ?? null,
        delimiter: '/',
        skip: false,
      });
      this.storage.exec(
        `INSERT INTO outlook_folders (path, name, since) VALUES (?, ?, ?)
         ON CONFLICT(path) DO UPDATE SET name = excluded.name`,
        path,
        name,
        since,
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
    }
    this.save(folder);
    return page;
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
      `INSERT OR IGNORE INTO outlook_gone SELECT l.folder, l.uid FROM imap_locations l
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

  private apply({ path, state }: Folder, change: Change) {
    this.storage.exec('INSERT OR IGNORE INTO outlook_messages (id) VALUES (?)', change.id!);
    const { uid } = this.rows<{ uid: number }>(
      'SELECT uid FROM outlook_messages WHERE id = ?',
      change.id!,
    )[0]!;
    if (change['@removed']) {
      if (this.store.hasLocation(path, uid))
        this.storage.exec('INSERT OR IGNORE INTO outlook_gone VALUES (?, ?)', path, uid);
      return;
    }
    const { conversationId, internetMessageId, subject, receivedDateTime } = change;
    if (!conversationId) {
      // Only what changed. A message this index doesn't have is older than what it lists.
      const key = this.store.keyAt(path, uid);
      const before =
        key && this.store.message(key)?.locations.find((l) => l.folder === path && l.uid === uid);
      if (before) this.store.updateFlags(path, uid, flagsOf(change, before.flags));
      return;
    }
    this.storage.exec('DELETE FROM outlook_gone WHERE folder = ? AND uid = ?', path, uid);
    const { threadId, created } = this.store.upsertMessage({
      folder: path,
      uidValidity: 1,
      uid,
      flags: flagsOf(change),
      conversationId,
      headers: {
        messageId: normalizeMessageId(internetMessageId),
        inReplyTo: null,
        references: [],
        subject: subject ?? '',
        date: receivedDateTime ? Date.parse(receivedDateTime) : null,
      },
    });
    const folder = this.store.folder(path);
    const receives = folder?.system === 'INBOX' || folder?.labelId === folderLabelId(path);
    if (created && state !== 'new' && receives && !change.isDraft)
      this.store.recordNewMail(threadId);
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
