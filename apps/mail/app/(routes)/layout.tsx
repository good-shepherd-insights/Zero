import { HotkeyProviderWrapper } from '@/components/providers/hotkey-provider-wrapper';
import { CommandPaletteProvider } from '@/components/context/command-palette-context';
import { Navigate, Outlet, useLocation } from 'react-router';
import { useConnections } from '@/hooks/use-connections';
import { useSession } from '@/lib/auth-client';

export default function Layout() {
  const { pathname } = useLocation();
  const session = useSession();
  const connections = useConnections();
  // Mail, the command palette and the hotkeys all read a mailbox, and the server signs out a user
  // who has none. So a signed-in user without one gets none of them and goes from /mail to sign-up,
  // which connects one (or, switched off, sends to Settings). Signed out, the pages send to /login.
  if (session.isPending || (session.data && connections.isPending)) return null;
  const noMailbox = !!session.data && connections.data?.connections.length === 0;
  if (noMailbox && pathname.startsWith('/mail')) return <Navigate to="/onboarding" replace />;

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
