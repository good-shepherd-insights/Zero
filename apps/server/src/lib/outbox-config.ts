import config from './outbox.json';
import { z } from 'zod';

const count = z.number().int().positive();

export const outboxConfig = z
  .object({
    /** The undo times a person can choose from. */
    undoSeconds: z.array(count).min(1),
    defaultUndoSeconds: count,
    maxDaysAhead: count,
    /** How long an email may wait for its sending hours and limits before it goes back to Drafts. */
    maxWaitDays: count,
    /** Emails one mailbox may have waiting for a later time, and in their undo time. */
    maxScheduled: count,
    maxUndo: count,
    /** Emails that may wait for their sending hours or a limit; past it no new one is taken. */
    maxWaiting: count,
    /** All the mail one mailbox may have waiting, together. */
    maxHeldMB: count,
    /** The wait between tries, and how many, for an email whose send could not start. */
    retrySeconds: count,
    retries: count,
    /** How long what became of an email can still be asked for. */
    keepSettledHours: count,
    /** How long a draft stays claimed by a send from another mailbox that never said it went. */
    claimMinutes: count,
  })
  .strict()
  .refine((c) => c.undoSeconds.includes(c.defaultUndoSeconds), 'The default must be a choice')
  .parse(config);
