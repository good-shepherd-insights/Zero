import { parseAddressList } from './email-utils';

export const isValidEmail = (email: string): boolean => {
  // for format like test@example.com
  const simpleEmailRegex = /^[a-zA-Z0-9._+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
  // for format like name <test@example.com>
  const displayNameEmailRegex = /^.+\s*<\s*[a-zA-Z0-9._+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\s*>$/;
  return simpleEmailRegex.test(email) || displayNameEmailRegex.test(email);
};

/** What Enter or Tab does with what is typed in To, Cc or Bcc. */
export function onConfirm({
  typed,
  waiting,
  suggested,
  chosen,
}: {
  typed: string;
  /** The suggestions for `typed` are still to come. */
  waiting: boolean;
  suggested: boolean;
  /** The arrows moved to the suggestion. */
  chosen: boolean;
}): 'pick' | 'add' | 'wait' | 'refuse' {
  // An address typed in full is meant, unless the arrows chose someone.
  if (suggested && !waiting && (chosen || !isValidEmail(typed))) return 'pick';
  if (isValidEmail(typed)) return 'add';
  return waiting ? 'wait' : 'refuse';
}

/** An email without those who already have it, by bare address in lower case. */
export const leaveOut = <T extends { to: string[]; cc?: string[]; bcc?: string[] }>(
  email: T,
  reached: string[],
): T => {
  const others = (list?: string[]) =>
    list?.filter(
      (person) => !parseAddressList(person).some((p) => reached.includes(p.email.toLowerCase())),
    );
  return { ...email, to: others(email.to), cc: others(email.cc), bcc: others(email.bcc) };
};
