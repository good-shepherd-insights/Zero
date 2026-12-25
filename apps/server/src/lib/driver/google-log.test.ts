import type { OAuth2Client } from 'google-auth-library';
import { GoogleMailManager } from './google';
import { expect, it, vi } from 'vitest';

vi.mock('../../env', () => ({ env: { GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' } }));
vi.mock('../server-utils', () => ({}));
vi.mock('../mail-asset-cache', () => ({ MailAssetCache: class {} }));
vi.mock('../gmail-quota-client', () => ({
  budgetGmailRequest: (_mailbox: string, _url: string, _method: string, call: () => unknown) =>
    call(),
}));

it('a failed Gmail call names the mailbox by its id, and logs no address', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const gmail = new GoogleMailManager({
    auth: {
      userId: 'u',
      email: 'ann@mail.test',
      accessToken: '',
      refreshToken: '',
      connectionId: 'box-1',
    },
  });
  const { auth } = gmail as unknown as { auth: OAuth2Client };
  auth.setCredentials({ access_token: 'test', expiry_date: Date.now() + 3_600_000 });
  vi.spyOn(auth.transporter, 'request').mockRejectedValue(
    Object.assign(new Error('Delegation denied for ann@mail.test'), { code: 403 }),
  );
  const to = { subject: 's', message: 'm', to: [{ email: 'bob@mail.test' }] };
  for (const call of [
    () => gmail.get('t1'),
    () => gmail.list({ folder: 'inbox', query: 'from:bob@mail.test' }),
    () => gmail.listDrafts({ q: 'to:bob@mail.test' }),
    () => gmail.deleteAllSpam(),
    () => gmail.create({ ...to, attachments: [], headers: {} }),
  ]) {
    log.mockClear();
    await expect(call()).rejects.toThrow('Delegation denied');
    expect(log).toHaveBeenCalled();
    for (const [title, line] of log.mock.calls) {
      expect(title).toContain('[ERROR] [Gmail Driver] Operation: ');
      expect(line).toMatchObject({ connectionId: 'box-1', code: 403 });
      expect(JSON.stringify(line)).toContain('Delegation denied for [email]');
      expect(JSON.stringify(line)).not.toContain('@mail.test');
    }
  }
});
