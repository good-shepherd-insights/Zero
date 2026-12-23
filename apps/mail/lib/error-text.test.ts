import { errorText, isRefusal } from './error-text';
import { TRPCClientError } from '@trpc/client';
import { describe, expect, it } from 'vitest';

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

  it('says how many emails stop a label from being changed', () => {
    const params = { name: 'Invoices', max: 1000 };
    expect(errorText(refused({ reason: 'labelOnTooMany', params }))).toBe(
      '“Invoices” is on more than 1,000 emails. Take it off some of them first.',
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

  it('falls back on a reason newer than this build', () => {
    expect(errorText(refused({ reason: 'fromTheFuture', params: {} }), 'Could not save')).toBe(
      'Could not save',
    );
  });
});

it('tells a refusal from a call worth trying again', () => {
  expect(isRefusal(refused({ reason: 'addressTaken', httpStatus: 409 }))).toBe(true);
  expect(isRefusal(refused({ reason: 'rateLimited', httpStatus: 429 }))).toBe(false);
  expect(isRefusal(refused({ reason: 'unexpected', httpStatus: 500 }))).toBe(false);
  expect(isRefusal(new TypeError('Failed to fetch'))).toBe(false);
});
