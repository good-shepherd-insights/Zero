import {
  defaultUserSettings,
  readUserSettings,
  MAX_SIGNATURES,
  rawSignatureSchema,
  signatureSchema,
  signaturesSchema,
  userSettingsPatchSchema,
} from '../../lib/schemas';
import { createRateLimiterMiddleware, privateProcedure, publicProcedure, router } from '../trpc';
import { cleanMailHtml } from '../../lib/sanitize-tip-tap-html';
import { saveUserSettings } from '../../lib/user-settings';
import { ReasonError } from '../../lib/error-reasons';
import { withFreshDb } from '../../lib/server-utils';
import { userSettings } from '../../db/schema';
import { eq } from 'drizzle-orm';
import { z } from 'zod';

// Signatures are measured after they are cleaned, which can make them longer.
const saveSchema = userSettingsPatchSchema.extend({
  signatures: z
    .array(signatureSchema.extend({ html: rawSignatureSchema }))
    .max(MAX_SIGNATURES)
    .optional(),
});

export const settingsRouter = router({
  get: publicProcedure.use(createRateLimiterMiddleware('get-settings')).query(async ({ ctx }) => {
    if (!ctx.sessionUser) return { settings: defaultUserSettings };

    const { sessionUser } = ctx;
    // Fresh: a page opened right after a save must not show, or save again, what was there before.
    const result = await withFreshDb((db) =>
      db.query.userSettings.findFirst({ where: eq(userSettings.userId, sessionUser.id) }),
    );

    // Returning null here when there are no settings so we can use the default settings with timezone from the browser
    if (!result) return { settings: defaultUserSettings };

    const { settings, badFields } = readUserSettings(result.settings);
    if (badFields.length) console.warn('[settings.get] stored fields read as defaults', badFields);
    return { settings };
  }),

  save: privateProcedure.input(saveSchema).mutation(async ({ ctx, input }) => {
    for (const signature of input.signatures ?? []) signature.html = cleanMailHtml(signature.html);
    // Settings that do not fit their schema can't be read back.
    if (input.signatures && !signaturesSchema.safeParse(input.signatures).success)
      throw new ReasonError('signaturesTooLarge');
    const saved = await withFreshDb((db) => saveUserSettings(db, ctx.sessionUser.id, input));
    return { success: true, settings: readUserSettings(saved).settings };
  }),

  /** Always shows the images of one more sender. */
  trustSender: privateProcedure
    .input(z.object({ email: z.string().min(1).max(320) }))
    .mutation(async ({ ctx, input: { email } }) => {
      const saved = await withFreshDb((db) =>
        saveUserSettings(db, ctx.sessionUser.id, ({ trustedSenders = [] }) => ({
          trustedSenders: [...new Set([...trustedSenders, email])],
        })),
      );
      return { settings: readUserSettings(saved).settings };
    }),
});
