import { HotkeyProviderWrapper } from '@/components/providers/hotkey-provider-wrapper';
import { ComposeDialog } from '@/components/mail/compose-dialog';
import { OnboardingWrapper } from '@/components/onboarding';
import { NotificationProvider } from '@/components/party';
import { useConnections } from '@/hooks/use-connections';
import { useTRPC } from '@/providers/query-provider';
import { useSettings } from '@/hooks/use-settings';
import { useMailLayout } from '@/lib/mail-layouts';
import { useQuery } from '@tanstack/react-query';
import { Navigate, Outlet } from 'react-router';
import { useSession } from '@/lib/auth-client';

export default function MailLayout() {
  const { Sidebar } = useMailLayout();
  const trpc = useTRPC();
  // The sign-up flow replaces upstream's welcome tour when it is on.
  const config = useQuery(trpc.onboarding.config.queryOptions());
  const onboarding = config.data;
  const settings = useSettings();
  const connections = useConnections();
  const session = useSession();
  // A signed-in user's mail views wait for these: their queries need a mailbox, and the server signs
  // out a user who has none. No mailbox and sign-up not finished opens sign-up instead; anyone with
  // a mailbox keeps their mail. Signed out, the views send to /login.
  const waiting = config.isPending || settings.isPending || connections.isPending;
  if (session.isPending || (session.data && waiting)) return null;
  if (
    session.data &&
    onboarding?.enabled &&
    !settings.data?.settings.onboarding?.done &&
    connections.data?.connections.length === 0
  )
    return <Navigate to="/onboarding" replace />;
  return (
    <HotkeyProviderWrapper>
      {Sidebar && <Sidebar />}
      <div className="bg-sidebar dark:bg-sidebar w-full min-w-0">
        <Outlet />
      </div>
      <ComposeDialog />
      {onboarding && !onboarding.enabled && <OnboardingWrapper />}
      <NotificationProvider />
    </HotkeyProviderWrapper>
  );
}
