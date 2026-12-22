import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

export const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((part) => part[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

/** A person's initials; dashed while they have yet to join. */
export const Initials = ({ name, pending }: { name: string; pending?: boolean }) => (
  <Avatar aria-hidden="true" className="size-8 rounded-lg">
    <AvatarFallback
      className={cn(
        'rounded-lg text-xs',
        pending && 'text-muted-foreground border border-dashed bg-transparent',
      )}
    >
      {initials(name)}
    </AvatarFallback>
  </Avatar>
);

/** A small label beside a name, such as Owner or You. */
export const RoleTag = ({ children }: { children: React.ReactNode }) => (
  <Badge
    variant="secondary"
    className="text-muted-foreground hover:bg-secondary rounded-md px-1.5 py-0.5 text-[11px] font-medium"
  >
    {children}
  </Badge>
);
