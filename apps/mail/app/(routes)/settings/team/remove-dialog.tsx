import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import { ghostButton, primaryButton, rowDescription } from '@/components/settings/settings-ui';
import { Button } from '@/components/ui/button';
import { m } from '@/paraglide/messages';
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
        <DialogTitle className="text-[15px]">
          {m['pages.settings.team.removeTitle']({ name })}
        </DialogTitle>
        <DialogDescription className="text-[13px] leading-normal">
          {m['pages.settings.team.removeDescription']({
            first,
            business,
            email: person?.email ?? '',
          })}
        </DialogDescription>
        <p className={cn(rowDescription, 'leading-normal')}>
          {m['pages.settings.team.removeHint']()}
        </p>
        <div className="mt-1 flex justify-end gap-2">
          <DialogClose asChild>
            <Button type="button" variant="ghost" className={ghostButton}>
              {m['pages.settings.team.cancel']()}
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
            {m['pages.settings.team.removeConfirm']({ first })}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
