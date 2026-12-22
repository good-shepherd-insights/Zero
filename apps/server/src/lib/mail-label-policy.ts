// Only provider label IDs enter the outbox. Synthetic app labels and label names
// still require their existing resolution/provider-specific paths.
const durableLabels = new Set(['UNREAD', 'INBOX', 'STARRED', 'TRASH', 'SPAM', 'IMPORTANT']);

export function isSyntheticLabel(label: string) {
  return label === 'SNOOZED' || label === 'MUTE';
}

export function splitLabelMutation(add: string[], remove: string[]) {
  // Binning or reporting snoozed mail ends its snooze, as in Gmail.
  const endsSnooze = add.includes('TRASH') || add.includes('SPAM');
  return {
    providerAdd: add.filter((label) => !isSyntheticLabel(label)),
    providerRemove: remove.filter((label) => !isSyntheticLabel(label)),
    syntheticAdd: add.filter(isSyntheticLabel),
    syntheticRemove: [
      ...new Set([...remove.filter(isSyntheticLabel), ...(endsSnooze ? ['SNOOZED'] : [])]),
    ],
  };
}

export function isDurableLabelMutation(add: string[], remove: string[]) {
  const labels = [...add, ...remove];
  return (
    labels.length > 0 &&
    labels.every((label) => durableLabels.has(label) || /^Label_[A-Za-z0-9_-]+$/.test(label))
  );
}

/**
 * Whether a label change goes to the provider and the mailbox's label index (setThreadLabels):
 * durable ids always, and any change on a tag driver (hosted, IMAP: `applyTagLabels`), whose
 * tags and folders live in its own store. Other ids on Gmail or Outlook stay in the app.
 */
export function updatesLabelIndex(add: string[], remove: string[], tagDriver: boolean) {
  return isDurableLabelMutation(add, remove) || (tagDriver && add.length + remove.length > 0);
}

export function normalizeDurableLabelMutation(add: string[], remove: string[]) {
  // Gmail removes INBOX implicitly when moving mail to trash or spam. Persist
  // that removal too, so a later restore cannot be mistaken for a local no-op.
  const leavesInbox = add.includes('TRASH') || add.includes('SPAM');
  return {
    addLabels: [...new Set(leavesInbox ? add.filter((label) => label !== 'INBOX') : add)],
    removeLabels: [...new Set(leavesInbox ? [...remove, 'INBOX'] : remove)],
  };
}

/**
 * SQL over `threads`: a thread in the folder whose label id is bound as ?1, as its list shows
 * it. Snoozing files mail in Archive (hosted), but it shows in Snoozed, not also in Archive.
 */
export const IN_FOLDER_SQL = `EXISTS (SELECT 1 FROM json_each(latest_label_ids) WHERE value = ?1)
  AND (?1 <> 'ARCHIVE' OR NOT EXISTS (
    SELECT 1 FROM json_each(latest_label_ids) WHERE value = 'SNOOZED'))`;
