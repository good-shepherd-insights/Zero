/**
 * Translates the app's Gmail-style search queries into IMAP SEARCH criteria (RFC 3501 §6.4.4).
 *
 * Supported: free text and "phrases" (TEXT), from:/to:/cc:/bcc:/subject:, is:unread/read/
 * starred/unstarred/important, has:attachment, after:/before:/newer_than:/older_than:, in:/label:
 * (selects the folder), -term / NOT term, `a OR b`, and ( ) / { } groups, as parsed by
 * mail-search-query. Operators with no IMAP equivalent (category:, is:personal, ...) are
 * ignored rather than failing the search.
 */
import {
  parseSearchDate,
  parseSearchQuery,
  relativeSearchDate,
  splitSearchTerm,
  type QueryNode,
} from '../mail-search-query';
import { formatSearchDate } from './client';
import type { CommandArg } from './client';

export interface TranslatedSearch {
  /** Folder label from in:/label:, e.g. `INBOX`, `SENT`, or a user label name. */
  folder?: string;
  criteria: CommandArg[];
  /** True when the query only had unsupported operators. */
  empty: boolean;
}

const FOLDER_ALIASES: Record<string, string> = {
  inbox: 'INBOX',
  sent: 'SENT',
  draft: 'DRAFT',
  drafts: 'DRAFT',
  spam: 'SPAM',
  junk: 'SPAM',
  trash: 'TRASH',
  bin: 'TRASH',
  archive: 'ARCHIVE',
};

/** One query term -> IMAP criteria (or null when unsupported). */
const termCriteria = (term: string, out: { folder?: string }): CommandArg[] | null => {
  const { field, words } = splitSearchTerm(term);
  if (!words.length) return null;
  if (field === null) return words.flatMap((word) => ['TEXT', { quoted: word }]);
  if (['from', 'to', 'cc', 'bcc', 'subject'].includes(field))
    return words.flatMap((word) => [field.toUpperCase(), { quoted: word }]);
  // The other operators take one value, not a `(a b)` group.
  const value = words.length === 1 ? words[0]! : '';
  if (!value) return null;
  switch (field) {
    case 'is':
      switch (value.toLowerCase()) {
        case 'unread':
          return ['UNSEEN'];
        case 'read':
          return ['SEEN'];
        case 'starred':
          return ['FLAGGED'];
        case 'unstarred':
          return ['UNFLAGGED'];
        // The driver stores IMPORTANT as the $Important keyword.
        case 'important':
          return ['KEYWORD', '$Important'];
        case 'draft':
          return ['DRAFT'];
        case 'inbox':
          out.folder = 'INBOX';
          return [];
        default:
          return null;
      }
    case 'has':
      return value.toLowerCase() === 'attachment'
        ? ['HEADER', { quoted: 'Content-Type' }, { quoted: 'multipart/mixed' }]
        : null;
    case 'after': {
      const date = parseSearchDate(value);
      return date ? ['SINCE', formatSearchDate(date)] : null;
    }
    case 'before': {
      const date = parseSearchDate(value);
      return date ? ['BEFORE', formatSearchDate(date)] : null;
    }
    case 'newer_than': {
      const date = relativeSearchDate(value);
      return date ? ['SINCE', formatSearchDate(date)] : null;
    }
    case 'older_than': {
      const date = relativeSearchDate(value);
      return date ? ['BEFORE', formatSearchDate(date)] : null;
    }
    case 'in':
    case 'label':
      out.folder = FOLDER_ALIASES[value.toLowerCase()] ?? value;
      return [];
    default:
      return null;
  }
};

/** A tree node -> IMAP criteria; null when nothing in it is supported. */
const nodeCriteria = (node: QueryNode, out: { folder?: string }): CommandArg[] | null => {
  switch (node.kind) {
    case 'term':
      return termCriteria(node.value, out);
    case 'not': {
      // `-in:spam` / `NOT is:inbox` can't pick a folder; ignore rather than invert it.
      const inner = nodeCriteria(node.node, {});
      return inner?.length ? ['NOT', inner.length === 1 ? inner[0]! : inner] : null;
    }
    case 'and': {
      const parts = node.nodes.map((child) => nodeCriteria(child, out)).filter((c) => !!c);
      return parts.length ? parts.flat() : null;
    }
    case 'or': {
      // IMAP OR takes two keys: fold left. Unsupported or folder-only branches drop out.
      const parts = node.nodes
        .map((child) => nodeCriteria(child, out))
        .filter((c): c is CommandArg[] => !!c?.length);
      if (!parts.length) return null;
      return parts.slice(1).reduce<CommandArg[]>((left, right) => ['OR', left, right], parts[0]!);
    }
  }
};

export const translateSearch = (query: string): TranslatedSearch => {
  let node: QueryNode;
  try {
    node = parseSearchQuery(query);
  } catch {
    // Malformed (unbalanced quotes or groups, a dangling OR): search the words.
    node = parseSearchQuery(query.replace(/["(){}]/g, ' ').replace(/\b(?:AND|OR|NOT)\b/g, ' '));
  }
  const out: { folder?: string } = {};
  const criteria = nodeCriteria(node, out) ?? [];
  return {
    folder: out.folder,
    criteria: criteria.length ? criteria : ['ALL'],
    empty: !criteria.length,
  };
};
