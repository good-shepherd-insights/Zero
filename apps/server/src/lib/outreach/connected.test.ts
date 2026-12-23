import {
  MailSendError,
  NOT_SENT,
  type MailManager,
  type SendFate,
  type SendingRuleInput,
} from '../driver/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildOutgoingMime, crlf } from '../driver/outgoing-mime';
import type { IOutgoingMessage } from '../../types';
import { outboxConfig } from '../outbox-config';
import { outboxOf } from '../testing/outbox';

vi.mock('cloudflare:workers', () => ({ RpcTarget: class {}, env: {} }));
vi.mock('../../env', () => ({ env: {} }));
vi.mock('./business', () => ({ sendingBusiness: async () => ({ id: 'biz' }) }));
vi.mock('../server-utils', () => ({
  getZeroAgent: vi.fn(),
  getZeroSocketAgent: vi.fn(),
  withFreshDb: vi.fn(),
  withDb: (run: (db: unknown) => unknown) =>
    run({ query: { connection: { findFirst: async () => ({ id: 'box' }) } } }),
}));
/** What the business's connected mailboxes sent today, and what they may. */
const business = {
  sent: 0,
  daily: 100,
  month: 0,
  over: 'day' as 'day' | 'month',
  refunds: 0,
  asked: 0,
};
vi.mock('../usage', async (original) => ({
  ...(await original<object>()),
  postgresSendPool: () => ({
    reserve: async () => {
      business.asked++;
      if (business.sent >= business.daily) return business.over;
      business.sent++;
      return null;
    },
    release: async () => {
      business.sent--;
      business.refunds++;
    },
    usage: async () => ({
      sentToday: business.sent,
      dailyLimit: business.daily,
      sentThisMonth: business.month,
      monthlyLimit: 1000,
    }),
  }),
}));
const { capabilitiesOf, ConnectedMarketing } = await import('./connected');
const { sendCopies } = await import('./copies');

const mail: IOutgoingMessage = {
  to: ['one', 'two', 'three'].map((name) => ({ email: `${name}@x.test` })),
  subject: 'Offer',
  message: '<p>Hi</p>',
  attachments: [],
  headers: {},
};
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// Tuesday noon UTC.
const noon = Date.UTC(2026, 11, 22, 12);
const outreach = { providerId: 'google', mailType: 'outreach' };
const perHour = (amount: number) =>
  ({ kind: 'limit', scope: 'from_address', amount, perSeconds: 3600 }) as const;
const officeHours: SendingRuleInput = {
  kind: 'hours',
  timezone: 'UTC',
  windows: [{ days: [0, 1, 2, 3, 4], startMinute: 540, endMinute: 1020 }],
  jitterMinutes: 0,
};

/** A connected marketing mailbox whose provider answers what `trouble` says for a person. */
const mailbox = (kind = outreach) => {
  const { host, blobs, outbox, hold } = outboxOf(mail);
  const marketing = ConnectedMarketing.of(kind, 'box', host.storage, () => outbox)!;
  const went: string[] = [];
  const trouble = new Map<string, SendFate>();
  const driver = {
    hasDraft: () => false,
    deleteDraft: async () => {},
    create: async ({ to }: IOutgoingMessage) => {
      const { email } = to[0]!;
      const fate = trouble.get(email);
      trouble.delete(email);
      if (fate) throw new MailSendError('no', 'CODE', fate);
      went.push(email.split('@')[0]!);
      return {};
    },
  } as unknown as MailManager;
  const terms = async (people: string[]) =>
    new Map(people.map((address) => [address, { footer: '', headers: {} }]));
  host.send.mockImplementation(async (email, draftId, held) => {
    await sendCopies(driver, email, draftId, terms, null, held, marketing.pass(held));
  });
  /** Sends without holding it here first, as the assistants do. */
  const direct = (email = mail, largestMB: number | null = null) =>
    sendCopies(driver, email, null, terms, largestMB, undefined, marketing.pass());
  const until = async (time: number) => {
    vi.setSystemTime(time);
    await outbox.run();
  };
  return { host, blobs, outbox, hold, marketing, went, trouble, direct, until };
};

beforeEach(() => {
  vi.useFakeTimers({ now: noon, toFake: ['Date'] });
  Object.assign(business, { sent: 0, daily: 100, month: 0, over: 'day', refunds: 0, asked: 0 });
});
afterEach(() => vi.useRealTimers());

describe('what a mailbox offers', () => {
  it('is hours and pace only where its mail can wait, and only for marketing email', () => {
    expect(capabilitiesOf(outreach)?.sending).toMatchObject({
      queue: true,
      sendingHours: true,
      rateLimits: { scopes: ['from_address', 'to_address', 'to_domain'] },
    });
    expect(capabilitiesOf({ ...outreach, providerId: 'microsoft' })?.sending).toMatchObject({
      queue: false,
      sendingHours: false,
      rateLimits: null,
      suppressions: true,
    });
    expect(capabilitiesOf({ providerId: 'google', mailType: null })?.sending).toBeUndefined();
    // A provider that manages it keeps its own.
    expect(
      capabilitiesOf({ providerId: 'aiinbx', mailType: null })?.sending?.schedule,
    ).toBeTruthy();
    expect(
      ConnectedMarketing.of({ providerId: 'aiinbx', mailType: null }, 'box', null!, null!),
    ).toBeNull();
  });
});

describe('an email larger than its provider sends', () => {
  it('uses no pace and is not counted', async () => {
    const { marketing, went, direct } = mailbox();
    await marketing.sending.saveRule(perHour(3));
    await expect(direct(mail, 0)).rejects.toMatchObject({
      fate: { is: 'notSent', reason: 'emailTooLarge' },
    });
    expect(business.asked).toBe(0);
    await direct();
    expect(went).toEqual(['one', 'two', 'three']);
  });

  it('is refused before Outlook would: files of the whole limit fit one 4 MB request', async () => {
    const { largestEmailMB } = capabilitiesOf({ ...outreach, providerId: 'microsoft' })!;
    const file = Buffer.alloc(largestEmailMB! * 1_000_000).toString('base64');
    const { raw } = await buildOutgoingMime(
      {
        ...mail,
        attachments: [
          { name: 'a.pdf', type: 'application/pdf', size: 0, lastModified: 0, base64: file },
        ],
      },
      { defaultFrom: 'me@x.test' },
    );
    // As `sendMime` posts it.
    expect(Buffer.from(crlf(raw)).toString('base64').length).toBeLessThan(4_000_000);
  });
});

describe('waiting for a limit', () => {
  it('sends what fits, keeps the rest until there is room, and nobody gets it twice', async () => {
    const { outbox, hold, marketing, went, until } = mailbox();
    await marketing.sending.saveRule(perHour(2));
    const id = await hold();
    await until(noon + 5000);
    expect(went).toEqual(['one', 'two']);
    expect(await outbox.status(id)).toMatchObject({ state: 'held', waiting: true });
    expect(await marketing.sending.held()).toEqual([
      {
        id,
        to: ['three@x.test'],
        subject: 'Offer',
        queuedAt: new Date(noon + 5000).toISOString(),
        heldBy: { kind: 'limit', ruleId: (await marketing.sending.rules())[0]!.id },
        estimatedSendAt: new Date(noon + 5000 + HOUR).toISOString(),
        partly: true,
      },
    ]);
    // It is in no other list, and its undo time is over.
    expect(await outbox.scheduled()).toEqual([]);
    expect(await outbox.recent()).toEqual([]);
    await until(noon + HOUR);
    expect(went).toHaveLength(2);
    await until(noon + 5000 + HOUR);
    expect(went).toEqual(['one', 'two', 'three']);
    expect(await outbox.status(id)).toMatchObject({ state: 'sent', waiting: false });
  });

  it('never lets two sends at once take the last place together', async () => {
    const { marketing, went, direct } = mailbox();
    await marketing.sending.saveRule(perHour(4));
    const other = { ...mail, to: ['four', 'five', 'six'].map((n) => ({ email: `${n}@x.test` })) };
    const ends = await Promise.allSettled([direct(), direct(other)]);
    expect(went).toHaveLength(4);
    expect(business.sent).toBe(4);
    const reached = ends.flatMap((end) =>
      end.status === 'rejected' ? (end.reason as MailSendError).fate : [],
    );
    expect(reached.every((fate) => fate.is === 'waiting')).toBe(true);
  });

  it('gives the pace back when the business is over its limit, and waits for the next day', async () => {
    const { hold, marketing, went, until } = mailbox();
    await marketing.sending.saveRule(perHour(2));
    await marketing.sending.saveRule(officeHours);
    business.daily = 1;
    await hold();
    await until(noon + 5000);
    expect(went).toEqual(['one']);
    // Midnight UTC is outside the hours, so 9:00.
    const morning = Date.UTC(2026, 11, 23, 9);
    const [held] = await marketing.sending.held();
    expect(held).toMatchObject({
      estimatedSendAt: new Date(morning).toISOString(),
      heldBy: { kind: 'day' },
    });
    // Only one of the two places of the hour was used.
    business.daily = 100;
    vi.setSystemTime(noon + 6000);
    await marketing.sending.sendNow([held!.id]);
    expect(went).toEqual(['one', 'two', 'three']);
  });

  it('asks for the business once in a run after its day is over, and again the next day', async () => {
    const { hold, marketing, went, until } = mailbox();
    business.daily = 0;
    for (let i = 0; i < 5; i++) await hold();
    await until(noon + 5000);
    expect(business.asked).toBe(1);
    const midnight = Date.UTC(2026, 11, 23);
    const held = await marketing.sending.held();
    expect(held).toHaveLength(5);
    for (const email of held)
      expect(email).toMatchObject({
        heldBy: { kind: 'day' },
        estimatedSendAt: new Date(midnight).toISOString(),
      });
    // Two places: two copies go, the third asks and is told no, and nobody asks after that.
    business.daily = 2;
    await until(midnight);
    expect(went).toEqual(['one', 'two']);
    expect(business.asked).toBe(4);
  });

  it('stops for the month: nobody is kept waiting for one', async () => {
    const { outbox, hold, went, until } = mailbox();
    Object.assign(business, { daily: 1, over: 'month' });
    const id = await hold();
    await until(noon + 5000);
    expect(went).toEqual(['one']);
    expect(await outbox.status(id)).toMatchObject({ state: 'unconfirmed', reason: 'partly' });
  });

  it('refuses at the day limit where mail can not wait', async () => {
    const { direct } = mailbox({ ...outreach, providerId: 'microsoft' });
    business.daily = 0;
    await expect(direct()).rejects.toMatchObject({ fate: { is: 'notSent', reason: 'dayLimit' } });
  });
});

describe('counts', () => {
  it('go back once for a copy that did not leave, and stay when that is unclear', async () => {
    const { marketing, trouble, direct, went } = mailbox();
    await marketing.sending.saveRule(perHour(1));
    trouble.set('one@x.test', NOT_SENT);
    await expect(direct()).rejects.toThrow('no');
    expect(business).toMatchObject({ sent: 0, refunds: 1 });
    trouble.set('one@x.test', { is: 'maybeSent' });
    await expect(direct()).rejects.toThrow('no');
    expect(business).toMatchObject({ sent: 1, refunds: 1 });
    // The hour's one place is taken by the copy that may have gone.
    await expect(direct()).rejects.toMatchObject({ fate: { is: 'waiting', reached: [] } });
    expect(went).toEqual([]);
  });
});

describe('a rule that changes', () => {
  const evening = Date.UTC(2026, 11, 22, 20);
  const morning = Date.UTC(2026, 11, 23, 9);
  const to = (name: string) => ({ mail: { ...mail, to: [{ email: `${name}@x.test` }] } });
  const evenings = async (names: string[], box = mailbox()) => {
    await box.marketing.sending.saveRule(officeHours);
    vi.setSystemTime(evening);
    const ids: string[] = [];
    for (const name of names) ids.push(await box.hold(to(name)));
    await box.until(evening + 5000);
    const [hours] = await box.marketing.sending.rules();
    return { ...box, ids, hours: hours!.id };
  };
  const times = async ({ marketing }: ReturnType<typeof mailbox>) =>
    (await marketing.sending.held()).map(({ estimatedSendAt }) => Date.parse(estimatedSendAt!));

  it('lets waiting mail go oldest first once the hours are off, as far as a limit allows', async () => {
    const box = await evenings(['ann', 'bo', 'cy']);
    expect(await times(box)).toEqual([morning, morning, morning]);
    await box.marketing.sending.saveRule(perHour(2));
    await box.marketing.sending.switchHours(box.hours, false);
    expect(box.went).toEqual([]);
    expect(box.host.wake).toHaveBeenLastCalledWith(evening + 5000);
    await box.until(evening + 5000);
    expect(box.went).toEqual(['ann', 'bo']);
    expect(await box.marketing.sending.held()).toMatchObject([
      { id: box.ids[2], heldBy: { kind: 'limit' } },
    ]);
    expect(await times(box)).toEqual([evening + 5000 + HOUR]);
  });

  it('gives waiting mail no later time, and does not put it in Drafts', async () => {
    const box = mailbox();
    await box.direct({ ...mail, to: [{ email: 'zed@x.test' }] });
    await evenings(['ann'], box);
    // One a month, and it is taken: past the longest wait.
    await box.marketing.sending.saveRule({ ...perHour(1), perSeconds: 30 * 86_400 });
    await box.outbox.run();
    expect(await times(box)).toEqual([morning]);
    expect(box.host.saveDraft).not.toHaveBeenCalled();
  });

  it('leaves mail for a chosen time, in its undo time or being sent as it is', async () => {
    const box = await evenings(['ann']);
    const chosen = await box.hold({ ...to('later'), at: evening + DAY });
    const undo = await box.hold(to('undo'));
    let leave = () => {};
    box.host.send.mockImplementationOnce(() => new Promise<void>((done) => (leave = done)));
    const sending = await box.hold({ ...to('going'), at: evening + 6000 });
    vi.setSystemTime(evening + 6000);
    const run = box.outbox.run();
    await vi.waitFor(async () =>
      expect(await box.outbox.status(sending)).toMatchObject({ state: 'sending' }),
    );
    const before = await Promise.all([chosen, undo, sending].map((id) => box.outbox.status(id)));
    await box.marketing.sending.switchHours(box.hours, false);
    expect(await Promise.all([chosen, undo, sending].map((id) => box.outbox.status(id)))).toEqual(
      before,
    );
    expect((await times(box))[0]).toBeLessThan(morning);
    leave();
    await run;
    expect(await box.outbox.status(sending)).toMatchObject({ state: 'sent' });
  });

  it('sends nothing twice when it meets a run of the outbox', async () => {
    const box = await evenings(['ann', 'bo']);
    vi.setSystemTime(morning);
    await Promise.all([
      box.outbox.run(),
      box.marketing.sending.switchHours(box.hours, false),
      box.outbox.run(),
    ]);
    await box.outbox.run();
    expect(box.went).toEqual(['ann', 'bo']);
  });
});

describe('sending waiting mail now', () => {
  it('passes the hours and the pace, not the limit of the day', async () => {
    const { outbox, hold, marketing, went, until } = mailbox();
    await marketing.sending.saveRule(officeHours);
    await marketing.sending.saveRule(perHour(1));
    const evening = Date.UTC(2026, 11, 22, 20);
    vi.setSystemTime(evening);
    const id = await hold();
    await until(evening + 5000);
    expect(went).toEqual([]);
    business.daily = 2;
    const midnight = Date.UTC(2026, 11, 23);
    expect(await marketing.sending.sendNow([id])).toEqual([
      { id, is: 'waiting', at: new Date(midnight).toISOString() },
    ]);
    expect(went).toEqual(['one', 'two']);
    expect(await marketing.sending.held()).toMatchObject([
      { estimatedSendAt: new Date(midnight).toISOString(), heldBy: { kind: 'day' } },
    ]);
    // Sent now stays sent now: it doesn't wait for the morning.
    business.sent = 0;
    await until(midnight);
    expect(went).toEqual(['one', 'two', 'three']);
    expect(await outbox.status(id)).toMatchObject({ state: 'sent' });
  });
});

describe('what became of waiting mail', () => {
  it('is said of each email sent now, with why one did not go', async () => {
    const { hold, marketing, trouble, until } = mailbox();
    await marketing.sending.saveRule(perHour(1));
    // One place an hour: the first waits for two people, the others for all three.
    const [some, none, all] = [await hold(), await hold(), await hold()];
    await until(noon + 5000);
    trouble.set('two@x.test', NOT_SENT);
    trouble.set('one@x.test', NOT_SENT);
    expect(await marketing.sending.sendNow([all, some, none, 'gone'])).toEqual([
      { id: all, is: 'sent' },
      { id: some, is: 'notSent', reason: 'partly' },
      { id: none, is: 'notSent', reason: 'refused' },
      { id: 'gone', is: 'notSent', reason: 'heldEmailNotFound' },
    ]);
  });

  it('is told when the app opens, but not while it waits or goes', async () => {
    const { host, outbox, hold, marketing, until } = mailbox();
    await marketing.sending.saveRule(perHour(1));
    const id = await hold();
    await until(noon + 5000);
    let seen: unknown;
    const send = host.send.getMockImplementation()!;
    host.send.mockImplementationOnce(async (...args) => {
      seen = await outbox.recent();
      return send(...args);
    });
    business.daily = 1;
    business.over = 'month';
    await marketing.sending.sendNow([id]);
    expect(seen).toEqual([]);
    expect(await outbox.recent()).toMatchObject([{ id, state: 'unconfirmed', reason: 'partly' }]);
  });
});

describe('when mail can go again', () => {
  it('is said only at the limit of the day, where mail waits, and not once the month is over', async () => {
    const midnight = new Date(Date.UTC(2026, 11, 23)).toISOString();
    const { marketing } = mailbox();
    Object.assign(business, { sent: 99 });
    expect(await marketing.usage()).not.toHaveProperty('resumesAt');
    business.sent = 100;
    expect(await marketing.usage()).toMatchObject({ resumesAt: midnight });
    const outlook = mailbox({ ...outreach, providerId: 'microsoft' });
    expect(await outlook.marketing.usage()).not.toHaveProperty('resumesAt');
    business.month = 1000;
    expect(await marketing.usage()).not.toHaveProperty('resumesAt');
  });
});

describe('waiting too long', () => {
  it('goes back to Drafts for those who are left, with the reason', async () => {
    const { host, outbox, hold, marketing, until } = mailbox();
    await marketing.sending.saveRule(perHour(1));
    const id = await hold();
    await until(noon + 5000);
    business.daily = 1;
    let time = noon + 5000;
    for (;;) {
      const [held] = await marketing.sending.held();
      if (!held) break;
      await until((time = Date.parse(held.estimatedSendAt!)));
    }
    // It was tried every day until the next one was too far.
    expect(Math.floor((time - noon) / DAY)).toBe(outboxConfig.maxWaitDays - 1);
    expect(await outbox.status(id)).toMatchObject({
      state: 'failed',
      reason: 'waitedTooLong',
      draftId: 'new-draft',
      inScheduled: false,
    });
    expect(host.saveDraft).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ to: 'two@x.test, three@x.test' }),
      undefined,
    );
  });
});

describe('mail sent without being held first', () => {
  it('waits here for those who are left, with its draft', async () => {
    const { outbox, marketing, went, direct, until } = mailbox();
    await marketing.sending.saveRule(perHour(1));
    const error = await direct().catch((thrown: unknown) => thrown);
    const { waiting } = await outbox.waitFor(error, mail, 'd1');
    expect(waiting).toMatchObject({ state: 'held', waiting: true });
    expect(waiting.dueAt).toBe(new Date(noon + HOUR).toISOString());
    expect(outbox.draftRefusal('d1')).toEqual({ refused: 'emailWaiting' });
    await until(noon + HOUR);
    await until(noon + 2 * HOUR);
    expect(went).toEqual(['one', 'two', 'three']);
  });

  it('keeps only so many waiting, and says so', async () => {
    const { blobs, outbox, marketing, direct } = mailbox();
    await marketing.sending.saveRule(officeHours);
    vi.setSystemTime(Date.UTC(2026, 11, 22, 20));
    const nobody = await direct().catch((thrown: unknown) => thrown);
    const some = new MailSendError('Waits', 'E_WAITING', {
      ...((nobody as MailSendError).fate as Extract<SendFate, { is: 'waiting' }>),
      reached: ['one@x.test'],
    });
    for (let i = 1; i < outboxConfig.maxWaiting; i++) await outbox.waitFor(nobody, mail, null);
    // Two at once can't both take the last place.
    const [kept, refused] = await Promise.allSettled([
      outbox.waitFor(nobody, mail, null),
      outbox.waitFor(nobody, mail, 'd1'),
    ]);
    expect(kept.status).toBe('fulfilled');
    expect(refused).toMatchObject({ reason: { refusal: { notSent: 'outboxTooLarge' } } });
    await expect(outbox.waitFor(some, mail, 'd1')).rejects.toMatchObject({
      fate: { is: 'partly', reached: ['one@x.test'], rest: 'notSent' },
    });
    expect(outbox.draftRefusal('d1')).toBeNull();
    expect(await outbox.hold({ mail })).toEqual({ refused: 'tooLarge' });
    expect(blobs.size).toBe(outboxConfig.maxWaiting);
  });

  it('keeps only so much mail waiting', async () => {
    const { outbox, marketing, direct } = mailbox();
    await marketing.sending.saveRule(perHour(1));
    const error = await direct().catch((thrown: unknown) => thrown);
    const message = 'x'.repeat((outboxConfig.maxHeldMB / 2) * 1024 * 1024);
    await outbox.waitFor(error, { ...mail, message }, null);
    await expect(outbox.waitFor(error, { ...mail, message }, null)).rejects.toMatchObject({
      fate: { is: 'partly' },
    });
  });

  it('says who has it when it can not be kept, and frees its draft', async () => {
    const { host, outbox, marketing, direct } = mailbox();
    await marketing.sending.saveRule(perHour(1));
    const error = await direct().catch((thrown: unknown) => thrown);
    host.wake.mockRejectedValueOnce(new Error('down'));
    await expect(outbox.waitFor(error, mail, 'd1')).rejects.toMatchObject({
      fate: { is: 'partly', reached: ['one@x.test'], rest: 'notSent' },
    });
    expect(await marketing.sending.held()).toEqual([]);
    expect(outbox.draftRefusal('d1')).toBeNull();
    // Any other failure is passed on as it was.
    const other = new Error('other');
    await expect(outbox.waitFor(other, mail, null)).rejects.toBe(other);
  });
});
