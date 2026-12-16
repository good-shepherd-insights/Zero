/**
 * Gmail search results reflect provider state, which trails locally queued label
 * mutations (see MailLabelStore intents) by at least the outbox dispatch delay.
 * This module evaluates the label-only parts of a Gmail query against local,
 * intent-overlaid labels so threads that can no longer match are dropped
 * immediately (e.g. a thread marked read disappearing from an `is:unread` view).
 *
 * Evaluation is three-valued: terms that cannot be decided from labels alone
 * (from:, subject:, free text, ...) are unknown. A thread is only excluded when
 * the query is definitely false for every one of its messages, so unknown terms
 * always defer to the provider's verdict.
 */
import {
  evaluateSearchQuery,
  parseSearchQuery,
  searchQueryTerms,
  type QueryNode,
  type Tri,
} from './mail-search-query';

const LABEL_TERMS: Record<string, { label: string; present: boolean }> = {
  'is:unread': { label: 'UNREAD', present: true },
  'is:read': { label: 'UNREAD', present: false },
  'is:starred': { label: 'STARRED', present: true },
  'is:important': { label: 'IMPORTANT', present: true },
  'is:sent': { label: 'SENT', present: true },
  'in:sent': { label: 'SENT', present: true },
  'is:draft': { label: 'DRAFT', present: true },
  'in:draft': { label: 'DRAFT', present: true },
  'in:drafts': { label: 'DRAFT', present: true },
  'in:inbox': { label: 'INBOX', present: true },
  'in:spam': { label: 'SPAM', present: true },
  'in:trash': { label: 'TRASH', present: true },
};

export type TermMap = Record<string, { label: string; present: boolean } | false>;

/** Resolves a term from a message's labels; terms outside `terms` are unknown. */
export const byLabels =
  (labels: Set<string>, terms: TermMap = LABEL_TERMS) =>
  (value: string): Tri => {
    const term = terms[value.toLowerCase()];
    if (term === false) return false;
    return term ? labels.has(term.label) === term.present : null;
  };

/**
 * Returns a predicate that reports whether a thread (given the effective labels
 * of each of its messages) may still match `query`. Returns undefined when the
 * query cannot be parsed, in which case callers should trust the provider.
 */
export function compileLabelMatcher(
  query: string,
): ((messages: string[][]) => boolean) | undefined {
  let node: QueryNode;
  try {
    node = parseSearchQuery(query);
  } catch {
    return undefined;
  }
  return (messages) =>
    !messages.length ||
    messages.some((labels) => evaluateSearchQuery(node, byLabels(new Set(labels))) !== false);
}

/**
 * For providers that keep a full local label index (IMAP): compiles a query whose every term
 * is in `terms` into an exact per-message predicate. A term mapped to `false` is treated as
 * never matching. Returns undefined when any term needs the provider (from:, free text, ...).
 */
export function compileLocalLabelQuery(
  query: string,
  terms: TermMap,
): ((labels: Set<string>) => boolean) | undefined {
  let node: QueryNode;
  try {
    node = parseSearchQuery(query);
  } catch {
    return undefined;
  }
  if (!searchQueryTerms(node).every((value) => value in terms)) return undefined;
  return (labels) => evaluateSearchQuery(node, byLabels(labels, terms)) === true;
}
