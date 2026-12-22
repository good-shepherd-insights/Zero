import { signatureBlocks } from '@zero/server/signature';
import { useLayoutEffect, useRef } from 'react';
import { cn } from '@/lib/utils';

/**
 * Signatures as they sit under a message, for looking at only. In a shadow root, like mail itself:
 * an organization's is written by someone else, so the app's styles and its own stay apart.
 */
export function SignatureView({
  html,
  className,
}: {
  html: (string | null | undefined)[];
  className?: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const blocks = signatureBlocks(...html);
  useLayoutEffect(() => {
    const root = host.current!.shadowRoot ?? host.current!.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>a{color:inherit}img{max-width:100%}</style>${blocks}`;
  }, [blocks]);
  return (
    <div
      ref={host}
      className={cn(
        'pointer-events-none overflow-hidden break-words text-sm leading-normal',
        className,
      )}
    />
  );
}
