import { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider } from '@/components/ui/tooltip';
import { useState, useEffect, useCallback, lazy, Suspense, type ComponentProps } from 'react';
import { AiSettingsDialog } from '@/components/ai-settings/ai-settings-dialog';
import { useChatConversations } from '@/components/ai-chat/use-conversations';
import type { AIChat as AIChatComponent } from '@/components/create/ai-chat';
import { ArrowsPointingIn, PanelLeftOpen, Phone } from '../icons/icons';
import { ChatHistoryButton } from '@/components/ai-chat/chat-history';
import { listQuery, useSearchValue } from '@/hooks/use-search-value';
import { useAiDisabled, useAiEnabled } from '@/hooks/use-ai-enabled';
import { useActiveConnection } from '@/hooks/use-connections';
import { ResizablePanel } from '@/components/ui/resizable';
import { useQueryClient } from '@tanstack/react-query';
import { useTRPC } from '@/providers/query-provider';
import { useBilling } from '@/hooks/use-billing';
import { Button } from '@/components/ui/button';
import { useHotkeys } from 'react-hotkeys-hook';
import { useLabels } from '@/hooks/use-labels';
import { m } from '@/paraglide/messages';

import { useAgentChat } from '@cloudflare/ai-chat/react';
import { X, Expand, Plus } from 'lucide-react';
import { Gauge } from '@/components/ui/gauge';
import { useParams } from 'react-router';

import { chatErrorText } from '@/lib/error-text';
import { useAgent } from 'agents/react';
import { useQueryState } from 'nuqs';
import { cn } from '@/lib/utils';
import posthog from 'posthog-js';
import { toast } from 'sonner';

// AIChat embeds the tiptap editor; only load it once the sidebar is opened.
const LazyAIChat = lazy(() =>
  import('@/components/create/ai-chat').then((mod) => ({ default: mod.AIChat })),
);
const AIChat = (props: ComponentProps<typeof AIChatComponent>) => (
  <Suspense fallback={null}>
    <LazyAIChat {...props} />
  </Suspense>
);

interface ChatHeaderProps {
  onClose: () => void;
  onToggleFullScreen: () => void;
  onToggleViewMode: () => void;
  isFullScreen: boolean;
  isPopup: boolean;
  isPro: boolean;
  onNewChat: () => void;
  history: React.ReactNode;
}

function ChatHeader({
  onClose,
  onToggleFullScreen,
  onToggleViewMode,
  isFullScreen,
  isPopup,
  isPro,
  onNewChat,
  history,
}: ChatHeaderProps) {
  const [, setPricingDialog] = useQueryState('pricingDialog');
  const { chatMessages } = useBilling();
  return (
    <div className="relative flex items-center justify-between px-2.5 pb-[10px] pt-[13px]">
      <TooltipProvider delayDuration={0}>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button onClick={onClose} variant="ghost" className="md:h-fit md:px-2">
              <X className="dark:text-iconDark text-iconLight" />
              <span className="sr-only">{m['common.aiSidebar.close']()}</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>{m['common.aiSidebar.close']()}</TooltipContent>
        </Tooltip>
      </TooltipProvider>

      <div className="flex items-center gap-2">
        {isFullScreen ? (
          <TooltipProvider delayDuration={0}>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  onClick={onToggleFullScreen}
                  variant="ghost"
                  className="hidden md:flex md:h-fit md:px-2"
                >
                  <ArrowsPointingIn className="dark:fill-iconDark fill-iconLight" />
                  <span className="sr-only">{m['common.aiSidebar.toggleView']()}</span>
                </Button>
              </TooltipTrigger>
              <TooltipContent>{m['common.aiSidebar.exitFullScreen']()}</TooltipContent>
            </Tooltip>
          </TooltipProvider>
        ) : (
          <>
            <TooltipProvider delayDuration={0}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    onClick={onToggleFullScreen}
                    variant="ghost"
                    className="hidden md:flex md:h-fit md:px-2"
                  >
                    <Expand className="dark:text-iconDark text-iconLight" />
                    <span className="sr-only">{m['common.aiSidebar.toggleView']()}</span>
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{m['common.aiSidebar.fullScreen']()}</TooltipContent>
              </Tooltip>
            </TooltipProvider>

            <TooltipProvider delayDuration={0}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    onClick={onToggleViewMode}
                    variant="ghost"
                    className="hidden md:flex md:h-fit md:px-2"
                  >
                    {isPopup ? (
                      <PanelLeftOpen className="dark:fill-iconDark fill-iconLight" />
                    ) : (
                      <Phone className="dark:fill-iconDark fill-iconLight" />
                    )}
                    <span className="sr-only"></span>
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  {isPopup
                    ? m['common.aiSidebar.goToSidebar']()
                    : m['common.aiSidebar.goToPopup']()}
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          </>
        )}

        {!isPro && (
          <>
            <TooltipProvider delayDuration={0}>
              <Tooltip>
                <TooltipTrigger asChild className="md:h-fit md:px-2">
                  <div>
                    <Gauge
                      max={chatMessages.included_usage}
                      value={chatMessages.usage}
                      size="small"
                      showValue={true}
                    />
                  </div>
                </TooltipTrigger>
                <TooltipContent>
                  <p>
                    {m['common.aiSidebar.usage']({
                      used: chatMessages.usage,
                      included: chatMessages.included_usage,
                    })}
                  </p>
                  <p className="mb-2">{m['common.aiSidebar.upgrade']()}</p>
                  <Button
                    onClick={(e) => {
                      e.stopPropagation();
                      setPricingDialog('true');
                    }}
                    className="h-8 w-full"
                  >
                    {m['common.aiChat.startTrial']()}
                  </Button>
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          </>
        )}

        <AiSettingsDialog />

        {history}

        <TooltipProvider delayDuration={0}>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button onClick={onNewChat} variant="ghost" className="md:h-fit md:px-2">
                <Plus className="dark:text-iconDark text-iconLight" />
                <span className="sr-only">{m['common.aiSidebar.newChat']()}</span>
              </Button>
            </TooltipTrigger>
            <TooltipContent>{m['common.aiSidebar.newChat']()}</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </div>
    </div>
  );
}

interface AISidebarProps {
  className?: string;
}

type ViewMode = 'sidebar' | 'popup' | 'fullscreen';

export function useAIFullScreen() {
  const [isFullScreenQuery, setIsFullScreenQuery] = useQueryState('isFullScreen');

  // Initialize isFullScreen state from query parameter or localStorage
  const [isFullScreen, setIsFullScreenState] = useState<boolean>(() => {
    // First check query parameter
    if (isFullScreenQuery) {
      return isFullScreenQuery === 'true';
    }

    // Then check localStorage if on client
    if (typeof window !== 'undefined') {
      const savedFullScreen = localStorage.getItem('ai-fullscreen');
      if (savedFullScreen) {
        return savedFullScreen === 'true';
      }
    }

    return false;
  });

  // Update both query parameter and localStorage when fullscreen state changes
  const setIsFullScreen = useCallback(
    (value: boolean) => {
      // Immediately update local state for faster UI response
      setIsFullScreenState(value);

      // For exiting fullscreen, we need to be extra careful to ensure state is updated properly
      if (!value) {
        // Force immediate removal from localStorage for faster response
        if (typeof window !== 'undefined') {
          localStorage.removeItem('ai-fullscreen');
        }

        // Use setTimeout to ensure the state update happens in the next tick
        // This helps prevent the need for double-clicking
        setTimeout(() => {
          setIsFullScreenQuery(null).catch(console.error);
        }, 0);
      } else {
        // For entering fullscreen, we can use the normal flow
        setIsFullScreenQuery('true').catch(console.error);

        // Save to localStorage for persistence across sessions
        if (typeof window !== 'undefined') {
          localStorage.setItem('ai-fullscreen', 'true');
        }
      }
    },
    [setIsFullScreenQuery],
  );

  // Sync with query parameter on mount or when it changes
  useEffect(() => {
    const queryValue = isFullScreenQuery === 'true';
    if (isFullScreenQuery !== null && queryValue !== isFullScreen) {
      setIsFullScreenState(queryValue);
    }
  }, [isFullScreenQuery, isFullScreen]);

  // Initialize from localStorage on mount if query parameter is not set
  useEffect(() => {
    if (typeof window !== 'undefined' && !isFullScreenQuery) {
      const savedFullScreen = localStorage.getItem('ai-fullscreen');
      if (savedFullScreen === 'true') {
        setIsFullScreenQuery('true');
      }
    }

    // Force a re-render when exiting fullscreen mode
    if (isFullScreenQuery === null && isFullScreen) {
      setIsFullScreenState(false);
    }
  }, [isFullScreenQuery, setIsFullScreenQuery, isFullScreen]);

  return {
    isFullScreen,
    setIsFullScreen,
  };
}

export function useAISidebar() {
  const [open, setOpenQuery] = useQueryState('aiSidebar');
  const [viewModeQuery, setViewModeQuery] = useQueryState('viewMode');
  const { isFullScreen, setIsFullScreen } = useAIFullScreen();

  // Initialize viewMode from query parameter, localStorage, or default to 'sidebar'
  const [viewMode, setViewModeState] = useState<ViewMode>(() => {
    if (viewModeQuery) return viewModeQuery as ViewMode;

    // Check localStorage for saved state if on client
    if (typeof window !== 'undefined') {
      const savedViewMode = localStorage.getItem('ai-viewmode');
      if (savedViewMode && (savedViewMode === 'sidebar' || savedViewMode === 'popup')) {
        return savedViewMode as ViewMode;
      }
    }

    return 'popup';
  });

  // Update query parameter and localStorage when viewMode changes
  const setViewMode = useCallback(
    (mode: ViewMode) => {
      setViewModeState(mode);
      setViewModeQuery(mode === 'popup' ? null : mode);

      // Save to localStorage for persistence across sessions
      if (typeof window !== 'undefined') {
        localStorage.setItem('ai-viewmode', mode);
      }
    },
    [setViewModeQuery],
  );

  const setOpen = useCallback(
    (openState: boolean) => {
      if (!openState) {
        if (typeof window !== 'undefined') {
          localStorage.removeItem('ai-sidebar-open');
        }
        setTimeout(() => {
          setOpenQuery(null).catch(console.error);
        }, 0);
      } else {
        setOpenQuery('true').catch(console.error);
        if (typeof window !== 'undefined') {
          localStorage.setItem('ai-sidebar-open', 'true');
        }
      }
    },
    [setOpenQuery],
  );

  const toggleOpen = useCallback(() => setOpen(open !== 'true'), [open, setOpen]);

  useEffect(() => {
    if (viewModeQuery && viewModeQuery !== viewMode) {
      setViewModeState(viewModeQuery as ViewMode);
    }
  }, [viewModeQuery, viewMode]);

  return {
    open: !!open,
    viewMode,
    setViewMode,
    setOpen,
    toggleOpen,
    toggleViewMode: () => setViewMode(viewMode === 'popup' ? 'sidebar' : 'popup'),
    isFullScreen,
    setIsFullScreen,
    // Add convenience boolean flags for each state
    isSidebar: viewMode === 'sidebar',
    isPopup: viewMode === 'popup',
  };
}

/** Persisted chat UI state: query params plus their localStorage mirrors. */
const AI_CHAT_STORAGE_KEYS = ['ai-sidebar-open', 'ai-viewmode', 'ai-fullscreen'];

/**
 * Clears persisted chat state (open sidebar/popup, view mode, fullscreen) once
 * AI is turned off, so a stale `?aiSidebar=true` or saved fullscreen can't
 * reopen chat or hide the app sidebar, and chat starts closed if re-enabled.
 */
function useClearAiChatStateWhenDisabled() {
  const aiDisabled = useAiDisabled();
  const [open, setOpenQuery] = useQueryState('aiSidebar');
  const [viewMode, setViewModeQuery] = useQueryState('viewMode');
  const [fullScreen, setIsFullScreenQuery] = useQueryState('isFullScreen');

  useEffect(() => {
    if (!aiDisabled) return;
    if (typeof window !== 'undefined')
      AI_CHAT_STORAGE_KEYS.forEach((key) => localStorage.removeItem(key));
    if (open !== null) setOpenQuery(null).catch(console.error);
    if (viewMode !== null) setViewModeQuery(null).catch(console.error);
    if (fullScreen !== null) setIsFullScreenQuery(null).catch(console.error);
  }, [
    aiDisabled,
    open,
    viewMode,
    fullScreen,
    setOpenQuery,
    setViewModeQuery,
    setIsFullScreenQuery,
  ]);
}

/**
 * The AI chat sidebar/popup. Renders nothing (and opens no chat socket or
 * Meta+0 hotkey) when the user has turned AI off.
 */
function AISidebar(props: AISidebarProps) {
  const aiEnabled = useAiEnabled();
  useClearAiChatStateWhenDisabled();
  // The panel suspends while the open chat's saved messages load.
  return aiEnabled ? (
    <Suspense fallback={null}>
      <AISidebarPanel {...props} />
    </Suspense>
  ) : null;
}

function AISidebarPanel({ className }: AISidebarProps) {
  const { open, setOpen, isFullScreen, setIsFullScreen, toggleViewMode, isSidebar, isPopup } =
    useAISidebar();
  const { isPro } = useBilling();
  const queryClient = useQueryClient();
  const trpc = useTRPC();
  const [threadId] = useQueryState('threadId');
  const { folder } = useParams<{ folder: string }>();
  const { refetch: refetchLabels } = useLabels();
  const [searchValue] = useSearchValue();
  const { data: activeConnection } = useActiveConnection();

  const connectionId = activeConnection?.id ? String(activeConnection.id) : undefined;
  const agent = useAgent({
    agent: 'ZeroAgent',
    // Every room is one mailbox; with none selected there is nothing to connect to.
    name: connectionId ?? '',
    enabled: !!connectionId,
    host: `${import.meta.env.VITE_PUBLIC_BACKEND_URL}`,
    onError: (e) => console.log(e),
  });

  // Bumped when switching chats so the composer, queue and attachments reset.
  const [chatKey, setChatKey] = useState(0);

  const chatState = useAgentChat({
    agent,
    credentials: 'include',
    body: () => ({
      threadId: threadId ?? undefined,
      currentFolder: folder ?? undefined,
      currentFilter: listQuery(searchValue, folder) || undefined,
    }),
    onError(error) {
      console.error('Error in useChat', error);
      posthog.capture('AI Chat Error', {
        error: error.message,
        threadId: threadId ?? undefined,
        currentFolder: folder ?? undefined,
        currentFilter: listQuery(searchValue, folder) || undefined,
      });
      toast.error(chatErrorText(error.message));
    },
    async onFinish() {
      // The assistant's tools change mail on the server, so refresh what they may have changed.
      await queryClient.invalidateQueries({ queryKey: trpc.mail.pathKey() });
      await refetchLabels();
    },
  });

  const { list, startNew } = useChatConversations(connectionId, true, chatState);

  useHotkeys('Meta+0', () => {
    setOpen(!open);
  });

  // Archives the open chat on the server; it stays in history.
  const handleNewChat = useCallback(() => {
    setChatKey((k) => k + 1);
    if (connectionId) startNew.mutate();
  }, [connectionId, startNew]);

  // A chat left open from before the chat upgrade can't continue; it is archived, not lost.
  const legacyOpenChat = list.data?.legacyOpenChat;
  useEffect(() => {
    if (legacyOpenChat && startNew.isIdle) handleNewChat();
  }, [legacyOpenChat, startNew.isIdle, handleNewChat]);

  const history = (
    <ChatHistoryButton
      connectionId={connectionId}
      chat={chatState}
      onOpen={() => setChatKey((k) => k + 1)}
    />
  );

  return (
    <>
      {open && (
        <>
          {/* Desktop view - visible on md and larger screens */}
          {isSidebar && !isFullScreen && (
            <>
              <div className="w-px opacity-0" />
              <ResizablePanel
                defaultSize={24}
                minSize={24}
                maxSize={24}
                className="bg-panelLight dark:bg-panelDark mb-1 mr-1 hidden h-[calc(100dvh-8px)] shadow-sm md:block md:rounded-2xl md:shadow-sm"
              >
                <div className={cn('h-[calc(98vh)]', 'flex flex-col', '', className)}>
                  <div className="flex h-full flex-col">
                    <ChatHeader
                      onClose={() => {
                        setOpen(false);
                        setIsFullScreen(false);
                      }}
                      onToggleFullScreen={() => setIsFullScreen(!isFullScreen)}
                      onToggleViewMode={toggleViewMode}
                      isFullScreen={isFullScreen}
                      isPopup={isPopup}
                      isPro={isPro ?? false}
                      onNewChat={handleNewChat}
                      history={history}
                    />
                    <div className="relative flex-1 overflow-hidden">
                      <AIChat key={chatKey} {...chatState} />
                    </div>
                  </div>
                </div>
              </ResizablePanel>
            </>
          )}

          {/* Popup view - visible on small screens or when popup mode is selected */}
          <div
            tabIndex={0}
            className={cn(
              'fixed inset-0 z-50 flex items-center justify-center bg-transparent p-4 backdrop-blur-sm transition-opacity duration-150 sm:inset-auto sm:bottom-4 sm:right-4 sm:flex-col sm:items-end sm:justify-end sm:p-0 lg:opacity-40 lg:hover:opacity-100',
              'md:hidden',
              isPopup && !isFullScreen && 'md:flex',
              isFullScreen && 'inset-0! flex! p-0! opacity-100! backdrop-blur-none!',
              'rounded-2xl lg:focus-within:opacity-100',
            )}
          >
            <div
              className={cn(
                'bg-panelLight dark:bg-panelDark border-hairline w-full overflow-hidden rounded-2xl border shadow-lg',
                'md:hidden',
                isPopup && !isFullScreen && 'w-[600px] max-w-[90vw] sm:w-[400px] md:block',
                isFullScreen && 'block! max-w-none! rounded-none! border-none!',
              )}
            >
              <div
                className={cn(
                  'flex w-full flex-col',
                  isFullScreen ? 'h-screen' : 'h-[90vh] sm:h-[600px] sm:max-h-[85vh]',
                )}
              >
                <ChatHeader
                  onClose={() => {
                    setOpen(false);
                    setIsFullScreen(false);
                  }}
                  onToggleFullScreen={() => setIsFullScreen(!isFullScreen)}
                  onToggleViewMode={toggleViewMode}
                  isFullScreen={isFullScreen}
                  isPopup={isPopup}
                  isPro={isPro ?? false}
                  onNewChat={handleNewChat}
                  history={history}
                />
                <div className="relative flex-1 overflow-hidden">
                  <AIChat key={chatKey} {...chatState} />
                </div>
              </div>
            </div>
          </div>
        </>
      )}
    </>
  );
}

export default AISidebar;
