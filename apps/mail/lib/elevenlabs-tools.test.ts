import { expect, it, vi } from 'vitest';

const mutate = vi.fn();
vi.mock('@/providers/query-provider', () => ({ trpcClient: { mail: { send: { mutate } } } }));
const { toolExecutors } = await import('./elevenlabs-tools');

it('tells the voice assistant that an email waits, and never that it was sent', async () => {
  const send = () =>
    toolExecutors.sendEmail({ to: ['bo@x.test'], subject: 'Hi', message: 'x', threadId: '' });
  mutate.mockResolvedValueOnce({ success: true, held: null });
  expect(await send()).toEqual({ success: true, message: 'Email sent successfully' });
  const held = { id: 'a', state: 'held', waiting: true, dueAt: '2026-12-23T14:00:00Z' };
  mutate.mockResolvedValueOnce({ success: true, held });
  expect(await send()).toMatchObject({
    success: true,
    message: expect.stringMatching(/^Not sent yet.*2026-12-23T14:00:00Z/),
  });
});
