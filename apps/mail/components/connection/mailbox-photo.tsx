import { ghostButton, rowDescription, subtleButton } from '@/components/settings/settings-ui';
import { photoAccept, photoLimitMb, squarePhoto, tooLargeMb } from '@/lib/mailbox-photo';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { initials } from '@/components/settings/people';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { m } from '@/paraglide/messages';
import { cn } from '@/lib/utils';

/** The photo picked for a mailbox: a new one, none, or `undefined` while it is left as it is. */
export type PhotoChange = Blob | null | undefined;

export function MailboxPhoto({
  name,
  picture,
  change,
  onChange,
}: {
  name: string;
  picture: string | null;
  change: PhotoChange;
  onChange: (change: PhotoChange) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<string>();
  useEffect(() => {
    if (!change) return setPreview(undefined);
    const url = URL.createObjectURL(change);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [change]);
  const shown = change === undefined ? picture : change && preview;

  const pick = async (file: File) => {
    const size = tooLargeMb(file);
    const refused = m['errors.photoRefused']({ max: photoLimitMb });
    if (size) return setError(m['mailboxPage.photoTooLarge']({ size, max: photoLimitMb }));
    try {
      onChange(await squarePhoto(file));
      setError('');
    } catch {
      setError(refused);
    }
  };

  return (
    <div className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-3 md:gap-y-1.5">
      <Avatar className="size-16 rounded-full md:row-span-2 md:self-start">
        <AvatarImage src={shown || undefined} alt="" className="rounded-full object-cover" />
        <AvatarFallback className="bg-muted rounded-full text-lg font-semibold">
          {initials(name)}
        </AvatarFallback>
      </Avatar>
      <div className="flex gap-1">
        <input
          ref={input}
          type="file"
          accept={photoAccept}
          className="sr-only"
          tabIndex={-1}
          aria-label={m['mailboxPage.changePhoto']()}
          onChange={(event) => {
            const [file] = event.target.files ?? [];
            event.target.value = '';
            if (file) void pick(file);
          }}
        />
        <Button
          type="button"
          variant="ghost"
          className={subtleButton}
          onClick={() => input.current?.click()}
        >
          {shown ? m['mailboxPage.changePhoto']() : m['mailboxPage.addPhoto']()}
        </Button>
        {shown && (
          <Button
            type="button"
            variant="ghost"
            className={ghostButton}
            onClick={() => {
              setError('');
              onChange(picture ? null : undefined);
            }}
          >
            {m['mailboxPage.removePhoto']()}
          </Button>
        )}
      </div>
      {error ? (
        <p
          role="alert"
          className="text-destructive col-span-2 text-[13px] leading-snug md:col-span-1"
        >
          {error}
        </p>
      ) : (
        <p className={cn(rowDescription, 'col-span-2 md:col-span-1')}>
          {m['mailboxPage.photoHint']()}
        </p>
      )}
    </div>
  );
}
