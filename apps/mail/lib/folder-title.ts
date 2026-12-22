import { navigationConfig } from '@/config/navigation';

/** What the list is headed with: a standard folder's title, or the person's own folder by name. */
export const folderTitle = (folder: string, labels: { id: string; name: string }[]) =>
  navigationConfig.mail?.sections
    .flatMap((section) => section.items)
    .find((item) => item.url === `/mail/${folder}`)?.title ??
  labels.find((label) => label.id === folder)?.name ??
  '';
