import { Button } from '@/components/ui/button';
import { m } from '@/paraglide/messages';
import { cn } from '@/lib/utils';

export function MailLoadError({
  email,
  onRetry,
  className,
}: {
  /** Why one email is missing; without it, the whole list is. */
  email?: 'error' | 'unavailable';
  onRetry: () => void;
  className?: string;
}) {
  return (
    <div
      role="alert"
      className={cn(
        'text-muted-foreground flex min-h-16 items-center justify-center gap-3 px-4 py-2',
        className,
      )}
    >
      <p className="text-sm">
        {email === 'unavailable'
          ? m['common.mail.emailNotAvailable']()
          : email
            ? m['common.mail.emailNotOpened']()
            : m['common.mail.loadEmailFailed']()}
      </p>
      <Button variant="outline" size="sm" className="max-md:h-11" onClick={onRetry}>
        {m['common.loadFailed.retry']()}
      </Button>
    </div>
  );
}
