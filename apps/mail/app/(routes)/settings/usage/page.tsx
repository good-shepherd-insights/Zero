import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { SettingsCard } from '@/components/settings/settings-card';
import { Initials, RoleTag } from '@/components/settings/people';
import { surface } from '@/components/settings/settings-ui';
import { UsageMeter } from '@/components/usage/usage-meter';
import type { inferRouterOutputs } from '@trpc/server';
import { useTRPC } from '@/providers/query-provider';
import type { AppRouter } from '@zero/server/trpc';
import { useQuery } from '@tanstack/react-query';
import { loadFailure } from '@/lib/load-failure';
import { formatDateTime } from '@/lib/timezones';
import { Button } from '@/components/ui/button';
import { planName } from '@/lib/catalog-text';
import { m } from '@/paraglide/messages';
import { isManager } from '@/lib/team';
import { cn } from '@/lib/utils';
import { useState } from 'react';

type Report = inferRouterOutputs<AppRouter>['team']['usage'];
type Row = {
  key: string;
  title: React.ReactNode;
  detail: string;
  avatar?: string;
  today: number;
  month: number;
};

/** Pool days are UTC calendar days, so dates are read and shown in UTC unless a local time is asked for. */
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d));
const shortDate = (date: Date) =>
  formatDateTime(date, { month: 'short', day: 'numeric', timeZone: 'UTC' });

const calendar = (day: string) => {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return {
    month: formatDateTime(utc(y, m - 1, 1), { month: 'long', timeZone: 'UTC' }),
    length: utc(y, m, 0).getUTCDate(),
    today: d,
    first: utc(y, m - 1, 1),
    last: utc(y, m, 0),
    dayResets: utc(y, m - 1, d + 1),
    monthResets: utc(y, m, 1),
  };
};

const domainOf = (email: string) => email.split('@')[1]?.toLowerCase() ?? email;

const byMailbox = (report: Report): Row[] =>
  report.senders.map((s) => ({
    key: s.mailboxId,
    title: s.email ? (
      <>
        <span className="truncate">{s.name || s.email}</span>
        {s.mine && <RoleTag>{m['pages.settings.usage.you']()}</RoleTag>}
      </>
    ) : (
      m['pages.settings.usage.removedMailbox']()
    ),
    detail: s.email ?? m['pages.settings.usage.removedMailboxDetail'](),
    avatar: s.email ? s.name || s.email : undefined,
    today: s.today,
    month: s.month,
  }));

const byDomain = (report: Report): Row[] => {
  const groups = new Map<string, { names: string[]; today: number; month: number }>();
  for (const s of report.senders) {
    const key = s.email ? domainOf(s.email) : m['pages.settings.usage.removedMailboxes']();
    const group = groups.get(key) ?? { names: [], today: 0, month: 0 };
    if (s.email) group.names.push((s.name || s.email).split(/\s+/)[0]);
    group.today += s.today;
    group.month += s.month;
    groups.set(key, group);
  }
  return [...groups]
    .sort(([, a], [, b]) => b.month - a.month)
    .map(([domain, g]) => ({
      key: domain,
      title: domain,
      detail: g.names.length
        ? m['pages.settings.usage.mailboxes']({
            count: g.names.length,
            names: g.names.join(', '),
          })
        : m['pages.settings.usage.removedMailboxesDetail'](),
      today: g.today,
      month: g.month,
    }));
};

export default function UsagePage() {
  const trpc = useTRPC();
  const teamQuery = useQuery(trpc.team.get.queryOptions());
  const team = teamQuery.data;
  const isAdmin = isManager(team?.myRole);
  const usage = useQuery({
    ...trpc.team.usage.queryOptions({ organizationId: team?.id ?? '' }),
    enabled: !!team && isAdmin,
  });
  const report = usage.data;
  const failed = loadFailure([teamQuery, usage]);

  if (failed)
    return (
      <SettingsCard
        title={m['pages.settings.usage.title']()}
        description={m['pages.settings.usage.loadError']()}
        action={
          <Button variant="outline" size="sm" onClick={() => void failed.refetch()}>
            {m['pages.settings.usage.retry']()}
          </Button>
        }
      >
        {null}
      </SettingsCard>
    );
  if (team === undefined) return null;
  if (!team || !isAdmin)
    return (
      <SettingsCard
        title={m['pages.settings.usage.title']()}
        description={
          team ? m['pages.settings.usage.notAdmin']() : m['pages.settings.usage.noBusiness']()
        }
      >
        {null}
      </SettingsCard>
    );
  if (!report) return null;

  const cal = calendar(report.day);
  const sentToday = report.days.find((d) => d.day === report.day)?.sent ?? 0;
  const sentThisMonth = report.days.reduce((sum, d) => sum + d.sent, 0);
  const { id, daily, monthly } = report.plan;
  const reached = sentToday >= daily ? 'day' : sentThisMonth >= monthly ? 'month' : null;

  return (
    <SettingsCard
      title={m['pages.settings.usage.title']()}
      description={m['pages.settings.usage.description']({
        business: team.name,
        domains: new Intl.ListFormat(undefined).format(report.domains),
      })}
    >
      {reached && (
        <div
          role="status"
          className="border-warning-border bg-raised flex items-center gap-3 rounded-xl border px-4 py-3 text-[13px]"
        >
          <span aria-hidden="true" className="bg-warning size-2 shrink-0 rounded-full" />
          <div>
            <p className="font-medium">
              {reached === 'day'
                ? m['pages.settings.usage.reachedDay']({ business: team.name, limit: daily })
                : m['pages.settings.usage.reachedMonth']({ business: team.name, limit: monthly })}
            </p>
            <p className="text-warning mt-0.5">
              {reached === 'day'
                ? m['pages.settings.usage.blockedDay']({
                    time: formatDateTime(cal.dayResets, {
                      hour: 'numeric',
                      minute: '2-digit',
                      timeZoneName: 'short',
                    }),
                  })
                : m['pages.settings.usage.blockedMonth']({ date: shortDate(cal.monthResets) })}
            </p>
          </div>
        </div>
      )}

      <div className={cn(surface, 'flex flex-col gap-4 p-4 text-[13px]')}>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <span className="flex flex-wrap items-center gap-x-2">
            <span className="font-medium">
              {m['pages.settings.usage.plan']({ name: planName(id) })}
            </span>
            <span className="text-muted-foreground">
              {m['pages.settings.usage.planLimits']({
                daily: daily.toLocaleString(),
                monthly: monthly.toLocaleString(),
              })}
            </span>
          </span>
          <span className="text-muted-foreground">
            {m['pages.settings.usage.monthResets']({ date: shortDate(cal.monthResets) })}
          </span>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-7">
          <UsageMeter
            label={m['pages.settings.usage.today']()}
            aria={m['pages.settings.usage.sentToday']()}
            used={sentToday}
            limit={daily}
          />
          <UsageMeter
            label={cal.month}
            aria={m['pages.settings.usage.sentIn']({ month: cal.month })}
            used={sentThisMonth}
            limit={monthly}
          />
        </div>
        <DailyChart report={report} cal={cal} limitReached={reached === 'day'} />
      </div>

      <Tabs defaultValue="mailbox" className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <span className="text-muted-foreground pl-0.5 text-[13px]">
            {m['pages.settings.usage.whoSentWhat']()}
          </span>
          <TabsList
            aria-label={m['pages.settings.usage.breakDownBy']()}
            className="dark:border-hairline h-8 rounded-lg border bg-transparent p-0.5"
          >
            {(['mailbox', 'domain'] as const).map((value) => (
              <TabsTrigger
                key={value}
                value={value}
                className="data-[state=active]:bg-muted dark:data-[state=active]:bg-raised h-[26px] rounded-md px-2.5 text-xs font-normal data-[state=active]:shadow-none"
              >
                {value === 'mailbox'
                  ? m['pages.settings.usage.mailbox']()
                  : m['pages.settings.usage.domain']()}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <TabsContent value="mailbox" className="mt-0">
          <SenderTable
            heading={m['pages.settings.usage.mailbox']()}
            label={m['pages.settings.usage.byMailbox']()}
            rows={byMailbox(report)}
            business={team.name}
            month={cal.month}
            sentToday={sentToday}
            sentThisMonth={sentThisMonth}
          />
        </TabsContent>
        <TabsContent value="domain" className="mt-0">
          <SenderTable
            heading={m['pages.settings.usage.domain']()}
            label={m['pages.settings.usage.byDomain']()}
            rows={byDomain(report)}
            business={team.name}
            month={cal.month}
            sentToday={sentToday}
            sentThisMonth={sentThisMonth}
          />
        </TabsContent>
      </Tabs>

      <p className="text-muted-foreground text-[13px]">{m['pages.settings.usage.footnote']()}</p>
    </SettingsCard>
  );
}

function DailyChart({
  report,
  cal,
  limitReached,
}: {
  report: Report;
  cal: ReturnType<typeof calendar>;
  limitReached: boolean;
}) {
  const [hovered, setHovered] = useState<number | null>(null);
  const sent = new Map(report.days.map((d) => [Number(d.day.slice(8)), d.sent]));
  const { daily } = report.plan;
  const top = Math.max(daily, ...sent.values());
  const busiest = [...sent].sort(([, a], [, b]) => b - a)[0];
  const date = (day: number) =>
    shortDate(utc(cal.first.getUTCFullYear(), cal.first.getUTCMonth(), day));
  const tip = (day: number) =>
    day > cal.today
      ? m['pages.settings.usage.dayToCome']({ date: date(day) })
      : m['pages.settings.usage.daySent']({ date: date(day), sent: sent.get(day) ?? 0 });

  return (
    <figure
      role="img"
      aria-label={`${m['pages.settings.usage.chart']({ month: cal.month })} ${
        busiest
          ? m['pages.settings.usage.chartBusiest']({
              date: date(busiest[0]),
              sent: busiest[1],
              limit: daily,
            })
          : m['pages.settings.usage.chartEmpty']()
      }`}
      className="relative m-0 pt-1.5"
      onMouseLeave={() => setHovered(null)}
    >
      <span
        aria-hidden="true"
        className="text-muted-foreground absolute -top-2.5 right-0 text-[11px]"
      >
        {hovered ? tip(hovered) : m['pages.settings.usage.dailyLimit']({ limit: daily })}
      </span>
      <div className="relative flex h-20 items-end gap-[2px] sm:gap-1">
        <div
          aria-hidden="true"
          className="border-hairline absolute inset-x-0 border-t border-dashed"
          style={{ bottom: `${(daily / top) * 100}%` }}
        />
        {Array.from({ length: cal.length }, (_, i) => {
          const day = i + 1;
          const n = sent.get(day) ?? 0;
          const isToday = day === cal.today;
          return (
            <div
              key={day}
              onMouseEnter={() => setHovered(day)}
              className="flex h-full flex-1 items-end"
            >
              <div
                className={cn(
                  'w-full rounded-t-[2px]',
                  day > cal.today
                    ? 'bg-raised'
                    : isToday
                      ? limitReached
                        ? 'bg-warning'
                        : 'bg-primary'
                      : 'bg-strong',
                  hovered === day && 'opacity-80',
                )}
                style={{ height: `${Math.max(2.5, (n / top) * 100)}%` }}
              />
            </div>
          );
        })}
      </div>
      <figcaption
        aria-hidden="true"
        className="text-muted-foreground relative mt-1.5 flex justify-between text-[11px]"
      >
        <span>{shortDate(cal.first)}</span>
        {/* Under today's bar; left out near the ends, where it would run into a date. */}
        {cal.today / cal.length > 0.18 && cal.today / cal.length < 0.82 && (
          <span
            className="absolute -translate-x-1/2"
            style={{ left: `${((cal.today - 0.5) / cal.length) * 100}%` }}
          >
            {m['pages.settings.usage.today']()}
          </span>
        )}
        <span>{shortDate(cal.last)}</span>
      </figcaption>
    </figure>
  );
}

function SenderTable({
  heading,
  label,
  rows,
  business,
  month,
  sentToday,
  sentThisMonth,
}: {
  heading: string;
  label: string;
  rows: Row[];
  business: string;
  month: string;
  sentToday: number;
  sentThisMonth: number;
}) {
  const most = Math.max(1, ...rows.map((r) => r.month));
  const num = 'px-4 py-2.5 text-right tabular-nums';
  return (
    <div className={cn(surface, 'overflow-x-auto')}>
      <table className="w-full min-w-[480px] table-fixed text-[13px]" aria-label={label}>
        <thead className="text-muted-foreground text-xs">
          <tr className="dark:border-hairline border-b">
            <th scope="col" className="w-[52%] px-4 py-2 text-left font-normal">
              {heading}
            </th>
            <th scope="col" className="w-20 px-4 py-2 text-right font-normal">
              {m['pages.settings.usage.today']()}
            </th>
            <th scope="col" className="w-24 px-4 py-2 text-right font-normal">
              {month}
            </th>
            <th scope="col" className="w-[22%] px-4 py-2">
              <span className="sr-only">{m['pages.settings.usage.shareOf']({ month })}</span>
            </th>
          </tr>
        </thead>
        <tbody className="dark:divide-hairline divide-y">
          {rows.length === 0 && (
            <tr>
              <td colSpan={4} className="text-muted-foreground px-4 py-6 text-center">
                {m['pages.settings.usage.nothingSent']()}
              </td>
            </tr>
          )}
          {rows.map((row) => (
            <tr key={row.key}>
              <th scope="row" className="px-4 py-2.5 text-left font-normal">
                <div className="flex min-w-0 items-center gap-2.5">
                  {row.avatar && <Initials name={row.avatar} />}
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 truncate">{row.title}</div>
                    <div className="text-muted-foreground mt-0.5 truncate text-xs">
                      {row.detail}
                    </div>
                  </div>
                </div>
              </th>
              <td className={cn(num, row.today === 0 && 'text-muted-foreground')}>{row.today}</td>
              <td className={num}>{row.month}</td>
              <td className="px-4 py-2.5">
                <div aria-hidden="true" className="bg-muted dark:bg-raised h-1 rounded-sm">
                  <div
                    className="bg-foreground dark:bg-muted-foreground h-1 rounded-sm"
                    style={{ width: `${(row.month / most) * 100}%` }}
                  />
                </div>
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="dark:border-hairline border-t">
            <th scope="row" className="px-4 py-2.5 text-left font-medium">
              {m['pages.settings.usage.allOf']({ business })}
            </th>
            <td className={num}>{sentToday}</td>
            <td className={num}>{sentThisMonth}</td>
            <td />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}
