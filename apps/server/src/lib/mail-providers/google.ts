import { oauthConfigured, tokenAuth, type MailProvider } from './types';
import { gmailAssetsOf, GoogleMailManager } from '../driver/google';
import { gmailPushQueues, gmailPushWebhook } from './google-push';
import { getGmailQuotaGovernor } from '../gmail-quota-client';
import { assetPrefix } from '../mail-asset-cache';

export const google = {
  id: 'google' as const,
  capabilities: {
    searchSyntax: 'gmail',
    categories: 'native',
    scheduledRecovery: true,
    pushSubscription: true,
    crossMailboxReplies: true,
    labels: { noun: 'labels', create: true, color: true, open: 'filter' },
    connect: 'oauth',
    reconnect: 'oauth',
    heldByBusiness: false,
    holds: ['undo', 'later'],
    // shortcut: Google takes 25, but a Worker holds each copy several times over. Raise it once the
    // memory one copy needs is measured.
    largestEmailMB: 10,
    tagsFolders: true,
    keepsProfile: true,
    profileUrl: 'https://mail.google.com/mail/#settings/accounts',
    recall: false,
  },
  available: (env) => oauthConfigured('google', env),
  open: async (conn) =>
    new GoogleMailManager({ auth: await tokenAuth(conn), connectionId: conn.id }),
  stores: async (conn) => [await assetPrefix(gmailAssetsOf(conn.userId, conn.email))],
  oauthDriver: (auth) => new GoogleMailManager({ auth }),
  quota: (conn) => getGmailQuotaGovernor().status(conn.email.trim().toLowerCase()),
  inbound: { webhook: gmailPushWebhook, queue: gmailPushQueues },
} satisfies MailProvider;
