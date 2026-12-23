/**
 * Sending hours and pace limits of a marketing mailbox whose provider has none. They and the times
 * its copies went live in the mailbox's own storage, so they count that mailbox alone.
 */
import {
  MailSendError,
  NOT_SENT,
  type HeldSend,
  type SendingRule,
  type SendingRuleInput,
  type SendRefusal,
} from '../driver/types';
import type { RateLimitScope } from '../mail-providers/types';
import type { LabelStorage } from '../mail-label-store';
import { optOutAddress } from './opt-outs';
import { createHash } from 'node:crypto';
import { nextOpening } from './hours';

/** The longest period a pace limit can count over: 31 days. */
export const LONGEST_PERIOD_SECONDS = 2_678_400;

/** Where a limit can count here, and what narrows the count to one recipient or company. */
const COUNTED = {
  from_address: null,
  to_address: 'address',
  to_domain: 'domain',
} as const satisfies Partial<Record<RateLimitScope, string | null>>;
export const PACE_SCOPES = Object.keys(COUNTED) as (keyof typeof COUNTED)[];

/** The earliest a copy may go, and the rule that says so; null when none does. */
export type Opening = { at: number; heldBy: HeldSend['heldBy'] };

const refused = (message: string, code: string, reason: SendRefusal['notSent']) =>
  new MailSendError(message, code, NOT_SENT, [], { reason });

const domainOf = (address: string) => address.slice(address.lastIndexOf('@') + 1);

/** How far a rule's hours move on `day`: the same each time it is asked. */
const driftOf =
  ({ id, jitterMinutes }: Extract<SendingRule, { kind: 'hours' }>) =>
  (day: number) =>
    (createHash('sha256').update(`${id}:${day}`).digest().readUInt32BE() %
      (2 * jitterMinutes + 1)) -
    jitterMinutes;

export class Pace {
  constructor(
    private storage: LabelStorage,
    /** How many pace limits the mailbox may have. */
    private maxLimits: number,
  ) {
    storage.exec(
      'CREATE TABLE IF NOT EXISTS mail_sending_rule (id TEXT PRIMARY KEY, rule TEXT NOT NULL)',
    );
    storage.exec(`CREATE TABLE IF NOT EXISTS mail_sent_copy (
      id TEXT PRIMARY KEY, at INTEGER NOT NULL, address TEXT NOT NULL, domain TEXT NOT NULL
    )`);
  }

  rules(): SendingRule[] {
    return [...this.storage.exec('SELECT rule FROM mail_sending_rule ORDER BY rowid')].map(
      ({ rule }) => {
        const saved = JSON.parse(String(rule)) as SendingRule;
        // Hours saved before they could be switched off don't say.
        return saved.kind === 'hours' ? { ...saved, enabled: saved.enabled ?? true } : saved;
      },
    );
  }

  /** A mailbox has one set of hours, which saving replaces. */
  saveRule(input: SendingRuleInput) {
    const rules = this.rules();
    const old = rules.find((rule) =>
      input.kind === 'hours'
        ? rule.kind === 'hours'
        : rule.kind === 'limit' && rule.id === input.id,
    );
    if (input.kind === 'limit') {
      if (!Object.hasOwn(COUNTED, input.scope))
        throw refused('Not counted here', 'rule_scope', 'ruleUnsupported');
      if (input.id && !old) throw refused('Not this mailbox’s rule', 'not_found', 'notThisMailbox');
      if (!old && rules.filter((rule) => rule.kind === 'limit').length >= this.maxLimits)
        throw refused('No more pace limits', 'rule_limit', 'pacingRulesFull');
    }
    const own = { id: old?.id ?? crypto.randomUUID(), reach: 'mailbox' } as const;
    this.put(
      input.kind === 'hours'
        ? { ...input, ...own, enabled: old?.kind === 'hours' ? old.enabled : true }
        : { ...input, ...own },
    );
  }

  switchHours(id: string, enabled: boolean) {
    const hours = this.rules().find((rule) => rule.kind === 'hours');
    if (hours?.id !== id) throw refused('Not this mailbox’s hours', 'not_found', 'notThisMailbox');
    this.put({ ...hours, enabled });
  }

  private put(rule: SendingRule) {
    this.storage.exec(
      `INSERT INTO mail_sending_rule (id, rule) VALUES (?, ?)
         ON CONFLICT (id) DO UPDATE SET rule = excluded.rule`,
      rule.id,
      JSON.stringify(rule),
    );
  }

  deleteRule(id: string) {
    this.storage.exec('DELETE FROM mail_sending_rule WHERE id = ?', id);
  }

  /** When a copy to `to` may go, no sooner than `from`: one time that fits every rule. */
  opening(to: string, from = Date.now()): Opening {
    const address = optOutAddress(to);
    let at = from;
    let heldBy: Opening['heldBy'] = null;
    const rules = this.rules();
    for (const rule of rules) {
      if (rule.kind !== 'limit') continue;
      const column = COUNTED[rule.scope as keyof typeof COUNTED];
      const period = rule.perSeconds * 1000;
      // The copy that must leave the period before another one fits.
      const [last] = this.storage.exec(
        `SELECT at FROM mail_sent_copy WHERE at > ? ${column ? `AND ${column} = ?` : ''}
           ORDER BY at DESC LIMIT 1 OFFSET ?`,
        from - period,
        ...(column ? [column === 'domain' ? domainOf(address) : address] : []),
        rule.amount - 1,
      );
      if (!last || Number(last.at) + period <= at) continue;
      at = Number(last.at) + period;
      heldBy = { kind: 'limit', ruleId: rule.id };
    }
    // Last: once a limit has room it keeps it, so opening later still fits.
    const hours = rules.find((rule) => rule.kind === 'hours');
    const opens =
      hours?.enabled && nextOpening(hours.timezone, hours.windows, new Date(at), driftOf(hours));
    return opens
      ? { at: opens.getTime(), heldBy: { kind: 'hours', ruleId: hours.id } }
      : { at, heldBy };
  }

  /**
   * Counts a copy to `to` and returns its count's id, or when it may go instead. Checks and
   * counts without waiting for anything, so two sends can't take the last place together.
   * `released` counts it whatever the rules say.
   */
  take(to: string, now = Date.now(), released = false): { id: string } | Opening {
    const address = optOutAddress(to);
    const opening = this.opening(address, now);
    if (opening.at > now && !released) return opening;
    const id = crypto.randomUUID();
    this.storage.exec(
      'DELETE FROM mail_sent_copy WHERE at <= ?',
      now - LONGEST_PERIOD_SECONDS * 1000,
    );
    this.storage.exec(
      'INSERT INTO mail_sent_copy (id, at, address, domain) VALUES (?, ?, ?, ?)',
      id,
      now,
      address,
      domainOf(address),
    );
    return { id };
  }

  /** Takes back the count of a copy that didn't go; again, it changes nothing. */
  release(id: string) {
    this.storage.exec('DELETE FROM mail_sent_copy WHERE id = ?', id);
  }
}
