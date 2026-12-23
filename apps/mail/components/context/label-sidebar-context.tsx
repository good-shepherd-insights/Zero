import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '../ui/context-menu';
import { LabelShareItem, useCanShare } from '../ai-sharing';
import { useTRPC } from '@/providers/query-provider';
import { useMutation } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { useLabels } from '@/hooks/use-labels';
import { errorText } from '@/lib/error-text';
import { m } from '@/paraglide/messages';
import { Trash } from '../icons/icons';
import { Button } from '../ui/button';
import { toast } from 'sonner';

interface LabelSidebarContextMenuProps {
  children: ReactNode;
  labelId: string;
  hide?: boolean;
}

export function LabelSidebarContextMenu({ children, labelId, hide }: LabelSidebarContextMenuProps) {
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);

  const trpc = useTRPC();
  const { mutateAsync: deleteLabel } = useMutation(trpc.labels.delete.mutationOptions());
  const { refetch } = useLabels();
  const canShare = useCanShare();

  const handleDelete = () => {
    toast.promise(deleteLabel({ id: labelId }), {
      success: m['common.labels.deleteLabelSuccess'](),
      error: (error) => errorText(error, m['common.labels.errorDeletingLabel']()),
      finally: () => {
        refetch();
        setDeleteDialogOpen(false);
      },
    });
  };

  if (hide && !canShare) return children;

  return (
    <>
      <ContextMenu modal={false}>
        <ContextMenuTrigger>{children}</ContextMenuTrigger>
        <ContextMenuContent className="bg-surface dark:bg-strong">
          <LabelShareItem labelId={labelId} />
          {!hide && (
            <ContextMenuItem
              asChild
              onClick={() => setDeleteDialogOpen(true)}
              disabled={false}
              className="gap-2 text-sm"
            >
              <Button
                size={'sm'}
                variant="ghost"
                className="hover:bg-raised dark:hover:bg-destructive-subtle [&_svg]:size-3.5"
              >
                <Trash className="fill-destructive" />
                <span>{m['common.labels.deleteLabel']()}</span>
              </Button>
            </ContextMenuItem>
          )}
        </ContextMenuContent>
      </ContextMenu>

      <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <DialogContent showOverlay={true}>
          <DialogHeader>
            <DialogTitle>{m['common.labels.deleteLabelConfirm']()}</DialogTitle>
            <DialogDescription>
              {m['common.labels.deleteLabelConfirmDescription']()}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="mt-2">
            <DialogClose asChild>
              <Button variant="outline">{m['common.labels.deleteLabelConfirmCancel']()}</Button>
            </DialogClose>
            <DialogClose asChild>
              <Button onClick={handleDelete}>
                {m['common.labels.deleteLabelConfirmDelete']()}
              </Button>
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
