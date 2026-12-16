import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { destructiveButton, rowDescription, subtleButton } from '@/components/settings/settings-ui';
import { Button } from '@/components/ui/button';
import { firstName } from '@/lib/team';
import { cn } from '@/lib/utils';
import { useState } from 'react';

type Person = { id: string; name: string; email: string };

/** Confirms removing someone: they are signed out and their mailbox moves to the admin. */
export function RemoveDialog({
  business,
  person,
  onClose,
  onRemove,
}: {
  business: string;
  /** Who is being removed; null keeps it closed. */
  person: Person | null;
  onClose: () => void;
  onRemove: (person: Person) => Promise<unknown>;
}) {
  const [removing, setRemoving] = useState(false);
  const name = person?.name || person?.email || '';
  const first = firstName(name);
  return (
    <Dialog open={!!person} onOpenChange={(open) => !open && onClose()}>
      <DialogContent showOverlay className="rounded-2xl sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle className="text-[15px]">Remove {name}?</DialogTitle>
          <DialogDescription className="text-[13px] leading-normal">
            {first} is signed out and leaves {business}. Their mailbox, {person?.email}, moves to
            you with all its mail. Nothing is deleted.
          </DialogDescription>
        </DialogHeader>
        <p className={cn(rowDescription, 'leading-normal')}>
          You'll find it under Mailboxes you hold. Release the address there when you want to give
          it to someone new.
        </p>
        <div className="flex justify-end gap-2 pt-1">
          <DialogClose asChild>
            <Button type="button" variant="ghost" className={subtleButton}>
              Cancel
            </Button>
          </DialogClose>
          <Button
            className={destructiveButton}
            disabled={removing}
            onClick={() => {
              if (!person) return;
              setRemoving(true);
              void onRemove(person).finally(() => setRemoving(false));
            }}
          >
            Remove {first}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
