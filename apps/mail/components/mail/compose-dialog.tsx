import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { lazy, Suspense, useRef } from 'react';
import { m } from '@/paraglide/messages';
import { useQueryState } from 'nuqs';

// The composer (tiptap editor + extensions) is large; keep it out of the initial
// inbox bundle and only fetch it when compose is opened (or prefetched on hover).
const loadCreateEmail = () => import('@/components/create/create-email');
const CreateEmail = lazy(() => loadCreateEmail().then((mod) => ({ default: mod.CreateEmail })));

let composerPrefetch: Promise<unknown> | null = null;
export function prefetchComposer() {
  composerPrefetch ??= loadCreateEmail().catch(() => {
    composerPrefetch = null;
  });
}

export function ComposeDialog() {
  const [isComposeOpen, setDialogOpen] = useQueryState('isComposeOpen');
  const dialogOpen = isComposeOpen === 'true';
  const [, setDraftId] = useQueryState('draftId');
  const [to, setTo] = useQueryState('to');
  const [, setActiveReplyId] = useQueryState('activeReplyId');
  const [, setMode] = useQueryState('mode');
  const content = useRef<HTMLDivElement>(null);

  return (
    <Dialog
      open={dialogOpen}
      onOpenChange={(open) => {
        setDialogOpen(open ? 'true' : null);
        setDraftId(null);
        setTo(null);
        setActiveReplyId(null);
        setMode(null);
      }}
    >
      <DialogContent
        ref={content}
        // The composer closes itself on Escape: it saves first, and asks if it can't. Until it is
        // there, such as while a draft loads, the dialog closes as usual.
        onEscapeKeyDown={(event) => {
          if (content.current?.querySelector('[data-composer]')) event.preventDefault();
        }}
        className="bg-canvas dark:bg-surface h-screen w-screen max-w-none border-none p-0 shadow-none"
      >
        <DialogTitle className="sr-only">
          {m['common.commandPalette.commands.newEmail']()}
        </DialogTitle>
        <DialogDescription className="sr-only">
          {m['common.composer.dialogDescription']()}
        </DialogDescription>
        {dialogOpen ? (
          <Suspense fallback={null}>
            <CreateEmail initialTo={to ?? ''} />
          </Suspense>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
