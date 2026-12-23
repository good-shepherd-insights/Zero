import { authClient } from '@/lib/auth-client';
import { m } from '@/paraglide/messages';
import { toast } from 'sonner';

/** Goes to the provider to link its mailbox, then back to `callbackURL`; says so if it can't go. */
export const linkAccount = async (provider: string, callbackURL: string) => {
  // A refusal comes back as `error`; no network at all throws.
  const failed = await authClient.linkSocial({ provider, callbackURL }).then(
    ({ error }) => !!error,
    () => true,
  );
  if (failed) toast.error(m['errors.unexpected']());
};
