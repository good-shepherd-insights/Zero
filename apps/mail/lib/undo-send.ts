import { untilSwitch } from './tab-mailbox';
import { m } from '@/paraglide/messages';
import { errorText } from './error-text';
import { toast } from 'sonner';

let pendingSends = 0;
const warnIfSending = (e: BeforeUnloadEvent) => {
  if (pendingSends > 0) {
    e.preventDefault();
    e.returnValue = '';
  }
};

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
  pendingSends++;
  if (pendingSends === 1) window.addEventListener('beforeunload', warnIfSending);
  const settle = () => {
    pendingSends = Math.max(0, pendingSends - 1);
    if (pendingSends === 0) window.removeEventListener('beforeunload', warnIfSending);
  };

  let toastId: string | number = '';
  const failed = (text: string) =>
    toast.error(text, {
      id: toastId,
      // It may be the only copy left.
      duration: Infinity,
      closeButton: true,
      action: { label: m['outbox.reopen'](), onClick: reopen },
    });
  const now = async () => {
    if (!take()) return;
    toast.loading(m['outbox.sending'](), { id: toastId, action: undefined, duration: Infinity });
    try {
      await send();
      onSent?.();
      toast.success(sentText, { id: toastId, duration: 4000 });
    } catch (error) {
      console.error('Error sending email:', error);
      failed(errorText(error, m['pages.createEmail.failedToSendEmail']()));
    } finally {
      settle();
    }
  };
  const take = untilSwitch({
    send: now,
    drop: () => {
      if (!take()) return;
      settle();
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
