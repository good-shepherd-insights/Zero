/**
 * Mail that waits before it goes: a send that can still be undone, or one set for later. Each
 * mailbox holds its own and, when it is due, sends it the way any other mail is sent. Nothing is
 * sent twice by itself: an email whose send was cut off waits for the person to decide.
 *
 * Sent mail is never searched to settle a send that was cut off: providers replace the Message-ID,
 * so a missing match would prove nothing.
 */
import {
  MailSendError,
  NOT_SENT,
  TRY_AGAIN,
  type HeldSend,
  type NotSentReason,
  type ScheduledSend,
  type SendFate,
  type SendRefusal,
  type SentNow,
} from './driver/types';
import { unwrapGmailError } from './gmail-quota-error';
import type { LabelStorage } from './mail-label-store';
import type { SendingStatus } from './driver/types';
import { addressOf } from './driver/outgoing-mime';
import type { CreateDraftData } from './schemas';
import type { IOutgoingMessage } from '../types';
import { outboxConfig } from './outbox-config';
import { ReasonError } from './error-reasons';
import { fateOf } from './driver/send-fate';
import { overLimit } from './usage/plans';
import { logError } from './log-error';

/**
 * `drafting` is being put back in Drafts. `failed` was not sent. `unconfirmed` may have been, to
 * some or all: only the person sends it again.
 */
export type OutboxState = 'held' | 'drafting' | 'sending' | 'sent' | 'failed' | 'unconfirmed';
export type OutboxReason =
  | NotSentReason
  | 'canceled'
  /** The tries ran out while something was down. */
  | 'unavailable'
  /** The stored email is gone. */
  | 'mailMissing'
  /** Some recipients got it, the others did not; sending it again reaches only those. */
  | 'partly'
  /** Some recipients got it and the others may have; sending it again may reach those twice. */
  | 'partlyUnclear';

/** An email the outbox was given: `state` is `held`, unless an earlier try of it got further. */
export interface HeldEmail {
  id: string;
  dueAt: string;
  state: OutboxState;
  /** Its sending hours or a limit hold it until `dueAt`: it is in Waiting to send. */
  waiting: boolean;
}

interface OutboxStatus extends Omit<HeldEmail, 'id'> {
  reason: OutboxReason | null;
  /** Where a sent email was filed, when the provider says. */
  threadId: string | null;
  /** The draft an email that wasn't sent is kept as. */
  draftId: string | null;
  /** Whether the Scheduled folder shows it, until it is sent or canceled. */
  inScheduled: boolean;
  /** Who it did not go to because they opted out. */
  leftOut: string[];
}

interface Row {
  id: string;
  user_id: string;
  /**
   * 1 in the Scheduled folder: the person picked the time, or it must be settled there. 0 for a
   * send that can be undone; once that fails, its draft holds the email.
   */
  later: number;
  state: OutboxState;
  /** What a `drafting` email becomes when it can't be saved as a draft. */
  fallback: OutboxState | null;
  due_at: number;
  recipients: string;
  /** The recipients who already got it. */
  reached: string;
  /** Who the last try left out, as JSON; null for nobody. */
  left_out: string | null;
  /** 1 once a try may have reached someone it can't name: no later try can say it never went. */
  unclear: number;
  subject: string;
  size: number;
  reason: OutboxReason | null;
  draft_id: string | null;
  /** Which mailbox has that draft, when it isn't this one. */
  draft_mailbox: string | null;
  /** 1 when the draft could be seen as the email was held, so not seeing it later means it's gone. */
  draft_seen: number;
  /** The draft it was sent from: one email goes out per draft. */
  source: string | null;
  /** When that draft is in another mailbox: which, and the send it is claimed under there. */
  source_mailbox: string | null;
  source_send: string | null;
  /** The app's id for one press of Send, so asking again gets the same answer. */
  send_id: string | null;
  /** The draft's message in its thread. */
  draft_message: string | null;
  thread_id: string | null;
  attempts: number;
  /** What makes it wait for its turn (HeldSend's `heldBy`, as JSON); null when nothing does. */
  held_by: string | null;
  /** When it began to wait. */
  waits_from: number | null;
  /** 1 once the person sent it now, past its sending hours and pace. */
  released: number | null;
}

/** A draft of another mailbox, claimed there (`claimDraft`) under `send`. */
export interface DraftSource {
  mailboxId: string;
  draftId: string;
  send: string;
}

/** What one run of the outbox learned, for the emails after it. */
export interface SendRun {
  /** The limit its business reached, until `until` (epoch ms). */
  over?: { limit: 'day' | 'month'; until: number };
}

/** One try of sending an email from here. */
export interface SendTry {
  /** The email's id: the same on every try. */
  id: string;
  /** Told of a person once their own copy went. */
  reached(address: string): void;
  /** The person sent it now, past its sending hours and pace. */
  released: boolean;
  /** The same for every email of one run. */
  run: SendRun;
  /** Told, before the first copy, who gets none because they opted out. */
  leftOut(addresses: string[]): void;
}

/** What the mailbox does for its outbox. */
export interface OutboxHost {
  storage: LabelStorage;
  /** Whole emails, as JSON: too large for a row. */
  mail: {
    put(id: string, mail: string): Promise<unknown>;
    get(id: string): Promise<string | null>;
    delete(id: string): Promise<unknown>;
    /** Every email stored, and when (epoch ms). */
    list(): Promise<{ id: string; at: number }[]>;
  };
  /**
   * Who has the mailbox now, their undo time, and whether it is still connected; null when that
   * can't be found.
   */
  owner(): Promise<{ userId: string; undoSeconds: number; connected: boolean } | null>;
  /** Makes the mailbox ready to send; throws when it can't be. */
  open(): Promise<unknown>;
  /** Throws a MailSendError saying what became of the email; any other error leaves it unclear. */
  send(
    mail: IOutgoingMessage,
    draftId: string | null,
    held: SendTry,
  ): Promise<{ threadId?: string | null } | void>;
  /** Whether the draft is there; null when not seeing it proves nothing (one just saved). */
  hasDraft(id: string): Promise<boolean | null>;
  /** Keeps the claimed draft in another mailbox for its email; false when the claim is gone. */
  keepClaim(source: DraftSource): Promise<boolean>;
  /** Lets go of it: the email isn't going after all. */
  releaseClaim(source: DraftSource): Promise<unknown>;
  /** The id of the draft's message in its thread. */
  draftMessage(id: string, threadId: string): Promise<string | null>;
  /**
   * Writes the draft over `draft.id`, or a new one when that is gone; returns its id. `home`:
   * another mailbox to write it in, whose owner the caller has checked.
   */
  saveDraft(draft: CreateDraftData, home?: string): Promise<string | null>;
  usage(): Promise<SendingStatus | null>;
  /** Told once an email went. */
  sent(mail: IOutgoingMessage): void;
  /** Calls `run` at `time`, even if the mailbox is unloaded before then. */
  wake(time: number): Promise<unknown>;
}

type HoldRefusal =
  | 'dayLimit'
  | 'monthLimit'
  | 'full'
  | 'tooMany'
  | 'tooLarge'
  | 'emailWaiting'
  | 'alreadySent'
  | 'draftGone'
  | 'mailboxNotFound';

/**
 * A mailbox's answers about a draft that is on its way out, or was sent or deleted. Values, because
 * an error loses its reason on the way to the caller (Workers RPC).
 */
const DRAFT_HELD = { refused: 'emailWaiting' } as const;
export const DRAFT_GONE = { refused: 'draftGone' } as const;
type DraftRefusal = typeof DRAFT_HELD | typeof DRAFT_GONE;
/**
 * A mailbox's answer for an email only some people got: who, in lower case, and the draft that
 * holds it for the others, null when that could not be saved.
 */
type PartlySent = {
  partly: 'partly' | 'partlyUnclear';
  reached: string[];
  draftId: string | null;
};
/** Throws such an answer, or a `SendRefusal`, as the refusal it is; passes any other on. */
export const notHeld = <T>(answer: T) => {
  const {
    refused,
    notSent,
    detail,
    partly,
    reached = [],
    draftId = null,
  } = Object(answer) as Partial<DraftRefusal & SendRefusal & PartlySent>;
  if (refused === DRAFT_HELD.refused || refused === DRAFT_GONE.refused)
    throw new ReasonError(refused);
  if (notSent) throw new ReasonError(notSent, { detail });
  if (partly) throw new ReasonError(partly, { params: { reached, draftId } });
  return answer as Exclude<T, DraftRefusal | SendRefusal | PartlySent>;
};

/**
 * A send's answer, or why it reached nobody or only some: then `keepRest` saves the email as a draft
 * for the others and gives its id. Throws when nobody can say who has it.
 */
export const orRefusal = <T>(
  send: Promise<T>,
  keepRest: (reached: string[]) => Promise<string | null>,
): Promise<T | SendRefusal | PartlySent> =>
  send.catch(async (thrown: unknown) => {
    const error = unwrapGmailError(thrown);
    if (!(error instanceof MailSendError)) throw thrown;
    const { fate, refusal } = error;
    if (fate.is === 'partly') {
      logError('partly sent', error, undefined, { level: 'warn' });
      const reached = fate.reached.map((address) => addressOf(address).toLowerCase());
      const draftId = await keepRest(reached).catch((failed: unknown) => {
        logError('partly sent draft', failed);
        return null;
      });
      // Without that draft, one it was sent from still names everyone.
      const sure = draftId && fate.rest === 'notSent';
      return { partly: sure ? 'partly' : 'partlyUnclear', reached, draftId };
    }
    if (!refusal) throw thrown;
    logError('refused send', error, undefined, { level: 'warn' });
    return refusal;
  });

/** An unsent email as a draft: without the quoted original, which the composer adds back. */
export const asDraft = (mail: IOutgoingMessage, id: string | null = null): CreateDraftData => {
  const skip = new Set(mail.skip);
  const list = (people?: { email: string }[]) =>
    people
      ?.map(({ email }) => email)
      .filter((email) => !skip.has(addressOf(email).toLowerCase()))
      .join(', ');
  const header = (name: string) =>
    Object.entries(mail.headers).find(([key]) => key.toLowerCase() === name)?.[1];
  return {
    id,
    to: list(mail.to) ?? '',
    cc: list(mail.cc),
    bcc: list(mail.bcc),
    subject: mail.subject,
    message: mail.message,
    // A forward's own come from the original again.
    attachments: mail.attachments.filter((attachment) => !attachment.forwarded),
    threadId: mail.threadId ?? null,
    fromEmail: mail.fromEmail ?? null,
    inReplyTo: header('in-reply-to'),
    references: header('references'),
    replyToMessageId: mail.replyToMessageId,
    isForward: mail.isForward,
    signatureId: mail.signatureId,
  };
};

/** What the app asks of a mailbox's outbox. */
type Call =
  | 'hold'
  | 'claimDraft'
  | 'keepClaim'
  | 'releaseDraft'
  | 'asked'
  | 'scheduled'
  | 'recent'
  | 'status'
  | 'cancel'
  | 'reschedule'
  | 'has';
export type OutboxCalls = {
  [K in Call]: (...args: Parameters<Outbox[K]>) => ReturnType<Outbox[K]>;
};

const seconds = (time: number) => Math.ceil(time / 1000) * 1000;
/** Rows whose draft is the outbox's: hidden, and changed by nothing else. */
const OWNS_DRAFT = "draft_id IS NOT NULL AND state <> 'sent' AND (later = 1 OR state <> 'failed')";
/** Rows with nothing left to do: the email went, is in Drafts, or was dismissed. */
const SETTLED = "(state = 'sent' OR (state = 'failed' AND later = 0))";
/** Rows waiting for their sending hours or a limit: in Waiting to send, not Scheduled. */
const WAITING = "(state = 'held' AND held_by IS NOT NULL)";
const keepMs = outboxConfig.keepSettledHours * 3_600_000;
const claimMs = outboxConfig.claimMinutes * 60_000;
/** A claim that doesn't run out: the draft's email is on its way, or went. */
const KEPT = Number.MAX_SAFE_INTEGER;
/** Instead of its send, on a claim that ran out: the draft was changed since. */
const CHANGED = 'changed';

export class Outbox {
  /** Drafts being sent this moment, without waiting here first. */
  private going = new Set<string>();

  constructor(private host: OutboxHost) {
    // Drafts taken by a send from another mailbox (`send` says which), and those already sent. One
    // row stays per draft, so a stale screen can't send it again.
    host.storage.exec(`CREATE TABLE IF NOT EXISTS mail_draft_claim (
      draft_id TEXT PRIMARY KEY, send TEXT NOT NULL, until INTEGER NOT NULL
    )`);
    host.storage.exec(`CREATE TABLE IF NOT EXISTS mail_outbox (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, later INTEGER NOT NULL, state TEXT NOT NULL,
      fallback TEXT, due_at INTEGER NOT NULL, recipients TEXT NOT NULL,
      reached TEXT NOT NULL DEFAULT '[]', unclear INTEGER NOT NULL DEFAULT 0,
      subject TEXT NOT NULL, size INTEGER NOT NULL,
      reason TEXT, draft_id TEXT, draft_seen INTEGER NOT NULL DEFAULT 0, source TEXT,
      send_id TEXT, draft_message TEXT, thread_id TEXT,
      attempts INTEGER NOT NULL DEFAULT 0
    )`);
    const columns = [...host.storage.exec('PRAGMA table_info(mail_outbox)')].map((c) => c.name);
    for (const [column, type] of [
      ['source_mailbox', 'TEXT'],
      ['source_send', 'TEXT'],
      ['draft_mailbox', 'TEXT'],
      ['left_out', 'TEXT'],
      ['held_by', 'TEXT'],
      ['waits_from', 'INTEGER'],
      ['released', 'INTEGER'],
    ] as const)
      if (!columns.includes(column))
        host.storage.exec(`ALTER TABLE mail_outbox ADD COLUMN ${column} ${type}`);
    host.storage.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS mail_outbox_draft ON mail_outbox (draft_id) WHERE ${OWNS_DRAFT}`,
    );
    // One outbox runs per mailbox, so what is still open when it starts was cut off.
    host.storage.exec(
      `UPDATE mail_outbox SET state = 'unconfirmed', unclear = 1,
         reason = CASE reached WHEN '[]' THEN NULL ELSE 'partlyUnclear' END
       WHERE state = 'sending'`,
    );
    host.storage.exec(
      "UPDATE mail_outbox SET state = fallback, later = 1 WHERE state = 'drafting'",
    );
  }

  private rows(where: string, ...args: (string | number)[]) {
    return [
      ...this.host.storage.exec(
        `SELECT * FROM mail_outbox WHERE ${where} ORDER BY due_at, rowid`,
        ...args,
      ),
    ] as unknown as Row[];
  }

  private row(id: string): Row | undefined {
    return this.rows('id = ?', id)[0];
  }

  private set(id: string, changes: Partial<Row>) {
    const columns = Object.keys(changes);
    this.host.storage.exec(
      `UPDATE mail_outbox SET ${columns.map((column) => `${column} = ?`).join(', ')} WHERE id = ?`,
      ...(Object.values(changes) as (string | number | null)[]),
      id,
    );
  }

  private insert(row: Partial<Row>) {
    const columns = Object.keys(row);
    this.host.storage.exec(
      `INSERT INTO mail_outbox (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
      ...(Object.values(row) as (string | number | null)[]),
    );
  }

  private async remove(id: string) {
    this.host.storage.exec('DELETE FROM mail_outbox WHERE id = ?', id);
    await this.forget(id);
  }

  /** Deletes the stored email; one left behind goes with the next cleanup. */
  private forget(id: string) {
    return this.host.mail
      .delete(id)
      .catch((error: unknown) => logError('outbox cleanup', error, undefined, { level: 'warn' }));
  }

  private async read(id: string): Promise<IOutgoingMessage | null> {
    const stored = await this.host.mail.get(id);
    return stored ? (JSON.parse(stored) as IOutgoingMessage) : null;
  }

  /** Ends an email the person took back or dismissed: asked again, the answer is the same. */
  private async settle(id: string, draftId: string | null, draftMailbox: string | null = null) {
    this.set(id, {
      state: 'failed',
      reason: 'canceled',
      later: 0,
      draft_id: draftId,
      draft_mailbox: draftMailbox,
      due_at: Date.now(),
    });
    await this.forget(id);
    await this.freeSource(id);
    // It goes with a later cleanup.
    await this.wake().catch((error: unknown) =>
      logError('outbox cleanup', error, undefined, { level: 'warn' }),
    );
  }

  /** The email is a draft here now, so the one it came from is an ordinary draft again. */
  private async freeSource(id: string) {
    const source = sourceOf(this.row(id));
    if (source)
      await this.host
        .releaseClaim(source)
        .catch((error: unknown) => logError('outbox draft', error, undefined, { level: 'warn' }));
  }

  /** Sets the alarm for the next email due, or the next cleanup. */
  async wake() {
    const [held] = this.rows("state = 'held'");
    const [settled] = this.rows(SETTLED);
    const next = Math.min(held?.due_at ?? Infinity, settled ? settled.due_at + keepMs : Infinity);
    if (next < Infinity) await this.host.wake(Math.max(next, Date.now()));
  }

  /**
   * The mailbox's owner, after taking back what someone who no longer has it left waiting: that is
   * never sent, and stays with the mailbox as a draft like the rest of their mail.
   */
  private async owner() {
    const owner = await this.host.owner();
    // Not proof that the mailbox is gone: its removal deletes all of this anyway.
    if (!owner) return null;
    const left = this.rows("user_id <> ? AND state NOT IN ('sending', 'drafting')", owner.userId);
    // Stopped before the first await, so none can go out meanwhile.
    for (const row of left) {
      this.set(row.id, { user_id: owner.userId });
      if (!isSettled(row)) this.stop(row);
    }
    for (const row of left) {
      if (!isSettled(row)) {
        if (!(await this.toDraft(row.id))) continue;
        await this.freeSource(row.id);
      }
      await this.remove(row.id);
    }
    return owner;
  }

  /** Takes an email out of reach of a send, until `toDraft` has saved it. */
  private stop(row: Row, reason: OutboxReason = 'canceled') {
    this.set(row.id, {
      state: 'drafting',
      ...(row.state === 'unconfirmed'
        ? { fallback: 'unconfirmed' }
        : { fallback: 'failed', reason: row.state === 'failed' ? row.reason : reason }),
    });
  }

  /**
   * Writes a stopped email into its draft, or a new one, in mailbox `home` if given; the draft's
   * id. Null when that fails: then it is kept here, in the Scheduled folder.
   */
  private async toDraft(id: string, home?: string) {
    const row = this.row(id)!;
    try {
      const mail = await this.read(id);
      if (!mail) return this.missing(row);
      const draftId = await this.host.saveDraft(asDraft(unreached(mail, row), row.draft_id), home);
      if (!draftId) throw new Error('The draft was not saved');
      return draftId;
    } catch (error) {
      logError('outbox draft', error, undefined, { level: 'warn' });
      this.set(id, { state: row.fallback!, later: 1 });
      return null;
    }
  }

  /** Its stored email is gone: said in the Scheduled folder until the person dismisses it. */
  private missing({ id }: Row) {
    logError('outbox email missing', new Error('A waiting email is no longer stored'), undefined, {
      id,
    });
    this.set(id, { state: 'failed', reason: 'mailMissing', later: 1 });
    return null;
  }

  /** Holds an email until `at`, or for the owner's undo time. Its draft stays until it is sent. */
  async hold({
    mail,
    draftId = null,
    source,
    sendId = null,
    at,
  }: {
    mail: IOutgoingMessage;
    /** Its draft in this mailbox. */
    draftId?: string | null;
    /** Its draft when that is in another mailbox, whose owner the caller has checked. */
    source?: DraftSource;
    sendId?: string | null;
    at?: number;
  }): Promise<HeldEmail | { refused: HoldRefusal }> {
    const owner = await this.owner();
    if (!owner) return { refused: 'mailboxNotFound' };
    const before = this.pressed(sendId);
    if (before) return before;
    const { scheduledAt: _, ...email } = mail;
    if (at === undefined) {
      // Said now, not after the undo time. The send itself still decides, and counts.
      const usage = await this.host.usage().catch(() => null);
      const refused = usage && overLimit(usage, everyoneOf(email).length);
      if (refused) return { refused };
    }
    const draftSeen = draftId ? await this.host.hasDraft(draftId).catch(() => null) : null;
    const draftMessage =
      draftId && email.threadId
        ? await this.host.draftMessage(draftId, email.threadId).catch(() => null)
        : null;
    const id = crypto.randomUUID();
    const stored = JSON.stringify(email);
    await this.host.mail.put(id, stored);
    // From here to the insert there is no await, so two holds at once can't both pass.
    const meanwhile = this.pressed(sendId);
    const refused = meanwhile
      ? null
      : (this.refusal(stored.length, draftId, source, at !== undefined) ??
        (draftSeen === false ? 'draftGone' : null));
    if (meanwhile || refused) {
      await this.forget(id);
      return meanwhile ?? { refused: refused! };
    }
    // An earlier try that failed: this email is its draft, sent again.
    if (draftId)
      this.host.storage.exec(
        `DELETE FROM mail_outbox
         WHERE draft_id = ? AND state = 'failed' AND later = 0 AND reason <> 'canceled'`,
        draftId,
      );
    const due = seconds(at ?? Date.now() + owner.undoSeconds * 1000);
    this.insert({
      id,
      user_id: owner.userId,
      later: at === undefined ? 0 : 1,
      state: 'held',
      due_at: due,
      recipients: recipientsOf(email),
      subject: email.subject,
      size: stored.length,
      draft_id: draftId,
      draft_seen: draftSeen ? 1 : 0,
      source: source?.draftId ?? draftId,
      source_mailbox: source?.mailboxId ?? null,
      source_send: source?.send ?? null,
      send_id: sendId,
      draft_message: draftMessage,
    });
    try {
      await this.wake();
    } catch (error) {
      await this.remove(id);
      throw error;
    }
    return heldOf(this.row(id)!);
  }

  /**
   * Keeps an email that was sent without waiting here once `thrown` says the rest of it must wait;
   * throws any other error on. `draftId`: its draft in this mailbox.
   */
  async waitFor(
    thrown: unknown,
    mail: IOutgoingMessage,
    draftId: string | null,
  ): Promise<{ waiting: HeldEmail }> {
    const fate = fateOf(thrown);
    if (fate.is !== 'waiting') throw thrown;
    const { reached } = fate;
    const failed = (
      message: string,
      code: string,
      otherwise: SendFate,
      options?: ConstructorParameters<typeof MailSendError>[4],
    ) =>
      new MailSendError(
        message,
        code,
        reached.length ? { is: 'partly', reached, rest: 'notSent' } : otherwise,
        [],
        options,
      );
    if (tooLong(Date.now(), fate.at))
      throw failed('It would wait too long', 'E_WAITED_TOO_LONG', {
        is: 'notSent',
        reason: 'waitedTooLong',
      });
    const id = crypto.randomUUID();
    let noRoom = false;
    // Nothing else sends the draft while its email is stored.
    if (draftId) this.setClaim(draftId, id, Date.now() + claimMs);
    try {
      const owner = await this.host.owner();
      if (!owner) throw noOwner();
      const stored = JSON.stringify(mail);
      await this.host.mail.put(id, stored);
      // From here to the insert there is no await, so two can't both take the last place.
      noRoom = !!this.noRoom('waiting', stored.length);
      if (noRoom) throw new Error('Too much mail is waiting');
      this.insert({
        id,
        user_id: owner.userId,
        later: 0,
        state: 'held',
        due_at: seconds(fate.at),
        recipients: recipientsOf(mail),
        reached: JSON.stringify(reached),
        subject: mail.subject,
        size: stored.length,
        draft_id: draftId,
        source: draftId,
        held_by: JSON.stringify(fate.heldBy),
        waits_from: Date.now(),
      });
      await this.wake();
      return { waiting: heldOf(this.row(id)!) };
    } catch (error) {
      await this.remove(id);
      throw noRoom
        ? failed('Too much mail is waiting', 'E_OUTBOX_FULL', NOT_SENT, {
            reason: 'outboxTooLarge',
          })
        : failed('The email could not be kept waiting', 'E_NOT_STARTED', TRY_AGAIN, {
            cause: error,
          });
    } finally {
      if (draftId) this.releaseDraft(draftId, id);
    }
  }

  /** The Waiting to send folder: mail its sending hours or a limit hold back. */
  async waiting(): Promise<HeldSend[]> {
    if (!(await this.owner())) return [];
    return this.rows(WAITING).map((row) => {
      const reached = JSON.parse(row.reached) as string[];
      return {
        id: row.id,
        to: (JSON.parse(row.recipients) as string[]).filter(
          (email) => !reached.includes(addressOf(email).toLowerCase()),
        ),
        subject: row.subject,
        queuedAt: new Date(row.waits_from!).toISOString(),
        heldBy: JSON.parse(row.held_by!) as HeldSend['heldBy'],
        estimatedSendAt: new Date(row.due_at).toISOString(),
        partly: reached.length > 0,
      };
    });
  }

  /**
   * Gives waiting mail these times where they are sooner than its own. None waits longer for it: a
   * stricter rule is met once its time comes.
   */
  async hasten(times: { id: string; at: number }[]) {
    const sooner = new Map(times.map(({ id, at }) => [id, seconds(Math.max(at, Date.now()))]));
    for (const { id, due_at } of this.rows(WAITING)) {
      const at = sooner.get(id);
      if (at !== undefined && at < due_at) this.set(id, { due_at: at });
    }
    await this.wake();
  }

  /** Sends waiting mail now, past its hours and pace; what became of each. */
  async sendWaiting(ids: string[]): Promise<SentNow[]> {
    if (!(await this.owner())) throw noOwner();
    for (const { id } of this.rows(WAITING))
      if (ids.includes(id)) this.set(id, { released: 1, due_at: Date.now() });
    await this.run();
    const rows = new Map(
      this.rows('id IN (SELECT value FROM json_each(?))', JSON.stringify(ids)).map((row) => [
        row.id,
        row,
      ]),
    );
    return ids.map((id): SentNow => {
      const row = rows.get(id);
      if (!row) return { id, is: 'notSent', reason: 'heldEmailNotFound' };
      if (row.state === 'sent') return { id, is: 'sent' };
      if (row.state === 'failed' || row.state === 'unconfirmed')
        return { id, is: 'notSent', reason: row.reason };
      // Another run may be sending it this moment.
      const at = row.state === 'held' ? new Date(row.due_at).toISOString() : null;
      return { id, is: 'waiting', at };
    });
  }

  /** The email an earlier try of the same press of Send left here, if any. */
  async asked(sendId: string) {
    return ((await this.owner()) && this.pressed(sendId)) || null;
  }

  /** The email of an earlier try of the same press of Send, whose answer was lost, as it is now. */
  private pressed(sendId: string | null): HeldEmail | undefined {
    const [row] = sendId ? this.rows('send_id = ?', sendId) : [];
    return row && heldOf(row);
  }

  private refusal(
    size: number,
    draftId: string | null,
    source: DraftSource | undefined,
    later: boolean,
  ): HoldRefusal | null {
    const from = source?.draftId ?? draftId;
    if (from) {
      const same = this.rows(
        "source = ? AND ifnull(source_mailbox, '') = ? AND (state <> 'failed' OR later = 1)",
        from,
        source?.mailboxId ?? '',
      );
      if (same.some((row) => row.state === 'sent')) return 'alreadySent';
      if (same.length) return 'emailWaiting';
    }
    const refused = draftId && this.sendRefusal(draftId);
    return refused ? refused.refused : this.noRoom(later ? 'later' : 'undo', size);
  }

  /** Why the mailbox can't keep one more email of `size`; null when it can. */
  private noRoom(as: 'undo' | 'later' | 'waiting', size: number) {
    if (as === 'later' && this.scheduledFull()) return 'full';
    const open = this.rows(`NOT ${SETTLED}`);
    const waiting = open.filter(isWaiting);
    if (
      as === 'undo' &&
      open.filter((row) => !row.later && !isWaiting(row)).length >= outboxConfig.maxUndo
    )
      return 'tooMany';
    const total = open.reduce((sum, row) => sum + row.size, size);
    return waiting.length >= outboxConfig.maxWaiting || total > outboxConfig.maxHeldMB * 1024 * 1024
      ? 'tooLarge'
      : null;
  }

  private scheduledFull() {
    return this.rows("later = 1 AND state <> 'sent'").length >= outboxConfig.maxScheduled;
  }

  /** Sends all that is due. Safe to call at any time, and twice at once. */
  async run() {
    const run: SendRun = {};
    try {
      for (const { id } of this.rows("state = 'held' AND due_at <= ?", Date.now()))
        await this.deliver(id, run);
      await this.cleanup();
    } finally {
      await this.wake();
    }
  }

  /** Drops what was settled long ago, and stored emails no row knows. */
  private async cleanup() {
    const before = Date.now() - keepMs;
    const old = this.rows(`${SETTLED} AND due_at <= ?`, before);
    if (!old.length) return;
    for (const { id } of old) await this.remove(id);
    try {
      // Only old ones: an email is stored just before its row is written.
      for (const { id, at } of await this.host.mail.list())
        if (at <= before && !this.row(id)) await this.forget(id);
    } catch (error) {
      logError('outbox cleanup', error, undefined, { level: 'warn' });
    }
  }

  private async deliver(id: string, run: SendRun) {
    let row = this.row(id);
    if (row?.state !== 'held') return;
    let mail: IOutgoingMessage | null;
    let draftGone: boolean;
    try {
      mail = await this.read(id);
      await this.host.open();
      const seen = row.draft_id ? await this.host.hasDraft(row.draft_id) : true;
      draftGone = seen === false || (seen === null && !!row.draft_seen);
      // Its claim ran out, and the draft was sent there or taken by another send.
      const source = sourceOf(row);
      if (source && !(await this.host.keepClaim(source))) draftGone = true;
      // Last, so a mailbox that just changed hands sends nothing its old owner left.
      const owner = await this.owner();
      if (!owner) throw noOwner();
      if (!owner.connected)
        throw new MailSendError('The mailbox must be reconnected', '401', {
          is: 'notSent',
          reason: 'reconnect',
        });
    } catch (error) {
      return this.notStarted(id, error);
    }
    // From here to the send there is no await: an undo either came first or is too late.
    row = this.row(id);
    if (row?.state !== 'held' || row.due_at > Date.now()) return;
    if (!mail) return void this.missing(row);
    if (draftGone) return this.notSent(row, 'draftGone');
    this.set(id, { state: 'sending' });
    try {
      const sent = await this.host.send(unreached(mail, row), row.draft_id, {
        id,
        released: !!row.released,
        run,
        reached: (address) => this.keepReached(id, [address]),
        leftOut: (addresses) => this.set(id, { left_out: JSON.stringify(addresses) }),
      });
      this.set(id, { state: 'sent', thread_id: sent?.threadId ?? mail.threadId ?? null });
      if (row.draft_id) this.setClaim(row.draft_id, '', KEPT);
    } catch (error) {
      const fate = fateOf(error);
      if (fate.is === 'notSent') return this.notSent(row, fate.reason ?? 'refused');
      if (fate.is === 'retryAt') return this.retry(row, fate.at);
      if (fate.is === 'waiting') {
        const since = row.waits_from ?? Date.now();
        if (tooLong(since, fate.at))
          return row.unclear ? this.unconfirmed(row, false) : this.toDrafts(row, 'waitedTooLong');
        return this.set(id, {
          state: 'held',
          held_by: JSON.stringify(fate.heldBy),
          waits_from: since,
          // Nothing went wrong, so its tries begin again.
          attempts: 0,
          due_at: seconds(fate.at),
        });
      }
      return fate.is === 'partly'
        ? this.unconfirmed(row, fate.rest === 'maybeSent', fate.reached)
        : this.unconfirmed(row, true);
    }
    this.host.sent(mail);
    await this.forget(id);
  }

  private unconfirmed(row: Row, unclear: boolean, more: string[] = []) {
    const still = unclear || !!row.unclear;
    const reached = this.keepReached(row.id, more);
    this.set(row.id, {
      state: 'unconfirmed',
      reason: !reached.size ? null : still ? 'partlyUnclear' : 'partly',
      unclear: still ? 1 : 0,
    });
  }

  /** Adds to who has the email, and returns them all: no later try sends it to them again. */
  private keepReached(id: string, more: string[]) {
    const reached = new Set([
      ...(JSON.parse(this.row(id)!.reached) as string[]),
      ...more.map((address) => addressOf(address).toLowerCase()),
    ]);
    this.set(id, { reached: JSON.stringify([...reached]) });
    return reached;
  }

  /** Nothing was sent: try again later, or say so once that can't help. */
  private async notStarted(id: string, error: unknown) {
    const row = this.row(id);
    if (row?.state !== 'held' || row.due_at > Date.now()) return;
    logError('outbox start', error, undefined, { level: 'warn' });
    const fate = fateOf(error);
    if (fate.is === 'notSent') return this.notSent(row, fate.reason ?? 'refused');
    return this.retry(row, fate.is === 'retryAt' ? fate.at : 0);
  }

  private async retry(row: Row, at: number) {
    if (row.attempts + 1 >= outboxConfig.retries) return this.notSent(row, 'unavailable');
    this.set(row.id, {
      state: 'held',
      attempts: row.attempts + 1,
      // Whole seconds: alarms fire on them.
      due_at: seconds(Math.max(at, Date.now() + outboxConfig.retrySeconds * 1000)),
    });
  }

  /** It did not go. One set for later waits in Scheduled; one just sent goes back to Drafts. */
  private async notSent(row: Row, reason: OutboxReason) {
    // This try reached nobody, but an earlier one did, or may have.
    if (row.reached !== '[]' || row.unclear) return this.unconfirmed(row, false);
    // Sent, deleted or replaced elsewhere: only the person knows whether it should still go.
    if (reason === 'draftGone')
      return this.set(row.id, {
        state: 'failed',
        reason,
        draft_id: null,
        source: null,
        source_mailbox: null,
        later: 1,
      });
    if (row.later) return this.set(row.id, { state: 'failed', reason });
    return this.toDrafts(row, reason);
  }

  /** Puts an email back in Drafts, for those who don't have it yet. */
  private async toDrafts(row: Row, reason: OutboxReason) {
    this.stop({ ...row, state: 'held' }, reason);
    const draftId = await this.toDraft(row.id);
    if (!draftId) return;
    // From now on the draft is the email; the row only says why.
    this.set(row.id, { state: 'failed', later: 0, draft_id: draftId });
    await this.forget(row.id);
    await this.freeSource(row.id);
  }

  /** Mail for the Scheduled folder: waiting for its time, or left there for the person to settle. */
  async scheduled(): Promise<ScheduledSend[]> {
    if (!(await this.owner())) return [];
    return this.rows(
      `(later = 1 AND state NOT IN ('sent', 'drafting') AND NOT ${WAITING}) OR state = 'unconfirmed'`,
    ).map((row) => ({
      id: row.id,
      to: JSON.parse(row.recipients) as string[],
      subject: row.subject,
      scheduledAt: new Date(row.due_at).toISOString(),
      state: row.state,
      reason: row.reason,
    }));
  }

  /**
   * Sends just pressed, to offer Undo again after the app reopens, and every email left for the
   * person to settle: a mailbox without a Scheduled folder shows those nowhere else. One that has
   * waited for its hours or a limit has no Undo any more, also while it goes.
   */
  async recent(): Promise<(OutboxStatus & { id: string; subject: string })[]> {
    if (!(await this.owner())) return [];
    return this.rows(
      `(later = 0 AND state IN ('held', 'sending') AND waits_from IS NULL) OR state = 'unconfirmed'
        OR (state = 'failed' AND (later = 1 OR reason <> 'canceled'))`,
    ).map((row) => ({
      id: row.id,
      subject: row.subject,
      ...statusOf(row),
    }));
  }

  async status(id: string): Promise<OutboxStatus | null> {
    if (!(await this.owner())) return null;
    const row = this.row(id);
    return row ? statusOf(row) : null;
  }

  /**
   * Why a draft can't be sent, changed, deleted or shown: its email is on its way, here or from
   * another mailbox, or it went. Null when it can.
   */
  draftRefusal(id: string): DraftRefusal | null {
    if (this.rows(`${OWNS_DRAFT} AND draft_id = ?`, id).length) return DRAFT_HELD;
    const claim = this.claim(id);
    if (!claim) return null;
    return claim.until === KEPT ? DRAFT_GONE : DRAFT_HELD;
  }

  /** The claim on a draft; one that ran out is no claim, so the draft is free again. */
  private claim(id: string) {
    const [claim] = this.host.storage.exec(
      'SELECT * FROM mail_draft_claim WHERE draft_id = ? AND until > ?',
      id,
      Date.now(),
    );
    return claim as { send: string; until: number } | undefined;
  }

  private setClaim(id: string, send: string, until: number) {
    this.host.storage.exec(
      'INSERT OR REPLACE INTO mail_draft_claim (draft_id, send, until) VALUES (?, ?, ?)',
      id,
      send,
      until,
    );
  }

  /** Why a send of this draft can't start. */
  private sendRefusal(id: string) {
    return this.going.has(id) ? DRAFT_HELD : this.draftRefusal(id);
  }

  /** Sends a draft right away, unless it is already going out or was sent or deleted. */
  async sendDraft<T>(id: string, send: () => Promise<T>): Promise<T | DraftRefusal> {
    const refused = this.sendRefusal(id);
    if (refused) return refused;
    this.going.add(id);
    try {
      if ((await this.host.hasDraft(id)) === false) return DRAFT_GONE;
      const sent = await send();
      this.setClaim(id, '', KEPT);
      return sent;
    } finally {
      this.going.delete(id);
    }
  }

  /**
   * Leaves an email that went out without waiting here as a draft for those it didn't reach: over
   * its own draft, or a new one, in mailbox `home` if given.
   */
  keepRest(mail: IOutgoingMessage, skip: string[], draftId: string | null, home?: string) {
    return this.host.saveDraft(asDraft({ ...mail, skip }, draftId), home);
  }

  /**
   * Takes this mailbox's draft for one send from another mailbox, so no other sends it too; null, or
   * why it can't. The same `send` may ask again. It runs out unless `keepClaim` follows.
   */
  async claimDraft(id: string, send: string): Promise<DraftRefusal | null> {
    const seen = await this.host.hasDraft(id).catch(() => null);
    // No await from here, so of two sends one gets it.
    const claim = this.claim(id);
    if (claim?.send !== send) {
      const refused = this.sendRefusal(id) ?? (seen === false ? DRAFT_GONE : null);
      if (refused) return refused;
    }
    if (claim?.send !== send || claim.until !== KEPT) this.setClaim(id, send, Date.now() + claimMs);
    return null;
  }

  /**
   * `send`'s email is on its way: the draft is never sent again, unless `releaseDraft` frees it.
   * A draft nobody has is taken for it: its claim ran out, or its mailbox was removed. False when
   * another send has the draft, or this mailbox is sending or has sent it. A draft changed since the
   * claim ran out stays an ordinary one: the email goes as it was, and what was written later is
   * neither lost nor marked as sent.
   */
  keepClaim(id: string, send: string) {
    if (this.changedSince(id)) return true;
    if (this.claim(id)?.send !== send && this.sendRefusal(id)) return false;
    this.setClaim(id, send, KEPT);
    return true;
  }

  /** Told once a draft was changed here, which a claim still running refuses (`draftRefusal`). */
  draftChanged(id: string) {
    this.host.storage.exec(
      'UPDATE mail_draft_claim SET send = ? WHERE draft_id = ? AND until <= ?',
      CHANGED,
      id,
      Date.now(),
    );
  }

  /** Whether a draft was changed after the claim on it ran out, and nothing took it since. */
  changedSince(id: string) {
    const [claim] = this.host.storage.exec(
      'SELECT 1 FROM mail_draft_claim WHERE draft_id = ? AND send = ? AND until <= ?',
      id,
      CHANGED,
      Date.now(),
    );
    return !!claim && !this.sendRefusal(id);
  }

  releaseDraft(id: string, send: string) {
    this.host.storage.exec(
      'DELETE FROM mail_draft_claim WHERE draft_id = ? AND send = ?',
      id,
      send,
    );
  }

  /** The same drafts, by the message they are in their thread. */
  draftMessagesHeld() {
    return new Set(this.rows(OWNS_DRAFT).map((row) => row.draft_message));
  }

  has(id: string) {
    return !!this.row(id);
  }

  /**
   * Stops an email and leaves it in Drafts, or dismisses one that can't be sent. `stopped` is false
   * when it is too late, so nobody is told an email that left was undone; `draftId` is null while
   * it is still being saved, or when it could not be. Null for an email this mailbox doesn't know.
   * `home`: the mailbox the person has open, which gets the draft unless this one has it already;
   * `draftMailbox` says when it did. One mailbox only, so the email can't be sent from both.
   */
  async cancel(id: string, home?: string): Promise<Canceled | null> {
    if (!(await this.owner())) throw noOwner();
    const row = this.row(id);
    if (!row) return null;
    if (row.state === 'sending' || row.state === 'sent') return { stopped: false, draftId: null };
    if (row.state === 'drafting') return { stopped: true, draftId: null };
    if (isSettled(row) || row.reason === 'mailMissing') {
      if (row.reason !== 'canceled') await this.settle(id, row.draft_id);
      return canceled(row.draft_id, row.draft_mailbox);
    }
    this.stop(row);
    const draftMailbox = (!row.draft_id && home) || null;
    const draftId = await this.toDraft(id, draftMailbox ?? undefined);
    if (draftId) await this.settle(id, draftId, draftMailbox);
    return canceled(draftId, draftId && draftMailbox);
  }

  /**
   * Sends it at `at`, or now: a new time, a try after a failure, or a resend the person chose.
   * Returns why it can't, or null.
   */
  async reschedule(
    id: string,
    at?: number,
  ): Promise<
    'heldEmailNotFound' | 'alreadySent' | 'emailWaiting' | 'emailInDrafts' | 'full' | null
  > {
    if (!(await this.owner())) throw noOwner();
    const row = this.row(id);
    if (!row) return 'heldEmailNotFound';
    if (row.state === 'sending' || row.state === 'sent') return 'alreadySent';
    if (row.state === 'drafting' || isSettled(row)) return 'emailInDrafts';
    if (at !== undefined && !row.later && this.scheduledFull()) return 'full';
    this.set(id, {
      state: 'held',
      reason: null,
      attempts: 0,
      held_by: null,
      waits_from: null,
      released: null,
      ...(at === undefined ? { due_at: Date.now() } : { later: 1, due_at: seconds(at) }),
    });
    await (at === undefined ? this.run() : this.wake());
    return null;
  }
}

const sourceOf = (row?: Row): DraftSource | null =>
  row?.source && row.source_mailbox && row.source_send
    ? { mailboxId: row.source_mailbox, draftId: row.source, send: row.source_send }
    : null;

export interface Canceled {
  stopped: boolean;
  draftId: string | null;
  draftMailbox?: string;
}
const canceled = (draftId: string | null, draftMailbox: string | null): Canceled => ({
  stopped: true,
  draftId,
  ...(draftMailbox && { draftMailbox }),
});

const noOwner = () => new Error('No owner found for the mailbox');

/** The email for those who don't have it yet. */
const unreached = (mail: IOutgoingMessage, { reached }: Row): IOutgoingMessage => {
  const skip = JSON.parse(reached) as string[];
  return skip.length ? { ...mail, skip } : mail;
};

const isSettled = (row: Row) => row.state === 'sent' || (row.state === 'failed' && !row.later);

const isWaiting = (row: Row) => row.state === 'held' && row.held_by !== null;

/** Whether waiting from `since` until `at` is longer than an email may. */
const tooLong = (since: number, at: number) => at - since > outboxConfig.maxWaitDays * 86_400_000;

const everyoneOf = ({ to, cc = [], bcc = [] }: IOutgoingMessage) => [...to, ...cc, ...bcc];
const recipientsOf = (mail: IOutgoingMessage) =>
  JSON.stringify(everyoneOf(mail).map(({ email }) => email));

const heldOf = (row: Row): HeldEmail => ({
  id: row.id,
  dueAt: new Date(row.due_at).toISOString(),
  state: row.state,
  waiting: isWaiting(row),
});

const statusOf = (row: Row): OutboxStatus => ({
  dueAt: new Date(row.due_at).toISOString(),
  state: row.state,
  waiting: isWaiting(row),
  reason: row.reason,
  threadId: row.thread_id,
  draftId: row.draft_id,
  inScheduled: (!!row.later && !isWaiting(row)) || row.state === 'unconfirmed',
  leftOut: JSON.parse(row.left_out ?? '[]') as string[],
});
