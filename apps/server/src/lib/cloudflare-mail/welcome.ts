/**
 * The first message in every new hosted mailbox, so a brand-new inbox is never blank. It is
 * filed through the same delivery path as inbound mail, so it reads, threads and searches
 * like any other message. Branding comes from config; with no sender configured, none is sent.
 */
import { createMimeMessage } from 'mimetext';

interface WelcomeConfig {
  /** Sender shown on the welcome message, e.g. `welcome@mail.example.com`. */
  from: string;
  /** Product name used in the message; unset reads "your new mailbox". */
  brand?: string;
  /** Where the app lives, for the links in the message. */
  appUrl: string;
}

export const welcomeConfig = ({
  CLOUDFLARE_MAIL_WELCOME_FROM: from,
  CLOUDFLARE_MAIL_BRAND_NAME: brand,
  VITE_PUBLIC_APP_URL: appUrl,
}: {
  CLOUDFLARE_MAIL_WELCOME_FROM?: string;
  CLOUDFLARE_MAIL_BRAND_NAME?: string;
  VITE_PUBLIC_APP_URL: string;
}): WelcomeConfig | null =>
  // An address with a domain: the welcome's Message-ID is made on it.
  from && /^[^@\s]+@[^@\s]+$/.test(from) ? { from, brand: brand || undefined, appUrl } : null;

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export const welcomeMessage = (
  config: WelcomeConfig,
  mailbox: { connectionId: string; address: string; name?: string | null },
): Uint8Array => {
  const msg = createMimeMessage();
  msg.setSender(config.brand ? { name: config.brand, addr: config.from } : config.from);
  msg.setTo(mailbox.name ? { name: mailbox.name, addr: mailbox.address } : mailbox.address);
  msg.setSubject(`Welcome to ${config.brand ?? 'your new mailbox'}`);
  // Fixed id: a retried mailbox creation files the same message once.
  msg.setHeader('Message-ID', `<welcome.${mailbox.connectionId}@${config.from.split('@')[1]}>`);
  const greeting = mailbox.name ? `Hi ${mailbox.name},` : 'Hi,';
  const address = mailbox.address;
  const settings = `${config.appUrl}/settings/general`;
  msg.addMessage({
    contentType: 'text/plain',
    data: [
      greeting,
      '',
      `Your address ${address} is ready. Anyone can email it now, and you can send from it with New email.`,
      '',
      'To try it, send a message to your address from another account, or send one from here to yourself.',
      '',
      `Your folders are on the left: Inbox, Favorites, Drafts, Sent, Archive, Spam and Bin. Settings: ${settings}`,
    ].join('\n'),
  });
  msg.addMessage({
    contentType: 'text/html',
    data: `<p>${escapeHtml(greeting)}</p>
<p>Your address <strong>${escapeHtml(address)}</strong> is ready. Anyone can email it now, and you can send from it with <strong>New email</strong>.</p>
<p>To try it, send a message to your address from another account, or send one from here to yourself.</p>
<p>Your folders are on the left: Inbox, Favorites, Drafts, Sent, Archive, Spam and Bin. You can change the layout and more in <a href="${escapeHtml(settings)}">Settings</a>.</p>`,
  });
  return new TextEncoder().encode(msg.asRaw());
};
