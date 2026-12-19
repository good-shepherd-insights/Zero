import { cn } from '@/lib/utils';

/** Characters kept before the extension when a long file name is cut in the middle. */
const KEPT = 5;

/** A file name cut in the middle, so its end and extension stay; the full name is on hover. */
export function AttachmentName({ filename, className }: { filename: string; className?: string }) {
  const dot = filename.lastIndexOf('.');
  const tail = filename.slice(-(KEPT + (dot > 0 ? filename.length - dot : 0)));
  return (
    <span className={cn('flex min-w-0', className)} title={filename}>
      <span className="truncate">{filename.slice(0, filename.length - tail.length)}</span>
      <span className="shrink-0 whitespace-pre">{tail}</span>
    </span>
  );
}
