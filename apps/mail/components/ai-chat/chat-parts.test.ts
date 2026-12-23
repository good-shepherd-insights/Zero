import { getToolLabel, toApproval } from './chat-parts';
import { describe, expect, it } from 'vitest';

const part = (state: string, approval?: object) =>
  ({ type: 'tool-sendEmail', toolCallId: 'c1', state, input: {}, approval }) as never;

it('says an email its hours or limits hold is waiting, not sent', () => {
  const call = (result: object) =>
    getToolLabel({ toolName: 'sendEmail', toolCallId: 'c1', status: 'complete', args: {}, result });
  expect(call({ waitingUntil: '2026-12-23T14:00:00Z' })).toBe('Waiting to send');
  expect(call({ success: true })).not.toBe('Waiting to send');
});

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
