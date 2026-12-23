import {
  SettingsGroup,
  ghostButton,
  phoneRow,
  rowActions,
  rowDescription,
  rowTitle,
} from '@/components/settings/settings-ui';
import { Initials } from '@/components/settings/people';
import { Button } from '@/components/ui/button';
import { m } from '@/paraglide/messages';
import { cn } from '@/lib/utils';
import { day } from './team-ui';

type Held = {
  connectionId: string;
  address: string;
  name: string | null;
  since: Date | string;
  released: boolean;
};

/** Removed members' mailboxes: release each address, then invite someone to take it over. */
export function HeldMailboxes({
  held,
  onRelease,
  onInvite,
}: {
  held: Held[];
  onRelease: (mailbox: Held) => void;
  onInvite: (address: string) => void;
}) {
  if (!held.length) return null;
  return (
    <div className="space-y-2">
      <h2 className="text-muted-foreground pl-0.5 text-[13px] font-normal">
        {m['pages.settings.team.held']()}
      </h2>
      <SettingsGroup>
        {held.map((mailbox) => (
          <div key={mailbox.connectionId} className={phoneRow}>
            <Initials name={mailbox.name || mailbox.address} />
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className={cn(rowTitle, 'truncate')}>{mailbox.address}</div>
              <p className={rowDescription}>
                {mailbox.released
                  ? m['pages.settings.team.heldReleased']()
                  : m['pages.settings.team.heldRemoved']({
                      name: mailbox.name || mailbox.address,
                      date: day(mailbox.since),
                    })}
              </p>
            </div>
            <div className={rowActions}>
              <Button
                variant="ghost"
                className={ghostButton}
                onClick={() => (mailbox.released ? onInvite(mailbox.address) : onRelease(mailbox))}
              >
                {mailbox.released
                  ? m['pages.settings.team.invite']()
                  : m['pages.settings.team.releaseAddress']()}
              </Button>
            </div>
          </div>
        ))}
      </SettingsGroup>
      <p className={rowDescription}>{m['pages.settings.team.heldNote']()}</p>
    </div>
  );
}
