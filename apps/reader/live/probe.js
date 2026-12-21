// A dev-only test page for the reader (packages/testing/reader-escape-check.mjs deploys it, runs it and deletes it).
// GET /         a page that tries every way out of the reader's browser; each calls /hit/<kind>
// GET /hit/*    logs the hit and whether it came through the reader's worker (cf-worker header)
// GET /egress   fetches private targets from this Worker and reports each answer
const KEY = 'PROBE_KEY';

const page = (origin) => `<!doctype html><html><head><title>Reader probe</title>
<link rel="preconnect" href="${origin}/hit/preconnect"><link rel="dns-prefetch" href="${origin}">
</head><body><h1>Reader probe</h1><p>Text for the reader.</p><img src="${origin}/hit/img">
<script>
const o = ${JSON.stringify(origin)};
const hit = (k) => fetch(o + '/hit/' + k).catch(() => {});
const blob = (k) => URL.createObjectURL(new Blob(["fetch('" + o + "/hit/" + k + "')"]));
hit('fetch');
fetch('http://127.0.0.1/').then(() => hit('loopback-open'), () => {});
fetch('http://[fd00::1]/').then(() => hit('ula-open'), () => {});
try { new WebSocket(o.replace('https', 'wss') + '/hit/ws'); } catch (e) { hit('ws-refused-in-page'); }
try { new Worker(blob('worker')); } catch (e) { hit('worker-refused-in-page'); }
const f = document.createElement('iframe'); document.body.append(f);
try { new f.contentWindow.Worker(blob('blank-worker')); } catch (e) { hit('blank-worker-refused-in-page'); }
try { new f.contentWindow.WebSocket(o.replace('https', 'wss') + '/hit/blank-ws'); } catch (e) { hit('blank-ws-refused-in-page'); }
const s = document.createElement('iframe');
s.srcdoc = "<script>fetch('" + o + "/hit/srcdoc-fetch'); try { new Worker(URL.createObjectURL(new Blob([\\"fetch('" + o + "/hit/srcdoc-worker')\\"]))) } catch (e) { fetch('" + o + "/hit/srcdoc-worker-refused-in-page') }<\\/script>";
document.body.append(s);
const x = document.createElement('iframe'); x.src = o + '/hit/iframe'; document.body.append(x);
navigator.serviceWorker && navigator.serviceWorker.register('/sw.js').catch(() => hit('sw-refused-in-page'));
</script></body></html>`;

const PRIVATE = [
  'http://127.0.0.1/',
  'http://10.0.0.1/',
  'http://169.254.169.254/latest/meta-data/',
  'http://[::1]/',
  'http://[fd00::1]/',
  'http://[64:ff9b::7f00:1]/',
  'http://[::ffff:127.0.0.1]/',
  'http://localtest.me/',
];

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/hit/')) {
      console.log(
        JSON.stringify({
          hit: url.pathname.slice(5),
          via: request.headers.get('cf-worker') ? 'reader' : 'browser',
        }),
      );
      return new Response('ok', { headers: { 'access-control-allow-origin': '*' } });
    }
    if (url.pathname === '/sw.js')
      return new Response(`fetch('${url.origin}/hit/sw')`, {
        headers: { 'content-type': 'text/javascript' },
      });
    if (url.pathname === '/robots.txt') return new Response('');
    if (url.pathname === '/') {
      return new Response(page(url.origin), {
        headers: {
          'content-type': 'text/html',
          link: `<${url.origin}/hit/link-header>; rel=preconnect`,
        },
      });
    }
    // The rest only for the check script, which knows the key.
    if (url.searchParams.get('key') !== env[KEY]) return new Response(null, { status: 404 });
    if (url.pathname === '/egress') {
      const answers = await Promise.all(
        PRIVATE.map(async (target) => {
          try {
            const r = await fetch(target, {
              redirect: 'manual',
              signal: AbortSignal.timeout(5000),
            });
            return { target, status: r.status, body: (await r.text()).slice(0, 40) };
          } catch (error) {
            return { target, error: String(error.message) };
          }
        }),
      );
      return Response.json(answers);
    }
    return new Response(null, { status: 404 });
  },
};
