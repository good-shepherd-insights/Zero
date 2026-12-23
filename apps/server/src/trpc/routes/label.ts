import { activeDriverProcedure, createRateLimiterMiddleware, router } from '../trpc';
import type { LabelRefusal } from '../../lib/driver/types';
import { ReasonError } from '../../lib/error-reasons';
import { getZeroAgent } from '../../lib/server-utils';
import { z } from 'zod';

/** Refuses a name another label in the list has; `id` is the label that is being changed. */
const refuseTaken = (labels: { id: string; name: string }[], name: string, id?: string) => {
  const plain = (text: string) => text.trim().toLowerCase();
  const same = labels.filter((label) => plain(label.name) === plain(name));
  if (same[0] && !same.some((label) => label.id === id))
    throw new ReasonError('labelNameTaken', { params: { name: same[0].name } });
};

const orThrow = (refusal: LabelRefusal | void) => {
  if (refusal) throw new ReasonError(refusal.refused, { params: refusal.params });
};

export const labelsRouter = router({
  list: activeDriverProcedure
    .use(createRateLimiterMiddleware('get-labels'))
    .output(
      z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          color: z
            .object({
              backgroundColor: z.string(),
              textColor: z.string(),
            })
            .optional(),
          type: z.string(),
        }),
      ),
    )
    .query(async ({ ctx }) => {
      const { activeConnection } = ctx;
      const agent = await getZeroAgent(activeConnection.id);
      return await agent.getUserLabels();
    }),
  create: activeDriverProcedure
    .use(createRateLimiterMiddleware('labels-post'))
    .input(
      z.object({
        name: z.string(),
        color: z
          .object({
            backgroundColor: z.string(),
            textColor: z.string(),
          })
          .default({
            backgroundColor: '',
            textColor: '',
          }),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { activeConnection } = ctx;
      const agent = await getZeroAgent(activeConnection.id);
      const label = {
        ...input,
        type: 'user',
      };
      refuseTaken(await agent.getUserLabels(), input.name);
      return await agent.createLabel(label);
    }),
  update: activeDriverProcedure
    .use(createRateLimiterMiddleware('labels-patch'))
    .input(
      z.object({
        id: z.string(),
        name: z.string(),
        type: z.string().optional(),
        color: z
          .object({
            backgroundColor: z.string(),
            textColor: z.string(),
          })
          .optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { activeConnection } = ctx;
      const agent = await getZeroAgent(activeConnection.id);
      const { id, ...label } = input;
      refuseTaken(await agent.getUserLabels(), label.name, id);
      orThrow(await agent.updateLabel(id, label));
    }),
  delete: activeDriverProcedure
    .use(createRateLimiterMiddleware('labels-delete'))
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const { activeConnection } = ctx;
      const agent = await getZeroAgent(activeConnection.id);
      orThrow(await agent.deleteLabel(input.id));
    }),
});
