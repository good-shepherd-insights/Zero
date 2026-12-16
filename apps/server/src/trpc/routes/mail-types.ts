/**
 * The signup step "What kind of email will you send?": the mail types with their plan's limits
 * and price. Provider ids stay on the server.
 */
import { privateProcedure, router } from '../trpc';
import { MAIL_TYPES } from '../../lib/mail-types';
import { SEND_PLANS } from '../../lib/usage';

export const mailTypesRouter = router({
  list: privateProcedure.query(() =>
    MAIL_TYPES.map(({ provider: _provider, plan: key, ...type }) => {
      const { name, price, daily, monthly } = SEND_PLANS[key];
      return { ...type, plan: { name, price, daily, monthly } };
    }),
  ),
});
