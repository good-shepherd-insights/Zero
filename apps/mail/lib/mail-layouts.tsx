import { AppSidebar } from '@/components/ui/app-sidebar';
import type { UserSettings } from '@zero/server/schemas';
import { useSettings } from '@/hooks/use-settings';
import type { ComponentType } from 'react';
import { m } from '@/paraglide/messages';

export type MailLayoutId = UserSettings['mailLayout'];

/** What a mail screen layout contributes. Components ask for a capability, never a layout name. */
export interface MailLayoutDefinition {
  label: () => string;
  /** Rendered beside the mail view, if any. */
  Sidebar?: ComponentType;
  /** Account, compose and folder controls sit in the top bar. */
  topBarNavigation: boolean;
  /** On desktop, the reading pane sits beside the list ('split') or replaces it ('replace'). */
  readingPane: 'split' | 'replace';
  /** Mail list rows on desktop: one wide line, or sender over subject with an avatar. */
  listRows: 'wide' | 'stacked';
}

// Adding a layout: add its id to the server's settings enum, then one entry here.
export const mailLayouts: Record<MailLayoutId, MailLayoutDefinition> = {
  sidebar: {
    label: () => m['pages.settings.general.mailLayoutSidebar'](),
    Sidebar: AppSidebar,
    topBarNavigation: false,
    readingPane: 'split',
    listRows: 'stacked',
  },
  minimal: {
    label: () => m['pages.settings.general.mailLayoutMinimal'](),
    topBarNavigation: true,
    readingPane: 'replace',
    listRows: 'wide',
  },
};

export const DEFAULT_MAIL_LAYOUT: MailLayoutId = 'sidebar';

export function useMailLayout(): MailLayoutDefinition {
  const { data } = useSettings();
  return (
    mailLayouts[data?.settings?.mailLayout ?? DEFAULT_MAIL_LAYOUT] ??
    mailLayouts[DEFAULT_MAIL_LAYOUT]
  );
}
