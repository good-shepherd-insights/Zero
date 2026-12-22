import type { ImapIndexStore, StoredLocation } from './imap-store';

/** Mail to move to the folder with label `to`. */
export interface Move {
  to: string;
  from: StoredLocation[];
}

/** Places mail is only taken from when asked for by name. */
const STAYS = new Set(['SENT', 'DRAFT', 'TRASH', 'SPAM']);

/** What a change of labels moves, for a mailbox where every message sits in one folder. */
export const planMoves = (
  store: ImapIndexStore,
  threadIds: string[],
  { addLabels, removeLabels }: { addLabels: string[]; removeLabels: string[] },
): Move[] => {
  const folderLabels = (labels: string[]) =>
    labels
      .map((label) => label.toUpperCase())
      .filter(
        (label) =>
          ['INBOX', 'SPAM', 'TRASH', 'ARCHIVE'].includes(label) ||
          store.folders().some((folder) => !folder.system && folder.labelId === label),
      );
  const [added] = folderLabels(addLabels);
  const removed = folderLabels(removeLabels);
  if (!added && !removed.length) return [];

  const labels = new Map(store.folders().map(({ path, labelId }) => [path, labelId]));
  const current = threadIds.flatMap((id) =>
    store.threadMessages(id).flatMap(({ locations, sent }) =>
      locations.map((location) => ({
        location,
        sent,
        label: labels.get(location.folder) ?? location.folder,
      })),
    ),
  );
  // Without a folder to go to: archive is leaving the inbox, un-spam and restore go back to it.
  const restores = removed.includes('SPAM') || removed.includes('TRASH');
  const to = added ?? (restores ? 'INBOX' : 'ARCHIVE');
  let from = current.filter(({ label }) => label !== to && !STAYS.has(label));
  if (added === 'TRASH' || added === 'SPAM') {
    // Trashing/reporting a conversation takes all of it wherever it is (the app always sends it
    // with INBOX removed, even for archived or snoozed mail), except drafts and your own replies,
    // which stay in Sent unless the whole thread is mail you sent.
    const sentOnly = current.every(({ label, sent }) => sent || ['SENT', 'DRAFT'].includes(label));
    from = current.filter(
      ({ label }) => label !== to && label !== 'DRAFT' && (sentOnly || label !== 'SENT'),
    );
  } else if (removed.length)
    from = current.filter(({ label }) => label !== to && removed.includes(label));
  else if (added === 'INBOX') {
    // Back to the inbox (unarchive, a snooze waking) takes the archived copies.
    const archived = from.filter(({ label }) => label === 'ARCHIVE');
    if (archived.length) from = archived;
  }
  // Restoring from Bin or Spam takes mail you sent back to Sent, not the Inbox.
  const own = to === 'INBOX' && restores ? from.filter(({ sent }) => sent) : [];
  return [
    { to: 'SENT', from: own.map(({ location }) => location) },
    { to, from: from.filter((mail) => !own.includes(mail)).map(({ location }) => location) },
  ].filter((move) => move.from.length);
};
