import { escapeXml } from '../../thread-workflow-utils/workflow-utils';
import type { IOutgoingMessage } from '../../types';

/** Dates in invite emails. */
const LOCALE = 'en-US';

/** The invite, as a message the inviter's own mailbox sends. */
export const inviteEmail = (invite: {
  to: string;
  name: string;
  address: string;
  business: string;
  inviter: string;
  link: string;
  expiresAt: Date;
}): IOutgoingMessage => {
  const until = invite.expiresAt.toLocaleDateString(LOCALE, { month: 'long', day: 'numeric' });
  const first = invite.name.split(' ')[0]!;
  return {
    to: [{ email: invite.to, name: invite.name }],
    subject: `${invite.inviter} invited you to ${invite.business}`,
    message: [
      `<p>Hi ${escapeXml(first)}, ${escapeXml(invite.inviter)} set up an address for you:</p>`,
      `<p><strong>${escapeXml(invite.address)}</strong></p>`,
      `<p>Accept the invite to choose a password and open your inbox.</p>`,
      `<p><a href="${escapeXml(invite.link)}">Accept invite</a></p>`,
      `<p>This link works until ${until}. If you weren't expecting this, you can ignore it and nothing will be set up.</p>`,
    ].join(''),
    attachments: [],
    headers: {},
    signatureId: false,
  };
};
