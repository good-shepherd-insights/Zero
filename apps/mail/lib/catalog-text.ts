import { m } from '@/paraglide/messages';

/** The message at a key built at run time, or undefined where en.json has none. */
export const message = (key: string) =>
  (m as unknown as Record<string, (() => string) | undefined>)[key]?.();

/** A plan's name: the server sends plan ids, and each has its plans.<id> message. */
export const planName = (id: string) => message(`plans.${id}`) ?? id;

/** A mail type's card words (lib/mail-types on the server), by its id. notFor is optional. */
export const mailTypeText = (id: string) => {
  const part = (name: string) => message(`pages.settings.connections.mailType.types.${id}.${name}`);
  return {
    label: part('label') ?? id,
    blurb: part('blurb') ?? '',
    delivery: part('delivery') ?? '',
    sendsFrom: part('sendsFrom') ?? '',
    notFor: part('notFor'),
  };
};
