import { factsPrompt, parseLetters, practiceConfig, practiceMessages } from './practice';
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

describe('practice letters', () => {
  const letter = (n: number) => ({ from: `Sam ${n}.`, subject: `Help ${n}`, body: `Body ${n}` });
  const count = practiceConfig.messages.length;

  it('files the written letters in place of the config copy, keeping the ids', () => {
    const letters = Array.from({ length: count }, (_, i) => letter(i));
    const raws = practiceMessages({ connectionId: 'c1', address: 'me@shop.test' }, letters);
    const first = new TextDecoder().decode(raws[0]);
    expect(first).toContain(`Subject: =?utf-8?B?${btoa('Help 0')}?=`);
    expect(first).toContain('Body 0');
    expect(first).toContain(`<practice.${practiceConfig.messages[0]!.id}.c1@shop.test>`);
  });

  it('takes the reply only with one valid letter per practice message', () => {
    const letters = Array.from({ length: count }, (_, i) => letter(i));
    expect(parseLetters(`Sure: ${JSON.stringify({ letters })}`)).toEqual(letters);
    expect(parseLetters(JSON.stringify({ letters: letters.slice(1) }))).toBeUndefined();
    const long = { ...letter(0), body: 'x'.repeat(practiceConfig.letter.bodyChars + 1) };
    expect(parseLetters(JSON.stringify({ letters: [long, ...letters.slice(1)] }))).toBeUndefined();
    expect(parseLetters('not json')).toBeUndefined();
    expect(parseLetters(null)).toBeUndefined();
  });

  it('gives the model only the facts there are', () => {
    expect(factsPrompt({})).toBe('');
    expect(factsPrompt({ name: 'Shop', address: '1 Mill Lane, Ambridge' })).toBe(
      'Business: Shop\nAddress: 1 Mill Lane, Ambridge',
    );
  });
});
