import { describe, expect, it, vi } from 'vitest';
import { problemCode } from './events';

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
  });
});
