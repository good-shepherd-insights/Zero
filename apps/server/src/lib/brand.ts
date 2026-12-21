/**
 * The product's name and marks, for everything a user sees: app title, emails, the AI's
 * name for itself, MCP server names. brand.json is checked at startup, so a deployment
 * rebrands without code. Code identifiers (ZeroDriver, @zero/*) are not brand.
 */
import config from './brand.json';
import { z } from 'zod';

const path = z.string().startsWith('/');
const colour = z.string().regex(/^#[0-9a-f]{6}$/i);

export const brand = z
  .object({
    name: z.string().min(1),
    /** What this app is called where it stands alone, such as the sign-in screens. */
    product: z.string().min(1),
    description: z.string().min(1),
    url: z.string().url(),
    /** Sender address of account emails (sign-up, password reset); its domain must be verified in Resend. */
    mailFrom: z.string().email(),
    /** One mark for every theme: the full-colour Maryland mark, never an inverted copy. */
    logo: path,
    favicon: path,
    /** Square app icons; each size is read from its file name (icon-512.png). */
    appIcons: z.array(path.regex(/-(\d+)\.png$/)).min(1),
    ogImage: path,
    /** Browser bar colour on light and dark screens; the app manifest uses the light one. */
    themeColor: z.object({ light: colour, dark: colour }),
    /** Splash background of the installed app. */
    appBackground: colour,
    /**
     * Sends the onboarding series in react-emails/email-sequences.tsx after a mailbox is
     * connected. Off unless set: that copy is upstream Zero's (its founder, its pricing).
     */
    welcomeEmails: z.boolean().default(false),
    /** Where the sidebar's Feedback link goes; no link when unset. */
    feedbackUrl: z.string().url().optional(),
    /** Base URL of the welcome tour's images; the tour shows text only when unset. */
    tourMediaUrl: z.string().url().optional(),
  })
  .parse(config);
