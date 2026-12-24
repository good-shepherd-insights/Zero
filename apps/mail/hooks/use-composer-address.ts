import { parseAsString } from 'nuqs';

/** All the address says of the composer that is open. Whatever closes or opens one sets them all. */
export const composerAddress = {
  isComposeOpen: parseAsString,
  to: parseAsString,
  mode: parseAsString,
  activeReplyId: parseAsString,
  draftId: parseAsString,
};
