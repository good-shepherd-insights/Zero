import {
  SettingsGroup,
  ghostButton,
  rowClass,
  rowDescription,
  rowTitle,
  selectTrigger,
  subtleButton,
} from '@/components/settings/settings-ui';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { SettingsCard } from '@/components/settings/settings-card';
import { Initials, RoleTag } from '@/components/settings/people';
import { useMutation, useQuery } from '@tanstack/react-query';
import { day, type Invite, type Role } from './team-ui';
import { useTRPC } from '@/providers/query-provider';
import { canRemove, splitAddress } from '@/lib/team';
import { HeldMailboxes } from './held-mailboxes';
import { Button } from '@/components/ui/button';
import { useSession } from '@/lib/auth-client';
import { RemoveDialog } from './remove-dialog';
import { InviteDialog } from './invite-dialog';
import { Plus } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useState } from 'react';
import { toast } from 'sonner';

export default function TeamPage() {
  const trpc = useTRPC();
  const { data: team, refetch } = useQuery(trpc.team.get.queryOptions());
  const { mutateAsync: invite } = useMutation(trpc.team.invite.mutationOptions());
  const { mutateAsync: updateRole } = useMutation(trpc.team.updateRole.mutationOptions());
  const { mutateAsync: cancelInvite } = useMutation(trpc.team.cancelInvite.mutationOptions());
  const { mutateAsync: remove } = useMutation(trpc.team.remove.mutationOptions());
  const { mutateAsync: release } = useMutation(trpc.team.release.mutationOptions());
  const { data: session } = useSession();
  // What the invite dialog opens with; null while it is closed.
  const [inviting, setInviting] = useState<Partial<Invite> | null>(null);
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
          <Button
            variant="ghost"
            className={cn(subtleButton, 'gap-1.5')}
            onClick={() => setInviting({})}
          >
            <Plus className="size-3.5" />
            Invite
          </Button>
        )
      }
    >
      <InviteDialog
        business={team.name}
        domain={team.domain}
        initial={inviting}
        onClose={() => setInviting(null)}
        onSend={(input) => send(input).then((sent) => sent && setInviting(null))}
      />
      <RemoveDialog
        business={team.name}
        person={removing}
        onClose={() => setRemoving(null)}
        onRemove={(person) =>
          run(
            remove({ organizationId: team.id, memberId: person.id }),
            `${person.name || person.email} was removed`,
          ).then((removed) => removed && setRemoving(null))
        }
      />
      <SettingsGroup>
        {team.members.map((person) => (
          <div key={person.id} className={rowClass}>
            <Initials name={person.name || person.email} />
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className={cn(rowTitle, 'flex items-center gap-2')}>
                <span className="truncate">{person.name}</span>
                {person.email.toLowerCase() === session?.user.email.toLowerCase() && (
                  <RoleTag>You</RoleTag>
                )}
                {person.role === 'owner' && <RoleTag>Owner</RoleTag>}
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
            {isAdmin && (
              <Button
                variant="ghost"
                className={cn(
                  ghostButton,
                  !canRemove(team.myRole, person, session?.user.email) && 'invisible',
                )}
                onClick={() => setRemoving(person)}
              >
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
                  <Initials name={pending.name || pending.email} pending />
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
                          className={ghostButton}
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
                        className={ghostButton}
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

      <HeldMailboxes
        held={team.handedOver}
        onInvite={(address) => setInviting(splitAddress(address))}
        onRelease={(mailbox) =>
          run(
            release({ organizationId: team.id, connectionId: mailbox.connectionId }),
            `${mailbox.address} can be invited again`,
          )
        }
      />

      {/* With held mailboxes, their release note is the footnote. */}
      {!team.handedOver.length && (
        <p className={rowDescription}>
          {isAdmin
            ? 'Admins can remove anyone but the owner and themselves.'
            : 'Ask an admin to invite someone or change a role.'}
        </p>
      )}
    </SettingsCard>
  );
}
