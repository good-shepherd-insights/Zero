import { brand } from '@zero/server/brand';

/** The page title, description and share card, from the brand config. */
export const siteConfig = {
  title: brand.name,
  description: brand.description,
  ogImage: `${import.meta.env.VITE_PUBLIC_APP_URL}${brand.ogImage}`,
  canonical: import.meta.env.VITE_PUBLIC_APP_URL,
};
