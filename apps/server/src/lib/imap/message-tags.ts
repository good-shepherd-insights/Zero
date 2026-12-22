import type { ImapIndexStore, StoredMessage } from './imap-store';
import { CATEGORY_LABELS } from './categorize';
import { keywordLabelId } from './keywords';

/** IMAP flags and keywords compare case-insensitively (RFC 3501). */
export const hasFlag = (flags: string[], flag: string) =>
  flags.some((value) => value.toLowerCase() === flag.toLowerCase());

/**
 * Gmail-style labels for a message in an ImapIndexStore: its folders' labels, flags
 * (UNREAD/STARRED/IMPORTANT/DRAFT), keyword tags and inbox category. Shared by every driver
 * that keeps its index in ImapIndexStore.
 */
export const messageTags = (
  store: ImapIndexStore,
  message: Pick<StoredMessage, 'locations' | 'category' | 'threadCategory'>,
) => {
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

/** Query terms answered exactly from the local index (labels = folders + flags). */
export const LOCAL_LABEL_TERMS = {
  'is:unread': { label: 'UNREAD', present: true },
  'is:read': { label: 'UNREAD', present: false },
  'is:starred': { label: 'STARRED', present: true },
  'is:unstarred': { label: 'STARRED', present: false },
  'is:important': { label: 'IMPORTANT', present: true },
  'is:sent': { label: 'SENT', present: true },
  'in:sent': { label: 'SENT', present: true },
  'is:draft': { label: 'DRAFT', present: true },
  'in:draft': { label: 'DRAFT', present: true },
  'in:drafts': { label: 'DRAFT', present: true },
  'is:inbox': { label: 'INBOX', present: true },
  'in:inbox': { label: 'INBOX', present: true },
  'in:spam': { label: 'SPAM', present: true },
  'is:spam': { label: 'SPAM', present: true },
  'in:trash': { label: 'TRASH', present: true },
  'in:bin': { label: 'TRASH', present: true },
  'in:archive': { label: 'ARCHIVE', present: true },
  // Inbox categories (see ./categorize.ts).
  'is:personal': { label: 'CATEGORY_PERSONAL', present: true },
  'is:promotions': { label: 'CATEGORY_PROMOTIONS', present: true },
  'is:updates': { label: 'CATEGORY_UPDATES', present: true },
  'category:primary': { label: 'CATEGORY_PERSONAL', present: true },
  'category:personal': { label: 'CATEGORY_PERSONAL', present: true },
  'category:promotions': { label: 'CATEGORY_PROMOTIONS', present: true },
  'category:updates': { label: 'CATEGORY_UPDATES', present: true },
  'category:social': { label: 'CATEGORY_SOCIAL', present: true },
  'category:forums': { label: 'CATEGORY_FORUMS', present: true },
  // Self-addressed mail is deduplicated into INBOX, so `is:sent to:me` adds nothing.
  'to:me': false,
} as const;
