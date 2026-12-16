import { welcomeConfig, welcomeMessage } from './welcome';
import { describe, expect, it } from 'vitest';

describe('welcome message', () => {
  it('is off without a configured sender', () => {
    expect(welcomeConfig({ VITE_PUBLIC_APP_URL: 'https://app.test' })).toBeNull();
    const app = { VITE_PUBLIC_APP_URL: 'https://app.test' };
    expect(welcomeConfig({ ...app, CLOUDFLARE_MAIL_WELCOME_FROM: 'welcome' })).toBeNull();
  });

  it('addresses the mailbox with a stable id and escapes the name', () => {
    const config = welcomeConfig({
      CLOUDFLARE_MAIL_WELCOME_FROM: 'welcome@mail.test',
      CLOUDFLARE_MAIL_BRAND_NAME: 'Brand',
      VITE_PUBLIC_APP_URL: 'https://app.test',
    })!;
    const mailbox = { connectionId: 'c1', address: 'me@mail.test', name: '<b>Me</b>' };
    const raw = new TextDecoder().decode(welcomeMessage(config, mailbox));
    expect(raw).toContain('Message-ID: <welcome.c1@mail.test>');
    expect(raw).toContain('me@mail.test');
    expect(raw).toContain(btoa('Welcome to Brand'));
    expect(raw).not.toContain('<p>Hi <b>Me</b>');
  });
});
