import {
  defaultUserSettings,
  readUserSettings,
  userSettingsPatchSchema,
  userSettingsSchema,
  type UserSettings,
} from '../../lib/schemas';
import { createRateLimiterMiddleware, privateProcedure, publicProcedure, router } from '../trpc';
import { getZeroDB } from '../../lib/server-utils';

export const settingsRouter = router({
  get: publicProcedure.use(createRateLimiterMiddleware('get-settings')).query(async ({ ctx }) => {
    if (!ctx.sessionUser) return { settings: defaultUserSettings };

    const { sessionUser } = ctx;
    const db = await getZeroDB(sessionUser.id);
    const result = await db.findUserSettings();

    // Returning null here when there are no settings so we can use the default settings with timezone from the browser
    if (!result) return { settings: defaultUserSettings };

    const { settings, badFields } = readUserSettings(result.settings);
    if (badFields.length) console.warn('[settings.get] stored fields read as defaults', badFields);
    return { settings };
  }),

  save: privateProcedure.input(userSettingsPatchSchema).mutation(async ({ ctx, input }) => {
    const { sessionUser } = ctx;
    const db = await getZeroDB(sessionUser.id);
    const existingSettings = await db.findUserSettings();

    if (existingSettings) {
      // Parsing drops keys the schema no longer has; settings that fail it are kept as they are.
      const stored = userSettingsSchema.safeParse(existingSettings.settings);
      const newSettings = {
        ...(stored.success ? stored.data : (existingSettings.settings as UserSettings)),
        ...input,
      };
      await db.updateUserSettings(newSettings);
    } else {
      await db.insertUserSettings({ ...defaultUserSettings, ...input });
    }

    return { success: true };
  }),
});
