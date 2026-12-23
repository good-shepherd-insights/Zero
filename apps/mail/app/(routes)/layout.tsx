import { HotkeyProviderWrapper } from '@/components/providers/hotkey-provider-wrapper';
import { CommandPaletteProvider } from '@/components/context/command-palette-context';
import { ADD_MAILBOX_PATH, CONNECTIONS_PATH } from '@/lib/constants';
import { Navigate, Outlet, useLocation } from 'react-router';
import { useSettlePlans } from '@/hooks/use-settle-plans';
import { LoadFailed } from '@/components/ui/load-failed';
import { useConnections } from '@/hooks/use-connections';
import { useTRPC } from '@/providers/query-provider';
import { useSettings } from '@/hooks/use-settings';
import { useQuery } from '@tanstack/react-query';
import { pagesState } from '@/lib/load-failure';
import { useSession } from '@/lib/auth-client';

export default function Layout() {
  const { pathname } = useLocation();
  const session = useSession();
  useSettlePlans(session.data?.user.id);
  const connections = useConnections();
  const settings = useSettings();
  const trpc = useTRPC();
  const noMailbox = !!session.data && connections.data?.connections.length === 0;
  const done = !!settings.data?.settings.onboarding?.done;
  // A domain still connecting: its waiting screen is in Settings › Connections. Waited for only
  // here: that page reads it too, and waiting on its ask would unmount it.
  const needsSetup = noMailbox && done && pathname.startsWith('/mail');
  const pending = useQuery({
    ...trpc.connections.cloudflare.pendingSetup.queryOptions(),
    enabled: needsSetup,
  });
  // Mail, the command palette and the hotkeys all read a mailbox, and the server signs out a user
  // who has none. So a signed-in user without one gets none of them and goes from /mail to sign-up,
  // which connects one (or, switched off, sends to Settings). Once sign-up is done it is Settings,
  // so sign-up never comes back round: the waiting screen while a domain connects, else adding a
  // mailbox. Signed out, the pages send to /login.
  const { failed, show } = pagesState(
    session.data ? [connections, settings, ...(needsSetup ? [pending] : [])] : [],
  );
  if (session.isPending) return null;
  if (failed)
    return (
      <div className="p-6">
        <LoadFailed error={failed.error} onRetry={failed.refetch} />
      </div>
    );
  if (!show) return null;
  if (noMailbox && pathname.startsWith('/mail'))
    return (
      <Navigate
        to={!done ? '/onboarding' : pending.data ? CONNECTIONS_PATH : ADD_MAILBOX_PATH}
        replace
      />
    );

  const page = (
    <div className="relative flex max-h-screen w-full overflow-hidden">
      <Outlet />
    </div>
  );
  if (noMailbox) return page;
  return (
    <CommandPaletteProvider>
      <HotkeyProviderWrapper>{page}</HotkeyProviderWrapper>
    </CommandPaletteProvider>
  );
}
