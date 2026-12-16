import type { z } from 'zod';

/** `text` parsed as JSON and checked against `schema`; undefined when it is not JSON or not that shape. */
export const parseJson = <T>(schema: z.ZodType<T>, text: string): T | undefined => {
  try {
    const result = schema.safeParse(JSON.parse(text));
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
};
