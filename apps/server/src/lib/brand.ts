/**
 * The product's name and marks, for everything a user sees: app title, emails, the AI's
 * name for itself, MCP server names. brand.json is checked at startup, so a deployment
 * rebrands without code. Code identifiers (ZeroDriver, @zero/*) are not brand.
 */
import config from './brand.json';
import { z } from 'zod';

const path = z.string().startsWith('/');

export const brand = z
  .object({
    name: z.string().min(1),
    description: z.string().min(1),
    url: z.string().url(),
    /** Logo for light and dark backgrounds. */
    logo: z.object({ light: path, dark: path }),
    favicon: path,
    /** Square app icons, largest first; their size is read from the file name (icon-512.png). */
    appIcons: z.array(path.regex(/-(\d+)\.png$/)).min(1),
    ogImage: path,
  })
  .parse(config);
