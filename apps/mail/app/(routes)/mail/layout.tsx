import { HotkeyProviderWrapper } from '@/components/providers/hotkey-provider-wrapper';
import { ComposeDialog } from '@/components/mail/compose-dialog';
import { OnboardingWrapper } from '@/components/onboarding';
import { NotificationProvider } from '@/components/party';
import { useMailLayout } from '@/lib/mail-layouts';
import { Outlet } from 'react-router';

export default function MailLayout() {
  const { Sidebar } = useMailLayout();
  return (
    <HotkeyProviderWrapper>
      {Sidebar && <Sidebar />}
      <div className="bg-sidebar dark:bg-sidebar w-full min-w-0">
        <Outlet />
      </div>
      <ComposeDialog />
      <OnboardingWrapper />
      <NotificationProvider />
    </HotkeyProviderWrapper>
  );
}
