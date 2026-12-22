import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Drawer, DrawerContent, DrawerTitle, DrawerTrigger } from '@/components/ui/drawer';
import { selectTrigger, SettingsGroup } from '@/components/settings/settings-ui';
import type { Signature, UserSettings } from '@zero/server/schemas';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { signatureFor } from '@zero/server/signature';
import { useIsMobile } from '@/hooks/use-mobile';
import { emailProviders } from '@/lib/constants';
import { m } from '@/paraglide/messages';
import { cn } from '@/lib/utils';

export type Picks = NonNullable<UserSettings['signaturePicks']>;
type Kind = 'new' | 'reply';
type Mailbox = { id: string; email: string; providerId: string };

/** Under an address: the service it is with, or that the mailbox is ours. */
const serviceOf = ({ providerId }: Mailbox) =>
  emailProviders.find((p) => p.providerId === providerId)?.name ??
  m['pages.settings.signatures.hostedMailbox']();

// Radix refuses an empty value for an option.
const NONE = 'none:';

const LABEL = {
  new: m['pages.settings.signatures.newEmails'],
  reply: m['pages.settings.signatures.replies'],
};

/** Which signature each mailbox uses, on new emails and on replies. */
export function MailboxPicks({
  mailboxes,
  signatures,
  picks,
  onChange,
}: {
  mailboxes: Mailbox[];
  signatures: Signature[];
  picks: Picks;
  onChange: (picks: Picks) => void;
}) {
  const isMobile = useIsMobile();
  const picked = (connectionId: string, kind: Kind) =>
    signatureFor({ signatures, signaturePicks: picks }, { connectionId, reply: kind === 'reply' });
  const pick = (mailbox: Mailbox, kind: Kind) => (
    <Select
      value={picked(mailbox.id, kind)?.id ?? NONE}
      onValueChange={(id) =>
        onChange({
          ...picks,
          [mailbox.id]: { ...picks[mailbox.id], [kind]: id === NONE ? null : id },
        })
      }
    >
      <SelectTrigger
        aria-label={`${LABEL[kind]()}, ${mailbox.email}`}
        className={cn(selectTrigger, 'max-md:h-11 md:w-full')}
      >
        <SelectValue />
        <ChevronDown className="text-muted-foreground shrink-0" />
      </SelectTrigger>
      <SelectContent>
        {signatures.map((signature) => (
          <SelectItem key={signature.id} value={signature.id}>
            {signature.name}
          </SelectItem>
        ))}
        <SelectItem value={NONE}>{m['pages.settings.signatures.none']()}</SelectItem>
      </SelectContent>
    </Select>
  );
  const nameOf = (mailbox: Mailbox, kind: Kind) =>
    picked(mailbox.id, kind)?.name ?? m['pages.settings.signatures.none']();

  return (
    <section className="space-y-2.5">
      <h2 className="text-[15px] font-semibold">{m['pages.settings.signatures.perMailbox']()}</h2>
      <SettingsGroup>
        {isMobile ? (
          mailboxes.map((mailbox) => (
            <Drawer key={mailbox.id} shouldScaleBackground={false}>
              <DrawerTrigger className="flex w-full items-center gap-2 px-4 py-3 text-left">
                <span className="min-w-0 flex-1 space-y-0.5">
                  <span className="block truncate text-sm font-medium">{mailbox.email}</span>
                  <span className="text-muted-foreground block truncate text-[13px]">
                    {m['pages.settings.signatures.newEmailsPick']({ name: nameOf(mailbox, 'new') })}
                  </span>
                  <span className="text-muted-foreground block truncate text-[13px]">
                    {m['pages.settings.signatures.repliesPick']({ name: nameOf(mailbox, 'reply') })}
                  </span>
                </span>
                <ChevronRight className="text-muted-foreground size-4 shrink-0" />
              </DrawerTrigger>
              <DrawerContent className="bg-panelLight dark:bg-panelDark space-y-4 px-5 pb-8 shadow-2xl">
                <DrawerTitle className="truncate text-base">{mailbox.email}</DrawerTitle>
                {(['new', 'reply'] as const).map((kind) => (
                  <div key={kind} className="space-y-1.5">
                    <div className="text-[13px] font-medium">{LABEL[kind]()}</div>
                    {pick(mailbox, kind)}
                  </div>
                ))}
              </DrawerContent>
            </Drawer>
          ))
        ) : (
          <table className="w-full table-fixed text-sm">
            <thead>
              <tr className="text-muted-foreground text-left text-[13px]">
                <th className="px-4 py-2.5 font-medium">
                  {m['pages.settings.signatures.mailbox']()}
                </th>
                <th className="w-[27%] px-2 py-2.5 font-medium">{LABEL.new()}</th>
                <th className="w-[27%] py-2.5 pl-2 pr-4 font-medium">{LABEL.reply()}</th>
              </tr>
            </thead>
            <tbody>
              {mailboxes.map((mailbox) => (
                <tr key={mailbox.id} className="border-hairline border-t">
                  <td className="px-4 py-2.5">
                    <div className="truncate font-medium">{mailbox.email}</div>
                    <div className="text-muted-foreground text-[13px]">{serviceOf(mailbox)}</div>
                  </td>
                  <td className="px-2 py-2.5">{pick(mailbox, 'new')}</td>
                  <td className="py-2.5 pl-2 pr-4">{pick(mailbox, 'reply')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </SettingsGroup>
    </section>
  );
}
