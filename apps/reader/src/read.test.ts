import { describe, expect, it } from 'vitest';
import { robotsRules } from './robots';
import { palette } from './look';

describe('robotsRules', () => {
  it('follows the longest rule for "*", with allow winning a tie', () => {
    const allows = robotsRules('User-agent: bot\nDisallow: /\n\nUser-agent: *\nDisallow: /private\nAllow: /private/open$\n');
    expect(allows('https://a.example/')).toBe(true);
    expect(allows('https://a.example/private/x')).toBe(false);
    expect(allows('https://a.example/private/open')).toBe(true);
  });
});

describe('palette', () => {
  it('darkens the main colour until white reads on it, and skips see-through and unstyled ones', () => {
    const [main, highlight, background] = palette([
      'rgba(0, 0, 0, 0)',
      'rgb(0, 0, 238)',
      'rgb(232, 118, 43)',
      'rgb(238, 241, 245)',
    ]);
    expect(main).not.toBe('#e8762b');
    expect(highlight).toBe('#ffffff');
    expect(background).toBe('#eef1f5');
  });
});
