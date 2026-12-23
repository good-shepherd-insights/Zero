/**
 * The signup step "What kind of email will you send?": the mail types with their plan's limits
 * and price, and the mailbox step each opens: its provider's connect kind where signup has a form
 * for it and this deployment offers it, else its signup form when set up, else null. Provider ids
 * stay on the server.
 */
import { mailProvider, signupStep } from '../../lib/mail-providers';
import { privateProcedure, router } from '../trpc';
import { MAIL_TYPES } from '../../lib/mail-types';
import { env } from '../../env';

export const mailTypesRouter = router({
  list: privateProcedure.query(() =>
    MAIL_TYPES.map(
      ({ provider, alsoUsualFor: _, plan: { id, price, daily, monthly }, ...type }) => {
        return {
          ...type,
          step: signupStep(mailProvider(provider), env),
          plan: { id, price, daily, monthly },
        };
      },
    ),
  ),
});
