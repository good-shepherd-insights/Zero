import { OutlookMailManager } from '../driver/microsoft';
import { tokenAuth, type MailProvider } from './types';

export const microsoft = {
  id: 'microsoft' as const,
  capabilities: {
    searchSyntax: 'outlook',
    categories: 'none',
    scheduledRecovery: false,
    pushSubscription: false,
    // Graph cannot thread a reply to a message from another mailbox.
    crossMailboxReplies: false,
    labels: { noun: 'folders', create: false, open: 'route' },
    reconnect: 'oauth',
    heldByBusiness: false,
    sendingSettings: false,
  },
  open: async (conn) => new OutlookMailManager({ auth: tokenAuth(conn) }),
  oauthDriver: (auth) => new OutlookMailManager({ auth }),
} satisfies MailProvider;
