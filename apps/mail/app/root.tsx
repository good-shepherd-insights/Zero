import {
  isRouteErrorResponse,
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
  useNavigate,
  type MetaFunction,
} from 'react-router';
import { isStaleBuildError, reloadForNewBuild } from '@/lib/stale-build';
import { Analytics as DubAnalytics } from '@dub/analytics/react';
import { ServerProviders } from '@/providers/server-providers';
import { ClientProviders } from '@/providers/client-providers';
import { createTRPCClient, httpBatchLink } from '@trpc/client';
import { useEffect, type PropsWithChildren } from 'react';
import type { AppRouter } from '@zero/server/trpc';
import { Button } from '@/components/ui/button';
import { getLocale } from '@/paraglide/runtime';
import { siteConfig } from '@/lib/site-config';
import { signOut } from '@/lib/auth-client';
import { brand } from '@zero/server/brand';
import type { Route } from './+types/root';
import { AlertCircle } from 'lucide-react';
import { m } from '@/paraglide/messages';
import { ArrowLeft } from 'lucide-react';
import * as Sentry from '@sentry/react';
import superjson from 'superjson';
import './globals.css';

const getUrl = () => import.meta.env.VITE_PUBLIC_BACKEND_URL + '/api/trpc';

export const getServerTrpc = (req: Request) =>
  createTRPCClient<AppRouter>({
    links: [
      httpBatchLink({
        maxItems: 1,
        url: getUrl(),
        transformer: superjson,
        headers: req.headers,
      }),
    ],
  });

export const meta: MetaFunction = () => {
  return [
    { title: siteConfig.title },
    { name: 'description', content: siteConfig.description },
    { property: 'og:title', content: siteConfig.title },
    { property: 'og:description', content: siteConfig.description },
    { property: 'og:image', content: siteConfig.ogImage },
    { property: 'og:url', content: siteConfig.canonical },
    { property: 'og:type', content: 'website' },
  ];
};

export function Layout({ children }: PropsWithChildren) {
  return (
    <html lang={getLocale()} suppressHydrationWarning>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta
          name="theme-color"
          content={brand.themeColor.dark}
          media="(prefers-color-scheme: dark)"
        />
        <meta
          name="theme-color"
          content={brand.themeColor.light}
          media="(prefers-color-scheme: light)"
        />
        <link rel="manifest" href="/manifest.webmanifest" />
        <link rel="icon" href={brand.favicon} />
        <Meta />
        {import.meta.env.REACT_SCAN && (
          <script crossOrigin="anonymous" src="//unpkg.com/react-scan/dist/auto.global.js" />
        )}
        {/* Inline in the HTML: if a build file fails to load, entry.client never runs, so its
            vite:preloadError reload can't either. Same guard. Safari reports the failure only on the
            inline module script that starts the app, which has no address. */}
        <script
          dangerouslySetInnerHTML={{
            __html: `addEventListener('error',e=>{const t=e.target,u=t.src||t.href;if(u?u.startsWith(location.origin+'/assets/'):t.type==='module')(${reloadForNewBuild})()},true)`,
          }}
        />
        <Links />
      </head>
      <body className="antialiased">
        {/* reloadForNewBuild shows this, also before the app starts: hence a plain link, and
            markup that may differ from what the app would render. */}
        <div
          id="reload-for-new-build"
          hidden
          suppressHydrationWarning
          role="alert"
          className="bg-background pointer-events-auto fixed inset-x-0 bottom-4 z-[100000] mx-auto flex w-fit max-w-[calc(100%-2rem)] items-center gap-3 rounded-lg border px-4 py-2 text-sm shadow-lg data-[trying]:bottom-auto data-[trying]:top-1/2 data-[trying]:-translate-y-1/2"
        >
          <span suppressHydrationWarning>{m['errorMessages.newVersion']()}</span>
          <span hidden suppressHydrationWarning>
            {m['errorMessages.stillTrying']()}
          </span>
          <Button asChild variant="outline" size="sm">
            <a href="" className="shrink-0" suppressHydrationWarning>
              {m['errorMessages.reload']()}
            </a>
          </Button>
        </div>
        <ServerProviders connectionId={null}>
          <ClientProviders>{children}</ClientProviders>
          <DubAnalytics
            domainsConfig={{
              refer: 'mail0.com',
            }}
          />
        </ServerProviders>
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

// export function HydrateFallback() {
//   return (
//     <div className="flex h-screen w-full items-center justify-center">
//       <Loader2 className="h-10 w-10 animate-spin" />
//     </div>
//   );
// }

export default function App() {
  return <Outlet />;
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  let message = 'Oops!';
  let details = 'An unexpected error occurred.';
  let stack: string | undefined;

  if (isRouteErrorResponse(error)) {
    message = error.status === 404 ? '404' : 'Error';
    details =
      error.status === 404 ? 'The requested page could not be found.' : error.statusText || details;
  } else if (error instanceof Error) {
    details = error.message;
    stack = import.meta.env.DEV ? error.stack : undefined;
  }

  useEffect(() => {
    if (isRouteErrorResponse(error) && error.status === 404) return;
    // Imports that Vite doesn't wrap fail here instead of in vite:preloadError.
    if (isStaleBuildError(error) && reloadForNewBuild()) return;
    console.error(error);
    console.error({ message, details, stack });

    // Report error to Sentry
    if (isRouteErrorResponse(error)) {
      Sentry.captureException(new Error(`Route Error ${error.status}: ${error.statusText}`), {
        tags: {
          type: 'route_error',
          status: error.status,
        },
        extra: {
          statusText: error.statusText,
          data: error.data,
        },
      });
    } else if (error instanceof Error) {
      Sentry.captureException(error, {
        tags: {
          type: 'app_error',
        },
      });
    } else {
      Sentry.captureException(new Error('Unknown error occurred'), {
        tags: {
          type: 'unknown_error',
        },
        extra: {
          error: error,
        },
      });
    }
  }, [error, message, details, stack]);

  if (isRouteErrorResponse(error) && error.status === 404) return <NotFound />;

  return (
    <div className="dark:bg-background bg-surface flex w-full items-center justify-center text-center">
      <div className="dark:text-foreground flex-col items-center justify-center md:flex">
        {/* Message */}
        <div className="space-y-2">
          <h2 className="text-2xl font-semibold tracking-tight">
            {m['errorMessages.boundaryTitle']()}
          </h2>
          <p className="text-muted-foreground">{m['errorMessages.boundaryHint']()}</p>
          <pre className="text-muted-foreground whitespace-pre-wrap">
            {error instanceof Error ? details : JSON.stringify(error, null, 2)}
          </pre>
        </div>

        <div className="mt-2 flex gap-2">
          <Button
            variant="outline"
            onClick={() => window.location.reload()}
            className="text-muted-foreground gap-2"
          >
            {m['errorMessages.refresh']()}
          </Button>
          <Button
            variant="outline"
            onClick={async () => {
              await signOut();
              window.location.href = '/login';
            }}
            className="text-muted-foreground gap-2"
          >
            {m['errorMessages.logOutAndRefresh']()}
          </Button>
        </div>
      </div>
    </div>
  );
}

function NotFound() {
  const navigate = useNavigate();

  return (
    <div className="dark:bg-background bg-surface flex w-full items-center justify-center text-center">
      <div className="dark:text-foreground flex-col items-center justify-center md:flex">
        <div className="relative">
          <h1 className="text-muted-foreground/20 select-none text-[150px] font-bold">404</h1>
          <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2">
            <AlertCircle className="text-muted-foreground h-20 w-20" />
          </div>
        </div>

        {/* Message */}
        <div className="space-y-2">
          <h2 className="text-2xl font-semibold tracking-tight">
            {m['pages.error.notFound.title']()}
          </h2>
          <p className="text-muted-foreground">{m['pages.error.notFound.description']()}</p>
        </div>

        {/* Buttons */}
        <div className="mt-2 flex justify-center gap-2">
          <Button
            variant="outline"
            onClick={() => navigate(-1)}
            className="text-muted-foreground gap-2"
          >
            <ArrowLeft className="h-4 w-4" />
            {m['pages.error.notFound.goBack']()}
          </Button>
        </div>
      </div>
    </div>
  );
}
