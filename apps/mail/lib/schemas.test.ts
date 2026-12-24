import { afterEach, expect, it, vi } from 'vitest';
import { serializeFiles } from './schemas';

/** A browser's reader: it answers later, and has no result for a file it can't read. */
const reader = (error: Error | null) =>
  class {
    error = error;
    result = error ? null : 'data:text/plain;base64,cGxhbg==';
    onload?: () => void;
    onerror?: () => void;
    onloadend?: () => void;
    readAsDataURL() {
      setTimeout(() => {
        (error ? this.onerror : this.onload)?.();
        this.onloadend?.();
      });
    }
  };
const plan = new File(['plan'], 'plan.txt', { type: 'text/plain' });
afterEach(() => vi.unstubAllGlobals());

it('reads a file', async () => {
  vi.stubGlobal('FileReader', reader(null));
  expect(await serializeFiles([plan])).toMatchObject([{ name: 'plan.txt', base64: 'cGxhbg==' }]);
});

it('says when a file can no longer be read, as after it was changed or deleted', async () => {
  const gone = new Error('NotReadableError');
  vi.stubGlobal('FileReader', reader(gone));
  await expect(serializeFiles([plan])).rejects.toBe(gone);
});
