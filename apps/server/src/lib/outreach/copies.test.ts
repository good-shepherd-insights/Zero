import { aiInbxMailbox, fakeFetch, json } from '../testing/aiinbx';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { IOutgoingMessage } from '../../types';
import { aiInbxTransport } from '../driver/aiinbx';
import { outboxOf } from '../testing/outbox';
import { sendCopies } from './copies';
import { Outbox } from '../outbox';

const mail: IOutgoingMessage = {
  to: [{ email: 'one@x.test', name: 'One' }, { email: 'two@x.test' }],
  cc: [{ email: 'Three@x.test' }, { email: 'ONE@x.test' }],
  bcc: [{ email: 'four@x.test' }, { email: 'five@x.test' }],
  subject: 'Offer',
  // A picture in the text: it must not make a second try a different email.
  message: '<p>Hi <img src="data:image/png;base64,aGVsbG8="></p>',
  attachments: [],
  headers: {},
};
const everyone = ['one', 'two', 'three', 'four', 'five'].map((name) => `${name}@x.test`);

/** AI Inbx as its documentation describes it: a key it knows sends nothing again. */
const fakeAiInbx = (options: { sentToday?: number; suppressed?: string } = {}) => {
  const kept = new Map<string, { body: string; answer: object }>();
  const went: string[] = [];
  /** What happens to the next copies for these people, instead of an ordinary answer. */
  const trouble = new Map<string, 'refused' | 'answerLost' | 'neverEnds'>();
  const { fetcher, calls } = fakeFetch((_, init) => {
    const body = String(init!.body);
    const to: string = JSON.parse(body).to[0].toLowerCase();
    const wrong = trouble.get(to);
    trouble.delete(to);
    if (wrong === 'refused') return json({ code: 'allowance_reached' }, 402);
    if (wrong === 'neverEnds') return new Promise(() => {}) as never;
    const key = new Headers(init!.headers).get('Idempotency-Key');
    const before = key && kept.get(key);
    if (before)
      return before.body === body
        ? json(before.answer, 200)
        : json({ code: 'idempotency_key_reused' }, 409);
    const suppressed = to === options.suppressed ? [to] : [];
    if (!suppressed.length) went.push(to);
    const answer = { id: `eml_${went.length}`, message_id: `m${went.length}@cold.test` };
    if (key) kept.set(key, { body, answer: { ...answer, suppressed: [] } });
    if (wrong === 'answerLost') throw new TypeError('fetch failed');
    return json({ ...answer, suppressed });
  });
  const driver = aiInbxMailbox({
    transport: aiInbxTransport('key', fetcher),
    sentToday: options.sentToday,
  });
  return { driver, calls, went, trouble, asked: () => calls.map(({ body }) => body!.to).flat() };
};

/** The email in the outbox of a mailbox that sends through it, just before it is due. */
const held = async (aiInbx: ReturnType<typeof fakeAiInbx>) => {
  const { host, outbox, hold } = outboxOf(mail);
  host.send.mockImplementation((email, draftId, held) =>
    sendCopies(aiInbx.driver, email, draftId, held),
  );
  const id = await hold();
  vi.advanceTimersByTime(5000);
  return { host, outbox, id };
};

beforeEach(() => vi.useFakeTimers({ now: Date.UTC(2026, 11, 22, 12), toFake: ['Date'] }));
afterEach(() => vi.useRealTimers());

it('gives each person one copy that names nobody else', async () => {
  const { driver, calls, asked } = fakeAiInbx();
  await sendCopies(driver, mail, null);
  expect(asked().map((to) => String(to).toLowerCase())).toEqual(everyone);
  for (const { body } of calls) {
    const own = String(body!.to).toLowerCase();
    for (const other of everyone.filter((address) => address !== own))
      expect(JSON.stringify(body).toLowerCase()).not.toContain(other);
  }
});

it('sends copies 3, 4 and 5 only when copy 3 had failed', async () => {
  const aiInbx = fakeAiInbx();
  const { outbox, id } = await held(aiInbx);
  aiInbx.trouble.set('three@x.test', 'refused');
  await outbox.run();
  expect(await outbox.status(id)).toMatchObject({ state: 'unconfirmed', reason: 'partly' });
  aiInbx.calls.length = 0;
  await outbox.reschedule(id);
  expect(aiInbx.asked()).toEqual(['Three@x.test', 'four@x.test', 'five@x.test']);
  expect(aiInbx.went).toEqual(everyone);
  expect((await outbox.status(id))?.state).toBe('sent');
});

it('does the same when the mailbox was cut off during copy 3', async () => {
  const aiInbx = fakeAiInbx();
  const { host, outbox, id } = await held(aiInbx);
  aiInbx.trouble.set('three@x.test', 'neverEnds');
  void outbox.run();
  await vi.waitFor(() => expect(aiInbx.calls).toHaveLength(3));
  const restarted = new Outbox(host);
  expect(await restarted.status(id)).toMatchObject({
    state: 'unconfirmed',
    reason: 'partlyUnclear',
  });
  aiInbx.calls.length = 0;
  await restarted.reschedule(id);
  expect(aiInbx.asked()).toEqual(['Three@x.test', 'four@x.test', 'five@x.test']);
  expect(aiInbx.went).toEqual(everyone);
});

it('counts a copy whose answer was lost, and sends it once', async () => {
  const aiInbx = fakeAiInbx();
  const { outbox, id } = await held(aiInbx);
  aiInbx.trouble.set('three@x.test', 'answerLost');
  await outbox.run();
  expect(await outbox.status(id)).toMatchObject({ state: 'unconfirmed', reason: 'partlyUnclear' });
  // Nothing in a copy may come from the time it is sent.
  vi.advanceTimersByTime(3_600_000);
  await outbox.reschedule(id);
  expect(aiInbx.asked().filter((to) => to === 'Three@x.test')).toHaveLength(2);
  expect(aiInbx.went).toEqual(everyone);
  expect((await outbox.status(id))?.state).toBe('sent');
});

it('never counts a copy whose key was used for another text', async () => {
  const aiInbx = fakeAiInbx();
  const { host, outbox, id } = await held(aiInbx);
  aiInbx.trouble.set('three@x.test', 'answerLost');
  await outbox.run();
  // The signature or postal address was changed between the two tries.
  const changed = { ...mail, message: '<p>Hello</p>' };
  host.send.mockImplementation((email, draftId, held) =>
    sendCopies(aiInbx.driver, { ...changed, skip: email.skip }, draftId, held),
  );
  await outbox.reschedule(id);
  expect(await outbox.status(id)).toMatchObject({ state: 'unconfirmed', reason: 'partlyUnclear' });
  // It is still among those a third try is for.
  aiInbx.calls.length = 0;
  await outbox.reschedule(id);
  expect(aiInbx.asked()).toEqual(['Three@x.test']);
});

it('sends nothing more when it was cut off after the last copy', async () => {
  const aiInbx = fakeAiInbx();
  const { host, outbox, id } = await held(aiInbx);
  host.send.mockImplementationOnce(async (email, draftId, held) => {
    await sendCopies(aiInbx.driver, email, draftId, held);
    return new Promise(() => {});
  });
  void outbox.run();
  await vi.waitFor(() => expect(aiInbx.went).toHaveLength(5));
  await new Promise((resolve) => setTimeout(resolve));
  const restarted = new Outbox(host);
  await restarted.reschedule(id);
  expect(aiInbx.calls).toHaveLength(5);
  expect((await restarted.status(id))?.state).toBe('sent');
});

it('starts no copy when they can’t all go', async () => {
  const full = fakeAiInbx({ sentToday: 6 });
  await expect(sendCopies(full.driver, mail, null)).rejects.toMatchObject({
    fate: { is: 'notSent', reason: 'dayLimit' },
  });
  const later = fakeAiInbx();
  const withSelf = {
    ...mail,
    cc: [{ email: 'me@cold.test' }],
    scheduledAt: '2026-12-24T09:00:00Z',
  };
  await expect(sendCopies(later.driver, withSelf, null)).rejects.toMatchObject({
    fate: { is: 'notSent' },
  });
  await expect(
    sendCopies(later.driver, { ...mail, to: [], cc: [], bcc: [] }, null),
  ).rejects.toThrow('No recipients');
  expect([...full.calls, ...later.calls]).toEqual([]);
});

it('leaves out who the provider won’t send to, and fails when that is everyone', async () => {
  const { driver, went } = fakeAiInbx({ suppressed: 'two@x.test' });
  await sendCopies(driver, mail, null);
  expect(went).toEqual(everyone.filter((address) => address !== 'two@x.test'));
  await expect(
    sendCopies(driver, { ...mail, to: [{ email: 'two@x.test' }], cc: [], bcc: [] }, null),
  ).rejects.toMatchObject({ code: 'E_RECIPIENT_SUPPRESSED' });
});

it('says who has theirs when a copy set for later fails', async () => {
  const { driver, trouble } = fakeAiInbx();
  for (const [wrong, rest] of [
    ['refused', 'notSent'],
    ['answerLost', 'maybeSent'],
  ] as const) {
    trouble.set('three@x.test', wrong);
    await expect(
      sendCopies(driver, { ...mail, scheduledAt: '2026-12-24T09:00:00Z' }, null),
    ).rejects.toMatchObject({
      fate: { is: 'partly', reached: ['one@x.test', 'two@x.test'], rest },
    });
  }
});

it('keeps the draft until every copy went', async () => {
  const { driver, trouble } = fakeAiInbx();
  const { id } = await driver.createDraft({
    id: null,
    threadId: null,
    fromEmail: 'me@cold.test',
    to: 'one@x.test',
    subject: 'Offer',
    message: '<p>Hi</p>',
  });
  trouble.set('three@x.test', 'refused');
  await expect(sendCopies(driver, mail, id!)).rejects.toThrow();
  expect(driver.hasDraft(id!)).toBe(true);
  await sendCopies(driver, { ...mail, skip: ['one@x.test', 'two@x.test'] }, id!);
  expect(driver.hasDraft(id!)).toBe(false);
});
