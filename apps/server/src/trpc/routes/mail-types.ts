/**
 * The signup step "What kind of email will you send?": the mail types with their plan's limits
 * and price, and the mailbox step each opens: its provider's connect kind where signup has a form
 * for it and this deployment offers it, else null. Provider ids stay on the server.
 */
import type { ProviderCapabilities } from '../../lib/mail-providers';
import { isOffered, mailProvider } from '../../lib/mail-providers';
import { privateProcedure, router } from '../trpc';
import { MAIL_TYPES } from '../../lib/mail-types';
import { env } from '../../env';

/** The connect kinds the signup step has a mailbox form for. */
const STEPS = ['hosted', 'server-settings'] as const satisfies ProviderCapabilities['connect'][];
type Step = (typeof STEPS)[number];
const isStep = (connect: string): connect is Step => (STEPS as readonly string[]).includes(connect);

export const mailTypesRouter = router({
  list: privateProcedure.query(() =>
    MAIL_TYPES.map(({ provider: id, plan: { name, price, daily, monthly }, ...type }) => {
      const provider = mailProvider(id);
      const { connect } = provider.capabilities;
      return {
        ...type,
        step: isOffered(provider, env) && isStep(connect) ? connect : null,
        plan: { name, price, daily, monthly },
      };
    }),
  ),
});
