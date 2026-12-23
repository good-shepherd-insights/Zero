import { heldText } from './outbox-text';
import { expect, it } from 'vitest';

it('still says a mail was not sent when the reason is newer than this build', () => {
  expect(heldText('fromTheFuture' as never, true)).toBe(
    'Not sent: Something went wrong. Saved in Drafts.',
  );
});
