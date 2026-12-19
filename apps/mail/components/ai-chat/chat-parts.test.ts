import { describe, expect, it } from 'vitest';
import { toApproval } from './chat-parts';

const part = (state: string, approval?: object) =>
  ({ type: 'tool-sendEmail', toolCallId: 'c1', state, input: {}, approval }) as never;

describe('toApproval', () => {
  it('follows a call that asked for approval through each state', () => {
    expect(toApproval(part('approval-requested', { id: 'a1' }))).toEqual({
      id: 'a1',
      state: 'waiting',
    });
    expect(toApproval(part('approval-responded', { id: 'a1', approved: true }))).toEqual({
      id: 'a1',
      state: 'running',
    });
    expect(toApproval(part('output-available', { id: 'a1', approved: true }))?.state).toBe('done');
    expect(toApproval(part('output-denied', { id: 'a1', approved: false }))?.state).toBe('denied');
    expect(toApproval(part('output-error', { id: 'a1', approved: true }))?.state).toBe('failed');
  });

  it('leaves out a call that never asked', () => {
    expect(toApproval(part('output-available'))).toBeUndefined();
    expect(toApproval(part('input-available'))).toBeUndefined();
  });
});
