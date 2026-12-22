import {
  IconTile,
  SettingsGroup,
  destructiveButton,
  destructiveIconButton,
  iconButton,
  rowClass,
  rowDescription,
  rowTitle,
  subtleButton,
} from '@/components/settings/settings-ui';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogClose,
} from '@/components/ui/dialog';
import { DomainWait, WaitingBadge } from '@/components/getting-started/domain-wait';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ImapReconnectDialog } from '@/components/connection/imap-reconnect';
import { SettingsCard } from '@/components/settings/settings-card';
import { AddConnectionDialog } from '@/components/connection/add';

import {
  LinkedAccountLogo,
  LinkedAccountPlan,
  LinkedAccountSettings,
  LinkedAccountStatus,
  LinkedPlanNote,
} from '@/components/connection/linked-account';
import { Trash, Plus, Unplug, Mail, Settings2, Loader2, Pencil } from 'lucide-react';
import { parseAsString, useQueryState, useQueryStates } from 'nuqs';
import { useConnections } from '@/hooks/use-connections';
import { getReconnectPath } from '@/lib/auth-recovery';
import { useTRPC } from '@/providers/query-provider';
import { Skeleton } from '@/components/ui/skeleton';
import { useMutation } from '@tanstack/react-query';
import { useThreads } from '@/hooks/use-threads';
import { emailProviders } from '@/lib/constants';
import { Link, useNavigate } from 'react-router';
import { Button } from '@/components/ui/button';
import { useSession } from '@/lib/auth-client';
import { errorText } from '@/lib/error-text';
import { useEffect, useState } from 'react';
import { brand } from '@zero/server/brand';
import { m } from '@/paraglide/messages';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';

export default function ConnectionsPage() {
  const navigate = useNavigate();
  const { data, isLoading, refetch: refetchConnections } = useConnections();
  const { refetch } = useSession();
  const [openTooltip, setOpenTooltip] = useState<string | null>(null);

  const trpc = useTRPC();
  const { mutateAsync: deleteConnection } = useMutation(trpc.connections.delete.mutationOptions());
  const [{ refetch: refetchThreads }] = useThreads();
  const [imapError, setImapError] = useQueryState('imapError');
  const [imapConnected, setImapConnected] = useQueryState('imapConnected');
  const [addParam] = useQueryState('add');
  // Back from a linked account's sign-in: AI Inbx adds `connected` (its address) or `error`.
  const [link, setLink] = useQueryStates({
    linked: parseAsString,
    connected: parseAsString,
    mailbox: parseAsString,
    error: parseAsString,
  });
  const linking = link.linked ? link.connected?.toLowerCase() : undefined;
  const arrived = data?.connections.find((c) => c.email === linking);

  // Result of the IMAP OAuth (XOAUTH2) redirect flow.
  useEffect(() => {
    if (imapConnected) {
      toast.success(m['pages.settings.connections.imap.success']());
      void setImapConnected(null);
      void refetchConnections();
    }
    if (imapError) {
      toast.error(m['pages.settings.connections.imap.oauthError']({ reason: imapError }));
      void setImapError(null);
    }
  }, [imapConnected, imapError, setImapConnected, setImapError, refetchConnections]);
  // Its mailbox opens on the provider's webhook, moments after the browser is back.
  useEffect(() => {
    if (!link.linked) return;
    const done = () => void setLink(null);
    const fail = (text: string) => {
      toast.error(text);
      done();
    };
    if (!linking) return fail(m['linkedAccount.notConnected']({ reason: link.error ?? '' }));
    if (arrived)
      return arrived.capabilities?.connect === 'link'
        ? done()
        : fail(m['errors.addressAlreadyYours']());
    const poll = setInterval(() => void refetchConnections(), 3000);
    const giveUp = setTimeout(() => fail(m['linkedAccount.notOpened']({ email: linking })), 60_000);
    return () => {
      clearInterval(poll);
      clearTimeout(giveUp);
    };
  }, [link, linking, arrived, setLink, refetchConnections]);
  const disconnectAccount = async (connectionId: string) => {
    const { renews } = await deleteConnection(
      { connectionId },
      {
        onError: (error) => {
          console.error('Error disconnecting account:', error);
          toast.error(errorText(error, m['pages.settings.connections.disconnectError']()));
        },
      },
    );
    toast.success(m['pages.settings.connections.disconnectSuccess']());
    if (renews) toast.warning(m['linkedAccount.stillRenews']());
    void refetchConnections();
    refetch();
    void refetchThreads();
  };

  return (
    <SettingsCard
      title={m['pages.settings.connections.title']()}
      description={m['pages.settings.connections.description']({ brand: brand.name })}
      action={
        <AddConnectionDialog
          initialMode={
            addParam === 'mailbox' ? 'mail-type' : addParam === 'link' ? 'link' : undefined
          }
        >
          <Button variant="ghost" className={cn(subtleButton, 'gap-1.5')}>
            <Plus className="size-3.5" />
            {m['pages.settings.connections.addEmail']()}
          </Button>
        </AddConnectionDialog>
      }
    >
      {isLoading ? (
        <SettingsGroup>
          {[0, 1, 2].map((n) => (
            <div key={n} className={rowClass}>
              <Skeleton className="size-8 rounded-lg" />
              <div className="flex flex-1 flex-col gap-1.5">
                <Skeleton className="h-3.5 w-32" />
                <Skeleton className="h-3 w-48" />
              </div>
            </div>
          ))}
        </SettingsGroup>
      ) : data?.connections?.length ? (
        <SettingsGroup>
          {data.connections.map((connection) => {
            const Icon =
              emailProviders.find((p) => p.providerId === connection.providerId)?.icon ?? Mail;
            const reconnect = connection.capabilities?.reconnect;
            const isDisconnected = data.disconnectedIds?.includes(connection.id);
            return (
              <div key={connection.id}>
                <div className={rowClass}>
                  {connection.picture ? (
                    <img
                      src={connection.picture}
                      alt=""
                      className="size-8 shrink-0 rounded-lg object-cover"
                      width={32}
                      height={32}
                    />
                  ) : (
                    <IconTile>
                      {reconnect === 'link' ? (
                        <LinkedAccountLogo connectionId={connection.id} />
                      ) : (
                        <Icon />
                      )}
                    </IconTile>
                  )}
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className={cn(rowTitle, 'truncate')}>{connection.name}</span>
                      <WaitingBadge email={connection.email} />
                      {isDisconnected && (
                        <span className="bg-raised text-destructive dark:bg-destructive-subtle rounded-md px-1.5 py-0.5 text-[11px] font-medium">
                          {m['pages.settings.connections.disconnected']()}
                        </span>
                      )}
                    </div>
                    <Tooltip
                      delayDuration={0}
                      open={openTooltip === connection.id}
                      onOpenChange={(open) => {
                        if (window.innerWidth <= 768) {
                          setOpenTooltip(open ? connection.id : null);
                        }
                      }}
                    >
                      <TooltipTrigger asChild>
                        <p
                          className={cn(rowDescription, 'cursor-default truncate')}
                          onClick={() => {
                            if (window.innerWidth <= 768) {
                              setOpenTooltip(openTooltip === connection.id ? null : connection.id);
                            }
                          }}
                        >
                          {connection.email}
                        </p>
                      </TooltipTrigger>
                      <TooltipContent side="bottom" align="start" className="select-all">
                        <div className="font-mono">{connection.email}</div>
                      </TooltipContent>
                    </Tooltip>
                    {reconnect === 'link' && <LinkedAccountPlan connectionId={connection.id} />}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {reconnect === 'server-settings' && (
                      <ImapReconnectDialog
                        connectionId={connection.id}
                        onDone={() => void refetchConnections()}
                      >
                        <Button variant="ghost" className={cn(subtleButton, 'gap-1.5')}>
                          {isDisconnected ? (
                            <Unplug className="size-3.5" />
                          ) : (
                            <Settings2 className="size-3.5" />
                          )}
                          {isDisconnected
                            ? m['pages.settings.connections.reconnect']()
                            : m['pages.settings.connections.imap.editSettings']()}
                        </Button>
                      </ImapReconnectDialog>
                    )}
                    {reconnect === 'link' && <LinkedAccountSettings connectionId={connection.id} />}
                    {isDisconnected && reconnect === 'oauth' && (
                      <Button
                        variant="ghost"
                        className={cn(subtleButton, 'gap-1.5')}
                        onClick={() =>
                          navigate(getReconnectPath(connection.providerId, connection.email))
                        }
                      >
                        <Unplug className="size-3.5" />
                        {m['pages.settings.connections.reconnect']()}
                      </Button>
                    )}
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button asChild variant="ghost" className={iconButton}>
                          <Link
                            to={`/settings/connections/${connection.id}`}
                            aria-label={m['mailboxPage.open']()}
                          >
                            <Pencil />
                          </Link>
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>{m['mailboxPage.open']()}</TooltipContent>
                    </Tooltip>
                    <Dialog>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <DialogTrigger asChild>
                            <Button
                              variant="ghost"
                              className={destructiveIconButton}
                              disabled={data.connections.length === 1 || !connection.deletable}
                              aria-label={m['pages.settings.connections.remove']()}
                            >
                              <Trash />
                            </Button>
                          </DialogTrigger>
                        </TooltipTrigger>
                        <TooltipContent>{m['pages.settings.connections.remove']()}</TooltipContent>
                      </Tooltip>
                      <DialogContent showOverlay className="rounded-2xl">
                        <DialogHeader>
                          <DialogTitle className="text-[15px]">
                            {m['pages.settings.connections.disconnectTitle']()}
                          </DialogTitle>
                          <DialogDescription className="text-[13px]">
                            {reconnect === 'link'
                              ? m['linkedAccount.removeHow']()
                              : m['pages.settings.connections.disconnectDescription']()}
                          </DialogDescription>
                        </DialogHeader>
                        {reconnect === 'link' && <LinkedPlanNote connectionId={connection.id} />}
                        <div className="mt-3 flex justify-end gap-2">
                          <DialogClose asChild>
                            <Button variant="ghost" className={subtleButton}>
                              {m['pages.settings.connections.cancel']()}
                            </Button>
                          </DialogClose>
                          <DialogClose asChild>
                            <Button
                              variant="ghost"
                              className={destructiveButton}
                              onClick={() => disconnectAccount(connection.id)}
                            >
                              {m['pages.settings.connections.remove']()}
                            </Button>
                          </DialogClose>
                        </div>
                      </DialogContent>
                    </Dialog>
                  </div>
                </div>
                {reconnect === 'link' && (
                  <div className="px-4 pb-4">
                    <LinkedAccountStatus
                      connectionId={connection.id}
                      disconnected={!!isDisconnected}
                    />
                  </div>
                )}
              </div>
            );
          })}
          {linking && !arrived && (
            <div className={rowClass} role="status">
              <IconTile>
                <Loader2 className="animate-spin" />
              </IconTile>
              <div className="min-w-0 flex-1 space-y-0.5">
                <p className={cn(rowTitle, 'truncate')}>{linking}</p>
                <p className={rowDescription}>{m['linkedAccount.opening']()}</p>
              </div>
            </div>
          )}
        </SettingsGroup>
      ) : null}
      <DomainWait />
    </SettingsCard>
  );
}
