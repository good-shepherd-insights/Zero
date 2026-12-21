import { OutreachMailboxForm } from '@/components/connection/outreach-mailbox-form';
import { m } from '@/paraglide/messages';
import type { StepProps } from './flow';
import { Shell } from './shell';

/** Outreach's own domain through connect, when outreach was chosen; its address opens once it is live. */
export function OutreachStep({ nav, next }: StepProps) {
  return (
    <Shell
      {...nav}
      width={560}
      title={m['outreachMailbox.title']()}
      description={m['outreachMailbox.description']()}
    >
      <OutreachMailboxForm onDone={() => void next()} />
    </Shell>
  );
}
