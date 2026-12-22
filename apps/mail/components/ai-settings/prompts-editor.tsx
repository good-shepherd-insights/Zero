import { PaneFooter, SectionHeader, hairline, primaryButton, subtleButton, surface } from './ui';
import { BookDashedIcon, RefreshCcwDotIcon, RotateCcwIcon, SendIcon } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTRPC } from '@/providers/query-provider';
import { EPrompts } from '../../../server/src/types';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { errorText } from '@/lib/error-text';
import { useForm } from 'react-hook-form';
import { useMemo, useState } from 'react';
import { m } from '@/paraglide/messages';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';

const initialValues = Object.fromEntries(Object.values(EPrompts).map((key) => [key, ''])) as Record<
  EPrompts,
  string
>;

const PROMPTS: {
  key: EPrompts;
  label: () => string;
  icon: typeof SendIcon;
  description: () => string;
}[] = [
  {
    key: EPrompts.Compose,
    label: m['pages.settings.ai.prompts.compose'],
    icon: SendIcon,
    description: m['pages.settings.ai.prompts.composeText'],
  },
  {
    key: EPrompts.SummarizeThread,
    label: m['pages.settings.ai.prompts.summarize'],
    icon: BookDashedIcon,
    description: m['pages.settings.ai.prompts.summarizeText'],
  },
  {
    key: EPrompts.ReSummarizeThread,
    label: m['pages.settings.ai.prompts.resummarize'],
    icon: RefreshCcwDotIcon,
    description: m['pages.settings.ai.prompts.resummarizeText'],
  },
];

/** Editor for the per-connection AI system prompts. */
export function PromptsEditor() {
  // react-hook-form changes dirtyFields in place and keeps watch stable, so the React Compiler's
  // cache never sees an edit: the counter, unsaved state and Save stayed stale. Opt this one out;
  // remove once react-hook-form's form state works under the compiler.
  'use no memo';
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { data: prompts } = useQuery(trpc.brain.getPrompts.queryOptions());
  const [active, setActive] = useState<EPrompts>(EPrompts.Compose);

  const { mutateAsync: updatePrompt, isPending: isSavingPrompt } = useMutation(
    trpc.brain.updatePrompt.mutationOptions({
      onSuccess: () => {
        toast.success(m['pages.settings.ai.prompts.updated']());
        queryClient.invalidateQueries({ queryKey: trpc.brain.getPrompts.queryKey() });
      },
      onError: (error) => {
        toast.error(errorText(error));
      },
    }),
  );

  const mappedValues = useMemo(
    () =>
      prompts
        ? (Object.fromEntries(
            Object.values(EPrompts).map((key) => [key, prompts[key].value]),
          ) as Record<EPrompts, string>)
        : initialValues,
    [prompts],
  );

  const { register, getValues, setValue, watch, resetField, formState } = useForm<
    Record<EPrompts, string>
  >({
    defaultValues: initialValues,
    values: mappedValues,
    // Saving one prompt refetches all of them; keep unsaved edits in the others.
    resetOptions: { keepDirtyValues: true },
  });

  const onSave = async () => {
    const content = getValues(active);
    const saved = await updatePrompt({ promptType: active, content }).then(
      () => true,
      () => false,
    );
    if (saved) resetField(active, { defaultValue: content });
  };

  const current = PROMPTS.find((prompt) => prompt.key === active)!;
  const value = watch(active) ?? '';
  const isDirty = !!formState.dirtyFields[active];
  const isDefault = !!prompts && value === prompts[active].default;
  const isCustomized = (key: EPrompts) => !!prompts?.[key].custom;

  return (
    <>
      <SectionHeader
        title={m['pages.settings.ai.prompts.title']()}
        description={m['pages.settings.ai.prompts.description']()}
      />

      <div
        role="tablist"
        aria-label={m['pages.settings.ai.prompts.tablist']()}
        className="flex flex-wrap gap-1.5"
      >
        {PROMPTS.map(({ key, label, icon: Icon }) => {
          const selected = key === active;
          return (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => setActive(key)}
              className={cn(
                'inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-[13px] transition-colors',
                'focus-visible:ring-primary/60 focus-visible:outline-none focus-visible:ring-1',
                selected
                  ? 'text-foreground border-hairline bg-surface dark:bg-strong'
                  : cn(
                      'text-muted-foreground hover:text-foreground hover:bg-raised bg-transparent',
                      hairline,
                    ),
              )}
            >
              <Icon className="size-3.5" />
              {label()}
              {(formState.dirtyFields[key] || isCustomized(key)) && (
                <span
                  aria-label={
                    formState.dirtyFields[key]
                      ? m['pages.settings.ai.prompts.unsavedBadge']()
                      : m['pages.settings.ai.prompts.customized']()
                  }
                  className={cn(
                    'size-1.5 rounded-full',
                    formState.dirtyFields[key] ? 'bg-warning' : 'bg-primary',
                  )}
                />
              )}
            </button>
          );
        })}
      </div>

      <div role="tabpanel" className={cn(surface, 'overflow-hidden')}>
        <div
          className={cn('flex items-center justify-between gap-3 border-b px-3.5 py-2.5', hairline)}
        >
          <p className="text-muted-foreground text-[13px] leading-snug">{current.description()}</p>
          <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
            {m['pages.settings.ai.prompts.chars']({ count: value.length.toLocaleString() })}
          </span>
        </div>
        {prompts ? (
          <textarea
            key={active}
            aria-label={m['pages.settings.ai.prompts.editorAria']({ name: current.label() })}
            spellCheck={false}
            className="text-foreground bg-surface block min-h-[300px] w-full resize-y px-3.5 py-3 font-mono text-[12.5px] leading-relaxed focus:outline-none"
            {...register(active)}
          />
        ) : (
          <div className="bg-surface space-y-2 p-3.5">
            {[92, 80, 86, 64, 74, 40].map((width) => (
              <Skeleton key={width} className="h-3" style={{ width: `${width}%` }} />
            ))}
          </div>
        )}
      </div>

      <PaneFooter hint={isDirty ? m['pages.settings.ai.unsaved']() : undefined}>
        <Button
          variant="outline"
          className={subtleButton}
          disabled={isSavingPrompt || !prompts || isDefault}
          onClick={() =>
            prompts && setValue(active, prompts[active].default, { shouldDirty: true })
          }
        >
          <RotateCcwIcon className="size-3.5" />
          {m['pages.settings.ai.prompts.reset']()}
        </Button>
        {isDirty && (
          <Button
            variant="ghost"
            className="h-8 rounded-lg px-3 text-[13px] font-normal"
            disabled={isSavingPrompt}
            onClick={() => resetField(active)}
          >
            {m['pages.settings.ai.discard']()}
          </Button>
        )}
        <Button
          className={primaryButton}
          disabled={isSavingPrompt || !prompts || !isDirty}
          onClick={onSave}
        >
          {isSavingPrompt
            ? m['pages.settings.ai.prompts.saving']()
            : m['pages.settings.ai.prompts.save']()}
        </Button>
      </PaneFooter>
    </>
  );
}
