/** A plan's price without empty cents, e.g. $5. */
export const formatPrice = ({ amount, currency }: { amount: number; currency: string }) =>
  new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    trailingZeroDisplay: 'stripIfInteger',
  }).format(amount);
