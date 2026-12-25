import { createCoalescedRunner, refreshMailboxQueries, whenLoaded } from '@/lib/mail-cache-sync';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { pruneSettledReadActionsAtom } from '@/store/optimistic-updates';
import { useIsRestoring, useQueryClient } from '@tanstack/react-query';
import { useActiveConnection } from '@/hooks/use-connections';
import { useTRPC } from '@/providers/query-provider';
import { usePartySocket } from 'partysocket/react';
import { useSetAtom } from 'jotai';

// 10 seconds is appropriate for real-time notifications

/** Max one mailbox-wide refetch (list, counts, drafts, status) per window during sync bursts. */
const MAILBOX_REFRESH_WINDOW_MS = 2000;

export enum IncomingMessageType {
  UseChatRequest = 'cf_agent_use_chat_request',
  ChatClear = 'cf_agent_chat_clear',
  ChatMessages = 'cf_agent_chat_messages',
  ChatRequestCancel = 'cf_agent_chat_request_cancel',
  Mail_List = 'zero_mail_list_threads',
  Mail_Get = 'zero_mail_get_thread',
  User_Topics = 'zero_user_topics',
  Mail_SyncStatus = 'zero_mail_sync_status',
  Mail_Count = 'zero_mail_count',
  Mail_Usage = 'zero_mail_usage',
}

export enum OutgoingMessageType {
  ChatMessages = 'cf_agent_chat_messages',
  UseChatResponse = 'cf_agent_use_chat_response',
  ChatClear = 'cf_agent_chat_clear',
  Mail_List = 'zero_mail_list_threads',
  Mail_Get = 'zero_mail_get_thread',
}

export const NotificationProvider = () => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { data: activeConnection } = useActiveConnection();
  const isRestoring = useIsRestoring();
  const pruneSettledReadActions = useSetAtom(pruneSettledReadActionsAtom);
  const catchUp = useCallback(() => {
    if (!activeConnection?.id || isRestoring) return;
    pruneSettledReadActions();
    void queryClient.invalidateQueries({
      queryKey: trpc.mail.listUnifiedInbox.infiniteQueryKey(),
    });
    // The home screen's waiting list and send meters.
    void queryClient.invalidateQueries({ queryKey: trpc.mail.waitingOnReply.queryKey() });
    void queryClient.invalidateQueries({ queryKey: trpc.mail.sendingStatus.queryKey() });
    void refreshMailboxQueries(queryClient, {
      threads: trpc.mail.get.queryKey(),
      lists: trpc.mail.listThreads.infiniteQueryKey(),
      counts: trpc.mail.count.queryKey(),
      draftDetails: trpc.drafts.get.queryKey(),
      draftLists: trpc.drafts.list.queryKey(),
      status: trpc.mail.syncStatus.queryKey(),
    });
  }, [activeConnection?.id, isRestoring, pruneSettledReadActions, queryClient, trpc]);

  useEffect(() => {
    catchUp();
    const onVisible = () => {
      if (document.visibilityState === 'visible') catchUp();
    };
    window.addEventListener('focus', catchUp);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('focus', catchUp);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [catchUp]);

  // Mailbox-wide refresh after per-thread pushes, coalesced (see createCoalescedRunner).
  const refreshMailboxRef = useRef<() => unknown>(() => {});
  useLayoutEffect(() => {
    refreshMailboxRef.current = async () => {
      const lists = trpc.mail.listThreads.infiniteQueryKey();
      const unified = trpc.mail.listUnifiedInbox.infiniteQueryKey();
      // What is loading may be from before the change, so refresh after it.
      await whenLoaded(queryClient, [lists, unified]);
      pruneSettledReadActions();
      void queryClient.invalidateQueries({ queryKey: unified });
      void refreshMailboxQueries(queryClient, {
        lists,
        counts: trpc.mail.count.queryKey(),
        draftDetails: trpc.drafts.get.queryKey(),
        draftLists: trpc.drafts.list.queryKey(),
        status: trpc.mail.syncStatus.queryKey(),
      });
      await whenLoaded(queryClient, [lists, unified]);
    };
  }, [pruneSettledReadActions, queryClient, trpc]);
  const [mailboxRefresh] = useState(() =>
    createCoalescedRunner(() => refreshMailboxRef.current(), MAILBOX_REFRESH_WINDOW_MS),
  );
  useEffect(() => () => mailboxRefresh.cancel(), [mailboxRefresh]);
  // The home screen's waiting list, coalesced the same way over bursts of new mail.
  const [homeRefresh] = useState(() =>
    createCoalescedRunner(
      () => void queryClient.invalidateQueries({ queryKey: trpc.mail.waitingOnReply.queryKey() }),
      MAILBOX_REFRESH_WINDOW_MS,
    ),
  );
  useEffect(() => () => homeRefresh.cancel(), [homeRefresh]);

  // Differs per tab, so that they don't all come back in the same second after a server restart.
  const [firstRetryMs] = useState(() => 3000 + Math.random() * 3000);
  usePartySocket({
    party: 'zero-agent',
    room: activeConnection?.id ? String(activeConnection.id) : '',
    // Every room is one mailbox; with none selected there is nothing to sync.
    enabled: !!activeConnection?.id,
    prefix: 'agents',
    minReconnectionDelay: firstRetryMs,
    maxReconnectionDelay: 60_000,
    host: import.meta.env.VITE_PUBLIC_BACKEND_URL!,
    onOpen: catchUp,
    onMessage: async (message: MessageEvent<string>) => {
      try {
        const { type } = JSON.parse(message.data);
        if (type === IncomingMessageType.Mail_Get) {
          const { threadId } = JSON.parse(message.data);
          // The changed thread refreshes immediately; list/counts/drafts are coalesced.
          void queryClient.invalidateQueries({
            queryKey: trpc.mail.get.queryKey({ id: threadId }),
          });
          mailboxRefresh.trigger();
        } else if (type === IncomingMessageType.Mail_Count) {
          await queryClient.invalidateQueries({ queryKey: trpc.mail.count.queryKey() });
        } else if (type === IncomingMessageType.Mail_Usage) {
          // Anyone in the business sent: the shared send meters moved.
          await queryClient.invalidateQueries({ queryKey: trpc.mail.sendingStatus.queryKey() });
        } else if (type === IncomingMessageType.Mail_SyncStatus) {
          await queryClient.invalidateQueries({ queryKey: trpc.mail.syncStatus.queryKey() });
        } else if (type === IncomingMessageType.Mail_List) {
          mailboxRefresh.trigger();
          homeRefresh.trigger();
        } else if (type === IncomingMessageType.User_Topics) {
          queryClient.invalidateQueries({
            queryKey: trpc.labels.list.queryKey(),
          });
        }
      } catch (error) {
        console.error('error parsing party message', error);
      }
    },
  });

  return <></>;
};
