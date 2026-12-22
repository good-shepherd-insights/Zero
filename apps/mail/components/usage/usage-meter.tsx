import { m } from '@/paraglide/messages';
import { cn } from '@/lib/utils';

/** One sending limit: what was used of it, as a thin bar; amber once it is used up. */
export function UsageMeter({
  label,
  aria,
  used,
  limit,
  note,
}: {
  label: string;
  aria: string;
  used: number;
  limit: number;
  note?: string;
}) {
  const full = used >= limit;
  return (
    <div>
      <div className="flex justify-between gap-2">
        <span className="text-muted-foreground">{label}</span>
        <span className={cn(full && 'text-warning')}>
          {used.toLocaleString()}{' '}
          <span className="text-muted-foreground">/ {limit.toLocaleString()}</span>
        </span>
      </div>
      <div
        role="meter"
        aria-label={m['common.usageMeter']({
          name: aria,
          used: used.toLocaleString(),
          limit: limit.toLocaleString(),
        })}
        aria-valuemin={0}
        aria-valuemax={limit}
        aria-valuenow={used}
        className="bg-muted mt-2 h-1 rounded-sm"
      >
        <div
          className={cn('h-1 rounded-sm', full ? 'bg-warning' : 'bg-skyBlue')}
          style={{ width: `${Math.min(100, (used / limit) * 100)}%` }}
        />
      </div>
      {note && <p className="text-muted-foreground mt-1.5 text-xs">{note}</p>}
    </div>
  );
}
