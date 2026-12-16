import { clientEnv } from './client-env';
import { redirect } from 'react-router';

/** Loader guard for marketing routes: redirects to sign-in when the landing site is off. */
export const requireLandingPage = () => {
  if (clientEnv.landingPage === 'none') throw redirect('/login');
};
