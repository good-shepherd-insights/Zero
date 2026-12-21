import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover';
import { useMutation, useQueryClient, useQuery } from '@tanstack/react-query';
import { SettingsCard } from '@/components/settings/settings-card';
import type { CategorySetting } from '@/hooks/use-categories';
import { useState, useEffect, useCallback } from 'react';
import { useTRPC } from '@/providers/query-provider';
import { useSettings } from '@/hooks/use-settings';
import { Switch } from '@/components/ui/switch';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { toast } from 'sonner';

import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import { Sparkles } from '@/components/icons/icons';
import { Loader, GripVertical } from 'lucide-react';
import type { DragEndEvent } from '@dnd-kit/core';
import { useSortable } from '@dnd-kit/sortable';
import { Badge } from '@/components/ui/badge';
import { brand } from '@zero/server/brand';
import { m } from '@/paraglide/messages';
import { CSS } from '@dnd-kit/utilities';
import {} from '@/components/ui/select';
import React from 'react';

interface SortableCategoryItemProps {
  cat: CategorySetting;
  isActiveAi: boolean;
  promptValue: string;
  setPromptValue: (val: string) => void;
  setActiveAiCat: (id: string | null) => void;
  isGeneratingQuery: boolean;
  generateSearchQuery: (params: { query: string }) => Promise<{ query: string }>;
  handleFieldChange: (
    id: string,
    field: keyof CategorySetting,
    value: string | number | boolean,
  ) => void;
  toggleDefault: (id: string) => void;
}

const SortableCategoryItem = React.memo(function SortableCategoryItem({
  cat,
  isActiveAi,
  promptValue,
  setPromptValue,
  setActiveAiCat,
  isGeneratingQuery,
  generateSearchQuery,
  handleFieldChange,
  toggleDefault,
}: SortableCategoryItemProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: cat.id,
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`border-border bg-card rounded-lg border p-4 shadow-sm ${
        isDragging ? 'scale-95 opacity-50' : ''
      }`}
    >
      <div className="mb-2 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div
            {...attributes}
            {...listeners}
            className="hover:bg-muted/50 cursor-grab rounded p-1 transition-colors active:cursor-grabbing"
            aria-label={m['pages.settings.categories.dragToReorder']()}
          >
            <GripVertical className="text-muted-foreground h-4 w-4" />
          </div>
          <Badge variant="outline" className="bg-background text-xs font-normal">
            {cat.id}
          </Badge>
          {cat.isDefault && (
            <Badge className="border-primary bg-primary/10 text-primary text-xs">
              {m['pages.settings.categories.default']()}
            </Badge>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Switch
            id={`default-${cat.id}`}
            checked={!!cat.isDefault}
            onCheckedChange={() => toggleDefault(cat.id)}
          />
          <Label htmlFor={`default-${cat.id}`} className="cursor-pointer text-xs font-normal">
            {m['pages.settings.categories.setDefault']()}
          </Label>
        </div>
      </div>

      <div className="grid grid-cols-12 items-start gap-4">
        <div className="col-span-12 sm:col-span-6">
          <Label className="mb-1.5 block text-xs">
            {m['pages.settings.categories.displayName']()}
          </Label>
          <Input
            className="h-8 text-sm"
            value={cat.name}
            onChange={(e) => handleFieldChange(cat.id, 'name', e.target.value)}
          />
        </div>

        <div className="col-span-12 sm:col-span-6">
          <Label className="mb-1.5 block text-xs">
            {m['pages.settings.categories.searchQuery']()}
          </Label>
          <div className="relative">
            <Input
              className="h-8 pr-8 font-mono text-sm"
              value={cat.searchValue}
              onChange={(e) => handleFieldChange(cat.id, 'searchValue', e.target.value)}
            />

            <Popover
              open={isActiveAi}
              onOpenChange={(open) => {
                if (open) {
                  setActiveAiCat(cat.id);
                } else {
                  setActiveAiCat(null);
                }
              }}
            >
              <PopoverTrigger asChild>
                <button
                  type="button"
                  className="bg-background hover:bg-secondary absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-1"
                  aria-label={m['pages.settings.categories.generateAria']()}
                >
                  {isGeneratingQuery && isActiveAi ? (
                    <Loader className="h-3 w-3 animate-spin" />
                  ) : (
                    <Sparkles className="fill-ai h-3 w-3" />
                  )}
                </button>
              </PopoverTrigger>
              <PopoverContent className="w-80 space-y-3 p-3" sideOffset={4} align="end">
                <div className="space-y-1">
                  <Label className="text-xs">{m['pages.settings.categories.naturalQuery']()}</Label>
                  <Input
                    className="h-8 text-sm"
                    placeholder={m['pages.settings.categories.describePlaceholder']()}
                    value={promptValue}
                    onChange={(e) => setPromptValue(e.target.value)}
                  />
                </div>
                <div className="text-muted-foreground text-xs">
                  Example: &quot;emails that mention quarterly reports&quot;
                </div>
                <Button
                  size="sm"
                  className="w-full"
                  disabled={!promptValue.trim() || isGeneratingQuery}
                  onClick={async () => {
                    const prompt = promptValue.trim();
                    if (!prompt) return;
                    try {
                      const res = await generateSearchQuery({ query: prompt });
                      handleFieldChange(cat.id, 'searchValue', res.query);
                      toast.success(m['pages.settings.categories.generated']());
                      setActiveAiCat(null);
                    } catch (err) {
                      console.error(err);
                      toast.error(m['pages.settings.categories.generateFailed']());
                    }
                  }}
                >
                  {isGeneratingQuery && isActiveAi ? (
                    <Loader className="mr-1 h-3 w-3 animate-spin" />
                  ) : (
                    <Sparkles className="mr-1 h-3 w-3 fill-current" />
                  )}
                  {m['pages.settings.categories.generate']()}
                </Button>
              </PopoverContent>
            </Popover>
          </div>
        </div>
      </div>
    </div>
  );
});

export default function CategoriesSettingsPage() {
  const { data } = useSettings();
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { mutateAsync: saveUserSettings, isPending } = useMutation(
    trpc.settings.save.mutationOptions(),
  );

  const { mutateAsync: generateSearchQuery, isPending: isGeneratingQuery } = useMutation(
    trpc.ai.generateSearchQuery.mutationOptions(),
  );

  const { data: defaultMailCategories = [] } = useQuery(
    trpc.categories.defaults.queryOptions(void 0, { staleTime: Infinity }),
  );

  const [categories, setCategories] = useState<CategorySetting[]>([]);
  const [activeAiCat, setActiveAiCat] = useState<string | null>(null);
  const [promptValues, setPromptValues] = useState<Record<string, string>>({});

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 8 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  const toggleDefault = useCallback((id: string) => {
    setCategories((prev) =>
      prev.map((c) => ({ ...c, isDefault: c.id === id ? !c.isDefault : false })),
    );
  }, []);

  useEffect(() => {
    if (!defaultMailCategories.length) return;

    const stored = data?.settings?.categories ?? [];

    const merged = defaultMailCategories.map((def) => {
      const override = stored.find((c: { id: string }) => c.id === def.id);
      return override ? { ...def, ...override } : def;
    });

    setCategories(merged.sort((a, b) => a.order - b.order));
  }, [data, defaultMailCategories]);

  const handleFieldChange = (
    id: string,
    field: keyof CategorySetting,
    value: string | number | boolean,
  ) => {
    setCategories((prev) => prev.map((cat) => (cat.id === id ? { ...cat, [field]: value } : cat)));
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;

    if (!over || active.id === over.id) {
      return;
    }

    setCategories((prev) => {
      const oldIndex = prev.findIndex((cat) => cat.id === active.id);
      const newIndex = prev.findIndex((cat) => cat.id === over.id);

      const reorderedCategories = arrayMove(prev, oldIndex, newIndex);

      return reorderedCategories.map((cat, index) => ({
        ...cat,
        order: index,
      }));
    });
  };

  const handleSave = async () => {
    if (categories.filter((c) => c.isDefault).length !== 1) {
      toast.error(m['pages.settings.categories.oneDefault']());
      return;
    }

    const sortedCategories = categories.map((cat, index) => ({
      ...cat,
      order: index,
    }));

    try {
      await saveUserSettings({ categories: sortedCategories });
      queryClient.setQueryData(trpc.settings.get.queryKey(), (updater) => {
        if (!updater) return;
        return {
          settings: { ...updater.settings, categories: sortedCategories },
        };
      });
      setCategories(sortedCategories);
      toast.success(m['pages.settings.categories.saved']());
    } catch (e) {
      console.error(e);
      toast.error(m['pages.settings.categories.saveFailed']());
    }
  };

  if (!categories.length) {
    return <div className="text-muted-foreground p-6">{m['common.actions.loading']()}</div>;
  }

  return (
    <div className="mx-auto grid max-w-[900px] gap-6">
      <SettingsCard
        title={m['pages.settings.categories.title']()}
        description={m['pages.settings.categories.description']({ brand: brand.name })}
        footer={
          <div className="px-6">
            <Button type="button" disabled={isPending} onClick={handleSave}>
              {isPending ? m['common.actions.saving']() : m['common.actions.saveChanges']()}
            </Button>
          </div>
        }
      >
        <div className="space-y-4 px-6">
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={handleDragEnd}
          >
            <SortableContext
              items={categories.map((cat) => cat.id)}
              strategy={verticalListSortingStrategy}
            >
              {categories.map((cat) => (
                <SortableCategoryItem
                  key={cat.id}
                  cat={cat}
                  isActiveAi={activeAiCat === cat.id}
                  promptValue={promptValues[cat.id] ?? ''}
                  setPromptValue={(val) => setPromptValues((prev) => ({ ...prev, [cat.id]: val }))}
                  setActiveAiCat={setActiveAiCat}
                  isGeneratingQuery={isGeneratingQuery}
                  generateSearchQuery={generateSearchQuery}
                  handleFieldChange={handleFieldChange}
                  toggleDefault={toggleDefault}
                />
              ))}
            </SortableContext>
          </DndContext>
        </div>
      </SettingsCard>
    </div>
  );
}
