/**
 * The signup step "What kind of email will you send?": the mail types with their plan's limits
 * and price, and the mailbox step each opens (its provider's connect kind), or null where this
 * deployment offers none. Provider ids stay on the server.
 */
import { isOffered, mailProvider } from '../../lib/mail-providers';
import { privateProcedure, router } from '../trpc';
import { MAIL_TYPES } from '../../lib/mail-types';
import { env } from '../../env';

export const mailTypesRouter = router({
  list: privateProcedure.query(() =>
    MAIL_TYPES.map(({ provider: id, plan: { name, price, daily, monthly }, ...type }) => {
      const provider = mailProvider(id);
      return {
        ...type,
        step: isOffered(provider, env) ? provider.capabilities.connect : null,
        plan: { name, price, daily, monthly },
      };
    }),
  ),
});
