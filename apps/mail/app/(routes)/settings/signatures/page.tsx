import {
  destructiveIconButton,
  field,
  primaryButton,
  SettingsGroup,
} from '@/components/settings/settings-ui';
import {
  MAX_SIGNATURES,
  SIGNATURE_NAME_MAX,
  type Signature,
  type UserSettings,
} from '@zero/server/schemas';
import { SignatureEditor } from '@/components/signatures/signature-editor';
import { SignatureView } from '@/components/signatures/signature-view';
import { ArrowLeft, ChevronRight, Plus, Trash2 } from 'lucide-react';
import { signatureFor, signaturesOf } from '@zero/server/signature';
import { useSaveSettings, useSettings } from '@/hooks/use-settings';
import { SettingsCard } from '@/components/settings/settings-card';
import { useMutation, useQuery } from '@tanstack/react-query';
import { MailboxPicks, type Picks } from './mailbox-picks';
import { LoadFailed } from '@/components/ui/load-failed';
import { useConnections } from '@/hooks/use-connections';
import { useTRPC } from '@/providers/query-provider';
import { loadFailure } from '@/lib/load-failure';
import { useIsMobile } from '@/hooks/use-mobile';
import type { Outputs } from '@zero/server/trpc';
import { Button } from '@/components/ui/button';
import { useSession } from '@/lib/auth-client';
import { Input } from '@/components/ui/input';
import { errorText } from '@/lib/error-text';
import { m } from '@/paraglide/messages';
import { isDeepEqual } from 'remeda';
import { Preview } from './preview';
import { cn } from '@/lib/utils';
import { useState } from 'react';
import { Start } from './start';
import { toast } from 'sonner';

type OrganizationSignature = Outputs['team']['signatures'][number];
type Mailbox = { id: string; email: string; name: string | null; providerId: string };

const stored = (settings: UserSettings) => ({
  signatures: signaturesOf(settings, m['pages.settings.signatures.startSaved']()),
  picks: settings.signaturePicks ?? {},
});

/** Changed by someone else; what an earlier try of ours saved is not. */
const moved = (now: unknown, loaded: unknown, ours: unknown) =>
  !isDeepEqual(now, loaded) && !isDeepEqual(now, ours);

/** What opens on a phone starts at its top, however far down the list was. */
const toTop = (element: HTMLElement | null) => element?.scrollIntoView();

export default function SignaturesPage() {
  const trpc = useTRPC();
  const settings = useSettings();
  const connections = useConnections();
  const organizations = useQuery(trpc.team.signatures.queryOptions());
  const failed = loadFailure([settings, connections, organizations]);
  if (failed) return <LoadFailed error={failed.error} onRetry={failed.refetch} />;
  if (!settings.data || !connections.data || !organizations.data) return null;
  return (
    <Signatures
      settings={settings.data.settings}
      mailboxes={connections.data.connections}
      organizations={organizations.data}
    />
  );
}

/** Edits a copy of everything on the page; nothing is kept until Save changes. */
function Signatures({
  settings,
  mailboxes,
  organizations,
}: {
  settings: UserSettings;
  mailboxes: Mailbox[];
  organizations: OrganizationSignature[];
}) {
  const trpc = useTRPC();
  const isMobile = useIsMobile();
  const { data: session } = useSession();
  const { refetch: refetchSettings } = useSettings();
  const { refetch: refetchOrganizations } = useQuery(trpc.team.signatures.queryOptions());
  const { mutateAsync: saveSettings } = useSaveSettings();
  const { mutateAsync: setSignature } = useMutation(trpc.team.setSignature.mutationOptions());
  /** What was stored when the page opened: someone else, or another tab, may change it meanwhile. */
  const [loaded, setLoaded] = useState(() => stored(settings));
  const [signatures, setSignatures] = useState(loaded.signatures);
  const [picks, setPicks] = useState<Picks>(loaded.picks);
  /** Organization signatures changed here and not saved yet, and what each was, by organization. */
  const [edited, setEdited] = useState<Record<string, { html: string; was: string | null }>>({});
  const [openId, setOpenId] = useState<string>();
  /** On a phone one thing is open at a time: a signature, or an organization's. */
  const [phoneOpen, setPhoneOpen] = useState<'signature' | OrganizationSignature | null>(null);
  const [saving, setSaving] = useState(false);

  const open = signatures.find((s) => s.id === openId) ?? signatures[0];
  const organizationHtml = (o: OrganizationSignature | undefined) =>
    o && (edited[o.organizationId]?.html ?? o.html);
  const changed = !isDeepEqual({ signatures, picks }, loaded) || Object.keys(edited).length > 0;

  /** Saves what changed here. What changed elsewhere meanwhile is replaced only by saving again. */
  const save = async (next = signatures) => {
    setSaving(true);
    // What is typed while this runs stays, unsaved.
    const show = (saved: typeof loaded) => {
      setSignatures((current) => (current === next ? saved.signatures : current));
      setPicks((current) => (current === picks ? saved.picks : current));
    };
    try {
      const changes = {
        ...(!isDeepEqual(next, loaded.signatures) && { signatures: next }),
        ...(!isDeepEqual(picks, loaded.picks) && { signaturePicks: picks }),
      };
      const [mine, theirs] = await Promise.all([
        refetchSettings({ throwOnError: true }),
        refetchOrganizations({ throwOnError: true }),
      ]);
      const now = stored(mine.data!.settings);
      const htmlNow = (id: string) =>
        theirs.data!.find((o) => o.organizationId === id)?.html ?? null;
      if (
        ('signatures' in changes && moved(now.signatures, loaded.signatures, next)) ||
        ('signaturePicks' in changes && moved(now.picks, loaded.picks, picks)) ||
        Object.entries(edited).some(([id, { html, was }]) => moved(htmlNow(id), was, html))
      ) {
        show({
          signatures: 'signatures' in changes ? next : now.signatures,
          picks: 'signaturePicks' in changes ? picks : now.picks,
        });
        setLoaded(now);
        setEdited((all) =>
          Object.fromEntries(
            Object.entries(all).map(([id, { html }]) => [id, { html, was: htmlNow(id) }]),
          ),
        );
        toast.warning(m['pages.settings.signatures.changedElsewhere'](), { duration: 10_000 });
        return;
      }
      const after = Object.keys(changes).length
        ? stored((await saveSettings(changes)).settings)
        : now;
      setLoaded(after);
      show(after);
      for (const [organizationId, { html, was }] of Object.entries(edited)) {
        await setSignature({ organizationId, html });
        const { data } = await refetchOrganizations();
        const saved = data?.find((o) => o.organizationId === organizationId)?.html ?? null;
        // Each on its own: if the next one fails, this one is saved.
        setEdited(({ [organizationId]: current, ...others }) => {
          const typed = current?.html ?? was ?? '';
          return typed === html
            ? others
            : { ...others, [organizationId]: { html: typed, was: saved } };
        });
      }
      setPhoneOpen(null);
      toast.success(m['common.settings.saved']());
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setSaving(false);
    }
  };
  const add = (signature: Omit<Signature, 'id'>) => {
    const next = [...signatures, { ...signature, id: crypto.randomUUID() }];
    setSignatures(next);
    setOpenId(next.at(-1)!.id);
    return next;
  };
  const addBlank = () => {
    add({
      name: m['pages.settings.signatures.newName']({ number: signatures.length + 1 }),
      html: '',
    });
    setPhoneOpen('signature');
  };
  const change = (id: string, values: Partial<Signature>) =>
    setSignatures((all) => all.map((s) => (s.id === id ? { ...s, ...values } : s)));

  const uses = (id: string, reply: boolean) =>
    mailboxes.filter(
      ({ id: connectionId }) =>
        signatureFor({ signatures, signaturePicks: picks }, { connectionId, reply })?.id === id,
    );
  // The preview is an email from a mailbox that uses the signature, if one does.
  const previewed =
    (open && (uses(open.id, false)[0] ?? uses(open.id, true)[0])) ?? mailboxes[0] ?? null;
  const from = (mailbox: Mailbox | null | undefined) =>
    [mailbox?.name || session?.user.name, mailbox?.email].filter(Boolean).join(', ');
  const under = (mailbox: Mailbox | null) =>
    organizationHtml(organizations.find((o) => o.connectionId === mailbox?.id));

  // One per organization, however many of its mailboxes the person has. Members see it once written.
  const shown = organizations.filter(
    (o, i) =>
      organizations.findIndex((other) => other.organizationId === o.organizationId) === i &&
      (o.canEdit || o.html),
  );
  const organizationText = ({ name, canEdit }: OrganizationSignature) =>
    canEdit
      ? m['pages.settings.signatures.organizationAdmin']({ name })
      : m['pages.settings.signatures.organizationMember']({ name });
  const organizationEditor = (o: OrganizationSignature) => (
    <SignatureEditor
      key={o.organizationId}
      label={m['pages.settings.signatures.organization']({ name: o.name })}
      html={organizationHtml(o) ?? ''}
      onChange={(html) =>
        setEdited(({ [o.organizationId]: before, ...all }) => {
          const was = before ? before.was : o.html;
          return html === (was ?? '') ? all : { ...all, [o.organizationId]: { html, was } };
        })
      }
    />
  );
  const saveButton = (
    <Button
      onClick={() => void save()}
      disabled={saving || !changed || signatures.some((s) => !s.name.trim())}
      className={cn(primaryButton, 'max-md:h-11')}
    >
      {saving
        ? m['common.actions.saving']()
        : isMobile && phoneOpen
          ? m['common.actions.save']()
          : m['common.actions.saveChanges']()}
    </Button>
  );
  const nameAndDelete = open && (
    <div className="flex items-center gap-2">
      <label htmlFor="signature-name" className="text-[13px] font-medium">
        {m['pages.settings.signatures.name']()}
      </label>
      <Input
        id="signature-name"
        value={open.name}
        maxLength={SIGNATURE_NAME_MAX}
        onChange={(event) => change(open.id, { name: event.target.value })}
        className={cn(field, 'h-11 flex-1 md:h-8')}
      />
      <Button
        variant="ghost"
        aria-label={m['pages.settings.signatures.delete']()}
        title={m['pages.settings.signatures.delete']()}
        className={cn(destructiveIconButton, 'max-md:size-11')}
        onClick={() => {
          setSignatures((all) => all.filter((s) => s.id !== open.id));
          setPhoneOpen(null);
        }}
      >
        <Trash2 />
      </Button>
    </div>
  );
  const editor = open && (
    <SignatureEditor
      key={open.id}
      label={m['pages.settings.signatures.body']()}
      html={open.html}
      onChange={(html) => change(open.id, { html })}
      className="flex-1"
    />
  );

  if (isMobile && phoneOpen && (phoneOpen !== 'signature' || open)) {
    const organization = phoneOpen === 'signature' ? null : phoneOpen;
    return (
      <div ref={toTop} className="space-y-4">
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            aria-label={m['common.actions.back']()}
            onClick={() => setPhoneOpen(null)}
            className="-ml-3 size-11 p-0"
          >
            <ArrowLeft className="size-5" />
          </Button>
          <h1 className="min-w-0 flex-1 truncate text-base font-semibold">
            {organization
              ? m['pages.settings.signatures.organization']({ name: organization.name })
              : open!.name}
          </h1>
          {(!organization || organization.canEdit) && saveButton}
        </div>
        {organization ? (
          <>
            <p className="text-muted-foreground text-sm">{organizationText(organization)}</p>
            {organization.canEdit && organizationEditor(organization)}
          </>
        ) : (
          <>
            {nameAndDelete}
            {editor}
          </>
        )}
        <Preview
          from={from(previewed)}
          html={[open?.html, organization ? organizationHtml(organization) : under(previewed)]}
        />
      </div>
    );
  }

  return (
    <SettingsCard
      data-wide
      title={m['pages.settings.signatures.title']()}
      description={
        open
          ? m['pages.settings.signatures.description']()
          : m['pages.settings.signatures.startDescription']()
      }
      footer={(open || changed) && saveButton}
      action={
        isMobile &&
        open && (
          <Button
            variant="ghost"
            aria-label={m['pages.settings.signatures.new']()}
            disabled={signatures.length >= MAX_SIGNATURES}
            onClick={addBlank}
            className="-mr-3 -mt-3 size-11 p-0"
          >
            <Plus className="size-5" />
          </Button>
        )
      }
    >
      {!open ? (
        <Start
          name={session?.user.name ?? ''}
          from={from(previewed)}
          onboarding={settings.onboarding}
          organization={under(previewed)}
          onUse={(html) =>
            void save(add({ name: m['pages.settings.signatures.startSaved'](), html }))
          }
          onBlank={addBlank}
        />
      ) : isMobile ? (
        <SettingsGroup>
          {signatures.map((signature) => (
            <Row
              key={signature.id}
              title={signature.name}
              onClick={() => {
                setOpenId(signature.id);
                setPhoneOpen('signature');
              }}
            />
          ))}
        </SettingsGroup>
      ) : (
        <div className="grid gap-4 md:grid-cols-[200px_minmax(0,1fr)] xl:grid-cols-[220px_minmax(0,1fr)_380px]">
          <div className="bg-canvas dark:bg-surface border-hairline flex min-h-96 flex-col gap-0.5 rounded-xl border p-2">
            {signatures.map((signature) => {
              const count = mailboxes.filter(
                (mailbox) =>
                  uses(signature.id, false).includes(mailbox) ||
                  uses(signature.id, true).includes(mailbox),
              ).length;
              const current = signature.id === open.id;
              return (
                <button
                  key={signature.id}
                  type="button"
                  aria-current={current || undefined}
                  onClick={() => setOpenId(signature.id)}
                  className={cn(
                    'hover:bg-raised rounded-lg px-2.5 py-2 text-left',
                    current && 'bg-raised dark:bg-strong',
                  )}
                >
                  <span className="block truncate text-sm font-medium">{signature.name}</span>
                  <span className="text-muted-foreground block text-xs">
                    {m['pages.settings.signatures.mailboxes']({ count })}
                  </span>
                </button>
              );
            })}
            <Button
              variant="outline"
              disabled={signatures.length >= MAX_SIGNATURES}
              onClick={addBlank}
              className={cn(primaryButton, 'mt-auto w-full gap-1.5')}
            >
              <Plus className="size-3.5" />
              {m['pages.settings.signatures.new']()}
            </Button>
          </div>
          <div className="flex min-w-0 flex-col gap-2.5">
            {nameAndDelete}
            {editor}
          </div>
          <div className="grid md:max-xl:col-span-2">
            <Preview from={from(previewed)} html={[open.html, under(previewed)]} />
          </div>
        </div>
      )}
      {open && (
        <MailboxPicks
          mailboxes={mailboxes}
          signatures={signatures}
          picks={picks}
          onChange={setPicks}
        />
      )}
      {shown.map((o) =>
        isMobile ? (
          <SettingsGroup key={o.organizationId}>
            <Row
              title={m['pages.settings.signatures.organization']({ name: o.name })}
              description={m['pages.settings.signatures.organizationRow']()}
              onClick={() => setPhoneOpen(o)}
            />
          </SettingsGroup>
        ) : (
          <section
            key={o.organizationId}
            className="grid gap-x-8 gap-y-3 lg:grid-cols-[280px_minmax(0,1fr)]"
          >
            <div className="space-y-1">
              <h2 className="text-[15px] font-semibold">
                {m['pages.settings.signatures.organization']({ name: o.name })}
              </h2>
              <p className="text-muted-foreground text-[13px]">{organizationText(o)}</p>
            </div>
            {o.canEdit ? (
              organizationEditor(o)
            ) : (
              <SettingsGroup className="px-4 pb-3.5">
                <SignatureView html={[o.html]} />
              </SettingsGroup>
            )}
          </section>
        ),
      )}
    </SettingsCard>
  );
}

function Row({
  title,
  description,
  onClick,
}: {
  title: string;
  description?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex min-h-12 w-full items-center gap-2 px-4 py-2 text-left"
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm">{title}</span>
        {description && (
          <span className="text-muted-foreground block truncate text-[13px]">{description}</span>
        )}
      </span>
      <ChevronRight className="text-muted-foreground size-4 shrink-0" />
    </button>
  );
}
