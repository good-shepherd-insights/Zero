/**
 * Businesses. A business is a Better Auth organization whose slug is its domain; the domain's
 * owner is its owner, admins invite people, and each person who accepts gets their own mailbox
 * on the domain from the mail provider that hosts it. Members, roles and invitations are the
 * organization plugin's; this module only adds what the plugin can't know (domains, mailboxes).
 */
import { createAuthMiddleware, organization } from 'better-auth/plugins';
import { organization as organizationTable } from '../../db/schema';
import { APIError } from 'better-auth/api';
import type { Auth } from '../auth';
import type { DB } from '../../db';
import { eq } from 'drizzle-orm';

/** How long an invite link works. */
export const INVITE_DAYS = 7;

export const teamsPlugin = () =>
  organization({ invitationExpiresIn: INVITE_DAYS * 24 * 60 * 60 });

/**
 * Organizations come only from domains, and joining one opens a mailbox, so browsers may not
 * create, change or delete an organization or accept an invitation directly: those go
 * through createBusiness and team.accept. Server calls carry no request and pass.
 */
const serverOnly = new Set([
  '/organization/create',
  '/organization/update',
  '/organization/delete',
  '/organization/accept-invitation',
]);

export const teamsGuard = createAuthMiddleware(async (ctx) => {
  if (ctx.request && serverOnly.has(ctx.path)) throw new APIError('FORBIDDEN');
});

/** The business on `domain`, or undefined. */
export const findBusiness = (db: DB, domain: string) =>
  db.query.organization.findFirst({ where: eq(organizationTable.slug, domain.toLowerCase()) });

/** The provider that opens mailboxes on a business's domain. */
export const businessMailProvider = (business: { metadata: string | null }): string | undefined =>
  (JSON.parse(business.metadata || '{}') as { mailProvider?: string }).mailProvider;

/**
 * Makes `domain` a business owned by `ownerId`, once: called by a mail provider when it starts
 * hosting the domain. `mailProvider` is that provider's id.
 */
export const createBusiness = async (
  auth: Auth,
  db: DB,
  input: { domain: string; ownerId: string; mailProvider: string },
) => {
  if (await findBusiness(db, input.domain)) return;
  await auth.api.createOrganization({
    body: {
      name: input.domain,
      slug: input.domain.toLowerCase(),
      userId: input.ownerId,
      metadata: { mailProvider: input.mailProvider },
    },
  });
};
