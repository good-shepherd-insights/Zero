import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { useAgentChat } from '@cloudflare/ai-chat/react';
import type { UIMessage } from 'ai';

export type ConversationSummary = { id: string; title: string; updatedAt: number };
type ConversationList = {
  currentId: string;
  conversations: ConversationSummary[];
  /** The open chat was saved before the chat upgrade; the sidebar starts a new one. */
  legacyOpenChat: boolean;
};
export type ChatControls = Pick<
  ReturnType<typeof useAgentChat>,
  'stop' | 'clearHistory' | 'setMessages'
>;

const agentUrl = (connectionId: string) =>
  `${import.meta.env.VITE_PUBLIC_BACKEND_URL}/agents/zero-agent/${connectionId}`;

async function call<T>(connectionId: string, path: string, method = 'GET'): Promise<T> {
  const res = await fetch(`${agentUrl(connectionId)}${path}`, { method, credentials: 'include' });
  if (!res.ok) throw new Error(`Chat history request failed (${res.status})`);
  return (await res.json()) as T;
}

export const conversationsQueryKey = (connectionId?: string) => [
  'ai-chat-conversations',
  connectionId,
];

/**
 * Past AI chat conversations for the active mailbox. The server switches which
 * conversation is open (saving any reply in progress to the one left); the tab
 * then replaces its transcript, which the server waits for before saving again.
 */
export function useChatConversations(
  connectionId: string | undefined,
  enabled: boolean,
  chat: ChatControls,
) {
  const queryClient = useQueryClient();
  const queryKey = conversationsQueryKey(connectionId);
  const invalidate = () => queryClient.invalidateQueries({ queryKey });

  const list = useQuery({
    queryKey,
    queryFn: () => call<ConversationList>(connectionId!, '/conversations'),
    enabled: enabled && !!connectionId,
  });

  const startNew = useMutation({
    mutationFn: async () => {
      await chat.stop();
      await call(connectionId!, '/conversations/new', 'POST');
      chat.clearHistory();
    },
    onSettled: invalidate,
  });
  const open = useMutation({
    mutationFn: async (id: string) => {
      await chat.stop();
      const { messages } = await call<{ messages: UIMessage[] }>(
        connectionId!,
        `/conversations/${id}/open`,
        'POST',
      );
      chat.clearHistory();
      chat.setMessages(messages);
    },
    onSettled: invalidate,
  });
  const remove = useMutation({
    mutationFn: async (id: string) => {
      const isOpen = id === list.data?.currentId;
      if (isOpen) await chat.stop();
      await call(connectionId!, `/conversations/${id}`, 'DELETE');
      if (isOpen) chat.clearHistory();
    },
    onSettled: invalidate,
  });

  return { list, startNew, open, remove };
}
