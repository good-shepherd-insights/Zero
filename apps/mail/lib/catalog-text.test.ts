import plans from '../../server/src/lib/usage/send-plans.json';
import mailTypes from '../../server/src/lib/mail-types.json';
import { describe, expect, it } from 'vitest';
import { message } from './catalog-text';

// The server's catalogs name ids only; each needs its words here, or its card shows them missing.
describe('catalog text', () => {
  it('has a name for every plan in send-plans.json', () => {
    for (const id of Object.keys(plans.plans)) expect(message(`plans.${id}`), id).toBeTruthy();
  });

  it('has the card words for every mail type in mail-types.json', () => {
    for (const { id } of mailTypes)
      for (const part of ['label', 'blurb', 'delivery', 'sendsFrom'])
        expect(
          message(`pages.settings.connections.mailType.types.${id}.${part}`),
          `${id}.${part}`,
        ).toBeTruthy();
  });
});
