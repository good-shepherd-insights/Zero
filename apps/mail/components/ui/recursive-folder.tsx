import { LabelSidebarContextMenu } from '../context/label-sidebar-context';
import { LabelSharedBadge } from '../ai-sharing';

import { useSidebar } from '../context/sidebar-context';
import useSearchLabels from '@/hooks/use-labels-search';
import { Folder } from '../magicui/file-tree';
import { useNavigate } from 'react-router';
import type { Label } from '@/types';

import { labelChipClick } from '@/lib/label-chip';
import { useCallback } from 'react';

export const RecursiveFolder = ({
  label,
  activeAccount,
  count,
}: {
  label: Label & { originalLabel?: Label };
  activeAccount?: { capabilities: { labels: { open: 'filter' | 'route' } } | null } | null;
  count?: number;
}) => {
  const { labels, setLabels } = useSearchLabels();
  const isActive = labels?.includes(label.id);
  const isFolderActive = isActive || window.location.pathname.includes(`/mail/label/${label.id}`);
  const navigate = useNavigate();
  const { setOpenMobile, isMobile } = useSidebar();

  const handleFolderClick = useCallback(
    (id: string) => {
      if (!activeAccount) return;

      if (id.startsWith('group-')) {
        return;
      }

      const click = labelChipClick(
        label,
        activeAccount.capabilities?.labels.open ?? 'filter',
        labels,
      );
      if ('open' in click) navigate(click.open);
      else setLabels(click.labels);

      if (isMobile) {
        setOpenMobile(false);
      }
    },
    [navigate, labels, setLabels, activeAccount, label, isMobile, setOpenMobile],
  );

  const hasChildren = label.labels && label.labels.length > 0;

  return (
    <LabelSidebarContextMenu
      labelId={label.id}
      key={label.id}
      hide={activeAccount?.capabilities?.labels.open === 'route' || hasChildren}
    >
      <Folder
        element={label.name}
        badge={<LabelSharedBadge labelId={label.id} />}
        value={label.id}
        key={label.id}
        hasChildren={hasChildren}
        onFolderClick={handleFolderClick}
        isSelect={isFolderActive}
        count={count || 0}
        className="max-w-[192px]"
      >
        {label.labels?.map((childLabel) => (
          <RecursiveFolder
            key={childLabel.id}
            label={childLabel}
            activeAccount={activeAccount}
            count={count}
          />
        ))}
      </Folder>
    </LabelSidebarContextMenu>
  );
};
