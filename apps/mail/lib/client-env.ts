/** Build-time deployment flags (VITE_PUBLIC_*), parsed once. */
export const clientEnv = {
  /** False on deployments without a billing backend (Autumn). */
  billingEnabled: import.meta.env.VITE_PUBLIC_BILLING_ENABLED !== 'false',
  /** `none` sends Zero's home, about and pricing pages to sign-in. */
  landingPage: import.meta.env.VITE_PUBLIC_LANDING_PAGE === 'none' ? 'none' : 'zero',
} as const;
