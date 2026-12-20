import {
  buildCategorySearchValue,
  parseCategoryIds,
  serializeCategoryIds,
  toggleCategoryId,
  useCategorySettings,
  useDefaultCategoryId,
} from '@/hooks/use-categories';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuCheckboxItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable';
import { Bell, Lightning, Mail, ScanEye, Tag, User, X, Search, ThreeDots } from '../icons/icons';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useCommandPalette } from '../context/command-palette-context';
import type { ImperativePanelHandle } from 'react-resizable-panels';

import { MailboxNote } from '@/components/getting-started/mailbox-note';
import { MailHome } from '@/components/mail/mail-home';
import { ThreadDisplay } from '@/components/mail/thread-display';
import { useActiveConnection } from '@/hooks/use-connections';

import { useMediaQuery } from '../../hooks/use-media-query';

import { ZenNavigation, ZenBulkActions, ZenFolderSelect, ZenComposeButton } from './zen-navigation';
import { useSearchValue } from '@/hooks/use-search-value';
import * as CustomIcons from '@/components/icons/icons';
import { isMac } from '@/lib/hotkeys/use-hotkey-utils';
import { MailList } from '@/components/mail/mail-list';
import { navigationConfig } from '@/config/navigation';
import { useHotkeysContext } from 'react-hotkeys-hook';
import { useAiEnabled } from '@/hooks/use-ai-enabled';
import SelectAllCheckbox from './select-all-checkbox';
import { useNavigate, useParams } from 'react-router';
import { useMail } from '@/components/mail/use-mail';
import { PricingDialog } from '../ui/pricing-dialog';
import { clearBulkSelectionAtom } from './use-mail';
import AISidebar from '@/components/ui/ai-sidebar';
import { useMailLayout } from '@/lib/mail-layouts';
import AIToggleButton from '../ai-toggle-button';
import { useIsMobile } from '@/hooks/use-mobile';
import { Button } from '@/components/ui/button';
import { useSession } from '@/lib/auth-client';

import { cn } from '@/lib/utils';

import { SidebarToggle } from '../ui/sidebar-toggle';
import { m } from '@/paraglide/messages';
import { useQueryState } from 'nuqs';
import { useAtom } from 'jotai';

export function MailLayout() {
  const { topBarNavigation, readingPane } = useMailLayout();
  const params = useParams<{ folder: string }>();
  const folder = params?.folder ?? 'inbox';
  const [mail, setMail] = useMail();
  const [, clearBulkSelection] = useAtom(clearBulkSelectionAtom);
  const isMobile = useIsMobile();
  const navigate = useNavigate();
  const { data: session, isPending } = useSession();
  const prevFolderRef = useRef(folder);
  const { enableScope, disableScope } = useHotkeysContext();
  const { data: activeConnection } = useActiveConnection();
  const aiEnabled = useAiEnabled();
  const { activeFilters, clearAllFilters } = useCommandPalette();
  const [, setIsCommandPaletteOpen] = useQueryState('isCommandPaletteOpen');

  useEffect(() => {
    if (prevFolderRef.current !== folder && mail.bulkSelected.length > 0) {
      clearBulkSelection();
    }
    prevFolderRef.current = folder;
  }, [folder, mail.bulkSelected.length, clearBulkSelection]);

  useEffect(() => {
    if (!session?.user && !isPending) {
      navigate('/login');
    }
  }, [session?.user, isPending]);

  const isDesktop = useMediaQuery('(min-width: 768px)');
  const split = readingPane === 'split' && isDesktop;
  const listPanel = useRef<ImperativePanelHandle>(null);
  const folderTitle =
    navigationConfig.mail?.sections
      .flatMap((section) => section.items)
      .find((item) => item.url === `/mail/${folder}`)?.title ?? folder;

  const [threadId] = useQueryState('threadId');

  useEffect(() => {
    if (threadId) {
      console.log('Enabling thread-display scope, disabling mail-list');
      enableScope('thread-display');
      disableScope('mail-list');
    } else {
      console.log('Enabling mail-list scope, disabling thread-display');
      enableScope('mail-list');
      disableScope('thread-display');
    }

    return () => {
      console.log('Cleaning up mail/thread scopes');
      disableScope('thread-display');
      disableScope('mail-list');
    };
  }, [threadId, enableScope, disableScope]);

  const handleMailListMouseEnter = useCallback(() => {
    enableScope('mail-list');
  }, [enableScope]);

  const handleMailListMouseLeave = useCallback(() => {
    disableScope('mail-list');
  }, [disableScope]);

  // Add mailto protocol handler registration
  useEffect(() => {
    // Register as a mailto protocol handler if browser supports it
    if (typeof window !== 'undefined' && 'registerProtocolHandler' in navigator) {
      try {
        // Register the mailto protocol handler
        // When a user clicks a mailto: link, it will be passed to our dedicated handler
        // which will:
        // 1. Parse the mailto URL to extract email, subject and body
        // 2. Create a draft with these values
        // 3. Redirect to the compose page with just the draft ID
        // This ensures we don't keep the email content in the URL
        navigator.registerProtocolHandler('mailto', `/api/mailto-handler?mailto=%s`);
      } catch (error) {
        console.error('Failed to register protocol handler:', error);
      }
    }
  }, []);

  // The search text keeps room for the shortcut hint or Clear only while one is shown.
  const searchText = cn('truncate', activeFilters.length > 0 ? 'pr-20' : '@[11rem]:pr-20');

  return (
    <TooltipProvider delayDuration={0}>
      <PricingDialog />
      <div className="rounded-inherit relative z-5 flex p-0 md:mr-0.5">
        <ResizablePanelGroup
          direction="horizontal"
          className={cn('rounded-inherit relative overflow-hidden', threadId && 'bg-sidebar')}
        >
          <ResizablePanel
            ref={listPanel}
            defaultSize={split ? LIST_SIZE : 100}
            minSize={split ? 24 : 30}
            className={cn(
              'bg-panelLight dark:bg-panelDark h-dvh min-w-0 md:rounded-2xl',
              threadId && !split && 'pointer-events-none absolute inset-0 -z-10 opacity-0',
            )}
            inert={!!threadId && !split}
            onMouseEnter={handleMailListMouseEnter}
            onMouseLeave={handleMailListMouseLeave}
          >
            <div className="flex h-full w-full flex-col">
              <div
                className={cn(
                  'sticky top-0 z-15 flex items-center justify-between gap-1.5 p-2 pb-0 transition-colors',
                )}
              >
                <div className="w-full">
                  {!topBarNavigation && (
                    <div className="@container -mx-2 -mt-2 mb-3.5 flex h-13 items-center gap-2.5 border-b px-4">
                      {/* A container, so Select all drops to its box before the title is ever cut. */}
                      {/* Phones have no sidebar column; this opens it as a sheet. */}
                      <SidebarToggle className="-ml-2 size-9 p-0 md:hidden" />
                      <h1 className="flex-1 truncate text-base font-medium">{folderTitle}</h1>
                      <SelectAllCheckbox />
                    </div>
                  )}
                  <div
                    className={cn(
                      'flex flex-wrap items-center justify-between gap-2 pb-2',
                      // The three-column bar centers the minimal layout's controls; without them, search takes the row.
                      topBarNavigation
                        ? 'md:grid md:grid-cols-[1fr_auto_1fr]'
                        : // The sidebar layout's search and category bar sit 16px in from the list edges.
                          'gap-2.5 px-2',
                    )}
                  >
                    {topBarNavigation && <ZenNavigation />}
                    <ZenCategories
                      // The sidebar layout puts the category bar under search, across the list's width.
                      className={cn(!topBarNavigation && 'order-last w-full')}
                      showCategories={
                        mail.bulkSelected.length === 0 &&
                        !!activeConnection?.capabilities &&
                        activeConnection.capabilities.categories !== 'none' &&
                        folder === 'inbox'
                      }
                    />
                    {mail.bulkSelected.length === 0 ? (
                      <div
                        className={cn(
                          'flex w-full min-w-0 basis-full gap-2',
                          topBarNavigation && 'md:max-w-md md:basis-auto md:justify-self-end',
                        )}
                      >
                        <Button
                          variant="outline"
                          className={cn(
                            // A container, so the shortcut hint leaves when the box, not the screen, is narrow.
                            '@container text-muted-foreground relative flex w-full items-center justify-start overflow-hidden rounded-lg border bg-white pl-2 text-left text-sm font-normal shadow-none ring-0 select-none focus-visible:ring-0 focus-visible:ring-offset-0 dark:border-none dark:bg-[#141414]',
                            topBarNavigation ? 'h-8' : 'h-9',
                          )}
                          data-tip="search"
                          onClick={() => setIsCommandPaletteOpen('true')}
                        >
                          <Search className="fill-[#71717A] dark:fill-[#6F6F6F]" />

                          <span className={cn('hidden lg:inline-block', searchText)}>
                            {activeFilters.length > 0
                              ? activeFilters.map((f) => f.display).join(', ')
                              : 'Search'}
                          </span>
                          <span className={cn('inline-block lg:hidden', searchText)}>
                            {activeFilters.length > 0
                              ? `${activeFilters.length} filter${activeFilters.length > 1 ? 's' : ''}`
                              : 'Search'}
                          </span>

                          <span className="absolute right-[0rem] flex items-center gap-1">
                            {/* {activeFilters.length > 0 && (
                            <Badge variant="secondary" className="ml-2 h-5 rounded px-1">
                              {activeFilters.length}
                            </Badge>
                          )} */}
                            {activeFilters.length > 0 && (
                              <Button
                                variant="ghost"
                                size="sm"
                                className="my-auto h-5 rounded-xl px-1.5 text-xs"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  clearAllFilters();
                                }}
                              >
                                Clear
                              </Button>
                            )}
                            <kbd className="bg-muted text-md pointer-events-none mr-0.5 hidden h-7 flex-row items-center gap-1 rounded-md border-none px-2 leading-[0]! font-medium opacity-100 select-none sm:@[11rem]:flex dark:bg-[#262626] dark:text-[#929292]">
                              <span
                                className={cn(
                                  'h-min leading-[0.2]!',
                                  isMac ? 'mt-px text-lg' : 'text-sm',
                                )}
                              >
                                {isMac ? '⌘' : 'Ctrl'}{' '}
                              </span>
                              <span className="h-min text-sm leading-[0.2]!"> K</span>
                            </kbd>
                          </span>
                        </Button>
                      </div>
                    ) : null}
                    {mail.bulkSelected.length > 0 ? (
                      <div className="flex items-center gap-2 md:justify-self-end">
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <button
                              onClick={() => {
                                setMail({ ...mail, bulkSelected: [] });
                              }}
                              className="flex h-6 items-center gap-1 rounded-md bg-[#313131] px-2 text-xs text-[#A0A0A0] hover:bg-[#252525]"
                            >
                              <X className="h-3 w-3 fill-[#A0A0A0]" />
                              <span>esc</span>
                            </button>
                          </TooltipTrigger>
                          <TooltipContent>
                            {m['common.actions.exitSelectionModeEsc']()}
                          </TooltipContent>
                        </Tooltip>
                        <ZenBulkActions />
                      </div>
                    ) : null}
                  </div>
                </div>
              </div>

              <MailboxNote />
              <div className="relative z-1 min-h-0 flex-1 overflow-hidden pt-0">
                <MailList />
              </div>
            </div>
          </ResizablePanel>

          {split && (
            <ResizableHandle
              title={m['layout.resizeHint']()}
              onDoubleClick={() => listPanel.current?.resize(LIST_SIZE)}
              className="mr-0.5 hidden bg-transparent hover:bg-blue-500 data-[resize-handle-state=drag]:bg-blue-500 md:flex"
            />
          )}

          {isDesktop && (threadId || split) && (
            <ResizablePanel
              className={cn(
                'relative z-10 h-dvh min-w-0',
                split ? 'bg-panelLight dark:bg-panelDark md:ml-1 md:rounded-2xl' : 'bg-sidebar',
              )}
              defaultSize={split ? 100 - LIST_SIZE : 100}
              minSize={30}
            >
              {threadId ? (
                <div className="relative h-full flex-1">
                  <ThreadDisplay />
                </div>
              ) : (
                <MailHome />
              )}
            </ResizablePanel>
          )}

          {/* Mobile Thread View */}
          {isMobile && threadId && (
            <div className="bg-panelLight dark:bg-panelDark fixed inset-0 z-50">
              <div className="flex h-full flex-col">
                <div className="h-full overflow-y-auto outline-none">
                  <ThreadDisplay />
                </div>
              </div>
            </div>
          )}

          {/* Both self-gate on the "disable AI" setting; AISidebar also clears stale chat state. */}
          {activeConnection?.id ? <AISidebar /> : null}
          {activeConnection?.id && aiEnabled ? <AIToggleButton /> : null}
        </ResizablePanelGroup>
      </div>
    </TooltipProvider>
  );
}

function ZenCategories({
  showCategories,
  className,
}: {
  showCategories: boolean;
  className?: string;
}) {
  const { topBarNavigation } = useMailLayout();
  const categories = useMailCategories();
  const categoryCount = categories.length;
  const defaultCategoryId = useDefaultCategoryId();
  const [category, setCategory] = useQueryState('category', { defaultValue: defaultCategoryId });
  const selectedIds = parseCategoryIds(category);
  const [, setSearchValue] = useSearchValue();
  const categoryColors: Record<string, string> = {
    Important: 'bg-[#8B5CF6]',
    Personal: 'bg-[#39ae4a]',
    Promotions: 'bg-[#F43F5E]',
    Updates: 'bg-[#F59E0D]',
    Unread: 'bg-[#FF4800]',
  };

  // Without the top bar, the bar spans the list: chosen categories grow and show their name.
  const expand = !topBarNavigation;
  const barRef = useRef<HTMLDivElement>(null);
  // How many unchosen categories fit as icons, and whether the chosen ones' whole names fit.
  // Short of room for every name, all pills show icons only: never a name cut mid-word, and
  // never some named and some not (Material tabs: all text labels or all icon labels).
  const [room, setRoom] = useState(Infinity);
  const [names, setNames] = useState(true);
  // A hidden name has no margin to read, so the last one read is kept; the same for the width of
  // a chosen name folded into More, which is not in the bar to measure.
  const nameGap = useRef(0);
  const nameWidths = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const bar = barRef.current;
    if (!expand || !showCategories || !bar) return;
    const measure = () => {
      // Sizes come from the bar itself: an icon pill (or More) and the gap after it make a slot;
      // a chosen pill is a slot plus its name and the space before the name.
      const icon = bar.querySelector<HTMLElement>('[aria-pressed="false"], [aria-haspopup]');
      if (!icon) return;
      const slot = icon.offsetWidth + parseFloat(getComputedStyle(bar).columnGap || '0');
      const chosen = [...bar.querySelectorAll<HTMLElement>('[aria-pressed="true"]')];
      for (const pill of chosen)
        nameWidths.current.set(pill.dataset.category!, pill.lastElementChild!.scrollWidth);
      nameGap.current =
        parseFloat(getComputedStyle(chosen[0]?.lastElementChild ?? bar).marginLeft) ||
        nameGap.current;
      // A name never measured counts as too wide, so the bar stays on icons until it is.
      const named = selectedIds.reduce(
        (w, id) => w + slot + (nameWidths.current.get(id) ?? Infinity) + nameGap.current,
        0,
      );
      // Names fit when they leave room for at least one icon or More, if anything is unchosen.
      const fit = bar.clientWidth - named >= (selectedIds.length < categoryCount ? slot : 0);
      setNames(fit);
      setRoom(
        fit
          ? Math.floor((bar.clientWidth - named) / slot)
          : Math.floor(bar.clientWidth / slot) - selectedIds.length,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    // A newly chosen name's margin animates in; measure again once it has.
    bar.addEventListener('transitionend', measure);
    // A name measured in the fallback font is the wrong width once the web font loads.
    document.fonts.addEventListener('loadingdone', measure);
    return () => {
      observer.disconnect();
      bar.removeEventListener('transitionend', measure);
      document.fonts.removeEventListener('loadingdone', measure);
    };
  }, [expand, showCategories, category, categoryCount]);

  if (!topBarNavigation && !showCategories) return null;

  const toggle = (id: string) => {
    const next = toggleCategoryId(selectedIds, id);
    setCategory(serializeCategoryIds(next));
    setSearchValue({
      value: buildCategorySearchValue(next, categories),
      highlight: '',
      folder: '',
    });
  };
  // Short on room, the last unchosen categories fold into More (which takes one slot); with no
  // room left even for More, the last chosen ones fold in too, so nothing sits outside the bar.
  const chosen = categories.filter((item) => selectedIds.includes(item.id));
  const unchosen = categories.filter((item) => !selectedIds.includes(item.id));
  const folded =
    expand && unchosen.length > room
      ? [
          ...chosen.slice(Math.max(0, chosen.length + room - 1)),
          ...unchosen.slice(Math.max(0, room - 1)),
        ]
      : [];
  const inBar = categories.filter((item) => !folded.includes(item));

  return (
    <div
      ref={barRef}
      className={cn(
        'flex shrink-0 items-center',
        expand ? 'gap-1.5' : 'bg-muted gap-0.5 rounded-lg p-0.5 md:justify-self-center',
        className,
      )}
    >
      {topBarNavigation && (
        <>
          <ZenComposeButton />
          <div className="bg-border mx-1 h-4 w-px" />
          <ZenFolderSelect />
        </>
      )}
      {topBarNavigation && showCategories && <div className="bg-border mx-1 h-4 w-px" />}
      {showCategories &&
        inBar.map((item) => {
          const selected = selectedIds.includes(item.id);
          return (
            <Tooltip key={item.id}>
              <TooltipTrigger asChild>
                <button
                  aria-label={item.name}
                  aria-pressed={selected}
                  data-category={item.id}
                  className={cn(
                    'flex items-center justify-center',
                    expand
                      ? 'text-muted-foreground h-8.5 min-w-0 shrink-0 basis-9 rounded-lg transition-[flex-grow,background-color] duration-250 ease-out motion-reduce:transition-none'
                      : 'h-7 w-7 rounded-md',
                    // Unchosen icons stay muted in both themes, as in the design.
                    // A named pill starts at its whole name and shares what is left, so none is cut.
                    expand &&
                      (selected
                        ? ['text-white', names ? 'grow basis-auto' : 'grow-0']
                        : 'bg-muted [&_svg]:fill-muted-foreground grow-0'),
                    selected && [categoryColors[item.id] ?? 'bg-[#006FFE]', '[&_svg]:fill-white'],
                  )}
                  onClick={() => toggle(item.id)}
                >
                  {item.icon}
                  {expand && (
                    <span
                      aria-hidden
                      className={cn(
                        'overflow-hidden text-sm whitespace-nowrap transition-[opacity,margin] duration-150 motion-reduce:transition-none',
                        // No width cap on a shown name: names are free text, and a cap would cut one.
                        selected && names ? 'ml-1.5 opacity-100' : 'max-w-0 opacity-0',
                      )}
                    >
                      {item.name}
                    </span>
                  )}
                </button>
              </TooltipTrigger>
              <TooltipContent>{item.name}</TooltipContent>
            </Tooltip>
          );
        })}
      {folded.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              aria-label={m['layout.moreCategories']()}
              className="bg-muted h-8.5 flex w-9 shrink-0 items-center justify-center rounded-lg"
            >
              <ThreeDots className="fill-muted-foreground" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {folded.map((item) => (
              <DropdownMenuCheckboxItem
                key={item.id}
                className="gap-2"
                checked={selectedIds.includes(item.id)}
                onCheckedChange={() => toggle(item.id)}
              >
                {item.icon}
                {item.name}
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

/** The mail list's default share of the split view, in percent. */
const LIST_SIZE = 32;

export const useMailCategories = () => {
  const defaultCategoryIdInner = useDefaultCategoryId();
  const categorySettings = useCategorySettings();
  const [activeCategory] = useQueryState('category', {
    defaultValue: defaultCategoryIdInner,
  });

  const categories = categorySettings.map((cat) => {
    const base = {
      id: cat.id,
      name: (() => {
        const key = `common.mailCategories.${cat.id
          .split(' ')
          .map((w, i) => (i === 0 ? w.toLowerCase() : w))
          .join('')}` as keyof typeof m;
        return m[key] && typeof m[key] === 'function' ? (m[key] as () => string)() : cat.name;
      })(),
      searchValue: cat.searchValue,
    } as const;

    // Helper to decide fill colour depending on selection
    const isSelected = parseCategoryIds(activeCategory).includes(cat.id);
    if (cat.icon && cat.icon in CustomIcons) {
      const DynamicIcon = CustomIcons[cat.icon as keyof typeof CustomIcons];
      return {
        ...base,
        icon: (
          <DynamicIcon
            className={cn(
              'fill-muted-foreground h-4 w-4 dark:fill-white',
              isSelected && 'fill-white',
            )}
          />
        ),
      };
    }

    switch (cat.id) {
      case 'Important':
        return {
          ...base,
          icon: (
            <Lightning
              className={cn('fill-muted-foreground dark:fill-white', isSelected && 'fill-white')}
            />
          ),
        };
      case 'All Mail':
        return {
          ...base,
          icon: (
            <Mail
              className={cn('fill-muted-foreground dark:fill-white', isSelected && 'fill-white')}
            />
          ),
          colors:
            'border-0 bg-[#006FFE] text-white dark:bg-[#006FFE] dark:text-white dark:hover:bg-[#006FFE]/90',
        };
      case 'Personal':
        return {
          ...base,
          icon: (
            <User
              className={cn('fill-muted-foreground dark:fill-white', isSelected && 'fill-white')}
            />
          ),
        };
      case 'Promotions':
        return {
          ...base,
          icon: (
            <Tag
              className={cn('fill-muted-foreground dark:fill-white', isSelected && 'fill-white')}
            />
          ),
        };
      case 'Updates':
        return {
          ...base,
          icon: (
            <Bell
              className={cn('fill-muted-foreground dark:fill-white', isSelected && 'fill-white')}
            />
          ),
        };
      case 'Unread':
        return {
          ...base,
          icon: (
            <ScanEye
              className={cn(
                'fill-muted-foreground h-4 w-4 dark:fill-white',
                isSelected && 'fill-white',
              )}
            />
          ),
        };
      default:
        return { ...base, icon: null };
    }
  });

  return categories;
};
