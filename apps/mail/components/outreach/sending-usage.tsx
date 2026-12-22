import { UsageMeter } from '@/components/usage/usage-meter';
import { formatDateTime } from '@/lib/timezones';
import { m } from '@/paraglide/messages';

/** This month's and today's sends against the plan's limits. */
export function SendingUsage({
  usage,
}: {
  usage: { sentThisMonth: number; monthlyLimit: number; sentToday: number; dailyLimit: number };
}) {
  // Sending counts in UTC months (lib/usage), so the meter names the UTC month.
  const month = formatDateTime(Date.now(), { month: 'long', timeZone: 'UTC' });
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
