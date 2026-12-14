import { keywordLabelId } from './keywords';
import { CATEGORY_LABELS } from './categorize';
import type { ImapIndexStore, StoredMessage } from './imap-store';

const hasFlag = (flags: string[], flag: string) =>
  flags.some((value) => value.toLowerCase() === flag.toLowerCase());

/**
 * Gmail-style labels for a message in an ImapIndexStore: its folders' labels, flags
 * (UNREAD/STARRED/IMPORTANT/DRAFT), keyword tags and inbox category. Shared by every driver
 * that keeps its index in ImapIndexStore.
 */
export const messageTags = (store: ImapIndexStore, message: StoredMessage) => {
  const tags = new Set<string>();
  const keywords = new Map<string, string>();
  let seen = false;
  let draft = false;
  for (const location of message.locations) {
    const label = store.folder(location.folder)?.labelId ?? location.folder;
    tags.add(label);
    if (hasFlag(location.flags, '\\Seen')) seen = true;
    if (hasFlag(location.flags, '\\Flagged')) tags.add('STARRED');
    if (hasFlag(location.flags, '$Important')) tags.add('IMPORTANT');
    if (hasFlag(location.flags, '\\Draft') || label === 'DRAFT') draft = true;
    for (const flag of location.flags) {
      if (flag.startsWith('\\')) continue;
      const registered = store.keywordLabel(flag);
      if (registered) keywords.set(keywordLabelId(registered.keyword), registered.name);
    }
  }
  if (draft) tags.add('DRAFT');
  // Drafts and sent copies are never "unread", and have no inbox category.
  const unread = !seen && !draft && !tags.has('SENT');
  if (unread) tags.add('UNREAD');
  const category = message.threadCategory ?? message.category;
  if (category && !draft && !tags.has('SENT')) tags.add(CATEGORY_LABELS[category]);
  return {
    unread,
    draft,
    tags: [
      ...[...tags].map((id) => ({
        id,
        name: id,
        type: id.startsWith('F_') ? 'user' : 'system',
      })),
      ...[...keywords].map(([id, name]) => ({ id, name, type: 'user' })),
    ],
  };
};
