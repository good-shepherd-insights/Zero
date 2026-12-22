import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip';
import { listQuery, useSearchValue } from '@/hooks/use-search-value';
import { useParams } from 'react-router';
import type { MouseEvent } from 'react';
import type { Label } from '@/types';
import { cn } from '@/lib/utils';

export const RenderLabels = ({ count = 1, labels }: { count?: number; labels: Label[] }) => {
  const [searchValue, setSearchValue] = useSearchValue();
  const { folder } = useParams<{ folder: string }>();
  const handleFilterByLabel = (label: Label) => (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    // Builds on the search this folder uses, and stays tied to the folder that search was.
    const existingValue = listQuery(searchValue, folder);
    const scope = existingValue ? searchValue.folder : '';
    if (existingValue.includes(`label:${label.name}`)) {
      setSearchValue({
        value: existingValue.replace(`label:${label.name}`, ''),
        highlight: '',
        folder: scope,
      });
      return;
    }
    const newValue = existingValue ? `${existingValue} label:${label.name}` : `label:${label.name}`;
    setSearchValue({
      value: newValue,
      highlight: '',
      folder: scope,
    });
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
            searchValue.value.includes(`label:${label.name}`) && 'border-hairline',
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
                  searchValue.value.includes(`label:${label.name}`) && 'border-hairline',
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
