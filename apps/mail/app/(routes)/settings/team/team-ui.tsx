import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

export type Role = 'member' | 'admin';
export type Invite = {
  localPart: string;
  name: string;
  sendTo: string;
  role: Role;
  domain?: string;
};

const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((part) => part[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

export const day = (date: Date | string) =>
  new Date(date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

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

export const Tag = ({ children }: { children: React.ReactNode }) => (
  <Badge
    variant="secondary"
    className="text-muted-foreground rounded-md px-1.5 py-0.5 text-[11px] font-medium hover:bg-secondary"
  >
    {children}
  </Badge>
);
