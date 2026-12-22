import {
  SettingsGroup,
  iconButton,
  primaryButton,
  rowClass,
  rowDescription,
  rowDivider,
  rowTitle,
} from '@/components/settings/settings-ui';
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
} from '@/components/ui/form';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
// import { saveUserSettings } from '@/actions/settings';
import { useSaveSettings, useSettings } from '@/hooks/use-settings';
import { SettingsCard } from '@/components/settings/settings-card';
import { userSettingsSchema } from '@zero/server/schemas';
import { zodResolver } from '@hookform/resolvers/zod';
import { Switch } from '@/components/ui/switch';
import { Button } from '@/components/ui/button';
import { useState, useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { m } from '@/paraglide/messages';
import { XIcon } from 'lucide-react';
import { isDeepEqual } from 'remeda';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import * as z from 'zod';

/** Only what is changed here is saved, so it never puts back an old value of anything else. */
const privacySchema = userSettingsSchema.pick({ externalImages: true, trustedSenders: true });

export default function PrivacyPage() {
  const [isSaving, setIsSaving] = useState(false);
  const { data } = useSettings();
  const { mutateAsync: saveUserSettings } = useSaveSettings();

  const form = useForm<z.input<typeof privacySchema>, unknown, z.output<typeof privacySchema>>({
    resolver: zodResolver(privacySchema),
  });

  const externalImages = data?.settings.externalImages;
  useEffect(() => {
    if (data) {
      form.reset({
        trustedSenders: data.settings.trustedSenders,
        externalImages: !!data.settings.externalImages,
      });
    }
  }, [form, data]);

  async function onSubmit(values: z.infer<typeof privacySchema>) {
    if (data) {
      setIsSaving(true);
      const changed = Object.entries(values).filter(
        ([key, value]) => !isDeepEqual(value, data.settings[key as keyof typeof values]),
      );
      toast.promise(saveUserSettings(Object.fromEntries(changed)), {
        success: m['common.settings.saved'](),
        error: m['common.settings.failedToSave'](),
        finally: () => setIsSaving(false),
      });
    }
  }

  return (
    <SettingsCard
      title={m['pages.settings.privacy.title']()}
      description={m['pages.settings.privacy.description']()}
      footer={
        <Button type="submit" form="privacy-form" disabled={isSaving} className={primaryButton}>
          {isSaving ? m['common.actions.saving']() : m['common.actions.saveChanges']()}
        </Button>
      }
    >
      <Form {...form}>
        <form id="privacy-form" onSubmit={form.handleSubmit(onSubmit)} className="space-y-5">
          <SettingsGroup>
            <FormField
              control={form.control}
              name="externalImages"
              render={({ field }) => (
                <FormItem className={rowClass}>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <FormLabel className={rowTitle}>
                      {m['pages.settings.privacy.externalImages']()}
                    </FormLabel>
                    <FormDescription className={rowDescription}>
                      {m['pages.settings.privacy.externalImagesDescription']()}
                    </FormDescription>
                  </div>
                  <FormControl>
                    <Switch checked={field.value} onCheckedChange={field.onChange} />
                  </FormControl>
                </FormItem>
              )}
            />
          </SettingsGroup>
          <FormField
            control={form.control}
            name="trustedSenders"
            render={({ field }) =>
              (field.value?.length || 0) > 0 && !externalImages ? (
                <FormItem className="space-y-3">
                  <div className="space-y-0.5">
                    <FormLabel className={rowTitle}>
                      {m['pages.settings.privacy.trustedSenders']()}
                    </FormLabel>
                    <FormDescription className={rowDescription}>
                      {m['pages.settings.privacy.trustedSendersDescription']()}
                    </FormDescription>
                  </div>
                  <SettingsGroup>
                    <div className={cn(rowDivider, 'max-h-64 overflow-y-auto')}>
                      {field.value?.map((senderEmail) => (
                        <div
                          key={senderEmail}
                          className="flex items-center justify-between gap-3 px-4 py-2"
                        >
                          <span className="truncate text-[13px]">{senderEmail}</span>
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <Button
                                type="button"
                                variant="ghost"
                                className={iconButton}
                                aria-label={m['common.actions.remove']()}
                                onClick={() =>
                                  field.onChange(field.value?.filter((e) => e !== senderEmail))
                                }
                              >
                                <XIcon />
                              </Button>
                            </TooltipTrigger>
                            <TooltipContent>{m['common.actions.remove']()}</TooltipContent>
                          </Tooltip>
                        </div>
                      ))}
                    </div>
                  </SettingsGroup>
                </FormItem>
              ) : (
                <></>
              )
            }
          />
        </form>
      </Form>
    </SettingsCard>
  );
}
