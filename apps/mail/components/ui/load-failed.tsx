import { subtleButton } from '@/components/settings/settings-ui';
import { Button } from '@/components/ui/button';
import { errorText } from '@/lib/error-text';
import { m } from '@/paraglide/messages';

/** In place of what a query would show, when it failed; `text` for one that gave no reason. */
export const LoadFailed = ({
  error,
  text = m['common.loadFailed.text'](),
  onRetry,
}: {
  error: unknown;
  text?: string;
  onRetry: () => unknown;
}) => (
  <div role="alert" className="flex flex-wrap items-center gap-3 text-[13px]">
    <p>{errorText(error, text)}</p>
    <Button variant="ghost" className={subtleButton} onClick={() => void onRetry()}>
      {m['common.loadFailed.retry']()}
    </Button>
  </div>
);
