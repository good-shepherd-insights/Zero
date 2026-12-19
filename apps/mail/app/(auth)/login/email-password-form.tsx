import { assistantReturnTo } from '@/lib/assistant-return-to';
import { signIn, signUp } from '@/lib/auth-client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { m } from '@/paraglide/messages';
import { useQueryState } from 'nuqs';
import { useState } from 'react';
import { toast } from 'sonner';

/** Email + password sign-in / sign-up, for accounts without a Google or Microsoft login. */
export function EmailPasswordForm() {
  const [mode, setMode] = useState<'signIn' | 'signUp'>('signIn');
  const [pending, setPending] = useState(false);
  const [returnTo] = useQueryState('returnTo');

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const email = String(form.get('email') ?? '').trim();
    const password = String(form.get('password') ?? '');
    const callbackURL = `${window.location.origin}${assistantReturnTo(returnTo)}`;
    setPending(true);
    const { error } =
      mode === 'signUp'
        ? await signUp.email({
            email,
            password,
            name: String(form.get('name') ?? '').trim() || email.split('@')[0]!,
            callbackURL,
          })
        : await signIn.email({ email, password, callbackURL });
    setPending(false);
    if (error) toast.error(error.message ?? m['auth.failed']());
    // A new account has no mailbox yet: send it to create one.
    else
      window.location.href = mode === 'signUp' ? '/settings/connections?add=mailbox' : callbackURL;
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      {mode === 'signUp' && (
        <Input
          name="name"
          placeholder={m['auth.name']()}
          autoComplete="name"
          aria-label={m['auth.name']()}
        />
      )}
      <Input
        name="email"
        type="email"
        required
        placeholder={m['auth.email']()}
        autoComplete="email"
        aria-label={m['auth.email']()}
      />
      <Input
        name="password"
        type="password"
        required
        minLength={8}
        placeholder={m['auth.password']()}
        autoComplete={mode === 'signUp' ? 'new-password' : 'current-password'}
        aria-label={m['auth.password']()}
      />
      <Button
        type="submit"
        disabled={pending}
        className="h-12 w-full rounded-lg bg-white text-base font-medium text-black hover:bg-white/90"
      >
        {mode === 'signUp' ? m['auth.createAccount']() : m['auth.signIn']()}
      </Button>
      <button
        type="button"
        onClick={() => setMode(mode === 'signUp' ? 'signIn' : 'signUp')}
        className="text-sm text-[#B7B7B7] underline-offset-2 hover:text-white hover:underline"
      >
        {mode === 'signUp' ? m['auth.toSignIn']() : m['auth.toSignUp']()}
      </button>
    </form>
  );
}
