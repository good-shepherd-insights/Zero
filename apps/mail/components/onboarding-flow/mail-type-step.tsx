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
      {/* The chosen types' mailbox steps decide which of the flow's mailbox steps follow. */}
      <MailTypeStep stacked onContinue={(_, steps) => void next({ mailboxSteps: steps })} />
    </Shell>
  );
}
