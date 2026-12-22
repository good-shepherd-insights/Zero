import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Drawer, DrawerContent, DrawerTitle, DrawerTrigger } from '@/components/ui/drawer';
import { Check, Pencil, SignatureIcon } from 'lucide-react';
import type { Signature } from '@zero/server/schemas';
import { useIsMobile } from '@/hooks/use-mobile';
import { Button } from '@/components/ui/button';
import { m } from '@/paraglide/messages';
import { cn } from '@/lib/utils';
import { useState } from 'react';

/** Changes the signature of the email being written: a menu, or a sheet on a phone. */
export function SignatureMenu({
  signatures,
  current,
  organization,
  onPick,
  onEdit,
}: {
  signatures: Signature[];
  /** The id of the one this email has; undefined for none. */
  current: string | undefined;
  /** The organization whose signature follows, when it has one. */
  organization?: string;
  onPick: (id: string | null) => void;
  onEdit: () => void;
}) {
  const isMobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const label = m['pages.settings.signatures.forEmail']();
  const trigger = (
    <Button type="button" variant="secondary" size="xs" aria-label={label} title={label}>
      <SignatureIcon className="h-4 w-4" />
    </Button>
  );
  const options = [
    ...signatures.map(({ id, name }) => ({ id: id as string | null, name })),
    { id: null, name: m['pages.settings.signatures.none']() },
  ];
  const note = organization && (
    <p className="text-muted-foreground px-2 py-1.5 text-[13px] leading-snug">
      {m['pages.settings.signatures.organizationAfter']({ name: organization })}
    </p>
  );
  const row = (icon: React.ReactNode, name: string) => (
    <>
      <span className="flex size-4 shrink-0 items-center [&_svg]:size-4">{icon}</span>
      <span className="truncate">{name}</span>
    </>
  );

  if (isMobile) {
    const item = 'flex h-12 w-full items-center gap-2.5 rounded-lg px-2 text-left text-[15px]';
    return (
      <Drawer open={open} onOpenChange={setOpen} shouldScaleBackground={false}>
        <DrawerTrigger asChild>{trigger}</DrawerTrigger>
        <DrawerContent className="bg-panelLight dark:bg-panelDark z-99999 px-4 pb-8 shadow-2xl">
          <DrawerTitle className="px-2 py-3 text-base">{label}</DrawerTitle>
          {options.map(({ id, name }) => {
            const checked = (id ?? undefined) === current;
            return (
              <button
                key={name + id}
                type="button"
                aria-pressed={checked}
                className={cn(item, checked && 'bg-raised font-medium')}
                onClick={() => {
                  onPick(id);
                  setOpen(false);
                }}
              >
                {row(checked && <Check />, name)}
              </button>
            );
          })}
          <hr className="border-hairline my-1.5" />
          <button type="button" className={item} onClick={onEdit}>
            {row(<Pencil />, m['pages.settings.signatures.edit']())}
          </button>
          {note}
        </DrawerContent>
      </Drawer>
    );
  }

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent className="z-99999 w-64" align="start" sideOffset={6}>
        {options.map(({ id, name }) => {
          const checked = (id ?? undefined) === current;
          return (
            <DropdownMenuItem
              key={name + id}
              role="menuitemradio"
              aria-checked={checked}
              className={cn('gap-2.5', checked && 'font-medium')}
              onSelect={() => onPick(id)}
            >
              {row(checked && <Check />, name)}
            </DropdownMenuItem>
          );
        })}
        <DropdownMenuSeparator />
        <DropdownMenuItem className="gap-2.5" onSelect={onEdit}>
          {row(<Pencil />, m['pages.settings.signatures.edit']())}
        </DropdownMenuItem>
        {note}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
