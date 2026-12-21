import { BrandLogo } from '@/components/brand-logo';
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
  zitadel_no_role: () => m['auth.refused.noRole']({ brand: brand.product }),
  zitadel_owner_first: () => m['auth.refused.ownerFirst'](),
  billing_unavailable: () => m['auth.refused.billingUnavailable'](),
};
const reasonOf = (code: string) =>
  (Object.hasOwn(reasons, code) && reasons[code]?.()) || m['auth.refused.signInAgain']();

const pitch = [
  { id: 'domain', text: m['auth.pitch.domain'] },
  { id: 'team', text: m['auth.pitch.team'] },
  { id: 'connect', text: m['auth.pitch.connect'] },
  { id: 'limits', text: m['auth.pitch.limits'] },
  { id: 'ai', text: m['auth.pitch.ai'] },
];

/** /login: sign-in happens at Zitadel; this page only shows when Zitadel's sign-in was refused. */
export default function LoginPage() {
  const [params] = useSearchParams();
  const error = params.get('error')?.toLowerCase();

  useEffect(() => {
    if (!error) void startSignIn();
  }, [error]);

  return (
    <div className="auth bg-background text-foreground flex min-h-dvh w-full">
      {error && (
        <>
          <section className="flex w-full flex-col px-6 pb-8 pt-5 lg:w-[600px] lg:flex-none lg:px-20 lg:py-9">
            <header className="pb-10 lg:pb-0">
              <span className="inline-flex items-center gap-2.5">
                <span className="bg-background ring-border flex size-8 items-center justify-center rounded-[7px] ring-1 lg:size-9 lg:rounded-lg">
                  <BrandLogo alt="" className="size-[23px] lg:size-[26px]" />
                </span>
                <span className="text-[19px] font-semibold leading-none tracking-[-0.015em] lg:text-[21px]">
                  {brand.product}
                </span>
              </span>
            </header>
            <main className="flex max-w-[400px] flex-col gap-6 lg:flex-1 lg:justify-center">
              <div className="flex flex-col gap-2.5">
                <h1 className="text-[32px] font-medium leading-[1.2] tracking-[-0.01em]">
                  {m['auth.refused.title']()}
                </h1>
                <p role="alert" className="text-muted-foreground text-[15px] leading-normal">
                  {reasonOf(error)}
                </p>
              </div>
              <div className="flex flex-col gap-3">
                <button
                  type="button"
                  onClick={() => void startSignIn()}
                  className="bg-primary text-primary-foreground hover:bg-primary/90 h-12 w-full rounded-md text-[15px] font-semibold"
                >
                  {m['auth.refused.tryAgain']()}
                </button>
                <a
                  href={`${import.meta.env.VITE_PUBLIC_BACKEND_URL}/api/public/end-session`}
                  className="flex h-11 items-center justify-center text-sm underline underline-offset-[3px]"
                >
                  {m['auth.refused.someoneElse']()}
                </a>
              </div>
            </main>
          </section>
          <aside className="bg-muted hidden flex-1 flex-col justify-end px-20 py-[72px] lg:flex">
            <p className="mb-10 max-w-[520px] text-[40px] leading-[1.15] tracking-[-0.015em]">
              {m['auth.pitch.title']()}
            </p>
            <ul className="max-w-[520px] border-b">
              {pitch.map(({ id, text }) => (
                <li key={id} className="border-t py-3.5 text-base">
                  {text()}
                </li>
              ))}
            </ul>
          </aside>
        </>
      )}
    </div>
  );
}
