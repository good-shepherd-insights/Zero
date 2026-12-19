import { brand } from '@zero/server/brand';

/** The page title, description and share card, from the brand config. */
export const siteConfig = {
  title: brand.name,
  description: brand.description,
  ogImage: `${import.meta.env.VITE_PUBLIC_APP_URL}${brand.ogImage}`,
  canonical: import.meta.env.VITE_PUBLIC_APP_URL,
};

/** The optional line under sent mail (the zeroSignature setting). */
export const sentViaSignature = `<p style="color: #666; font-size: 12px;">Sent via <a href="${brand.url}" style="color: #0066cc; text-decoration: none;">${brand.name}</a></p>`;
