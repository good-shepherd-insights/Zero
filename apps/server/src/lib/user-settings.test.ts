import { defaultUserSettings, readUserSettings, userSettingsPatchSchema } from './schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getTableConfig } from 'drizzle-orm/pg-core';
import { saveUserSettings } from './user-settings';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { userSettings } from '../db/schema';
import type { DB } from '../db';

describe('settings save input', () => {
  it('keeps only the keys sent, so a save leaves the other settings alone', () => {
    expect(userSettingsPatchSchema.parse({ homeQuiet: true })).toEqual({ homeQuiet: true });
  });

  it('still validates the keys it keeps', () => {
    expect(userSettingsPatchSchema.safeParse({ mailLayout: 'grid' }).success).toBe(false);
  });
});

describe('reading stored settings', () => {
  it('reads one bad value as its default and keeps the good ones', () => {
    const stored = {
      ...defaultUserSettings,
      customPrompt: 'Be brief.',
      pinnedThreadIds: ['t1'],
      mailLayout: 'grid',
    };
    const { settings, badFields } = readUserSettings(stored);
    expect(badFields).toEqual(['mailLayout']);
    expect(settings.mailLayout).toBe(defaultUserSettings.mailLayout);
    expect(settings.customPrompt).toBe('Be brief.');
    expect(settings.pinnedThreadIds).toEqual(['t1']);
  });
});

describe('saving settings', () => {
  const pg = new PGlite();
  const db = drizzle(pg) as unknown as DB;
  beforeAll(() =>
    pg.exec(`CREATE TABLE mail0_user_settings (id text PRIMARY KEY, user_id text NOT NULL UNIQUE,
      settings jsonb NOT NULL, created_at timestamp NOT NULL, updated_at timestamp NOT NULL)`),
  );
  afterAll(() => pg.close());

  // An index entry holds at most 2.7 KB, so a signature with a logo could not be saved.
  it('has no index on the settings themselves', () => {
    expect(getTableConfig(userSettings).indexes).toEqual([]);
  });

  it('starts from the defaults, then each save keeps what the others wrote', async () => {
    await saveUserSettings(db, 'bo', { homeQuiet: true });
    const saved = await saveUserSettings(db, 'bo', { signatures: [] });
    expect(saved).toEqual({ ...defaultUserSettings, homeQuiet: true, signatures: [] });
    const trust = (email: string) =>
      saveUserSettings(db, 'bo', ({ trustedSenders = [] }) => ({
        trustedSenders: [...trustedSenders, email],
      }));
    await trust('al@b.test');
    saved.trustedSenders = (await trust('cy@b.test')).trustedSenders;
    expect(saved.trustedSenders).toEqual(['al@b.test', 'cy@b.test']);
    const { rows } = await pg.query('SELECT user_id, settings FROM mail0_user_settings');
    expect(rows).toEqual([{ user_id: 'bo', settings: saved }]);
  });
});
