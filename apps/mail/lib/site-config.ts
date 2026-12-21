import { EMAIL_COLOURS } from './email-colours';
import { brand } from '@zero/server/brand';

/** The page title, description and share card, from the brand config. */
export const siteConfig = {
  title: brand.name,
  description: brand.description,
  ogImage: `${import.meta.env.VITE_PUBLIC_APP_URL}${brand.ogImage}`,
  canonical: import.meta.env.VITE_PUBLIC_APP_URL,
};

/** The optional line under sent mail (the zeroSignature setting). */
export const sentViaSignature = `<p style="color: ${EMAIL_COLOURS.signature}; font-size: 12px;">Sent via <a href="${brand.url}" style="color: ${EMAIL_COLOURS.signatureLink}; text-decoration: none;">${brand.name}</a></p>`;
