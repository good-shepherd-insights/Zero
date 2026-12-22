/**
 * Splits the app's search (mail-search-query) in two: the words Microsoft Graph's $search finds,
 * and a check of everything else (labels, dates, what must not be there) on each message it found.
 */
import {
  evaluateSearchQuery,
  matchSearchTerm,
  parseSearchDate,
  parseSearchQueryLenient,
  relativeSearchDate,
  splitSearchTerm,
  type QueryNode,
  type Tri,
} from '../mail-search-query';
import type { Message, Recipient } from '@microsoft/microsoft-graph-types';
import { LOCAL_LABEL_TERMS } from '../imap/message-tags';
import { byLabels } from '../mail-search-overlay';

export interface OutlookSearch {
  /** What `in:` or `label:` names, when the whole search is about it. */
  folder?: string;
  /** For $search, or none: then the search is a period (epoch ms) of the folder. */
  text?: string;
  after?: number;
  before?: number;
  /** `labelId`: the label a name stands for. False only for a message that does not belong. */
  matches(
    message: Message,
    labels: Set<string>,
    labelId: (name: string) => string | undefined,
  ): boolean;
}

/** What the check reads of a message. */
export const SEARCH_FIELDS = 'from,toRecipients,ccRecipients,bccRecipients,hasAttachments';

const TEXT_FIELDS = new Set(['from', 'to', 'cc', 'bcc', 'subject']);

/** Letters and digits as Graph's words; nothing in them can be read as search syntax. */
const plainWords = (text: string) =>
  text
    .replace(/[^\p{L}\p{N}@._+'-]+/gu, ' ')
    .split(' ')
    .map((word) => word.replace(/^[-+.']+/, ''))
    .filter(Boolean)
    .map((word) => (/^(AND|OR|NOT|NEAR|ONEAR|XRANK)$/.test(word) ? word.toLowerCase() : word));

const joined = (parts: string[], operator: 'AND' | 'OR') =>
  parts.length > 1 ? `(${parts.join(` ${operator} `)})` : parts[0];

const termText = (term: string) => {
  const { field, words } = splitSearchTerm(term);
  if (field === 'has' && words[0]?.toLowerCase() === 'attachment') return 'hasAttachments:true';
  if (field !== null && !TEXT_FIELDS.has(field)) return undefined;
  const plain = words.flatMap(plainWords);
  return joined(
    plain.map((word) => (field ? `${field}:${word}` : word)),
    'AND',
  );
};

/** Whether Graph alone can answer all of `node`. */
const isText = (node: QueryNode): boolean =>
  node.kind === 'term'
    ? termText(node.value) !== undefined
    : node.kind !== 'not' && node.nodes.every(isText);

const textOf = (node: QueryNode): string | undefined => {
  if (node.kind === 'term') return termText(node.value);
  if (node.kind === 'not') return undefined;
  const parts = node.nodes.map(textOf).filter((part) => part !== undefined);
  if (node.kind === 'and') return joined(parts, 'AND');
  if (parts.length && !node.nodes.every(isText))
    // The app says that the search failed; this is for the log.
    throw new Error('Search not supported by Outlook: words OR labels');
  return joined(parts, 'OR');
};

const person = (recipient?: Recipient | null) =>
  `${recipient?.emailAddress?.name ?? ''} <${recipient?.emailAddress?.address ?? ''}>`;

export const translateOutlookSearch = (query: string): OutlookSearch => {
  const node = parseSearchQueryLenient(query);
  const always = (node.kind === 'and' ? node.nodes : [node])
    .filter((part) => part.kind === 'term')
    .map((part) => splitSearchTerm(part.value));
  const times = (...fields: string[]) =>
    always.flatMap(({ field, words }) => {
      if (!field || !fields.includes(field) || !words[0]) return [];
      const read = field.endsWith('_than') ? relativeSearchDate : parseSearchDate;
      return read(words[0])?.getTime() ?? [];
    });
  const after = times('after', 'newer_than');
  const before = times('before', 'older_than');
  // In brackets as a whole, or a single word.
  const text = textOf(node)?.replace(/^\((.*)\)$/s, '$1');
  return {
    folder: always.find(({ field }) => field === 'in' || field === 'label')?.words[0],
    text,
    ...(after.length && { after: Math.max(...after) }),
    ...(before.length && { before: Math.min(...before) }),
    matches(message, labels, labelId) {
      const byLabel = byLabels(labels, LOCAL_LABEL_TERMS);
      const searchable = {
        date: Date.parse(message.receivedDateTime ?? ''),
        subject: message.subject ?? '',
        from: person(message.from),
        to: message.toRecipients?.map(person).join(),
        cc: message.ccRecipients?.map(person).join(),
        bcc: message.bccRecipients?.map(person).join(),
        hasAttachment: !!message.hasAttachments,
      };
      const decide = (term: string): Tri => {
        const { field, words } = splitSearchTerm(term);
        if (field === 'in' || field === 'label') {
          const id = labelId(words[0] ?? '');
          return !!id && labels.has(id);
        }
        const known = byLabel(term) ?? matchSearchTerm(term, searchable);
        // Graph also looks where this can't: in the text, and at other forms of a name.
        const partial = field === null || TEXT_FIELDS.has(field);
        return partial ? known || null : known;
      };
      return evaluateSearchQuery(node, decide) !== false;
    },
  };
};
