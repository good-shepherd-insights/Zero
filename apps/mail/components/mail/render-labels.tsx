import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip';
import { useActiveConnection } from '@/hooks/use-connections';
import useSearchLabels from '@/hooks/use-labels-search';
import { labelChipClick } from '@/lib/label-chip';
import { useNavigate } from 'react-router';
import type { MouseEvent } from 'react';
import type { Label } from '@/types';
import { cn } from '@/lib/utils';

export const RenderLabels = ({ count = 1, labels }: { count?: number; labels: Label[] }) => {
  const { labels: filtered, setLabels } = useSearchLabels();
  const { data: activeAccount } = useActiveConnection();
  const navigate = useNavigate();
  const handleFilterByLabel = (label: Label) => (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    const open = activeAccount?.capabilities?.labels.open ?? 'filter';
    const click = labelChipClick(label, open, filtered);
    if ('open' in click) navigate(click.open);
    else setLabels(click.labels);
  };

  if (!labels.length) return null;

  const visibleLabels = labels.slice(0, count);
  const hiddenLabels = labels.slice(count);

  return (
    <div className="flex gap-1">
      {visibleLabels.map((label) => (
        <button
          key={label.id}
          onClick={handleFilterByLabel(label)}
          className={cn(
            'bg-ai-subtle text-ai inline-block overflow-hidden truncate rounded px-1.5 py-0.5 text-xs font-medium',
            filtered.includes(label.id) && 'border-hairline',
          )}
          style={{
            background: label.color?.backgroundColor,
            color: label.color?.textColor,
          }}
        >
          {label.name}
        </button>
      ))}
      {hiddenLabels.length > 0 && (
        <Tooltip>
          <TooltipTrigger asChild>
            <button className="text-foreground dark:bg-subtleBlack bg-subtleWhite inline-block overflow-hidden truncate rounded px-1.5 py-0.5 text-xs font-medium">
              +{hiddenLabels.length}
            </button>
          </TooltipTrigger>
          <TooltipContent className="z-99 flex gap-1 px-1 py-1" side="top" align="end">
            {hiddenLabels.map((label) => (
              <button
                key={label.id}
                onClick={handleFilterByLabel(label)}
                className={cn(
                  'bg-ai-subtle text-ai inline-block overflow-hidden truncate rounded px-1.5 py-0.5 text-xs font-medium',
                  filtered.includes(label.id) && 'border-hairline',
                )}
                style={{
                  backgroundColor: label.color?.backgroundColor,
                  color: label.color?.textColor,
                }}
              >
                {label.name}
              </button>
            ))}
          </TooltipContent>
        </Tooltip>
      )}
    </div>
  );
};
