import { useMutation, useQuery } from '@tanstack/react-query';
import { LoadFailed } from '@/components/ui/load-failed';
import { errorText, isRefusal } from '@/lib/error-text';
import { useTRPC } from '@/providers/query-provider';
import { Button } from '@/components/ui/button';
import { m } from '@/paraglide/messages';
import { useParams } from 'react-router';

/** /unsubscribe/:token — the link in a marketing email. Only the button stops the email. */
export default function UnsubscribePage() {
  const { token = '' } = useParams();
  const trpc = useTRPC();
  const {
    data: business,
    error,
    isLoadingError,
    refetch,
  } = useQuery(trpc.unsubscribe.business.queryOptions({ token }));
  const confirm = useMutation(trpc.unsubscribe.confirm.mutationOptions());
  // Not `error` alone: a later reload that fails, as after going offline, leaves the page as it is.
  const failed = isLoadingError ? error : confirm.error;

  return (
    <main className="bg-surface text-foreground flex min-h-dvh w-full items-center justify-center p-6">
      <div className="w-full max-w-[400px]">
        {business && (
          <div role="status">
            <h1 className="text-balance text-2xl font-semibold leading-8">
              {confirm.isSuccess ? m['unsubscribe.done']() : m['unsubscribe.title']({ business })}
            </h1>
            <p className="text-muted-foreground mt-3 text-[15px] leading-6">
              {confirm.isSuccess
                ? m['unsubscribe.doneDescription']({ business })
                : m['unsubscribe.description']()}
            </p>
          </div>
        )}
        {business && !confirm.isSuccess && (
          <Button
            className="mt-6 h-12 w-full rounded-md text-[15px]"
            disabled={confirm.isPending}
            onClick={() => confirm.mutate({ token })}
          >
            {m['unsubscribe.submit']()}
          </Button>
        )}
        {isLoadingError && !isRefusal(error) ? (
          <LoadFailed error={error} onRetry={refetch} />
        ) : (
          failed && (
            <p role="alert" className="text-destructive mt-3 text-[15px] leading-6">
              {isRefusal(failed) ? errorText(failed) : m['unsubscribe.failed']()}
            </p>
          )
        )}
      </div>
    </main>
  );
}
