import { afterEach, expect, it, vi } from 'vitest';

vi.mock('cloudflare:workers', () => ({
  env: {},
  RpcTarget: class {},
  WorkerEntrypoint: class {},
  WorkflowEntrypoint: class {},
  DurableObject: class {},
}));
vi.mock('agents', () => ({ Agent: class {} }));
vi.mock('@cloudflare/ai-chat', () => ({ AIChatAgent: class {} }));
const { logError, learnWritingStyle } = vi.hoisted(() => ({
  logError: vi.fn(),
  learnWritingStyle: vi.fn(),
}));
vi.mock('../../lib/log-error', async (actual) => ({
  ...(await actual<typeof import('../../lib/log-error')>()),
  logError,
}));
vi.mock('../../services/writing-style-service', () => ({ learnWritingStyle }));
vi.mock('../../lib/server-utils', async (actual) => ({
  ...(await actual<typeof import('../../lib/server-utils')>()),
  withFreshDb: async () => ({ id: 'box' }),
}));
const { ZeroDriver } = await import('.');

afterEach(() => vi.useRealTimers());

it('asks the provider for its aliases only once they are old, not for each new mail', async () => {
  vi.useFakeTimers();
  let revision = 1;
  const getEmailAliases = vi.fn(async () => [{ email: 'Me@Box.test' }]);
  const countWaitingOnReply = vi.fn(() => 3);
  const mailbox = Object.create(ZeroDriver.prototype, {
    sql: { value: () => [{ revision }] },
    getEmailAliases: { value: getEmailAliases },
    countWaitingOnReply: { value: countWaitingOnReply },
  }) as InstanceType<typeof ZeroDriver>;
  expect(await mailbox.waitingOnReply()).toBe(3);
  revision = 2; // New mail.
  expect(await mailbox.waitingOnReply()).toBe(3);
  expect(await mailbox.waitingOnReply()).toBe(3);
  expect(getEmailAliases).toHaveBeenCalledTimes(1);
  // Counted again for the new mail only.
  expect(countWaitingOnReply).toHaveBeenCalledTimes(2);
  expect(countWaitingOnReply).toHaveBeenLastCalledWith('["me@box.test"]');
  vi.advanceTimersByTime(10 * 60_000);
  await mailbox.waitingOnReply();
  expect(getEmailAliases).toHaveBeenCalledTimes(2);
  expect(countWaitingOnReply).toHaveBeenCalledTimes(2);
});

it('logs a style that could not be learned from a sent email', async () => {
  learnWritingStyle.mockRejectedValueOnce(new Error('ai down'));
  const mailbox = Object.create(ZeroDriver.prototype, { name: { value: 'box' } }) as {
    learnFromSent: (mail: { message: string }) => Promise<void>;
  };
  await mailbox.learnFromSent({ message: 'Hi' });
  expect(learnWritingStyle).toHaveBeenCalledWith({ id: 'box' }, 'Hi');
  expect(logError).toHaveBeenCalledWith('learn writing style', expect.any(Error), undefined, {
    id: 'box',
    level: 'warn',
  });
});
