import { defaultUserSettings, userSettingsSchema, type UserSettings } from './schemas';
import { userSettings } from '../db/schema';
import { eq } from 'drizzle-orm';
import type { DB } from '../db';

/** Settings to replace, or how to make them from what is stored. */
type Change = Partial<UserSettings> | ((stored: UserSettings) => Partial<UserSettings>);

/**
 * Merges a change into someone's stored settings and returns the result. Run it in a transaction
 * (withFreshDb): the row stays locked from reading to writing, so saves at the same time all count.
 */
export const saveUserSettings = async (db: DB, userId: string, change: Change) => {
  const now = new Date();
  await db
    .insert(userSettings)
    .values({
      id: crypto.randomUUID(),
      userId,
      settings: defaultUserSettings,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing({ target: userSettings.userId });
  const mine = eq(userSettings.userId, userId);
  const [row] = await db.select().from(userSettings).where(mine).for('update');
  // Parsing drops keys the schema no longer has; settings that fail it are kept as they are.
  const stored = userSettingsSchema.safeParse(row!.settings);
  const before = stored.success ? stored.data : (row!.settings as UserSettings);
  const settings = { ...before, ...(typeof change === 'function' ? change(before) : change) };
  await db.update(userSettings).set({ settings, updatedAt: now }).where(mine);
  return settings;
};
