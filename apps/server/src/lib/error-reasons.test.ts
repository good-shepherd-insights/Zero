import { errorShapeOf, ReasonError } from './error-reasons';
import { describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';

describe('errorShapeOf', () => {
  it('sends the reason, with its code, in place of a message', () => {
    const error = new ReasonError('mailboxNotFound');
    expect(error.code).toBe('NOT_FOUND');
    expect(errorShapeOf(error, 'ignored')).toEqual({
      message: 'mailboxNotFound',
      reason: 'mailboxNotFound',
      params: {},
      detail: undefined,
    });
  });

  it('carries the values the reason shows', () => {
    const error = new ReasonError('scheduleOutOfRange', { params: { days: 30 } });
    expect(errorShapeOf(error, 'ignored')).toMatchObject({ params: { days: 30 } });
  });

  it('refuses, at typecheck, a reason without the values it shows', () => {
    // @ts-expect-error scheduleOutOfRange shows the day count
    expect(new ReasonError('scheduleOutOfRange').params).toBeUndefined();
  });

  it("carries another system's detail and status", () => {
    const error = new ReasonError('providerRefused', { code: 'FORBIDDEN', detail: 'quota' });
    expect(error.code).toBe('FORBIDDEN');
    expect(errorShapeOf(error, 'ignored')).toMatchObject({
      reason: 'providerRefused',
      detail: 'quota',
    });
  });

  it("hides an unexpected error's message behind the unexpected reason", () => {
    const error = new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'db password=x' });
    expect(errorShapeOf(error, error.message)).toEqual({
      message: 'unexpected',
      reason: 'unexpected',
      params: {},
      detail: undefined,
    });
  });

  it('passes other errors through without a reason', () => {
    const error = new TRPCError({ code: 'NOT_FOUND' });
    expect(errorShapeOf(error, 'NOT_FOUND')).toEqual({
      message: 'NOT_FOUND',
      reason: undefined,
      params: {},
      detail: undefined,
    });
  });
});
