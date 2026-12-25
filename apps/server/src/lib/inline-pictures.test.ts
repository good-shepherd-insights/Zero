import { withInlinePictures } from './inline-pictures';
import { toParsedMessage } from './imap/message';
import { expect, it } from 'vitest';

const p12 = { contentId: '<p12>', url: 'data:12' };
const p126 = { contentId: '<p126>', url: 'data:126' };

it.each([
  ['both', [p12, p126], 'data:12', 'data:126'],
  ['both, the other way round', [p126, p12], 'data:12', 'data:126'],
  ['only the shorter one', [p12], 'data:12', 'cid:p126'],
  ['none', [], 'cid:p12', 'cid:p126'],
])('a content id that starts another one keeps its own picture: %s', (_, pictures, one, other) => {
  expect(withInlinePictures('<img src="cid:p12"><img src="cid:p126">', pictures)).toBe(
    `<img src="${one}"><img src="${other}">`,
  );
});

it('finds a picture however its address is written', () => {
  const picture = { contentId: 'image(1).png@x', url: 'data:1' };
  for (const [before, after] of [
    ["<img src='", "'>"],
    ['<img src=', '>'],
    ['<img src=', ' width=1>'],
    ['<p style="background:url(', ')">'],
    ['<p style="background:url(&quot;', '&quot;)">'],
  ])
    expect(withInlinePictures(`${before}cid:image(1).png@x${after}`, [picture])).toBe(
      `${before}data:1${after}`,
    );
});

it('an IMAP email shows each picture in its own place', () => {
  const file = (contentId: string) => ({
    contentId,
    mimeType: 'image/png',
    content: btoa(contentId),
    filename: null,
    disposition: 'inline' as const,
  });
  const { decodedBody } = toParsedMessage(
    {
      headers: [],
      headerLines: [],
      html: '<img src="cid:p126"><img src="cid:p12">',
      attachments: [file('<p12>'), file('<p126>')],
    },
    { id: 'm', threadId: 't', tags: [], unread: false, isDraft: false },
  );
  const url = (id: string) => `data:image/png;base64,${btoa(id)}`;
  expect(decodedBody).toBe(`<img src="${url('<p126>')}"><img src="${url('<p12>')}">`);
});
