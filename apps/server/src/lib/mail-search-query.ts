/**
 * The app's Gmail-style search syntax, parsed once for every consumer: `field:value` terms,
 * "quoted phrases", plain words, `-term` / `NOT term`, `a OR b` (binds tighter than the
 * implicit AND), `( )` groups and `{ }` OR-groups.
 *
 * Evaluation is three-valued: a term the caller cannot decide is `null` (unknown), so a
 * query can be checked against partial data first and only completed when it matters.
 */

export type Tri = boolean | null;

export type QueryNode =
  | { kind: 'term'; value: string }
  | { kind: 'not'; node: QueryNode }
  | { kind: 'and' | 'or'; nodes: QueryNode[] };

type Token = '(' | ')' | '{' | '}' | 'OR' | 'AND' | 'NOT' | '-' | { term: string };

function tokenize(query: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < query.length) {
    const char = query[i]!;
    if (/\s/.test(char)) {
      i++;
      continue;
    }
    if (char === '(' || char === ')' || char === '{' || char === '}') {
      tokens.push(char);
      i++;
      continue;
    }
    if (char === '-' && i + 1 < query.length && !/\s/.test(query[i + 1]!)) {
      tokens.push('-');
      i++;
      continue;
    }
    let word = '';
    while (i < query.length) {
      const c = query[i]!;
      if (/\s/.test(c) || c === ')' || c === '{' || c === '}') break;
      if (c === '"') {
        const end = query.indexOf('"', i + 1);
        if (end === -1) throw new Error('Unterminated quote');
        word += query.slice(i, end + 1);
        i = end + 1;
        continue;
      }
      if (c === '(') {
        // `subject:(a b)` groups belong to the operator; a bare `(` starts a group.
        if (!word.endsWith(':')) break;
        let depth = 0;
        const start = i;
        for (; i < query.length; i++) {
          if (query[i] === '(') depth++;
          else if (query[i] === ')' && --depth === 0) break;
        }
        if (depth !== 0) throw new Error('Unbalanced parentheses');
        word += query.slice(start, ++i);
        continue;
      }
      word += c;
      i++;
    }
    if (!word) throw new Error(`Unexpected character ${char}`);
    if (word === 'OR' || word === 'AND' || word === 'NOT') tokens.push(word);
    else tokens.push({ term: word });
  }
  return tokens;
}

/** Parses a query into a tree. Throws on malformed input (unbalanced quotes or groups). */
export function parseSearchQuery(query: string): QueryNode {
  const tokens = tokenize(query);
  let pos = 0;
  const peek = () => tokens[pos];

  // Gmail binds OR tighter than (implicit) AND: `a b OR c` == `a (b OR c)`.
  function parseAnd(): QueryNode {
    const nodes: QueryNode[] = [];
    while (pos < tokens.length && peek() !== ')' && peek() !== '}') {
      if (peek() === 'AND') {
        pos++;
        continue;
      }
      nodes.push(parseOr());
    }
    return nodes.length === 1 ? nodes[0]! : { kind: 'and', nodes };
  }

  function parseOr(): QueryNode {
    const nodes = [parseUnary()];
    while (peek() === 'OR') {
      pos++;
      nodes.push(parseUnary());
    }
    return nodes.length === 1 ? nodes[0]! : { kind: 'or', nodes };
  }

  function parseUnary(): QueryNode {
    const token = tokens[pos++];
    if (token === undefined) throw new Error('Unexpected end of query');
    if (token === '-' || token === 'NOT') return { kind: 'not', node: parseUnary() };
    if (token === '(') {
      const node = parseAnd();
      if (tokens[pos++] !== ')') throw new Error('Expected )');
      return node;
    }
    if (token === '{') {
      const nodes: QueryNode[] = [];
      while (pos < tokens.length && peek() !== '}') {
        if (peek() === 'OR') {
          pos++;
          continue;
        }
        nodes.push(parseUnary());
      }
      if (tokens[pos++] !== '}') throw new Error('Expected }');
      return { kind: 'or', nodes };
    }
    if (typeof token === 'object') return { kind: 'term', value: token.term };
    throw new Error(`Unexpected token ${token}`);
  }

  const node = parseAnd();
  if (pos !== tokens.length) throw new Error('Unexpected trailing tokens');
  return node;
}

/**
 * Like parseSearchQuery, but never throws: malformed input (unbalanced quotes or groups, a
 * dangling OR / NOT) is searched as its plain words, without operators, groups or negation.
 */
export function parseSearchQueryLenient(query: string): QueryNode {
  try {
    return parseSearchQuery(query);
  } catch {
    const nodes = query
      .replace(/["(){}]/g, ' ')
      .split(/\s+/)
      .map((word) => word.replace(/^-+/, ''))
      .filter((word) => word && word !== 'AND' && word !== 'OR' && word !== 'NOT')
      .map((value): QueryNode => ({ kind: 'term', value }));
    return nodes.length === 1 ? nodes[0]! : { kind: 'and', nodes };
  }
}

/** Three-valued evaluation; `resolve` decides each term (null = unknown). */
export function evaluateSearchQuery(node: QueryNode, resolve: (term: string) => Tri): Tri {
  switch (node.kind) {
    case 'term':
      return resolve(node.value);
    case 'not': {
      const value = evaluateSearchQuery(node.node, resolve);
      return value === null ? null : !value;
    }
    case 'and': {
      let result: Tri = true;
      for (const child of node.nodes) {
        const value = evaluateSearchQuery(child, resolve);
        if (value === false) return false;
        if (value === null) result = null;
      }
      return result;
    }
    case 'or': {
      let result: Tri = false;
      for (const child of node.nodes) {
        const value = evaluateSearchQuery(child, resolve);
        if (value === true) return true;
        if (value === null) result = null;
      }
      return result;
    }
  }
}

/** Every term of a query, lowercased. */
export const searchQueryTerms = (node: QueryNode): string[] =>
  node.kind === 'term'
    ? [node.value.toLowerCase()]
    : node.kind === 'not'
      ? searchQueryTerms(node.node)
      : node.nodes.flatMap(searchQueryTerms);

/**
 * Splits a term into its operator (lowercased; null for a plain word or phrase) and the words
 * it must contain: `"a b"` is one phrase, `(a b)` is two words that must all appear.
 */
export function splitSearchTerm(term: string): { field: string | null; words: string[] } {
  const match = /^([a-z_]+):(.*)$/i.exec(term);
  const field = match ? match[1]!.toLowerCase() : null;
  const value = match ? match[2]! : term;
  const group = /^\((.*)\)$/.exec(value);
  const words = group ? (group[1]!.match(/"[^"]*"|\S+/g) ?? []).map(unquote) : [unquote(value)];
  return { field, words: words.filter(Boolean) };
}

const unquote = (value: string) => value.replace(/^"(.*)"$/, '$1');

/** `after:` / `before:` value (YYYY/MM/DD, YYYY-MM-DD or anything Date.parse reads), as UTC. */
export const parseSearchDate = (value: string) => {
  const normalized = value.replace(/\//g, '-');
  const parsed = Date.parse(
    /^\d{4}-\d{1,2}-\d{1,2}$/.test(normalized) ? `${normalized}T00:00:00Z` : normalized,
  );
  return Number.isFinite(parsed) ? new Date(parsed) : null;
};

/** `newer_than:` / `older_than:` value (`7d`, `2m`, `1y`) as the moment it points back to. */
export const relativeSearchDate = (value: string, now = Date.now()) => {
  const match = /^(\d+)([dmy])$/i.exec(value);
  if (!match) return null;
  const amount = Number(match[1]);
  const unit = match[2]!.toLowerCase();
  const days = unit === 'd' ? amount : unit === 'm' ? amount * 30 : amount * 365;
  return new Date(now - days * 86_400_000);
};

/** What is known about one message for matching; an address field left undefined is unknown. */
export interface SearchableMessage {
  /** Epoch milliseconds. */
  date: number;
  subject: string;
  /** Header text, e.g. `Ann <ann@x.test>`, or just the address when that is all that is known. */
  from?: string;
  to?: string;
  cc?: string;
  bcc?: string;
  hasAttachment?: boolean;
}

const contains = (haystack: string, words: string[]) => {
  const text = haystack.toLowerCase();
  return words.every((word) => text.includes(word.toLowerCase()));
};

/**
 * Decides one non-label term against a message: from:/to:/cc:/bcc:/subject: (substring,
 * case-insensitive), has:attachment, after:/before:/newer_than:/older_than:, and plain words
 * or phrases (subject or sender). Null when the message lacks the field or the term is unsupported.
 */
export function matchSearchTerm(term: string, message: SearchableMessage, now = Date.now()): Tri {
  const { field, words } = splitSearchTerm(term);
  if (!words.length) return null;
  switch (field) {
    case null:
      if (contains(message.subject, words)) return true;
      return message.from === undefined ? null : contains(message.from, words);
    case 'subject':
      return contains(message.subject, words);
    case 'from':
    case 'to':
    case 'cc':
    case 'bcc': {
      const value = message[field];
      return value === undefined ? null : contains(value, words);
    }
    case 'has':
      return words[0]!.toLowerCase() === 'attachment' ? (message.hasAttachment ?? null) : null;
    case 'after':
    case 'before':
    case 'newer_than':
    case 'older_than': {
      const relative = field === 'newer_than' || field === 'older_than';
      const date = relative ? relativeSearchDate(words[0]!, now) : parseSearchDate(words[0]!);
      if (!date) return null;
      return field === 'after' || field === 'newer_than'
        ? message.date >= date.getTime()
        : message.date < date.getTime();
    }
    default:
      return null;
  }
}
