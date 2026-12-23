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
import { TurnSendingOn } from '@/components/mail/paused-sending';
import { Initials, RoleTag } from '@/components/settings/people';
import { canRemove, isManager, splitAddress } from '@/lib/team';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useTRPC } from '@/providers/query-provider';
import { day, isRole, type Invite } from './team-ui';
import { HeldMailboxes } from './held-mailboxes';
import { Button } from '@/components/ui/button';
import { useSession } from '@/lib/auth-client';
import { RemoveDialog } from './remove-dialog';
import { InviteDialog } from './invite-dialog';
import { errorText } from '@/lib/error-text';
import { m } from '@/paraglide/messages';
import { Plus } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useState } from 'react';
import { toast } from 'sonner';

// On a phone the buttons go on their own line, so the name and address keep the row's width.
const phoneRow = cn(rowClass, 'max-md:flex-wrap');
const actions = 'flex shrink-0 items-center max-md:w-full max-md:pl-11';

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
        title={m['pages.settings.team.title']()}
        description={m['pages.settings.team.noBusiness']()}
      >
        {null}
      </SettingsCard>
    );

  const isOwner = team.myRole === 'owner';
  const isAdmin = isManager(team.myRole);
  const run = (work: Promise<unknown>, done: string) =>
    work
      .then(() => {
        toast.success(done);
        return true;
      })
      .catch((error: unknown) => {
        toast.error(errorText(error));
        return false;
      })
      // A refusal can still change the team (an invite saved, its email refused): read it again either way.
      .finally(() => void refetch());
  const send = (input: Invite) =>
    run(
      invite({ organizationId: team.id, domain: team.domain, ...input }),
      m['pages.settings.team.inviteSent']({ email: input.sendTo }),
    );

  return (
    <SettingsCard
      title={m['pages.settings.team.title']()}
      description={m['pages.settings.team.description']({
        business: team.name,
        domain: team.domain,
      })}
      action={
        isAdmin && (
          <Button
            variant="ghost"
            className={cn(subtleButton, 'gap-1.5')}
            onClick={() => setInviting({})}
          >
            <Plus className="size-3.5" />
            {m['pages.settings.team.invite']()}
          </Button>
        )
      }
    >
      <InviteDialog
        business={team.name}
        domain={team.domain}
        owner={isOwner}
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
            remove({ organizationId: team.id, memberId: person.id }).then(({ renews }) => {
              if (renews) toast.warning(m['linkedAccount.stillRenews']());
            }),
            m['pages.settings.team.removed']({ name: person.name || person.email }),
          ).then((removed) => removed && setRemoving(null))
        }
      />
      <SettingsGroup>
        {team.members.map((person) => (
          <div key={person.id} className={cn(rowClass, 'flex-wrap')}>
            <Initials name={person.name || person.email} />
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className={cn(rowTitle, 'flex items-center gap-2')}>
                <span className="truncate">{person.name}</span>
                {person.email.toLowerCase() === session?.user.email.toLowerCase() && (
                  <RoleTag>{m['pages.settings.team.you']()}</RoleTag>
                )}
                {person.role === 'owner' && <RoleTag>{m['pages.settings.team.owner']()}</RoleTag>}
              </div>
              <p className={cn(rowDescription, 'truncate')}>{person.email}</p>
            </div>
            <div className={cn(actions, 'gap-3', person.role === 'owner' && 'max-md:hidden')}>
              {isOwner && person.role !== 'owner' ? (
                <Select
                  value={person.role}
                  onValueChange={(role) =>
                    isRole(role) &&
                    run(
                      updateRole({ organizationId: team.id, memberId: person.id, role }),
                      role === 'admin'
                        ? m['pages.settings.team.nowAdmin']({ name: person.name })
                        : m['pages.settings.team.nowMember']({ name: person.name }),
                    )
                  }
                >
                  <SelectTrigger
                    className={cn(selectTrigger, 'w-[120px] md:w-[120px]')}
                    aria-label={m['pages.settings.team.changeRole']()}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="member">{m['pages.settings.team.member']()}</SelectItem>
                    <SelectItem value="admin">{m['pages.settings.team.admin']()}</SelectItem>
                  </SelectContent>
                </Select>
              ) : (
                person.role !== 'owner' && (
                  <span className={rowDescription}>
                    {person.role === 'admin'
                      ? m['pages.settings.team.admin']()
                      : m['pages.settings.team.member']()}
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
                  {m['pages.settings.team.remove']()}
                </Button>
              )}
            </div>
            {team.paused && person.pausedMailboxes.length > 0 && (
              <div className="-mt-0.5 flex w-full gap-3 pl-11 max-md:flex-col max-md:items-start md:items-center">
                <p className="text-warning flex-1 text-[13px] leading-[18px]">
                  {m['pausedSending.member'](team.paused)}
                </p>
                <TurnSendingOn connectionIds={person.pausedMailboxes} />
              </div>
            )}
          </div>
        ))}
      </SettingsGroup>

      {team.invites.length > 0 && (
        <div className="space-y-2">
          <h2 className="text-muted-foreground pl-0.5 text-[13px] font-normal">
            {m['pages.settings.team.waitingToJoin']()}
          </h2>
          <SettingsGroup>
            {team.invites.map((pending) => {
              const { sendTo } = pending;
              const [localPart, domain] = pending.email.split('@');
              const expired = new Date(pending.expiresAt) < new Date();
              return (
                <div key={pending.id} className={phoneRow}>
                  <Initials name={pending.name || pending.email} pending />
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className={cn(rowTitle, 'truncate')}>
                      {pending.name} · {pending.email}
                    </div>
                    <p className={cn(rowDescription, 'truncate', expired && 'text-warning')}>
                      {expired
                        ? m['pages.settings.team.inviteExpired']({ date: day(pending.expiresAt) })
                        : pending.sendTo
                          ? m['pages.settings.team.invitePending']({
                              email: pending.sendTo,
                              date: day(pending.expiresAt),
                            })
                          : m['pages.settings.team.inviteExpires']({
                              date: day(pending.expiresAt),
                            })}
                    </p>
                  </div>
                  {isAdmin && (
                    <div className={cn(actions, 'gap-1')}>
                      {sendTo && (isOwner || pending.role !== 'admin') && (
                        <Button
                          variant="ghost"
                          className={ghostButton}
                          onClick={() =>
                            send({
                              localPart,
                              domain,
                              name: pending.name ?? '',
                              sendTo,
                              role: pending.role === 'admin' ? 'admin' : 'member',
                            })
                          }
                        >
                          {m['pages.settings.team.resend']()}
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        className={ghostButton}
                        onClick={() =>
                          run(
                            cancelInvite({ id: pending.id }),
                            m['pages.settings.team.inviteCanceled'](),
                          )
                        }
                      >
                        {m['pages.settings.team.cancel']()}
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
            m['pages.settings.team.released']({ address: mailbox.address }),
          )
        }
      />

      {/* With held mailboxes, their release note is the footnote. */}
      {!team.handedOver.length && (
        <p className={rowDescription}>
          {isAdmin ? m['pages.settings.team.adminNote']() : m['pages.settings.team.memberNote']()}
        </p>
      )}
    </SettingsCard>
  );
}
