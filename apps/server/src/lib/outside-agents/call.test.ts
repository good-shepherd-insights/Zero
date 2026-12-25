import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NEEDS_APPROVAL, type AgentPermission } from './config';
import type { RateLimitStore } from '../rate-limit-store';
import { readdirSync, readFileSync } from 'node:fs';
import { ReasonError } from '../error-reasons';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '../../db/schema';
import type { AgentAction } from './call';
import * as grants from './grants';
import type { DB } from '../../db';
import { join } from 'node:path';
import { z } from 'zod';

const pg = new PGlite();
const db = drizzle(pg, { schema }) as unknown as DB;
vi.mock('../../env', () => ({ env: {} }));
const withDb = vi.fn((run: (db: DB) => unknown) => run(db));
vi.mock('../server-utils', () => ({ withDb }));
const { callAction } = await import('./call');

const hits = new Map<string, number>();
const store: RateLimitStore = {
  limit: async (key, tokens) => {
    const count = (hits.get(key) ?? 0) + 1;
    hits.set(key, count);
    return { success: count <= tokens, limit: tokens, remaining: 0, reset: 0 };
  },
};

const run = vi.fn<AgentAction['run']>(async () => 'secret words');
const action = (permission: AgentPermission): AgentAction => ({
  permission,
  input: z.object({ query: z.string() }).strict(),
  run,
});
const actions = {
  find: action('read'),
  draft: action('draft'),
  archive: action('organize'),
  send: action('send'),
};
const allow = (given: Partial<grants.AgentConsent> = {}, userId = 'ann') =>
  grants.allowAgent(db, userId, {
    name: 'Helper',
    publisher: null,
    permissions: ['read'],
    mailboxIds: ['ann-work'],
    days: 30,
    ...given,
  });
const call = (grantId: string, given: Record<string, unknown> = {}, limits = store) =>
  callAction(
    actions,
    { grantId, connectionId: 'ann-work', action: 'find', input: { query: 'x' }, ...given },
    limits,
  );
const refused = (reason: string) => ({ ok: false, reason });
const turnAiOff = () =>
  pg.query(`INSERT INTO mail0_user_settings (id, user_id, settings, created_at, updated_at)
    VALUES ('s', 'ann', '{"ai":{"disabled":true}}', now(), now())`);
const outcomes = async (grantId: string) =>
  (
    await pg.query<{ action: string; outcome: string }>(
      'SELECT action, outcome FROM mail0_agent_call WHERE grant_id = $1 ORDER BY created_at',
      [grantId],
    )
  ).rows;

const migrations = join(__dirname, '../../db/migrations');
beforeAll(async () => {
  for (const file of readdirSync(migrations)
    .filter((f) => f.endsWith('.sql'))
    .sort())
    await pg.exec(readFileSync(join(migrations, file), 'utf8'));
  await pg.exec(`INSERT INTO mail0_user (id, name, email, email_verified, created_at, updated_at)
      SELECT id, id, id || '@home.test', true, now(), now() FROM unnest(ARRAY['ann', 'bo']) id;
    INSERT INTO mail0_organization (id, name, slug, created_at) VALUES ('biz', 'Biz', 'biz', now());
    INSERT INTO mail0_organization_domain (domain, organization_id, mail_provider) VALUES ('acme.test', 'biz', 'cloudflare');
    INSERT INTO mail0_member (id, organization_id, user_id, role, created_at) VALUES ('m-ann', 'biz', 'ann', 'member', now());
    INSERT INTO mail0_connection (id, user_id, email, scope, provider_id, expires_at, created_at, updated_at)
      SELECT id, split_part(id, '-', 1), id || '@acme.test', '', 'cloudflare', now(), now(), now()
      FROM unnest(ARRAY['ann-work', 'ann-other', 'bo-work']) id;`);
}, 60_000);
afterAll(() => pg.close());
beforeEach(async () => {
  hits.clear();
  run.mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await pg.exec('DELETE FROM mail0_agent_grant; DELETE FROM mail0_user_settings;');
  await pg.exec(`UPDATE mail0_connection SET user_id = split_part(id, '-', 1)`);
});

describe('what an outside agent can do', () => {
  it('runs what the person allowed, in that mailbox, without opening memory', async () => {
    const id = await allow();
    expect(await call(id)).toEqual({ ok: true, value: 'secret words' });
    expect(run).toHaveBeenCalledWith(
      { orgId: 'biz', connectionId: 'ann-work', userId: 'ann' },
      { query: 'x' },
    );
  });

  it('refuses a permission or mailbox the person did not allow', async () => {
    const id = await allow();
    expect(await call(id, { action: 'draft' })).toEqual(refused('notAllowed'));
    expect(await call(id, { connectionId: 'ann-other' })).toEqual(refused('notAllowed'));
    expect(await call(id, { connectionId: 'bo-work' })).toEqual(refused('notAllowed'));
    expect(run).not.toHaveBeenCalled();
  });

  it('refuses organize and send, allowed or not, until the person can approve each one', async () => {
    const id = await allow({ permissions: [...NEEDS_APPROVAL] });
    expect(await call(id, { action: 'archive' })).toEqual(refused('needsApproval'));
    expect(await call(id, { action: 'send' })).toEqual(refused('needsApproval'));
    expect(run).not.toHaveBeenCalled();
  });

  it('refuses unknown actions and input that does not fit', async () => {
    const id = await allow();
    expect(await call(id, { action: 'erase' })).toEqual(refused('unknownAction'));
    expect(await call(id, { action: 'constructor' })).toEqual(refused('unknownAction'));
    expect(await call(id, { input: { query: 1 } })).toEqual(refused('badInput'));
    expect(run).not.toHaveBeenCalled();
  });
});

describe('when access stops', () => {
  it('stops on the next call after the person removes it, and only they can', async () => {
    const id = await allow();
    expect(await grants.endGrant(db, 'bo', id)).toBe(false);
    expect((await call(id)).ok).toBe(true);
    expect(await grants.endGrant(db, 'ann', id)).toBe(true);
    expect(await call(id)).toEqual(refused('accessEnded'));
  });

  it('stops when its time is up', async () => {
    const id = await allow();
    await pg.query(`UPDATE mail0_agent_grant SET expires_at = now() - interval '1 day'`);
    expect(await call(id)).toEqual(refused('accessEnded'));
  });

  it('stops while AI is off', async () => {
    const id = await allow();
    await turnAiOff();
    expect(await call(id)).toEqual(refused('aiDisabled'));
  });

  it('stops for a mailbox that moved to someone else', async () => {
    const id = await allow();
    await pg.query(`UPDATE mail0_connection SET user_id = 'bo' WHERE id = 'ann-work'`);
    expect(await call(id)).toEqual(refused('notAllowed'));
  });
});

describe('limits', () => {
  it('counts an agent, its person and its business, and refuses past any of them', async () => {
    const id = await allow();
    await call(id);
    expect([...hits.keys()].sort()).toEqual([
      'ratelimit:outside-agent:' + id,
      'ratelimit:outside-business:biz',
      'ratelimit:outside-person:ann',
    ]);
    for (const key of [...hits.keys()]) {
      hits.clear();
      hits.set(key, 1_000_000);
      expect(await call(id)).toEqual(refused('rateLimited'));
    }
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('reads nothing from the database once the agent is past its own limit', async () => {
    const id = await allow();
    hits.set('ratelimit:outside-agent:' + id, 1_000_000);
    withDb.mockClear();
    expect(await call(id)).toEqual(refused('rateLimited'));
    expect(withDb).not.toHaveBeenCalled();
  });

  it('refuses when the limits cannot be checked', async () => {
    const down: RateLimitStore = { limit: () => Promise.reject(new Error('down')) };
    expect(await call(await allow(), {}, down)).toEqual(refused('unexpected'));
    expect(run).not.toHaveBeenCalled();
  });
});

describe('the log', () => {
  it('keeps the action and how it ended, never the mail', async () => {
    const id = await allow();
    await call(id);
    run.mockRejectedValueOnce(new ReasonError('notThisMailbox'));
    expect(await call(id)).toEqual(refused('notThisMailbox'));
    run.mockRejectedValueOnce(new Error('broke'));
    expect(await call(id)).toEqual(refused('unexpected'));
    expect(await outcomes(id)).toEqual(
      ['done', 'notThisMailbox', 'unexpected'].map((outcome) => ({ action: 'find', outcome })),
    );
    const { rows } = await pg.query('SELECT * FROM mail0_agent_call');
    expect(JSON.stringify(rows)).not.toContain('secret');
  });

  it('shows an agent that kept trying while AI was off, never its own words', async () => {
    const id = await allow();
    await call(id, { action: 'my own words' });
    await turnAiOff();
    await call(id);
    expect(await outcomes(id)).toEqual([
      { action: 'unknown', outcome: 'unknownAction' },
      { action: 'find', outcome: 'aiDisabled' },
    ]);
  });

  it('forgets old calls and ended grants, and keeps the ones that still hold', async () => {
    const [open, ended, justEnded] = [await allow(), await allow(), await allow()];
    await call(open);
    await call(open);
    await pg.exec(`UPDATE mail0_agent_call SET created_at = now() - interval '1 year'
      WHERE id = (SELECT id FROM mail0_agent_call LIMIT 1)`);
    await pg.query(
      `UPDATE mail0_agent_grant SET ended_at = now() - interval '1 year' WHERE id = $1`,
      [ended],
    );
    await grants.endGrant(db, 'ann', justEnded);
    await grants.sweepAgentGrants(db);
    expect(await outcomes(open)).toHaveLength(1);
    const { rows } = await pg.query<{ id: string }>('SELECT id FROM mail0_agent_grant');
    expect(rows.map(({ id }) => id).sort()).toEqual([open, justEnded].sort());
  });
});

describe('consent', () => {
  it("refuses a mailbox that isn't theirs and saves nothing", async () => {
    await expect(allow({ mailboxIds: ['ann-work', 'bo-work'] })).rejects.toThrow(ReasonError);
    expect((await pg.query('SELECT 1 FROM mail0_agent_grant')).rows).toHaveLength(0);
  });

  it('refuses a length of access that is not offered, and one with no permissions', async () => {
    await expect(allow({ days: 9999 })).rejects.toThrow(z.ZodError);
    await expect(allow({ permissions: [] as never })).rejects.toThrow(z.ZodError);
  });
});
