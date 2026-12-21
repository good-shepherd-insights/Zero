import { unstable_readConfig } from 'wrangler';
import { describe, expect, it } from 'vitest';

const configFile = new URL('../wrangler.jsonc', import.meta.url).pathname;
const read = (env: string) => unstable_readConfig({ config: configFile, env });

/** What an env declares, by name: its own resources' ids and names differ, never the list. */
const declared = (env: string) => {
  const c = read(env);
  const names = (items: { binding: string }[] | undefined) => (items ?? []).map((i) => i.binding);
  return {
    vars: Object.keys(c.vars).sort(),
    bindings: [
      ...names(c.kv_namespaces),
      ...names(c.r2_buckets),
      ...names(c.vectorize),
      ...names(c.hyperdrive),
      ...names(c.services),
      ...names(c.vpc_services),
      ...names(c.queues.producers),
      ...c.durable_objects.bindings.map((b: { name: string }) => b.name),
      ...c.send_email.map((s: { name: string }) => s.name),
      ...(c.ai ? [c.ai.binding] : []),
    ].sort(),
    consumers: c.queues.consumers?.length ?? 0,
    migrations: c.migrations,
    crons: c.triggers.crons,
  };
};

// The Worker can't read its own triggers, so a sweep cron missing from the list would only show
// as the sweep silently never running: check it here instead.
describe('wrangler.jsonc', () => {
  it.each(['dev', 'local', 'staging', 'production'])(
    '%s runs the usage sweep on one of its cron triggers',
    (env) => {
      const config = read(env);
      expect(config.vars.USAGE_SWEEP_CRON).toBeTruthy();
      expect(config.triggers.crons).toContain(config.vars.USAGE_SWEEP_CRON);
    },
  );

  // The worker fails a batch no mail provider claims; providers claim queues by these *_QUEUE vars.
  it.each(['dev', 'local', 'staging', 'production'])(
    '%s names a consumer for every queue',
    (env) => {
      const config = read(env);
      const claimed = Object.entries(config.vars).flatMap(([key, value]) =>
        key.endsWith('_QUEUE') && typeof value === 'string' ? [value] : [],
      );
      for (const { queue } of config.queues.consumers ?? []) expect(claimed).toContain(queue);
    },
  );

  // Calls (Twilio voice) stay off in every env until the owner turns them on.
  it.each(['dev', 'local', 'staging', 'production'])('%s keeps calls off', (env) => {
    expect(read(env).vars.DISABLE_CALLS).toBe('true');
  });

  // Wrangler repeats bindings and vars per env (no shared block), so dev, the env proven live,
  // is the definition and the deployed envs must declare exactly what it declares.
  it.each(['staging', 'production'])('%s declares what dev declares', (env) => {
    expect(declared(env)).toEqual(declared('dev'));
  });
});
