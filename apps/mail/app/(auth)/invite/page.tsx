import { useMutation, useQuery } from '@tanstack/react-query';
import { useTRPC } from '@/providers/query-provider';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { errorText } from '@/lib/error-text';
import { m } from '@/paraglide/messages';
import { useParams } from 'react-router';
import { useState } from 'react';

/** /invite/:id — someone invited to a business picks their sign-in password, then signs in. */
export default function InvitePage() {
  const { id = '' } = useParams();
  const trpc = useTRPC();
  const { data: invite, isLoading } = useQuery(trpc.team.invitation.queryOptions({ id }));
  const accept = useMutation(trpc.team.accept.mutationOptions());
  const [name, setName] = useState<string>();
  const [password, setPassword] = useState('');

  const field = 'h-10 rounded-lg text-sm';
  return (
    <main className="auth bg-background text-foreground flex min-h-dvh w-full items-center justify-center px-4 py-16">
      <div className="w-full max-w-[440px]">
        {isLoading ? null : !invite?.open ? (
          <>
            <h1 className="text-center text-4xl font-medium">{m['auth.invite.expired']()}</h1>
            <p className="text-muted-foreground mt-3 text-center text-base">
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
            <p className="text-muted-foreground mx-auto mt-3 max-w-sm text-center text-base">
              {m['auth.invite.invitedBy']({ inviter: invite.inviter })}{' '}
              {m['auth.invite.passwordToOpen']()}
            </p>
            <form
              className="bg-muted mt-8 space-y-4 rounded-2xl border p-4 sm:p-6"
              onSubmit={(e) => {
                e.preventDefault();
                accept.mutate(
                  { id, name: name ?? invite.name ?? '', password },
                  // Their sign-in now exists at Zitadel; /login takes them there.
                  { onSuccess: () => window.location.assign('/login') },
                );
              }}
            >
              <div className="space-y-1.5">
                <span className="text-muted-foreground text-[13px]">
                  {m['auth.invite.address']()}
                </span>
                <div className="bg-foreground/5 flex h-10 items-center rounded-lg px-3 text-sm">
                  {invite.address}
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="invite-name" className="text-muted-foreground text-[13px]">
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
              <div className="space-y-1.5">
                <Label htmlFor="invite-password" className="text-muted-foreground text-[13px]">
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
                <p className="text-muted-foreground text-[13px]">
                  {m['auth.invite.passwordHint']({ address: invite.address })}
                </p>
              </div>
              {accept.error && (
                <p role="alert" className="text-destructive text-[13px]">
                  {errorText(accept.error)}
                </p>
              )}
              <Button
                type="submit"
                disabled={accept.isPending}
                className="h-11 w-full rounded-lg font-medium"
              >
                {m['auth.invite.submit']()}
              </Button>
            </form>
            <p className="text-muted-foreground mt-4 text-center text-[13px]">
              {m['auth.invite.notYou']()}
            </p>
          </>
        )}
      </div>
    </main>
  );
}
