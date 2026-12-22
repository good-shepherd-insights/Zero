import { Dialog, DialogClose, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { field, primaryButton, subtleButton } from '@/components/settings/settings-ui';
import { nameMaxLength } from '@zero/server/mailbox-profile';
import { errorText, isRefusal } from '@/lib/error-text';
import { useTRPC } from '@/providers/query-provider';
import { useMutation } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { m } from '@/paraglide/messages';
import { cn } from '@/lib/utils';
import { useState } from 'react';
import { z } from 'zod';

type Person = { email: string; name: string };

/** Adds someone, or renames them. */
export function ContactDialog({
  connectionId,
  editing,
  onClose,
  onSaved,
}: {
  connectionId: string;
  editing: Person | 'new' | null;
  onClose: () => void;
  onSaved: (email: string) => void;
}) {
  return (
    <Dialog open={!!editing} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        showOverlay
        aria-describedby={undefined}
        className="w-[calc(100vw-32px)] rounded-2xl sm:max-w-[400px]"
      >
        <DialogTitle className="mb-1 text-[15px]">
          {editing === 'new' ? m['contacts.addContact']() : m['contacts.edit']()}
        </DialogTitle>
        {/* Mounted only while open, so each opening starts afresh. */}
        {editing && (
          <ContactForm
            connectionId={connectionId}
            person={editing === 'new' ? null : editing}
            onSaved={onSaved}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function ContactForm({
  connectionId,
  person,
  onSaved,
}: {
  connectionId: string;
  person: Person | null;
  onSaved: (email: string) => void;
}) {
  const trpc = useTRPC();
  const save = useMutation(trpc.contacts.save.mutationOptions());
  const [name, setName] = useState(person?.name ?? '');
  const [email, setEmail] = useState(person?.email ?? '');
  const [invalid, setInvalid] = useState(false);
  const refused = isRefusal(save.error);
  const error = invalid
    ? m['contacts.fullAddress']()
    : save.isError && errorText(save.error, refused ? m['contacts.fullAddress']() : undefined);

  return (
    <form
      className="space-y-4"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const address = email.trim().toLowerCase();
        if (!z.string().email().safeParse(address).success) return setInvalid(true);
        save.mutate(
          // Someone known who is added without a name keeps theirs; emptied here, it goes.
          { connectionId, email: address, name: person ? name : name.trim() || undefined },
          { onSuccess: () => onSaved(address) },
        );
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor="contact-name" className="text-[13px]">
          {m['contacts.name']()}
        </Label>
        <Input
          id="contact-name"
          autoFocus
          className={field}
          value={name}
          maxLength={nameMaxLength}
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="contact-email" className="text-[13px]">
          {m['contacts.email']()}
        </Label>
        <Input
          id="contact-email"
          type="email"
          disabled={!!person}
          className={cn(field, (invalid || refused) && 'border-destructive')}
          aria-invalid={invalid || refused}
          aria-describedby={error ? 'contact-error' : undefined}
          value={email}
          maxLength={254}
          onChange={(event) => {
            setEmail(event.target.value);
            setInvalid(false);
            save.reset();
          }}
        />
        {error && (
          <p id="contact-error" role="alert" className="text-destructive text-[13px]">
            {error}
          </p>
        )}
      </div>
      <div className="flex justify-end gap-2 pt-1">
        <DialogClose asChild>
          <Button type="button" variant="ghost" className={subtleButton}>
            {m['contacts.cancel']()}
          </Button>
        </DialogClose>
        <Button
          type="submit"
          className={primaryButton}
          disabled={!email.trim() || invalid || refused || save.isPending}
        >
          {person ? m['contacts.save']() : m['contacts.addContact']()}
        </Button>
      </div>
    </form>
  );
}
