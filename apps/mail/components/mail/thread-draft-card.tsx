import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { anchorDrafts, draftOpening, modeForDraft, stripQuotedOriginal } from '@/lib/reply';
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { parseAsString, useQueryState, useQueryStates } from 'nuqs';
import { PencilCompose, Sparkles } from '../icons/icons';
import { useTRPC } from '@/providers/query-provider';
import { DRAFT_STALE_MS } from '@/hooks/use-drafts';
import { Button } from '@/components/ui/button';
import { undoToast } from '@/lib/undo-toast';
import { cn, formatDate } from '@/lib/utils';
import type { ParsedMessage } from '@/types';
import { brand } from '@zero/server/brand';
import { m } from '@/paraglide/messages';
import { flushSync } from 'react-dom';
import { toast } from 'sonner';

/**
 * The reply composer chunk (tiptap etc.). Shared with thread-display's `lazy()` so warming it
 * here means opening a draft doesn't wait on a chunk download.
 */
export const loadReplyComposer = () => import('./reply-composer');

const composerUrlState = {
  threadId: parseAsString,
  isComposeOpen: parseAsString,
  mode: parseAsString,
  activeReplyId: parseAsString,
  draftId: parseAsString,
};

/**
 * Opens a saved draft where `draftOpening` says: in the reply composer under the message it
 * answers, or in the full composer. Shared by the draft card in a conversation and the Drafts
 * folder, which also names the conversation to open.
 */
export function useOpenDraft() {
  const [{ mode }, setComposer] = useQueryStates(composerUrlState);
  return useCallback(
    (open: {
      draftId: string;
      draft: Parameters<typeof draftOpening>[1];
      thread: Parameters<typeof draftOpening>[0];
      threadId?: string;
    }) => {
      const opening = draftOpening(open.thread, open.draft);
      if (opening.open === 'error') {
        toast.error(m['common.draftCard.openFailed']());
        return;
      }
      // A composer that's already open keeps its own state, so unmount it first (that also saves
      // whatever was in it) and then open this draft in a fresh one. nuqs updates hook state
      // synchronously, so flushSync commits the unmount right away; both updates are coalesced
      // into a single URL write instead of two awaited round-trips.
      if (mode) {
        flushSync(() => void setComposer({ mode: null, activeReplyId: null, draftId: null }));
      }
      void setComposer(
        opening.open === 'composer'
          ? { isComposeOpen: 'true', draftId: open.draftId }
          : {
              ...(open.threadId && { threadId: open.threadId }),
              draftId: open.draftId,
              mode: modeForDraft(open.draft),
              activeReplyId: opening.anchorMessageId,
            },
      );
    },
    [mode, setComposer],
  );
}

/** How long a discarded draft stays recoverable before it is actually deleted. */
const UNDO_DISCARD_MS = 5000;

/**
 * Drafts the user discarded but that haven't been deleted yet. Module-level so the undo window
 * survives the card unmounting (switching threads) and the card stays hidden if it remounts.
 */
const pendingDiscards = new Set<string>();
const discardListeners = new Set<() => void>();
const emitDiscards = () => discardListeners.forEach((l) => l());
const subscribeDiscards = (listener: () => void) => {
  discardListeners.add(listener);
  return () => discardListeners.delete(listener);
};
const useIsPendingDiscard = (messageId: string) =>
  useSyncExternalStore(
    subscribeDiscards,
    () => pendingDiscards.has(messageId),
    () => false,
  );

const previewOf = (draft: ParsedMessage) => {
  const fromBody = () => {
    if (!draft.decodedBody || typeof DOMParser === 'undefined') return '';
    const html = stripQuotedOriginal(draft.decodedBody);
    return new DOMParser().parseFromString(html, 'text/html').body.textContent ?? '';
  };
  return (fromBody() || draft.title || '').replace(/\s+/g, ' ').trim();
};

const recipientLabelOf = (draft: ParsedMessage) => {
  const recipients = [...(draft.to ?? []), ...(draft.cc ?? [])].filter((r) => r.email);
  if (!recipients.length) return null;
  const first = recipients[0]!;
  const name = first.name?.trim() || first.email;
  return recipients.length > 1 ? `${name} +${recipients.length - 1}` : name;
};

/**
 * A saved draft shown in the thread timeline, under the message it replies to.
 * Clicking it opens the composer on exactly this draft; Discard deletes it (with undo).
 * Drafts written by Zero's automatic drafting are shown as suggestions.
 */
export function ThreadDraftCard({
  draft,
  draftId,
  draftIdsLoading,
  messages,
  threadId,
}: {
  draft: ParsedMessage;
  /** Provider draft id (resolved separately; thread messages only carry the message id). */
  draftId?: string;
  draftIdsLoading: boolean;
  /** The conversation without drafts, to place the draft in when it opens. */
  messages: ParsedMessage[];
  threadId: string;
}) {
  const openDraft = useOpenDraft();
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { mutateAsync: deleteDraft } = useMutation(trpc.drafts.delete.mutationOptions());
  const hidden = useIsPendingDiscard(draft.id);

  // Warm everything the composer waits on as soon as the user shows intent (hover, focus,
  // press), so the click usually finds the draft, aliases and code already loaded.
  const prefetch = useCallback(() => {
    void loadReplyComposer();
    if (!draftId) return;
    // No-op while the cached draft is fresh; refetches it after an autosave invalidated it.
    void queryClient.prefetchQuery(
      trpc.drafts.get.queryOptions({ id: draftId }, { staleTime: DRAFT_STALE_MS }),
    );
    // The composer holds off (up to 1.5s) until aliases have been fetched at least once.
    const aliasesKey = trpc.mail.getEmailAliases.queryKey();
    const aliases = queryClient.getQueryState(aliasesKey);
    if (!aliases || (!aliases.dataUpdateCount && aliases.fetchStatus === 'idle')) {
      void queryClient.prefetchQuery({ ...trpc.mail.getEmailAliases.queryOptions(), staleTime: 0 });
    }
  }, [draftId, queryClient, trpc]);

  // Cards are only shown in an open thread; fetch the composer code in idle time.
  useEffect(() => {
    const ric = window.requestIdleCallback ?? ((cb: () => void) => window.setTimeout(cb, 300));
    const cancel = window.cancelIdleCallback ?? window.clearTimeout;
    const handle = ric(() => void loadReplyComposer());
    return () => cancel(handle);
  }, []);

  if (hidden) return null;

  const isSuggestion = !!draft.isZeroSuggestion;
  const recipientLabel = recipientLabelOf(draft);
  const preview = previewOf(draft);
  const edited = draft.receivedOn ? formatDate(draft.receivedOn) : '';
  const canAct = !!draftId;
  const label = isSuggestion
    ? m['common.draftCard.suggestedBy']({ brand: brand.name })
    : m['common.mail.draftMark']();

  const handleOpen = () => {
    if (!draftId) {
      toast.error(
        draftIdsLoading ? m['common.draftCard.stillLoading']() : m['common.draftCard.openFailed'](),
      );
      return;
    }
    prefetch();
    openDraft({ draftId, draft, thread: { messages } });
  };

  const handleDiscard = () => {
    if (!draftId) return;
    discardWithUndo({
      messageId: draft.id,
      draftId,
      threadId,
      isSuggestion,
      deleteDraft,
      queryClient,
      invalidate: () => [
        trpc.mail.get.queryKey({ id: threadId }),
        trpc.drafts.forThread.queryKey({ threadId }),
        trpc.drafts.list.queryKey(),
      ],
    });
  };

  const actions = (
    <>
      <Button
        type="button"
        size="xs"
        variant={isSuggestion ? 'default' : 'secondary'}
        disabled={!canAct}
        onClick={() => void handleOpen()}
      >
        {isSuggestion ? m['common.draftCard.reviewAndSend']() : m['common.draftCard.continue']()}
      </Button>
      <Button
        type="button"
        size="xs"
        variant="ghost"
        disabled={!canAct}
        onClick={handleDiscard}
        className="text-muted-foreground hover:text-attention"
      >
        {isSuggestion ? m['common.draftCard.dismiss']() : m['common.composer.discard.confirm']()}
      </Button>
    </>
  );

  return (
    <div
      data-thread-draft={draft.id}
      onPointerEnter={prefetch}
      onPointerDown={prefetch}
      onFocus={prefetch}
      className={cn(
        'group relative mx-2 mb-2 mt-3 overflow-hidden rounded-xl border transition-colors md:mx-0',
        isSuggestion
          ? 'border-ai/25 bg-ai/[0.05] hover:border-ai/40 dark:bg-ai/[0.07]'
          : 'border-foreground/[0.12] bg-foreground/[0.015] hover:border-foreground/20 hover:bg-foreground/[0.03] dark:border-foreground/[0.10] dark:hover:border-foreground/[0.18] border-dashed',
      )}
    >
      {/* Whole card opens the draft; action buttons sit above this layer. */}
      <button
        type="button"
        onClick={() => void handleOpen()}
        aria-label={
          recipientLabel
            ? isSuggestion
              ? m['common.draftCard.reviewSuggestedTo']({ recipient: recipientLabel })
              : m['common.draftCard.continueDraftTo']({ recipient: recipientLabel })
            : isSuggestion
              ? m['common.draftCard.reviewSuggested']()
              : m['common.draftCard.continueDraft']()
        }
        className="focus-visible:ring-ai/60 absolute inset-0 rounded-xl focus-visible:outline-none focus-visible:ring-2"
      />

      <div className="pointer-events-none px-4 pb-3.5 pt-3">
        {/* Header: status pill, recipient, timestamp / actions */}
        <div className="flex h-6 items-center gap-2">
          <span
            className={cn(
              'inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide',
              isSuggestion
                ? 'bg-ai/15 text-ai'
                : 'bg-attention/10 text-attention dark:bg-attention/15',
            )}
          >
            {isSuggestion ? (
              <Sparkles className="h-3 w-3 fill-current" />
            ) : (
              <PencilCompose className="h-3 w-3 fill-current" />
            )}
            {label}
          </span>

          <span className="text-muted-foreground min-w-0 truncate text-[13px]">
            {recipientLabel ? (
              <>
                {m['common.draftCard.to']()}{' '}
                <span className="text-foreground/80 dark:text-foreground/85 font-medium">
                  {recipientLabel}
                </span>
              </>
            ) : (
              <span className="italic">{m['common.draftCard.noRecipients']()}</span>
            )}
          </span>

          {edited && !isSuggestion ? (
            <span className="text-muted-foreground ml-auto shrink-0 pl-2 text-xs tabular-nums transition-opacity md:group-focus-within:opacity-0 md:group-hover:opacity-0">
              {edited}
            </span>
          ) : null}
        </div>

        {/* Preview */}
        <p className="text-muted-foreground mt-2 line-clamp-2 text-sm leading-relaxed">
          {preview || (
            <span className="text-muted-foreground italic">{m['common.draftCard.empty']()}</span>
          )}
        </p>

        {isSuggestion ? (
          <div className="pointer-events-auto relative z-10 mt-3 flex items-center gap-1.5">
            {actions}
          </div>
        ) : null}
      </div>

      {!isSuggestion ? (
        // Desktop: shown on hover/focus in place of the timestamp. Touch: in a footer row.
        <div className="border-foreground/[0.08] relative z-10 flex items-center justify-end gap-1 border-t border-dashed px-3 py-2 md:absolute md:right-3 md:top-2.5 md:border-0 md:p-0 md:opacity-0 md:transition-opacity md:group-focus-within:opacity-100 md:group-hover:opacity-100">
          {actions}
        </div>
      ) : null}
    </div>
  );
}

function discardWithUndo({
  messageId,
  draftId,
  isSuggestion,
  deleteDraft,
  queryClient,
  invalidate,
}: {
  messageId: string;
  draftId: string;
  threadId: string;
  isSuggestion: boolean;
  deleteDraft: (input: { id: string }) => Promise<unknown>;
  queryClient: QueryClient;
  invalidate: () => readonly (readonly unknown[])[];
}) {
  pendingDiscards.add(messageId);
  emitDiscards();

  const restore = () => {
    pendingDiscards.delete(messageId);
    emitDiscards();
  };

  const send = async () => {
    try {
      await deleteDraft({ id: draftId });
      await Promise.all(
        invalidate().map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      );
    } catch (error) {
      console.error('Failed to delete draft', error);
      toast.error(m['common.draftCard.discardFailed']());
      restore();
      return;
    }
    // Keep it hidden until the refetched thread no longer has it, then forget it.
    restore();
  };

  undoToast(
    isSuggestion
      ? m['common.draftCard.suggestionDismissed']()
      : m['common.composer.draftDiscarded'](),
    { send, undo: restore, duration: UNDO_DISCARD_MS },
  );
}

/**
 * Drafts of a thread, anchored to the messages they reply to, plus their provider draft ids.
 * While a composer is open, the draft it's editing is hidden (it's already on screen).
 */
export function useThreadDraftTimeline(
  threadId: string | null,
  messages: ParsedMessage[] | undefined,
  drafts: ParsedMessage[],
) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [mode] = useQueryState('mode');
  const [urlDraftId] = useQueryState('draftId');
  const draftKey = drafts.map((d) => d.id).join(',');

  const idsQuery = useQuery(
    trpc.drafts.forThread.queryOptions(
      { threadId: threadId ?? '' },
      { enabled: !!threadId && drafts.length > 0, staleTime: 30_000 },
    ),
  );

  // A draft appeared or disappeared (autosave, send, other client): refresh the id map.
  const lastDraftKey = useRef<string | null>(null);
  useEffect(() => {
    const previous = lastDraftKey.current;
    lastDraftKey.current = `${threadId}:${draftKey}`;
    // Skip the first render for this thread: the query is already fetching.
    if (!threadId || !draftKey || previous === null || !previous.startsWith(`${threadId}:`)) {
      return;
    }
    if (previous === lastDraftKey.current) return;
    void queryClient.invalidateQueries({ queryKey: trpc.drafts.forThread.queryKey({ threadId }) });
  }, [draftKey, threadId, queryClient, trpc]);

  const draftIds = useMemo(
    () => new Map((idsQuery.data ?? []).map((d) => [d.messageId, d.draftId] as const)),
    [idsQuery.data],
  );

  const draftsByAnchor = useMemo(() => {
    const visible = drafts.filter((d) => {
      if (!mode) return true;
      const id = draftIds.get(d.id);
      // Hide the one being edited, and anything we can't identify yet (most likely the
      // composer's own fresh autosave).
      return !!id && id !== urlDraftId;
    });
    return anchorDrafts(messages ?? [], visible);
  }, [drafts, messages, mode, draftIds, urlDraftId]);

  return { draftsByAnchor, draftIds, draftIdsLoading: idsQuery.isLoading };
}
