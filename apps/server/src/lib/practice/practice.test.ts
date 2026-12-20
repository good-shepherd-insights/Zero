import { practiceConfig, practiceMessages } from './practice';
import { describe, expect, it } from 'vitest';

describe('practice mail', () => {
  it('is from and to the mailbox itself, with stable ids and the business named', () => {
    const raws = practiceMessages({
      connectionId: 'c1',
      address: 'me@shop.test',
      business: 'Shop',
    });
    expect(raws).toHaveLength(practiceConfig.messages.length);
    for (const [i, raw] of raws.entries()) {
      const text = new TextDecoder().decode(raw);
      expect(text).toMatch(/^From: .*<me@shop\.test>/m);
      expect(text).toContain('To: <me@shop.test>');
      expect(text).toContain(
        `Message-ID: <practice.${practiceConfig.messages[i]!.id}.c1@shop.test>`,
      );
      expect(text).not.toContain('{business}');
    }
  });
});
