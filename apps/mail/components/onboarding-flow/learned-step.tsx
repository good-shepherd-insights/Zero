import { signatureLines } from '@zero/server/signature';
import { Switch } from '@/components/ui/switch';
import { Button } from '@/components/ui/button';
import { signupButton } from '@/lib/row-styles';
import { Input } from '@/components/ui/input';
import { m } from '@/paraglide/messages';
import { Field } from './business-steps';
import type { StepProps } from './flow';
import { useState } from 'react';
import { Shell } from './shell';

const LABELS = {
  name: m['signup.learned.name'],
  phone: m['signup.learned.phone'],
  address: m['signup.learned.address'],
  title: m['signup.learned.jobTitle'],
};

/** Editable words inside a sentence, wrapping with it as the approved frame shows. */
function Words({
  label,
  start,
  onChange,
}: {
  label: string;
  start: string;
  onChange: (text: string) => void;
}) {
  // Uncontrolled: React never rewrites the text under the caret.
  const [first] = useState(start);
  return (
    <span
      role="textbox"
      aria-label={label}
      contentEditable
      suppressContentEditableWarning
      className="bg-highlight/[0.06] text-highlight-text focus-visible:ring-highlight rounded-md px-1.5 outline-none focus-visible:ring-1"
      onInput={(event) => onChange(event.currentTarget.textContent ?? '')}
    >
      {first}
    </span>
  );
}

/** "We help …." from a lead-in and what was typed after it, without doubling its full stop. */
const sentence = (lead: string, text: string) => {
  const said = text.trim().replace(/\.+$/, '');
  return said && `${lead} ${said}.`;
};

const pageName = (from: string | null) =>
  from ? m['signup.learned.page']({ name: from }) : m['signup.learned.homepage']();

/** What the website reader found, for the user to check; nothing is kept until "Looks right". */
export function LearnedStep({ state, user, nav, next }: StepProps) {
  const found = state.found!;
  const fact = (field: string) => found.facts.find((f) => f.field === field);
  const said = (part: string) => found.described.find((d) => d.part === part);
  const saved = state.business;
  const [values, setValues] = useState({
    name: saved?.name ?? fact('name')?.value ?? '',
    phone: saved?.phone ?? fact('phone')?.value ?? '',
    address: saved?.address ?? fact('address')?.value ?? '',
    title: saved?.title ?? '',
    help: said('help')?.text ?? '',
    topics: said('topics')?.text ?? '',
  });
  const [withLogo, setWithLogo] = useState(!!found.logo);
  const [pending, setPending] = useState(false);
  const set = (key: keyof typeof values) => (event: React.ChangeEvent<HTMLInputElement>) =>
    setValues({ ...values, [key]: event.target.value });
  const lines = signatureLines({
    name: user.name,
    title: values.title,
    business: values.name,
    phone: values.phone,
    website: state.website,
    address: values.address,
  });
  const logo = withLogo ? found.logo : undefined;
  const quote = said('help') ?? said('topics');

  return (
    <Shell
      {...nav}
      width={1040}
      title={m['signup.learned.title']()}
      description={m['signup.learned.description']()}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={async (event) => {
          event.preventDefault();
          setPending(true);
          const about = [
            sentence(m['signup.learned.help'](), values.help),
            sentence(m['signup.learned.topics'](), values.topics),
          ]
            .filter(Boolean)
            .join(' ');
          const { help: _help, topics: _topics, ...business } = values;
          await next({ business: { ...business, about } }, { signature: { lines, logo } }).finally(
            () => setPending(false),
          );
        }}
      >
        <div className="grid gap-5" style={{ gridTemplateColumns: 'minmax(0,1fr) 360px' }}>
          <div className="flex flex-col gap-5">
            <div className="flex flex-col gap-2">
              <span className="text-[15px] font-semibold leading-none">
                {m['signup.learned.line']()}
              </span>
              <span className="text-muted-foreground text-[13px] leading-snug">
                {m['signup.learned.lineHint']()}
              </span>
              <p className="text-base leading-7">
                {m['signup.learned.help']()}{' '}
                <Words
                  label={m['signup.learned.help']()}
                  start={values.help}
                  onChange={(help) => setValues((v) => ({ ...v, help }))}
                />
                . {m['signup.learned.topics']()}{' '}
                <Words
                  label={m['signup.learned.topics']()}
                  start={values.topics}
                  onChange={(topics) => setValues((v) => ({ ...v, topics }))}
                />
                .
              </p>
              {quote && (
                <span className="text-muted-foreground text-[13px] leading-snug">
                  {m['signup.learned.quote']({ page: pageName(quote.from), quote: quote.quote })}
                </span>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3">
              {(Object.keys(LABELS) as (keyof typeof LABELS)[]).map((key) => {
                const from = fact(key);
                return (
                  <Field
                    key={key}
                    label={LABELS[key]()}
                    hint={
                      from ? m['signup.learned.from']({ page: pageName(from.from) }) : undefined
                    }
                  >
                    <Input value={values[key]} onChange={set(key)} />
                    {!from && !values[key] && (
                      <span className="text-warning text-[13px] leading-snug">
                        {m['signup.learned.missing']()}
                      </span>
                    )}
                  </Field>
                );
              })}
            </div>
          </div>
          <div className="flex flex-col gap-2">
            <span className="text-[15px] font-semibold leading-none">
              {m['signup.learned.signature']()}
            </span>
            <span className="text-muted-foreground text-[13px] leading-snug">
              {m['signup.learned.signatureHint']()}
            </span>
            <div className="border-panel-row-border bg-panel-row rounded-xl border p-4 text-[13px] leading-6">
              {lines.map((line, i) => (
                <div
                  // Two lines can read the same, such as a sole trader's name and business.
                  key={`${i}-${line}`}
                  className={i === 0 ? 'font-medium' : i > 1 ? 'text-muted-foreground' : ''}
                >
                  {line}
                </div>
              ))}
              {logo && (
                <img
                  src={logo}
                  alt={m['signup.learned.logoAlt']({ name: values.name })}
                  className="mt-2 max-h-12 max-w-40 object-contain"
                />
              )}
            </div>
            {found.logo && (
              <label className="flex items-center justify-between gap-3 pt-1">
                <span className="text-sm font-medium leading-snug">
                  {m['signup.learned.logo']()}
                </span>
                <Switch checked={withLogo} onCheckedChange={setWithLogo} />
              </label>
            )}
          </div>
        </div>
        <Button type="submit" className={signupButton} disabled={pending}>
          {m['signup.learned.confirm']()}
        </Button>
      </form>
    </Shell>
  );
}
