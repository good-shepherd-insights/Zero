import { HotkeyProviderWrapper } from '@/components/providers/hotkey-provider-wrapper';
import { CommandPaletteProvider } from '@/components/context/command-palette-context';
import { ADD_MAILBOX_PATH, CONNECTIONS_PATH } from '@/lib/constants';
import { Navigate, Outlet, useLocation } from 'react-router';
import { useSettlePlans } from '@/hooks/use-settle-plans';
import { useConnections } from '@/hooks/use-connections';
import { useTRPC } from '@/providers/query-provider';
import { useSettings } from '@/hooks/use-settings';
import { useQuery } from '@tanstack/react-query';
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
  // A domain still connecting: its waiting screen is in Settings › Connections.
  const pending = useQuery({
    ...trpc.connections.cloudflare.pendingSetup.queryOptions(),
    enabled: noMailbox && done && pathname.startsWith('/mail'),
  });
  // Mail, the command palette and the hotkeys all read a mailbox, and the server signs out a user
  // who has none. So a signed-in user without one gets none of them and goes from /mail to sign-up,
  // which connects one (or, switched off, sends to Settings). Once sign-up is done it is Settings,
  // so sign-up never comes back round: the waiting screen while a domain connects, else adding a
  // mailbox. Signed out, the pages send to /login.
  if (session.isPending || (session.data && (connections.isPending || settings.isPending)))
    return null;
  if (pending.isLoading) return null;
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
