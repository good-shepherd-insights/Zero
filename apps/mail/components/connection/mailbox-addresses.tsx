import {
  SettingsGroup,
  destructiveButton,
  field,
  iconButton,
  primaryButton,
  rowDescription,
  rowTitle,
  subtleButton,
} from '@/components/settings/settings-ui';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { ChevronDown, ChevronRight, Pencil, Plus, Trash2 } from 'lucide-react';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { nameMaxLength } from '@zero/server/mailbox-profile';
import { errorText, isRefusal } from '@/lib/error-text';
import type { inferRouterOutputs } from '@trpc/server';
import { useTRPC } from '@/providers/query-provider';
import type { AppRouter } from '@zero/server/trpc';
import { Switch } from '@/components/ui/switch';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { m } from '@/paraglide/messages';
import { cn } from '@/lib/utils';
import { useState } from 'react';
import { toast } from 'sonner';

type Addresses = inferRouterOutputs<AppRouter>['addresses']['list'];
type Address = Addresses['main'] & { isMain: boolean };

/** Long addresses and names wrap, so they can always be read in full. */
const wraps = 'min-w-0 [overflow-wrap:anywhere]';
const columns = 'md:grid md:grid-cols-[1.4fr_1.2fr_auto_4rem] md:items-center md:gap-3';

/** The addresses of a mailbox the business holds: which there are, and the one new mail is from. */
export function MailboxAddresses({
  connectionId,
  addresses: { main, extras, limit, domains, business, canManage },
  chosen,
  onChoose,
}: {
  connectionId: string;
  addresses: Addresses;
  /** The address picked for new mail, saved with the page. */
  chosen: string;
  onChoose: (address: string) => void;
}) {
  const [open, setOpen] = useState<
    { kind: 'add' } | { kind: 'edit' | 'delete'; address: Address } | null
  >(null);
  const used = extras.length + 1;
  const close = () => setOpen(null);
  const full = used >= limit;
  const saved = extras.find((each) => each.isDefault)?.email ?? main.email;
  const rows = [{ ...main, isMain: true }, ...extras.map((e) => ({ ...e, isMain: false }))];
  const addButton = (className: string) => (
    <Button
      variant="ghost"
      className={cn(subtleButton, 'gap-1.5', className)}
      disabled={full}
      onClick={() => setOpen({ kind: 'add' })}
    >
      <Plus className="size-3.5" />
      {m['mailboxPage.addAddress']()}
    </Button>
  );

  return (
    <section className="space-y-3" aria-labelledby="mailbox-addresses">
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-0.5">
          <h2 id="mailbox-addresses" className="text-sm font-medium">
            {m['mailboxPage.addresses']()}
          </h2>
          {domains.length > 0 && (
            <p className={cn(rowDescription, 'hidden md:block')}>
              {m['mailboxPage.addressesHint']()}
            </p>
          )}
        </div>
        {canManage && domains.length > 0 && (
          <div className="flex shrink-0 items-center gap-3">
            <span className={rowDescription}>{m['mailboxPage.used']({ used, limit })}</span>
            {addButton('hidden md:inline-flex')}
          </div>
        )}
      </div>
      <RadioGroup value={chosen} onValueChange={onChoose} className="block">
        <SettingsGroup>
          <div className={cn(columns, rowDescription, 'hidden px-4 py-2.5')}>
            <span>{m['mailboxPage.address']()}</span>
            <span>{m['mailboxPage.nameSeen']()}</span>
            <span className="w-32">{m['mailboxPage.useForNew']()}</span>
          </div>
          {rows.map((row) => (
            <div key={row.email}>
              <div className={cn(columns, 'hidden px-4 py-3')}>
                <div className="min-w-0">
                  <p className={cn(wraps, 'text-sm')}>{row.email}</p>
                  {row.isMain && <p className={rowDescription}>{m['mailboxPage.main']()}</p>}
                </div>
                <span className={cn(wraps, 'text-sm')}>{row.name || main.name}</span>
                <span className="flex w-32 items-center gap-2">
                  <RadioGroupItem
                    value={row.email}
                    disabled={rows.length === 1}
                    aria-label={m['mailboxPage.useAddress']({ email: row.email })}
                  />
                  {row.email === chosen && (
                    <span className={rowDescription}>{m['mailboxPage.default']()}</span>
                  )}
                </span>
                {canManage && !row.isMain && (
                  <div className="flex justify-end gap-0.5">
                    <Button
                      variant="ghost"
                      className={iconButton}
                      aria-label={m['mailboxPage.editAddress']({ email: row.email })}
                      onClick={() => setOpen({ kind: 'edit', address: row })}
                    >
                      <Pencil />
                    </Button>
                    <Button
                      variant="ghost"
                      className={iconButton}
                      aria-label={m['mailboxPage.deleteNamed']({ email: row.email })}
                      onClick={() => setOpen({ kind: 'delete', address: row })}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                )}
              </div>
              <button
                type="button"
                className="flex w-full items-center gap-3 px-4 py-3 text-left md:hidden"
                disabled={rows.length === 1}
                onClick={() => setOpen({ kind: 'edit', address: row })}
              >
                <span className="min-w-0 flex-1">
                  <span className={cn(rowTitle, wraps, 'block')}>{row.email}</span>
                  <span className={cn(rowDescription, wraps, 'block')}>
                    {[row.name || main.name, row.email === chosen && m['mailboxPage.default']()]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </span>
                {rows.length > 1 && (
                  <ChevronRight className="text-muted-foreground size-4 shrink-0" />
                )}
              </button>
            </div>
          ))}
        </SettingsGroup>
      </RadioGroup>
      {canManage && domains.length > 0 && addButton('w-full md:hidden')}
      {!domains.length ? (
        <p className={rowDescription}>{m['errors.oneAddressOnly']()}</p>
      ) : !canManage ? (
        <p className={rowDescription}>{m['mailboxPage.askAdmin']({ business })}</p>
      ) : (
        full && <p className="text-[13px]">{m['errors.addressLimit']()}</p>
      )}
      {domains.length > 0 && (
        <p className={cn(rowDescription, 'md:hidden')}>{m['mailboxPage.addressesHint']()}</p>
      )}
      <Dialog open={!!open} onOpenChange={(isOpen) => !isOpen && close()}>
        <DialogContent showOverlay className="w-[calc(100vw-32px)] rounded-2xl sm:max-w-[440px]">
          {open?.kind === 'add' && (
            <AddAddress connectionId={connectionId} domains={domains} onDone={close} />
          )}
          {open?.kind === 'edit' && (
            <EditAddress
              connectionId={connectionId}
              address={open.address}
              canManage={canManage && !open.address.isMain}
              isDefault={open.address.email === saved}
              onChoose={() => onChoose(open.address.email)}
              onDelete={() => setOpen({ kind: 'delete', address: open.address })}
              onDone={close}
            />
          )}
          {open?.kind === 'delete' && (
            <DeleteAddress
              connectionId={connectionId}
              address={open.address}
              onDone={() => {
                if (open.address.email === chosen) onChoose(main.email);
                close();
              }}
            />
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}

/** Each change answers with the addresses as they are now. */
const useSaved = (connectionId: string) => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  return (addresses: Addresses) => {
    queryClient.setQueryData(trpc.addresses.list.queryKey({ connectionId }), addresses);
    void queryClient.invalidateQueries({ queryKey: trpc.mail.getEmailAliases.queryKey() });
  };
};

const NameField = ({ value, onChange }: { value: string; onChange: (name: string) => void }) => (
  <div className="space-y-1.5">
    <Label htmlFor="address-name" className="text-[13px]">
      {m['mailboxPage.nameSeen']()}
    </Label>
    <Input
      id="address-name"
      className={field}
      value={value}
      maxLength={nameMaxLength}
      onChange={(event) => onChange(event.target.value)}
    />
  </div>
);

const Cancel = () => (
  <DialogClose asChild>
    <Button type="button" variant="ghost" className={subtleButton}>
      {m['mailboxPage.cancel']()}
    </Button>
  </DialogClose>
);

function AddAddress({
  connectionId,
  domains,
  onDone,
}: {
  connectionId: string;
  domains: string[];
  onDone: () => void;
}) {
  const trpc = useTRPC();
  const saved = useSaved(connectionId);
  const add = useMutation(trpc.addresses.add.mutationOptions());
  const [localPart, setLocalPart] = useState('');
  const [domain, setDomain] = useState(domains[0] ?? '');
  const [name, setName] = useState('');
  const refused = isRefusal(add.error);
  const change = (set: (value: string) => void) => (value: string) => {
    set(value);
    add.reset();
  };
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        add.mutate(
          { connectionId, localPart, domain, name },
          {
            onSuccess: (addresses) => {
              saved(addresses);
              toast.success(m['mailboxPage.added']({ email: `${localPart}@${domain}` }));
              onDone();
            },
          },
        );
      }}
    >
      <DialogHeader className="text-left">
        <DialogTitle className="text-[15px]">{m['mailboxPage.addTitle']()}</DialogTitle>
        <DialogDescription className="sr-only">
          {m['mailboxPage.addressesHint']()}
        </DialogDescription>
      </DialogHeader>
      <div className="space-y-1.5">
        <Label htmlFor="address-local-part" className="text-[13px]">
          {m['mailboxPage.address']()}
        </Label>
        <div className="flex items-center gap-2">
          <Input
            id="address-local-part"
            required
            autoFocus
            autoCapitalize="none"
            autoComplete="off"
            className={cn(field, 'min-w-0 flex-1', refused && 'border-destructive')}
            aria-invalid={refused}
            aria-describedby={add.isError ? 'address-error' : undefined}
            value={localPart}
            onChange={(event) => change(setLocalPart)(event.target.value.trim().toLowerCase())}
          />
          <span className="text-muted-foreground text-sm">@</span>
          <Select value={domain} onValueChange={change(setDomain)}>
            <SelectTrigger
              className={cn(
                field,
                'h-auto min-h-8 min-w-0 flex-1 whitespace-normal text-left [&>span]:line-clamp-none [&>span]:[overflow-wrap:anywhere]',
              )}
              aria-label={m['mailboxPage.domain']()}
            >
              <SelectValue />
              <ChevronDown className="size-3.5 shrink-0" />
            </SelectTrigger>
            <SelectContent className="z-[101]">
              {domains.map((each) => (
                <SelectItem key={each} value={each}>
                  {each}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {add.isError && (
          <p id="address-error" role="alert" className="text-destructive text-[13px]">
            {errorText(add.error, refused ? m['errors.invalidEmailAddress']() : undefined)}
          </p>
        )}
      </div>
      <NameField value={name} onChange={setName} />
      <div className="flex justify-end gap-2 pt-1">
        <Cancel />
        <Button
          type="submit"
          className={primaryButton}
          disabled={!localPart || add.isPending || refused}
        >
          {m['mailboxPage.addAddress']()}
        </Button>
      </div>
    </form>
  );
}

function EditAddress({
  connectionId,
  address,
  canManage,
  isDefault,
  onChoose,
  onDelete,
  onDone,
}: {
  connectionId: string;
  address: Address;
  canManage: boolean;
  isDefault: boolean;
  /** It is the one for new mail now. */
  onChoose: () => void;
  onDelete: () => void;
  onDone: () => void;
}) {
  const trpc = useTRPC();
  const saved = useSaved(connectionId);
  const rename = useMutation(trpc.addresses.rename.mutationOptions());
  const setDefault = useMutation(trpc.addresses.setDefault.mutationOptions());
  const [name, setName] = useState(address.name ?? '');
  // On a phone the choice is made here; in the table it is a column.
  const [choose, setChoose] = useState(isDefault);
  const save = async () => {
    const on = { connectionId, address: address.email };
    const renamed = canManage && name !== (address.name ?? '');
    try {
      if (renamed) saved(await rename.mutateAsync({ ...on, name }));
      if (choose && !isDefault) {
        saved(await setDefault.mutateAsync(on));
        onChoose();
      }
      if (renamed || choose !== isDefault) toast.success(m['mailboxPage.saved']());
      onDone();
    } catch (error) {
      toast.error(errorText(error, m['mailboxPage.saveFailed']()));
    }
  };
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <DialogHeader className="text-left">
        <DialogTitle className={cn(wraps, 'text-[15px]')}>{address.email}</DialogTitle>
        <DialogDescription className="text-[13px]">
          {canManage ? m['mailboxPage.nameEmpty']() : address.name}
        </DialogDescription>
      </DialogHeader>
      {canManage && <NameField value={name} onChange={setName} />}
      <label className="flex items-center justify-between gap-3 text-[13px] md:hidden">
        {m['mailboxPage.useForNew']()}
        <Switch checked={choose} disabled={isDefault} onCheckedChange={setChoose} />
      </label>
      <div className="flex justify-end gap-2 pt-1">
        {canManage && (
          <Button
            type="button"
            variant="ghost"
            className={cn(destructiveButton, 'mr-auto md:hidden')}
            onClick={onDelete}
          >
            {m['mailboxPage.deleteAddress']()}
          </Button>
        )}
        <Cancel />
        <Button
          type="submit"
          className={primaryButton}
          disabled={rename.isPending || setDefault.isPending}
        >
          {m['mailboxPage.save']()}
        </Button>
      </div>
    </form>
  );
}

function DeleteAddress({
  connectionId,
  address,
  onDone,
}: {
  connectionId: string;
  address: Address;
  onDone: () => void;
}) {
  const trpc = useTRPC();
  const saved = useSaved(connectionId);
  const remove = useMutation(trpc.addresses.delete.mutationOptions());
  return (
    <>
      <DialogHeader className="text-left">
        <DialogTitle className={cn(wraps, 'text-[15px]')}>
          {m['mailboxPage.deleteTitle']({ email: address.email })}
        </DialogTitle>
        <DialogDescription className="text-foreground text-[13px]">
          {m['mailboxPage.deleteText']()}
        </DialogDescription>
      </DialogHeader>
      <div className="mt-3 flex justify-end gap-2">
        <Cancel />
        <Button
          variant="ghost"
          className={destructiveButton}
          disabled={remove.isPending}
          onClick={() =>
            remove.mutate(
              { connectionId, address: address.email },
              {
                onSuccess: (addresses) => {
                  saved(addresses);
                  onDone();
                },
                onError: (error) => toast.error(errorText(error)),
              },
            )
          }
        >
          {m['mailboxPage.deleteAddress']()}
        </Button>
      </div>
    </>
  );
}
