import type { UserSettings } from '@zero/server/schemas';

type Signature = NonNullable<UserSettings['signature']>;

/** The signature's lines from what the user confirmed; empty parts drop out. */
export const signatureLines = (parts: {
  name: string;
  title?: string;
  business?: string;
  phone?: string;
  website?: string;
  address?: string;
}) =>
  [
    [parts.name, parts.title].filter(Boolean).join(', '),
    parts.business,
    [parts.phone, parts.website].filter(Boolean).join(' · '),
    parts.address,
  ].filter((line): line is string => !!line?.trim());

const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The signature as mail HTML, put under what the user writes; nothing when there is none. */
export const signatureHtml = (signature: Signature | undefined) =>
  signature?.lines.length
    ? `<p style="font-size: 13px; line-height: 1.5;">${signature.lines.map(escape).join('<br>')}${
        signature.logo
          ? `<br><img src="${escape(signature.logo)}" alt="" style="max-height: 48px; margin-top: 8px;">`
          : ''
      }</p>`
    : '';
