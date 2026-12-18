import { brand } from '@zero/server/brand';

/** /manifest.webmanifest, prerendered from the brand config. */
export const loader = () =>
  Response.json(
    {
      name: brand.name,
      short_name: brand.name,
      description: brand.description,
      scope: '/',
      start_url: '/mail/inbox',
      display: 'standalone',
      background_color: '#000',
      theme_color: '#fff',
      icons: brand.appIcons.map((src) => {
        const size = src.match(/-(\d+)\.png$/)![1];
        return { src, sizes: `${size}x${size}`, type: 'image/png', purpose: 'any maskable' };
      }),
    },
    { headers: { 'Content-Type': 'application/manifest+json' } },
  );
