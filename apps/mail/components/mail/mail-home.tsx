import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UsageMeter } from '@/components/usage/usage-meter';
import { useLayoutEffect, useRef, useState } from 'react';
import type { UserSettings } from '@zero/server/schemas';
import { isMac } from '@/lib/hotkeys/use-hotkey-utils';
import { useTRPC } from '@/providers/query-provider';
import { fitStep, type RowFit } from '@/lib/row-fit';
import { useSettings } from '@/hooks/use-settings';
import type { Outputs } from '@zero/server/trpc';
import { useStats } from '@/hooks/use-stats';
import { Eye, EyeOff } from 'lucide-react';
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
  const { mutate: save } = useMutation(trpc.settings.save.mutationOptions());

  const quiet = settings?.settings.homeQuiet ?? false;
  const unread = stats?.find((s) => s.label?.toLowerCase() === FOLDERS.INBOX)?.count;

  const update = (patch: Partial<UserSettings>) => {
    queryClient.setQueryData(trpc.settings.get.queryKey(), (old) =>
      old ? { ...old, settings: { ...old.settings, ...patch } } : old,
    );
    save(patch);
  };

  const facts = [
    unread !== undefined && `${unread} unread`,
    sending && !sending.active && 'Sending paused',
  ].filter(Boolean);
  const now = new Date();
  const meters = sending?.active
    ? [
        { label: 'Today', aria: 'Sent today', used: sending.sentToday, limit: sending.dailyLimit },
        {
          label: now.toLocaleDateString(undefined, { month: 'long' }),
          aria: `Sent in ${now.toLocaleDateString(undefined, { month: 'long' })}`,
          used: sending.sentThisMonth,
          limit: sending.monthlyLimit,
        },
      ]
    : [];

  return (
    <div className="@container relative flex h-full flex-col text-sm">
      <button
        type="button"
        onClick={() => update({ homeQuiet: !quiet })}
        aria-label={quiet ? 'Show the summary' : 'Quiet this screen'}
        aria-pressed={quiet}
        title={quiet ? 'Show the summary' : 'Quiet this screen'}
        className="text-muted-foreground hover:text-foreground focus-visible:ring-ring absolute right-3.5 top-3.5 flex h-8 w-8 items-center justify-center rounded-lg focus-visible:outline-none focus-visible:ring-2"
      >
        {quiet ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
      </button>

      {!quiet && (
        <>
          <div className="m-auto flex w-[420px] max-w-full flex-col items-center px-4 text-center">
            <p className="text-muted-foreground">
              {now.toLocaleDateString(undefined, {
                weekday: 'long',
                month: 'long',
                day: 'numeric',
              })}
            </p>
            {waiting !== undefined && (
              <h2 className="mt-3.5 text-[22px] font-medium leading-snug tracking-tight">
                {waiting === 0
                  ? 'Nothing is waiting on your reply'
                  : `${waiting} ${waiting === 1 ? 'email is' : 'emails are'} waiting on your reply`}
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
              <span className="flex items-center gap-2">
                <kbd className="bg-muted rounded-md px-1.5 py-0.5 text-xs">C</kbd>
                New email
              </span>
              <span className="flex items-center gap-2">
                <kbd className="bg-muted rounded-md px-1.5 py-0.5 text-xs">
                  {isMac ? '⌘K' : 'Ctrl K'}
                </kbd>
                Search
              </span>
            </div>
          </div>
        </>
      )}
      {/* outside the quiet block: quieting hides the metrics, never the strip */}
      {offer && offer.products.length > 0 && <ProductStrip {...offer} />}
    </div>
  );
}

/** Whether a row's content fits without overflowing; `key` names the content (see fitStep).
 * Measured before paint and on every resize, so an overflowing row is never drawn. */
function useFits<T extends HTMLElement>(key: string) {
  const ref = useRef<T>(null);
  const [fit, setFit] = useState<RowFit>({ key, fits: true, needed: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => setFit((prev) => fitStep(prev, key, el.clientWidth, el.scrollWidth));
    check();
    const observer = new ResizeObserver(check);
    observer.observe(el);
    return () => observer.disconnect();
  }, [key, fit.fits]);
  return [ref, fit.fits] as const;
}

/** The vendor's products along the foot of the reading pane. Pitches show only while the whole row
 * fits, whatever the products are; otherwise names only (pitches stay for screen readers).
 * Always shown while the server's product list has entries (marketing, not dismissible); the right
 * padding keeps the row clear of the fixed AI button in the corner. */
function ProductStrip({ vendor, products }: Outputs['products']['list']) {
  const [rowRef, fits] = useFits<HTMLDivElement>(
    products.map((product) => `${product.name}\u0000${product.pitch}`).join('\u0000'),
  );
  return (
    <div className="text-muted-foreground mt-auto flex h-11 shrink-0 items-center gap-5 whitespace-nowrap border-t pl-4 pr-20 text-xs">
      <div ref={rowRef} className="flex min-w-0 flex-1 items-center gap-5 overflow-hidden">
        <span className={fits ? 'shrink-0' : 'min-w-0 truncate'}>{vendor}</span>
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
            <span className={fits ? undefined : 'sr-only'}>{product.pitch}</span>
            <span className="sr-only"> (opens in new tab)</span>
          </a>
        ))}
      </div>
    </div>
  );
}
