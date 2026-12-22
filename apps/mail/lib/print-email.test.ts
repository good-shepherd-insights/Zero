import { buildPrintDocument, type PrintMessage } from './print-email';
import { describe, expect, it } from 'vitest';

const evil = (s: string) => `${s}</title><img src=x onerror="alert(1)"><script>alert(2)</script>`;
const msg: PrintMessage = {
  subject: evil('Subject'),
  sender: { name: evil('Sender'), email: 'a@x.test' },
  to: [{ name: evil('To'), email: 'b@x.test' }],
  cc: [{ name: 'Carol', email: 'c@x.test' }],
  bcc: [{ name: 'Dan', email: 'd@x.test' }],
  date: 'Dec 22, 2026, 1:00 PM',
  labels: [evil('Label')],
  bodyHtml: '<p>body</p>',
  attachments: [{ filename: evil('file.pdf'), size: 2048 }],
};

describe('buildPrintDocument', () => {
  const html = buildPrintDocument(evil('Print Email - Subject'), [msg], false);

  it('escapes every value that comes from an email', () => {
    expect(html.match(/<script/g)).toBeNull();
    expect(html.match(/<img/g)).toBeNull();
    expect(html.match(/<\/title>/g)).toHaveLength(1);
    for (const s of ['Subject', 'Sender', 'To', 'Label', 'file.pdf'])
      expect(html).toContain(`${s}&lt;/title&gt;&lt;img src=x onerror=&quot;alert(1)&quot;&gt;`);
  });

  it('prints addresses, Cc, Bcc and attachments literally', () => {
    expect(html).toContain('&lt;b@x.test&gt;');
    expect(html).toContain('CC:</span><span class="meta-value">Carol &lt;c@x.test&gt;');
    expect(html).toContain('BCC:</span><span class="meta-value">Dan &lt;d@x.test&gt;');
    expect(html).toContain('Attachments (1)');
    expect(html).toContain('<p>body</p></template>');
    expect(html).toContain('<div class="email-content"><template shadowrootmode="open">');
  });

  it('lets remote images load only when the image setting allows them', () => {
    expect(html).toContain('img-src data: cid:"');
    expect(buildPrintDocument('t', [msg], true)).toContain('img-src data: cid: https: http:"');
  });
});
