import { addressOf } from '../driver/outgoing-mime';
import { outreachOptOut } from '../../db/schema';
import type { OptOut } from '../driver/types';
import type { Unsubscriber } from './link';
import type { DB } from '../../db';

/** An address as the opt-out list keeps it: bare, in lower case. For writing and for looking up. */
export const optOutAddress = (address: string) => addressOf(address).toLowerCase();

/** Stops a business's marketing email to an address. Again changes nothing: the first reason stays. */
export const addOptOut = (
  db: DB,
  { organizationId, address, reason }: Unsubscriber & Pick<OptOut, 'reason'>,
) =>
  db
    .insert(outreachOptOut)
    .values({ organizationId, address: optOutAddress(address), reason, createdAt: new Date() })
    .onConflictDoNothing();
