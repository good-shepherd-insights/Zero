import { useSearchParams } from 'react-router';
import { INBOX_PATH } from '@/lib/constants';
import { brand } from '@zero/server/brand';
import { signIn } from '@/lib/auth-client';
import { m } from '@/paraglide/messages';
import { useEffect } from 'react';

const appUrl = import.meta.env.VITE_PUBLIC_APP_URL;
const startSignIn = () =>
  // Better Auth 1.7 serves genericOAuth providers through the core social sign-in.
  signIn.social({
    provider: 'zitadel',
    callbackURL: `${appUrl}${INBOX_PATH}`,
    errorCallbackURL: `${appUrl}/login`,
  });

// Only the server's known refusals are shown; any other code gets the generic line.
const reasons: Record<string, () => string> = {
  zitadel_no_role: () => m['auth.refused.noRole']({ brand: brand.name }),
  zitadel_owner_first: () => m['auth.refused.ownerFirst'](),
  billing_unavailable: () => m['auth.refused.billingUnavailable'](),
};
const reasonOf = (code: string) =>
  (Object.hasOwn(reasons, code) && reasons[code]?.()) || m['auth.refused.signInAgain']();

/** /login: sign-in happens at Zitadel; this page only shows when Zitadel's sign-in was refused. */
export default function LoginPage() {
  const [params] = useSearchParams();
  const error = params.get('error')?.toLowerCase();

  useEffect(() => {
    if (!error) void startSignIn();
  }, [error]);

  return (
    <main className="flex min-h-dvh w-full items-center justify-center bg-[#0F0F0F] px-4 py-16 text-white">
      {error && (
        <div className="flex w-full max-w-[440px] flex-col items-center gap-3 text-center">
          <h1 className="text-4xl font-medium leading-tight">{m['auth.refused.title']()}</h1>
          <p role="alert" className="text-base text-[#B7B7B7]">
            {reasonOf(error)}
          </p>
          <div className="mt-5 flex w-full flex-col gap-3">
            <button
              type="button"
              onClick={() => void startSignIn()}
              className="h-11 w-full rounded-lg bg-white text-sm font-medium text-black hover:bg-white/90"
            >
              {m['auth.refused.tryAgain']()}
            </button>
            <a
              href={`${import.meta.env.VITE_PUBLIC_BACKEND_URL}/api/public/end-session`}
              className="flex h-11 items-center justify-center text-[13px] text-[#B7B7B7] hover:text-white"
            >
              {m['auth.refused.someoneElse']()}
            </a>
          </div>
        </div>
      )}
    </main>
  );
}
