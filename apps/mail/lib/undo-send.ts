import { errorText, isRefusal } from './error-text';
import { untilSwitch } from './tab-mailbox';
import { m } from '@/paraglide/messages';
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

const openings = new EventTarget();
/** Tells what still tries to save this draft that it is open again: newer words may follow. */
export const draftOpened = (id: string) => openings.dispatchEvent(new Event(id));
/** Aborts once the draft is opened again, from the moment its composer goes. */
export const untilOpened = (id: string | null) => {
  const trying = new AbortController();
  const { signal } = trying;
  if (id) openings.addEventListener(id, () => trying.abort(), { signal });
  return trying;
};

/**
 * `offerAgain` for a draft that could not be saved. Goes on trying `save` while it is shown, with
 * growing pauses and at most `tries` times, and goes once that worked. The server's refusal ends it:
 * its mailbox is gone, say.
 */
export const offerDraftAgain = (
  text: string,
  reopen: () => void,
  {
    save,
    tries,
    trying,
    settle,
  }: {
    save: () => Promise<unknown>;
    tries: number;
    trying: AbortController;
    settle: () => void;
  },
) => {
  const done = () => {
    trying.abort();
    settle();
  };
  const id = offerAgain(text, reopen, { settle: done });
  const tryIn = (seconds: number, left: number) =>
    left &&
    setTimeout(async () => {
      if (trying.signal.aborted) return;
      try {
        await save();
      } catch (error) {
        if (!isRefusal(error)) tryIn(Math.min(seconds * 2, 60), left - 1);
        return;
      }
      // Opened while it was on its way: whether that shows these words is not known.
      if (trying.signal.aborted) return;
      done();
      toast.dismiss(id);
    }, seconds * 1000);
  tryIn(5, tries);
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
