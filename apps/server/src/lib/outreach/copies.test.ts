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
/** Who opted out, by the business's list. */
let optedOut: string[];
const termsFor = vi.fn(
  async (people: string[]) =>
    new Map(
      people
        .filter((address) => !optedOut.includes(address))
        .map((address) => {
          const link = `https://api.test/${btoa(address).repeat(20)}`;
          const headers = {
            'List-Unsubscribe': `<${link}>`,
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
          };
          return [address, { footer: `<div><a href="${link}">Unsubscribe</a></div>`, headers }];
        }),
    ),
);
/** The space AI Inbx says me@cold.test is in, or null when it doesn't answer. */
let space: string | null;
vi.stubGlobal('fetch', async (url: string) => {
  if (!space) return json({ code: 'unavailable' }, 503);
  return json({ data: [url.includes('/spaces?') ? { id: 'spc_1' } : { space_id: space }] }, 200);
});
const draft = {
  id: null,
  threadId: null,
  fromEmail: 'me@cold.test',
  to: 'one@x.test',
  subject: 'Offer',
  message: '<p>Hi</p>',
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
    sendCopies(aiInbx.driver, email, draftId, termsFor, null, held),
  );
  const id = await hold();
  vi.advanceTimersByTime(5000);
  return { host, outbox, id };
};

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 22, 12), toFake: ['Date'] });
  optedOut = [];
  space = 'spc_1';
});
afterEach(() => vi.useRealTimers());

it('gives each person one copy that names nobody else', async () => {
  const { driver, calls, asked } = fakeAiInbx();
  await sendCopies(driver, mail, null, termsFor, null);
  expect(asked().map((to) => String(to).toLowerCase())).toEqual(everyone);
  for (const { body } of calls) {
    const own = String(body!.to).toLowerCase();
    for (const other of everyone.filter((address) => address !== own))
      expect(JSON.stringify(body).toLowerCase()).not.toContain(other);
  }
});

it('gives each copy its own unsubscribe link, in its text and for the button of a mail app', async () => {
  const { driver, calls } = fakeAiInbx();
  await sendCopies(driver, mail, null, termsFor, null);
  const terms = await termsFor(everyone);
  expect(calls).toHaveLength(5);
  for (const { body } of calls) {
    const { footer, headers } = terms.get(String(body!.to).toLowerCase())!;
    expect(body!.headers).toEqual(headers);
    expect(body!.html).toContain(footer);
  }
});

it('leaves out who opted out, and is no failure when only they were left', async () => {
  const aiInbx = fakeAiInbx();
  optedOut = ['two@x.test'];
  await sendCopies(aiInbx.driver, mail, null, termsFor, null);
  expect(aiInbx.went).toEqual(everyone.filter((address) => address !== 'two@x.test'));
  optedOut = everyone;
  await sendCopies(aiInbx.driver, { ...mail, skip: ['one@x.test'] }, null, termsFor, null);
  expect(aiInbx.calls).toHaveLength(4);
});

it('says who was left out of an email that went, as they were at its last try', async () => {
  const aiInbx = fakeAiInbx();
  const { outbox, id } = await held(aiInbx);
  optedOut = ['two@x.test', 'five@x.test'];
  space = null;
  await outbox.run();
  optedOut = ['two@x.test'];
  space = 'spc_1';
  vi.advanceTimersByTime(60_000);
  await outbox.run();
  expect(await outbox.status(id)).toMatchObject({ state: 'sent', leftOut: ['two@x.test'] });
});

it.each([
  ['the others opted out', ['one@x.test']],
  ['it was cut off after the last copy', everyone],
])('drops the draft when nobody is left because %s', async (_, skip) => {
  const { driver, calls } = fakeAiInbx();
  const { id } = await driver.createDraft(draft);
  optedOut = everyone;
  await sendCopies(driver, { ...mail, skip }, id!, termsFor, null);
  expect(driver.hasDraft(id!)).toBe(false);
  expect(calls).toEqual([]);
});

it('sends nothing, once, when everyone opted out', async () => {
  const aiInbx = fakeAiInbx();
  const { outbox, id } = await held(aiInbx);
  optedOut = everyone;
  await outbox.run();
  expect(await outbox.status(id)).toMatchObject({ state: 'failed', reason: 'optedOut' });
  expect(aiInbx.calls).toEqual([]);
});

it('sends nothing and tries again when the business’s space can’t be opened', async () => {
  const aiInbx = fakeAiInbx();
  const { outbox, id } = await held(aiInbx);
  space = null;
  await outbox.run();
  expect(aiInbx.calls).toEqual([]);
  expect((await outbox.status(id))?.state).toBe('held');
  space = 'spc_1';
  vi.advanceTimersByTime(60_000);
  await outbox.run();
  expect(aiInbx.went).toEqual(everyone);
  expect((await outbox.status(id))?.state).toBe('sent');
});

it('sends nothing from an address in another business’s space', async () => {
  const { driver, calls } = fakeAiInbx();
  space = 'spc_2';
  await expect(sendCopies(driver, mail, null, termsFor, null)).rejects.toMatchObject({
    fate: { is: 'notSent' },
    refusal: { notSent: 'notThisMailbox' },
  });
  expect(calls).toEqual([]);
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
    sendCopies(aiInbx.driver, { ...changed, skip: email.skip }, draftId, termsFor, null, held),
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
    await sendCopies(aiInbx.driver, email, draftId, termsFor, null, held);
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

it('starts no copy of an email its footer puts over the limit, on any try', async () => {
  const aiInbx = fakeAiInbx();
  const { host, outbox, hold } = outboxOf(mail);
  const { footer } = (await termsFor(['one@x.test'])).get('one@x.test')!;
  const text = Buffer.byteLength(mail.message + 'é' + footer);
  /** An email of `size` bytes in all, with a quoted original and a file. */
  const ofSize = (size: number): IOutgoingMessage => ({
    ...mail,
    originalMessage: 'é',
    attachments: [
      {
        name: 'a.pdf',
        type: 'application/pdf',
        size: 0,
        lastModified: 0,
        base64: Buffer.alloc(size - text).toString('base64'),
      },
    ],
  });
  host.send.mockImplementation((email, draftId, held) =>
    sendCopies(aiInbx.driver, email, draftId, termsFor, 0.01, held),
  );
  const over = await hold({ mail: ofSize(10_001), draftId: 'd1' });
  const rest = await hold({ mail: { ...ofSize(10_001), skip: ['one@x.test'] } });
  vi.advanceTimersByTime(5000);
  await outbox.run();
  for (const id of [over, rest])
    expect(await outbox.status(id)).toMatchObject({ state: 'failed', reason: 'emailTooLarge' });
  expect(aiInbx.calls).toEqual([]);
  await sendCopies(aiInbx.driver, ofSize(10_001), null, termsFor, null);
  await sendCopies(aiInbx.driver, ofSize(10_000), null, termsFor, 0.01);
  expect(aiInbx.calls).toHaveLength(10);
});

it('starts no copy when they can’t all go', async () => {
  const full = fakeAiInbx({ sentToday: 6 });
  await expect(sendCopies(full.driver, mail, null, termsFor, null)).rejects.toMatchObject({
    fate: { is: 'notSent', reason: 'dayLimit' },
  });
  const later = fakeAiInbx();
  const withSelf = {
    ...mail,
    cc: [{ email: 'me@cold.test' }],
    scheduledAt: '2026-12-24T09:00:00Z',
  };
  await expect(sendCopies(later.driver, withSelf, null, termsFor, null)).rejects.toMatchObject({
    fate: { is: 'notSent' },
  });
  await expect(
    sendCopies(later.driver, { ...mail, to: [], cc: [], bcc: [] }, null, termsFor, null),
  ).rejects.toThrow('No recipients');
  expect([...full.calls, ...later.calls]).toEqual([]);
});

it('leaves out who the provider won’t send to, and fails when that is everyone', async () => {
  const { driver, went } = fakeAiInbx({ suppressed: 'two@x.test' });
  await sendCopies(driver, mail, null, termsFor, null);
  expect(went).toEqual(everyone.filter((address) => address !== 'two@x.test'));
  await expect(
    sendCopies(
      driver,
      { ...mail, to: [{ email: 'two@x.test' }], cc: [], bcc: [] },
      null,
      termsFor,
      null,
    ),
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
      sendCopies(driver, { ...mail, scheduledAt: '2026-12-24T09:00:00Z' }, null, termsFor, null),
    ).rejects.toMatchObject({
      fate: { is: 'partly', reached: ['one@x.test', 'two@x.test'], rest },
    });
  }
});

it('keeps the draft until every copy went', async () => {
  const { driver, trouble } = fakeAiInbx();
  const { id } = await driver.createDraft(draft);
  trouble.set('three@x.test', 'refused');
  await expect(sendCopies(driver, mail, id!, termsFor, null)).rejects.toThrow();
  expect(driver.hasDraft(id!)).toBe(true);
  await sendCopies(driver, { ...mail, skip: ['one@x.test', 'two@x.test'] }, id!, termsFor, null);
  expect(driver.hasDraft(id!)).toBe(false);
});
