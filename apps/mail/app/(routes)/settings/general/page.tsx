import {
  SettingsGroup,
  primaryButton,
  rowClass,
  rowDescription,
  rowTitle,
  selectTrigger,
} from '@/components/settings/settings-ui';
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
} from '@/components/ui/form';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { TimezoneSelect } from '@/components/settings/timezone-select';
import { DEFAULT_MAIL_LAYOUT, mailLayouts } from '@/lib/mail-layouts';
import { SettingsCard } from '@/components/settings/settings-card';
import { useEmailAliases } from '@/hooks/use-email-aliases';
import { getLocale, setLocale } from '@/paraglide/runtime';
import { userSettingsSchema } from '@zero/server/schemas';
import { locales } from '@/project.inlang/settings.json';
import { zodResolver } from '@hookform/resolvers/zod';
import { useState, useEffect } from 'react';
import { Globe, Mail } from 'lucide-react';
import { useForm } from 'react-hook-form';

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
                  <FormControl>
                    <TimezoneSelect value={field.value} onChange={field.onChange} deviceTime />
                  </FormControl>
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
