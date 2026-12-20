import { useGettingStarted } from './use-getting-started';
import { Button } from '@/components/ui/button';
import { useEffect, useState } from 'react';
import { m } from '@/paraglide/messages';
import { useQueryState } from 'nuqs';

const WIDTH = 320;

/**
 * Where the card sits: by the last element marked `data-tip="<id>"` (the control the tip is
 * about), or in the corner while that isn't on screen yet (the composer before Reply).
 */
function usePlace(id: string | null) {
  const [place, setPlace] = useState<{ top?: number; bottom?: number; left: number } | null>(
    null,
  );
  useEffect(() => {
    if (!id) return;
    const measure = () => {
      const anchors = document.querySelectorAll(`[data-tip="${CSS.escape(id)}"]`);
      const box = anchors[anchors.length - 1]?.getBoundingClientRect();
      const left = Math.max(8, Math.min(box?.left ?? 0, window.innerWidth - WIDTH - 8));
      // Under the anchor, or above it when it sits in the lower half (the composer's Generate).
      const next = !box?.width
        ? null
        : box.top > window.innerHeight / 2
          ? { bottom: window.innerHeight - box.top + 8, left }
          : { top: box.bottom + 8, left };
      // Same spot: keep the old object, so the card doesn't re-render every tick.
      setPlace((old) =>
        old?.top === next?.top && old?.bottom === next?.bottom && old?.left === next?.left
          ? old
          : next,
      );
    };
    measure();
    // shortcut: re-measures on a timer to follow anchors that open, move or scroll; an observer
    // per anchor if this ever shows up in a profile.
    const timer = setInterval(measure, 300);
    return () => clearInterval(timer);
  }, [id]);
  return place;
}

/** The one-tip card a checklist item's Show me opens (`?tip=<item id>`). */
export function Tip() {
  const [tip, setTip] = useQueryState('tip');
  const { items, markDone } = useGettingStarted();
  const place = usePlace(tip);
  const index = items.findIndex((item) => item.id === tip);
  const item = items[index];
  if (!item?.tip) return null;
  const close = () => {
    void markDone(item.id);
    void setTip(null);
  };
  return (
    <div
      role="dialog"
      aria-labelledby="getting-started-tip"
      style={place ?? { bottom: 80, right: 24 }}
      className="bg-popover text-popover-foreground fixed z-50 w-80 max-w-[calc(100vw-1rem)] rounded-md border p-4 shadow-md"
    >
      <h2 id="getting-started-tip" className="text-sm font-medium">
        {item.title}
      </h2>
      <p className="text-muted-foreground mt-1.5 text-[13px] leading-snug">{item.hint}</p>
      <p className="text-muted-foreground mt-1.5 text-[13px] leading-snug">{item.tip}</p>
      <div className="mt-3 flex items-center justify-between">
        <span className="text-muted-foreground text-xs">
          {m['gettingStarted.step']({ n: index + 1, total: items.length })}
        </span>
        <div className="flex gap-1">
          <Button variant="ghost" className="h-8 rounded-lg px-3 text-[13px]" onClick={close}>
            {m['gettingStarted.skip']()}
          </Button>
          <Button className="h-8 rounded-lg px-3 text-[13px]" onClick={close}>
            {m['gettingStarted.gotIt']()}
          </Button>
        </div>
      </div>
    </div>
  );
}
