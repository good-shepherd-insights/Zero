import { m } from '@/paraglide/messages';
import { errorText } from './error-text';
import { toast } from 'sonner';

/** How long a send waits before it actually goes out, so it can be undone. */
export const UNDO_SEND_MS = 5000;

let pendingSends = 0;
const warnIfSending = (e: BeforeUnloadEvent) => {
  if (pendingSends > 0) {
    e.preventDefault();
    e.returnValue = '';
  }
};

/**
 * Gmail-style send: the caller has already closed its composer. One toast offers Undo for
 * UNDO_SEND_MS, then turns into "Sending…" and "Sent". Undo or a failure calls `reopen`.
 */
export function sendWithUndo({
  send,
  reopen,
  onSent,
  sentText = m['pages.createEmail.emailSent'](),
}: {
  send: () => Promise<unknown>;
  reopen: () => void;
  onSent?: () => void;
  sentText?: string;
}) {
  pendingSends++;
  if (pendingSends === 1) window.addEventListener('beforeunload', warnIfSending);
  const settle = () => {
    pendingSends = Math.max(0, pendingSends - 1);
    if (pendingSends === 0) window.removeEventListener('beforeunload', warnIfSending);
  };

  let toastId: string | number = '';
  const timer = setTimeout(async () => {
    toast.loading(m['outbox.sending'](), { id: toastId, action: undefined, duration: Infinity });
    try {
      await send();
      onSent?.();
      toast.success(sentText, { id: toastId, duration: 4000 });
    } catch (error) {
      console.error('Error sending email:', error);
      toast.error(errorText(error, m['pages.createEmail.failedToSendEmail']()), {
        id: toastId,
        duration: 10000,
        action: { label: m['outbox.reopen'](), onClick: reopen },
      });
    } finally {
      settle();
    }
  }, UNDO_SEND_MS);

  toastId = toast(m['outbox.sending'](), {
    duration: Infinity,
    action: {
      label: m['outbox.undo'](),
      onClick: () => {
        clearTimeout(timer);
        settle();
        reopen();
      },
    },
  });
}
