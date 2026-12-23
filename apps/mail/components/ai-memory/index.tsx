/**
 * Mail memory (Mem-States, Mem-Saved, Mem-Settings and Mem-Phone frames): a Remember button on a
 * thread, the facts it saved under the subject, and the mode and facts list in Settings › AI ›
 * Memory. Upstream files only mount these. The server owns every rule (mode, this app's own
 * AI only, provider support); this hides what it would refuse.
 */
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { AlertCircle, Check, Pencil, RefreshCw, Search, Trash2, ChevronRight } from 'lucide-react';
import { useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query';
import { Drawer, DrawerContent, DrawerTitle } from '@/components/ui/drawer';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { memoryFactsMode, type AiSettings } from '@zero/server/schemas';
import { useActiveConnection } from '@/hooks/use-connections';
import { LoadFailed } from '@/components/ui/load-failed';
import { useAiSettings } from '@/hooks/use-ai-settings';
import { useTRPC } from '@/providers/query-provider';
import { BrandLogo } from '@/components/brand-logo';
import { Spinner } from '@/components/ui/spinner';
import { atom, useAtom, useSetAtom } from 'jotai';
import { useIsMobile } from '@/hooks/use-mobile';
import { formatDateTime } from '@/lib/timezones';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { brand } from '@zero/server/brand';
import { m } from '@/paraglide/messages';
import { useRef, useState } from 'react';
import { Link } from 'react-router';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';

type Mode = AiSettings['memoryFacts'];

/** Each mode's words, keyed by the server's own list so a new mode can't go unlabelled. */
const MODES: Record<Mode, { title: () => string; body: () => string }> = {
  off: { title: m['aiMemory.modes.off.title'], body: m['aiMemory.modes.off.body'] },
  button: { title: m['aiMemory.modes.button.title'], body: m['aiMemory.modes.button.body'] },
  proactive: {
    title: m['aiMemory.modes.proactive.title'],
    body: m['aiMemory.modes.proactive.body'],
  },
};

const SETTINGS_PATH = '/settings/ai?tab=memory';
/** Facts the settings list shows before "Show all". */
const FIRST_FACTS = 5;

/** The thread whose saved facts are shown open. */
const openThreadAtom = atom<string | null>(null);

const shortDate = (date: number) => formatDateTime(date, { month: 'short', day: 'numeric' });

/** Escape in a text field (a fact being edited, the search) stays there; the sheet stays open. */
const keepSheetWhileEditing = (e: KeyboardEvent) => {
  if (e.target instanceof HTMLInputElement) e.preventDefault();
};

/** The active mailbox's memory: whether it can remember, its mode and facts, and their edits. */
function useMemory() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { data: active } = useActiveConnection();
  const { settings } = useAiSettings();
  // Only providers whose AI can recall hold memory; the server refuses the rest.
  const supported = !!active?.capabilities?.recall;
  const factsQuery = useQuery(trpc.ai.memoryFacts.queryOptions(undefined, { enabled: supported }));
  const options = {
    onSuccess: () => queryClient.invalidateQueries(trpc.ai.memoryFacts.queryFilter()),
    onError: () => toast.error(m['aiMemory.failed']()),
  };
  const forget = useMutation(trpc.ai.forgetFacts.mutationOptions(options));
  const edit = useMutation(trpc.ai.editFact.mutationOptions(options));
  const forgetAll = useMutation(trpc.ai.forgetMemory.mutationOptions(options));
  return {
    supported,
    on: supported && !settings.disabled && settings.memoryFacts !== 'off',
    mailbox: active?.email ?? '',
    facts: factsQuery.data ?? [],
    factsQuery,
    forget,
    edit,
    forgetAll,
  };
}

type Fact = ReturnType<typeof useMemory>['facts'][number];

/** One Remember run per thread, shared by every place that shows it, even after leaving. */
function useRemember(threadId: string) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const setOpen = useSetAtom(openThreadAtom);
  const runs = useMutationState({
    filters: {
      mutationKey: trpc.ai.rememberThread.mutationKey(),
      predicate: (run) => (run.state.variables as { threadId?: string })?.threadId === threadId,
    },
    select: (run) => ({ status: run.state.status, kept: run.state.data as unknown[] | undefined }),
  });
  const undo = useMutation(trpc.ai.undoRemember.mutationOptions());
  const { mutate } = useMutation(
    trpc.ai.rememberThread.mutationOptions({
      // Options-level callbacks run even once the thread is closed.
      onSuccess: async (kept) => {
        await queryClient.invalidateQueries(trpc.ai.memoryFacts.queryFilter());
        if (!kept.length) return;
        setOpen(threadId);
        toast.success(m['aiMemory.toast']({ count: kept.length }), {
          action: {
            label: m['aiMemory.undo'](),
            onClick: () =>
              // Facts it replaced go back to their old text; new ones are forgotten.
              undo.mutate(
                { facts: kept },
                {
                  onSuccess: () => queryClient.invalidateQueries(trpc.ai.memoryFacts.queryFilter()),
                  onError: () => toast.error(m['aiMemory.failed']()),
                },
              ),
          },
        });
      },
    }),
  );
  const last = runs.at(-1);
  return { status: last?.status ?? 'idle', kept: last?.kept, remember: () => mutate({ threadId }) };
}

/** Thread toolbar (desktop) or under the subject (phone): Remember and its states. */
export function RememberButton({ threadId, inline }: { threadId: string; inline?: boolean }) {
  const memory = useMemory();
  const run = useRemember(threadId);
  const [open, setOpen] = useAtom(openThreadAtom);
  const isMobile = useIsMobile();
  if (!memory.on || isMobile !== !!inline) return null;
  const count = memory.facts.filter((f) => f.threadId === threadId).length;
  const pill = cn(
    'bg-panelLight dark:bg-panelDark inline-flex h-7.5 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-sm whitespace-nowrap',
    inline && 'h-8 rounded-full px-3',
  );
  // Only the icon where the thread bar can't fit the longest of these; the words stay as a hint.
  const words = inline ? undefined : '@max-[488px]:sr-only';
  if (run.status === 'pending')
    return (
      <button
        type="button"
        disabled
        className={cn(pill, 'text-muted-foreground cursor-progress')}
        title={m['aiMemory.remembering']()}
      >
        <Spinner size={14} />
        <span className={words}>{m['aiMemory.remembering']()}</span>
      </button>
    );
  if (run.status === 'error')
    return (
      <button
        type="button"
        className={pill}
        title={m['aiMemory.tryAgain']()}
        onClick={run.remember}
      >
        <RefreshCw className="size-3.5" />
        <span className={words}>{m['aiMemory.tryAgain']()}</span>
      </button>
    );
  if (count)
    return (
      <button
        type="button"
        className={pill}
        title={m['aiMemory.remembered']({ count })}
        aria-expanded={open === threadId}
        onClick={() => setOpen(open === threadId ? null : threadId)}
      >
        <Check className="size-3.5" />
        <span className={words}>{m['aiMemory.remembered']({ count })}</span>
      </button>
    );
  return (
    <button type="button" className={pill} title={m['aiMemory.remember']()} onClick={run.remember}>
      <BrandLogo size={14} alt="" />
      <span className={words}>{m['aiMemory.remember']()}</span>
    </button>
  );
}

/** Under the subject: what Remember is doing, and the facts it saved from this thread. */
export function ThreadMemory({ threadId, messages }: { threadId: string; messages: number }) {
  const memory = useMemory();
  const run = useRemember(threadId);
  const [open, setOpen] = useAtom(openThreadAtom);
  const isMobile = useIsMobile();
  if (!memory.supported) return null;
  const facts = memory.facts.filter((f) => f.threadId === threadId);
  const line = 'text-muted-foreground mt-3 flex items-center gap-2 text-sm';
  const status =
    run.status === 'pending' ? (
      <p className={line}>
        <Spinner size={14} />
        {m['aiMemory.reading']({ count: messages })}
      </p>
    ) : run.status === 'error' ? (
      <p className={cn(line, 'text-foreground')}>
        <AlertCircle className="text-destructive size-4" />
        {m['aiMemory.couldNot']()}
      </p>
    ) : run.status === 'success' && !run.kept?.length && !facts.length ? (
      <p className={line}>{m['aiMemory.nothing']()}</p>
    ) : null;
  const list = (
    <FactList
      facts={facts}
      memory={memory}
      note={m['aiMemory.onlyYours']({ mailbox: memory.mailbox })}
    />
  );

  if (isMobile)
    return (
      <>
        <div className="mt-3">
          <RememberButton threadId={threadId} inline />
        </div>
        {status}
        <Drawer
          open={open === threadId && !!facts.length}
          onOpenChange={(o) => !o && setOpen(null)}
        >
          <DrawerContent
            className="bg-panelLight dark:bg-panelDark px-5 pb-6 shadow-2xl"
            onEscapeKeyDown={keepSheetWhileEditing}
          >
            <DrawerTitle className="flex items-center gap-2 py-4 text-base font-normal">
              <BrandLogo size={16} alt="" />
              {m['aiMemory.toast']({ count: facts.length })}
            </DrawerTitle>
            {list}
            <Button className="mt-4 h-11 w-full" onClick={() => setOpen(null)}>
              {m['aiMemory.done']()}
            </Button>
          </DrawerContent>
        </Drawer>
      </>
    );

  if (status) return status;
  if (!facts.length) return null;
  if (open !== threadId)
    return (
      <p className={line}>
        {m['aiMemory.count']({ count: facts.length })}
        <button
          type="button"
          className="text-foreground underline underline-offset-2"
          onClick={() => setOpen(threadId)}
        >
          {m['aiMemory.show']()}
        </button>
      </p>
    );
  return (
    <div className="bg-background mt-3 rounded-xl border px-3.5 pb-3 pt-2.5">
      <div className="flex items-center justify-between border-b pb-2.5">
        <p className="flex items-center gap-2 text-sm">
          <BrandLogo size={14} alt="" />
          {m['aiMemory.fromThread']()}
        </p>
        <button
          type="button"
          className="text-muted-foreground text-sm"
          onClick={() => setOpen(null)}
        >
          {m['aiMemory.hide']()}
        </button>
      </div>
      {list}
    </div>
  );
}

/** Facts with their source, each editable and forgettable, and a closing note. */
function FactList({
  facts,
  memory,
  note,
  openThread,
}: {
  facts: Fact[];
  memory: ReturnType<typeof useMemory>;
  note?: string;
  openThread?: boolean;
}) {
  return (
    <div>
      <ul className="divide-y">
        {facts.map((fact) => (
          <FactRow key={fact.key} fact={fact} memory={memory} openThread={openThread} />
        ))}
      </ul>
      {note && (
        <p className="text-muted-foreground border-t pt-2.5 text-xs">
          {note}{' '}
          <Link to={SETTINGS_PATH} className="text-foreground underline underline-offset-2">
            {m['aiMemory.settingsPath']()}
          </Link>
        </p>
      )}
    </div>
  );
}

function FactRow({
  fact,
  memory,
  openThread,
}: {
  fact: Fact;
  memory: ReturnType<typeof useMemory>;
  openThread?: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  // Enter and Escape end the edit by blurring, so the edit is saved, or dropped, once.
  const cancelled = useRef(false);
  const finish = () => {
    const text = draft?.trim();
    if (!cancelled.current && text && text !== fact.fact)
      memory.edit.mutate({ key: fact.key, fact: text });
    cancelled.current = false;
    setDraft(null);
  };
  const from = fact.from
    ? m['aiMemory.from']({
        sender: fact.from.sender ?? memory.mailbox,
        date: shortDate(fact.from.date),
      })
    : m['aiMemory.savedOn']({ date: shortDate(new Date(fact.updatedAt).getTime()) });
  return (
    <li className="flex items-start gap-2 py-2.5">
      <div className="min-w-0 flex-1 space-y-0.5">
        {draft === null ? (
          <p className="text-sm">{fact.fact}</p>
        ) : (
          <Input
            autoFocus
            aria-label={m['aiMemory.edit']()}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={finish}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' && e.key !== 'Escape') return;
              cancelled.current = e.key === 'Escape';
              e.currentTarget.blur();
            }}
            className="h-8 text-sm"
          />
        )}
        <p className="text-muted-foreground text-xs">
          {from}
          {openThread && fact.threadId && (
            <>
              {' · '}
              <Link
                to={`/mail/inbox?threadId=${fact.threadId}`}
                className="text-foreground underline underline-offset-2"
              >
                {m['aiMemory.openThread']()}
              </Link>
            </>
          )}
        </p>
      </div>
      <Button
        variant="ghost"
        size="icon"
        className="text-muted-foreground size-8"
        aria-label={m['aiMemory.edit']()}
        onClick={() => setDraft(fact.fact)}
      >
        <Pencil className="size-4" />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        className="text-muted-foreground size-8"
        aria-label={m['aiMemory.forget']()}
        onClick={() => memory.forget.mutate({ keys: [fact.key] })}
      >
        <Trash2 className="size-4" />
      </Button>
    </li>
  );
}

/** Settings › AI › Memory: when the assistant remembers, beside the facts it holds. */
export function MemorySettings() {
  const { settings, save, isLoading } = useAiSettings();
  const memory = useMemory();
  const isMobile = useIsMobile();
  const [query, setQuery] = useState('');
  const [all, setAll] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [confirmForget, setConfirmForget] = useState(false);
  const found = memory.facts.filter((f) =>
    f.fact.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const shown = all || query ? found : found.slice(0, FIRST_FACTS);

  const facts = (
    <div className="space-y-2">
      <div className="relative">
        <Search className="text-muted-foreground absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2" />
        <Input
          aria-label={m['aiMemory.search']()}
          placeholder={m['aiMemory.search']()}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="bg-muted h-8 border-0 pl-8 text-sm"
        />
      </div>
      {memory.factsQuery.isLoading ? (
        <div className="text-muted-foreground flex justify-center py-6">
          <Spinner size={16} />
        </div>
      ) : memory.factsQuery.isLoadingError ? (
        <LoadFailed error={memory.factsQuery.error} onRetry={memory.factsQuery.refetch} />
      ) : memory.facts.length ? (
        <FactList facts={shown} memory={memory} openThread />
      ) : (
        <p className="text-muted-foreground py-6 text-center text-sm">{m['aiMemory.empty']()}</p>
      )}
      <div className="flex items-center justify-between gap-3 pt-2">
        {!all && !query && found.length > FIRST_FACTS ? (
          <Button variant="outline" size="sm" onClick={() => setAll(true)}>
            {m['aiMemory.showAll']({ count: found.length })}
          </Button>
        ) : (
          <span />
        )}
        {!!memory.facts.length && (
          <Button
            variant="ghost"
            size="sm"
            className="text-destructive hover:text-destructive"
            disabled={memory.forgetAll.isPending}
            onClick={() => setConfirmForget(true)}
          >
            {m['aiMemory.forgetAll']()}
          </Button>
        )}
        <Dialog open={confirmForget} onOpenChange={setConfirmForget}>
          <DialogContent showOverlay>
            <DialogHeader>
              <DialogTitle>{m['aiMemory.forgetAllConfirm']()}</DialogTitle>
            </DialogHeader>
            <DialogFooter className="mt-2">
              <DialogClose asChild>
                <Button variant="outline">{m['common.actions.cancel']()}</Button>
              </DialogClose>
              <DialogClose asChild>
                <Button variant="destructive" onClick={() => memory.forgetAll.mutate()}>
                  {m['aiMemory.forgetAll']()}
                </Button>
              </DialogClose>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </div>
  );

  return (
    <div className="grid gap-10 md:grid-cols-2">
      <div className="space-y-4">
        <div className="flex items-start gap-2.5">
          <BrandLogo size={20} alt="" className="mt-0.5" />
          <div className="space-y-0.5">
            <h3 className="text-sm font-medium">{m['aiMemory.title']()}</h3>
            <p className="text-muted-foreground text-[13px] leading-snug">
              {m['aiMemory.body']({ brand: brand.name })}
            </p>
          </div>
        </div>
        <p className="text-sm font-medium">{m['aiMemory.question']()}</p>
        <RadioGroup
          value={settings.memoryFacts}
          disabled={isLoading}
          onValueChange={(mode) =>
            save({ memoryFacts: memoryFactsMode.parse(mode) }).catch(() => {})
          }
          className="gap-2"
        >
          {memoryFactsMode.options.map((mode) => (
            <label
              key={mode}
              htmlFor={`memory-${mode}`}
              className="has-[[data-state=checked]]:border-foreground flex cursor-pointer items-start gap-3 rounded-xl border p-3.5"
            >
              <RadioGroupItem value={mode} id={`memory-${mode}`} className="mt-0.5" />
              <span className="space-y-0.5">
                <span className="block text-sm">{MODES[mode].title()}</span>
                <span className="text-muted-foreground block text-[13px] leading-snug">
                  {MODES[mode].body()}
                </span>
              </span>
            </label>
          ))}
        </RadioGroup>
        <p className="text-muted-foreground text-xs">
          {isMobile
            ? m['aiMemory.appOnly']({ brand: brand.name })
            : m['aiMemory.note']({ brand: brand.name })}
        </p>
      </div>
      {memory.supported &&
        (isMobile ? (
          <>
            <button
              type="button"
              className="flex items-center justify-between rounded-xl border px-4 py-3 text-sm"
              onClick={() => setSheet(true)}
            >
              {m['aiMemory.facts']()}
              <span className="text-muted-foreground flex items-center gap-1.5">
                {memory.factsQuery.data?.length}
                <ChevronRight className="text-foreground size-4" />
              </span>
            </button>
            <Drawer open={sheet} onOpenChange={setSheet}>
              <DrawerContent
                className="bg-panelLight dark:bg-panelDark max-h-[85vh] px-5 pb-6 shadow-2xl"
                onEscapeKeyDown={keepSheetWhileEditing}
              >
                <DrawerTitle className="py-4 text-base font-normal">
                  {m['aiMemory.facts']()}
                </DrawerTitle>
                <div className="overflow-y-auto">{facts}</div>
              </DrawerContent>
            </Drawer>
          </>
        ) : (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-medium">{m['aiMemory.facts']()}</h3>
              <span className="text-muted-foreground text-xs tabular-nums">
                {memory.factsQuery.data?.length}
              </span>
            </div>
            {facts}
          </div>
        ))}
    </div>
  );
}
