import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  HelpCircle,
  LogOut,
  MoonIcon,
  Settings,
  Plus,
  CopyCheckIcon,
  Check,
  Copy,
  BadgeCheck,
  BanknoteIcon,
} from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useActiveConnection, useConnections } from '@/hooks/use-connections';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import { CircleCheck, Inboxes, ThreeDots } from '../icons/icons';
import { Link, useLocation, useNavigate } from 'react-router';
import { useLoading } from '../context/loading-context';
import { signOut, useSession } from '@/lib/auth-client';
import { AddConnectionDialog } from '../connection/add';
import { useTRPC } from '@/providers/query-provider';
import { useSidebar } from '@/components/ui/sidebar';
import { useBilling } from '@/hooks/use-billing';
import { SunIcon } from '../icons/animated/sun';
import { clear as idbClear } from 'idb-keyval';
import { brand } from '@zero/server/brand';
import { m } from '@/paraglide/messages';
import { useTheme } from 'next-themes';
import { useQueryState } from 'nuqs';
import { Button } from './button';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';

// Outline (not box-shadow ring) so the offset gap stays transparent on any sidebar background.
const ACTIVE_ACCOUNT_RING = 'rounded-[5px] outline-2 outline-offset-1 outline-mainBlue';

export function NavUser({ compact = false }: { compact?: boolean }) {
  const { data: session } = useSession();
  const { data } = useConnections();
  const [isRendered, setIsRendered] = useState(false);
  const { theme, setTheme } = useTheme();
  const { state: sidebarState } = useSidebar();
  const state = compact ? 'collapsed' : sidebarState;
  const trpc = useTRPC();
  const [, setThreadId] = useQueryState('threadId');
  const { mutateAsync: setDefaultConnection } = useMutation(
    trpc.connections.setDefault.mutationOptions(),
  );
  const { openBillingPortal, hasPaymentMethod, isPro } = useBilling();
  const pathname = useLocation().pathname;
  const navigate = useNavigate();
  const isUnifiedActive = pathname === '/mail/unified';
  const queryClient = useQueryClient();
  const { data: activeConnection, refetch: refetchActiveConnection } = useActiveConnection();
  const [, setPricingDialog] = useQueryState('pricingDialog');
  const [category] = useQueryState('category', { defaultValue: 'All Mail' });
  const { setLoading } = useLoading();

  const getSettingsHref = useCallback(() => {
    const currentPath = category
      ? `${pathname}?category=${encodeURIComponent(category)}`
      : pathname;
    return `/settings/general?from=${encodeURIComponent(currentPath)}`;
  }, [pathname, category]);

  const handleClearCache = useCallback(async () => {
    queryClient.clear();
    await idbClear();
    toast.success(m['common.navUser.cacheCleared']());
  }, []);

  const handleCopyConnectionId = useCallback(async () => {
    await navigator.clipboard.writeText(activeConnection?.id || '');
    toast.success(m['common.navUser.connectionIdCopied']());
  }, [activeConnection]);

  const { data: activeAccount } = useActiveConnection();
  const { copiedValue, copyToClipboard } = useCopyToClipboard();
  const address = activeAccount?.email || session?.user.email || '';
  const afterAt = address.lastIndexOf('@') + 1;

  useEffect(() => setIsRendered(true), []);

  const isSwitchingRef = useRef(false);

  const handleAccountSwitch = (connectionId: string) => async () => {
    const currentId = activeConnection?.id ?? activeAccount?.id;
    // Picking an account from the unified inbox leaves it for that account's own inbox.
    if (isUnifiedActive) navigate('/mail/inbox');
    if (!connectionId || !currentId || connectionId === currentId) return;
    if (isSwitchingRef.current) return;
    isSwitchingRef.current = true;

    try {
      setLoading(true, m['common.navUser.switchingAccounts']());

      setThreadId(null);

      await setDefaultConnection({ connectionId });

      // Not clear(): it drops queries from under mounted observers without notifying them,
      // so e.g. this switcher kept rendering the previous account while the mail list
      // refetched for the new one. resetQueries wipes every query's data, notifies observers
      // and refetches the active ones (including connections.getDefault) before resolving.
      await queryClient.cancelQueries();
      await queryClient.resetQueries();
    } catch (error) {
      console.error('Error switching accounts:', error);
      toast.error(m['common.navUser.failedToSwitchAccount']());

      await refetchActiveConnection();
    } finally {
      isSwitchingRef.current = false;
      setLoading(false);
    }
  };

  const handleLogout = async () => {
    toast.promise(signOut(), {
      loading: m['common.actions.signingOut'](),
      success: m['common.actions.signedOutSuccess'](),
      error: m['common.actions.signOutError'](),
      async finally() {
        // Ends the Zitadel session too, which then returns to /login.
        window.location.href = `${import.meta.env.VITE_PUBLIC_BACKEND_URL}/api/public/end-session`;
      },
    });
  };

  const otherConnections = useMemo(() => {
    if (!data || !activeAccount) return [];
    return data.connections.filter((connection) => connection.id !== activeAccount?.id);
  }, [data, activeAccount]);

  // Fixed order (oldest first), so switching moves only the ring, never the icons.
  const [visibleConnections, hiddenConnections] = useMemo(() => {
    if (!data || !activeAccount) return [[], []];
    const first = data.connections.slice(0, 3);
    const visible = first.some((c) => c.id === activeAccount.id)
      ? first
      : [...first.slice(0, 2), ...data.connections.filter((c) => c.id === activeAccount.id)];
    return [visible, data.connections.filter((c) => !visible.includes(c))];
  }, [data, activeAccount]);

  const handleThemeToggle = () => {
    setTheme(theme === 'dark' ? 'light' : 'dark');
  };

  const addAccountButton = (
    <AddConnectionDialog>
      <button
        aria-label={m['pages.settings.connections.addEmail']()}
        className="dark:bg-raised dark:text-muted-foreground flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[5px] border border-dashed"
      >
        <Plus className="size-4" />
      </button>
    </AddConnectionDialog>
  );

  const unifiedInboxButton =
    (data?.connections.length ?? 0) > 1 ? (
      <Tooltip>
        <TooltipTrigger asChild>
          <Link
            to="/mail/unified"
            aria-label={m['navigation.sidebar.unifiedInbox']()}
            aria-current={isUnifiedActive ? 'page' : undefined}
            className={cn(
              'bg-raised text-foreground/70 hover:bg-strong hover:text-foreground dark:text-muted-foreground dark:hover:bg-strong flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[5px] transition-colors',
              isUnifiedActive && ['text-foreground dark:bg-strong', ACTIVE_ACCOUNT_RING],
            )}
          >
            <Inboxes className="size-4" />
          </Link>
        </TooltipTrigger>
        <TooltipContent className="text-muted-foreground text-xs">
          {m['navigation.sidebar.unifiedInbox']()}
        </TooltipContent>
      </Tooltip>
    ) : null;

  if (!isRendered) return null;
  if (!session) return null;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        {state === 'collapsed' ? (
          activeAccount && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={activeAccount?.email}
                  className={cn(
                    'flex shrink-0 cursor-pointer items-center',
                    !isUnifiedActive && ACTIVE_ACCOUNT_RING,
                  )}
                  // On the unified inbox the active avatar goes back to its own inbox instead of
                  // opening the menu (Radix opens on pointerdown unless it's default-prevented).
                  onPointerDown={(event) => {
                    if (!isUnifiedActive || event.button !== 0) return;
                    event.preventDefault();
                    navigate('/mail/inbox');
                  }}
                >
                  <Avatar className="size-7 rounded-[5px]">
                    <AvatarImage
                      className="rounded-[5px]"
                      src={activeAccount?.picture || undefined}
                      alt={activeAccount?.name || activeAccount?.email}
                    />

                    <AvatarFallback className="rounded-[5px] text-[10px]">
                      {(activeAccount?.name || activeAccount?.email || '')
                        .split(' ')
                        .map((n: string) => n[0])
                        .join('')
                        .toUpperCase()
                        .slice(0, 2)}
                    </AvatarFallback>
                  </Avatar>
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                className="w-(--radix-dropdown-menu-trigger-width) bg-surface ml-3 min-w-56 font-medium"
                align="end"
                side={'bottom'}
                sideOffset={8}
              >
                {session && activeAccount && (
                  <>
                    <div className="flex flex-col items-center p-3 text-center">
                      <Avatar className="border-border/50 mb-2 size-14 rounded-xl border">
                        <AvatarImage
                          className="rounded-xl"
                          src={
                            (activeAccount.picture ?? undefined) ||
                            (session.user.image ?? undefined)
                          }
                          alt={
                            activeAccount.name || session.user.name || m['common.navUser.user']()
                          }
                        />
                        <AvatarFallback className="rounded-xl">
                          <span>
                            {(activeAccount.name || session.user.name || m['common.navUser.user']())
                              .split(' ')
                              .map((n) => n[0])
                              .join('')
                              .toUpperCase()
                              .slice(0, 2)}
                          </span>
                        </AvatarFallback>
                      </Avatar>
                      <div className="w-full">
                        <div className="flex items-center justify-center gap-0.5 text-sm font-medium">
                          {activeAccount.name || session.user.name || m['common.navUser.user']()}
                          {isPro && (
                            <BadgeCheck className="fill-primary text-primary-foreground h-4 w-4" />
                          )}
                        </div>
                        <div className="text-muted-foreground text-xs">{activeAccount.email}</div>
                      </div>
                    </div>
                    <DropdownMenuSeparator />
                  </>
                )}
                <div className="space-y-1">
                  <>
                    <p className="text-muted-foreground px-2 py-1 text-[11px] font-medium">
                      {m['common.navUser.accounts']()}
                    </p>

                    {data?.connections
                      ?.filter((connection) => connection.id !== activeConnection?.id)
                      .map((connection) => (
                        <DropdownMenuItem
                          key={connection.id}
                          onClick={handleAccountSwitch(connection.id)}
                          className="flex cursor-pointer items-center gap-3 py-1"
                        >
                          <Avatar className="size-7 rounded-lg">
                            <AvatarImage
                              className="rounded-lg"
                              src={connection.picture || undefined}
                              alt={connection.name || connection.email}
                            />
                            <AvatarFallback className="rounded-lg text-[10px]">
                              {(connection.name || connection.email)
                                .split(' ')
                                .map((n) => n[0])
                                .join('')
                                .toUpperCase()
                                .slice(0, 2)}
                            </AvatarFallback>
                          </Avatar>
                          <div className="-space-y-0.5">
                            <p className="text-[12px]">{connection.name || connection.email}</p>
                            {connection.name && (
                              <p className="text-muted-foreground text-[11px]">
                                {connection.email.length > 25
                                  ? `${connection.email.slice(0, 25)}...`
                                  : connection.email}
                              </p>
                            )}
                          </div>
                        </DropdownMenuItem>
                      ))}
                    <AddConnectionDialog />

                    <DropdownMenuSeparator className="my-1" />

                    <DropdownMenuItem onClick={handleThemeToggle} className="cursor-pointer">
                      <div className="flex w-full items-center gap-2">
                        {theme === 'dark' ? (
                          <MoonIcon className="size-4 opacity-60" />
                        ) : (
                          <SunIcon className="size-4 opacity-60" />
                        )}
                        <p className="text-[13px] opacity-60">{m['common.navUser.appTheme']()}</p>
                      </div>
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild>
                      <a href={getSettingsHref()} className="cursor-pointer">
                        <div className="flex items-center gap-2">
                          <Settings size={16} className="opacity-60" />
                          <p className="text-[13px] opacity-60">{m['common.actions.settings']()}</p>
                        </div>
                      </a>
                    </DropdownMenuItem>
                    {brand.supportUrl && (
                      <DropdownMenuItem>
                        <a
                          href={brand.supportUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="w-full"
                        >
                          <div className="flex items-center gap-2">
                            <HelpCircle size={16} className="opacity-60" />
                            <p className="text-[13px] opacity-60">
                              {m['common.navUser.customerSupport']()}
                            </p>
                          </div>
                        </a>
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem className="cursor-pointer" onClick={handleLogout}>
                      <div className="flex items-center gap-2">
                        <LogOut size={16} className="opacity-60" />
                        <p className="text-[13px] opacity-60">{m['common.actions.logout']()}</p>
                      </div>
                    </DropdownMenuItem>
                  </>
                </div>
                <>
                  <DropdownMenuSeparator className="mt-1" />
                  <div className="text-muted-foreground/60 flex items-center justify-center gap-1 px-2 pb-2 pt-1 text-[10px]">
                    <a href="/privacy" className="hover:underline">
                      {m['common.navUser.privacy']()}
                    </a>
                    <span>·</span>
                    <a href="/terms" className="hover:underline">
                      {m['common.navUser.terms']()}
                    </a>
                  </div>
                </>
              </DropdownMenuContent>
            </DropdownMenu>
          )
        ) : (
          <div className="flex w-full items-center justify-between">
            <div className="flex items-center gap-2">
              {data && activeAccount ? (
                visibleConnections.map((connection) =>
                  connection.id === activeAccount.id ? (
                    <div
                      key={connection.id}
                      className={cn('flex shrink-0 items-center', ACTIVE_ACCOUNT_RING)}
                    >
                      <div className="relative">
                        <Avatar className="size-7 rounded-[5px]">
                          <AvatarImage
                            className="rounded-[5px]"
                            src={activeAccount.picture || undefined}
                            alt={activeAccount.name || activeAccount.email}
                          />
                          <AvatarFallback className="rounded-[5px] text-[10px]">
                            {(activeAccount.name || activeAccount.email)
                              .split(' ')
                              .map((n) => n[0])
                              .join('')
                              .toUpperCase()
                              .slice(0, 2)}
                          </AvatarFallback>
                        </Avatar>
                        {data.connections.length > 1 && (
                          <CircleCheck className="fill-mainBlue bg-surface absolute -bottom-2 -right-2 size-4 rounded-full" />
                        )}
                      </div>
                    </div>
                  ) : (
                    <Tooltip key={connection.id}>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          aria-label={m['common.navUser.switchTo']({ email: connection.email })}
                          onClick={handleAccountSwitch(connection.id)}
                          className="flex shrink-0 cursor-pointer items-center"
                        >
                          <Avatar className="size-7 rounded-[5px] opacity-70 transition-opacity hover:opacity-100">
                            <AvatarImage
                              className="rounded-[5px]"
                              src={connection.picture || undefined}
                              alt={connection.name || connection.email}
                            />
                            <AvatarFallback className="rounded-[5px] text-[10px]">
                              {(connection.name || connection.email)
                                .split(' ')
                                .map((n) => n[0])
                                .join('')
                                .toUpperCase()
                                .slice(0, 2)}
                            </AvatarFallback>
                          </Avatar>
                        </button>
                      </TooltipTrigger>
                      <TooltipContent className="text-muted-foreground text-xs">
                        {connection.email}
                      </TooltipContent>
                    </Tooltip>
                  ),
                )
              ) : (
                <div className="flex cursor-pointer items-center">
                  <div className="relative">
                    <div className="bg-muted size-7 animate-pulse rounded-[5px]" />
                  </div>
                </div>
              )}

              {hiddenConnections.length > 0 && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button className="hover:bg-muted flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[5px]">
                      <span className="text-[10px]">+{hiddenConnections.length}</span>
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    className="bg-surface ml-3 min-w-56 font-medium"
                    align="end"
                    side={'bottom'}
                    sideOffset={8}
                  >
                    {hiddenConnections.map((connection) => (
                      <DropdownMenuItem
                        key={connection.id}
                        onClick={handleAccountSwitch(connection.id)}
                        className="flex cursor-pointer items-center gap-3 py-1"
                      >
                        <Avatar className="size-7 rounded-lg">
                          <AvatarImage
                            className="rounded-lg"
                            src={connection.picture || undefined}
                            alt={connection.name || connection.email}
                          />
                          <AvatarFallback className="rounded-lg text-[10px]">
                            {(connection.name || connection.email)
                              .split(' ')
                              .map((n) => n[0])
                              .join('')
                              .toUpperCase()
                              .slice(0, 2)}
                          </AvatarFallback>
                        </Avatar>
                        <div className="-space-y-0.5">
                          <p className="text-[12px]">{connection.name || connection.email}</p>
                          {connection.name && (
                            <p className="text-muted-foreground text-[11px]">
                              {connection.email.length > 25
                                ? `${connection.email.slice(0, 25)}...`
                                : connection.email}
                            </p>
                          )}
                        </div>
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}

              {addAccountButton}
            </div>

            <div className="flex items-center justify-center gap-1">
              {/* {isSessionPending ? null : !session.user.phoneNumberVerified ? (
                <SetupInboxDialog />
              ) : (
                <CallInboxDialog />
              )} */}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" className={cn('md:h-fit md:px-2')}>
                    <ThreeDots className="fill-iconLight dark:fill-iconDark" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  className="bg-surface ml-3 min-w-56 font-medium"
                  align="end"
                  side={'bottom'}
                  sideOffset={8}
                >
                  <div className="space-y-1">
                    {hasPaymentMethod ? (
                      <DropdownMenuItem onClick={() => openBillingPortal()}>
                        <div className="flex items-center gap-2">
                          <BanknoteIcon size={16} className="opacity-60" />
                          <p className="text-[13px] opacity-60">{m['common.navUser.billing']()}</p>
                        </div>
                      </DropdownMenuItem>
                    ) : null}
                    <DropdownMenuItem onClick={handleThemeToggle} className="cursor-pointer">
                      <div className="flex w-full items-center gap-2">
                        {theme === 'dark' ? (
                          <MoonIcon className="size-4 opacity-60" />
                        ) : (
                          <SunIcon className="size-4 opacity-60" />
                        )}
                        <p className="text-[13px] opacity-60">{m['common.navUser.appTheme']()}</p>
                      </div>
                    </DropdownMenuItem>
                    {brand.supportUrl && (
                      <DropdownMenuItem>
                        <a
                          href={brand.supportUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="w-full"
                        >
                          <div className="flex items-center gap-2">
                            <HelpCircle size={16} className="opacity-60" />
                            <p className="text-[13px] opacity-60">
                              {m['common.navUser.customerSupport']()}
                            </p>
                          </div>
                        </a>
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem className="cursor-pointer" onClick={handleLogout}>
                      <div className="flex items-center gap-2">
                        <LogOut size={16} className="opacity-60" />
                        <p className="text-[13px] opacity-60">{m['common.actions.logout']()}</p>
                      </div>
                    </DropdownMenuItem>
                  </div>

                  <DropdownMenuSeparator className="mt-1" />
                  <div className="text-muted-foreground/60 flex items-center justify-center gap-1 px-2 pb-2 pt-1 text-[10px]">
                    <a href="/privacy" className="hover:underline">
                      {m['common.navUser.privacy']()}
                    </a>
                    <span>·</span>
                    <a href="/terms" className="hover:underline">
                      {m['common.navUser.terms']()}
                    </a>
                  </div>
                  <DropdownMenuSeparator className="mt-1" />
                  <p className="text-muted-foreground px-2 py-1 text-[11px] font-medium">
                    {m['common.navUser.debug']()}
                  </p>
                  <DropdownMenuItem onClick={handleCopyConnectionId}>
                    <div className="flex items-center gap-2">
                      <CopyCheckIcon size={16} className="opacity-60" />
                      <p className="text-[13px] opacity-60">
                        {m['common.navUser.copyConnectionId']()}
                      </p>
                    </div>
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={handleClearCache}>
                    <div className="flex items-center gap-2">
                      <HelpCircle size={16} className="opacity-60" />
                      <p className="text-[13px] opacity-60">{m['common.navUser.clearCache']()}</p>
                    </div>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        )}
        {compact && (
          <div className="flex items-center gap-2">
            {otherConnections.map((connection) => (
              <Tooltip key={connection.id}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label={m['common.navUser.switchTo']({ email: connection.email })}
                    onClick={handleAccountSwitch(connection.id)}
                    className="flex shrink-0 cursor-pointer items-center"
                  >
                    <Avatar className="size-7 rounded-[5px] opacity-70 transition-opacity hover:opacity-100">
                      <AvatarImage
                        className="rounded-[5px]"
                        src={connection.picture || undefined}
                        alt={connection.name || connection.email}
                      />
                      <AvatarFallback className="rounded-[5px] text-[10px]">
                        {(connection.name || connection.email)
                          .split(' ')
                          .map((n) => n[0])
                          .join('')
                          .toUpperCase()
                          .slice(0, 2)}
                      </AvatarFallback>
                    </Avatar>
                  </button>
                </TooltipTrigger>
                <TooltipContent className="text-muted-foreground text-xs">
                  {connection.email}
                </TooltipContent>
              </Tooltip>
            ))}
            {unifiedInboxButton}
            {addAccountButton}
          </div>
        )}
      </div>

      {state !== 'collapsed' && (
        <div className="mt-2 flex items-center justify-between gap-2">
          <div className="mt-[2px] flex flex-col items-start gap-1 space-y-1">
            <div className="text-foreground flex items-center gap-1 text-[13px] leading-none">
              <p className="line-clamp-2 select-text break-words text-[13px] leading-tight">
                {activeAccount?.name || session.user.name || m['common.navUser.user']()}
              </p>
              {isPro ? (
                <BadgeCheck className="fill-primary text-primary-foreground h-4 w-4" />
              ) : null}
              <button
                type="button"
                aria-label={copiedValue ? m['layout.copied']() : m['layout.copyAddress']()}
                onClick={() => copyToClipboard(address, 'address')}
                className="text-muted-foreground hover:text-foreground flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-[5px]"
              >
                {copiedValue ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
              </button>
            </div>
            {/* The whole address; a long one breaks after the @ so the domain stays whole. */}
            <div className="text-muted-foreground select-text break-words text-xs font-normal leading-tight">
              {address.slice(0, afterAt)}
              <wbr />
              {address.slice(afterAt)}
            </div>
            {!isPro && (
              <button
                onClick={() => setPricingDialog('true')}
                className="flex h-5 items-center gap-1 rounded-full border px-1 pr-1.5 hover:bg-transparent"
              >
                <BadgeCheck className="fill-primary text-primary-foreground h-4 w-4" />
                <span className="text-muted-foreground text-[10px] uppercase">
                  {m['common.navUser.getVerified']()}
                </span>
              </button>
            )}
          </div>

          <div className="ml-2">{/* Gauge component removed */}</div>
        </div>
      )}

      <div className="space-y-1">
        {/* <div>
          <div className="text-muted-foreground flex justify-between text-[10px] uppercase tracking-widest">
            <span>AI Chats</span>
            {chatMessages.unlimited ? (
              <span>Unlimited</span>
            ) : (
              <span>
                {chatMessages.remaining}/{chatMessages.total}
              </span>
            )}
          </div>
          <Progress className="h-1" value={(chatMessages.remaining! / chatMessages.total) * 100} />
        </div> */}
        {/* <div>
          <div className="text-muted-foreground flex justify-between text-[10px] uppercase tracking-widest">
            <span>AI Labels</span>
            {brainActivity.unlimited ? (
              <span>Unlimited</span>
            ) : (
              <span>
                {brainActivity.remaining}/{brainActivity.total}
              </span>
            )}
          </div>
          <Progress
            className="h-1"
            value={(brainActivity.remaining! / brainActivity.total) * 100}
          />
        </div> */}
      </div>
    </div>
  );
}
