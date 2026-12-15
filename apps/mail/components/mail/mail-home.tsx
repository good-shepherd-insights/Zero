import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { UserSettings } from '@zero/server/schemas';
import { productVendor, products } from '@/lib/products';
import { isMac } from '@/lib/hotkeys/use-hotkey-utils';
import { useTRPC } from '@/providers/query-provider';
import { useSettings } from '@/hooks/use-settings';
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
    <div className="relative flex h-full flex-col text-sm">
      <button
        type="button"
        onClick={() => update({ homeQuiet: !quiet })}
        aria-label={quiet ? 'Show the summary' : 'Quiet this screen'}
        aria-pressed={quiet}
        title={quiet ? 'Show the summary' : 'Quiet this screen'}
        className="text-muted-foreground hover:text-foreground absolute right-3.5 top-3.5 flex h-8 w-8 items-center justify-center rounded-lg"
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
                  <div key={meter.label}>
                    <div className="flex justify-between gap-2">
                      <span className="text-muted-foreground">{meter.label}</span>
                      <span>
                        {meter.used} <span className="text-muted-foreground">/ {meter.limit}</span>
                      </span>
                    </div>
                    <div
                      role="meter"
                      aria-label={`${meter.aria}: ${meter.used} of ${meter.limit}`}
                      aria-valuemin={0}
                      aria-valuemax={meter.limit}
                      aria-valuenow={meter.used}
                      className="bg-muted mt-2 h-1 rounded-sm dark:bg-[#262626]"
                    >
                      <div
                        className="h-1 rounded-sm bg-[#006FFE]"
                        style={{ width: `${Math.min(100, (meter.used / meter.limit) * 100)}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
            <div className="text-muted-foreground mt-7 flex gap-[18px]">
              <span className="flex items-center gap-2">
                <kbd className="bg-muted rounded-md px-1.5 py-0.5 text-xs dark:bg-[#262626] dark:text-[#929292]">
                  C
                </kbd>
                New email
              </span>
              <span className="flex items-center gap-2">
                <kbd className="bg-muted rounded-md px-1.5 py-0.5 text-xs dark:bg-[#262626] dark:text-[#929292]">
                  {isMac ? '⌘K' : 'Ctrl K'}
                </kbd>
                Search
              </span>
            </div>
          </div>

          {!hideProducts && (
            <div className="text-muted-foreground flex items-center gap-2.5 pb-3.5 pl-4 pr-20 text-xs">
              <a
                href={productVendor.url}
                target="_blank"
                rel="noreferrer"
                className="flex h-5 shrink-0 items-center rounded-full bg-white px-1.5"
              >
                <img src={productVendor.logo} alt={productVendor.name} className="h-3" />
              </a>
              {products.map((product, i) => (
                <span key={product.name} className="flex items-center gap-2.5">
                  {i > 0 && <span aria-hidden>·</span>}
                  <a
                    href={product.url}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center gap-1.5 hover:underline"
                  >
                    <span
                      aria-hidden
                      className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[5px]"
                      style={{ background: product.tile }}
                    >
                      <img src={product.logo} alt="" className="h-[13px] w-4" />
                    </span>
                    <span>
                      <span className="text-foreground/70">{product.name}</span> {product.pitch}
                    </span>
                  </a>
                </span>
              ))}
              <span className="flex-1" />
              <button
                type="button"
                onClick={() => update({ hideProducts: true })}
                aria-label="Hide Maryland Insights products"
                className="hover:text-foreground h-6 px-1.5"
              >
                Hide
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
