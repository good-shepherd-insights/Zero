import { useSendingCapabilities } from './sending-nav';
import { useTRPC } from '@/providers/query-provider';
import { useQuery } from '@tanstack/react-query';
import { errorText } from '@/lib/error-text';
import { m } from '@/paraglide/messages';
import { useState } from 'react';

const STATUS = {
  ready: m['sending.textReady'],
  partial: m['sending.textPartial'],
  unsupported: m['sending.textUnsupported'],
  failed: m['sending.textFailed'],
} as const;

/**
 * Under a message's attachments, where the provider turns attachments into text: "Read as
 * text" for each, fetched only when opened.
 */
export function AttachmentText({
  messageId,
  attachments,
}: {
  messageId: string;
  attachments: { attachmentId: string; filename: string }[];
}) {
  const on = !!useSendingCapabilities()?.attachmentText;
  const [open, setOpen] = useState<string | null>(null);
  if (!on || !attachments.length) return null;
  return (
    <div className="mb-4 space-y-2 px-4 text-sm">
      <div className="flex flex-wrap gap-2">
        {attachments.map((attachment) => (
          <button
            key={attachment.attachmentId}
            type="button"
            aria-expanded={open === attachment.attachmentId}
            onClick={() =>
              setOpen(open === attachment.attachmentId ? null : attachment.attachmentId)
            }
            className="text-muted-foreground hover:text-foreground rounded-md border px-2 py-0.5 text-xs"
          >
            {(open === attachment.attachmentId ? m['sending.hideText'] : m['sending.readAsText'])({
              file: attachment.filename,
            })}
          </button>
        ))}
      </div>
      {open && <TextOf messageId={messageId} attachmentId={open} />}
    </div>
  );
}

function TextOf({ messageId, attachmentId }: { messageId: string; attachmentId: string }) {
  const trpc = useTRPC();
  const { data, isPending, isError, error } = useQuery(
    trpc.sending.attachmentText.queryOptions({ messageId, attachmentId }, { staleTime: Infinity }),
  );
  if (isPending)
    return <p className="text-muted-foreground text-xs">{m['sending.loadingText']()}</p>;
  if (isError) return <p className="text-destructive text-xs">{errorText(error)}</p>;
  if (!data) return <p className="text-muted-foreground text-xs">{m['sending.noText']()}</p>;
  return (
    <div className="rounded-lg border">
      <p className="text-muted-foreground border-b px-3 py-1.5 text-xs">
        {STATUS[data.status]()}
        {data.pages !== null && ` · ${m['sending.pages']({ count: data.pages })}`}
      </p>
      {data.text && (
        <pre className="max-h-80 overflow-auto whitespace-pre-wrap px-3 py-2 font-sans text-[13px]">
          {data.text}
        </pre>
      )}
    </div>
  );
}
