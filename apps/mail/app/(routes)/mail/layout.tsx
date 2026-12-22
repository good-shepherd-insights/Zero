import { HotkeyProviderWrapper } from '@/components/providers/hotkey-provider-wrapper';
import { ComposeDialog } from '@/components/mail/compose-dialog';
import { OnboardingWrapper } from '@/components/onboarding';
import { NotificationProvider } from '@/components/party';
import { useTRPC } from '@/providers/query-provider';
import { HeldSends } from '@/hooks/use-held-sends';
import { useMailLayout } from '@/lib/mail-layouts';
import { useQuery } from '@tanstack/react-query';
import { Outlet } from 'react-router';

export default function MailLayout() {
  const { Sidebar } = useMailLayout();
  const trpc = useTRPC();
  // The sign-up flow replaces upstream's welcome tour when it is on.
  const { data: onboarding } = useQuery(trpc.onboarding.config.queryOptions());
  return (
    <HotkeyProviderWrapper>
      {Sidebar && <Sidebar />}
      <div className="bg-sidebar w-full min-w-0">
        <Outlet />
      </div>
      <ComposeDialog />
      <HeldSends />
      {onboarding && !onboarding.enabled && <OnboardingWrapper />}
      <NotificationProvider />
    </HotkeyProviderWrapper>
  );
}
