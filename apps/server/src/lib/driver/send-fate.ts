import { MailSendError, NOT_SENT, TRY_AGAIN, type SendFate } from './types';
import { unwrapGmailError } from '../gmail-quota-error';
import { logError } from '../log-error';

/** For a step before the first copy goes: nobody got the email, and it can be tried again. */
export const notStarted =
  (message: string) =>
  (cause: unknown): never => {
    logError(message, cause, undefined, { level: 'warn' });
    throw new MailSendError(message, 'E_NOT_STARTED', TRY_AGAIN, [], {
      reason: 'unexpected',
      cause,
    });
  };

/**
 * Makes a failed `send` a MailSendError, its fate judged by the driver from the provider's error.
 * `said`: what of that error people are shown; without it, nothing.
 */
export const judged = <T>(
  send: Promise<T>,
  judge: (error: unknown) => SendFate,
  said?: (error: unknown) => string | undefined,
): Promise<T> =>
  send.catch((thrown: unknown) => {
    const error = unwrapGmailError(thrown);
    if (error instanceof MailSendError) throw thrown;
    const { message, code } = Object(thrown) as { message?: string; code?: unknown };
    throw new MailSendError(
      message ?? String(thrown),
      String(code ?? 'UNKNOWN_ERROR'),
      judge(error),
      [],
      { cause: thrown, detail: said?.(error) },
    );
  });

/** What a send's error says happened to the email; one that doesn't say may have sent it. */
export const fateOf = (thrown: unknown): SendFate => {
  const error = unwrapGmailError(thrown);
  return error instanceof MailSendError ? error.fate : { is: 'maybeSent' };
};

/** What an HTTP answer to a send means; anything but a plain refusal leaves it unclear. */
export const httpFate = (status: number): SendFate => {
  if (status === 401) return { is: 'notSent', reason: 'reconnect' };
  if (status === 429) return TRY_AGAIN;
  return status >= 400 && status < 500 && status !== 408 ? NOT_SENT : { is: 'maybeSent' };
};
