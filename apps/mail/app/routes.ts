import { type RouteConfig, index, layout, prefix, route } from '@react-router/dev/routes';

export default [
  index('page.tsx'),
  route('/home', 'home/page.tsx'),

  route('/api/mailto-handler', 'mailto-handler.ts'),
  route('/manifest.webmanifest', 'meta-files/manifest.ts'),

  layout('(full-width)/layout.tsx', [
    route('/about', '(full-width)/about.tsx'),
    route('/terms', '(full-width)/terms.tsx'),
    route('/pricing', '(full-width)/pricing.tsx'),
    route('/privacy', '(full-width)/privacy.tsx'),
    route('/contributors', '(full-width)/contributors.tsx'),
    route('/hr', '(full-width)/hr.tsx'),
  ]),

  route('/login', '(auth)/login/page.tsx'),
  // the clean sign-in addresses start sign-in like /login; Zitadel's pages follow there (zitadel-login beacon/edge)
  route('/sign-in', '(auth)/login/page.tsx', { id: 'sign-in' }),
  route('/sign-up', '(auth)/login/page.tsx', { id: 'sign-up' }),
  route('/login/reconnect', '(auth)/reconnect/page.tsx'),
  route('/invite/:id', '(auth)/invite/page.tsx'),

  layout('(routes)/layout.tsx', [
    route('/developer', '(routes)/developer/page.tsx'),
    route('/onboarding', '(routes)/onboarding/page.tsx'),
    layout(
      '(routes)/mail/layout.tsx',
      prefix('/mail', [
        index('(routes)/mail/page.tsx'),
        route('/create', '(routes)/mail/create/page.tsx'),
        route('/compose', '(routes)/mail/compose/page.tsx'),
        route('/under-construction/:path', '(routes)/mail/under-construction/[path]/page.tsx'),
        route('/unified', '(routes)/mail/unified/page.tsx'),
        route('/sending/:view', '(routes)/mail/sending/[view]/page.tsx'),
        route('/:folder', '(routes)/mail/[folder]/page.tsx'),
      ]),
    ),
    layout(
      '(routes)/settings/layout.tsx',
      prefix('/settings', [
        index('(routes)/settings/page.tsx'),
        route('/ai', '(routes)/settings/ai/page.tsx'),
        route('/appearance', '(routes)/settings/appearance/page.tsx'),
        route('/connections', '(routes)/settings/connections/page.tsx'),
        route('/danger-zone', '(routes)/settings/danger-zone/page.tsx'),
        route('/general', '(routes)/settings/general/page.tsx'),
        route('/getting-started', '(routes)/settings/getting-started/page.tsx'),
        route('/labels', '(routes)/settings/labels/page.tsx'),
        // route('/categories', '(routes)/settings/categories/page.tsx'),
        route('/notifications', '(routes)/settings/notifications/page.tsx'),
        route('/privacy', '(routes)/settings/privacy/page.tsx'),
        route('/security', '(routes)/settings/security/page.tsx'),
        route('/shortcuts', '(routes)/settings/shortcuts/page.tsx'),
        route('/team', '(routes)/settings/team/page.tsx'),
        route('/sending', '(routes)/settings/sending/page.tsx'),
        route('/usage', '(routes)/settings/usage/page.tsx'),
        route('/*', '(routes)/settings/[...settings]/page.tsx'),
      ]),
    ),
    route('/*', 'meta-files/not-found.ts'),
  ]),
] satisfies RouteConfig;
