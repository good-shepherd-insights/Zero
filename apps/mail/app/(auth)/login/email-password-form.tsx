import { assistantReturnTo } from '@/lib/assistant-return-to';
import { signIn, signUp } from '@/lib/auth-client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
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
            name: String(form.get('name') ?? '').trim() || email.split('@')[0] || email,
            callbackURL,
          })
        : await signIn.email({ email, password, callbackURL });
    setPending(false);
    if (error) toast.error(error.message ?? 'Something went wrong');
    // A new account has no mailbox yet: send it to create one.
    else
      window.location.href = mode === 'signUp' ? '/settings/connections?add=mailbox' : callbackURL;
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      {mode === 'signUp' && (
        <Input name="name" placeholder="Your name" autoComplete="name" aria-label="Your name" />
      )}
      <Input
        name="email"
        type="email"
        required
        placeholder="Email"
        autoComplete="email"
        aria-label="Email"
      />
      <Input
        name="password"
        type="password"
        required
        minLength={8}
        placeholder="Password"
        autoComplete={mode === 'signUp' ? 'new-password' : 'current-password'}
        aria-label="Password"
      />
      <Button
        type="submit"
        disabled={pending}
        className="h-12 w-full rounded-lg bg-white text-base font-medium text-black hover:bg-white/90"
      >
        {mode === 'signUp' ? 'Create account' : 'Sign in'}
      </Button>
      <button
        type="button"
        onClick={() => setMode(mode === 'signUp' ? 'signIn' : 'signUp')}
        className="text-sm text-[#B7B7B7] underline-offset-2 hover:text-white hover:underline"
      >
        {mode === 'signUp' ? 'Have an account? Sign in' : 'New here? Create an account'}
      </button>
    </form>
  );
}
