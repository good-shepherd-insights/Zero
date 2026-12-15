import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTRPC } from '@/providers/query-provider';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { useState } from 'react';
import { toast } from 'sonner';

type DnsRecord = { type: string; name: string; value: string; priority?: number };

/**
 * Creates a business mailbox hosted by us: an address on a shared domain, or on the
 * customer's own domain once its setup reports it live.
 */
export function CloudflareMailboxForm({
  onDone,
  onBack,
}: {
  onDone?: (connectionId: string) => void;
  onBack?: () => void;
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
  const noSharedDomains = !!options && options.sharedDomains.length === 0;
  const usingOwnDomain = ownDomain || noSharedDomains;
  const chosenDomain = usingOwnDomain ? domain : (options?.sharedDomains[0] ?? '');

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    try {
      const status = await startDomain.mutateAsync({ domain: chosenDomain });
      // A setup service walks the customer through it and brings them back here.
      if (status?.state !== 'live' && status?.setupUrl) {
        window.location.assign(status.setupUrl);
        return;
      }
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
      toast.success(`${result.address} is ready`);
      await queryClient.invalidateQueries({ queryKey: trpc.connections.list.queryKey() });
      onDone?.(result.id);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not create the mailbox');
    }
  };

  return (
    <form onSubmit={submit} className="mt-4 flex flex-col gap-3">
      <Input
        value={name}
        onChange={(event) => setName(event.target.value)}
        placeholder="Your name (shown to recipients)"
        aria-label="Your name"
      />
      <div className="flex items-center gap-2">
        <Input
          value={localPart}
          onChange={(event) => setLocalPart(event.target.value)}
          required
          placeholder="you"
          aria-label="Address"
          className="min-w-0 flex-1"
        />
        {usingOwnDomain ? (
          <>
            <span className="text-muted-foreground">@</span>
            <Input
              value={domain}
              onChange={(event) => setDomain(event.target.value)}
              required
              placeholder="yourbusiness.com"
              aria-label="Domain"
              className="min-w-0 flex-1"
            />
          </>
        ) : (
          <span className="text-muted-foreground shrink-0 text-sm">@{chosenDomain}</span>
        )}
      </div>
      {!noSharedDomains && (
        <button
          type="button"
          className="text-muted-foreground self-start text-xs underline"
          onClick={() => {
            setOwnDomain(!ownDomain);
            setDomain('');
            setRecords(null);
          }}
        >
          {ownDomain ? 'Use a free address instead' : 'Use my own domain'}
        </button>
      )}
      {records && (
        <div className="rounded-md border p-3 text-sm">
          <p className="mb-2">
            Add these DNS records at your domain host. Submit again once they are in place.
          </p>
          <ul className="space-y-1 font-mono text-xs">
            {records.map((record) => (
              <li key={`${record.type}${record.name}${record.value}`}>
                {record.type} {record.name} {record.priority ?? ''} {record.value}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex justify-between gap-2">
        {onBack && (
          <Button type="button" variant="ghost" onClick={onBack}>
            Back
          </Button>
        )}
        <Button type="submit" disabled={startDomain.isPending || createMailbox.isPending}>
          Create mailbox
        </Button>
      </div>
    </form>
  );
}
