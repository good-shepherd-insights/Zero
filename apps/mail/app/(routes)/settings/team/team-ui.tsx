import { formatDateTime } from '@/lib/timezones';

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
  formatDateTime(date, { month: 'short', day: 'numeric' });
