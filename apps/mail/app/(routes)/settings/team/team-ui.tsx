export type Role = 'member' | 'admin';
export type Invite = {
  localPart: string;
  name: string;
  sendTo: string;
  role: Role;
  domain?: string;
};

export const day = (date: Date | string) =>
  new Date(date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
