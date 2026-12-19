import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useActiveConnection } from '@/hooks/use-connections';
import type { UserSettings } from '@zero/server/schemas';
import { useTRPC } from '@/providers/query-provider';
import { useSettings } from '@/hooks/use-settings';
import config from './getting-started.json';
import { z } from 'zod';

type State = NonNullable<UserSettings['onboarding']>;

const items = z
  .array(
    z.object({
      id: z.string().max(40),
      title: z.string(),
      hint: z.string().optional(),
      /** Shown instead of `hint` while the domain connects. */
      hintPending: z.string().optional(),
      /** signedUp: done by finishing sign-up. Otherwise done once its tip or link is used. */
      doneWhen: z.literal('signedUp').optional(),
      /** Show me: a link, or the tip over the practice mail (practice) or the inbox. */
      show: z
        .object({ to: z.string().startsWith('/').optional(), practice: z.boolean().optional() })
        .optional(),
      tip: z.string().optional(),
    }),
  )
  .parse(config.items);

export type Item = (typeof items)[number] & { done: boolean };

/**
 * The getting-started checklist after sign-up: its items (getting-started.json), which are done,
 * and whether the mailbox still waits for its domain. Items without a check of their own are done
 * once the user presses their tip's Got it or Skip, or follows their link.
 */
export function useGettingStarted() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { data: settings } = useSettings();
  const { data: connection } = useActiveConnection();
  const { data: sending } = useQuery(trpc.mail.sendingStatus.queryOptions());
  const { mutateAsync: saveRemote } = useMutation(trpc.settings.save.mutationOptions());
  const state = settings?.settings.onboarding;
  const tried = new Set(state?.tried);

  const save = (patch: Partial<State>) => {
    const onboarding = { ...state!, ...patch };
    queryClient.setQueryData(trpc.settings.get.queryKey(), (old) =>
      old ? { ...old, settings: { ...old.settings, onboarding } } : old,
    );
    return saveRemote({ onboarding });
  };

  const list: Item[] = items.map((item) => ({
    ...item,
    done: item.doneWhen === 'signedUp' ? !!state?.done : tried.has(item.id),
  }));
  const address = connection?.email ?? '';
  return {
    state,
    items: list,
    left: list.filter((item) => !item.done).length,
    /** The mailbox was opened before its domain was live, and still waits for it. */
    pending: !!sending?.pending,
    /** It waited for its domain at sign-up and is live now (false until that is known). */
    live: !!state?.pending && !!sending?.active,
    address,
    domain: address.split('@')[1] ?? '',
    save,
    markDone: (id: string) => (tried.has(id) ? undefined : save({ tried: [...tried, id] })),
  };
}
