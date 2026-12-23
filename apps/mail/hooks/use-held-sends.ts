import { useTRPC, useTRPCClient } from '@/providers/query-provider';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useActiveConnection } from '@/hooks/use-connections';
import { heldText, type HeldStatus } from '@/lib/outbox-text';
import { leftOutNotice } from '@/lib/outreach/left-out';
import { useDraftsChanged } from '@/hooks/use-drafts';
import { useCallback, useEffect } from 'react';
import { errorText } from '@/lib/error-text';
import { goesOut } from '@/lib/send-times';
import { useNavigate } from 'react-router';
import { m } from '@/paraglide/messages';
import outbox from '@zero/server/outbox';
import { toast } from 'sonner';

interface Held {
  id: string;
  /** The mailbox it goes out from. */
  connectionId: string;
  dueAt: string;
  /** Its sending hours or a limit hold it until `dueAt`: no Undo, it is in Waiting to send. */
  waiting?: boolean;
}
interface Options {
  /** Set by the person for later, not only held for their undo time. */
  later?: boolean;
  /** Opens it again as it was written, in the draft it is kept as; else that draft is opened. */
  reopen?: (draftId: string | null) => void;
  onSent?: () => void;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** The held emails, and the ends of them, that this page shows or showed: none is shown twice. */
const followed = new Set<string>();
const told = new Set<string>();
/** Those the person closed, for as long as this tab is open: a reload doesn't say them again. */
const CLOSED = 'outbox-closed';
const closed = (): string[] => JSON.parse(sessionStorage.getItem(CLOSED) ?? '[]') as string[];
const close = (end: string) =>
  sessionStorage.setItem(CLOSED, JSON.stringify([...closed(), end].slice(-200)));
const LONGEST_UNDO = Math.max(...outbox.undoSeconds) * 1000 + 1000;
const endOf = ({ id, dueAt }: Pick<Held, 'id' | 'dueAt'>) => `${id} ${dueAt}`;

/** Shows what becomes of emails the server holds, with Undo for as long as it can stop them. */
export function useHeldSends() {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const draftsChanged = useDraftsChanged();

  const refresh = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: trpc.sending.scheduled.queryKey() });
    void queryClient.invalidateQueries({ queryKey: trpc.sending.held.queryKey() });
    void draftsChanged();
    // Undone, a draft holds what was sent, which may be newer than the copy kept here.
    queryClient.removeQueries({ queryKey: trpc.drafts.get.pathKey(), type: 'inactive' });
  }, [draftsChanged, queryClient, trpc]);

  /** Opens a draft: a reply or a forward in its thread, which holds the rest of the email. */
  const openDraft = useCallback(
    async (id: string | null) => {
      if (!id) return void navigate('/mail/draft');
      const draft = await client.drafts.get.query({ id }).catch(() => null);
      void navigate(
        draft?.inReplyTo && draft.threadId
          ? `/mail/draft?threadId=${encodeURIComponent(draft.threadId)}`
          : `/mail/draft?isComposeOpen=true&draftId=${encodeURIComponent(id)}`,
      );
    },
    [client, navigate],
  );

  /** A notice's button. Folders and drafts can only be opened in the mailbox that is open. */
  const opener = useCallback(
    async (connectionId: string) => {
      // Asked now: the person may have changed mailbox since they pressed Send.
      const active = await client.connections.getDefault.query().catch(() => null);
      return (label: string, onClick: () => void) =>
        connectionId === active?.id ? { label, onClick } : undefined;
    },
    [client],
  );

  const waits = useCallback(
    async ({ id, connectionId }: Held, dueAt: string) => {
      const button = await opener(connectionId);
      toast(goesOut(dueAt), {
        id,
        duration: 8000,
        action: button(m['outbox.open'](), () => navigate('/mail/sending/waiting')),
      });
    },
    [navigate, opener],
  );

  /** Says how it ended. */
  const settled = useCallback(
    async (
      { id, connectionId }: Pick<Held, 'id' | 'connectionId'>,
      status: HeldStatus,
      undoFailed = false,
    ) => {
      const end = endOf({ id, dueAt: status.dueAt });
      told.add(end);
      const button = await opener(connectionId);
      const { state, reason, threadId, draftId, inScheduled } = status;
      if (state === 'sent')
        return toast((undoFailed ? m['outbox.tooLate'] : m['outbox.sent'])(), {
          id,
          duration: 6000,
          ...leftOutNotice(status),
          action:
            threadId &&
            button(m['outbox.view'](), () =>
              navigate(`/mail/sent?threadId=${encodeURIComponent(threadId)}`),
            ),
        });
      if (reason === 'canceled' && !inScheduled) return toast.dismiss(id);
      if (inScheduled)
        return toast.error(heldText(reason), {
          id,
          duration: Infinity,
          closeButton: true,
          onDismiss: () => close(end),
          action: button(m['outbox.open'](), () => {
            close(end);
            void navigate('/mail/sending/scheduled');
          }),
        });
      // Its draft is the email now. Once read, it isn't said again when the app opens.
      const read = () => void client.sending.cancel.mutate({ id, connectionId }).catch(() => {});
      return toast.error(heldText(reason, true), {
        id,
        duration: Infinity,
        closeButton: true,
        onDismiss: read,
        action: button(m['outbox.open'](), () => {
          read();
          void openDraft(draftId);
        }),
      });
    },
    [client, navigate, openDraft, opener],
  );

  const follow = useCallback(
    async (held: Held, { later, reopen = openDraft, onSent }: Options = {}) => {
      const { id, connectionId, dueAt } = held;
      if (followed.has(id)) return;
      if (!later) followed.add(id);
      let over = false;

      const undo = async () => {
        try {
          const { stopped, draftId, draftMailbox } = await client.sending.cancel.mutate({
            id,
            connectionId,
          });
          if (stopped) {
            over = true;
            refresh();
            if (!draftId) {
              // It could not be saved as a draft, so it waits in Scheduled, or another tab undid it.
              const status = await client.sending.outcome.query({ id, connectionId });
              return void (status ? settled(held, status) : toast.dismiss(id));
            }
            // Opened from another mailbox it would become a second copy.
            const active = await client.connections.getDefault.query().catch(() => null);
            if (active && active.id !== draftMailbox)
              return void toast(m['outbox.movedToDrafts'](), {
                id,
                duration: 6000,
                action: undefined,
              });
            toast.dismiss(id);
            return reopen(draftId);
          }
          const status = await client.sending.outcome.query({ id, connectionId });
          if (status?.state === 'sent') {
            over = true;
            onSent?.();
            refresh();
            return void settled(held, status, true);
          }
          toast(m['outbox.tooLateSending'](), { id, duration: 6000, action: undefined });
        } catch (error) {
          toast.error(errorText(error), { id: `${id}:undo` });
        }
      };
      const action = {
        label: m['outbox.undo'](),
        // It stays until the server says whether it was stopped.
        onClick: (event: { preventDefault(): void }) => {
          event.preventDefault();
          void undo();
        },
      };
      refresh();
      if (held.waiting) return void waits(held, dueAt);
      if (later) {
        toast(goesOut(dueAt), {
          id,
          duration: 8000,
          action,
        });
        return;
      }
      toast(m['outbox.sending'](), { id, duration: Infinity, action });

      // No longer than the longest undo time, should this device's clock be wrong.
      await sleep(Math.min(Math.max(Date.parse(dueAt) - Date.now(), 0) + 500, LONGEST_UNDO));
      for (let wait = 1000; !over; wait = Math.min(wait * 1.5, 15_000)) {
        const status = await client.sending.outcome
          .query({ id, connectionId })
          .catch(() => undefined);
        if (over) return;
        if (status === null) return void toast.dismiss(id);
        if (status?.waiting) {
          refresh();
          return void waits(held, status.dueAt);
        }
        if (status && ['sent', 'failed', 'unconfirmed'].includes(status.state)) {
          if (status.state === 'sent') onSent?.();
          refresh();
          return void settled(held, status);
        }
        await sleep(wait);
      }
    },
    [client, openDraft, refresh, settled, waits],
  );

  return { follow, settled, refresh, openDraft };
}

/** Undo again for mail still held when the app opens, and what wasn't sent since. */
export function HeldSends() {
  const trpc = useTRPC();
  const { data: active } = useActiveConnection();
  const { follow, settled } = useHeldSends();
  const connectionId = active?.id;
  const { data } = useQuery(
    trpc.sending.recent.queryOptions(
      { connectionId },
      {
        enabled: !!active?.capabilities?.holds.includes('undo'),
        refetchInterval: 60_000,
        gcTime: 0,
      },
    ),
  );
  useEffect(() => {
    if (!connectionId) return;
    for (const email of data ?? []) {
      const { id, state, dueAt } = email;
      if (state === 'held' || state === 'sending') void follow({ id, connectionId, dueAt });
      else if (!told.has(endOf(email)) && !closed().includes(endOf(email)))
        void settled({ id, connectionId }, email);
    }
  }, [data, connectionId, follow, settled]);
  return null;
}
