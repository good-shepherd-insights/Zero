import { parseAsString, useQueryStates } from 'nuqs';
import type { ReplyMode } from '@/lib/reply';
import { useCallback } from 'react';

/** All the address says of the composer that is open. Whatever closes or opens one sets them all. */
export const composerAddress = {
  isComposeOpen: parseAsString,
  to: parseAsString,
  mode: parseAsString,
  activeReplyId: parseAsString,
  draftId: parseAsString,
};
const mailAddress = { ...composerAddress, threadId: parseAsString };
const closed = { isComposeOpen: null, to: null, mode: null, activeReplyId: null, draftId: null };

/**
 * Opens an email on this page, or closes the one that is open (null). A composer open here closes
 * and keeps its draft, which is not the other email's. Opening the email that is already open
 * changes nothing in it, so a reply being written there stays.
 */
export function useOpenThread() {
  const [, setAddress] = useQueryStates(mailAddress);
  return useCallback(
    (threadId: string | null, reply?: { mode: ReplyMode; activeReplyId: string | null }) =>
      void setAddress((now) => ({
        ...(now.threadId !== threadId && closed),
        ...reply,
        threadId,
      })),
    [setAddress],
  );
}

/**
 * Starts a new email. A reply open here closes and keeps its draft, which is not the new one's. A
 * new email that is already open stays, with its draft.
 */
export function useNewEmail() {
  const [, setComposer] = useQueryStates(composerAddress);
  return useCallback(
    (to: string | null = null) =>
      void setComposer((now) =>
        now.isComposeOpen === 'true' ? {} : { ...closed, isComposeOpen: 'true', to },
      ),
    [setComposer],
  );
}
