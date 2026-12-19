import { m } from '@/paraglide/messages';
import { useState } from 'react';
import { toast } from 'sonner';

/** Copies text; `copiedValue` holds the copied item's id for `resetDelay` ms, for a tick. */
export function useCopyToClipboard(resetDelay = 2000) {
  const [copiedValue, setCopiedValue] = useState<string | null>(null);

  const copyToClipboard = (value: string, id: string) =>
    navigator.clipboard.writeText(value).then(
      () => {
        setCopiedValue(id);
        setTimeout(() => setCopiedValue(null), resetDelay);
      },
      () => toast.error(m['layout.copyFailed']()),
    );

  return { copiedValue, copyToClipboard };
}
