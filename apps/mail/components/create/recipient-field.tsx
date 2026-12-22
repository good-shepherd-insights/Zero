import { useCallback, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ContactAvatar } from '@/components/contacts/contact-avatar';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Popover, PopoverContent } from '@/components/ui/popover';
import { isValidEmail, onConfirm } from '@/lib/recipients';
import { Popover as PopoverPrimitive } from 'radix-ui';
import { useTRPC } from '@/providers/query-provider';
import { useDebounce } from '@/hooks/use-debounce';
import { m } from '@/paraglide/messages';
import { X } from '../icons/icons';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';

/** How many people show while nobody is typing here. */
const COLLAPSED = 3;

/** To, Cc or Bcc: the people in it, and suggestions from the contacts of the mailbox in From. */
export function RecipientField({
  label,
  emails,
  onChange,
  connectionId,
  labelFor,
  onNamed,
  inputRef,
  children,
}: {
  label: string;
  emails: string[];
  onChange: (emails: string[]) => void;
  /** The mailbox it goes out from; suggestions never come from another one. */
  connectionId?: string;
  labelFor: (email: string) => string;
  /** Someone picked by name, so their chip can show it. */
  onNamed: (email: string, name: string) => void;
  inputRef?: RefObject<HTMLInputElement | null>;
  /** Shown at the end of the row. */
  children?: ReactNode;
}) {
  const trpc = useTRPC();
  const listId = useId();
  const own = useRef<HTMLInputElement>(null);
  const input = inputRef ?? own;
  const [focused, setFocused] = useState(false);
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [closed, setClosed] = useState(false);
  const search = useDebounce(
    useCallback((value: string) => setQuery(value), []),
    150,
  );

  const typed = text.trim();
  const { data, isPlaceholderData, isFetching } = useQuery(
    trpc.contacts.suggest.queryOptions(
      { connectionId: connectionId ?? '', query },
      { enabled: !!connectionId && !!query && focused, placeholderData: keepPreviousData },
    ),
  );
  const has = (email: string) => emails.some((each) => each.toLowerCase() === email.toLowerCase());
  const people =
    typed && focused && !closed ? (data?.people ?? []).filter((p) => !has(p.email)) : [];
  // Until the answer is for what is typed now, Enter must not pick someone from the last one.
  const waiting =
    !!connectionId && (query !== typed || (isFetching && (!data || isPlaceholderData)));

  const type = (value: string) => {
    setText(value);
    setActive(0);
    setClosed(false);
    search(value.trim());
  };
  const pick = ({ email, name }: { email: string; name: string }) => {
    if (name) onNamed(email, name);
    onChange([...emails, email]);
    type('');
  };
  /** Takes what is typed as an address, or says why not. */
  const commit = () => {
    if (!typed) return;
    if (!isValidEmail(typed)) return void toast.error(m['common.composer.invalidAddress']());
    if (has(typed)) return void toast.error(m['common.composer.duplicateAddress']());
    onChange([...emails, typed]);
    type('');
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    const { key } = event;
    if (event.nativeEvent.isComposing) return;
    if (people.length && (key === 'ArrowDown' || key === 'ArrowUp')) {
      event.preventDefault();
      const step = key === 'ArrowDown' ? 1 : -1;
      return setActive((active + step + people.length) % people.length);
    }
    if (people.length && key === 'Escape') {
      event.preventDefault();
      return setClosed(true);
    }
    if (typed && (key === 'Enter' || key === 'Tab')) {
      const person = people[active];
      const does = onConfirm({ typed, waiting, suggested: !!person, chosen: active > 0 });
      // Tab goes on to the next field, which says what is wrong with this one.
      if (key === 'Tab' && does === 'refuse') return;
      event.preventDefault();
      if (does === 'pick') return pick(person!);
      return does === 'wait' ? undefined : commit();
    }
    // A space is part of a name being looked for.
    if (key === ' ' && isValidEmail(typed)) {
      event.preventDefault();
      return commit();
    }
    if (key === 'Backspace' && !text && emails.length) onChange(emails.slice(0, -1));
  };

  const onPaste = (event: React.ClipboardEvent) => {
    const parts = event.clipboardData
      .getData('text')
      .split(/[,;\s]+/)
      .filter(Boolean);
    const valid = [...new Set(parts.filter(isValidEmail))].filter((email) => !has(email));
    // Something else, such as a name to look for, is pasted as text.
    if (!parts.some(isValidEmail)) return;
    event.preventDefault();
    if (valid.length) {
      onChange([...emails, ...valid]);
      toast.success(
        valid.length === 1
          ? m['common.composer.addressAdded']()
          : m['common.composer.addressesAdded']({ count: valid.length }),
      );
    }
    const invalid = parts.filter((part) => !isValidEmail(part));
    if (invalid.length)
      toast.error(m['common.composer.invalidAddresses']({ addresses: invalid.join(', ') }));
  };

  const shown = focused ? emails : emails.slice(0, COLLAPSED);
  return (
    <Popover open={people.length > 0}>
      <PopoverPrimitive.Anchor asChild>
        <div className="flex justify-between gap-2 px-3">
          <div
            className="flex min-w-0 flex-1 cursor-text items-center gap-2"
            onClick={() => input.current?.focus()}
          >
            <p className="text-muted-foreground text-sm font-medium">{label}:</p>
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
              {shown.map((email) => (
                <div
                  key={email}
                  title={email}
                  className="flex min-w-0 items-center gap-1 rounded-2xl border px-1 py-0.5 pr-2"
                >
                  <span className="text-foreground flex min-w-0 gap-1 py-0.5 text-sm">
                    <ContactAvatar
                      name={labelFor(email)}
                      email={email}
                      className="size-5 [&>*]:text-[10px]"
                    />
                    <span className="min-w-0 [overflow-wrap:anywhere]">{labelFor(email)}</span>
                  </span>
                  <button
                    type="button"
                    aria-label={m['common.composer.removeRecipient']({ name: labelFor(email) })}
                    className="text-muted-foreground hover:text-foreground"
                    onClick={() => onChange(emails.filter((each) => each !== email))}
                  >
                    <X className="fill-foreground dark:fill-muted-foreground mt-0.5 h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
              {shown.length < emails.length && (
                <span className="text-muted-foreground text-sm">
                  {m['common.composer.moreRecipients']({ count: emails.length - shown.length })}
                </span>
              )}
              <input
                ref={input}
                role="combobox"
                aria-label={label}
                aria-autocomplete="list"
                aria-expanded={people.length > 0}
                aria-controls={people.length ? listId : undefined}
                aria-activedescendant={people.length ? `${listId}-${active}` : undefined}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                className={cn(
                  'text-foreground placeholder:text-muted-foreground h-6 bg-transparent text-sm font-normal leading-normal focus:outline-none',
                  focused || text || !emails.length ? 'min-w-32 flex-1' : 'w-px',
                )}
                placeholder={emails.length ? undefined : m['common.composer.enterEmail']()}
                value={text}
                onChange={(event) => type(event.target.value)}
                onPaste={onPaste}
                onKeyDown={onKeyDown}
                onFocus={() => setFocused(true)}
                onBlur={() => {
                  setFocused(false);
                  commit();
                }}
              />
            </div>
          </div>
          {children}
        </div>
      </PopoverPrimitive.Anchor>
      {/* Gone at once: fading out, it would show an empty box. */}
      {people.length > 0 && (
        <PopoverContent
          align="start"
          className="z-99999 max-h-[50dvh] w-[min(var(--radix-popover-trigger-width),420px)] overflow-y-auto rounded-xl p-1.5"
          // The caret stays in the field, and a press here keeps it there.
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onMouseDown={(event) => event.preventDefault()}
          // The compose dialog blocks scrolling outside itself, and this list is outside it.
          onWheel={(event) => event.stopPropagation()}
          onTouchMove={(event) => event.stopPropagation()}
        >
          <ul id={listId} role="listbox" aria-label={m['common.composer.suggestions']()}>
            {people.map((person, index) => (
              <li
                key={person.email}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={index === active}
                className={cn(
                  'flex cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2',
                  index === active && 'bg-raised',
                )}
                onMouseMove={() => setActive(index)}
                onClick={() => pick(person)}
              >
                <ContactAvatar name={person.name} email={person.email} />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium [overflow-wrap:anywhere]">
                    {person.name || person.email}
                  </span>
                  {person.name && (
                    <span className="text-muted-foreground block text-[13px] [overflow-wrap:anywhere]">
                      {person.email}
                    </span>
                  )}
                </span>
                {person.inBusiness && (
                  <span className="text-muted-foreground shrink-0 text-[13px]">
                    {m['contacts.business']()}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </PopoverContent>
      )}
    </Popover>
  );
}
