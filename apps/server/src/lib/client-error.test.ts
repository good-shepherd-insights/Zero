import { clientErrorsOf } from './client-error';
import { describe, expect, it } from 'vitest';

const line = (event: unknown) => JSON.stringify(event);

describe('clientErrorsOf', () => {
  it('keeps each exception, the page path without its query, and a plain release', () => {
    expect(
      clientErrorsOf(
        line({
          exception: {
            values: [{ type: 'TypeError', value: 'x is undefined' }, { value: 'boom' }],
          },
          request: { url: 'https://app.0mail.com/mail/inbox?q=from:alice divorce#t' },
          release: 'v1.2.3+abc',
        }),
      ),
    ).toEqual([
      { message: 'TypeError: x is undefined', path: '/mail/inbox', release: 'v1.2.3+abc' },
      { message: 'Error: boom', path: '/mail/inbox', release: 'v1.2.3+abc' },
    ]);
  });

  it('hides the secret in a link page address, also from an older app build', () => {
    const [error] = clientErrorsOf(
      line({
        exception: { values: [{ value: 'boom' }] },
        request: { url: 'https://app.0mail.com/invite/QwErTyUiOpAsDfGhJkLzXcVbNmQwErTy' },
      }),
    );
    expect(error?.path).toBe('/invite/:value');
  });

  it('drops what is not the expected shape without throwing', () => {
    expect(
      clientErrorsOf(
        line({
          exception: { values: [{ type: 7, value: { a: 1 } }, null, 'text'] },
          request: { url: 42 },
          release: 'release with spaces',
        }),
      ),
    ).toEqual([{ message: 'Error: ', path: undefined, release: undefined }]);
    expect(
      clientErrorsOf(line({ exception: { values: [] }, request: { url: 'not a url' } })),
    ).toEqual([]);
    expect(clientErrorsOf(line({ exception: 'x' }))).toEqual([]);
    expect(clientErrorsOf(line(null))).toEqual([]);
    expect(clientErrorsOf('{"exception": not json')).toEqual([]);
  });
});
