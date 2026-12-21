import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { recoveryAuthClient, useSession } from '@/lib/auth-client';
import { Google, Microsoft } from '@/components/icons/icons';
import { Link, useSearchParams } from 'react-router';
import { BrandLogo } from '@/components/brand-logo';
import { getConsentURL } from '@/lib/auth-recovery';
import { Button } from '@/components/ui/button';
import { m } from '@/paraglide/messages';
import { useState } from 'react';

export default function ReconnectPage() {
  const [params] = useSearchParams();
  const provider = params.get('provider');
  const loginHint = params.get('loginHint');
  const email = params.get('email');
  const { data: session, isPending } = useSession();
  const [isRedirecting, setIsRedirecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const validProvider = provider === 'google' || provider === 'microsoft';
  const providerName = provider === 'google' ? 'Google' : 'Microsoft';

  const reconnect = async () => {
    if (!validProvider || !loginHint || isRedirecting) return;
    setIsRedirecting(true);
    setError(null);
    try {
      const callbackURL = `${window.location.origin}${session ? '/settings/connections' : '/mail'}`;
      const errorCallbackURL = window.location.href.split('#')[0];
      const result = session
        ? await recoveryAuthClient.linkSocial({
            provider,
            callbackURL,
            errorCallbackURL,
          })
        : await recoveryAuthClient.signIn.social({
            provider,
            loginHint,
            callbackURL,
            errorCallbackURL,
            disableRedirect: true,
          });
      if (result.error || !result.data || !('url' in result.data) || !result.data.url) {
        throw new Error(result.error?.message || m['auth.reconnect.startFailed']());
      }
      // This Better Auth version only supports prompt in provider config. Override it for this
      // repair request without forcing every normal login to show consent.
      window.location.assign(getConsentURL(result.data.url, provider, loginHint));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : m['auth.reconnect.failedRetry']());
      setIsRedirecting(false);
    }
  };

  return (
    <main className="auth bg-background text-foreground flex min-h-screen items-center justify-center px-4 py-12">
      <section className="bg-muted w-full max-w-[440px] space-y-6 rounded-2xl border p-6 sm:p-8">
        <BrandLogo size={28} />
        <div className="space-y-3">
          <h1 className="text-2xl font-medium">{m['auth.reconnect.title']()}</h1>
          <p className="text-muted-foreground text-sm">{m['auth.reconnect.why']()}</p>
          {email && <p className="break-all text-sm font-medium">{email}</p>}
        </div>
        {!validProvider || !loginHint ? (
          <Alert className="border-warning/40 bg-warning/10 text-warning">
            <AlertTitle>{m['auth.reconnect.missingTitle']()}</AlertTitle>
            <AlertDescription>{m['auth.reconnect.missingHow']()}</AlertDescription>
          </Alert>
        ) : (
          <>
            {(error || (params.get('error') && params.get('error') !== 'missing_tokens')) && (
              <Alert className="border-warning/40 bg-warning/10 text-warning">
                <AlertTitle>{m['auth.reconnect.failedTitle']()}</AlertTitle>
                <AlertDescription>{error || m['auth.reconnect.failedHow']()}</AlertDescription>
              </Alert>
            )}
            <Button
              className="h-12 w-full"
              disabled={isPending || isRedirecting}
              onClick={() => void reconnect()}
            >
              {provider === 'google' ? (
                <Google className="mr-2 size-5" />
              ) : (
                <Microsoft className="mr-2 size-5" />
              )}
              {isRedirecting
                ? m['auth.reconnect.redirecting']()
                : m['auth.reconnect.submit']({ provider: providerName })}
            </Button>
            <p className="text-muted-foreground text-xs">{m['auth.reconnect.hint']()}</p>
          </>
        )}
        <Link
          className="text-muted-foreground inline-flex min-h-11 items-center text-sm underline underline-offset-4"
          to={session ? '/settings/connections' : '/login'}
        >
          {session ? m['auth.reconnect.backToConnections']() : m['auth.reconnect.backToLogin']()}
        </Link>
      </section>
    </main>
  );
}
