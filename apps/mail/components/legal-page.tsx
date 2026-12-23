import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import { Card, CardHeader, CardTitle } from '@/components/ui/card';
import { formatDateTime } from '@/lib/timezones';
import { Button } from '@/components/ui/button';
import { ArrowLeft, Link2 } from 'lucide-react';
import { createSectionId } from '@/lib/utils';
import { brand } from '@zero/server/brand';
import { m } from '@/paraglide/messages';
import legal from '@/lib/legal.json';

/** What {placeholders} in the legal text stand for: the brand's names, then legal.json's facts. */
const values: Record<string, string> = {
  name: brand.name,
  product: brand.product,
  ...legal.facts,
};
const fill = (text: string) => text.replace(/\{(\w+)\}/g, (match, key) => values[key] ?? match);

/** One legal document from lib/legal.json, named and dated per the brand. */
export function LegalPage({ document }: { document: keyof typeof legal.documents }) {
  const { title, updated, sections } = legal.documents[document];
  const { copiedValue, copyToClipboard } = useCopyToClipboard();
  const date = formatDateTime(`${updated}T00:00:00Z`, { dateStyle: 'long', timeZone: 'UTC' });

  return (
    <div className="bg-background relative flex min-h-screen w-full flex-col overflow-auto">
      <div className="absolute right-4 top-6 md:left-8 md:right-auto md:top-8">
        <Button asChild variant="ghost" size="sm" className="text-muted-foreground gap-2">
          <a href="/">
            <ArrowLeft className="h-4 w-4" />
            {m['common.actions.back']()}
          </a>
        </Button>
      </div>

      <div className="container mx-auto max-w-4xl px-4 py-16">
        <Card className="bg-muted/40 overflow-hidden rounded-xl border-none">
          <CardHeader className="space-y-2 px-8 py-8 text-center">
            <CardTitle className="text-foreground text-3xl font-bold tracking-tight md:text-4xl">
              {title}
            </CardTitle>
            <p className="text-muted-foreground text-sm">{m['pages.legal.updated']({ date })}</p>
          </CardHeader>

          <div className="space-y-8 p-8">
            {sections.map((section) => {
              const id = createSectionId(section.title);
              return (
                <section key={id} id={id} className="p-6">
                  <div className="mb-4 flex items-center justify-between">
                    <h2 className="text-foreground text-xl font-semibold tracking-tight">
                      {section.title}
                    </h2>
                    <button
                      type="button"
                      onClick={() =>
                        copyToClipboard(
                          `${window.location.origin}${window.location.pathname}#${id}`,
                          id,
                        )
                      }
                      className="text-muted-foreground hover:text-foreground transition-colors"
                      aria-label={section.title}
                    >
                      <Link2
                        className={copiedValue === id ? 'text-foreground h-4 w-4' : 'h-4 w-4'}
                      />
                    </button>
                  </div>
                  <div className="text-muted-foreground space-y-4 text-sm leading-relaxed">
                    {section.paragraphs.map((paragraph) => (
                      <p key={paragraph}>{fill(paragraph)}</p>
                    ))}
                  </div>
                </section>
              );
            })}
          </div>
        </Card>
      </div>
    </div>
  );
}
