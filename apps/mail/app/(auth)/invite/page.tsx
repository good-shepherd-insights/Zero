import { useMutation, useQuery } from '@tanstack/react-query';
import { useTRPC } from '@/providers/query-provider';
import { Button } from '@/components/ui/button';
import { useSession } from '@/lib/auth-client';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { errorText } from '@/lib/error-text';
import { INBOX_PATH } from '@/lib/constants';
import { m } from '@/paraglide/messages';
import { useParams } from 'react-router';
import { useState } from 'react';

/** /invite/:id — someone invited to a business picks a password and lands in their inbox. */
export default function InvitePage() {
  const { id = '' } = useParams();
  const trpc = useTRPC();
  const { data: invite, isLoading } = useQuery(trpc.team.invitation.queryOptions({ id }));
  const accept = useMutation(trpc.team.accept.mutationOptions());
  const [name, setName] = useState<string>();
  const [password, setPassword] = useState('');
  const { data: session } = useSession();
  // Signed in as the invited address: that session is the proof, so no password is asked.
  const signedInAsInvitee =
    !!invite && session?.user.email.toLowerCase() === invite.address.toLowerCase();

  const field = 'h-10 rounded-lg border-[#2A2A2A] bg-[#0F0F0F] text-sm text-white';
  return (
    <main className="flex min-h-dvh w-full items-center justify-center bg-[#0F0F0F] px-4 py-16 text-white">
      <div className="w-full max-w-[440px]">
        {isLoading ? null : !invite?.open ? (
          <>
            <h1 className="text-center text-4xl font-medium">{m['auth.invite.expired']()}</h1>
            <p className="mt-3 text-center text-base text-[#B7B7B7]">
              {invite
                ? m['auth.invite.askInviter']({ inviter: invite.inviter })
                : m['auth.invite.askAnyone']()}
            </p>
          </>
        ) : (
          <>
            <h1 className="text-center text-4xl font-medium leading-tight md:text-5xl">
              {m['auth.invite.title']({ business: invite.business })}
            </h1>
            <p className="mx-auto mt-3 max-w-sm text-center text-base text-[#B7B7B7]">
              {m['auth.invite.invitedBy']({ inviter: invite.inviter })}{' '}
              {signedInAsInvitee
                ? m['auth.invite.joinToOpen']()
                : m['auth.invite.passwordToOpen']()}
            </p>
            <form
              className="mt-8 space-y-4 rounded-2xl border border-[#2A2A2A] bg-[#1E1E1E] p-4 sm:p-6"
              onSubmit={(e) => {
                e.preventDefault();
                accept.mutate(
                  {
                    id,
                    name: name ?? invite.name ?? '',
                    password: signedInAsInvitee ? undefined : password,
                  },
                  // A full load, so the app starts with the new session.
                  { onSuccess: () => window.location.assign(INBOX_PATH) },
                );
              }}
            >
              <div className="space-y-1.5">
                <span className="text-[13px] text-[#B7B7B7]">{m['auth.invite.address']()}</span>
                <div className="flex h-10 items-center rounded-lg bg-[#262626] px-3 text-sm">
                  {invite.address}
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="invite-name" className="text-[13px] text-[#B7B7B7]">
                  {m['auth.name']()}
                </Label>
                <Input
                  id="invite-name"
                  required
                  autoComplete="name"
                  className={field}
                  value={name ?? invite.name ?? ''}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>
              {!signedInAsInvitee && (
                <div className="space-y-1.5">
                  <Label htmlFor="invite-password" className="text-[13px] text-[#B7B7B7]">
                    {m['auth.password']()}
                  </Label>
                  <Input
                    id="invite-password"
                    type="password"
                    required
                    minLength={8}
                    autoComplete="new-password"
                    className={field}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                  <p className="text-[13px] text-[#8A8A8A]">
                    {m['auth.invite.passwordHint']({ address: invite.address })}
                  </p>
                </div>
              )}
              {accept.error && (
                <p role="alert" className="text-[13px] text-[#F87171]">
                  {errorText(accept.error)}
                </p>
              )}
              <Button
                type="submit"
                disabled={accept.isPending}
                className="h-11 w-full rounded-lg bg-white font-medium text-black hover:bg-white/90"
              >
                {m['auth.invite.submit']()}
              </Button>
            </form>
            <p className="mt-4 text-center text-[13px] text-[#8A8A8A]">
              {m['auth.invite.notYou']()}
            </p>
          </>
        )}
      </div>
    </main>
  );
}
