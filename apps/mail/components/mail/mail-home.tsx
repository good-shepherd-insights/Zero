import { useGettingStarted } from '@/components/getting-started/use-getting-started';
import { useMailboxSync } from '@/components/mail/mailbox-sync-status';
import { useSaveSettings, useSettings } from '@/hooks/use-settings';
import { Checklist } from '@/components/getting-started/checklist';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { UsageMeter } from '@/components/usage/usage-meter';
import type { UserSettings } from '@zero/server/schemas';
import { isMac } from '@/lib/hotkeys/use-hotkey-utils';
import { useTRPC } from '@/providers/query-provider';
import type { Outputs } from '@zero/server/trpc';
import { formatDateTime } from '@/lib/timezones';
import { useStats } from '@/hooks/use-stats';
import { Eye, EyeOff } from 'lucide-react';
import { m } from '@/paraglide/messages';
import { FOLDERS } from '@/lib/utils';

/** The reading pane when no email is open: what needs a reply today, or nothing at all. */
export function MailHome() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { data: settings } = useSettings();
  const { data: stats } = useStats();
  const { data: waiting } = useQuery(trpc.mail.waitingOnReply.queryOptions());
  const { data: sending } = useQuery(trpc.mail.sendingStatus.queryOptions());
  const { data: offer } = useQuery(trpc.products.list.queryOptions());
  const { mutate: save } = useSaveSettings();
  const sync = useMailboxSync();

  const quiet = settings?.settings.homeQuiet ?? false;
  const { state, left } = useGettingStarted();
  // After sign-up the home screen is the getting-started list, until it is done or hidden.
  const checklist = !!state?.done && !state.checklistHidden && left > 0;
  const waitingForFirst = sync?.state === 'first' && !checklist;
  const unread = stats?.find((s) => s.label?.toLowerCase() === FOLDERS.INBOX)?.count;

  const update = (patch: Partial<UserSettings>) => {
    queryClient.setQueryData(trpc.settings.get.queryKey(), (old) =>
      old ? { ...old, settings: { ...old.settings, ...patch } } : old,
    );
    save(patch);
  };

  const facts = [
    unread !== undefined && m['mailHome.unread']({ count: unread.toLocaleString() }),
    sending && !sending.active && !sending.pending && m['mailHome.sendingPaused'](),
  ].filter(Boolean);
  const now = new Date();
  // Sending counts in UTC months (lib/usage), so the meter names the UTC month.
  const month = formatDateTime(now, { month: 'long', timeZone: 'UTC' });
  const meters = sending?.active
    ? [
        {
          label: m['sending.today'](),
          aria: m['sending.sentToday'](),
          used: sending.sentToday,
          limit: sending.dailyLimit,
        },
        {
          label: month,
          aria: m['sending.sentIn']({ month }),
          used: sending.sentThisMonth,
          limit: sending.monthlyLimit,
        },
      ]
    : [];

  return (
    <div className="@container relative flex h-full flex-col text-sm">
      {waitingForFirst ? (
        <div className="m-auto flex w-[420px] max-w-full flex-col items-center px-4 text-center">
          <h2 className="text-[22px] font-medium leading-snug tracking-tight">
            {m['mailImport.homeTitle']()}
          </h2>
          <p className="text-muted-foreground mt-2.5 text-balance leading-relaxed">
            {m['mailImport.homeText']()}
          </p>
          <div className="text-muted-foreground mt-7">
            <NewEmailHint />
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => update({ homeQuiet: !quiet })}
          aria-label={quiet ? m['mailHome.showSummary']() : m['mailHome.quiet']()}
          aria-pressed={quiet}
          title={quiet ? m['mailHome.showSummary']() : m['mailHome.quiet']()}
          className="text-muted-foreground hover:text-foreground focus-visible:ring-ring absolute right-3.5 top-3.5 flex h-8 w-8 items-center justify-center rounded-lg focus-visible:outline-none focus-visible:ring-2"
        >
          {quiet ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
        </button>
      )}

      {checklist && (
        <div className="mx-auto flex w-full max-w-[600px] flex-col px-6 pt-16">
          <Checklist />
        </div>
      )}
      {!quiet && !checklist && !waitingForFirst && (
        <div className="m-auto flex w-[420px] max-w-full flex-col items-center px-4 text-center">
          <p className="text-muted-foreground">
            {formatDateTime(now, {
              weekday: 'long',
              month: 'long',
              day: 'numeric',
            })}
          </p>
          {waiting !== undefined && (
            <h2 className="mt-3.5 text-[22px] font-medium leading-snug tracking-tight">
              {waiting === 0
                ? m['mailHome.nothingWaiting']()
                : m['mailHome.waiting']({ count: waiting })}
            </h2>
          )}
          {facts.length > 0 && (
            <p className="text-muted-foreground mt-2.5">{facts.join('  ·  ')}</p>
          )}
          {meters.length > 0 && (
            <div className="mt-[26px] grid w-full grid-cols-2 gap-7 text-left">
              {meters.map((meter) => (
                <UsageMeter key={meter.label} {...meter} />
              ))}
            </div>
          )}
          <div className="text-muted-foreground mt-7 flex gap-[18px]">
            <NewEmailHint />
            <span className="flex items-center gap-2">
              <kbd className="bg-muted rounded-md px-1.5 py-0.5 text-xs">
                {isMac ? '⌘K' : 'Ctrl K'}
              </kbd>
              {m['mailHome.search']()}
            </span>
          </div>
        </div>
      )}
      {/* outside the quiet block: quieting hides the metrics, never the strip */}
      {offer && offer.products.length > 0 && <ProductStrip {...offer} />}
    </div>
  );
}

const NewEmailHint = () => (
  <span className="flex items-center gap-2">
    <kbd className="bg-muted rounded-md px-1.5 py-0.5 text-xs">C</kbd>
    {m['mailHome.newEmail']()}
  </span>
);

/**
 * The vendor's products, by name, along the foot of the reading pane. Always shown while the
 * server's product list has entries (marketing, not dismissible); the right padding keeps the row
 * clear of the fixed AI button in the corner.
 */
function ProductStrip({ vendor, products }: Outputs['products']['list']) {
  return (
    <div className="text-muted-foreground mt-auto flex h-11 shrink-0 items-center gap-5 whitespace-nowrap border-t pl-4 pr-20 text-xs">
      <div className="flex min-w-0 flex-1 items-center gap-5 overflow-hidden">
        <span className="min-w-0 shrink-[4] truncate">{vendor}</span>
        {products.map((product) => (
          <a
            key={product.name}
            href={product.url}
            target="_blank"
            rel="noreferrer"
            className="focus-visible:ring-ring group flex shrink-0 items-center gap-2 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset"
          >
            <span
              aria-hidden
              className="flex size-5 shrink-0 items-center justify-center rounded-sm"
              style={{ background: product.tile }}
            >
              <img src={product.logo} alt="" className="h-3 w-auto" />
            </span>
            <span className="text-foreground/70 group-hover:text-foreground shrink-0">
              {product.name}
            </span>
            <span className="sr-only"> {m['mailHome.opensInNewTab']()}</span>
          </a>
        ))}
      </div>
    </div>
  );
}
