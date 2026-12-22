/**
 * A hosted mailbox's search as one SQL condition over its index (ImapIndexStore, `imap_messages
 * m`), so the database finds the matching messages instead of the driver reading every thread.
 * It answers exactly what the driver's in-memory matcher answers (mail-search-query,
 * message-tags); a term it can't express returns null, and the driver falls back to that matcher,
 * which also names operators it couldn't apply.
 *
 * shortcut: words match with SQLite's ASCII-only lower(), so non-ASCII capitals match only in the
 * same case; plain-word search still reads every message. Move to an FTS5 table if mailboxes grow
 * past what one scan per search allows.
 */
import {
  relativeSearchDate,
  parseSearchDate,
  splitSearchTerm,
  type QueryNode,
} from '../mail-search-query';
import { LOCAL_LABEL_TERMS } from '../imap/message-tags';
import { keywordFromLabelId } from '../imap/keywords';
import { ftsQuery } from '../imap/imap-store';

type Sql = { sql: string; params: (string | number)[] };

/** What the condition needs to know about the mailbox. */
interface SearchContext {
  /** The mailbox's own addresses: a Sent or Drafts copy is from one of them, not known which. */
  ownAddresses: string;
  /** Every message has to/cc/bcc/has:attachment indexed (the search backfill is complete). */
  indexed: boolean;
  /** Every message is in the keyword index: plain words match the body too. */
  fullText: boolean;
  now: number;
}

const sql = (text: string, ...params: (string | number)[]): Sql => ({ sql: text, params });

const join = (parts: Sql[], op: 'AND' | 'OR'): Sql => ({
  sql: `(${parts.map((part) => part.sql).join(` ${op} `)})`,
  params: parts.flatMap((part) => part.params),
});

const not = (inner: Sql) => sql(`NOT (${inner.sql})`, ...inner.params);

/** A location of the message whose own condition (over `l`) holds. */
const anyLocation = (condition: Sql) =>
  sql(
    `EXISTS (SELECT 1 FROM imap_locations l WHERE l.key = m.key AND ${condition.sql})`,
    ...condition.params,
  );
const folderIs = (label: string) =>
  sql(`COALESCE((SELECT label_id FROM imap_folders WHERE path = l.folder), l.folder) = ?`, label);
const flagIs = (flag: string) =>
  sql(`EXISTS (SELECT 1 FROM json_each(l.flags) f WHERE lower(f.value) = ?)`, flag.toLowerCase());

/** Whether the message carries `label`, as messageTags derives it; null when not expressible. */
const hasLabel = (label: string): Sql | null => {
  const draft = anyLocation(join([flagIs('\\Draft'), folderIs('DRAFT')], 'OR'));
  switch (label) {
    case 'STARRED':
      return anyLocation(flagIs('\\Flagged'));
    case 'IMPORTANT':
      return anyLocation(flagIs('$Important'));
    case 'DRAFT':
      return draft;
    case 'UNREAD':
      return join(
        [not(anyLocation(flagIs('\\Seen'))), not(draft), not(anyLocation(folderIs('SENT')))],
        'AND',
      );
    case 'INBOX':
    case 'SENT':
    case 'SPAM':
    case 'TRASH':
    case 'ARCHIVE':
      return anyLocation(folderIs(label));
  }
  const keyword = keywordFromLabelId(label);
  // Only registered keywords are labels.
  return keyword
    ? join(
        [
          anyLocation(flagIs(keyword)),
          sql('EXISTS (SELECT 1 FROM imap_keyword_labels WHERE keyword = ?)', keyword),
        ],
        'AND',
      )
    : null;
};

/** Every word is in `text`, case-insensitively (mail-search-query `contains`). */
const contains = (text: Sql, words: string[]) =>
  join(
    words.map((word) =>
      sql(`instr(lower(${text.sql}), ?) > 0`, ...text.params, word.toLowerCase()),
    ),
    'AND',
  );

const term = (value: string, context: SearchContext): Sql | null => {
  const label = LOCAL_LABEL_TERMS[value.toLowerCase() as keyof typeof LOCAL_LABEL_TERMS];
  if (label === false) return sql('0');
  if (label) {
    const has = hasLabel(label.label);
    return has && (label.present ? has : not(has));
  }
  const { field, words } = splitSearchTerm(value);
  if (!words.length) return null;
  const subject = sql('m.subject');
  // A message with no indexed sender is from this mailbox when it is a Sent or Drafts copy.
  const own = anyLocation(join([folderIs('SENT'), folderIs('DRAFT')], 'OR'));
  const from = sql(
    `COALESCE(m.sender, CASE WHEN ${own.sql} THEN ? ELSE '' END)`,
    ...own.params,
    context.ownAddresses,
  );
  switch (field) {
    case null:
      return context.fullText
        ? sql('m.key IN (SELECT key FROM mail_fts WHERE mail_fts MATCH ?)', ftsQuery(words))
        : join([contains(subject, words), contains(from, words)], 'OR');
    case 'subject':
      return contains(subject, words);
    case 'from':
      return contains(from, words);
    case 'to':
    case 'cc':
    case 'bcc':
      return context.indexed ? contains(sql(`m.${field}_addrs`), words) : null;
    case 'has':
      return context.indexed && words[0]!.toLowerCase() === 'attachment'
        ? sql('m.has_attachment = 1')
        : null;
    case 'after':
    case 'before':
    case 'newer_than':
    case 'older_than': {
      const relative = field === 'newer_than' || field === 'older_than';
      const date = relative
        ? relativeSearchDate(words[0]!, context.now)
        : parseSearchDate(words[0]!);
      if (!date) return null;
      return sql(
        field === 'after' || field === 'newer_than' ? 'm.date >= ?' : 'm.date < ?',
        date.getTime(),
      );
    }
    default:
      return null;
  }
};

const compile = (node: QueryNode, context: SearchContext): Sql | null => {
  if (node.kind === 'term') return term(node.value, context);
  if (node.kind === 'not') {
    const inner = compile(node.node, context);
    return inner && not(inner);
  }
  const parts = node.nodes.map((child) => compile(child, context));
  if (parts.some((part) => !part)) return null;
  return parts.length
    ? join(parts as Sql[], node.kind === 'and' ? 'AND' : 'OR')
    : sql(node.kind === 'and' ? '1' : '0');
};

/** The condition for messages with every label in `labelIds` that match `node`, or null. */
export const hostedSearchSql = (
  node: QueryNode,
  labelIds: string[],
  context: SearchContext,
): Sql | null => {
  const labels = labelIds.map(hasLabel);
  const query = compile(node, context);
  if (!query || labels.some((label) => !label)) return null;
  return join([...(labels as Sql[]), query], 'AND');
};
