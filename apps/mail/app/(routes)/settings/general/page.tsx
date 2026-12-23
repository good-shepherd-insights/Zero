import {
  SettingsGroup,
  field as field_,
  primaryButton,
  rowClass,
  rowDescription,
  rowTitle,
  selectTrigger,
} from '@/components/settings/settings-ui';
import {
  Select,
  SelectArrow,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
} from '@/components/ui/form';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { DEFAULT_MAIL_LAYOUT, mailLayouts } from '@/lib/mail-layouts';
import { useForm, type ControllerRenderProps } from 'react-hook-form';
import { SettingsCard } from '@/components/settings/settings-card';
import { useEmailAliases } from '@/hooks/use-email-aliases';
import { getLocale, setLocale } from '@/paraglide/runtime';
import { useState, useEffect, useMemo, memo } from 'react';
import { userSettingsSchema } from '@zero/server/schemas';
import { locales } from '@/project.inlang/settings.json';
import { ScrollArea } from '@/components/ui/scroll-area';
import { zodResolver } from '@hookform/resolvers/zod';
import { getBrowserTimezone } from '@/lib/timezones';
import { Globe, Clock, Mail } from 'lucide-react';

import { useSaveSettings, useSettings } from '@/hooks/use-settings';
import { locales as localesData } from '@/locales';
import { Switch } from '@/components/ui/switch';
import { Button } from '@/components/ui/button';
// import { useRevalidator } from 'react-router';
import { m } from '@/paraglide/messages';
import outbox from '@zero/server/outbox';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import * as z from 'zod';

const timezoneLabel = (timezone: string) =>
  timezone || m['pages.settings.general.deviceTime']({ timezone: getBrowserTimezone() });

/** Only what this page shows is saved, so it never puts back an old value of anything else. */
const generalSchema = userSettingsSchema.pick({
  language: true,
  timezone: true,
  defaultEmailAlias: true,
  autoRead: true,
  animations: true,
  mailLayout: true,
  undoSeconds: true,
});

const TimezoneSelect = memo(
  ({ field }: { field: ControllerRenderProps<z.input<typeof generalSchema>, 'timezone'> }) => {
    const [open, setOpen] = useState(false);
    const [timezoneSearch, setTimezoneSearch] = useState('');

    // Device time ('') first: it follows the browser, so travelling users keep local times.
    const timezones = useMemo(() => ['', ...Intl.supportedValuesOf('timeZone')], []);

    const filteredTimezones = useMemo(() => {
      if (!timezoneSearch) return timezones;
      return timezones.filter((timezone) =>
        timezoneLabel(timezone).toLowerCase().includes(timezoneSearch.toLowerCase()),
      );
    }, [timezones, timezoneSearch]);

    return (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <FormControl>
            <Button
              variant="outline"
              role="combobox"
              aria-expanded={open}
              className={cn(
                selectTrigger,
                'flex items-center justify-start gap-2 px-3 font-normal',
              )}
            >
              <Clock className="text-iconLight dark:text-iconDark shrink-0" />
              <span className="truncate">{timezoneLabel(field.value)}</span>
              <SelectArrow className="ml-auto" />
            </Button>
          </FormControl>
        </PopoverTrigger>
        <PopoverContent className="w-[280px] rounded-xl p-0" align="end">
          <div className="p-2">
            <input
              className={cn(field_, 'flex h-8 w-full border px-2.5 text-[13px] outline-none')}
              placeholder={m['pages.settings.general.selectTimezone']()}
              value={timezoneSearch}
              onChange={(e) => setTimezoneSearch(e.target.value)}
            />
          </div>
          <ScrollArea className="h-[300px]">
            <div className="p-1">
              {filteredTimezones.length === 0 && (
                <div className="text-muted-foreground p-2 text-center text-[13px]">
                  {m['pages.settings.general.noResultsFound']()}
                </div>
              )}
              {filteredTimezones.map((timezone) => (
                <div
                  key={timezone}
                  className={cn(
                    'relative flex h-8 cursor-pointer select-none items-center rounded-lg px-2 text-[13px] outline-none',
                    field.value === timezone ? 'bg-raised' : 'hover:bg-raised',
                  )}
                  onClick={() => {
                    field.onChange(timezone);
                    setOpen(false);
                  }}
                >
                  {timezoneLabel(timezone)}
                </div>
              ))}
            </div>
          </ScrollArea>
        </PopoverContent>
      </Popover>
    );
  },
);

TimezoneSelect.displayName = 'TimezoneSelect';

function SwitchRow({
  title,
  description,
  checked,
  onCheckedChange,
}: {
  title: string;
  description: string;
  checked?: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <FormItem className={rowClass}>
      <div className="min-w-0 flex-1 space-y-0.5">
        <FormLabel className={rowTitle}>{title}</FormLabel>
        <FormDescription className={rowDescription}>{description}</FormDescription>
      </div>
      <FormControl>
        <Switch checked={!!checked} onCheckedChange={onCheckedChange} />
      </FormControl>
    </FormItem>
  );
}

export default function GeneralPage() {
  const [isSaving, setIsSaving] = useState(false);
  const locale = getLocale();

  const { data } = useSettings();
  const { data: aliases } = useEmailAliases();
  const { mutateAsync: saveUserSettings } = useSaveSettings();
  //   const { mutateAsync: setLocaleCookie } = useMutation(
  //     trpc.cookiePreferences.setLocaleCookie.mutationOptions(),
  //   );
  //   const { revalidate } = useRevalidator();

  const form = useForm<z.input<typeof generalSchema>, unknown, z.output<typeof generalSchema>>({
    resolver: zodResolver(generalSchema),
    defaultValues: {
      language: locale,
      timezone: '',
      defaultEmailAlias: '',
      animations: false,
      mailLayout: DEFAULT_MAIL_LAYOUT,
    },
  });

  useEffect(() => {
    if (data?.settings) {
      form.reset(data.settings);
      setLocale(data.settings.language as Parameters<typeof setLocale>[0]);
    }
  }, [form, data?.settings]);

  // The list is this mailbox's addresses; a saved default from another mailbox (or none)
  // shows this mailbox's primary. Runs after the reset above, which would otherwise undo it.
  useEffect(() => {
    const saved = data?.settings?.defaultEmailAlias;
    if (!aliases?.length || aliases.some((alias) => alias.email === saved)) return;
    const primaryAlias = aliases.find((alias) => alias.primary) ?? aliases[0];
    form.setValue('defaultEmailAlias', primaryAlias.email);
  }, [aliases, data?.settings, form]);

  const notSaved = () => toast.error(m['common.settings.failedToSave']());
  async function onSubmit(values: z.infer<typeof generalSchema>) {
    setIsSaving(true);
    try {
      await saveUserSettings(values);
      toast.success(m['common.settings.saved']());
    } catch (error) {
      console.error(error);
      notSaved();
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <SettingsCard
      title={m['pages.settings.general.title']()}
      description={m['pages.settings.general.description']()}
      footer={
        <Button type="submit" form="general-form" disabled={isSaving} className={primaryButton}>
          {isSaving ? m['common.actions.saving']() : m['common.actions.saveChanges']()}
        </Button>
      }
    >
      <Form {...form}>
        <form
          id="general-form"
          onSubmit={form.handleSubmit(onSubmit, notSaved)}
          className="space-y-5"
        >
          <SettingsGroup>
            <FormField
              control={form.control}
              name="language"
              render={({ field }) => (
                <FormItem
                  className={cn(rowClass, 'flex-col items-stretch md:flex-row md:items-center')}
                >
                  <FormLabel className={cn(rowTitle, 'flex-1')}>
                    {m['pages.settings.general.language']()}
                  </FormLabel>
                  <Select onValueChange={field.onChange} defaultValue={field.value}>
                    <FormControl>
                      <SelectTrigger className={selectTrigger}>
                        <div className="flex min-w-0 items-center gap-2 truncate">
                          <Globe className="text-iconLight dark:text-iconDark shrink-0" />
                          <SelectValue placeholder={m['pages.settings.general.selectLanguage']()} />
                        </div>
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {locales.map((locale) => (
                        <SelectItem key={locale} value={locale} className="text-[13px]">
                          {localesData[locale as keyof typeof localesData]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="timezone"
              render={({ field }) => (
                <FormItem
                  className={cn(rowClass, 'flex-col items-stretch md:flex-row md:items-center')}
                >
                  <FormLabel className={cn(rowTitle, 'flex-1')}>
                    {m['pages.settings.general.timezone']()}
                  </FormLabel>
                  <TimezoneSelect field={field} />
                </FormItem>
              )}
            />
            {/* Where the mailbox keeps its own default, that is on its page under Connections. */}
            {aliases.length > 0 && !aliases.some((alias) => alias.isDefault !== undefined) && (
              <FormField
                control={form.control}
                name="defaultEmailAlias"
                render={({ field }) => (
                  <FormItem
                    className={cn(rowClass, 'flex-col items-stretch md:flex-row md:items-center')}
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <FormLabel className={rowTitle}>
                        {m['pages.settings.general.defaultEmailAlias']()}
                      </FormLabel>
                      <FormDescription className={rowDescription}>
                        {m['pages.settings.general.defaultEmailDescription']()}
                      </FormDescription>
                    </div>
                    <Select onValueChange={field.onChange} value={field.value || ''}>
                      <FormControl>
                        <SelectTrigger className={cn(selectTrigger, 'md:w-[300px]')}>
                          <div className="flex min-w-0 items-center gap-2 truncate">
                            <Mail className="text-iconLight dark:text-iconDark shrink-0" />
                            <SelectValue
                              placeholder={m['pages.settings.general.selectDefaultEmail']()}
                            />
                          </div>
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent align="end">
                        {aliases.map((alias) => (
                          <SelectItem key={alias.email} value={alias.email} className="text-[13px]">
                            <span className="truncate">{alias.email}</span>
                            {alias.primary && (
                              <span className="text-muted-foreground ml-1 text-xs">
                                {m['pages.settings.general.primaryAlias']()}
                              </span>
                            )}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </FormItem>
                )}
              />
            )}
          </SettingsGroup>

          <SettingsGroup>
            <FormField
              control={form.control}
              name="undoSeconds"
              render={({ field }) => (
                <FormItem
                  className={cn(rowClass, 'flex-col items-stretch md:flex-row md:items-center')}
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <FormLabel className={rowTitle}>{m['outbox.undoSetting']()}</FormLabel>
                    <FormDescription className={rowDescription}>
                      {m['outbox.undoSettingHint']()}
                    </FormDescription>
                  </div>
                  <Select
                    onValueChange={(seconds) => field.onChange(Number(seconds))}
                    value={String(field.value ?? outbox.defaultUndoSeconds)}
                  >
                    <FormControl>
                      <SelectTrigger className={selectTrigger}>
                        <SelectValue />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {outbox.undoSeconds.map((seconds) => (
                        <SelectItem key={seconds} value={String(seconds)} className="text-[13px]">
                          {m['outbox.seconds']({ count: seconds })}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="autoRead"
              render={({ field }) => (
                <SwitchRow
                  title={m['pages.settings.general.autoRead']()}
                  description={m['pages.settings.general.autoReadDescription']()}
                  checked={field.value}
                  onCheckedChange={field.onChange}
                />
              )}
            />
            <FormField
              control={form.control}
              name="animations"
              render={({ field }) => (
                <SwitchRow
                  title={m['pages.settings.general.animations']()}
                  description={m['pages.settings.general.animationsDescription']()}
                  checked={field.value}
                  onCheckedChange={field.onChange}
                />
              )}
            />
            <FormField
              control={form.control}
              name="mailLayout"
              render={({ field }) => (
                <FormItem
                  className={cn(rowClass, 'flex-col items-stretch md:flex-row md:items-center')}
                >
                  <FormLabel className={cn(rowTitle, 'flex-1')}>
                    {m['pages.settings.general.mailLayout']()}
                  </FormLabel>
                  <Select onValueChange={field.onChange} value={field.value}>
                    <FormControl>
                      <SelectTrigger className={selectTrigger}>
                        <SelectValue />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {Object.entries(mailLayouts).map(([id, layout]) => (
                        <SelectItem key={id} value={id} className="text-[13px]">
                          {layout.label()}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </FormItem>
              )}
            />
          </SettingsGroup>
        </form>
      </Form>
    </SettingsCard>
  );
}
