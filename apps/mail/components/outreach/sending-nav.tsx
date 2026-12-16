import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from '@/components/ui/sidebar';
import { useSidebar } from '@/components/context/sidebar-context';
import { useActiveConnection } from '@/hooks/use-connections';
import { UsageMeter } from '@/components/usage/usage-meter';
import { useTRPC } from '@/providers/query-provider';
import { CalendarClock, Clock } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { Link, useLocation } from 'react-router';
import { m } from '@/paraglide/messages';
import { cn } from '@/lib/utils';

/** The active mailbox's outreach sending capabilities; undefined for business mail. */
export const useSendingCapabilities = () => useActiveConnection().data?.capabilities?.sending;

/**
 * The sidebar's Sending folders and usage card, for mailboxes whose provider declares outreach
 * sending. Each folder shows only when its capability is declared.
 */
export function SendingNav() {
  const sending = useSendingCapabilities();
  const trpc = useTRPC();
  const { state } = useSidebar();
  const { pathname } = useLocation();
  const refetchInterval = 60_000;
  const { data: held } = useQuery(
    trpc.sending.held.queryOptions(undefined, { enabled: !!sending?.queue, refetchInterval }),
  );
  const { data: scheduled } = useQuery(
    trpc.sending.scheduled.queryOptions(undefined, {
      enabled: !!sending?.schedule,
      refetchInterval,
    }),
  );
  const { data: usage } = useQuery(
    trpc.mail.sendingStatus.queryOptions(undefined, { enabled: !!sending }),
  );
  if (!sending) return null;

  const folders = [
    sending.queue && {
      view: 'waiting',
      title: m['sending.waiting'](),
      icon: Clock,
      count: held?.length,
    },
    sending.schedule && {
      view: 'scheduled',
      title: m['sending.scheduled'](),
      icon: CalendarClock,
      count: scheduled?.length,
    },
  ].filter((folder) => !!folder);

  return (
    <SidebarMenu className="mt-2">
      <SidebarMenuItem>
        {state !== 'collapsed' && (
          <p className="text-muted-foreground mx-2 mb-2 text-[13px] dark:text-[#898989]">
            {m['sending.title']()}
          </p>
        )}
        <div className="space-y-1 pb-2">
          {folders.map((folder) => {
            const url = `/mail/sending/${folder.view}`;
            return (
              <SidebarMenuButton
                key={folder.view}
                asChild
                tooltip={state === 'collapsed' ? folder.title : undefined}
                className={cn(
                  'hover:bg-subtleWhite flex items-center dark:hover:bg-[#202020]',
                  pathname === url && 'bg-subtleWhite text-accent-foreground dark:bg-[#202020]',
                )}
              >
                <Link to={url}>
                  <folder.icon className="mr-2 h-4 w-4 shrink-0 text-[#8F8F8F]" />
                  <p className="relative bottom-px mt-0.5 min-w-0 flex-1 truncate text-[13px]">
                    {folder.title}
                  </p>
                  {!!folder.count && (
                    <span className="text-muted-foreground ml-auto text-xs">{folder.count}</span>
                  )}
                </Link>
              </SidebarMenuButton>
            );
          })}
        </div>
        {state !== 'collapsed' && usage?.active && (
          <div className="mx-1 mt-1 space-y-3 rounded-lg border p-3 text-[13px]">
            <SendingUsage usage={usage} />
            <Link
              to="/settings/sending"
              className="text-muted-foreground hover:text-foreground block text-xs"
            >
              {m['sending.settingsLink']()}
            </Link>
          </div>
        )}
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

/** This month's and today's sends against the plan's limits. */
export function SendingUsage({
  usage,
}: {
  usage: { sentThisMonth: number; monthlyLimit: number; sentToday: number; dailyLimit: number };
}) {
  const month = new Date().toLocaleDateString(undefined, { month: 'long' });
  return (
    <>
      <UsageMeter
        label={month}
        aria={m['sending.sentIn']({ month })}
        used={usage.sentThisMonth}
        limit={usage.monthlyLimit}
      />
      <UsageMeter
        label={m['sending.today']()}
        aria={m['sending.sentToday']()}
        used={usage.sentToday}
        limit={usage.dailyLimit}
      />
    </>
  );
}
