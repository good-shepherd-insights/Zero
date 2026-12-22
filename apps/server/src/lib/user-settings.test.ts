import { defaultUserSettings, readUserSettings, userSettingsPatchSchema } from './schemas';
import { describe, expect, it } from 'vitest';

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
