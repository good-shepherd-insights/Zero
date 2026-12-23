import { privateAddress } from './private-address';

/** What a client crash report may put in our logs (before logError scrubs it). */
interface ClientError {
  message: string;
  /** The page's path only, with any value in it hidden (lib/private-address). */
  path?: string;
  release?: string;
}

const RELEASE = /^[\w.+-]{1,64}$/;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const text = (value: unknown) => (typeof value === 'string' ? value : '');

const pathOf = (url: unknown) => {
  if (typeof url !== 'string') return undefined;
  try {
    return privateAddress(new URL(url).pathname);
  } catch {
    return undefined;
  }
};

/** The exceptions in one line of a Sentry envelope; none if the line is not an event. */
export const clientErrorsOf = (line: string): ClientError[] => {
  let event: unknown;
  try {
    event = JSON.parse(line);
  } catch {
    return [];
  }
  if (!isRecord(event) || !isRecord(event.exception) || !Array.isArray(event.exception.values))
    return [];
  const path = isRecord(event.request) ? pathOf(event.request.url) : undefined;
  const release =
    typeof event.release === 'string' && RELEASE.test(event.release) ? event.release : undefined;
  return event.exception.values.filter(isRecord).map((value) => ({
    message: `${text(value.type) || 'Error'}: ${text(value.value)}`,
    path,
    release,
  }));
};
