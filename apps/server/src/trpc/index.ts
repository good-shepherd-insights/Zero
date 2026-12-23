import { type inferRouterInputs, type inferRouterOutputs } from '@trpc/server';
import { cookiePreferencesRouter } from './routes/cookies';
import { unsubscribeRouter } from './routes/unsubscribe';
import { connectionsRouter } from './routes/connections';
import { onboardingRouter } from './routes/onboarding';
import { categoriesRouter } from './routes/categories';
import { mailTypesRouter } from './routes/mail-types';
import { templatesRouter } from './routes/templates';
import { addressesRouter } from './routes/addresses';
import { shortcutRouter } from './routes/shortcut';
import { settingsRouter } from './routes/settings';
import { productsRouter } from './routes/products';
import { contactsRouter } from './routes/contacts';
import { getContext } from 'hono/context-storage';
import { sendingRouter } from './routes/sending';
import { billingRouter } from './routes/billing';
import { draftsRouter } from './routes/drafts';
import { labelsRouter } from './routes/label';
import { notesRouter } from './routes/notes';
import { brainRouter } from './routes/brain';
import { userRouter } from './routes/user';
import { teamRouter } from './routes/team';
import { mailRouter } from './routes/mail';
import { bimiRouter } from './routes/bimi';
import type { HonoContext } from '../ctx';
import { aiRouter } from './routes/ai';
import { router } from './trpc';

export const appRouter = router({
  ai: aiRouter,
  billing: billingRouter,
  bimi: bimiRouter,
  brain: brainRouter,
  categories: categoriesRouter,
  connections: connectionsRouter,
  addresses: addressesRouter,
  contacts: contactsRouter,
  cookiePreferences: cookiePreferencesRouter,
  drafts: draftsRouter,
  labels: labelsRouter,
  mail: mailRouter,
  mailTypes: mailTypesRouter,
  notes: notesRouter,
  onboarding: onboardingRouter,
  products: productsRouter,
  sending: sendingRouter,
  shortcut: shortcutRouter,
  settings: settingsRouter,
  user: userRouter,
  templates: templatesRouter,
  team: teamRouter,
  unsubscribe: unsubscribeRouter,
});

export type AppRouter = typeof appRouter;

export type Inputs = inferRouterInputs<AppRouter>;
export type Outputs = inferRouterOutputs<AppRouter>;
export type { ErrorReason, ParamsOf } from '../lib/error-reasons';

export const serverTrpc = () => {
  const c = getContext<HonoContext>();
  return appRouter.createCaller({
    c,
    sessionUser: c.var.sessionUser,
  });
};
