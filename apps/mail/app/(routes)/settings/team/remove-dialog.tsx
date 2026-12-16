import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import { ghostButton, primaryButton, rowDescription } from '@/components/settings/settings-ui';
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
      <DialogContent showOverlay className="flex flex-col gap-3.5 rounded-2xl p-5 sm:max-w-[440px]">
        <DialogTitle className="text-[15px]">Remove {name}?</DialogTitle>
        <DialogDescription className="text-[13px] leading-normal">
          {first} is signed out and leaves {business}. Their mailbox, {person?.email}, moves to you
          with all its mail. Nothing is deleted.
        </DialogDescription>
        <p className={cn(rowDescription, 'leading-normal')}>
          You'll find it under Mailboxes you hold. Release the address there when you want to give
          it to someone new.
        </p>
        <div className="mt-1 flex justify-end gap-2">
          <DialogClose asChild>
            <Button type="button" variant="ghost" className={ghostButton}>
              Cancel
            </Button>
          </DialogClose>
          <Button
            variant="destructive"
            className={cn(primaryButton, 'bg-destructive hover:bg-destructive/90')}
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
