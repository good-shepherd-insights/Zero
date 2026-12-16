import {
  SettingsGroup,
  rowClass,
  rowDescription,
  rowTitle,
  subtleButton,
} from '@/components/settings/settings-ui';
import { Button } from '@/components/ui/button';
import { Initials, day } from './team-ui';
import { cn } from '@/lib/utils';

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
      <h2 className="text-muted-foreground pl-0.5 text-[13px] font-normal">Mailboxes you hold</h2>
      <SettingsGroup>
        {held.map((mailbox) => (
          <div key={mailbox.connectionId} className={rowClass}>
            <Initials name={mailbox.name || mailbox.address} />
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className={cn(rowTitle, 'truncate')}>{mailbox.address}</div>
              <p className={rowDescription}>
                {mailbox.released
                  ? 'Released. Invite someone to this address and they take the mailbox over, mail included.'
                  : `${mailbox.name || mailbox.address} was removed on ${day(mailbox.since)}. The mail is yours to read in your mailboxes.`}
              </p>
            </div>
            <Button
              variant="ghost"
              className={subtleButton}
              onClick={() => (mailbox.released ? onInvite(mailbox.address) : onRelease(mailbox))}
            >
              {mailbox.released ? 'Invite' : 'Release address'}
            </Button>
          </div>
        ))}
      </SettingsGroup>
      <p className={rowDescription}>
        Releasing frees the address for a new invite. The removed person can no longer sign in with
        it. Mail stays with the mailbox.
      </p>
    </div>
  );
}
