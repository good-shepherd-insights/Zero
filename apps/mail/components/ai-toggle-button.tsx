import { Tooltip, TooltipTrigger, TooltipContent } from './ui/tooltip';
import { useAiEnabled } from '@/hooks/use-ai-enabled';
import { BrandLogo } from '@/components/brand-logo';
import { useAISidebar } from './ui/ai-sidebar';
import { m } from '@/paraglide/messages';
import { Button } from './ui/button';
import { useQueryState } from 'nuqs';
import { cn } from '@/lib/utils';

// AI Toggle Button Component
const AIToggleButton = () => {
  const { toggleOpen: toggleAISidebar, open: isSidebarOpen } = useAISidebar();
  const aiEnabled = useAiEnabled();
  const [threadId] = useQueryState('threadId');
  const [replying] = useQueryState('mode');

  return (
    aiEnabled &&
    !isSidebarOpen && (
      // On a phone it would cover the buttons of an open reply.
      <div className={cn('fixed bottom-4 right-4 z-50', threadId && replying && 'max-md:hidden')}>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="outline"
              size="icon"
              className="dark:bg-sidebar h-12 w-12 rounded-lg border"
              onClick={(e) => {
                if (!isSidebarOpen) {
                  e.stopPropagation();
                  toggleAISidebar();
                }
              }}
            >
              <div className="flex items-center justify-center">
                <BrandLogo size={22} alt={m['common.aiToggle.label']()} className="block" />
              </div>
            </Button>
          </TooltipTrigger>
          <TooltipContent>{m['common.aiToggle.toggle']()}</TooltipContent>
        </Tooltip>
      </div>
    )
  );
};

export default AIToggleButton;
