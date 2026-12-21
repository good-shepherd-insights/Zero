import { describe, expect, it } from 'vitest';
import { robotsRules } from './robots';
import { palette } from './look';
import { hostChecker, isPublicIp, urlAllowed } from './guard';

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

describe('isPublicIp', () => {
  it('refuses private, loopback, link-local and mapped private addresses', () => {
    for (const ip of ['10.0.0.1', '127.0.0.1', '169.254.169.254', '172.16.0.1', '192.168.1.1', '100.64.0.1', '0.0.0.0', '::1', '::', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '64:ff9b::a00:1', '2001:db8::1'])
      expect(isPublicIp(ip), ip).toBe(false);
  });
  it('accepts public addresses', () => {
    for (const ip of ['104.16.132.229', '8.8.8.8', '2606:4700::6810:84e5', '::ffff:8.8.8.8'])
      expect(isPublicIp(ip), ip).toBe(true);
  });
});

describe('urlAllowed', () => {
  const lookup = async (host: string, type: 'A' | 'AAAA') =>
    type === 'AAAA' ? [] : host === 'inside.example' ? ['10.0.0.5'] : host === 'mixed.example' ? ['8.8.8.8', '127.0.0.1'] : ['8.8.8.8'];
  it('needs every address of the host to be public, a web scheme and the default port', async () => {
    const check = hostChecker(lookup);
    expect(await urlAllowed('https://site.example/a', check)).toBe(true);
    expect(await urlAllowed('https://inside.example/', check)).toBe(false);
    expect(await urlAllowed('https://mixed.example/', check)).toBe(false);
    expect(await urlAllowed('http://127.0.0.1/', check)).toBe(false);
    expect(await urlAllowed('http://[::1]/', check)).toBe(false);
    expect(await urlAllowed('https://site.example:8080/', check)).toBe(false);
    expect(await urlAllowed('file:///etc/passwd', check)).toBe(false);
  });
  it('refuses a host whose lookup fails', async () => {
    const check = hostChecker(async () => { throw new Error('down'); });
    expect(await urlAllowed('https://site.example/', check)).toBe(false);
  });
});
