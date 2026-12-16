import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  field,
  primaryButton,
  rowDescription,
  subtleButton,
} from '@/components/settings/settings-ui';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import type { Invite } from './team-ui';
import { cn } from '@/lib/utils';
import { useState } from 'react';

export function InviteDialog({
  business,
  domain,
  initial,
  onClose,
  onSend,
}: {
  business: string;
  domain: string;
  /** Opens it with these filled in (a released address); null keeps it closed. */
  initial: Partial<Invite> | null;
  onClose: () => void;
  onSend: (input: Invite) => Promise<unknown>;
}) {
  return (
    <Dialog open={!!initial} onOpenChange={(open) => !open && onClose()}>
      <DialogContent showOverlay className="rounded-2xl sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle className="text-[15px]">Invite to {business}</DialogTitle>
          <DialogDescription className="text-[13px]">
            They get their own address on {initial?.domain ?? domain}. It opens when they accept.
          </DialogDescription>
        </DialogHeader>
        {/* Mounted only while open, so each opening starts from `initial`. */}
        {initial && <InviteForm domain={domain} initial={initial} onSend={onSend} />}
      </DialogContent>
    </Dialog>
  );
}

function InviteForm({
  domain,
  initial,
  onSend,
}: {
  domain: string;
  initial: Partial<Invite>;
  onSend: (input: Invite) => Promise<unknown>;
}) {
  const [input, setInput] = useState<Invite>({
    localPart: '',
    name: '',
    sendTo: '',
    role: 'member',
    ...initial,
  });
  const [sending, setSending] = useState(false);
  const set = (key: keyof Invite) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setInput({ ...input, [key]: e.target.value });

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        setSending(true);
        void onSend(input).finally(() => setSending(false));
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor="invite-name" className="text-[13px]">
          Name
        </Label>
        <Input
          id="invite-name"
          required
          className={field}
          value={input.name}
          onChange={set('name')}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="invite-address" className="text-[13px]">
          Their address
        </Label>
        <div className={cn(field, 'flex h-9 items-center border px-3')}>
          <input
            id="invite-address"
            required
            autoCapitalize="none"
            className="min-w-0 flex-1 bg-transparent outline-none"
            value={input.localPart}
            onChange={set('localPart')}
          />
          <span className="text-muted-foreground">@{input.domain ?? domain}</span>
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="invite-send-to" className="text-[13px]">
          Send the invite to
        </Label>
        <Input
          id="invite-send-to"
          type="email"
          required
          className={field}
          value={input.sendTo}
          onChange={set('sendTo')}
        />
        <p className={rowDescription}>An email they use today. The link works for 7 days.</p>
      </div>
      <div className="space-y-1.5">
        <span className="text-[13px] font-medium">Role</span>
        <div role="radiogroup" aria-label="Role" className="flex gap-2">
          {(['member', 'admin'] as const).map((role) => (
            <Button
              key={role}
              type="button"
              role="radio"
              aria-checked={input.role === role}
              variant="ghost"
              className={cn(
                subtleButton,
                'flex-1',
                input.role === role && 'ring-1 ring-[#006FFE]/60',
              )}
              onClick={() => setInput({ ...input, role })}
            >
              {role === 'admin' ? 'Admin' : 'Member'}
            </Button>
          ))}
        </div>
        <p className={rowDescription}>Admins can invite people and change roles.</p>
      </div>
      <div className="flex justify-end gap-2 pt-1">
        <DialogClose asChild>
          <Button type="button" variant="ghost" className={subtleButton}>
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" className={primaryButton} disabled={sending}>
          Send invite
        </Button>
      </div>
    </form>
  );
}
