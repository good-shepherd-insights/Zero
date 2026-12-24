import { parseAsString, useQueryStates } from 'nuqs';
import { useCallback } from 'react';

/** All the address says of the composer that is open. Whatever closes or opens one sets them all. */
export const composerAddress = {
  isComposeOpen: parseAsString,
  to: parseAsString,
  mode: parseAsString,
  activeReplyId: parseAsString,
  draftId: parseAsString,
};

/**
 * Starts a new email. A reply open here closes and keeps its draft, which is not the new one's. A
 * new email that is already open stays, with its draft.
 */
export function useNewEmail() {
  const [, setComposer] = useQueryStates(composerAddress);
  return useCallback(
    (to: string | null = null) =>
      void setComposer((now) =>
        now.isComposeOpen === 'true'
          ? {}
          : { isComposeOpen: 'true', to, mode: null, activeReplyId: null, draftId: null },
      ),
    [setComposer],
  );
}
