import {
  AiSettingsLayoutContext,
  useAiSettingsLayout,
  IconTile,
  PaneFooter,
  SectionHeader,
  field,
  hairline,
  primaryButton,
  subtleButton,
  surface,
  type AiSettingsLayout,
} from './ui';
import {
  Ban,
  Brain,
  BrainCircuit,
  FileText,
  ListChecks,
  PenLine,
  Plus,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Tag,
  Tags,
  Trash2,
  Zap,
} from 'lucide-react';
import { MAX_AI_LABELS, aiSettingsSchema, type AiSettings } from '@zero/server/schemas';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { useNavigate, useSearchParams } from 'react-router';
import { defaultLabels } from '../../../server/src/types';
import { useAiSettings } from '@/hooks/use-ai-settings';
import { Textarea } from '@/components/ui/textarea';
import { Skeleton } from '@/components/ui/skeleton';
import { Checkbox } from '@/components/ui/checkbox';
import { AiSharingSettings } from '../ai-sharing';
import { useBilling } from '@/hooks/use-billing';
import { PromptsEditor } from './prompts-editor';
import { Switch } from '@/components/ui/switch';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { MemorySettings } from '../ai-memory';
import { useEffect, useState } from 'react';
import { brand } from '@zero/server/brand';
import { m } from '@/paraglide/messages';
import { useQueryState } from 'nuqs';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';

type AiLabel = NonNullable<AiSettings['labels']>[number];

const SECTIONS = [
  { value: 'features', label: m['pages.settings.ai.sections.features'], icon: Zap },
  { value: 'memory', label: m['aiMemory.title'], icon: Brain },
  { value: 'labels', label: m['pages.settings.ai.sections.labels'], icon: Tags },
  { value: 'prompts', label: m['pages.settings.ai.sections.prompts'], icon: FileText },
] as const;

/**
 * AI settings: background features, plan usage, auto-label list and prompts.
 * `dialog` renders a side nav with a scrolling pane; `page` renders inline tabs.
 */
export function AiSettingsPanel({ layout = 'page' }: { layout?: AiSettingsLayout }) {
  const isDialog = layout === 'dialog';
  const { settings } = useAiSettings();
  // A link may open a section, e.g. Settings › AI › Memory from a thread.
  const [params] = useSearchParams();
  const [tab, setTab] = useState(params.get('tab') ?? 'features');
  // With AI off only the master switch matters, so the other sections lock.
  const activeTab = settings.disabled ? 'features' : tab;

  return (
    <AiSettingsLayoutContext.Provider value={layout}>
      <Tabs
        value={activeTab}
        onValueChange={setTab}
        orientation={isDialog ? 'vertical' : 'horizontal'}
        className={cn('w-full', isDialog && 'flex min-h-0 flex-1 flex-col md:flex-row')}
      >
        <TabsList
          className={cn(
            'h-auto shrink-0 justify-start gap-1 rounded-none bg-transparent p-0',
            isDialog
              ? cn(
                  'overflow-x-auto border-b px-3 py-2 md:w-48 md:flex-col md:items-stretch md:border-b-0 md:border-r md:p-3',
                  hairline,
                )
              : cn('w-full flex-wrap border-b pb-2', hairline),
          )}
        >
          {SECTIONS.map(({ value, label, icon: Icon }) => (
            <TabsTrigger
              key={value}
              value={value}
              disabled={settings.disabled && value !== 'features'}
              className={cn(
                'text-muted-foreground hover:text-foreground h-8 justify-start gap-2 rounded-lg px-2.5 text-[13px] font-normal',
                'data-[state=active]:text-foreground data-[state=active]:bg-raised dark:data-[state=active]:bg-raised data-[state=active]:shadow-none',
                'hover:bg-raised',
              )}
            >
              <Icon className="size-4" />
              {label()}
            </TabsTrigger>
          ))}
        </TabsList>

        <div className={cn(isDialog && 'min-h-0 flex-1 overflow-y-auto')}>
          <TabsContent value="features" className={paneClass(isDialog)}>
            <FeaturesPane />
          </TabsContent>
          <TabsContent value="memory" className={paneClass(isDialog)}>
            <MemorySettings />
          </TabsContent>
          <TabsContent value="labels" className={paneClass(isDialog)}>
            <LabelListEditor />
          </TabsContent>
          <TabsContent value="prompts" className={paneClass(isDialog)}>
            <PromptsEditor />
          </TabsContent>
        </div>
      </Tabs>
    </AiSettingsLayoutContext.Provider>
  );
}

const paneClass = (isDialog: boolean) =>
  cn('mt-0 space-y-5 focus-visible:ring-0 focus-visible:ring-offset-0', isDialog ? 'p-5' : 'pt-5');

/* -------------------------------------------------------------------------- */
/*                                  Features                                  */
/* -------------------------------------------------------------------------- */

function FeaturesPane() {
  const { settings } = useAiSettings();
  return (
    <>
      <DisableAiCheckbox />
      {settings.disabled ? null : (
        <>
          <PlanStatus />
          <div className="space-y-3">
            <SectionHeader
              title={m['pages.settings.ai.background.title']()}
              description={m['pages.settings.ai.background.description']()}
            />
            <FeatureToggles />
          </div>
          <AiSharingSettings />
          <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
            <ShieldCheck className="size-3.5 shrink-0" />
            {m['pages.settings.ai.background.never']()}
          </p>
        </>
      )}
    </>
  );
}

const DISABLED_FEATURES = [
  { id: 'chat', text: () => m['pages.settings.ai.disabledList.chat']({ brand: brand.name }) },
  { id: 'compose', text: m['pages.settings.ai.disabledList.compose'] },
  { id: 'search', text: m['pages.settings.ai.disabledList.search'] },
  { id: 'summaries', text: m['pages.settings.ai.disabledList.summaries'] },
  { id: 'background', text: m['pages.settings.ai.disabledList.background'] },
];

/** Master switch: turns off every AI feature in the app and on the server. */
function DisableAiCheckbox() {
  const { settings, save, isLoading } = useAiSettings();
  const layout = useAiSettingsLayout();
  const navigate = useNavigate();
  const disabled = settings.disabled;

  const onChange = async (checked: boolean) => {
    try {
      await save({ disabled: checked });
    } catch {
      return;
    }
    if (!checked) {
      toast.success(m['pages.settings.ai.toggle.on']());
    } else if (layout === 'dialog') {
      // The dialog lives in the AI sidebar, which disappears with AI off.
      toast.success(m['pages.settings.ai.toggle.off'](), {
        description: m['pages.settings.ai.toggle.offHint'](),
        action: {
          label: m['pages.settings.ai.toggle.openSettings'](),
          onClick: () => navigate('/settings/ai'),
        },
      });
    } else {
      toast.success(m['pages.settings.ai.toggle.off']());
    }
  };

  return (
    <div
      className={cn(
        surface,
        'p-4 transition-colors',
        disabled && 'border-destructive/30 bg-destructive/[0.04]',
      )}
    >
      <div className="flex items-start gap-3">
        <Checkbox
          id="ai-disabled"
          checked={disabled}
          disabled={isLoading}
          onCheckedChange={(checked) => onChange(checked === true)}
          className={cn(
            'border-hairline mt-0.5 rounded-[4px]',
            'data-[state=checked]:border-destructive data-[state=checked]:bg-destructive data-[state=checked]:text-destructive-foreground',
            '[&_svg]:size-3',
          )}
        />
        <div className="min-w-0 flex-1 space-y-0.5">
          <Label htmlFor="ai-disabled" className="cursor-pointer text-sm font-medium">
            {m['pages.settings.ai.toggle.label']()}
          </Label>
          <p className="text-muted-foreground text-[13px] leading-snug">
            {disabled
              ? m['pages.settings.ai.toggle.offText']({ brand: brand.name })
              : m['pages.settings.ai.toggle.onText']({ brand: brand.name })}
          </p>
        </div>
      </div>
      {disabled && (
        <ul className="text-muted-foreground mt-3 grid gap-1.5 pl-7 text-[13px] sm:grid-cols-2">
          {DISABLED_FEATURES.map(({ id, text }) => (
            <li key={id} className="flex items-center gap-1.5">
              <Ban className="text-destructive/70 size-3 shrink-0" />
              {text()}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function PlanStatus() {
  const { brainActivity, isLoading } = useBilling();
  const [, setPricingDialog] = useQueryState('pricingDialog');

  if (isLoading) return <Skeleton className="h-[72px] w-full rounded-xl" />;

  if (!brainActivity.enabled) {
    const exhausted = brainActivity.total > 0 && brainActivity.remaining <= 0;
    return (
      <div className="border-ai/25 bg-ai/[0.06] flex items-center gap-3 rounded-xl border p-4">
        <div className="bg-ai text-ai-foreground flex size-8 shrink-0 items-center justify-center rounded-lg">
          <Sparkles className="size-4" />
        </div>
        <div className="min-w-0 flex-1 space-y-0.5">
          <p className="text-sm font-medium">
            {exhausted
              ? m['pages.settings.ai.plan.outTitle']()
              : m['pages.settings.ai.plan.proTitle']()}
          </p>
          <p className="text-muted-foreground text-[13px] leading-snug">
            {exhausted
              ? m['pages.settings.ai.plan.outText']()
              : m['pages.settings.ai.plan.proText']()}
          </p>
        </div>
        <Button
          size="xs"
          className="bg-ai text-ai-foreground hover:bg-ai/90 h-8 shrink-0 rounded-lg px-3 text-[13px]"
          onClick={() => setPricingDialog('true')}
        >
          {m['pages.settings.ai.plan.upgrade']()}
        </Button>
      </div>
    );
  }

  const { usage, total, unlimited } = brainActivity;
  const percent = total > 0 ? Math.min(100, Math.round((usage / total) * 100)) : 0;

  return (
    <div className={cn(surface, 'space-y-3 p-4')}>
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <BrainCircuit className="text-iconLight dark:text-iconDark size-4" />
          <p className="text-sm font-medium">{m['pages.settings.ai.plan.runs']()}</p>
        </div>
        <p className="text-muted-foreground text-[13px] tabular-nums">
          {unlimited ? (
            <span className="bg-ai/10 text-ai rounded-md px-1.5 py-0.5 text-xs font-medium">
              {m['pages.settings.ai.plan.unlimited']()}
            </span>
          ) : (
            <>
              <span className="text-foreground font-medium">{usage}</span> / {total}
            </>
          )}
        </p>
      </div>
      {!unlimited && (
        <div className="bg-raised h-1.5 w-full overflow-hidden rounded-full">
          <div
            className={cn(
              'h-full rounded-full transition-[width]',
              percent >= 90 ? 'bg-warning' : 'bg-primary',
            )}
            style={{ width: `${percent}%` }}
          />
        </div>
      )}
    </div>
  );
}

const FEATURES: {
  key: 'summaries' | 'autoLabels' | 'replyDrafts';
  title: () => string;
  body: () => string;
  icon: typeof Zap;
}[] = [
  {
    key: 'summaries',
    title: m['pages.settings.ai.features.summaries'],
    body: m['pages.settings.ai.features.summariesBody'],
    icon: ListChecks,
  },
  {
    key: 'autoLabels',
    title: m['pages.settings.ai.sections.labels'],
    body: m['pages.settings.ai.features.autoLabelsBody'],
    icon: Tag,
  },
  {
    key: 'replyDrafts',
    title: m['pages.settings.ai.features.replyDrafts'],
    body: m['pages.settings.ai.features.replyDraftsBody'],
    icon: PenLine,
  },
];

function FeatureToggles() {
  const { settings, save, isLoading } = useAiSettings();
  return (
    <div className={cn(surface, 'divide-hairline divide-y')}>
      {FEATURES.map(({ key, title, body, icon: Icon }) => (
        <div key={key} className="flex items-center gap-3 px-4 py-3">
          <IconTile>
            <Icon />
          </IconTile>
          <div className="min-w-0 flex-1 space-y-0.5">
            <Label htmlFor={`ai-${key}`} className="cursor-pointer text-sm font-medium">
              {title()}
            </Label>
            <p className="text-muted-foreground text-[13px] leading-snug">{body()}</p>
          </div>
          <Switch
            id={`ai-${key}`}
            disabled={isLoading}
            checked={settings[key]}
            onCheckedChange={(checked) => save({ [key]: checked }).catch(() => {})}
          />
        </div>
      ))}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*                                 Auto labels                                */
/* -------------------------------------------------------------------------- */

const LABEL_MODES = [
  {
    value: 'learned',
    title: m['pages.settings.ai.labels.learned'],
    body: () => m['pages.settings.ai.labels.learnedBody']({ brand: brand.name }),
  },
  {
    value: 'custom',
    title: m['pages.settings.ai.labels.custom'],
    body: m['pages.settings.ai.labels.customBody'],
  },
] as const;

// Client-only row identity so removing a row doesn't shift DOM/focus onto its neighbour.
type LabelRow = AiLabel & { rowId: string };

const toRows = (source: readonly AiLabel[]): LabelRow[] =>
  source.map(({ name, usecase }) => ({ name, usecase, rowId: crypto.randomUUID() }));
const fromRows = (rows: readonly AiLabel[]): AiLabel[] =>
  rows.map(({ name, usecase }) => ({ name, usecase }));
const cloneDefaults = () => toRows(defaultLabels);

function LabelListEditor() {
  const { settings, save, isSaving } = useAiSettings();
  const storedMode = settings.labels ? 'custom' : 'learned';
  const storedKey = JSON.stringify(settings.labels ?? null);

  const [mode, setMode] = useState<'learned' | 'custom'>(storedMode);
  const [labels, setLabels] = useState<LabelRow[]>(() =>
    settings.labels ? toRows(settings.labels) : cloneDefaults(),
  );

  const resetToStored = () => {
    setMode(storedMode);
    setLabels(settings.labels ? toRows(settings.labels) : cloneDefaults());
  };

  // Re-sync only when the stored list changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(resetToStored, [storedKey]);

  const isDirty =
    mode !== storedMode ||
    (mode === 'custom' &&
      JSON.stringify(fromRows(labels)) !==
        JSON.stringify(settings.labels ? fromRows(settings.labels) : null));

  const update = (rowId: string, patch: Partial<AiLabel>) =>
    setLabels((current) =>
      current.map((label) => (label.rowId === rowId ? { ...label, ...patch } : label)),
    );

  const onSave = async () => {
    if (mode === 'learned') {
      await save({ labels: undefined }).catch(() => {});
      toast.success(m['pages.settings.ai.labels.learnedSaved']());
      return;
    }
    const cleaned = labels
      .map((label) => ({ name: label.name.trim(), usecase: label.usecase.trim() }))
      .filter((label) => label.name);
    const parsed = aiSettingsSchema.shape.labels.safeParse(cleaned);
    if (!parsed.success || !cleaned.length) {
      toast.error(
        cleaned.length
          ? (parsed.error?.issues[0]?.message ?? m['pages.settings.ai.labels.invalid']())
          : m['pages.settings.ai.labels.addOne'](),
      );
      return;
    }
    await save({ labels: parsed.data }).catch(() => {});
    toast.success(m['pages.settings.ai.labels.saved']());
  };

  return (
    <>
      {!settings.autoLabels && (
        <div className={cn(surface, 'flex items-center justify-between gap-3 px-4 py-3')}>
          <p className="text-muted-foreground text-[13px] leading-snug">
            {m['pages.settings.ai.labels.off']()}
          </p>
          <Button
            variant="outline"
            className={cn(subtleButton, 'shrink-0')}
            onClick={() => save({ autoLabels: true }).catch(() => {})}
          >
            {m['pages.settings.ai.labels.turnOn']()}
          </Button>
        </div>
      )}

      <div className="space-y-3">
        <SectionHeader
          title={m['pages.settings.ai.labels.source']()}
          description={m['pages.settings.ai.labels.sourceText']()}
        />
        <RadioGroup
          value={mode}
          onValueChange={(value) => setMode(value as 'learned' | 'custom')}
          className="grid gap-2 sm:grid-cols-2"
        >
          {LABEL_MODES.map((option) => (
            <label
              key={option.value}
              htmlFor={`ai-labels-${option.value}`}
              className={cn(
                surface,
                'flex cursor-pointer items-start gap-3 p-3.5 transition-colors',
                'hover:border-hairline',
                'has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-primary/[0.04]',
              )}
            >
              <RadioGroupItem
                value={option.value}
                id={`ai-labels-${option.value}`}
                className="border-hairline text-primary data-[state=checked]:border-primary mt-0.5"
              />
              <span className="space-y-0.5">
                <span className="block text-sm font-medium">{option.title()}</span>
                <span className="text-muted-foreground block text-[13px] leading-snug">
                  {option.body()}
                </span>
              </span>
            </label>
          ))}
        </RadioGroup>
      </div>

      {mode === 'custom' && (
        <div className="space-y-3">
          <SectionHeader
            title={m['pages.settings.labels.title']()}
            description={m['pages.settings.ai.labels.listText']({ brand: brand.name })}
            action={
              <span className="text-muted-foreground text-xs tabular-nums">
                {labels.length} / {MAX_AI_LABELS}
              </span>
            }
          />
          <div className={cn(surface, 'overflow-hidden')}>
            <div
              className={cn(
                'text-muted-foreground hidden grid-cols-[10rem_1fr_2rem] gap-2 border-b px-3 py-2 text-xs font-medium sm:grid',
                hairline,
              )}
            >
              <span>{m['pages.settings.ai.labels.name']()}</span>
              <span>{m['pages.settings.ai.labels.when']()}</span>
              <span className="sr-only">{m['pages.settings.ai.labels.actions']()}</span>
            </div>
            {labels.length === 0 ? (
              <p className="text-muted-foreground px-3 py-6 text-center text-[13px]">
                {m['pages.settings.ai.labels.none']()}
              </p>
            ) : (
              <div className="divide-hairline divide-y">
                {labels.map((label) => (
                  <div
                    key={label.rowId}
                    className="group grid grid-cols-[1fr_2rem] items-start gap-2 px-3 py-2 sm:grid-cols-[10rem_1fr_2rem]"
                  >
                    <Input
                      aria-label={m['pages.settings.ai.labels.nameAria']()}
                      placeholder={m['pages.settings.ai.labels.namePlaceholder']()}
                      className={cn(field, 'h-8 px-2.5')}
                      maxLength={60}
                      value={label.name}
                      onChange={(event) => update(label.rowId, { name: event.target.value })}
                    />
                    <Textarea
                      aria-label={m['pages.settings.ai.labels.when']()}
                      placeholder={m['pages.settings.ai.labels.whenPlaceholder']()}
                      className={cn(
                        field,
                        'col-start-1 row-start-2 min-h-8 resize-none px-2.5 py-1.5 sm:col-start-auto sm:row-start-auto',
                      )}
                      rows={1}
                      maxLength={300}
                      value={label.usecase}
                      onChange={(event) => update(label.rowId, { usecase: event.target.value })}
                    />
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Remove ${label.name || 'label'}`}
                      className="text-iconLight dark:text-iconDark hover:text-destructive size-8 rounded-lg sm:opacity-60 sm:group-hover:opacity-100"
                      onClick={() =>
                        setLabels((current) => current.filter((row) => row.rowId !== label.rowId))
                      }
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                ))}
              </div>
            )}
            <div className={cn('flex items-center gap-2 border-t px-3 py-2', hairline)}>
              <Button
                variant="outline"
                className={subtleButton}
                disabled={labels.length >= MAX_AI_LABELS}
                onClick={() =>
                  setLabels((current) => [
                    ...current,
                    { name: '', usecase: '', rowId: crypto.randomUUID() },
                  ])
                }
              >
                <Plus className="size-3.5" /> {m['pages.settings.ai.labels.add']()}
              </Button>
              <Button
                variant="ghost"
                className="text-muted-foreground h-8 rounded-lg px-2.5 text-[13px] font-normal"
                onClick={() => setLabels(cloneDefaults())}
              >
                <RotateCcw className="size-3.5" /> {m['pages.settings.ai.labels.resetDefaults']()}
              </Button>
            </div>
          </div>
        </div>
      )}

      <PaneFooter hint={isDirty ? m['pages.settings.ai.unsaved']() : undefined}>
        {isDirty && (
          <Button
            variant="ghost"
            className="h-8 rounded-lg px-3 text-[13px] font-normal"
            onClick={resetToStored}
            disabled={isSaving}
          >
            {m['pages.settings.ai.discard']()}
          </Button>
        )}
        <Button className={primaryButton} onClick={onSave} disabled={isSaving || !isDirty}>
          {isSaving ? m['common.actions.saving']() : m['common.actions.saveChanges']()}
        </Button>
      </PaneFooter>
    </>
  );
}
