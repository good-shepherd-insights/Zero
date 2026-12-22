import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '../ui/dialog';
import { Building2, Mail, Megaphone, UserPlus, X } from 'lucide-react';
import { CloudflareMailboxForm } from './cloudflare-mailbox-form';
import { IMAP_PRESETS, type ImapPreset } from './imap-presets';
import { OutreachMailboxForm } from './outreach-mailbox-form';
import { emailProviders, INBOX_PATH } from '@/lib/constants';
import { MailTypeStep } from '../mail-type/mail-type-step';
import { useTRPC } from '@/providers/query-provider';
import { iconTile, rowList } from '@/lib/row-styles';
import { LinkedAccountForm } from './linked-account';
import { useQuery } from '@tanstack/react-query';
import { useBilling } from '@/hooks/use-billing';
import { formatPrice } from '@/lib/format-price';
import { ImapConnectionForm } from './imap-form';
import { authClient } from '@/lib/auth-client';
import { useLocation } from 'react-router';
import { useMemo, useState } from 'react';
import { m } from '@/paraglide/messages';
import { ICloud } from '../icons/icons';
import { Button } from '../ui/button';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';

export const AddConnectionDialog = ({
  children,
  className,
  onOpenChange,
  initialMode,
}: {
  children?: React.ReactNode;
  className?: string;
  onOpenChange?: (open: boolean) => void;
  /** Opens straight into this step, e.g. right after sign-up. */
  initialMode?: 'mail-type' | 'link';
}) => {
  const { connections, upgrade } = useBilling();

  const canCreateConnection = useMemo(() => {
    if (!connections?.remaining && !connections?.unlimited) return false;
    return (connections?.unlimited && !connections?.remaining) || (connections?.remaining ?? 0) > 0;
  }, [connections]);
  const pathname = useLocation().pathname;
  const trpc = useTRPC();
  const { data: providers } = useQuery(trpc.connections.providers.queryOptions());
  type Connect = NonNullable<typeof providers>[number]['connect'];
  const offers = (connect: Connect) => !!providers?.some((offered) => offered.connect === connect);
  const imapEnabled = offers('server-settings');
  const { data: linkOffer } = useQuery(
    trpc.connections.aiinbxLinked.offer.queryOptions(undefined, { enabled: offers('link') }),
  );
  const linkPrice =
    linkOffer?.billed &&
    !linkOffer.covered &&
    m['pages.settings.connections.mailType.perMonth']({ price: formatPrice(linkOffer.plan.price) });
  // OAuth mailboxes (Gmail, Outlook) show only when the server offers them.
  const oauthProviders = emailProviders.filter((provider) =>
    providers?.some((offered) => offered.id === provider.providerId && offered.connect === 'oauth'),
  );
  const [open, setOpen] = useState(!!initialMode);
  const [mode, setMode] = useState<'providers' | 'mail-type' | 'domain-connect' | Connect>(
    initialMode ?? 'providers',
  );
  const [preset, setPreset] = useState<ImapPreset | undefined>();
  // One dialog at a time: this one hides, keeping what was typed, while domain setup is open.
  const [setupOpen, setSetupOpen] = useState(false);
  const presetIcons: Record<string, typeof ICloud> = { icloud: ICloud };
  const openImap = (selected?: ImapPreset) => {
    setPreset(selected);
    setMode('server-settings');
  };

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) {
      setMode('providers');
      setPreset(undefined);
    }
    onOpenChange?.(next);
  };

  const handleUpgrade = async () => {
    toast.promise(upgrade(`${window.location.origin}/mail/inbox?success=true`), {
      success: 'Redirecting to payment...',
      error: 'Failed to process upgrade. Please try again later.',
    });
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        {children || (
          <Button
            size={'dropdownItem'}
            variant={'dropdownItem'}
            className={cn('w-full justify-start gap-2', className)}
          >
            <UserPlus size={16} strokeWidth={2} className="opacity-60" aria-hidden="true" />
            <p className="text-[13px] opacity-60">{m['pages.settings.connections.addEmail']()}</p>
          </Button>
        )}
      </DialogTrigger>
      <DialogContent
        showOverlay={true}
        // These steps run past a phone's height: scroll inside, so their button stays reachable.
        className={cn(
          'outline-none',
          (mode === 'mail-type' || mode === 'link') && 'max-h-[100dvh] overflow-y-auto',
          mode === 'mail-type' && 'max-w-[720px]',
          setupOpen && 'invisible',
        )}
      >
        <DialogHeader>
          <DialogTitle className="px-8 sm:pl-0">
            {mode === 'mail-type'
              ? m['pages.settings.connections.mailType.title']()
              : mode === 'domain-connect'
                ? m['outreachMailbox.title']()
                : mode === 'link'
                  ? m['linkedAccount.title']()
                  : mode === 'hosted'
                    ? m['hostedMailbox.title']()
                    : mode === 'server-settings'
                      ? preset
                        ? m['pages.settings.connections.imap.connectProvider']({
                            provider: preset.name,
                          })
                        : m['pages.settings.connections.imap.title']()
                      : m['pages.settings.connections.connectEmail']()}
          </DialogTitle>
          <DialogDescription>
            {mode === 'mail-type'
              ? m['pages.settings.connections.mailType.description']()
              : mode === 'domain-connect'
                ? m['outreachMailbox.description']()
                : mode === 'link'
                  ? m['linkedAccount.description']()
                  : mode === 'hosted'
                    ? m['hostedMailbox.description']()
                    : mode === 'server-settings'
                      ? m['pages.settings.connections.imap.description']()
                      : m['pages.settings.connections.connectEmailDescription']()}
          </DialogDescription>
        </DialogHeader>
        {!canCreateConnection && (
          <div className="border-destructive bg-destructive/20 mt-2 flex justify-between gap-2 rounded-lg border p-2">
            <span className="text-sm">
              You can only connect 1 email in the free tier.{' '}
              <span
                onClick={handleUpgrade}
                className="hover:bg-subtleWhite hover:text-subtleBlack cursor-pointer underline"
              >
                Start 7 day free trial
              </span>{' '}
              to connect more.
            </span>
            <Button onClick={handleUpgrade} className="text-sm">
              $20<span className="text-muted-foreground -ml-2 text-xs">/month</span>
            </Button>
          </div>
        )}
        {mode === 'mail-type' ? (
          <MailTypeStep onContinue={setMode} />
        ) : mode === 'domain-connect' ? (
          <OutreachMailboxForm
            onSetupOpenChange={setSetupOpen}
            onBack={() => setMode('mail-type')}
          />
        ) : mode === 'link' ? (
          <LinkedAccountForm onFree={() => setMode('providers')} />
        ) : mode === 'hosted' ? (
          <CloudflareMailboxForm
            onSetupOpenChange={setSetupOpen}
            onBack={() => setMode('providers')}
            // The new mailbox is now the default; open its inbox with fresh state.
            onDone={() => window.location.assign(INBOX_PATH)}
          />
        ) : mode === 'server-settings' ? (
          <ImapConnectionForm
            key={preset?.id ?? 'custom'}
            preset={preset}
            onBack={() => {
              setMode('providers');
              setPreset(undefined);
            }}
            onDone={() => handleOpenChange(false)}
          />
        ) : (
          // One row per way in, each from the server's provider list; nothing shows that isn't offered.
          <div className="mt-2 flex flex-col gap-2">
            {linkOffer && (
              <div className="flex justify-between text-sm">
                <h3 className="font-semibold">{m['linkedAccount.readAndReply']()}</h3>
                <span className="text-muted-foreground text-[13px]">
                  {m['pages.settings.connections.mailType.free']()}
                </span>
              </div>
            )}
            <div className={rowList}>
              {[
                offers('hosted') && {
                  key: 'hosted',
                  icon: <Building2 />,
                  name: m['hostedMailbox.option'](),
                  hint: m['hostedMailbox.optionHint'](),
                  onClick: () => setMode('hosted'),
                },
                ...oauthProviders.map((provider) => ({
                  key: provider.providerId,
                  icon: <provider.icon />,
                  name: provider.name,
                  hint: provider.hint,
                  onClick: () =>
                    authClient.linkSocial({
                      provider: provider.providerId,
                      callbackURL: `${window.location.origin}${pathname}`,
                    }),
                })),
                ...(imapEnabled
                  ? [
                      ...IMAP_PRESETS.map((item) => {
                        const Icon = presetIcons[item.id] ?? Mail;
                        return {
                          key: item.id,
                          icon: <Icon />,
                          name: item.name,
                          hint: undefined,
                          onClick: () => openImap(item),
                        };
                      }),
                      {
                        key: 'imap',
                        icon: <Mail />,
                        name: m['pages.settings.connections.otherProvider'](),
                        hint: undefined,
                        onClick: () => openImap(),
                      },
                    ]
                  : []),
              ]
                .filter((row) => !!row)
                .map((row) => (
                  <div key={row.key} className="flex items-center gap-3 px-4 py-3">
                    <div className={iconTile}>{row.icon}</div>
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <span className="text-sm font-medium leading-snug">{row.name}</span>
                      {row.hint && (
                        <p className="text-muted-foreground text-[13px] leading-snug">{row.hint}</p>
                      )}
                    </div>
                    <Button
                      type="button"
                      className="h-8 rounded-lg px-3 text-[13px]"
                      disabled={!canCreateConnection}
                      onClick={row.onClick}
                    >
                      {m['pages.settings.connections.connect']()}
                    </Button>
                  </div>
                ))}
            </div>
            {linkOffer && (
              <>
                <div className="mt-3 flex justify-between text-sm">
                  <h3 className="font-semibold">{m['linkedAccount.outreach']()}</h3>
                  {/* Beside the button it squeezes the row on a phone. */}
                  <span className="text-[13px] font-medium sm:hidden">{linkPrice}</span>
                </div>
                <div className={rowList}>
                  <div className="flex items-center gap-3 px-4 py-3">
                    <div className={iconTile}>
                      <Megaphone />
                    </div>
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <span className="text-sm font-medium leading-snug">
                        {m['linkedAccount.option']()}
                      </span>
                      <p className="text-muted-foreground text-[13px] leading-snug">
                        {m['linkedAccount.optionHint']()}
                      </p>
                    </div>
                    <span className="hidden shrink-0 text-[13px] font-medium sm:inline">
                      {linkPrice}
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      className="h-8 rounded-lg px-3 text-[13px]"
                      onClick={() => setMode('link')}
                    >
                      {m['linkedAccount.details']()}
                    </Button>
                  </div>
                </div>
              </>
            )}
          </div>
        )}
        {/* Last, so opening focuses the first choice instead. */}
        <DialogClose asChild>
          <Button
            variant="ghost"
            size="icon"
            aria-label={m['common.actions.close']()}
            className="text-muted-foreground absolute right-4 top-4 size-8"
          >
            <X className="size-4" />
          </Button>
        </DialogClose>
      </DialogContent>
    </Dialog>
  );
};
