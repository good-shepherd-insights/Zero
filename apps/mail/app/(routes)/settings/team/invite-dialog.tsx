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
import { m } from '@/paraglide/messages';
import type { Invite } from './team-ui';
import { cn } from '@/lib/utils';
import { useState } from 'react';

export function InviteDialog({
  business,
  domain,
  owner,
  initial,
  onClose,
  onSend,
}: {
  business: string;
  domain: string;
  /** Only the owner invites admins. */
  owner: boolean;
  /** Opens it with these filled in (a released address); null keeps it closed. */
  initial: Partial<Invite> | null;
  onClose: () => void;
  onSend: (input: Invite) => Promise<unknown>;
}) {
  return (
    <Dialog open={!!initial} onOpenChange={(open) => !open && onClose()}>
      <DialogContent showOverlay className="rounded-2xl sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle className="text-[15px]">
            {m['pages.settings.team.inviteTitle']({ business })}
          </DialogTitle>
          <DialogDescription className="text-[13px]">
            {m['pages.settings.team.inviteDescription']({ domain: initial?.domain ?? domain })}
          </DialogDescription>
        </DialogHeader>
        {/* Mounted only while open, so each opening starts from `initial`. */}
        {initial && <InviteForm domain={domain} owner={owner} initial={initial} onSend={onSend} />}
      </DialogContent>
    </Dialog>
  );
}

function InviteForm({
  domain,
  owner,
  initial,
  onSend,
}: {
  domain: string;
  owner: boolean;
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
      className="mt-4 space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        setSending(true);
        void onSend(input).finally(() => setSending(false));
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor="invite-name" className="text-[13px]">
          {m['pages.settings.team.name']()}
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
          {m['pages.settings.team.theirAddress']()}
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
          {m['pages.settings.team.sendInviteTo']()}
        </Label>
        <Input
          id="invite-send-to"
          type="email"
          required
          className={field}
          value={input.sendTo}
          onChange={set('sendTo')}
        />
        <p className={rowDescription}>{m['pages.settings.team.sendInviteToHint']()}</p>
      </div>
      {owner && (
        <div className="space-y-1.5">
          <span className="text-[13px] font-medium">{m['pages.settings.team.role']()}</span>
          <div
            role="radiogroup"
            aria-label={m['pages.settings.team.role']()}
            className="flex gap-2"
          >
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
                  input.role === role && 'ring-primary/60 ring-1',
                )}
                onClick={() => setInput({ ...input, role })}
              >
                {role === 'admin'
                  ? m['pages.settings.team.admin']()
                  : m['pages.settings.team.member']()}
              </Button>
            ))}
          </div>
          <p className={rowDescription}>{m['pages.settings.team.roleHint']()}</p>
        </div>
      )}
      <div className="flex justify-end gap-2 pt-1">
        <DialogClose asChild>
          <Button type="button" variant="ghost" className={subtleButton}>
            {m['pages.settings.team.cancel']()}
          </Button>
        </DialogClose>
        <Button type="submit" className={primaryButton} disabled={sending}>
          {m['pages.settings.team.sendInvite']()}
        </Button>
      </div>
    </form>
  );
}
