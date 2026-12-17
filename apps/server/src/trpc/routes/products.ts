import { privateProcedure, router } from '../trpc';
import { productOffer } from '../../lib/products';

export const productsRouter = router({
  list: privateProcedure.query(() => productOffer),
});
