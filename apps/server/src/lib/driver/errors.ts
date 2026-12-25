import { scrub } from '../log-error';

/** Provider-agnostic driver error helpers (they import nothing heavy, so tests can load them). */
export class StandardizedError extends Error {
  code: string;
  operation: string;
  context?: Record<string, unknown>;
  originalError: unknown;
  constructor(
    error: Error & { code: string },
    operation: string,
    context?: Record<string, unknown>,
  ) {
    super(error?.message || 'An unknown error occurred');
    this.name = 'StandardizedError';
    this.code = error?.code || 'UNKNOWN_ERROR';
    this.operation = operation;
    this.context = context;
    this.originalError = error;
  }
}

function sanitizeContext(context?: Record<string, unknown>) {
  if (!context) return undefined;
  const sanitized = { ...context };
  const sensitive = [
    'tokens',
    'refresh_token',
    'code',
    'message',
    'raw',
    'data',
    'password',
    'secret',
    'accessToken',
  ];
  for (const key of sensitive) {
    if (key in sanitized) {
      sanitized[key] = '[REDACTED]';
    }
  }
  // A search can name an address.
  if (typeof sanitized.q === 'string') sanitized.q = scrub(sanitized.q);
  return sanitized;
}

/** Logs a failed provider call: the mailbox by its id, and no mail address. */
export function logDriverFailure(
  driver: string,
  { connectionId }: { connectionId?: string },
  failure: {
    operation: string;
    error: unknown;
    context?: Record<string, unknown>;
    /** The provider refused the login. */
    isFatal?: boolean;
  },
) {
  const { operation, error, context, isFatal = false } = failure;
  const { message, stack, code, statusCode } = Object(error) as Partial<Error> & {
    code?: unknown;
    statusCode?: number;
  };
  console.error(
    `[${isFatal ? 'FATAL_ERROR' : 'ERROR'}] [${driver} Driver] Operation: ${operation}`,
    {
      connectionId,
      error: scrub(message ?? String(error)),
      code,
      statusCode,
      context: sanitizeContext(context),
      stack: stack && scrub(stack),
      isFatal,
    },
  );
}
