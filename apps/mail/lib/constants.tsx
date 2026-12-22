import { GmailColor, OutlookColor } from '../components/icons/icons';
import { m } from '@/paraglide/messages';

export const I18N_LOCALE_COOKIE_NAME = 'i18n:locale';
export const SIDEBAR_COOKIE_NAME = 'sidebar:state';
export const AI_SIDEBAR_COOKIE_NAME = 'ai-sidebar:state';
export const SIDEBAR_COOKIE_MAX_AGE = 60 * 60 * 24 * 30;
export const SIDEBAR_WIDTH_COOKIE_NAME = 'sidebar:width';
/** Desktop sidebar width in px: the default, and the range the edge can be dragged to. */
export const SIDEBAR_WIDTH = 224;
export const SIDEBAR_MIN_WIDTH = 200;
export const SIDEBAR_MAX_WIDTH = 360;
/** How far one arrow key press moves the sidebar edge, in px. */
export const SIDEBAR_WIDTH_STEP = 16;
export const SIDEBAR_WIDTH_MOBILE = '14rem';
export const SIDEBAR_WIDTH_ICON = '3rem';
export const SIDEBAR_KEYBOARD_SHORTCUT = 'b';
export const BASE_URL = import.meta.env.VITE_PUBLIC_APP_URL;
export const INBOX_PATH = '/mail/inbox';
export const CONNECTIONS_PATH = '/settings/connections';
/** Settings › Connections with the add-mailbox dialog open. */
export const ADD_MAILBOX_PATH = `${CONNECTIONS_PATH}?add=mailbox`;
/** Settings › Connections with the form that links an account for outreach open. */
export const LINK_ACCOUNT_PATH = `${CONNECTIONS_PATH}?add=link`;
export const MAX_URL_LENGTH = 2000;
export const CACHE_BURST_KEY = 'cache-burst:v0.0.7';

/** OAuth mailboxes; each shows only when the server offers its provider (connections.providers). */
export const emailProviders = [
  {
    name: 'Gmail',
    hint: m['pages.settings.connections.gmailHint'](),
    icon: GmailColor,
    providerId: 'google',
  },
  {
    name: 'Outlook',
    hint: m['pages.settings.connections.outlookHint'](),
    icon: OutlookColor,
    providerId: 'microsoft',
  },
] as const;
