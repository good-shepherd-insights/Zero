import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { initials } from '@/components/settings/people';
import { cn } from '@/lib/utils';

/** Someone's initials, from their name or else their address. */
export const ContactAvatar = ({
  name,
  email,
  className,
}: {
  name: string;
  email: string;
  className?: string;
}) => (
  <Avatar aria-hidden="true" className={cn('size-8 rounded-full', className)}>
    <AvatarFallback className="rounded-full text-xs font-semibold">
      {initials(name || email)}
    </AvatarFallback>
  </Avatar>
);
