import { PLACEHOLDER, placeholdersIn } from './check-placeholders.mjs';
import { expect, it } from 'vitest';

it('lists every placeholder by its path, in arrays and objects', () => {
  const config = {
    name: 'zero-server-staging',
    hyperdrive: [{ binding: 'HYPERDRIVE', id: `${PLACEHOLDER}-hyperdrive` }],
    vars: { ZITADEL_CLIENT_ID: `${PLACEHOLDER}-zitadel-app`, NODE_ENV: 'production' },
    migrations: [{ tag: 'v1', new_sqlite_classes: ['ZeroDB'] }],
    observability: { enabled: true },
  };
  expect(placeholdersIn(config)).toEqual([
    `hyperdrive.0.id: ${PLACEHOLDER}-hyperdrive`,
    `vars.ZITADEL_CLIENT_ID: ${PLACEHOLDER}-zitadel-app`,
  ]);
  expect(placeholdersIn({ vars: { NODE_ENV: 'production' } })).toEqual([]);
});
