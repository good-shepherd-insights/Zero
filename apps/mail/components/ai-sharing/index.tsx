/**
 * Sharing what the assistant knows (AIShare-Inboxes and AIShare-Team frames): with this holder's
 * other inboxes, and with everyone's assistant in the mailbox's business. Upstream files only
 * mount these.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { IconTile, SectionHeader, surface } from '../ai-settings/ui';
import { useActiveConnection } from '@/hooks/use-connections';
import { ContextMenuCheckboxItem } from '../ui/context-menu';
import { DropdownMenuItem } from '../ui/dropdown-menu';
import { useTRPC } from '@/providers/query-provider';
import { Brain, Inbox, Users } from 'lucide-react';
import { m } from '@/paraglide/messages';
import { Switch } from '../ui/switch';
import { Button } from '../ui/button';
import { Label } from '../ui/label';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';

const rows = 'divide-y divide-hairline';

/**
 * The active mailbox's business and what it shares there. Nothing to share without a business,
 * or from a mailbox whose provider AI memory can't recall (the server refuses it too).
 */
function useOrgShares() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { data: active } = useActiveConnection();
  const { data: found } = useQuery(trpc.team.get.queryOptions());
  const team = active?.capabilities?.recall ? found : undefined;
  const { data: shares } = useQuery(trpc.ai.orgShares.queryOptions(undefined, { enabled: !!team }));
  const options = {
    onSuccess: () => queryClient.invalidateQueries(trpc.ai.orgShares.queryFilter()),
    onError: () => toast.error(m['aiSharing.failed']()),
  };
  const share = useMutation(trpc.ai.shareWithOrg.mutationOptions(options));
  const unshare = useMutation(trpc.ai.unshareWithOrg.mutationOptions(options));
  type Share = Parameters<typeof share.mutate>[0];
  return {
    // Not before the shares load: until then everything would read as not shared.
    business: shares && team?.name,
    isShared: ({ kind, ref }: Share) => !!shares?.some((s) => s.kind === kind && s.ref === ref),
    set: (item: Share, on: boolean) => (on ? share : unshare).mutate(item),
  };
}

/** Thread "More actions": share this email with the business, or stop. */
export function ThreadShareItem({ threadId }: { threadId: string }) {
  const sharing = useOrgShares();
  const item = { kind: 'thread', ref: threadId } as const;
  if (!sharing.business) return null;
  const on = sharing.isShared(item);
  return (
    <DropdownMenuItem onClick={() => sharing.set(item, !on)}>
      <Users className="mr-2 size-4" />
      <span>{on ? m['aiSharing.unshareWithTeam']() : m['aiSharing.shareWithTeam']()}</span>
    </DropdownMenuItem>
  );
}

/** Above a shared thread: who can know it, and a way to take it back. */
export function ThreadShareChip({ threadId }: { threadId: string }) {
  const sharing = useOrgShares();
  const item = { kind: 'thread', ref: threadId } as const;
  if (!sharing.business || !sharing.isShared(item)) return null;
  return (
    <div className="flex items-center gap-2 px-4 pb-3 md:px-0">
      <span className="text-muted-foreground flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs">
        <Users className="size-3.5" />
        {m['aiSharing.sharedWith']({ business: sharing.business })}
      </span>
      <Button
        variant="ghost"
        size="sm"
        className="h-6 px-2 text-xs"
        onClick={() => sharing.set(item, false)}
      >
        {m['aiSharing.unshare']()}
      </Button>
    </div>
  );
}

/** Whether the label menu has a share item: its business must exist. */
export const useCanShare = () => !!useOrgShares().business;

/** Label menu: every email with this label, now and later. */
export function LabelShareItem({ labelId }: { labelId: string }) {
  const sharing = useOrgShares();
  const item = { kind: 'label', ref: labelId } as const;
  if (!sharing.business) return null;
  return (
    <ContextMenuCheckboxItem
      checked={sharing.isShared(item)}
      onCheckedChange={(on) => sharing.set(item, on)}
      className="max-w-64 flex-col items-start gap-0.5 text-sm"
    >
      <span className="flex items-center gap-2">
        <Users className="size-3.5" />
        {m['aiSharing.shareLabel']()}
      </span>
      <span className="text-muted-foreground text-xs">{m['aiSharing.shareLabelHint']()}</span>
    </ContextMenuCheckboxItem>
  );
}

/** Next to a shared label's name in the sidebar. */
export function LabelSharedBadge({ labelId }: { labelId: string }) {
  const sharing = useOrgShares();
  if (!sharing.isShared({ kind: 'label', ref: labelId })) return null;
  return (
    <Users
      className="text-muted-foreground size-3.5 shrink-0"
      aria-label={m['aiSharing.sharedWithTeam']()}
    />
  );
}

/** AI settings: which other inboxes this one's assistant reads without asking, and shared facts. */
export function AiSharingSettings() {
  return (
    <>
      <OtherInboxes />
      <RememberedFacts />
    </>
  );
}

function OtherInboxes() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { data: active } = useActiveConnection();
  const { data: inboxes } = useQuery(trpc.ai.otherMailboxAccess.queryOptions());
  const { mutate: setAccess, isPending } = useMutation(
    trpc.ai.setOtherMailboxAccess.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries(trpc.ai.otherMailboxAccess.queryFilter()),
      onError: () => toast.error(m['aiSharing.failed']()),
    }),
  );
  if (!inboxes?.length) return null;
  return (
    <div className="space-y-3">
      <SectionHeader
        title={m['aiSharing.otherInboxes']()}
        description={m['aiSharing.otherInboxesBody']({ mailbox: active?.email ?? '' })}
      />
      <div className={cn(surface, rows)}>
        {inboxes.map((inbox) => (
          <div key={inbox.id} className="flex items-center gap-3 px-4 py-3">
            <IconTile>
              <Inbox />
            </IconTile>
            <div className="min-w-0 flex-1 space-y-0.5">
              <Label
                htmlFor={`reads-${inbox.id}`}
                className="cursor-pointer break-all text-sm font-medium"
              >
                {inbox.email}
              </Label>
              <p className="text-muted-foreground text-[13px]">
                {inbox.always ? m['aiSharing.always']() : m['aiSharing.asks']()}
              </p>
            </div>
            <Switch
              id={`reads-${inbox.id}`}
              disabled={isPending}
              checked={inbox.always}
              onCheckedChange={(always) => setAccess({ connectionId: inbox.id, always })}
            />
          </div>
        ))}
      </div>
      <p className="text-muted-foreground text-xs">{m['aiSharing.otherInboxesNote']()}</p>
    </div>
  );
}

function RememberedFacts() {
  const trpc = useTRPC();
  const sharing = useOrgShares();
  const { data: memory } = useQuery(trpc.ai.exportMemory.queryOptions());
  if (!sharing.business || !memory?.facts.length) return null;
  return (
    <div className="space-y-3">
      <SectionHeader
        title={m['aiSharing.remembers']()}
        description={m['aiSharing.remembersBody']({ business: sharing.business })}
      />
      <div className={cn(surface, rows)}>
        {memory.facts.map(({ key, fact }) => {
          const item = { kind: 'fact', ref: key } as const;
          const on = sharing.isShared(item);
          return (
            <div key={key} className="flex items-center gap-3 px-4 py-3">
              <IconTile>
                <Brain />
              </IconTile>
              <p className="min-w-0 flex-1 text-sm">{fact}</p>
              <Button variant="ghost" size="sm" onClick={() => sharing.set(item, !on)}>
                {on ? m['aiSharing.unshare']() : m['aiSharing.share']()}
              </Button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
