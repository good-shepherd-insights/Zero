import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { ScrollArea } from '@/components/ui/scroll-area';
import { SelectArrow } from '@/components/ui/select';
import { getBrowserTimezone } from '@/lib/timezones';
import { field, selectTrigger } from './settings-ui';
import { Button } from '@/components/ui/button';
import { useMemo, useState } from 'react';
import { m } from '@/paraglide/messages';
import { Clock } from 'lucide-react';
import { cn } from '@/lib/utils';

const timezoneLabel = (timezone: string) =>
  timezone || m['pages.settings.general.deviceTime']({ timezone: getBrowserTimezone() });

/** Zone names hold underscores, so "new york" finds America/New_York. */
const searchable = (text: string) => text.toLowerCase().replaceAll('_', ' ');

/** A searchable list of time zones. Other props, such as a form's or a label's, go on its button. */
export function TimezoneSelect({
  value,
  onChange,
  deviceTime = false,
  ...props
}: {
  value: string;
  onChange: (timezone: string) => void;
  /** Offers Device time (''), which follows the browser. */
  deviceTime?: boolean;
} & Omit<React.ComponentProps<typeof Button>, 'value' | 'onChange' | 'className'>) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');

  // Device time first, then a saved zone this browser doesn't list, such as UTC or an old name.
  const timezones = useMemo(() => {
    const listed = Intl.supportedValuesOf('timeZone');
    const unlisted = value && !listed.includes(value) ? [value] : [];
    return [...(deviceTime ? [''] : []), ...unlisted, ...listed];
  }, [deviceTime, value]);

  const filteredTimezones = useMemo(() => {
    if (!search) return timezones;
    return timezones.filter((timezone) =>
      searchable(timezoneLabel(timezone)).includes(searchable(search)),
    );
  }, [timezones, search]);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          role="combobox"
          aria-expanded={open}
          {...props}
          className={cn(selectTrigger, 'flex items-center justify-start gap-2 px-3 font-normal')}
        >
          <Clock className="text-iconLight dark:text-iconDark shrink-0" />
          <span className="truncate">{timezoneLabel(value)}</span>
          <SelectArrow className="ml-auto" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[280px] rounded-xl p-0" align="end">
        <div className="p-2">
          <input
            className={cn(field, 'flex h-8 w-full border px-2.5 text-[13px] outline-none')}
            aria-label={m['pages.settings.general.selectTimezone']()}
            placeholder={m['pages.settings.general.selectTimezone']()}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <ScrollArea className="h-[300px]">
          <div className="p-1">
            {filteredTimezones.length === 0 && (
              <div className="text-muted-foreground p-2 text-center text-[13px]">
                {m['pages.settings.general.noResultsFound']()}
              </div>
            )}
            {filteredTimezones.map((timezone) => (
              <button
                key={timezone}
                type="button"
                aria-pressed={value === timezone}
                className={cn(
                  'focus-visible:ring-primary/60 flex h-8 w-full cursor-pointer items-center rounded-lg px-2 text-left text-[13px] outline-none focus-visible:ring-1 focus-visible:ring-inset',
                  value === timezone ? 'bg-raised' : 'hover:bg-raised',
                )}
                onClick={() => {
                  onChange(timezone);
                  setOpen(false);
                }}
              >
                {timezoneLabel(timezone)}
              </button>
            ))}
          </div>
        </ScrollArea>
      </PopoverContent>
    </Popover>
  );
}
