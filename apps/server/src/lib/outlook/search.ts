/**
 * Splits the app's search (mail-search-query) in two: the words Microsoft Graph's $search finds,
 * and a check of everything else (labels and dates) on each message it found.
 */
import {
  evaluateSearchQuery,
  matchSearchTerm,
  parseSearchDate,
  parseSearchQueryLenient,
  relativeSearchDate,
  searchQueryTerms,
  splitSearchTerm,
  type QueryNode,
  type Tri,
} from '../mail-search-query';
import type { Message } from '@microsoft/microsoft-graph-types';
import { LOCAL_LABEL_TERMS } from '../imap/message-tags';
import { byLabels } from '../mail-search-overlay';

export interface OutlookSearch {
  /** What `in:` or `label:` names, when the whole search is about it. */
  folder?: string;
  /** For $search, or none: then the search is a period (epoch ms) of the folder. */
  text?: string;
  after?: number;
  before?: number;
  /** Operators that nothing here can apply. Messages they would decide are left out. */
  ignoredOperators: string[];
  /** They decide every message. */
  hopeless: boolean;
  /** Words and labels in one OR or NOT: Graph finds the words, but only the app knows the labels. */
  unsupported: boolean;
  /** Whether a message Graph found belongs. `labelId`: the label a name stands for. */
  matches(
    message: Message,
    labels: Set<string>,
    labelId: (name: string) => string | undefined,
  ): boolean;
}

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
    : node.kind === 'not'
      ? node.node.kind !== 'not' && isText(node.node)
      : node.nodes.every(isText);

const textOf = (node: QueryNode): string | undefined => {
  if (node.kind === 'term') return termText(node.value);
  if (node.kind === 'and') {
    const parts = node.nodes.map((part) => ({ not: part.kind === 'not', text: textOf(part) }));
    const texts = (not: boolean) =>
      parts.flatMap((part) => (part.not === not && part.text ? [part.text] : []));
    // As in Microsoft's examples: `a AND b NOT c`.
    const all = [joined(texts(false), 'AND'), ...texts(true)].filter((part) => part !== undefined);
    return all.length > 1 ? `(${all.join(' ')})` : all[0];
  }
  if (!isText(node)) return undefined;
  return node.kind === 'not'
    ? `NOT ${textOf(node.node)}`
    : joined(node.nodes.map(textOf) as string[], 'OR');
};

const isUnsupported = (node: QueryNode): boolean =>
  node.kind === 'and'
    ? node.nodes.some(isUnsupported)
    : !isText(node) && searchQueryTerms(node).some((term) => termText(term) !== undefined);

/** What Graph does not answer of `node`: undefined when that is nothing. */
const restOf = (node: QueryNode): QueryNode | undefined => {
  if (isText(node)) return undefined;
  if (node.kind !== 'and') return node;
  return { kind: 'and', nodes: node.nodes.map(restOf).filter((part) => part !== undefined) };
};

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
  const rest = restOf(node);
  const decide = (
    term: string,
    labels: Set<string>,
    labelId: (name: string) => string | undefined,
    date: number,
  ): Tri => {
    const { field, words } = splitSearchTerm(term);
    if (field === 'in' || field === 'label') {
      const id = labelId(words[0] ?? '');
      return !!id && labels.has(id);
    }
    // One without a word in it, or it would be Graph's.
    if (field === null || TEXT_FIELDS.has(field)) return null;
    return (
      byLabels(labels, LOCAL_LABEL_TERMS)(term) ?? matchSearchTerm(term, { date, subject: '' })
    );
  };
  const isUnknown = (term: string) => decide(term, new Set(), () => undefined, 0) === null;
  const parts = !rest ? [] : rest.kind === 'and' ? rest.nodes : [rest];
  const unknown = parts.flatMap(searchQueryTerms).filter(isUnknown);
  return {
    folder: always.find(({ field }) => field === 'in' || field === 'label')?.words[0],
    text,
    ...(after.length && { after: Math.max(...after) }),
    ...(before.length && { before: Math.min(...before) }),
    ignoredOperators: [...new Set(unknown.map((term) => splitSearchTerm(term).field ?? 'text'))],
    unsupported: isUnsupported(node),
    hopeless: parts.some((part) => searchQueryTerms(part).every(isUnknown)),
    matches: (message, labels, labelId) =>
      !rest ||
      evaluateSearchQuery(rest, (term) =>
        decide(term, labels, labelId, Date.parse(message.receivedDateTime ?? '')),
      ) === true,
  };
};
