import { UsageMeter } from '@/components/usage/usage-meter';
import { m } from '@/paraglide/messages';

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
