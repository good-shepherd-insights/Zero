import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTRPC } from '@/providers/query-provider';
import type { Outputs } from '@zero/server/trpc';
import { retryOnce } from '@/lib/load-failure';
import { useSession } from '@/lib/auth-client';

export function useSettings() {
  const { data: session } = useSession();
  const trpc = useTRPC();

  const settingsQuery = useQuery(
    trpc.settings.get.queryOptions(void 0, {
      enabled: !!session?.user.id,
      staleTime: Infinity,
      retry: retryOnce,
    }),
  );

  return settingsQuery;
}

/** What every save of settings does: one at a time, and everything on screen shows the result. */
function useSettingsMutation() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const key = trpc.settings.get.queryKey();
  return {
    scope: { id: 'settings' },
    onSuccess: async ({ settings }: Outputs['settings']['get']) => {
      // Another save is waiting: what is on screen is newer than this answer.
      if (queryClient.isMutating({ mutationKey: trpc.settings.pathKey() }) > 1) return;
      // A read that began before this save would put the old settings back.
      await queryClient.cancelQueries({ queryKey: key });
      queryClient.setQueryData(key, { settings });
    },
    onError: () => queryClient.invalidateQueries({ queryKey: key }),
  };
}

/** Saves the settings sent and leaves the rest alone. */
export function useSaveSettings() {
  return useMutation(useTRPC().settings.save.mutationOptions(useSettingsMutation()));
}

export function useTrustSender() {
  return useMutation(useTRPC().settings.trustSender.mutationOptions(useSettingsMutation()));
}
