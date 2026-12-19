export interface ProviderConfig {
  id: string;
  name: string;
  requiredEnvVars: string[];
  config: unknown;
}

export const authProviders = (env: Record<string, string>): ProviderConfig[] => [
  {
    id: 'google',
    name: 'Google',
    // Only for adding Gmail mailboxes: people sign in with Zitadel (lib/zitadel.ts).
    requiredEnvVars: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'],
    config: {
      prompt: env.FORCE_GOOGLE_AUTH ? 'consent' : undefined,
      accessType: 'offline',
      scope: [
        'https://mail.google.com/',
        'https://www.googleapis.com/auth/gmail.modify',
        'https://www.googleapis.com/auth/userinfo.profile',
        'https://www.googleapis.com/auth/userinfo.email',
      ],
      clientId: env.GOOGLE_CLIENT_ID,
      clientSecret: env.GOOGLE_CLIENT_SECRET,
    },
  },
];

export function isProviderEnabled(provider: ProviderConfig, env: Record<string, string>): boolean {
  return provider.requiredEnvVars.every((envVar) => !!env[envVar]);
}

export function getSocialProviders(env: Record<string, string>) {
  const socialProviders = Object.fromEntries(
    authProviders(env)
      .map((provider) => {
        if (isProviderEnabled(provider, env)) {
          return [provider.id, provider.config] as [string, unknown];
        } else {
          console.warn(`Provider "${provider.id}" is not configured properly. Skipping.`);
          return null;
        }
      })
      .filter((provider) => provider !== null),
  );
  return socialProviders;
}
