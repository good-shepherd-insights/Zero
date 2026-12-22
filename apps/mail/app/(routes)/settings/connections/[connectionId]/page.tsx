import {
  field,
  footerClass,
  primaryButton,
  rowDescription,
  subtleButton,
  surface,
} from '@/components/settings/settings-ui';
import { MailboxPhoto, type PhotoChange } from '@/components/connection/mailbox-photo';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MailboxAddresses } from '@/components/connection/mailbox-addresses';
import { nameMaxLength } from '@zero/server/mailbox-profile';
import { LoadFailed } from '@/components/ui/load-failed';
import { useConnections } from '@/hooks/use-connections';
import { ArrowLeft, ChevronLeft } from 'lucide-react';
import { useTRPC } from '@/providers/query-provider';
import { emailProviders } from '@/lib/constants';
import { Button } from '@/components/ui/button';
import { savePhoto } from '@/lib/mailbox-photo';
import { useSession } from '@/lib/auth-client';
import { Link, useParams } from 'react-router';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { errorText } from '@/lib/error-text';
import { m } from '@/paraglide/messages';
import { cn } from '@/lib/utils';
import { useState } from 'react';
import { toast } from 'sonner';

type Mailbox = NonNullable<ReturnType<typeof useConnections>['data']>['connections'][number];

/** One mailbox: the name and photo people see, and its addresses. */
export default function MailboxPage() {
  const { connectionId } = useParams();
  const { data, error, refetch } = useConnections();
  const mailbox = data?.connections.find((each) => each.id === connectionId);

  return (
    <section data-wide className="relative w-full space-y-5">
      {/* On a phone they share a row with Save. */}
      <header className="flex items-start gap-2 max-md:pr-20 md:flex-col">
        <Link
          to="/settings/connections"
          className="text-muted-foreground hover:text-foreground -ml-1 inline-flex items-center gap-1 text-[13px] max-md:h-8"
        >
          <ArrowLeft className="size-5 md:hidden" />
          <ChevronLeft className="hidden size-3.5 md:block" />
          <span className="max-md:sr-only">{m['navigation.settings.connections']()}</span>
        </Link>
        {mailbox && (
          <h1 className="min-w-0 text-lg font-semibold [overflow-wrap:anywhere] max-md:py-0.5">
            {mailbox.email}
          </h1>
        )}
      </header>
      {mailbox ? (
        mailbox.capabilities?.keepsProfile === false ? (
          <Profile key={mailbox.id} mailbox={mailbox} />
        ) : (
          <KeptElsewhere mailbox={mailbox} />
        )
      ) : (
        (data && <p className={rowDescription}>{m['errors.mailboxNotFound']()}</p>) ||
        (error && <LoadFailed error={error} onRetry={refetch} />)
      )}
    </section>
  );
}

/** The provider keeps the name and addresses; its own page changes them. */
function KeptElsewhere({ mailbox }: { mailbox: Mailbox }) {
  const provider =
    emailProviders.find((each) => each.providerId === mailbox.providerId)?.name ??
    mailbox.providerId;
  const url = mailbox.capabilities?.profileUrl;
  return (
    <div className={cn(surface, 'space-y-3 p-4')}>
      <p className={rowDescription}>{m['mailboxPage.keptElsewhere']({ provider })}</p>
      {url && (
        <Button asChild variant="ghost" className={subtleButton}>
          <a href={url} target="_blank" rel="noreferrer">
            {m['mailboxPage.openSettings']({ provider })}
          </a>
        </Button>
      )}
    </div>
  );
}

function Profile({ mailbox }: { mailbox: Mailbox }) {
  const { id: connectionId, email } = mailbox;
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { mutateAsync: setName } = useMutation(trpc.connections.setName.mutationOptions());
  const { mutateAsync: setDefault } = useMutation(trpc.addresses.setDefault.mutationOptions());
  const {
    data: addresses,
    error: addressesError,
    refetch: loadAddresses,
  } = useQuery(
    trpc.addresses.list.queryOptions(
      { connectionId },
      { enabled: !!mailbox.capabilities?.heldByBusiness },
    ),
  );
  const { data: session } = useSession();
  // Without a name of its own it sends under its holder's.
  const was = mailbox.name || session?.user.name || '';
  const [typed, setTyped] = useState<string>();
  const name = typed ?? was;
  const [photo, setPhoto] = useState<PhotoChange>();
  const [picked, setPicked] = useState<string>();
  const [saving, setSaving] = useState(false);

  const current = addresses?.extras.find((each) => each.isDefault)?.email ?? addresses?.main.email;
  const chosen = picked ?? current ?? email;
  const renamed = name.trim() !== was;
  const repicked = !!current && chosen !== current;
  const empty = !name.trim();
  const canSave = !saving && !empty && (renamed || repicked || photo !== undefined);

  const save = async () => {
    setSaving(true);
    try {
      if (renamed) setTyped((await setName({ connectionId, name })).name);
      if (repicked) {
        const now = await setDefault({ connectionId, address: chosen });
        queryClient.setQueryData(trpc.addresses.list.queryKey({ connectionId }), now);
        setPicked(undefined);
      }
      if (photo !== undefined) {
        await savePhoto(connectionId, photo);
        setPhoto(undefined);
      }
      toast.success(m['mailboxPage.saved']());
    } catch (error) {
      toast.error(errorText(error, m['mailboxPage.saveFailed']()));
    } finally {
      setSaving(false);
      // Also after a failure: what came before it was saved.
      for (const queryKey of [
        trpc.connections.list.queryKey(),
        trpc.connections.getDefault.queryKey(),
        trpc.addresses.list.queryKey({ connectionId }),
        trpc.mail.getEmailAliases.queryKey(),
      ])
        void queryClient.invalidateQueries({ queryKey });
    }
  };

  // One on a phone's title row, one under everything else.
  const saveButton = (className: string, label: string) => (
    <Button
      type="submit"
      form="mailbox"
      className={cn(primaryButton, className)}
      disabled={!canSave}
    >
      {label}
    </Button>
  );

  return (
    <div className="space-y-6">
      {saveButton('absolute right-0 top-0 !mt-0 md:hidden', m['mailboxPage.save']())}
      {/* The addresses stay outside it: their dialogs are forms of their own. */}
      <form
        id="mailbox"
        className="space-y-3"
        aria-labelledby="mailbox-profile"
        onSubmit={(event) => {
          event.preventDefault();
          if (canSave) void save();
        }}
      >
        <h2 id="mailbox-profile" className="hidden text-sm font-medium md:block">
          {m['mailboxPage.nameAndPhoto']()}
        </h2>
        <div className="grid gap-4 md:grid-cols-[3fr_2fr]">
          <div
            className={cn(
              surface,
              'flex flex-col-reverse gap-4 max-md:border-0 max-md:bg-transparent md:flex-col md:p-4',
            )}
          >
            <div className="space-y-1.5">
              <Label htmlFor="mailbox-name" className="text-[13px]">
                {m['mailboxPage.nameSeen']()}
              </Label>
              <Input
                id="mailbox-name"
                className={cn(field, empty && 'border-destructive')}
                value={name}
                maxLength={nameMaxLength}
                aria-invalid={empty}
                aria-describedby="mailbox-name-hint"
                onChange={(event) => setTyped(event.target.value)}
              />
              <p id="mailbox-name-hint" className={cn(rowDescription, empty && 'text-destructive')}>
                {empty ? m['mailboxPage.nameNeeded']() : m['mailboxPage.nameHint']()}
              </p>
            </div>
            <MailboxPhoto
              name={name || email}
              picture={mailbox.picture}
              change={photo}
              onChange={setPhoto}
            />
          </div>
          <Preview name={name.trim()} email={email} />
        </div>
      </form>
      {!addresses && addressesError && (
        <LoadFailed
          error={addressesError}
          text={m['mailboxPage.addressesFailed']()}
          onRetry={loadAddresses}
        />
      )}
      {addresses && (
        <MailboxAddresses
          connectionId={connectionId}
          addresses={addresses}
          chosen={chosen}
          onChoose={setPicked}
        />
      )}
      <div className={cn(footerClass, 'hidden md:flex')}>
        {saveButton('', m['mailboxPage.saveChanges']())}
      </div>
    </div>
  );
}

const Preview = ({ name, email }: { name: string; email: string }) => (
  <div className="hidden flex-col gap-2 md:flex">
    <h3 className="text-[13px] font-medium">{m['mailboxPage.preview']()}</h3>
    <div className="border-hairline bg-surface flex-1 space-y-3 rounded-xl border p-4 text-[13px]">
      <div className="space-y-1">
        <div className="flex justify-between gap-2">
          <span className="min-w-0 text-sm font-semibold [overflow-wrap:anywhere]">
            {name || email}
          </span>
          <span className="text-muted-foreground shrink-0">{m['mailboxPage.previewTime']()}</span>
        </div>
        <p className="font-medium">{m['mailboxPage.previewSubject']()}</p>
        <p className="text-muted-foreground truncate">{m['mailboxPage.previewText']()}</p>
      </div>
      <div className="border-hairline space-y-1 border-t pt-3">
        <p className="text-muted-foreground">{m['mailboxPage.previewOpened']()}</p>
        <p className="[overflow-wrap:anywhere]">{name ? `${name} <${email}>` : email}</p>
      </div>
    </div>
  </div>
);
