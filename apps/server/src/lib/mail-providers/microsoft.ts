import { oauthConfigured, tokenAuth, type MailProvider } from './types';
import { OutlookMailManager } from '../driver/microsoft';
import { replaceLogin } from '../crypto/stored-tokens';
import { withDb } from '../server-utils';

export const microsoft = {
  id: 'microsoft' as const,
  capabilities: {
    searchSyntax: 'outlook',
    categories: 'none',
    scheduledRecovery: false,
    pushSubscription: false,
    // Graph cannot thread a reply to a message from another mailbox.
    crossMailboxReplies: false,
    labels: { noun: 'folders', create: false, color: false, open: 'route' },
    connect: 'oauth',
    reconnect: 'oauth',
    heldByBusiness: false,
    // Sending without a web request, from its stored login, is new and not yet tried for held mail.
    holds: [],
    tagsFolders: false,
    keepsProfile: true,
    profileUrl: 'https://outlook.office.com/mail/options',
    recall: false,
  },
  available: (env) => oauthConfigured('microsoft', env),
  open: async (conn) =>
    new OutlookMailManager({
      auth: await tokenAuth(conn),
      settings: {
        onReplaced: (old, next) => withDb((db) => replaceLogin(db, conn, old, next)),
      },
    }),
  oauthDriver: (auth) => new OutlookMailManager({ auth }),
} satisfies MailProvider;
