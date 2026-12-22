import { useTRPC } from '@/providers/query-provider';
import { useMutation } from '@tanstack/react-query';
import { useEffect } from 'react';

/** Once as the app opens for `userId`: the server stops paid add-ons its business no longer needs. */
export const useSettlePlans = (userId: string | undefined) => {
  const { mutate } = useMutation(useTRPC().billing.settle.mutationOptions());
  useEffect(() => {
    if (userId) mutate();
  }, [userId, mutate]);
};
