import { getLocale } from '@/paraglide/runtime';

export type Role = 'member' | 'admin';
export const isRole = (value: string): value is Role => value === 'member' || value === 'admin';
export type Invite = {
  localPart: string;
  name: string;
  sendTo: string;
  role: Role;
  domain?: string;
};

export const day = (date: Date | string) =>
  new Date(date).toLocaleDateString(getLocale().replace('_', '-'), {
    month: 'short',
    day: 'numeric',
  });
