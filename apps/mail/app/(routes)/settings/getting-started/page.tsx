import { Checklist } from '@/components/getting-started/checklist';
import { SettingsCard } from '@/components/settings/settings-card';
import { m } from '@/paraglide/messages';

export default function GettingStartedPage() {
  return (
    <SettingsCard
      title={m['gettingStarted.nav']()}
      description={m['gettingStarted.settingsDescription']()}
    >
      <Checklist inSettings />
    </SettingsCard>
  );
}
