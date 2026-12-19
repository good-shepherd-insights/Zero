import { Tooltip, TooltipTrigger, TooltipContent } from './ui/tooltip';
import { useAiEnabled } from '@/hooks/use-ai-enabled';
import { useAISidebar } from './ui/ai-sidebar';
import { Button } from './ui/button';
import { BrandLogo } from '@/components/brand-logo';

// AI Toggle Button Component
const AIToggleButton = () => {
  const { toggleOpen: toggleAISidebar, open: isSidebarOpen } = useAISidebar();
  const aiEnabled = useAiEnabled();

  return (
    aiEnabled &&
    !isSidebarOpen && (
      <div className="fixed right-4 bottom-4 z-50">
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
                <BrandLogo size={22} alt="AI Assistant" className="block" />
              </div>
            </Button>
          </TooltipTrigger>
          <TooltipContent>Toggle AI Assistant</TooltipContent>
        </Tooltip>
      </div>
    )
  );
};

export default AIToggleButton;
