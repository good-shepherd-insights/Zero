/**
 * The signup step "What kind of email will you send?": the mail types with their plan's limits
 * and price, and how its provider's mailbox is connected. Provider ids stay on the server.
 */
import { mailProvider } from '../../lib/mail-providers';
import { privateProcedure, router } from '../trpc';
import { MAIL_TYPES } from '../../lib/mail-types';
import { planCatalog } from '../../lib/usage';

export const mailTypesRouter = router({
  list: privateProcedure.query(() => {
    const plans = planCatalog.plans();
    return MAIL_TYPES.map(({ provider, plan: id, ...type }) => {
      const plan = plans[id];
      if (!plan) throw new Error(`Mail type ${type.id} names a plan not in the catalog: ${id}`);
      const { name, price, daily, monthly } = plan;
      return {
        ...type,
        connect: mailProvider(provider).capabilities.connect,
        plan: { name, price, daily, monthly },
      };
    });
  }),
});
