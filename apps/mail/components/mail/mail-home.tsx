import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { UserSettings } from '@zero/server/schemas';
import { productVendor, products, type Product } from '@/lib/products';
import { isMac } from '@/lib/hotkeys/use-hotkey-utils';
import { useTRPC } from '@/providers/query-provider';
import { useSettings } from '@/hooks/use-settings';
import { Button } from '@/components/ui/button';
import { Eye, EyeOff, X } from 'lucide-react';
import { UsageMeter } from '@/components/usage/usage-meter';
import { useStats } from '@/hooks/use-stats';
import { FOLDERS } from '@/lib/utils';
import { useLayoutEffect, useRef, useState } from 'react';

/** The reading pane when no email is open: what needs a reply today, or nothing at all. */
export function MailHome() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { data: settings } = useSettings();
  const { data: stats } = useStats();
  const { data: waiting } = useQuery(trpc.mail.waitingOnReply.queryOptions());
  const { data: sending } = useQuery(trpc.mail.sendingStatus.queryOptions());
  const { mutate: save } = useMutation(trpc.settings.save.mutationOptions());

  const quiet = settings?.settings.homeQuiet ?? false;
  const hideProducts = settings?.settings.hideProducts ?? false;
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

          {!hideProducts && <ProductStrip products={products} onHide={() => update({ hideProducts: true })} />}
        </>
      )}
    </div>
  );
}

/** Whether a row's content fits without overflowing. The width it needs is measured while
 * `fits` is true (everything shown), so callers can drop optional parts when it is false;
 * a new `content` shows everything again to re-measure. */
function useFits<T extends HTMLElement>(content: unknown) {
  const ref = useRef<T>(null);
  const needed = useRef(0);
  const [fits, setFits] = useState(true);
  useLayoutEffect(() => setFits(true), [content]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => {
      if (fits) needed.current = el.scrollWidth;
      setFits(el.clientWidth >= needed.current);
    };
    check(); // before first paint, so an overflowing row is never drawn
    const observer = new ResizeObserver(check);
    observer.observe(el);
    return () => observer.disconnect();
  }, [fits]);
  return [ref, fits] as const;
}

/** The vendor's products along the foot of the reading pane. Pitches show only while the whole row
 * fits, whatever the products are; otherwise names only (pitches stay for screen readers).
 * The right padding keeps the Hide button clear of the fixed AI button in the corner. */
function ProductStrip({ products, onHide }: { products: Product[]; onHide: () => void }) {
  const [rowRef, fits] = useFits<HTMLDivElement>(products);
  return (
    <div className="text-muted-foreground flex h-11 shrink-0 items-center gap-5 whitespace-nowrap border-t pl-4 pr-20 text-xs">
      <div ref={rowRef} className="flex min-w-0 flex-1 items-center gap-5 overflow-hidden">
        <span className={fits ? 'shrink-0' : 'min-w-0 truncate'}>{productVendor.name}</span>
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
      <Button
        type="button"
        variant="ghost"
        onClick={onHide}
        aria-label={`Hide ${productVendor.name} products`}
        title="Hide"
        className="text-muted-foreground size-7 shrink-0 rounded-md p-0 [&_svg]:size-3.5"
      >
        <X />
      </Button>
    </div>
  );
}
