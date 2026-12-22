import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { SignatureView } from '@/components/signatures/signature-view';
import { EMAIL_COLOURS } from '@/lib/email-colours';
import { useIsMobile } from '@/hooks/use-mobile';
import { m } from '@/paraglide/messages';
import { useState } from 'react';

/** A sample email with these signatures under it, on white as most people read mail. */
export function Preview({ from, html }: { from: string; html: (string | null | undefined)[] }) {
  const isMobile = useIsMobile();
  const [reply, setReply] = useState(false);
  return (
    <section className="flex min-w-0 flex-col gap-2.5">
      <div className="flex min-h-8 items-center justify-between gap-2">
        <h2 className="text-[13px] font-medium">{m['pages.settings.signatures.preview']()}</h2>
        <ToggleGroup
          type="single"
          value={reply ? 'reply' : 'new'}
          onValueChange={(value) => value && setReply(value === 'reply')}
          aria-label={m['pages.settings.signatures.preview']()}
          className="bg-raised gap-0 rounded-lg p-0.5"
        >
          {(['new', 'reply'] as const).map((kind) => (
            <ToggleGroupItem
              key={kind}
              value={kind}
              className="text-muted-foreground data-[state=on]:bg-surface data-[state=on]:text-foreground md:h-6.5 h-10 rounded-md px-3 text-[13px] font-normal md:px-2.5"
            >
              {kind === 'new'
                ? m['pages.settings.signatures.previewNew']()
                : m['pages.settings.signatures.previewReply']()}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      <div
        className="border-hairline flex flex-1 flex-col gap-3 rounded-xl border p-4 text-[13px] leading-normal"
        style={{ background: EMAIL_COLOURS.paper, color: EMAIL_COLOURS.ink }}
      >
        <div className="border-current/10 border-b pb-2.5">
          <div className="text-sm font-semibold">
            {m['pages.settings.signatures.sampleSubject']()}
          </div>
          <div className="truncate text-xs opacity-65">{from}</div>
        </div>
        {!isMobile && !reply && <p>{m['pages.settings.signatures.sampleGreeting']()}</p>}
        <p>
          {reply
            ? m['pages.settings.signatures.sampleReply']()
            : isMobile
              ? m['pages.settings.signatures.sampleNewShort']()
              : m['pages.settings.signatures.sampleNew']()}
        </p>
        <SignatureView html={html} className="-mt-3 text-[13px]" />
        {reply && (
          <p className="border-current/15 border-l-2 pl-3 opacity-65">
            {m['pages.settings.signatures.sampleQuote']()}
          </p>
        )}
      </div>
    </section>
  );
}
