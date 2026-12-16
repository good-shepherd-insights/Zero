import {
  SettingsGroup,
  destructiveButton,
  field,
  primaryButton,
  rowClass,
  rowDescription,
  rowTitle,
  selectTrigger,
  subtleButton,
} from '@/components/settings/settings-ui';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { SettingsCard } from '@/components/settings/settings-card';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useTRPC } from '@/providers/query-provider';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Plus } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useState } from 'react';
import { toast } from 'sonner';

type Role = 'member' | 'admin';
type Invite = { localPart: string; name: string; sendTo: string; role: Role; domain?: string };

const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((part) => part[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

const day = (date: Date | string) =>
  new Date(date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

const Avatar = ({ name, pending }: { name: string; pending?: boolean }) => (
  <div
    aria-hidden="true"
    className={cn(
      'flex size-8 shrink-0 items-center justify-center rounded-lg text-xs',
      pending
        ? 'border border-dashed border-[#D4D4D4] text-[#8C8C8C] dark:border-[#3A3A3A] dark:text-[#6F6F6F]'
        : 'bg-[#F0F0F0] dark:bg-[#2A2A2A]',
    )}
  >
    {initials(name)}
  </div>
);

export default function TeamPage() {
  const trpc = useTRPC();
  const { data: team, refetch } = useQuery(trpc.team.get.queryOptions());
  const { mutateAsync: invite } = useMutation(trpc.team.invite.mutationOptions());
  const { mutateAsync: updateRole } = useMutation(trpc.team.updateRole.mutationOptions());
  const { mutateAsync: cancelInvite } = useMutation(trpc.team.cancelInvite.mutationOptions());
  const { mutateAsync: remove } = useMutation(trpc.team.remove.mutationOptions());
  const { mutateAsync: release } = useMutation(trpc.team.release.mutationOptions());
  const [open, setOpen] = useState(false);
  // A released address the invite dialog opens on; null for a blank invite.
  const [preset, setPreset] = useState<{ localPart: string; domain: string } | null>(null);
  const [removing, setRemoving] = useState<{ id: string; name: string; email: string } | null>(
    null,
  );

  if (team === undefined) return null;
  if (!team)
    return (
      <SettingsCard
        title="Team"
        description="Teams are for addresses on your own domain. Switch to one to see who's on it."
      >
        {null}
      </SettingsCard>
    );

  const isAdmin = team.myRole === 'owner' || team.myRole === 'admin';
  const run = (work: Promise<unknown>, done: string) =>
    work
      .then(() => {
        toast.success(done);
        void refetch();
        return true;
      })
      .catch((error: Error) => {
        toast.error(error.message);
        return false;
      });
  const send = (input: Invite) =>
    run(
      invite({ organizationId: team.id, domain: team.domain, ...input }),
      `Invite sent to ${input.sendTo}`,
    );

  return (
    <SettingsCard
      title="Team"
      description={`Everyone at ${team.name} with an address on ${team.domain}.`}
      action={
        isAdmin && (
          <InviteDialog
            key={preset ? `${preset.localPart}@${preset.domain}` : 'new'}
            business={team.name}
            domain={preset?.domain ?? team.domain}
            localPart={preset?.localPart}
            open={open}
            onOpenChange={(next) => {
              setOpen(next);
              if (!next) setPreset(null);
            }}
            onSend={(input) => send(input).then((sent) => sent && setOpen(false))}
          />
        )
      }
    >
      <SettingsGroup>
        {team.members.map((person) => (
          <div key={person.id} className={rowClass}>
            <Avatar name={person.name || person.email} />
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className={cn(rowTitle, 'flex items-center gap-2')}>
                <span className="truncate">{person.name}</span>
                {person.role === 'owner' && <Tag>Owner</Tag>}
                {person.you && <Tag>You</Tag>}
              </div>
              <p className={cn(rowDescription, 'truncate')}>{person.email}</p>
            </div>
            {isAdmin && person.role !== 'owner' ? (
              <Select
                value={person.role}
                onValueChange={(role) =>
                  run(
                    updateRole({
                      organizationId: team.id,
                      memberId: person.id,
                      role: role as Role,
                    }),
                    `${person.name} is now ${role === 'admin' ? 'an admin' : 'a member'}`,
                  )
                }
              >
                <SelectTrigger
                  className={cn(selectTrigger, 'md:w-[120px]')}
                  aria-label="Change role"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="member">Member</SelectItem>
                  <SelectItem value="admin">Admin</SelectItem>
                </SelectContent>
              </Select>
            ) : (
              person.role !== 'owner' && (
                <span className={rowDescription}>
                  {person.role === 'admin' ? 'Admin' : 'Member'}
                </span>
              )
            )}
            {isAdmin && person.role !== 'owner' && !person.you && (
              <Button variant="ghost" className={subtleButton} onClick={() => setRemoving(person)}>
                Remove
              </Button>
            )}
          </div>
        ))}
      </SettingsGroup>

      {team.invites.length > 0 && (
        <div className="space-y-2">
          <h2 className="text-muted-foreground pl-0.5 text-[13px] font-normal">Waiting to join</h2>
          <SettingsGroup>
            {team.invites.map((pending) => {
              const expired = new Date(pending.expiresAt) < new Date();
              return (
                <div key={pending.id} className={rowClass}>
                  <Avatar name={pending.name || pending.email} pending />
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className={cn(rowTitle, 'truncate')}>
                      {pending.name} · {pending.email}
                    </div>
                    <p className={cn(rowDescription, 'truncate', expired && 'text-[#B7791F]')}>
                      {expired
                        ? `Invite expired on ${day(pending.expiresAt)}`
                        : `Invite sent to ${pending.sendTo} · expires ${day(pending.expiresAt)}`}
                    </p>
                  </div>
                  {isAdmin && (
                    <div className="flex shrink-0 gap-1">
                      {pending.sendTo && (
                        <Button
                          variant="ghost"
                          className={subtleButton}
                          onClick={() =>
                            send({
                              localPart: pending.email.split('@')[0]!,
                              domain: pending.email.split('@')[1],
                              name: pending.name ?? '',
                              sendTo: pending.sendTo!,
                              role: pending.role === 'admin' ? 'admin' : 'member',
                            })
                          }
                        >
                          Resend
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        className={subtleButton}
                        onClick={() => run(cancelInvite({ id: pending.id }), 'Invite canceled')}
                      >
                        Cancel
                      </Button>
                    </div>
                  )}
                </div>
              );
            })}
          </SettingsGroup>
        </div>
      )}

      {team.handedOver.length > 0 && (
        <div className="space-y-2">
          <h2 className="text-muted-foreground pl-0.5 text-[13px] font-normal">
            Mailboxes you hold
          </h2>
          <SettingsGroup>
            {team.handedOver.map((held) => (
              <div key={held.connectionId} className={rowClass}>
                <Avatar name={held.name || held.address} />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className={cn(rowTitle, 'truncate')}>{held.address}</div>
                  <p className={rowDescription}>
                    {held.released
                      ? 'Released. Invite someone to this address and they take the mailbox over, mail included.'
                      : `${held.name || 'Its owner'} was removed on ${day(held.since)}. The mail is yours to read in your mailboxes.`}
                  </p>
                </div>
                {held.released ? (
                  <Button
                    variant="ghost"
                    className={subtleButton}
                    onClick={() => {
                      const [localPart = '', domain = team.domain] = held.address.split('@');
                      setPreset({ localPart, domain });
                      setOpen(true);
                    }}
                  >
                    Invite
                  </Button>
                ) : (
                  <Button
                    variant="ghost"
                    className={subtleButton}
                    onClick={() =>
                      run(
                        release({ organizationId: team.id, connectionId: held.connectionId }),
                        `${held.address} is free to invite`,
                      )
                    }
                  >
                    Release address
                  </Button>
                )}
              </div>
            ))}
          </SettingsGroup>
          <p className={rowDescription}>
            Releasing frees the address for a new invite. The removed person can no longer sign in
            with it. Mail stays with the mailbox.
          </p>
        </div>
      )}

      <p className={rowDescription}>
        {isAdmin
          ? 'Admins can invite people, change roles, and remove anyone but the owner and themselves.'
          : 'Ask an admin to invite someone or change a role.'}
      </p>

      <Dialog open={!!removing} onOpenChange={(next) => !next && setRemoving(null)}>
        <DialogContent showOverlay className="rounded-2xl sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle className="text-[15px]">Remove {removing?.name}?</DialogTitle>
            <DialogDescription className="text-[13px] leading-normal">
              {removing?.name.split(' ')[0]} is signed out and leaves {team.name}. Their mailbox,{' '}
              {removing?.email}, moves to you with all its mail. Nothing is deleted.
            </DialogDescription>
          </DialogHeader>
          <p className={rowDescription}>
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
              onClick={() =>
                removing &&
                run(
                  remove({ organizationId: team.id, memberId: removing.id }),
                  `${removing.name} was removed`,
                ).then((done) => done && setRemoving(null))
              }
            >
              Remove {removing?.name.split(' ')[0]}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </SettingsCard>
  );
}

const Tag = ({ children }: { children: React.ReactNode }) => (
  <span className="rounded-md bg-[#F0F0F0] px-1.5 py-0.5 text-[11px] font-medium text-[#6B6B6B] dark:bg-[#262626] dark:text-[#A3A3A3]">
    {children}
  </span>
);

function InviteDialog({
  business,
  domain,
  localPart = '',
  open,
  onOpenChange,
  onSend,
}: {
  business: string;
  domain: string;
  localPart?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSend: (input: Invite) => Promise<unknown>;
}) {
  const [input, setInput] = useState<Invite>({
    localPart,
    domain,
    name: '',
    sendTo: '',
    role: 'member',
  });
  const [sending, setSending] = useState(false);
  const set = (key: keyof Invite) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setInput({ ...input, [key]: e.target.value });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button variant="ghost" className={cn(subtleButton, 'gap-1.5')}>
          <Plus className="size-3.5" />
          Invite
        </Button>
      </DialogTrigger>
      <DialogContent showOverlay className="rounded-2xl sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle className="text-[15px]">Invite to {business}</DialogTitle>
          <DialogDescription className="text-[13px]">
            They get their own address on {domain}. It opens when they accept.
          </DialogDescription>
        </DialogHeader>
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
              <span className="text-muted-foreground">@{domain}</span>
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
      </DialogContent>
    </Dialog>
  );
}
