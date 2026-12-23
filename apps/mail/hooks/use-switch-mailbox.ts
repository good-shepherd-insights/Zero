import { useMutation, useQueryClient, type QueryFilters } from '@tanstack/react-query';
import { useLoading } from '@/components/context/loading-context';
import { useActiveConnection } from '@/hooks/use-connections';
import { useTRPC } from '@/providers/query-provider';
import { errorText } from '@/lib/error-text';
import { useCallback, useRef } from 'react';
import { m } from '@/paraglide/messages';
import { toast } from 'sonner';

/**
 * Opens another of the person's mailboxes in this tab: true once its data is shown. `filters`: the
 * data that is the old one's, when that isn't all of it.
 */
export function useSwitchMailbox() {
  const { mutateAsync: setDefaultConnection } = useMutation(
    useTRPC().connections.setDefault.mutationOptions(),
  );
  const { refetch: refetchActiveConnection } = useActiveConnection();
  const queryClient = useQueryClient();
  const { setLoading } = useLoading();
  const isSwitchingRef = useRef(false);

  return useCallback(
    async (connectionId: string, filters?: QueryFilters) => {
      if (isSwitchingRef.current) return false;
      isSwitchingRef.current = true;
      try {
        setLoading(true, m['common.navUser.switchingAccounts']());
        await setDefaultConnection({ connectionId });

        // Not clear(): it drops queries from under mounted observers without notifying them,
        // so e.g. this switcher kept rendering the previous account while the mail list
        // refetched for the new one. resetQueries wipes every query's data, notifies observers
        // and refetches the active ones (including connections.getDefault) before resolving.
        await queryClient.cancelQueries(filters);
        await queryClient.resetQueries(filters);
        return true;
      } catch (error) {
        console.error('Error switching accounts:', error);
        toast.error(errorText(error, m['common.navUser.failedToSwitchAccount']()));

        await refetchActiveConnection();
        return false;
      } finally {
        isSwitchingRef.current = false;
        setLoading(false);
      }
    },
    [setDefaultConnection, refetchActiveConnection, queryClient, setLoading],
  );
}
