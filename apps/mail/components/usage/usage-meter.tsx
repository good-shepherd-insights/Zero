import { cn } from '@/lib/utils';

/** One sending limit: what was used of it, as a thin bar; amber once it is used up. */
export function UsageMeter({
  label,
  aria,
  used,
  limit,
}: {
  label: string;
  aria: string;
  used: number;
  limit: number;
}) {
  const full = used >= limit;
  return (
    <div>
      <div className="flex justify-between gap-2">
        <span className="text-muted-foreground">{label}</span>
        <span className={cn(full && 'text-[#B7791F] dark:text-[#D9A441]')}>
          {used} <span className="text-muted-foreground">/ {limit}</span>
        </span>
      </div>
      <div
        role="meter"
        aria-label={`${aria}: ${used} of ${limit}`}
        aria-valuemin={0}
        aria-valuemax={limit}
        aria-valuenow={used}
        className="bg-muted mt-2 h-1 rounded-sm dark:bg-[#262626]"
      >
        <div
          className={cn('h-1 rounded-sm', full ? 'bg-[#D9A441]' : 'bg-[#006FFE]')}
          style={{ width: `${Math.min(100, (used / limit) * 100)}%` }}
        />
      </div>
    </div>
  );
}
