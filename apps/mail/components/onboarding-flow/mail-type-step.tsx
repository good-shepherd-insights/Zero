import { MailTypeStep } from '@/components/mail-type/mail-type-step';
import { m } from '@/paraglide/messages';
import type { StepProps } from './flow';
import { Shell } from './shell';

/** The existing mail type cards, full screen. */
export function MailTypeStepPage({ nav, next }: StepProps) {
  return (
    <Shell
      {...nav}
      width={760}
      title={m['pages.settings.connections.mailType.title']()}
      description={m['pages.settings.connections.mailType.description']()}
    >
      {/* shortcut: every chosen type continues to the hosted address step; add a step per mailbox kind when outreach gets its own. */}
      <MailTypeStep stacked onContinue={() => void next()} />
    </Shell>
  );
}
