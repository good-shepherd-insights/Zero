import { untilSwitch } from './tab-mailbox';
import { m } from '@/paraglide/messages';
import { errorText } from './error-text';
import { toast } from 'sonner';

/** Emails only this page has: waiting, on their way, or failed and not reopened or closed yet. */
const unsent = new Set<object>();
const warnIfUnsent = (e: BeforeUnloadEvent) => {
  e.preventDefault();
  e.returnValue = '';
};
/** Asks before the page is left, until what it returns is called. */
export const keepPage = () => {
  const email = {};
  unsent.add(email);
  window.addEventListener('beforeunload', warnIfUnsent);
  return () => {
    unsent.delete(email);
    if (!unsent.size) window.removeEventListener('beforeunload', warnIfUnsent);
  };
};

/** What went wrong with an email this page may have the only copy of. Stays, to open it again. */
export const offerAgain = (
  text: string,
  reopen: () => void,
  { id, settle = keepPage() }: { id?: string | number; settle?: () => void } = {},
) =>
  toast.error(text, {
    id,
    duration: Infinity,
    closeButton: true,
    onDismiss: settle,
    action: {
      label: m['outbox.reopen'](),
      onClick: () => {
        settle();
        reopen();
      },
    },
  });

/**
 * Gmail-style send: the caller has already closed its composer. One toast offers Undo for
 * `undoSeconds` (the person's setting), then turns into "Sending…" and "Sent". A switch of mailbox
 * sends it at once. Undo calls `reopen`; so does the button shown when it failed, or when its mailbox
 * is gone before it was sent.
 */
export function sendWithUndo({
  send,
  reopen,
  onSent,
  sentText = m['pages.createEmail.emailSent'](),
  undoSeconds,
}: {
  send: () => Promise<unknown>;
  reopen: () => void;
  onSent?: () => void;
  sentText?: string;
  undoSeconds: number;
}) {
  const settle = keepPage();
  let toastId: string | number = '';
  const failed = (text: string) => offerAgain(text, reopen, { id: toastId, settle });
  const now = async () => {
    if (!take()) return;
    toast.loading(m['outbox.sending'](), { id: toastId, action: undefined, duration: Infinity });
    try {
      await send();
      settle();
      onSent?.();
      toast.success(sentText, { id: toastId, duration: 4000 });
    } catch (error) {
      console.error('Error sending email:', error);
      failed(errorText(error, m['pages.createEmail.failedToSendEmail']()));
    }
  };
  const take = untilSwitch({
    send: now,
    drop: () => {
      if (!take()) return;
      failed(m['pages.createEmail.failedToSendEmail']());
    },
  });
  setTimeout(now, undoSeconds * 1000);

  toastId = toast(m['outbox.sending'](), {
    duration: Infinity,
    action: {
      label: m['outbox.undo'](),
      onClick: () => {
        if (!take()) return;
        settle();
        reopen();
      },
    },
  });
}
