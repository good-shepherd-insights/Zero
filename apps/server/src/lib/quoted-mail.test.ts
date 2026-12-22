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
    expect(clean).toContain('.mail-quoted p.MsoNormal, .mail-quoted li {margin:0in;color:#123}');
    expect(clean).toContain('.mail-quoted {font-family:Arial}');
    expect(clean).toContain('@media (max-width:600px) {.mail-quoted .col {width:100%!important}}');
    expect(clean).toContain('<div style="background-color:#eeeeee;color:#333;display:block');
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
    expect(clean).toContain('style="background-color:red;display');
    expect(clean).not.toMatch(/fixed|noscript|svg|[^d] div/);
    expect(clean).toContain('Hi');
  });

  it('cannot hide it with CSS that a browser reads another way than postcss', () => {
    const hide = 'div{display:none!important}';
    for (const css of [
      `a{color:"\n} ${hide} x{color:"}`,
      `a{color:"\f} ${hide} x{color:"}`,
      `a{background:url(x"y)} ${hide} b{color:"}`,
      `a[title="\n]{} ${hide} b[title="]{color:red}`,
      `@media all{data:image/${'a'.repeat(100)};div {display:none!important}}`,
      `a{color:rgb(1} ${hide} b{color:2)}`,
      `@media "\n{} ${hide} @media "{a{color:red}}`,
    ])
      expect(
        cleanQuotedMail(`<style>${css}</style>`).replace(/\.mail-quoted div \{[^}]*\}/g, ''),
      ).not.toMatch(/display:none|div\{/);
    for (const end of ['\n', '\f', '\r']) {
      const style = `color:"${end};position:fixed;top:0;x:"`;
      for (const mail of [`<p style='${style}'>x</p>`, `<body style='${style}'>x</body>`])
        expect(cleanQuotedMail(mail)).not.toMatch(/[\n\f\r]/);
    }
  });

  it('paints nothing outside itself, and grows to fit', () => {
    const clean = cleanQuotedMail(
      `<body style="overflow:visible!important;display:contents!important">
       <p style="border:1px solid red;border-image:url(x) 1/400px">x</p></body>`,
    );
    expect(clean).toMatch(
      /^<div style="[^"]*;display:block!important;overflow:hidden!important;min-width:min-content/,
    );
    expect(clean).toContain('<p style="border:1px solid red">');
  });

  it('keeps big images, each once', () => {
    const image = `data:image/png;base64,${'A'.repeat(2_000_000)}`;
    const clean = cleanQuotedMail(`<img src="${image}"><i>data:image/x-0.</i>`);
    expect(clean).toContain(`<img src="${image}">`);
    expect(clean).toContain('<i>data:image/x-0.</i>');
  });

  it('never stops a send: what cannot be read is quoted as text', () => {
    const deep = `<style>p{}</style>${'<div>'.repeat(20_000)}a &lt;b&gt;<br>c`;
    expect(cleanQuotedMail(deep)).toBe(
      '<div class="mail-quoted" style="white-space:pre-wrap">a &lt;b&gt;\nc</div>',
    );
    expect(cleanQuotedMail('<b>a</b> '.repeat(60_000))).toMatch(/pre-wrap">a a/);
    const attributes = Array.from({ length: 300 }, (_, i) => `a${i}`).join(' ');
    expect(cleanQuotedMail(`<p ${attributes}>x</p>`)).toMatch(/pre-wrap">x</);
    expect(cleanQuotedMail(`<p>${'x'.repeat(5_000_000)}</p>`)).toMatch(/pre-wrap">x+<\/div>$/);
  });
});
