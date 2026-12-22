/** The addresses of one mailbox; who may change them: lib/mailbox-addresses.ts. */
import {
  addAddress,
  deleteAddress,
  mailboxAddresses,
  renameAddress,
  setDefaultAddress,
  type Asked,
} from '../../lib/mailbox-addresses';
import { createRateLimiterMiddleware, privateProcedure, router } from '../trpc';
import { domainSchema, localPartSchema } from '../../lib/schemas';
import { senderNameOrNone } from '../../lib/mailbox-profile';
import { withFreshDb } from '../../lib/server-utils';
import type { DB } from '../../db';
import { z } from 'zod';

const mailbox = z.object({ connectionId: z.string() });
const address = mailbox.extend({ address: z.string().trim().toLowerCase().email().max(254) });
const named = address.extend({ name: senderNameOrNone });

const changing = privateProcedure.use(createRateLimiterMiddleware('mailbox-addresses'));

/** Makes a change, answered with the addresses as they are now. */
const change =
  <T extends Asked>(run: (db: DB, input: T) => Promise<void>) =>
  ({ ctx, input }: { ctx: { sessionUser: { id: string } }; input: Omit<T, 'viewerId'> }) => {
    const asked = { ...input, viewerId: ctx.sessionUser.id } as T;
    return withFreshDb(async (db) => {
      await run(db, asked);
      return mailboxAddresses(db, asked);
    });
  };

export const addressesRouter = router({
  list: privateProcedure
    .input(mailbox)
    .query(({ ctx, input }) =>
      withFreshDb((db) => mailboxAddresses(db, { ...input, viewerId: ctx.sessionUser.id })),
    ),
  add: changing
    .input(
      mailbox.extend({ localPart: localPartSchema, domain: domainSchema, name: senderNameOrNone }),
    )
    .mutation(({ ctx, input: { localPart, domain, ...input } }) =>
      change(addAddress)({ ctx, input: { ...input, address: `${localPart}@${domain}` } }),
    ),
  rename: changing.input(named).mutation(change(renameAddress)),
  setDefault: changing.input(address).mutation(change(setDefaultAddress)),
  delete: changing.input(address).mutation(change(deleteAddress)),
});
