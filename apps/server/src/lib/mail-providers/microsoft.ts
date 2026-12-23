import { oauthConfigured, tokenAuth, type MailProvider } from './types';
import { OutlookMailManager } from '../driver/microsoft';
import { replaceLogin } from '../crypto/stored-tokens';
import type { RawCopies } from '../outlook/mailbox';
import { withDb } from '../server-utils';
import { env } from '../../env';

const rawPrefix = (connectionId: string) => `outlook-raw/${connectionId}/`;

const rawCopies = (prefix: string): RawCopies => {
  const key = (uid: number) => `${prefix}${uid}.eml`;
  return {
    async get(uid) {
      const object = await env.THREADS_BUCKET.get(key(uid));
      return object && new Uint8Array(await object.arrayBuffer());
    },
    put: async (uid, raw) => void (await env.THREADS_BUCKET.put(key(uid), raw)),
    drop: (uids) => env.THREADS_BUCKET.delete(uids.map(key)),
  };
};

export const microsoft = {
  id: 'microsoft' as const,
  capabilities: {
    searchSyntax: 'imap',
    categories: 'none',
    scheduledRecovery: false,
    pushSubscription: false,
    // Graph cannot thread a reply to a message from another mailbox.
    crossMailboxReplies: false,
    labels: { noun: 'folders', create: true, color: false, open: 'route' },
    recentOnly: { app: 'Outlook' },
    connect: 'oauth',
    reconnect: 'oauth',
    heldByBusiness: false,
    // Sending without a web request, from its stored login, is new and not yet tried for held mail.
    holds: [],
    // A request may be 4 MB, and files in it are encoded twice (`sendMime`).
    largestEmailMB: 2.2,
    tagsFolders: false,
    keepsProfile: true,
    profileUrl: 'https://outlook.office.com/mail/options',
    recall: false,
  },
  available: (env) => oauthConfigured('microsoft', env),
  stores: (conn) => [rawPrefix(conn.id)],
  open: async (conn, { storage }) =>
    new OutlookMailManager({
      auth: await tokenAuth(conn),
      settings: {
        onReplaced: (old, next) => withDb((db) => replaceLogin(db, conn, old, next)),
        raws: rawCopies(rawPrefix(conn.id)),
      },
      storage,
    }),
  oauthDriver: (auth) => new OutlookMailManager({ auth }),
} satisfies MailProvider;
