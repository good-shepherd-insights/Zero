import { SettingsGroup, rowTitle } from '@/components/settings/settings-ui';
import { LoadFailed } from '@/components/ui/load-failed';

/** In place of a part of Settings › Sending that didn't load: hiding it would read as "none". */
export const SectionFailed = ({
  title,
  query,
}: {
  title: string;
  query: { error: unknown; refetch: () => unknown };
}) => (
  <SettingsGroup>
    <div className="space-y-2 px-4 py-3">
      <div className={rowTitle}>{title}</div>
      <LoadFailed error={query.error} onRetry={() => query.refetch()} />
    </div>
  </SettingsGroup>
);
