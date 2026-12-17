/**
 * The products shown along the foot of the mail home screen, served to the client by the
 * products router. Marketing: users cannot hide them; an empty list removes the strip.
 */

/** A product offered on the mail home screen. */
export interface Product {
  name: string;
  url: string;
  logo: string;
  /** Background behind the logo. */
  tile: string;
}

/** Marks and tile colours follow the Products menu on marylandinsights.com. */
const products: Product[] = [
  {
    name: 'Beacon',
    url: 'https://marylandinsights.com/products/beacon',
    logo: '/brand/beacon.svg',
    tile: '#FFC20E',
  },
  {
    name: 'Waypoint',
    url: 'https://marylandinsights.com/products/waypoint',
    logo: '/brand/waypoint.svg',
    tile: '#FFFFFF',
  },
];

export const productOffer = { vendor: 'Maryland Insights', products };
