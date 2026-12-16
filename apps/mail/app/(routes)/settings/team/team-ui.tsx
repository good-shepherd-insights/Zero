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

export const Avatar = ({ name, pending }: { name: string; pending?: boolean }) => (
  <div
    aria-hidden="true"
    className={cn(
      'flex size-8 shrink-0 items-center justify-center rounded-lg text-xs',
      pending
        ? 'border border-dashed border-[#D4D4D4] text-[#8C8C8C] dark:border-[#3A3A3A] dark:text-[#6F6F6F]'
        : 'bg-[#F0F0F0] dark:bg-[#2A2A2A]',
    )}
  >
    {initials(name)}
  </div>
);

export const Tag = ({ children }: { children: React.ReactNode }) => (
  <span className="rounded-md bg-[#F0F0F0] px-1.5 py-0.5 text-[11px] font-medium text-[#6B6B6B] dark:bg-[#262626] dark:text-[#A3A3A3]">
    {children}
  </span>
);
