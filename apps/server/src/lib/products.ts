/**
 * The products shown along the foot of the mail home screen, served to the client by the
 * products router. Marketing: users cannot hide them; an empty list removes the strip. The
 * offer is products.json, checked at startup, so a deployment changes it without code.
 */
import offer from './products.json';
import { z } from 'zod';

const productSchema = z.object({
  name: z.string().min(1),
  url: z.string().url(),
  /** A path or URL of the product's mark. */
  logo: z.string().min(1),
  /** Background behind the logo. */
  tile: z.string().regex(/^#[0-9a-f]{6}$/i),
});

export type Product = z.infer<typeof productSchema>;

// An invalid file fails the Worker's startup, so a bad offer never deploys.
export const productOffer = z
  .object({ vendor: z.string(), products: z.array(productSchema) })
  .parse(offer);
