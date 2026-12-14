import { redirect } from 'react-router';

/**
 * Which public marketing site this deployment shows. `zero` keeps Zero's home, about and
 * pricing pages; `none` sends those routes to sign-in (products that brand their own
 * landing page elsewhere). Set at build time with VITE_PUBLIC_LANDING_PAGE.
 */
export const LANDING_PAGE = import.meta.env.VITE_PUBLIC_LANDING_PAGE === 'none' ? 'none' : 'zero';

/** Loader guard for marketing routes: redirects to sign-in when the landing site is off. */
export const requireLandingPage = () => {
  if (LANDING_PAGE === 'none') throw redirect('/login');
};
