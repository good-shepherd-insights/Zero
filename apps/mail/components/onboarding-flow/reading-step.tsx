import { useMutation, useQuery } from '@tanstack/react-query';
import { LoadFailed } from '@/components/ui/load-failed';
import { signupButton, rowList } from '@/lib/row-styles';
import { useTRPC } from '@/providers/query-provider';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Check, Globe } from 'lucide-react';
import { m } from '@/paraglide/messages';
import type { StepProps } from './flow';
import { Shell } from './shell';

/** A read's answer, or that it failed; undefined while it runs. */
type Outcome<F extends (...args: never[]) => Promise<unknown>> = {
  data?: Awaited<ReturnType<F>>;
  failed?: true;
};

/** Reads the website while the user watches: each row ticks when its part is really done. */
export function ReadingStep({ state, nav, next }: StepProps) {
  const trpc = useTRPC();
  const website = state.domain!;
  const { mutateAsync: readLook } = useMutation(trpc.onboarding.look.mutationOptions());
  const { mutateAsync: readFacts } = useMutation(trpc.onboarding.learn.mutationOptions());
  const mailCheck = useQuery(trpc.onboarding.mailCheck.queryOptions({ domain: website }));
  const mail = mailCheck.data;
  const [look, setLook] = useState<Outcome<typeof readLook>>();
  const [learn, setLearn] = useState<Outcome<typeof readFacts>>();
  const [pending, setPending] = useState(false);
  // Once per visit: each read starts a paid browser. Kept in state, not the mutation, so a
  // remount (React's strict mode) still sees the answer.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const settle = <T,>(read: Promise<T>, set: (outcome: { data?: T; failed?: true }) => void) =>
      read.then(
        (data) => set({ data }),
        () => set({ failed: true }),
      );
    void settle(readLook({ website }), setLook);
    void settle(readFacts({ website }), setLearn);
  }, [website]);

  const home = look?.data;
  const read = learn?.data;
  const fact = (field: string) => read?.facts.find((found) => found.field === field)?.value;
  const failed = !!(look?.failed || learn?.failed);
  // A row's mark: ticked, still reading, or 'failed' (its error and Try again stand in for both).
  const rows: [string, React.ReactNode, boolean | 'failed'][] = [
    [m['signup.reading.home'](), null, !!home],
    [
      m['signup.reading.business'](),
      fact('name') ?? (!!read && m['signup.reading.notFound']()),
      !!read,
    ],
    [
      m['signup.reading.reach'](),
      fact('phone') ?? (!!read && m['signup.reading.notFound']()),
      !!read,
    ],
    [
      m['signup.reading.look'](),
      home && (
        <span key="look" className="flex items-center gap-2">
          {home.logo && <img src={home.logo} alt="" className="h-[18px] max-w-16 object-contain" />}
          <span className="flex gap-[3px]">
            {home.colours.map((colour) => (
              <span key={colour} className="h-1.5 w-3 rounded-sm" style={{ background: colour }} />
            ))}
          </span>
        </span>
      ),
      !!home,
    ],
    [
      m['signup.reading.mail'](),
      mailCheck.isLoadingError ? (
        <LoadFailed key="mail" error={mailCheck.error} onRetry={mailCheck.refetch} />
      ) : (
        mail &&
        (mail.provider
          ? m['signup.reading.hasMail']({ host: mail.provider })
          : m['signup.reading.noMail']())
      ),
      mailCheck.isLoadingError ? 'failed' : !!mail,
    ],
  ];

  return (
    <Shell {...nav} width={640} title={m['signup.reading.title']()} description={website}>
      <div className="overflow-hidden rounded-xl border">
        <div className="text-muted-foreground flex items-center gap-2 border-b px-3 py-2 text-xs">
          <Globe className="size-3.5" />
          {website}
        </div>
        <div className="bg-foreground/5 h-[200px]">
          {home && (
            <img
              src={`data:image/jpeg;base64,${home.picture}`}
              alt={website}
              className="size-full object-cover object-top"
            />
          )}
        </div>
      </div>
      {failed ? (
        <p role="alert" className="text-warning text-sm">
          {m['signup.reading.failed']({ website })}
        </p>
      ) : (
        <div className={rowList} role="status">
          {rows.map(([label, value, done]) => (
            <div key={label} className="flex items-center gap-3 px-4 py-3">
              {done === 'failed' ? null : done ? (
                <span
                  aria-hidden="true"
                  className="bg-highlight text-highlight-foreground flex size-[18px] items-center justify-center rounded-full"
                >
                  <Check className="size-3" />
                </span>
              ) : (
                <span
                  aria-hidden="true"
                  className="border-hairline/20 border-t-hairline size-[18px] animate-spin rounded-full border-[1.5px]"
                />
              )}
              <span className="flex-1 whitespace-nowrap text-sm font-medium leading-snug">
                {label}
              </span>
              <span className="text-muted-foreground text-right text-[13px] leading-snug">
                {value}
              </span>
            </div>
          ))}
        </div>
      )}
      <Button
        type="button"
        className={signupButton}
        disabled={pending || (!failed && !(home && read))}
        onClick={() => {
          setPending(true);
          const found = home &&
            read && {
              facts: read.facts.map(({ field, value, from }) => ({ field, value, from })),
              described: read.described.map(({ part, text, quote, from }) => ({
                part,
                text,
                quote,
                from,
              })),
              colours: home.colours,
              logo: home.logo,
            };
          void next(found ? { found, unread: false } : { unread: true }).finally(() =>
            setPending(false),
          );
        }}
      >
        {failed ? m['signup.reading.tellInstead']() : m['signup.reading.see']()}
      </Button>
    </Shell>
  );
}
