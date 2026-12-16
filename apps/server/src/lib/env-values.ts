/** A whole number from the env within min..max, else `fallback` (unset or invalid). */
export const envInt = (
  value: string | undefined,
  fallback: number,
  { min = 1, max = Infinity } = {},
) => {
  const number = Number(value);
  return Number.isInteger(number) && number >= min && number <= max ? number : fallback;
};
