/** A note above the mail list about something the mailbox can't do now. */
export const WarningNote = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <div
    role="status"
    className="border-warning-border bg-warning-subtle mx-2 mb-2 flex items-start gap-2.5 rounded-lg border px-3.5 py-3 text-[13px]"
  >
    <span aria-hidden="true" className="bg-warning mt-1.5 size-2 shrink-0 rounded-full" />
    <div className="flex-1 leading-[19px]">
      <span className="font-medium">{title}</span> {children}
    </div>
  </div>
);
