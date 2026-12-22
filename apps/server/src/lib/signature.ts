/** Signatures: what is saved, which one an email gets, and its HTML. Shared with the mail app. */
import type { Signature, UserSettings } from './schemas';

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

/** Set on the tags themselves: mail apps ignore stylesheets, and Outlook reads only `height`. */
export const SIGNATURE_LINE = { style: 'margin:0' };
export const SIGNATURE_IMAGE = { height: 48, style: 'height:48px;width:auto' };

const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** A signature from plain lines and a logo. */
export const signatureHtml = ({ lines, logo }: { lines: string[]; logo?: string }) => {
  const { height, style } = SIGNATURE_IMAGE;
  return [
    ...lines.map((line, i) => (i ? escape(line) : `<strong>${escape(line)}</strong>`)),
    ...(logo ? [`<img src="${escape(logo)}" alt="" height="${height}" style="${style}">`] : []),
  ]
    .map((line) => `<p style="${SIGNATURE_LINE.style}">${line}</p>`)
    .join('');
};

type Saved = Pick<UserSettings, 'signature' | 'signatures' | 'signaturePicks'>;

/** The person's signatures; until they save a list, the one made at sign-up, as `signupName`. */
export const signaturesOf = ({ signatures, signature }: Saved, signupName = ''): Signature[] =>
  signatures ??
  (signature?.lines.length
    ? [{ id: 'signup', name: signupName, html: signatureHtml(signature) }]
    : []);

/**
 * The person's signature for one email: the one chosen for it, else the mailbox's pick, else
 * their first; one that was deleted since is passed over. null, chosen or picked, is none.
 */
export const signatureFor = (
  saved: Saved,
  email: { connectionId: string; reply: boolean; signatureId?: string | null },
) => {
  const all = signaturesOf(saved);
  const pick = saved.signaturePicks?.[email.connectionId]?.[email.reply ? 'reply' : 'new'];
  for (const id of [email.signatureId, pick]) {
    if (id === null) return undefined;
    const found = all.find((s) => s.id === id);
    if (found) return found;
  }
  return all[0];
};

/** Signatures as they go under a message: the person's, then the organization's. */
export const signatureBlocks = (...html: (string | null | undefined)[]) =>
  html
    .filter(Boolean)
    // An empty paragraph has no height in a mail app, so a blank line needs its <br>.
    .map(
      (s) =>
        `<div style="margin-top:16px">${s!.replace(/<p([^>]*)><\/p>/g, '<p$1><br></p>')}</div>`,
    )
    .join('');
