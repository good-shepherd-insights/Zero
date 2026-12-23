import { LONGEST_PERIOD_SECONDS, Pace, PACE_SCOPES } from './pace';
import { sqliteStorage } from '../testing/sqlite-storage';
import { beforeEach, describe, expect, it } from 'vitest';
import type { SendingRuleInput } from '../driver/types';
import { DatabaseSync } from 'node:sqlite';

const HOUR = 3_600_000;
// Tuesday 10:00 in New York.
const now = Date.parse('2026-12-15T15:00:00Z');
const hours: SendingRuleInput = {
  kind: 'hours',
  timezone: 'America/New_York',
  windows: [{ days: [0, 1, 2, 3, 4], startMinute: 540, endMinute: 1020 }],
  jitterMinutes: 0,
};
const limit = (
  scope: Extract<SendingRuleInput, { kind: 'limit' }>['scope'],
  amount: number,
  perSeconds = 3600,
): SendingRuleInput => ({ kind: 'limit', scope, amount, perSeconds });

let db: DatabaseSync;
let pace: Pace;
beforeEach(() => {
  db = new DatabaseSync(':memory:');
  pace = new Pace(
    sqliteStorage(() => db),
    2,
  );
});
const ruleId = (kind: string) => pace.rules().find((rule) => rule.kind === kind)!.id;
const copies = () => db.prepare('SELECT count(*) AS n FROM mail_sent_copy').get()!.n;

describe('Pace', () => {
  it('lets everything go without rules', () => {
    expect(pace.take('bo@x.test', now)).toEqual({ id: expect.any(String) });
  });

  it('counts for the mailbox, one person or one company', () => {
    pace.saveRule(limit('to_address', 1));
    pace.saveRule(limit('to_domain', 2));
    expect(pace.take('bo@x.test', now)).toHaveProperty('id');
    expect(pace.take('bo@x.test', now + 1)).toMatchObject({ at: now + HOUR });
    expect(pace.take('cy@x.test', now + 2)).toHaveProperty('id');
    // Until the first of the company's two leaves the hour.
    expect(pace.take('di@x.test', now + 3)).toMatchObject({ at: now + HOUR });
    expect(pace.take('di@y.test', now + 3)).toHaveProperty('id');
    // Just before, and at, the time it was given.
    expect(pace.take('di@x.test', now + HOUR - 1)).toMatchObject({ at: now + HOUR });
    expect(pace.take('di@x.test', now + HOUR)).toHaveProperty('id');
  });

  it('counts an address the same however it is written', () => {
    pace.saveRule(limit('to_address', 1));
    pace.saveRule(limit('to_domain', 2));
    expect(pace.take('Bo Lee <Bo@X.test>', now)).toHaveProperty('id');
    expect(pace.take('bo@x.test', now)).toMatchObject({ at: now + HOUR });
    expect(pace.take('CY@x.TEST', now)).toHaveProperty('id');
    expect(pace.take('di@x.test', now)).toMatchObject({ at: now + HOUR });
  });

  it('counts sends from before a limit was made', () => {
    pace.take('bo@x.test', now);
    pace.saveRule(limit('from_address', 1));
    expect(pace.take('cy@y.test', now + 1)).toEqual({
      at: now + HOUR,
      heldBy: { kind: 'limit', ruleId: ruleId('limit') },
    });
  });

  it('gives a count back once', () => {
    pace.saveRule(limit('from_address', 2));
    const first = pace.take('a@x.test', now) as { id: string };
    pace.take('b@x.test', now);
    pace.release(first.id);
    pace.release(first.id);
    expect(pace.take('c@x.test', now)).toHaveProperty('id');
    expect(pace.take('d@x.test', now)).toMatchObject({ at: now + HOUR });
  });

  it('finds one time past midnight UTC, past the limit and inside the hours', () => {
    pace.saveRule(hours);
    // Midnight UTC is 19:00 in New York: closed until 9:00.
    const midnight = Date.parse('2026-12-16T00:00:00Z');
    const morning = Date.parse('2026-12-16T14:00:00Z');
    expect(pace.opening('bo@x.test', midnight)).toEqual({
      at: morning,
      heldBy: { kind: 'hours', ruleId: ruleId('hours') },
    });
    // The hour's limit ends after closing on Friday, so Monday morning.
    const friday = Date.parse('2026-12-18T21:30:00Z');
    pace.saveRule(limit('from_address', 1));
    expect(pace.take('bo@x.test', friday)).toHaveProperty('id');
    expect(pace.take('cy@x.test', friday + 1)).toMatchObject({
      at: Date.parse('2026-12-21T14:00:00Z'),
      heldBy: { kind: 'hours' },
    });
  });

  it('keeps one set of hours and refuses a limit too many or not its own', () => {
    pace.saveRule(hours);
    pace.saveRule({ ...hours, timezone: 'UTC' });
    expect(pace.rules()).toEqual([
      { ...hours, timezone: 'UTC', id: expect.any(String), reach: 'mailbox', enabled: true },
    ]);
    for (const scope of PACE_SCOPES.slice(0, 2)) pace.saveRule(limit(scope, 1));
    const reason = (rule: SendingRuleInput) => {
      try {
        pace.saveRule(rule);
      } catch (error) {
        return (error as { refusal: { notSent: string } }).refusal.notSent;
      }
    };
    for (const scope of ['from_domain', 'rule'] as const)
      expect(reason(limit(scope, 1))).toBe('ruleUnsupported');
    expect(reason(limit('to_domain', 1))).toBe('pacingRulesFull');
    expect(reason({ ...limit('to_domain', 1), id: 'other' })).toBe('notThisMailbox');
    // Changing one of its own takes no place.
    expect(reason({ ...limit('from_address', 5), id: ruleId('limit') })).toBeUndefined();
    pace.deleteRule(ruleId('limit'));
    expect(reason(limit('to_domain', 1))).toBeUndefined();
  });

  it('holds nothing by hours that are off, which saving keeps off, and still counts limits', () => {
    const night = Date.parse('2026-12-16T03:00:00Z');
    pace.saveRule(hours);
    pace.saveRule(limit('to_address', 1));
    pace.switchHours(ruleId('hours'), false);
    pace.saveRule({ ...hours, timezone: 'UTC' });
    expect(pace.rules()[0]).toMatchObject({ enabled: false, timezone: 'UTC' });
    expect(pace.take('bo@x.test', night)).toHaveProperty('id');
    expect(pace.take('bo@x.test', night)).toEqual({
      at: night + HOUR,
      heldBy: { kind: 'limit', ruleId: ruleId('limit') },
    });
    pace.switchHours(ruleId('hours'), true);
    expect(pace.opening('cy@x.test', night).heldBy).toMatchObject({ kind: 'hours' });
    expect(() => pace.switchHours(ruleId('limit'), false)).toThrow('hours');
    expect(() => pace.switchHours('other', false)).toThrow('hours');
  });

  it('reads hours saved before they could be switched off as on', () => {
    const old = { ...hours, id: 'old', reach: 'mailbox' };
    db.prepare('INSERT INTO mail_sending_rule VALUES (?, ?)').run('old', JSON.stringify(old));
    expect(pace.rules()).toEqual([{ ...old, enabled: true }]);
    const night = Date.parse('2026-12-16T03:00:00Z');
    expect(pace.opening('bo@x.test', night).heldBy).toEqual({ kind: 'hours', ruleId: 'old' });
  });

  it('moves the hours by at most the jitter, the same way each time', () => {
    pace.saveRule({ ...hours, jitterMinutes: 15 });
    const nine = Date.parse('2026-12-16T14:00:00Z');
    const { at } = pace.opening('bo@x.test', nine - 6 * HOUR);
    expect(Math.abs(at - nine)).toBeLessThanOrEqual(15 * 60_000);
    expect(pace.opening('bo@x.test', nine - 6 * HOUR).at).toBe(at);
    expect(pace.take('bo@x.test', at)).toHaveProperty('id');
  });

  it('forgets copies older than the longest period', () => {
    pace.take('bo@x.test', now);
    pace.take('bo@x.test', now + LONGEST_PERIOD_SECONDS * 1000 - 1);
    expect(copies()).toBe(2);
    pace.take('bo@x.test', now + LONGEST_PERIOD_SECONDS * 1000);
    expect(copies()).toBe(2);
  });
});
