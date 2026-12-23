import { getToolOrDynamicToolName, isToolUIPart, type FileUIPart, type UIMessage } from 'ai';
import { Tools } from '../../types/tools';
import { m } from '@/paraglide/messages';

/** Chat messages as `useAgentChat` gives them, and the helpers the chat kit renders them with. */

export type ChatMessage = UIMessage;
export type ChatAttachment = FileUIPart;
export type ChatPart = UIMessage['parts'][number];
type ToolPart = Extract<ChatPart, { toolCallId: string }>;

export type AIStatus = 'thinking' | 'complete' | 'error';

export type ToolCall = {
  toolName: string;
  toolCallId: string;
  status: AIStatus;
  args: unknown;
  result: unknown;
};

export const isTextPart = (
  part: ChatPart | undefined,
): part is Extract<ChatPart, { type: 'text' }> => part?.type === 'text';

export const isReasoningPart = (
  part: ChatPart | undefined,
): part is Extract<ChatPart, { type: 'reasoning' }> => part?.type === 'reasoning';

export const isFilePart = (part: ChatPart): part is FileUIPart => part.type === 'file';

export const isToolPart = (part: ChatPart | undefined): part is ToolPart =>
  !!part && isToolUIPart(part);

/** A call still waiting for its result once the turn is over is reported as an error. */
export function toToolCall(part: ToolPart, isLoading: boolean): ToolCall {
  const done = part.state === 'output-available';
  const failed = part.state === 'output-error' || part.state === 'output-denied';
  return {
    toolName: getToolOrDynamicToolName(part),
    toolCallId: part.toolCallId,
    status: done ? 'complete' : failed || !isLoading ? 'error' : 'thinking',
    args: part.input,
    result: done ? part.output : undefined,
  };
}

export type Approval = { id: string; state: 'waiting' | 'running' | 'done' | 'denied' | 'failed' };

const APPROVAL_STATES: Partial<Record<ToolPart['state'], Approval['state']>> = {
  'approval-requested': 'waiting',
  'approval-responded': 'running',
  'output-available': 'done',
  'output-denied': 'denied',
  'output-error': 'failed',
};

/** Where a call that asked the user's approval stands; undefined for one that never asked. */
export function toApproval(part: ToolPart): Approval | undefined {
  const state = APPROVAL_STATES[part.state];
  return part.approval && state ? { id: part.approval.id, state } : undefined;
}

/** Tools that render real UI (a card) once they have a result. */
export const DISPLAY_TOOL_NAMES = new Set<string>([
  Tools.GetThread,
  Tools.GetUserLabels,
  Tools.ComposeEmail,
]);

/** A send whose email its hours or limits hold: not sent, at least not to everyone. */
export const waitsToSend = ({ result }: ToolCall) =>
  !!(result as { waitingUntil?: string } | undefined)?.waitingUntil;

type ToolLabels = { loading: () => string; done: (call: ToolCall) => string };

/** 'unknown' picks the wording without a number. */
const count = (value: unknown) => (Array.isArray(value) ? value.length : 'unknown');
const threadIdCount = (args: unknown) =>
  count((args as { threadIds?: unknown } | undefined)?.threadIds);

const TOOL_LABELS: Record<string, ToolLabels> = {
  [Tools.InboxRag]: {
    loading: m['chat.tools.searchingInbox'],
    done: (c) => {
      const n = count(c.result);
      return n === 0 ? m['chat.tools.noEmails']() : m['chat.tools.foundEmails']({ count: n });
    },
  },
  [Tools.GetThreadSummary]: {
    loading: m['chat.tools.readingEmail'],
    done: () => m['chat.tools.readEmail'](),
  },
  [Tools.GetThread]: {
    loading: m['chat.tools.openingEmail'],
    done: () => m['chat.tools.openedEmail'](),
  },
  [Tools.ComposeEmail]: {
    loading: m['chat.tools.draftingEmail'],
    done: () => m['chat.tools.draftedEmail'](),
  },
  [Tools.SendEmail]: {
    loading: m['chat.tools.sendingEmail'],
    done: (c) => (waitsToSend(c) ? m['sending.waiting']() : m['chat.tools.sentEmail']()),
  },
  [Tools.MarkThreadsRead]: {
    loading: m['chat.tools.markingRead'],
    done: (c) => m['chat.tools.markedRead']({ count: threadIdCount(c.args) }),
  },
  [Tools.MarkThreadsUnread]: {
    loading: m['chat.tools.markingUnread'],
    done: (c) => m['chat.tools.markedUnread']({ count: threadIdCount(c.args) }),
  },
  [Tools.ModifyLabels]: {
    loading: m['chat.tools.updatingLabels'],
    done: () => m['chat.tools.updatedLabels'](),
  },
  [Tools.GetUserLabels]: {
    loading: m['chat.tools.checkingLabels'],
    done: () => m['chat.tools.checkedLabels'](),
  },
  [Tools.CreateLabel]: {
    loading: m['common.labels.creatingLabel'],
    done: () => m['chat.tools.createdLabel'](),
  },
  [Tools.DeleteLabel]: {
    loading: m['common.labels.deletingLabel'],
    done: () => m['chat.tools.deletedLabel'](),
  },
  [Tools.BulkDelete]: {
    loading: m['chat.tools.deletingEmails'],
    done: (c) => m['chat.tools.deletedEmails']({ count: threadIdCount(c.args) }),
  },
  [Tools.BulkArchive]: {
    loading: m['chat.tools.archivingEmails'],
    done: (c) => m['chat.tools.archivedEmails']({ count: threadIdCount(c.args) }),
  },
  [Tools.WebSearch]: {
    loading: m['chat.tools.searchingWeb'],
    done: (c) => {
      const n = count((c.result as { results?: unknown } | undefined)?.results);
      return n === 0
        ? m['chat.tools.noWebResults']()
        : m['chat.tools.foundWebResults']({ count: n });
    },
  },
  [Tools.BuildGmailSearchQuery]: {
    loading: m['chat.tools.buildingSearch'],
    done: () => m['chat.tools.builtSearch'](),
  },
  [Tools.GetCurrentDate]: {
    loading: m['chat.tools.checkingDate'],
    done: () => m['chat.tools.checkedDate'](),
  },
  [Tools.SearchOtherMailbox]: {
    loading: m['chat.tools.searchingOtherInbox'],
    done: (c) => {
      const mailbox = (c.args as { mailbox?: string } | undefined)?.mailbox;
      return mailbox
        ? m['chat.tools.searchedInbox']({ mailbox })
        : m['chat.tools.searchedOtherInbox']();
    },
  },
};

const humanize = (toolName: string) =>
  toolName
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/^\w/, (c) => c.toUpperCase());

export function getToolStatusLabel(toolName: string): string {
  return TOOL_LABELS[toolName]?.loading() ?? `${humanize(toolName)}...`;
}

export function getToolLabel(call: ToolCall): string {
  if (call.status === 'thinking') return getToolStatusLabel(call.toolName);
  if (call.status === 'error') {
    return m['chat.tools.failed']({ tool: humanize(call.toolName).toLowerCase() });
  }
  return TOOL_LABELS[call.toolName]?.done(call) ?? humanize(call.toolName);
}

export type WebSource = { url: string; title?: string };
export type MessageSources = { links: WebSource[]; threadIds: string[] };

const MAX_FOUND_THREAD_SOURCES = 8;

const stringId = (args: unknown) => {
  const id = (args as { id?: unknown } | undefined)?.id;
  return typeof id === 'string' ? id : undefined;
};

/**
 * What an answer was based on: web pages from web search (and any provider
 * `source` parts) plus the emails the assistant opened. If it only searched the
 * inbox without opening anything, the emails it found stand in.
 */
export function getMessageSources(parts: ChatPart[]): MessageSources {
  const links = new Map<string, WebSource>();
  const read = new Set<string>();
  const found = new Set<string>();

  for (const part of parts) {
    if (part.type === 'source-url') {
      links.set(part.url, { url: part.url, title: part.title });
      continue;
    }
    if (!isToolPart(part) || part.state !== 'output-available') continue;
    const toolName = getToolOrDynamicToolName(part);
    const { input: args, output: result } = part;

    if (toolName === Tools.WebSearch) {
      const results = (result as { results?: unknown } | undefined)?.results;
      for (const r of Array.isArray(results) ? results : []) {
        if (r && typeof r.url === 'string' && !links.has(r.url)) {
          links.set(r.url, {
            url: r.url,
            title: typeof r.title === 'string' ? r.title : undefined,
          });
        }
      }
    } else if (toolName === Tools.GetThreadSummary || toolName === Tools.GetThread) {
      const id = stringId(args);
      if (id) read.add(id);
    } else if (toolName === Tools.InboxRag && Array.isArray(result)) {
      for (const id of result) if (typeof id === 'string') found.add(id);
    }
  }

  const threadIds = read.size > 0 ? [...read] : [...found].slice(0, MAX_FOUND_THREAD_SOURCES);
  return { links: [...links.values()], threadIds };
}
