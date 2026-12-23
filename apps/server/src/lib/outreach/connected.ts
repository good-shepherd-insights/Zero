/**
 * Marketing email from a mailbox its person connected, such as their own Gmail. Its provider only
 * sends, so its sending hours, pace and limits are kept here: its own rules (./pace), then what its
 * business's connected mailboxes may send together (`connectedMarketing` in send-plans.json).
 */
import {
  MailSendError,
  type HeldSend,
  type OutreachMethods,
  type SendingStatus,
} from '../driver/types';
import { planCatalog, postgresSendPool, type SendPool } from '../usage';
import type { ProviderCapabilities } from '../mail-providers/types';
import type { Outbox, SendRun, SendTry } from '../outbox';
import { PACE_SCOPES, Pace, type Opening } from './pace';
import type { LabelStorage } from '../mail-label-store';
import { findMailProvider } from '../mail-providers';
import { tellPool } from '../mail-providers/hosted';
import { notStarted } from '../driver/send-fate';
import { connection } from '../../db/schema';
import { sendingBusiness } from './business';
import { mailTypeOf } from '../mail-types';
import { withDb } from '../server-utils';
import { logError } from '../log-error';
import { eq } from 'drizzle-orm';

type Mailbox = Parameters<typeof mailTypeOf>[0];

/** Its provider's capabilities when its marketing email is ours to pace; null for other mail. */
const connectedMarketing = (mailbox: Mailbox) => {
  const capabilities: ProviderCapabilities | undefined = findMailProvider(
    mailbox.providerId,
  )?.capabilities;
  return capabilities &&
    !capabilities.sending &&
    !capabilities.heldByBusiness &&
    mailTypeOf(mailbox).unsubscribeLink
    ? capabilities
    : null;
};

/** Whether its mail can wait here for a later time; if not, it has a limit but no hours or pace. */
const waits = ({ holds }: ProviderCapabilities) => holds.includes('later');

/** What the app offers for a mailbox: its provider's, with what is kept here for marketing email. */
export const capabilitiesOf = (mailbox: Mailbox): ProviderCapabilities | null => {
  const connected = connectedMarketing(mailbox);
  if (!connected) return findMailProvider(mailbox.providerId)?.capabilities ?? null;
  const paced = waits(connected);
  return {
    ...connected,
    sending: {
      queue: paced,
      schedule: null,
      sendingHours: paced,
      rateLimits: paced ? { scopes: PACE_SCOPES } : null,
      attachmentText: false,
      suppressions: true,
    },
  };
};

/** Lets one copy go, and returns what takes its counts back when it didn't; throws when it can't. */
export type CopyPass = (address: string) => Promise<() => Promise<void>>;

const nextDay = (at: Date) => Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() + 1);

const mustWait = ({ at, heldBy }: Opening) =>
  new MailSendError(`Waits until ${new Date(at).toISOString()}`, 'E_WAITING', {
    is: 'waiting',
    at,
    heldBy,
    reached: [],
  });

const overLimit = (reason: 'dayLimit' | 'monthLimit') =>
  new MailSendError('The business reached its limit', 'E_DAILY_LIMIT_EXCEEDED', {
    is: 'notSent',
    reason,
  });

export class ConnectedMarketing {
  private pace: Pace;

  /** Null for a mailbox this doesn't pace. */
  static of(mailbox: Mailbox, id: string, storage: LabelStorage, outbox: () => Outbox) {
    const connected = connectedMarketing(mailbox);
    return connected && new ConnectedMarketing(id, waits(connected), storage, outbox);
  }

  private constructor(
    private id: string,
    readonly waits: boolean,
    storage: LabelStorage,
    private outbox: () => Outbox,
  ) {
    this.pace = new Pace(storage, planCatalog.connectedMarketing().paceLimits);
  }

  /** What the Sending folders and Settings › Sending call (OutreachSending). */
  sending = {
    held: async (): Promise<HeldSend[]> => this.outbox().waiting(),
    sendNow: (ids) => this.outbox().sendWaiting(ids),
    rules: async () => this.pace.rules(),
    saveRule: (rule) => this.change(() => this.pace.saveRule(rule)),
    switchHours: (id, enabled) => this.change(() => this.pace.switchHours(id, enabled)),
    deleteRule: (id) => this.change(() => this.pace.deleteRule(id)),
  } satisfies Partial<OutreachMethods>;

  /** Changes the rules, then lets waiting mail go as soon as the new ones allow. */
  private async change(rules: () => void) {
    rules();
    const now = new Date();
    const waiting = await this.outbox().waiting();
    await this.outbox().hasten(
      waiting.map(({ id, to, heldBy }) => {
        const from = heldBy?.kind === 'day' ? nextDay(now) : now.getTime();
        return { id, at: Math.min(...to.map((address) => this.pace.opening(address, from).at)) };
      }),
    );
  }

  /** Null for a mailbox of no business, which can send no marketing email. */
  private pool(): Promise<SendPool | null> {
    return withDb(async (db) => {
      const mailbox = await db.query.connection.findFirst({
        columns: { id: true, userId: true, email: true },
        where: eq(connection.id, this.id),
      });
      const business = mailbox && (await sendingBusiness(db, mailbox));
      return business
        ? postgresSendPool(
            withDb,
            { ...mailbox, marketingFor: business.id },
            { onChange: tellPool },
          )
        : null;
    });
  }

  async usage(): Promise<SendingStatus | null> {
    const usage = await (await this.pool())?.usage();
    if (!usage) return null;
    const waiting =
      this.waits && usage.sentToday >= usage.dailyLimit && usage.sentThisMonth < usage.monthlyLimit;
    return {
      active: true,
      ...usage,
      ...(waiting && { resumesAt: new Date(nextDay(new Date())).toISOString() }),
    };
  }

  /**
   * For one email. `released`: the person sends it now, past the hours and the pace. `run`: once
   * the business is over its limit, the emails after this one don't ask again.
   */
  pass(
    { released, run }: Pick<SendTry, 'released' | 'run'> = { released: false, run: {} },
  ): CopyPass {
    let found: Promise<SendPool | null> | undefined;
    const stop = (address: string, { limit, until }: NonNullable<SendRun['over']>) => {
      if (limit === 'month' || !this.waits) throw overLimit(`${limit}Limit`);
      throw mustWait({
        at: released ? until : this.pace.opening(address, until).at,
        heldBy: { kind: 'day' },
      });
    };
    return async (address) => {
      if (run.over && run.over.until > Date.now()) stop(address, run.over);
      const pool = await (found ??= this.pool()).catch(notStarted('Could not read the limits'));
      if (!pool)
        throw new MailSendError('The mailbox sends for no business', 'E_NO_POSTAL_ADDRESS', {
          is: 'notSent',
          reason: 'noPostalAddress',
        });
      const at = new Date();
      const taken = this.pace.take(address, at.getTime(), released);
      if ('at' in taken) throw mustWait(taken);
      const over = await pool.reserve(1, at).catch((error: unknown) => {
        this.pace.release(taken.id);
        return notStarted('Could not count the email')(error);
      });
      if (over) {
        this.pace.release(taken.id);
        stop(address, (run.over = { limit: over, until: nextDay(at) }));
      }
      return async () => {
        this.pace.release(taken.id);
        await pool
          .release(1, at)
          .catch((error: unknown) => logError('send refund', error, undefined, { level: 'warn' }));
      };
    };
  }
}
