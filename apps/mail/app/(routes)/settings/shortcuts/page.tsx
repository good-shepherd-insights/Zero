import { SettingsGroup, kbd } from '@/components/settings/settings-ui';
import { type Shortcut, keyboardShortcuts } from '@/config/shortcuts';
import { SettingsCard } from '@/components/settings/settings-card';
import { formatDisplayKeys } from '@/lib/hotkeys/use-hotkey-utils';
import { useCategorySettings } from '@/hooks/use-categories';
import { m } from '@/paraglide/messages';
import { type ReactNode } from 'react';

export default function ShortcutsPage() {
  const categorySettings = useCategorySettings();

  return (
    <SettingsCard
      title={m['pages.settings.shortcuts.title']()}
      description={m['pages.settings.shortcuts.description']()}
    >
      <div className="space-y-6">
        {Object.entries(
          keyboardShortcuts.reduce<Record<string, Shortcut[]>>((acc, shortcut) => {
            const scope = shortcut.scope;
            if (!acc[scope]) acc[scope] = [];
            acc[scope].push(shortcut);
            return acc;
          }, {}),
        ).map(([scope, scopedShortcuts]) => (
          <div key={scope} className="space-y-2">
            <h3 className="text-muted-foreground px-1 text-[11px] font-medium uppercase tracking-wide">
              {scope.split('-').join(' ')}
            </h3>
            <SettingsGroup>
              {scopedShortcuts.map((shortcut) => {
                const categoryActionIndex: Record<string, number> = {
                  showImportant: 0,
                  showAllMail: 1,
                  showPersonal: 2,
                  showUpdates: 3,
                  showPromotions: 4,
                  showUnread: 5,
                };

                let label: string;
                const translation: unknown = Reflect.get(
                  m,
                  `pages.settings.shortcuts.actions.${shortcut.action}`,
                );
                const actionLabel =
                  typeof translation === 'function' ? String(translation()) : shortcut.action;

                if (shortcut.action in categoryActionIndex && categorySettings.length) {
                  const idx = categoryActionIndex[shortcut.action];
                  const cat = categorySettings[idx];
                  label = cat
                    ? m['pages.settings.shortcuts.showCategory']({ name: cat.name })
                    : actionLabel;
                } else {
                  label = actionLabel;
                }

                return (
                  <ShortcutItem
                    key={`${scope}-${shortcut.action}-${shortcut.keys.join('+')}`}
                    keys={shortcut.keys}
                  >
                    {label}
                  </ShortcutItem>
                );
              })}
            </SettingsGroup>
          </div>
        ))}
      </div>
    </SettingsCard>
  );
}

function ShortcutItem({ children, keys }: { children: ReactNode; keys: string[] }) {
  const displayKeys = formatDisplayKeys(keys);

  return (
    <div className="flex items-center justify-between gap-3 px-4 py-2">
      <span className="min-w-0 truncate text-[13px]">{children}</span>
      <div className="flex shrink-0 gap-1">
        {displayKeys.map((key) => (
          <kbd key={key} className={kbd}>
            {key}
          </kbd>
        ))}
      </div>
    </div>
  );
}
