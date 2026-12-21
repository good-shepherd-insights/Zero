import { Textarea } from '@/components/ui/textarea';
import { primaryButton } from '@/lib/row-styles';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { m } from '@/paraglide/messages';
import type { StepProps } from './flow';
import { domainOf } from './domain-of';
import { useState } from 'react';
import { Shell } from './shell';

export function WebsiteStep({ state, config, nav, next }: StepProps) {
  const [website, setWebsite] = useState(state.website ?? '');
  const [pending, setPending] = useState(false);
  const domain = domainOf(website);
  return (
    <Shell
      {...nav}
      title={m['signup.website.title']()}
      description={
        config.readsWebsites
          ? m['signup.website.description']()
          : m['signup.website.descriptionNoReader']()
      }
    >
      <form
        className="flex flex-col gap-2"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!domain) return;
          setPending(true);
          // A new website is read afresh.
          await next({ website: website.trim(), domain, found: undefined, unread: false }).finally(
            () => setPending(false),
          );
        }}
      >
        <Input
          value={website}
          onChange={(event) => setWebsite(event.target.value)}
          aria-label={m['signup.website.label']()}
          placeholder="yourbusiness.com"
          inputMode="url"
          autoFocus
          required
        />
        <Button type="submit" className={primaryButton} disabled={!domain || pending}>
          {m['signup.continue']()}
        </Button>
        <button
          type="button"
          className="text-muted-foreground hover:text-foreground text-sm underline-offset-2 hover:underline"
          onClick={() => next({ website: undefined, domain: undefined, found: undefined })}
        >
          {m['signup.website.none']()}
        </button>
      </form>
    </Shell>
  );
}

export function TellStep({ state, nav, next }: StepProps) {
  const [name, setName] = useState(state.business?.name ?? '');
  const [about, setAbout] = useState(state.business?.about ?? '');
  const [domain, setDomain] = useState(state.domain ?? '');
  const [pending, setPending] = useState(false);
  const bare = domainOf(domain);
  return (
    <Shell
      {...nav}
      width={520}
      title={m['signup.tell.title']()}
      description={m['signup.tell.description']()}
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!bare) return;
          setPending(true);
          await next({
            business: { name: name.trim(), about: about.trim() },
            domain: bare,
          }).finally(() => setPending(false));
        }}
      >
        <Field label={m['signup.tell.name']()}>
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
            autoFocus
          />
        </Field>
        <Field label={m['signup.tell.about']()}>
          <Textarea value={about} onChange={(event) => setAbout(event.target.value)} rows={3} />
        </Field>
        <Field label={m['signup.tell.domain']()} hint={m['signup.tell.domainHint']()}>
          <Input
            value={domain}
            onChange={(event) => setDomain(event.target.value)}
            placeholder="yourbusiness.com"
            inputMode="url"
            required
          />
        </Field>
        <Button type="submit" className={primaryButton} disabled={!bare || !name.trim() || pending}>
          {m['signup.continue']()}
        </Button>
      </form>
    </Shell>
  );
}

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-sm font-medium leading-snug">{label}</span>
      {children}
      {hint && <span className="text-muted-foreground text-[13px] leading-snug">{hint}</span>}
    </label>
  );
}
