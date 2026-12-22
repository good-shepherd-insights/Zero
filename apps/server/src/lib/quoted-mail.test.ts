import { cleanQuotedMail } from './quoted-mail';
import { describe, expect, it } from 'vitest';

describe('a quoted email', () => {
  it('keeps its own looks', () => {
    const clean = cleanQuotedMail(
      `<html><head><style><!-- p.MsoNormal, li {margin:0in; color:#123} body {font-family:Arial}
       @media (max-width:600px) { .col {width:100% !important} } --></style></head>
       <body style="color:#333" bgcolor="#eeeeee"><p class="MsoNormal" style="padding:4px">Hi</p>
       <img src="cid:logo@x"></body></html>`,
    );
    expect(clean).toContain('.mail-quoted p.MsoNormal, .mail-quoted li {margin:0in; color:#123}');
    expect(clean).toContain('.mail-quoted {font-family:Arial}');
    expect(clean).toMatch(
      /@media \(max-width:600px\) \{ \.mail-quoted \.col \{width:100% !important/,
    );
    expect(clean).toContain('<div style="background-color:#eeeeee;color:#333"');
    expect(clean).toContain('<p class="MsoNormal" style="padding:4px">Hi</p>');
    expect(clean).toContain('src="cid:logo@x"');
  });

  it('cannot hide or cover what is above it', () => {
    const clean = cleanQuotedMail(
      `<style>.mail-signed, div {display:none} html > body ~ div, + p {color:red}
       @import "https://a.test/x.css"; a { ~ b {color:blue} }
       </style><style>p {color:red} </st<!--yle><b>out</b></style><style>p { display:none</style>
       <link rel="stylesheet" href="https://a.test/y.css"><!-- note -->
       <div style="position:absolute;top:0;margin-top:-500px;color:red;transform:none">x</div>
       <p style="margin:calc(0px - 9px)">y</p><script>1</script>`,
    );
    const [, sheet] = /<style>([^]*?)<\/style>/.exec(clean)!;
    expect(sheet).toContain('.mail-quoted .mail-signed, .mail-quoted div {display:none}');
    expect(sheet).not.toMatch(/~|\+|import|blue/);
    expect(clean.match(/<style/g)).toHaveLength(1);
    expect(clean).toContain('<div style="color:red">x</div>');
    expect(clean).toContain('<p style="">y</p>');
    expect(clean).not.toMatch(/position|link|script|note|<b>/);
  });

  it('cannot hide it from inside <noscript>, or by the colour of its body', () => {
    const clean = cleanQuotedMail(
      `<body bgcolor="red;position:fixed;top:0"><noscript><style>div{display:none}</style></noscript>
       <noscript><p title="</noscript><style>div{display:none}</style>">x</p></noscript>
       <svg><style>div{display:none}</style></svg>Hi</body>`,
    );
    expect(clean).toContain('style="background-color:red"');
    expect(clean).not.toMatch(/fixed|noscript|svg|[^d] div/);
    expect(clean).toContain('Hi');
  });

  it('never stops a send: what cannot be read is quoted as text', () => {
    const deep = `<style>p{}</style>${'<div>'.repeat(20_000)}a &lt;b&gt;<br>c`;
    expect(cleanQuotedMail(deep)).toBe(
      '<div class="mail-quoted" style="white-space:pre-wrap">a &lt;b&gt;\nc</div>',
    );
    expect(cleanQuotedMail('<b>a</b> '.repeat(60_000))).toMatch(/pre-wrap">a a/);
    expect(cleanQuotedMail(`<p>${'x'.repeat(5_000_000)}</p>`)).toMatch(/pre-wrap">x+<\/div>$/);
  });
});
