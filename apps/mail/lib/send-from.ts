/**
 * The mailbox an email goes out from: the one its From address belongs to, or none while that isn't
 * known. Never just the open one, which may have changed since the address was chosen.
 */
export const mailboxOf = (
  from: string,
  {
    connections,
    aliases,
    open,
    reply,
  }: {
    connections?: { id: string; email: string }[];
    /** The open mailbox's own addresses. */
    aliases?: { email: string }[];
    open?: { id: string; email: string };
    /** Answers or forwards an email, which only the open mailbox is known to have. */
    reply?: boolean;
  },
) => {
  const address = (from.match(/<([^>]*)>\s*$/)?.[1] ?? from).trim().toLowerCase();
  const has = ({ email }: { email: string }) => email.toLowerCase() === address;
  const other = reply ? undefined : connections?.find(has);
  return other?.id ?? (open && [open, ...(aliases ?? [])].some(has) ? open.id : undefined);
};
