import { uploadErrorText } from './upload-error';
import { describe, expect, it } from 'vitest';
import { m } from '@/paraglide/messages';

const MB = 1024 * 1024;

describe('uploadErrorText', () => {
  it('says the file is too large on 413', () => {
    expect(uploadErrorText(413, 'a.pdf', 10 * MB)).toBe(
      m['chat.attachments.tooLarge']({ name: 'a.pdf', size: 10 }),
    );
  });

  it('says the file type is not supported on 415', () => {
    expect(uploadErrorText(415, 'a.pdf', 10 * MB)).toBe(
      m['chat.attachments.unsupported']({ name: 'a.pdf' }),
    );
  });

  it('says to slow down on 429', () => {
    expect(uploadErrorText(429, 'a.pdf', 10 * MB)).toBe(m['errors.rateLimited']());
  });

  it.each([undefined, 200, 400, 422, 500])('says the upload failed on %s', (status) => {
    expect(uploadErrorText(status, 'a.pdf', 10 * MB)).toBe(
      m['chat.attachments.uploadFailed']({ name: 'a.pdf' }),
    );
  });
});
