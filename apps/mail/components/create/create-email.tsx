import { useActiveConnection, useConnections } from '@/hooks/use-connections';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { useEmailAliases } from '@/hooks/use-email-aliases';
import { cleanEmailAddresses } from '@/lib/email-utils';
import { m } from '@/paraglide/messages';

import { EmailComposer, type Written } from './email-composer';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTRPC } from '@/providers/query-provider';
import { useSettings } from '@/hooks/use-settings';
import { useQuery } from '@tanstack/react-query';
import { useSession } from '@/lib/auth-client';
import { useDraft } from '@/hooks/use-drafts';
import { leaveOut } from '@/lib/recipients';

import { useSendEmail } from '@/hooks/use-send-email';
import type { Attachment } from '@/types';
import { useQueryState } from 'nuqs';
import { X } from '../icons/icons';
import posthog from 'posthog-js';
import { toast } from 'sonner';
import './prosemirror.css';

// Define the draft type to include CC and BCC fields
type SendData = {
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
};

/** `conversation`: the one it answers in, also when its draft can't be read. */
type Restored = Written & {
  conversation?: { threadId: string | null; inReplyTo: string; references?: string };
};

/** Content of a send that was undone or failed, so reopening compose restores it. */
let restoreStash: Restored | null = null;
/** What compose holds when it opens next. */
export const restoreCompose = (written: Restored) => {
  restoreStash = written;
};

type DraftType = {
  id: string;
  content?: string;
  subject?: string;
  to?: string[];
  cc?: string[];
  bcc?: string[];
  attachments?: File[];
  fromEmail?: string;
  signatureId?: string | null;
  threadId?: string;
  inReplyTo?: string;
  references?: string;
};

export function CreateEmail({
  initialTo = '',
  initialSubject = '',
  initialBody = '',
  initialCc = '',
  initialBcc = '',
  draftId: propDraftId,
}: {
  initialTo?: string;
  initialSubject?: string;
  initialBody?: string;
  initialCc?: string;
  initialBcc?: string;
  draftId?: string | null;
}) {
  const { data: session } = useSession();

  const { data: aliases } = useEmailAliases();
  const [draftId, setDraftId] = useQueryState('draftId');
  // The composer's own new draft is not loaded: that would replace the composer while it is used.
  const [created, setCreated] = useState<string | null>(null);
  const [opened, setOpened] = useState(draftId);
  if (draftId !== created && draftId !== opened) setOpened(draftId);
  const {
    data: draft,
    isLoading: isDraftLoading,
    error: draftError,
  } = useDraft(opened ?? propDraftId ?? null);

  // Emptied only once it is on the page: React can throw a first render away and start again.
  const [restored] = useState(restoreStash);
  useEffect(() => {
    restoreStash = null;
  }, []);
  // An empty window would be saved over the draft.
  const unread = !!draftError && !draft && !restored;

  // Cast draft to our extended type that includes CC and BCC
  const typedDraft = draft as unknown as DraftType;
  // A saved reply stays in its conversation. Any other draft is alone in a thread of its own.
  const conversation = useMemo(
    () =>
      typedDraft?.inReplyTo
        ? {
            threadId: typedDraft.threadId ?? null,
            inReplyTo: typedDraft.inReplyTo,
            references: typedDraft.references,
          }
        : restored?.conversation,
    [typedDraft, restored],
  );

  const [, setIsDraftFailed] = useState(false);
  const trpc = useTRPC();
  const send = useSendEmail();
  const [isComposeOpen, setIsComposeOpen] = useQueryState('isComposeOpen');
  const [, setActiveReplyId] = useQueryState('activeReplyId');
  const [, setTo] = useQueryState('to');
  const { data: activeConnection } = useActiveConnection();
  const { data: connections } = useConnections();
  // From this mailbox's contacts: the address may come from a link, which could claim any name.
  const { data: known } = useQuery(
    trpc.contacts.suggest.queryOptions(
      { connectionId: activeConnection?.id ?? '', query: initialTo },
      { enabled: !!activeConnection && !!initialTo },
    ),
  );
  const { isLoading: settingsLoading } = useSettings();
  // If there was an error loading the draft, set the failed state
  useEffect(() => {
    if (draftError) {
      console.error('Error loading draft:', draftError);
      setIsDraftFailed(true);
      toast.error(m['common.composer.loadDraftFailed']());
      if (unread) close();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftError]);

  const { data: activeAccount } = useActiveConnection();

  const userEmail = activeAccount?.email || activeConnection?.email || session?.user?.email || '';
  const userName = activeAccount?.name || activeConnection?.name || session?.user?.name || '';

  const fromOf = (written: Written) => written.fromEmail || aliases?.[0]?.email || userEmail;
  const reopen = (written: Written, id: string | null | undefined, moved: boolean) => {
    // Its own From, chosen or not: another mailbox would fill in one of its own.
    restoreCompose({
      ...written,
      fromEmail: fromOf(written),
      conversation: moved ? undefined : conversation,
    });
    void setDraftId(moved ? null : (id ?? null));
    void setIsComposeOpen('true');
  };

  const handleSendEmail = async (data: SendData) => {
    const fromEmail = fromOf(data);
    const sendFrom = connections?.connections.find((c) => c.email === fromEmail);
    const fromName = sendFrom?.name ?? userName;

    const payload = {
      to: data.to.map((email) => ({ email, name: email?.split('@')[0] || email })),
      cc: data.cc?.map((email) => ({ email, name: email?.split('@')[0] || email })),
      bcc: data.bcc?.map((email) => ({ email, name: email?.split('@')[0] || email })),
      subject: data.subject,
      message: data.message,
      attachments: data.attachments,
      fromEmail: fromName.trim() ? `${fromName.replace(/[<>]/g, '')} <${fromEmail}>` : fromEmail,
      // The composer passes its own draft id; ours may be stale.
      draftId: data.draftId ?? draftId ?? undefined,
      signatureId: data.signatureId,
      serverSigns: true,
      scheduledAt: data.scheduledAt,
      ...(conversation && {
        threadId: conversation.threadId ?? undefined,
        headers: {
          'In-Reply-To': conversation.inReplyTo,
          References: conversation.references ?? conversation.inReplyTo,
        },
      }),
    };

    await send(payload, {
      reopen: (reopenedId = data.draftId, moved, reached) =>
        reopen(leaveOut(data, reached), reopenedId, moved),
      isOpen: data.isOpen,
      keep: data.keep,
      onSent: () => trackSent(data),
    });
  };

  const trackSent = (data: SendData) => {
    // Track different email sending scenarios
    if (data.cc && data.cc.length > 0 && data.bcc && data.bcc.length > 0) {
      posthog.capture('Create Email Sent with CC and BCC');
    } else if (data.cc && data.cc.length > 0) {
      posthog.capture('Create Email Sent with CC');
    } else if (data.bcc && data.bcc.length > 0) {
      posthog.capture('Create Email Sent with BCC');
    } else {
      posthog.capture('Create Email Sent');
    }
  };

  useEffect(() => {
    if (propDraftId && !draftId) {
      setDraftId(propDraftId);
    }
  }, [propDraftId, draftId, setDraftId]);

  // Process initial email addresses
  const processInitialEmails = (emailStr: string) => {
    if (!emailStr) return [];
    const cleanedAddresses = cleanEmailAddresses(emailStr);
    return cleanedAddresses || [];
  };

  const close = () => {
    setTo(null);
    setActiveReplyId(null);
    setIsComposeOpen(null);
    setDraftId(null);
  };
  // The composer's own close, once it is there: it saves first, and asks if it can't.
  const closeRef = useRef<() => unknown>(close);

  const base64ToFile = (base64: string, filename: string, mimeType: string): File | null => {
    try {
      const byteString = atob(base64);
      const byteArray = new Uint8Array(byteString.length);
      for (let i = 0; i < byteString.length; i++) {
        byteArray[i] = byteString.charCodeAt(i);
      }
      return new File([byteArray], filename, { type: mimeType });
    } catch (error) {
      console.error('Failed to convert base64 to file', error);
      return null;
    }
  };

  // convert the attachments into File[]
  const files: File[] = ((typedDraft?.attachments as Attachment[] | undefined) || [])
    .map((att: Attachment) => base64ToFile(att.body, att.filename, att.mimeType))
    .filter((file): file is File => file !== null);

  return (
    <>
      <Dialog open={!!isComposeOpen} onOpenChange={() => void closeRef.current()}>
        <div className="flex min-h-screen flex-col items-center justify-center gap-1">
          <div className="flex w-[750px] justify-start max-md:hidden">
            <DialogClose asChild className="flex">
              <button className="dark:bg-panelDark bg-raised flex items-center gap-1 rounded-lg px-2 py-1.5">
                <X className="fill-muted-foreground mt-0.5 h-3.5 w-3.5" />
                <span className="text-muted-foreground dark:text-foreground text-sm font-medium">
                  esc
                </span>
              </button>
            </DialogClose>
          </div>
          {unread ? null : isDraftLoading && !restored ? (
            <div className="flex h-[600px] w-full max-w-[750px] items-center justify-center rounded-2xl border">
              <div className="text-center">
                <div className="border-hairline border-t-primary mx-auto mb-4 h-6 w-6 animate-spin rounded-full border-2"></div>
                <p>{m['common.composer.loadingDraft']()}</p>
              </div>
            </div>
          ) : (
            <EmailComposer
              // Known before the draft is: one that is read late must not start the window again.
              key={opened ?? propDraftId ?? 'composer'}
              className="mb-12 rounded-2xl border max-md:mb-0 max-md:h-dvh max-md:max-h-none max-md:rounded-none max-md:border-0"
              onSendEmail={handleSendEmail}
              otherMailboxes={!conversation}
              draftThreading={conversation}
              initialUnsaved={!!restored}
              onReopen={reopen}
              onDraftCreated={setCreated}
              displayNames={new Map(known?.people.map(({ email, name }) => [email, name]))}
              initialMessage={restored?.message ?? (typedDraft?.content || initialBody)}
              initialTo={
                restored?.to ??
                (typedDraft?.to?.map((e: string) => e.replace(/[<>]/g, '')) ||
                  processInitialEmails(initialTo))
              }
              initialCc={
                restored?.cc ??
                (typedDraft?.cc?.map((e: string) => e.replace(/[<>]/g, '')) ||
                  processInitialEmails(initialCc))
              }
              initialBcc={
                restored?.bcc ??
                (typedDraft?.bcc?.map((e: string) => e.replace(/[<>]/g, '')) ||
                  processInitialEmails(initialBcc))
              }
              onClose={close}
              closeRef={closeRef}
              initialAttachments={restored?.attachments ?? files}
              initialFromEmail={restored ? restored.fromEmail : typedDraft?.fromEmail}
              initialSignatureId={restored ? restored.signatureId : typedDraft?.signatureId}
              initialSubject={restored?.subject ?? (typedDraft?.subject || initialSubject)}
              autofocus={false}
              settingsLoading={settingsLoading}
            />
          )}
        </div>
      </Dialog>
    </>
  );
}
