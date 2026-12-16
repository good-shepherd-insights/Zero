import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { SettingsCard } from '@/components/settings/settings-card';
import { Initials, RoleTag } from '@/components/settings/people';
import { surface } from '@/components/settings/settings-ui';
import { UsageMeter } from '@/components/usage/usage-meter';
import type { inferRouterOutputs } from '@trpc/server';
import { useTRPC } from '@/providers/query-provider';
import type { AppRouter } from '@zero/server/trpc';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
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
  date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });

const calendar = (day: string) => {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return {
    month: utc(y, m - 1, 1).toLocaleDateString(undefined, { month: 'long', timeZone: 'UTC' }),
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
        {s.name || s.email}
        {s.mine && <RoleTag>You</RoleTag>}
      </>
    ) : (
      'Removed mailbox'
    ),
    detail: s.email ?? 'Its sends still count',
    avatar: s.email ? s.name || s.email : undefined,
    today: s.today,
    month: s.month,
  }));

const byDomain = (report: Report): Row[] => {
  const groups = new Map<string, { names: string[]; today: number; month: number }>();
  for (const s of report.senders) {
    const key = s.email ? domainOf(s.email) : 'Removed mailboxes';
    const group = groups.get(key) ?? { names: [], today: 0, month: 0 };
    if (s.email) group.names.push((s.name || s.email).split(/\s+/)[0]!);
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
        ? `${g.names.length} ${g.names.length === 1 ? 'mailbox' : 'mailboxes'}: ${g.names.join(', ')}`
        : 'Their sends still count',
      today: g.today,
      month: g.month,
    }));
};

export default function UsagePage() {
  const trpc = useTRPC();
  const { data: team } = useQuery(trpc.team.get.queryOptions());
  const isAdmin = team?.myRole === 'owner' || team?.myRole === 'admin';
  const {
    data: report,
    isError,
    refetch,
  } = useQuery({
    ...trpc.team.usage.queryOptions({ organizationId: team?.id ?? '' }),
    enabled: !!team && isAdmin,
  });

  if (team === undefined) return null;
  if (!team || !isAdmin)
    return (
      <SettingsCard
        title="Usage"
        description={
          team
            ? 'Only owners and admins see the team’s sending. Your own limits are on Home.'
            : 'Usage is for businesses on your own domain. Your own limits are on Home.'
        }
      >
        {null}
      </SettingsCard>
    );
  if (isError)
    return (
      <SettingsCard
        title="Usage"
        description="Usage couldn’t load."
        action={
          <Button variant="outline" size="sm" onClick={() => void refetch()}>
            Try again
          </Button>
        }
      >
        {null}
      </SettingsCard>
    );
  if (!report) return null;

  const cal = calendar(report.day);
  const sentToday = report.days.find((d) => d.day === report.day)?.sent ?? 0;
  const sentThisMonth = report.days.reduce((sum, d) => sum + d.sent, 0);
  const { name, daily, monthly } = report.plan;
  const reached = sentToday >= daily ? 'day' : sentThisMonth >= monthly ? 'month' : null;

  return (
    <SettingsCard
      title="Usage"
      description={`Sending at ${team.name}, shared by everyone on ${new Intl.ListFormat(undefined).format(report.domains)}.`}
    >
      {reached && (
        <div
          role="status"
          className="flex items-center gap-3 rounded-xl border border-[#F3DFB5] bg-[#FDF6E7] px-4 py-3 text-[13px] dark:border-[#3A2F17] dark:bg-[#221C10]"
        >
          <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-[#D9A441]" />
          <div>
            <p className="font-medium">
              {team.name} reached {reached === 'day' ? 'today’s' : 'this month’s'} limit of{' '}
              {reached === 'day' ? daily : monthly}
            </p>
            <p className="mt-0.5 text-[#8A6A2B] dark:text-[#A8956B]">
              No one on the team can send until{' '}
              {reached === 'day'
                ? `${cal.dayResets.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })}, when the day resets.`
                : `${shortDate(cal.monthResets)}, when the month resets.`}
            </p>
          </div>
        </div>
      )}

      <div className={cn(surface, 'flex flex-col gap-4 p-4 text-[13px]')}>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <span className="flex flex-wrap items-center gap-x-2">
            <span className="font-medium">{name} plan</span>
            <span className="text-muted-foreground">
              {daily.toLocaleString()} emails a day, {monthly.toLocaleString()} a month
            </span>
          </span>
          <span className="text-muted-foreground">Month resets {shortDate(cal.monthResets)}</span>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-7">
          <UsageMeter label="Today" aria="Sent today" used={sentToday} limit={daily} />
          <UsageMeter
            label={cal.month}
            aria={`Sent in ${cal.month}`}
            used={sentThisMonth}
            limit={monthly}
          />
        </div>
        <DailyChart report={report} cal={cal} limitReached={reached === 'day'} />
      </div>

      <Tabs defaultValue="mailbox" className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <span className="text-muted-foreground pl-0.5 text-[13px]">Who sent what</span>
          <TabsList
            aria-label="Break down by"
            className="h-8 rounded-lg border bg-transparent p-0.5 dark:border-[#252525]"
          >
            {(['mailbox', 'domain'] as const).map((value) => (
              <TabsTrigger
                key={value}
                value={value}
                className="data-[state=active]:bg-muted h-[26px] rounded-md px-2.5 text-xs font-normal capitalize data-[state=active]:shadow-none dark:data-[state=active]:bg-[#262626]"
              >
                {value}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <TabsContent value="mailbox" className="mt-0">
          <SenderTable
            heading="Mailbox"
            rows={byMailbox(report)}
            business={team.name}
            month={cal.month}
            sentToday={sentToday}
            sentThisMonth={sentThisMonth}
          />
        </TabsContent>
        <TabsContent value="domain" className="mt-0">
          <SenderTable
            heading="Domain"
            rows={byDomain(report)}
            business={team.name}
            month={cal.month}
            sentToday={sentToday}
            sentThisMonth={sentThisMonth}
          />
        </TabsContent>
      </Tabs>

      <p className="text-muted-foreground text-[13px]">
        Only admins see this page. Everyone shares one daily and one monthly limit, so one busy
        mailbox can use up the day for the whole team.
      </p>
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
    `${date(day)}: ${day > cal.today ? 'to come' : `${sent.get(day) ?? 0} sent`}`;

  return (
    <figure
      role="img"
      aria-label={`Emails sent each day in ${cal.month}.${
        busiest ? ` Busiest day: ${date(busiest[0])}, ${busiest[1]} of ${daily}.` : ' None yet.'
      }`}
      className="relative m-0 pt-1.5"
      onMouseLeave={() => setHovered(null)}
    >
      <span
        aria-hidden="true"
        className="text-muted-foreground absolute -top-2.5 right-0 text-[11px]"
      >
        {hovered ? tip(hovered) : `Daily limit ${daily}`}
      </span>
      <div className="relative flex h-20 items-end gap-[2px] sm:gap-1">
        <div
          aria-hidden="true"
          className="absolute inset-x-0 border-t border-dashed border-[#D4D4D4] dark:border-[#333]"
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
                    ? 'bg-[#F0F0F0] dark:bg-[#222]'
                    : isToday
                      ? limitReached
                        ? 'bg-[#D9A441]'
                        : 'bg-[#006FFE]'
                      : 'bg-[#C7C7C7] dark:bg-[#3A3A3A]',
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
        className="text-muted-foreground mt-1.5 flex justify-between text-[11px]"
      >
        <span>{shortDate(cal.first)}</span>
        <span>Today</span>
        <span>{shortDate(cal.last)}</span>
      </figcaption>
    </figure>
  );
}

function SenderTable({
  heading,
  rows,
  business,
  month,
  sentToday,
  sentThisMonth,
}: {
  heading: string;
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
      <table
        className="w-full min-w-[480px] text-[13px]"
        aria-label={`Emails sent by ${heading.toLowerCase()}`}
      >
        <thead className="text-muted-foreground text-xs">
          <tr className="border-b dark:border-[#252525]">
            <th scope="col" className="w-[52%] px-4 py-2 text-left font-normal">
              {heading}
            </th>
            <th scope="col" className="w-[12%] px-4 py-2 text-right font-normal">
              Today
            </th>
            <th scope="col" className="w-[14%] px-4 py-2 text-right font-normal">
              {month}
            </th>
            <th scope="col" className="w-[22%] px-4 py-2">
              <span className="sr-only">Share of {month}</span>
            </th>
          </tr>
        </thead>
        <tbody className="divide-y dark:divide-[#252525]">
          {rows.length === 0 && (
            <tr>
              <td colSpan={4} className="text-muted-foreground px-4 py-6 text-center">
                Nothing sent yet this month.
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
                <div aria-hidden="true" className="bg-muted h-1 rounded-sm dark:bg-[#262626]">
                  <div
                    className="h-1 rounded-sm bg-[#A3A3A3] dark:bg-[#5B5B5B]"
                    style={{ width: `${(row.month / most) * 100}%` }}
                  />
                </div>
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t dark:border-[#2E2E2E]">
            <th scope="row" className="px-4 py-2.5 text-left font-medium">
              All of {business}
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
