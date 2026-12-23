import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Dialog, DialogContent, DialogTitle } from '../ui/dialog';
import { useCallback, useEffect, useState } from 'react';
import { useTRPC } from '@/providers/query-provider';
import { errorText } from '@/lib/error-text';
import { INBOX_PATH } from '@/lib/constants';
import { m } from '@/paraglide/messages';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { toast } from 'sonner';

type DnsRecord = { type: string; name: string; value: string; priority?: number };

/**
 * Creates a business mailbox hosted by us: an address on a shared domain, or on the
 * customer's own domain once its setup reports it live.
 */
export function CloudflareMailboxForm({
  onDone,
  onBack,
  onSetupOpenChange,
}: {
  onDone?: (connectionId: string) => void;
  onBack?: () => void;
  /** The domain setup overlay opened or closed, so the dialog holding this form can step aside. */
  onSetupOpenChange?: (open: boolean) => void;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { data: options } = useQuery(trpc.connections.cloudflare.options.queryOptions());
  const [name, setName] = useState('');
  const [localPart, setLocalPart] = useState('');
  const [domain, setDomain] = useState('');
  // Without shared domains, the customer's own domain is the only option.
  const [ownDomain, setOwnDomain] = useState(false);
  const [records, setRecords] = useState<DnsRecord[] | null>(null);
  const startDomain = useMutation(trpc.connections.cloudflare.startDomain.mutationOptions());
  const createMailbox = useMutation(trpc.connections.cloudflare.createMailbox.mutationOptions());
  const setup = useDomainSetup();
  useEffect(() => onSetupOpenChange?.(!!setup.url), [setup.url, onSetupOpenChange]);
  const hosted = !!options?.domainSetupOrigin;
  const noSharedDomains = !!options && options.sharedDomains.length === 0;
  const usingOwnDomain = !hosted && (ownDomain || noSharedDomains);
  const chosenDomain = usingOwnDomain ? domain : (options?.sharedDomains[0] ?? '');

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    try {
      const status = await startDomain.mutateAsync({ domain: chosenDomain });
      if (status?.state !== 'live') {
        setRecords(status?.records ?? []);
        return;
      }
      setRecords(null);
      const result = await createMailbox.mutateAsync({
        localPart,
        domain: chosenDomain,
        name: name || undefined,
      });
      toast.success(m['hostedMailbox.ready']({ address: result.address }));
      await queryClient.invalidateQueries({ queryKey: trpc.connections.list.queryKey() });
      onDone?.(result.id);
    } catch (error) {
      toast.error(errorText(error, m['hostedMailbox.createFailed']()));
    }
  };

  return (
    <form onSubmit={submit} className="mt-4 flex flex-col gap-3">
      <Input
        value={name}
        onChange={(event) => setName(event.target.value)}
        placeholder={m['hostedMailbox.namePlaceholder']()}
        aria-label={m['hostedMailbox.name']()}
      />
      <div className="flex items-center gap-2">
        <Input
          value={localPart}
          onChange={(event) => setLocalPart(event.target.value)}
          required
          placeholder={m['hostedMailbox.addressPlaceholder']()}
          aria-label={m['hostedMailbox.address']()}
          className="min-w-0 flex-1"
        />
        {usingOwnDomain ? (
          <>
            <span className="text-muted-foreground">@</span>
            <Input
              value={domain}
              onChange={(event) => setDomain(event.target.value)}
              required
              placeholder={m['hostedMailbox.domainPlaceholder']()}
              aria-label={m['hostedMailbox.domain']()}
              className="min-w-0 flex-1"
            />
          </>
        ) : (
          <span className="text-muted-foreground shrink-0 text-sm">@{chosenDomain}</span>
        )}
      </div>
      {hosted ? (
        <button
          type="button"
          className="text-muted-foreground self-start text-xs underline"
          disabled={setup.opening}
          onClick={() => void setup.open()}
        >
          {m['hostedMailbox.connectOwnDomain']()}
        </button>
      ) : (
        !noSharedDomains && (
          <button
            type="button"
            className="text-muted-foreground self-start text-xs underline"
            onClick={() => {
              setOwnDomain(!ownDomain);
              setDomain('');
              setRecords(null);
            }}
          >
            {ownDomain ? m['hostedMailbox.useFreeAddress']() : m['hostedMailbox.useOwnDomain']()}
          </button>
        )
      )}
      {records && (
        <div className="rounded-md border p-3 text-sm">
          <p className="mb-2">{m['hostedMailbox.addRecords']()}</p>
          <ul className="space-y-1 font-mono text-xs">
            {records.map((record) => (
              <li key={`${record.type}${record.name}${record.value}`}>
                {record.type} {record.name} {record.priority ?? ''} {record.value}
              </li>
            ))}
          </ul>
        </div>
      )}
      {setup.url && <DomainSetupOverlay url={setup.url} onClose={setup.close} />}
      <div className="flex justify-between gap-2">
        {onBack && (
          <Button type="button" variant="ghost" onClick={onBack}>
            {m['hostedMailbox.back']()}
          </Button>
        )}
        <Button type="submit" disabled={startDomain.isPending || createMailbox.isPending}>
          {m['hostedMailbox.create']()}
        </Button>
      </div>
    </form>
  );
}

/**
 * Starts hosted domain setup for a mail type (default business mail); `url` is the page to frame
 * in DomainSetupOverlay.
 */
export function useDomainSetup(mailType?: string) {
  const trpc = useTRPC();
  const { data: options } = useQuery(trpc.connections.cloudflare.options.queryOptions());
  const connect = useMutation(trpc.connections.cloudflare.connectDomain.mutationOptions());
  const [url, setUrl] = useState<string | null>(null);
  // Stable, so the overlay's message listener is bound once per URL.
  const close = useCallback(() => setUrl(null), []);
  const open = async () => {
    try {
      const next = new URL(
        (await connect.mutateAsync(mailType ? { mailType } : undefined)).setupUrl,
      );
      // Only the configured setup site may be framed.
      if (next.protocol === 'https:' && next.origin === options?.domainSetupOrigin)
        setUrl(next.href);
      else toast.error(m['hostedMailbox.unexpectedSetupAddress']());
    } catch (error) {
      toast.error(errorText(error, m['hostedMailbox.setupFailed']()));
    }
  };
  // Not before options load: `open` checks the setup page's origin against them.
  return { url, open, close, opening: connect.isPending || !options };
}

const goToInbox = () => window.location.assign(INBOX_PATH);

/**
 * The hosted domain setup in an overlay over the app. It posts `close` when the customer
 * leaves and `done` once the domain is live, by which point the server has opened the
 * mailbox, so the inbox is next.
 */
export function DomainSetupOverlay({
  url,
  onClose,
  onDone = goToInbox,
}: {
  url: string;
  onClose: () => void;
  onDone?: () => void;
}) {
  useEffect(() => {
    const origin = new URL(url).origin;
    const listen = (event: MessageEvent) => {
      if (event.origin !== origin || event.data?.source !== 'connect') return;
      if (event.data.type === 'done') onDone();
      else onClose();
    };
    window.addEventListener('message', listen);
    return () => window.removeEventListener('message', listen);
  }, [url, onClose, onDone]);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        showOverlay
        className="h-[100dvh] max-w-none overflow-hidden rounded-none border-0 p-0 sm:h-[680px] sm:max-w-[480px] sm:rounded-[28px]"
      >
        <DialogTitle className="sr-only">{m['hostedMailbox.connectDomain']()}</DialogTitle>
        <iframe
          src={url}
          title={m['hostedMailbox.connectDomain']()}
          className="h-full w-full border-0"
          allow="clipboard-write"
        />
      </DialogContent>
    </Dialog>
  );
}
