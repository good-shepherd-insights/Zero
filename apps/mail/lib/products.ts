/** Who offers the products below. */
export const productVendor = {
  name: 'Maryland Insights',
};

/** A product offered on the mail home screen, from any registry. */
export interface Product {
  name: string;
  pitch: string;
  url: string;
  logo: string;
  /** Background behind the logo. */
  tile: string;
}

/**
 * Maryland Insights products offered on the mail home screen. Pitches, marks and tile colours
 * follow the Products menu on marylandinsights.com (the products have no separate logo files).
 */
export const products: Product[] = [
  {
    name: 'Beacon',
    pitch: 'gets your business recommended by AI',
    url: 'https://marylandinsights.com/products/beacon',
    logo: '/brand/beacon.svg',
    tile: '#FFC20E',
  },
  {
    name: 'Waypoint',
    pitch: 'helps you rank higher on Google',
    url: 'https://marylandinsights.com/products/waypoint',
    logo: '/brand/waypoint.svg',
    tile: '#FFFFFF',
  },
];
