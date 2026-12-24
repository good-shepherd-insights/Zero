import {
  buildForwardedOriginal,
  buildNameDirectory,
  buildQuotedOriginal,
  buildReplyRecipients,
  buildReplySubject,
  isInlineAttachment,
  isReplyMode,
  parseAddressList,
  pickFromAddress,
  pickResumableDraft,
  stripQuotedOriginal,
  toSender,
  type ReplyMode,
} from '@/lib/reply';
import { EmailComposer, type Written } from '../create/email-composer';
import { useActiveConnection } from '@/hooks/use-connections';
import { useEmailAliases } from '@/hooks/use-email-aliases';
import { restoreCompose } from '../create/create-email';
import { useHotkeysContext } from 'react-hotkeys-hook';
import { useSendEmail } from '@/hooks/use-send-email';
import { useTRPC } from '@/providers/query-provider';
import { useEffect, useMemo, useState } from 'react';
import { useSettings } from '@/hooks/use-settings';
import { useQuery } from '@tanstack/react-query';
import { formatDateTime } from '@/lib/timezones';
import { Button } from '@/components/ui/button';
import { useThread } from '@/hooks/use-threads';
import { useSession } from '@/lib/auth-client';
import { serializeFiles } from '@/lib/schemas';
import { useDraft } from '@/hooks/use-drafts';
import type { ParsedMessage } from '@/types';
import { leaveOut } from '@/lib/recipients';
import { m } from '@/paraglide/messages';
import { useQueryState } from 'nuqs';
import posthog from 'posthog-js';
import { toast } from 'sonner';

/** Don't hold the composer back forever if aliases are slow; fall back to the account address. */
const ALIAS_WAIT_MS = 1500;

/** Content of a reply whose send was undone or failed, so reopening the composer restores it. */
interface RestoreStash {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  message: string;
  attachments: File[];
  fromEmail?: string;
  draftId?: string | null;
  signatureId?: string | null;
  removedForwardKeys: string[];
}
const restoreStash = new Map<string, RestoreStash>();

const draftAttachmentsToFiles = (
  attachments: { filename: string; mimeType: string; body: string }[] | undefined,
): File[] =>
  (attachments ?? []).flatMap((att) => {
    if (!att.body) return [];
    try {
      const bytes = Uint8Array.from(atob(att.body), (c) => c.charCodeAt(0));
      return [new File([bytes], att.filename, { type: att.mimeType })];
    } catch (error) {
      console.error('Failed to restore draft attachment', att.filename, error);
      return [];
    }
  });

const addressesOf = (value: string | string[] | undefined | null): string[] => {
  if (!value) return [];
  const list = Array.isArray(value) ? value : [value];
  return list.flatMap((entry) => parseAddressList(entry).map((s) => s.email));
};

interface ReplyComposeProps {
  messageId?: string;
}

export default function ReplyCompose({ messageId }: ReplyComposeProps) {
  const [mode] = useQueryState('mode');
  const [draftId, setDraftId] = useQueryState('draftId');
  const [threadId] = useQueryState('threadId');
  const { data: emailData, drafts } = useThread(threadId);
  const aliasesQuery = useEmailAliases();
  const { enableScope, disableScope } = useHotkeysContext();
  const trpc = useTRPC();

  const replyMode = isReplyMode(mode) ? mode : null;
  const replyToMessage =
    (messageId && emailData?.messages.find((msg) => msg.id === messageId)) || emailData?.latest;

  // If the thread already has a draft for this reply, resume it instead of starting a second
  // one. Thread messages only carry the draft's *message* id, so ask the server for draft ids.
  const resumable =
    !draftId && replyMode && replyToMessage
      ? pickResumableDraft(
          drafts as ParsedMessage[],
          replyToMessage,
          replyMode,
          replyToMessage.id === emailData?.latest?.id,
        )
      : undefined;
  const threadDraftsQuery = useQuery(
    trpc.drafts.forThread.queryOptions(
      { threadId: threadId ?? '' },
      { enabled: !!threadId && !!resumable, staleTime: 30_000 },
    ),
  );
  const resumeDraftId = resumable
    ? threadDraftsQuery.data?.find((d) => d.messageId === resumable.id)?.draftId
    : undefined;
  // Load the full draft (including attachment contents) for both an explicit draftId and a
  // resumed one; thread messages only have attachment metadata, and autosaving without the
  // files would strip them from the draft.
  const draftQuery = useDraft(draftId ?? resumeDraftId ?? null);

  useEffect(() => {
    if (replyMode) enableScope('compose');
    else disableScope('compose');
    return () => disableScope('compose');
  }, [replyMode, enableScope, disableScope]);

  // Wait (briefly) for aliases so reply-all can strip every one of your own addresses, and for
  // an existing draft so we open it instead of a blank reply. Once shown, never unmount again
  // just because a query refetches - that's what used to wipe text mid-typing.
  const [aliasWaitOver, setAliasWaitOver] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setAliasWaitOver(true), ALIAS_WAIT_MS);
    return () => clearTimeout(t);
  }, []);
  const aliasesReady = aliasesQuery.isFetched || aliasesQuery.isError || aliasWaitOver;
  const draftReady = !(draftId ?? resumeDraftId) || !draftQuery.isLoading;
  const threadDraftsReady =
    !resumable || threadDraftsQuery.isFetched || threadDraftsQuery.isError || aliasWaitOver;
  const ready = !!replyMode && !!replyToMessage && aliasesReady && draftReady && threadDraftsReady;
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (ready) setShown(true);
  }, [ready]);

  if (!replyMode || !emailData || !replyToMessage) return null;
  // Never open a blank composer on top of an existing draft id: the first autosave would
  // overwrite the draft with the empty reply.
  if (draftId && draftQuery.isError && !shown) {
    return (
      <div className="flex items-center justify-between gap-3 rounded-2xl border px-3 py-2 text-sm">
        <span className="text-muted-foreground">{m['common.draftCard.loadFailed']()}</span>
        <div className="flex gap-2">
          <Button size="xs" variant="secondary" onClick={() => void draftQuery.refetch()}>
            {m['common.mail.retry']()}
          </Button>
          <Button size="xs" variant="ghost" onClick={() => void setDraftId(null)}>
            {m['common.composer.startNewReply']()}
          </Button>
        </div>
      </div>
    );
  }
  if (!ready && !shown) {
    return <div className="bg-foreground/5 h-[140px] w-full animate-pulse rounded-2xl" />;
  }

  return (
    <ReplyComposerBody
      mode={replyMode}
      replyToMessage={replyToMessage}
      threadMessages={emailData.messages}
      draft={draftId || resumeDraftId ? draftQuery.data : undefined}
      // Only resume when we know the draft's id; otherwise editing it would fork a duplicate.
      // If the full draft couldn't be loaded, only fall back to the thread copy when it has no
      // attachments (that copy has no file contents, so saving it would drop them).
      resume={
        resumable && resumeDraftId && (draftQuery.data || !resumable.attachments?.length)
          ? { draftId: resumeDraftId, message: resumable }
          : undefined
      }
    />
  );
}

function ReplyComposerBody({
  mode,
  replyToMessage,
  threadMessages,
  draft,
  resume,
}: {
  mode: ReplyMode;
  replyToMessage: ParsedMessage;
  threadMessages: ParsedMessage[];
  draft?: {
    to?: string[];
    cc?: string[];
    bcc?: string[];
    subject?: string;
    content?: string;
    fromEmail?: string;
    signatureId?: string | null;
    attachments?: { filename: string; mimeType: string; body: string }[];
  };
  resume?: { draftId: string; message: ParsedMessage };
}) {
  const [, setMode] = useQueryState('mode');
  const [, setDraftId] = useQueryState('draftId');
  const [threadId, setThreadId] = useQueryState('threadId');
  const [, setActiveReplyId] = useQueryState('activeReplyId');
  const [, setIsComposeOpen] = useQueryState('isComposeOpen');
  const { refetch } = useThread(threadId);
  const { data: aliases } = useEmailAliases();
  const send = useSendEmail();
  const { data: activeConnection } = useActiveConnection();
  const { isLoading: settingsLoading } = useSettings();
  const { data: session } = useSession();

  const ownAddresses = useMemo(
    () =>
      [activeConnection?.email, ...(aliases ?? []).map((a) => a.email)].filter(
        (e): e is string => !!e,
      ),
    [activeConnection?.email, aliases],
  );
  const names = useMemo(() => buildNameDirectory(threadMessages), [threadMessages]);

  // Recipients/subject for the current mode. Keyed on the message *id* so a background refetch
  // (new object, same message) never resets what the user has edited.
  const replyToId = replyToMessage.id;
  const prefill = useMemo(() => {
    const { to, cc } = buildReplyRecipients(replyToMessage, mode, ownAddresses);
    return {
      key: `${mode}:${replyToId}`,
      to: to.map((r) => r.email),
      cc: cc.map((r) => r.email),
      subject: buildReplySubject(replyToMessage.subject, mode),
      fromEmail: pickFromAddress(replyToMessage, aliases),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, replyToId, ownAddresses, aliases]);

  const canReplyAll = useMemo(() => {
    const { to, cc } = buildReplyRecipients(replyToMessage, 'replyAll', ownAddresses);
    return to.length + cc.length > 1;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [replyToId, ownAddresses]);

  // Snapshot the starting content once, at mount. Priority: content restored from an undone/
  // failed send > the open draft > a fresh reply.
  const [initial] = useState(() => {
    const stash = restoreStash.get(replyToId);
    if (stash) {
      return {
        ...stash,
        fromEmail: stash.fromEmail ?? prefill.fromEmail,
        draftId: stash.draftId ?? undefined,
        unsaved: true,
      };
    }
    if (draft) {
      return {
        to: addressesOf(draft.to),
        cc: addressesOf(draft.cc),
        bcc: addressesOf(draft.bcc),
        subject: draft.subject || prefill.subject,
        message: stripQuotedOriginal(draft.content ?? ''),
        attachments: draftAttachmentsToFiles(draft.attachments),
        signatureId: draft.signatureId,
        // Nobody chose the address of a suggested draft.
        fromEmail: (!resume?.message.isZeroSuggestion && draft.fromEmail) || prefill.fromEmail,
        draftId: resume?.draftId as string | undefined,
        removedForwardKeys: [] as string[],
      };
    }
    if (resume) {
      const d = resume.message;
      return {
        to: (d.to ?? []).map((r) => r.email),
        cc: (d.cc ?? []).map((r) => r.email),
        bcc: (d.bcc ?? []).map((r) => r.email),
        subject: d.subject || prefill.subject,
        message: stripQuotedOriginal(d.decodedBody ?? ''),
        attachments: [] as File[],
        fromEmail: prefill.fromEmail,
        draftId: resume.draftId as string | undefined,
        removedForwardKeys: [] as string[],
      };
    }
    return {
      to: prefill.to,
      cc: prefill.cc,
      bcc: [] as string[],
      subject: prefill.subject,
      message: '',
      attachments: [] as File[],
      fromEmail: prefill.fromEmail,
      draftId: undefined as string | undefined,
      removedForwardKeys: [] as string[],
    };
  });
  // Only once it is on the page: React can throw a first render away and start again.
  useEffect(() => {
    restoreStash.delete(replyToId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Forwards carry the original's attachments (inline images are already in the body).
  // The user can drop any of them before sending.
  const [removedForwardKeys, setRemovedForwardKeys] = useState<string[]>(
    initial.removedForwardKeys,
  );
  const originalAttachments = useMemo(
    () =>
      (replyToMessage.attachments ?? [])
        .filter((a) => a.filename && !isInlineAttachment(a))
        .map((a, i) => ({
          key: `${i}:${a.filename}:${a.size}`,
          filename: a.filename,
          size: a.size,
        })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [replyToId],
  );
  const forwardedAttachments =
    mode === 'forward'
      ? originalAttachments.filter((a) => !removedForwardKeys.includes(a.key))
      : [];

  const draftThreading = useMemo(
    () => ({
      threadId,
      inReplyTo: replyToMessage.messageId || undefined,
      references:
        [...(replyToMessage.references?.split(/\s+/) ?? []), replyToMessage.messageId]
          .filter(Boolean)
          .join(' ') || undefined,
      replyToMessageId: replyToMessage.id,
      isForward: mode === 'forward',
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [replyToId, mode],
  );

  const close = () => {
    void setMode(null);
    void setDraftId(null);
    void setActiveReplyId(null);
  };

  const goOnAsNewEmail = (written: Written) => {
    close();
    void setThreadId(null);
    restoreCompose(written);
    void setIsComposeOpen('true');
    toast.info(m['common.composer.replyNowNew'](), { duration: 10_000 });
  };

  const reopen = (written: Written, draftId: string | null | undefined, moved: boolean) => {
    if (moved) return goOnAsNewEmail(written);
    restoreStash.set(replyToId, {
      ...written,
      cc: written.cc ?? [],
      bcc: written.bcc ?? [],
      draftId,
      removedForwardKeys,
    });
    void setThreadId(replyToMessage.threadId ?? threadId);
    void setMode(mode);
    void setActiveReplyId(replyToId);
    void setDraftId(draftId ?? null);
  };

  const handleSendEmail = async (data: {
    to: string[];
    cc?: string[];
    bcc?: string[];
    subject: string;
    message: string;
    attachments: File[];
    fromEmail?: string;
    draftId?: string | null;
    signatureId?: string | null;
    scheduledAt?: string;
    isOpen: () => boolean;
    keep: () => Promise<string | null | undefined>;
  }) => {
    // Capture everything now; the composer is closed when the send is undone.
    const original = replyToMessage;
    const sendMode = mode;
    const userName = (activeConnection?.name || session?.user?.name || '').replace(/[<>"]/g, '');
    // With none, the send is refused and what is written stays open.
    const fromAddress =
      data.fromEmail || pickFromAddress(original, aliases) || activeConnection?.email || '';
    const fromEmail = userName.trim() ? `${userName} <${fromAddress}>` : fromAddress;

    const originalDate = original.receivedOn
      ? formatDateTime(original.receivedOn, {
          dateStyle: 'medium',
          timeStyle: 'short',
        })
      : '';
    const originalHtml =
      sendMode === 'forward'
        ? buildForwardedOriginal({
            sender: original.sender,
            date: originalDate,
            subject: original.subject,
            to: original.to,
            cc: original.cc,
            body: original.decodedBody,
          })
        : buildQuotedOriginal({
            sender: original.sender,
            date: originalDate,
            body: original.decodedBody,
          });

    const payload = {
      to: data.to.map((email) => toSender(email, names)),
      cc: data.cc?.map((email) => toSender(email, names)),
      bcc: data.bcc?.map((email) => toSender(email, names)),
      subject: data.subject,
      message: data.message,
      attachments: await serializeFiles(data.attachments),
      fromEmail,
      draftId: data.draftId ?? undefined,
      signatureId: data.signatureId,
      serverSigns: true,
      scheduledAt: data.scheduledAt,
      headers: {
        'In-Reply-To': original.messageId ?? '',
        References: [
          ...(original.references ? original.references.split(/\s+/) : []),
          original.messageId,
        ]
          .filter(Boolean)
          .join(' '),
      },
      threadId: original.threadId,
      isForward: sendMode === 'forward',
      originalMessage: originalHtml,
      replyToMessageId: original.id,
      forwardAttachments:
        sendMode === 'forward'
          ? forwardedAttachments.map(({ filename, size }) => ({ filename, size }))
          : undefined,
    };

    await send(payload, {
      reopen: (reopenedId = data.draftId, moved, reached) =>
        reopen({ ...leaveOut(data, reached), fromEmail: fromAddress }, reopenedId, moved),
      isOpen: data.isOpen,
      keep: data.keep,
      onSent: () => {
        posthog.capture('Reply Email Sent', { mode: sendMode });
        void refetch();
      },
    });
  };

  // Header text: who this goes to (for forwards: whose message it is).
  const sender = replyToMessage.sender;
  const headline = (() => {
    if (mode === 'forward') return { name: sender?.name || sender?.email, email: sender?.email };
    const recipients = [...prefill.to, ...prefill.cc];
    const first = recipients[0];
    if (!first) return { name: undefined, email: undefined };
    const name = names.get(first.toLowerCase()) || first;
    return {
      name: recipients.length > 1 ? `${name} +${recipients.length - 1}` : name,
      email: recipients.join(', '),
    };
  })();

  return (
    <EmailComposer
      editorClassName="min-h-[96px]"
      className="max-w-none! min-h-0 w-full border shadow-none"
      onSendEmail={handleSendEmail}
      onClose={close}
      onReopen={reopen}
      initialUnsaved={'unsaved' in initial}
      initialMessage={initial.message}
      initialTo={initial.to}
      initialCc={initial.cc}
      initialBcc={initial.bcc}
      initialSubject={initial.subject}
      initialAttachments={initial.attachments}
      initialFromEmail={initial.fromEmail}
      initialSignatureId={'signatureId' in initial ? initial.signatureId : undefined}
      prefill={prefill}
      displayNames={names}
      initialDraftId={initial.draftId}
      draftThreading={draftThreading}
      forwardedAttachments={forwardedAttachments}
      onRemoveForwardedAttachment={(key) => setRemovedForwardKeys((keys) => [...keys, key])}
      replyContext={{
        mode,
        senderName: headline.name,
        senderEmail: headline.email,
        subject: replyToMessage.subject,
        canReplyAll: canReplyAll || mode === 'replyAll',
        onModeChange: (next) => void setMode(next),
      }}
      autofocus={true}
      settingsLoading={settingsLoading}
    />
  );
}
