import { problemCode, sendingEventSchema } from './events';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../env', () => ({ env: {} }));

const event = (type: string, bounce?: string) => ({
  type: `cf.email.sending.message.${type}`,
  payload: { sender: 'me@biz.test', bounce: bounce ? { type: bounce } : undefined },
});

describe('problemCode', () => {
  it('counts complaints and hard bounces only', () => {
    expect(problemCode(event('complained'))).toBe('E_COMPLAINT');
    expect(problemCode(event('bounced', 'hard'))).toBe('E_HARD_BOUNCE');
    expect(problemCode(event('bounced', 'soft'))).toBeNull();
    expect(problemCode(event('delivered'))).toBeNull();
    // Only Email Sending's own event types count.
    expect(problemCode({ type: 'message.complained', payload: {} })).toBeNull();
  });
});

describe('sendingEventSchema', () => {
  it('reads an event and refuses a message that is not one', () => {
    const bounce = {
      type: 'cf.email.sending.message.bounced',
      payload: { sender: 'a@b.test', bounce: { type: 'hard' } },
    };
    expect(sendingEventSchema.safeParse(bounce).success).toBe(true);
    expect(sendingEventSchema.safeParse({ type: 'x' }).success).toBe(false);
    expect(sendingEventSchema.safeParse('not json').success).toBe(false);
  });
});
