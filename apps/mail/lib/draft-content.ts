interface Written {
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  attachments?: File[];
  text: string;
}

/** Whether an email holds anything to keep: a file, or a change from how it opened. */
export const worthADraft = (now: Written, then: Written) =>
  !!now.attachments?.length ||
  now.text.trim() !== then.text.trim() ||
  (['to', 'cc', 'bcc', 'subject'] as const).some(
    (field) => `${now[field] ?? ''}` !== `${then[field] ?? ''}`,
  );
