/**
 * What clicking a label chip on an email does, the way the sidebar's labels do: where labels are
 * folders it opens the folder, otherwise it toggles the label in the list's label filter. By id,
 * so a name with spaces or quotes never has to go through the search text.
 */
export const labelChipClick = (
  label: { id: string },
  open: 'filter' | 'route',
  labels: string[],
): { open: string } | { labels: string[] } =>
  open === 'route'
    ? { open: `/mail/${encodeURIComponent(label.id)}` }
    : {
        labels: labels.includes(label.id)
          ? labels.filter((id) => id !== label.id)
          : [...labels, label.id],
      };
