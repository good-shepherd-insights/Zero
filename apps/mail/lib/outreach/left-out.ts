import { getLocale } from '@/paraglide/runtime';
import { m } from '@/paraglide/messages';

/** How many people a line names before it counts the others. */
const NAMED = 3;

/** "Priya Nair, Tom Whitaker, and Lee Park", or the first three and how many others. */
export const nameList = (names: string[]) => {
  // One person more is named: that is as short as "1 others".
  const cut = names.length > NAMED + 1 ? NAMED : names.length;
  const others = names.length - cut;
  return new Intl.ListFormat(getLocale().replace('_', '-')).format([
    ...names.slice(0, cut),
    ...(others ? [m['sending.othersCount']({ count: others })] : []),
  ]);
};

/** What the "Email sent" notice adds, and that it stays, when some people were left out. */
export const leftOutNotice = (status: { leftOut?: string[] } | null | undefined) =>
  status?.leftOut?.length
    ? {
        description: m['outbox.leftOut']({ names: nameList(status.leftOut) }),
        duration: Infinity,
        closeButton: true,
      }
    : {};
