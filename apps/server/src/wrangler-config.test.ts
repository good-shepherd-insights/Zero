import { unstable_readConfig } from 'wrangler';
import { describe, expect, it } from 'vitest';

const configFile = new URL('../wrangler.jsonc', import.meta.url).pathname;

// The Worker can't read its own triggers, so a sweep cron missing from the list would only show
// as the sweep silently never running: check it here instead.
describe('wrangler.jsonc', () => {
  it.each(['dev', 'local', 'staging', 'production'])(
    '%s runs the usage sweep on one of its cron triggers',
    (env) => {
      const config = unstable_readConfig({ config: configFile, env });
      expect(config.vars.USAGE_SWEEP_CRON).toBeTruthy();
      expect(config.triggers.crons).toContain(config.vars.USAGE_SWEEP_CRON);
    },
  );
});
