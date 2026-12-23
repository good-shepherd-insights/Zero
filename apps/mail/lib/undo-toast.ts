import { untilSwitch } from './tab-mailbox';
import { m } from '@/paraglide/messages';
import { toast } from 'sonner';

/**
 * Says what was done and offers Undo. `send` runs once the toast is gone or the mailbox is
 * switched, `undo` when the person takes it back or the mailbox is gone: one of them, once.
 */
export function undoToast(
  message: string,
  { send, undo, duration }: { send: () => Promise<unknown>; undo: () => void; duration: number },
) {
  const now = async () => {
    toast.dismiss(id);
    if (settle()) await send();
  };
  const drop = () => {
    toast.dismiss(id);
    if (settle()) undo();
  };
  const settle = untilSwitch({ send: now, drop });
  const id = toast(message, {
    duration,
    onAutoClose: now,
    onDismiss: now,
    action: { label: m['contacts.undo'](), onClick: drop },
  });
}
