import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { AiSettingsPanel } from './ai-settings-panel';
import { Settings2, Sparkles, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { brand } from '@zero/server/brand';
import { m } from '@/paraglide/messages';
import { cn } from '@/lib/utils';
import { hairline } from './ui';

export function AiSettingsDialog() {
  return (
    <TooltipProvider delayDuration={0}>
      <Dialog>
        <Tooltip>
          <TooltipTrigger asChild>
            <DialogTrigger asChild>
              <Button
                variant="ghost"
                className="md:h-fit md:px-2"
                aria-label={m['pages.settings.ai.dialogTitle']()}
              >
                <Settings2 className="dark:text-iconDark text-iconLight h-3.5 w-3.5" />
              </Button>
            </DialogTrigger>
          </TooltipTrigger>
          <TooltipContent>{m['pages.settings.ai.dialogTitle']()}</TooltipContent>
        </Tooltip>
        <DialogContent
          showOverlay
          className={cn(
            'flex h-[min(640px,calc(100dvh-2rem))] w-[calc(100vw-1.5rem)] max-w-[760px] flex-col gap-0 overflow-hidden rounded-2xl p-0 shadow-xl',
            hairline,
          )}
        >
          <div className={cn('flex shrink-0 items-start gap-3 border-b px-5 py-4', hairline)}>
            <div className="bg-ai/10 text-ai flex size-8 shrink-0 items-center justify-center rounded-lg">
              <Sparkles className="size-4" />
            </div>
            <div className="min-w-0 flex-1 space-y-0.5">
              <DialogTitle className="text-[15px] font-semibold leading-tight">
                {m['pages.settings.ai.dialogTitle']()}
              </DialogTitle>
              <DialogDescription className="text-[13px] leading-snug">
                {m['pages.settings.ai.description']({ brand: brand.name })}
              </DialogDescription>
            </div>
            <DialogClose asChild>
              <Button
                variant="ghost"
                size="icon"
                aria-label={m['common.actions.close']()}
                className="text-iconLight dark:text-iconDark -mr-2 -mt-1 size-7 rounded-md"
              >
                <X className="size-4" />
              </Button>
            </DialogClose>
          </div>
          <AiSettingsPanel layout="dialog" />
        </DialogContent>
      </Dialog>
    </TooltipProvider>
  );
}
