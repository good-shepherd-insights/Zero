import { TRPCClientError } from '@trpc/client';
import { describe, expect, it } from 'vitest';
import { errorText } from './error-text';

const refused = (data: object) =>
  TRPCClientError.from({ error: { code: -32600, message: 'refused', data } });

describe('errorText', () => {
  it("shows the server's reason in the user's language", () => {
    expect(errorText(refused({ reason: 'mailboxNotFound', params: {} }))).toBe('Mailbox not found');
  });

  it('fills in the values the reason carries', () => {
    expect(errorText(refused({ reason: 'scheduleOutOfRange', params: { days: 30 } }))).toBe(
      'Pick a time in the next 30 days',
    );
  });

  it("puts another system's detail after the reason", () => {
    expect(
      errorText(refused({ reason: 'providerRefused', params: {}, detail: 'quota reached' })),
    ).toBe('The mail provider refused this: quota reached');
  });

  it('falls back when the error carries no reason', () => {
    expect(errorText(refused({}), 'Could not save')).toBe('Could not save');
    expect(errorText(new Error('db password=x'))).toBe('Something went wrong');
  });
});
