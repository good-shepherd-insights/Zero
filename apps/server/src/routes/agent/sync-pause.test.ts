import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('cloudflare:workers', () => ({
  env: {},
  RpcTarget: class {},
  WorkerEntrypoint: class {},
  WorkflowEntrypoint: class {},
  DurableObject: class {},
}));
vi.mock('agents', () => ({ Agent: class {} }));
vi.mock('@cloudflare/ai-chat', () => ({ AIChatAgent: class {} }));
const { ZeroDriver } = await import('.');

const NOW = Date.UTC(2026, 0, 1);
beforeEach(() => void vi.useFakeTimers({ now: NOW, toFake: ['Date'] }));

/** When the next pass is due after one by this driver, in ms from now. */
const nextPass = async (driver: object, remaining = 0) => {
  const schedule = vi.fn(async (_at: Date, _callback: string) => {});
  const nothing = { value: async () => {} };
  const mailbox = Object.create(ZeroDriver.prototype, {
    name: { value: 'box' },
    ctx: { value: { storage: { put: async () => {} } } },
    driver: { value: driver },
    imapSyncInFlight: { value: false, writable: true },
    imapSyncRequested: { value: false, writable: true },
    importImapWork: { value: async () => remaining },
    getSchedules: { value: () => [] },
    schedule: { value: schedule },
    publishSyncProgress: nothing,
    ensureImapIdle: nothing,
  }) as InstanceType<typeof ZeroDriver>;
  await mailbox.runImapSync();
  return schedule.mock.calls.map(([at, callback]) => [callback, at.getTime() - NOW]);
};
const pass = (complete: boolean) => ({ syncMailbox: async () => ({ complete, fetched: 0 }) });

it('looks again when the wait its provider asked for is over', async () => {
  expect(await nextPass({ ...pass(false), syncPauseMs: 120_000 })).toEqual([
    ['runImapSync', 120_000],
  ]);
});

it('keeps its own times for a mailbox that waits for nothing', async () => {
  expect(await nextPass(pass(false))).toEqual([['runImapSync', 3000]]);
  expect(await nextPass(pass(false), 5)).toEqual([['runImapSync', 500]]);
  expect(await nextPass(pass(true), 5)).toEqual([['runImapSync', 500]]);
  expect(await nextPass(pass(true))).toEqual([]);
});
