/** Build-time deployment flags (VITE_PUBLIC_*), parsed once. */
export const clientEnv = {
  /** False on deployments without a billing backend (Autumn). */
  billingEnabled: import.meta.env.VITE_PUBLIC_BILLING_ENABLED !== 'false',
  /** `none` sends Zero's home, about and pricing pages to sign-in. */
  landingPage: import.meta.env.VITE_PUBLIC_LANDING_PAGE === 'none' ? 'none' : 'zero',
  /** Our Sentry project's DSN (the server's SENTRY_DSN too); unset, crashes are only logged. */
  sentryDsn: import.meta.env.VITE_PUBLIC_SENTRY_DSN || undefined,
} as const;
