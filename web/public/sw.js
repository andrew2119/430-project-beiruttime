/* Public assets only. Never cache HTML, API, RSC or credentials. */
// Device notices: the push and click handlers live beside this worker.
self.importScripts?.('/push-events.js');
const CACHE = 'bt-public-v2';
const LIMIT = 160;
// The self-contained offline face uses a platform font and inline colours: no network required.
// It speaks the language of the address it stands in for and wears the visitor's saved theme,
// in the shell's own colours (web/styles/tokens.css; the page colours are web/lib/theme.ts).
const OFFLINE_THEMES = {
  light: { scheme: 'light', page: '#eef2f7', card: 'oklch(100% 0 0)', ink: 'oklch(24% 0.01 80)', muted: 'oklch(50% 0.012 80)', well: 'oklab(95.5% 0 0.004)', edge: 'oklab(90% 0 0.006)', action: 'oklch(53.9% 0.256 262.8)', onAction: 'oklch(99% 0 0)' },
  dark: { scheme: 'dark', page: '#14161a', card: 'oklch(23.5% 0 0)', ink: 'oklch(90.7% 0 0)', muted: 'oklch(67% 0 0)', well: 'oklch(28.5% 0 0)', edge: 'oklch(100% 0 0 / 10%)', action: 'oklch(41.6% 0.148 26.6)', onAction: 'oklch(99.1% 0.01 87.5)' },
};
// When the connection comes back, the page reloads the address the visitor asked for, once the site answers:
// the browser can report the connection before the site can be reached, so it checks on a growing delay while online.
// The script is a fixed string: nothing from the request or the visitor is written into it.
const OFFLINE_RETURN = `<script>(() => {
      let wait = 1000, timer = 0;
      const later = () => { clearTimeout(timer); timer = setTimeout(check, wait); wait = Math.min(wait * 2, 30000); };
      const check = () => { if (navigator.onLine) fetch(location.href, { method: 'HEAD', cache: 'no-store' }).then(() => location.reload(), later); };
      addEventListener('online', () => { wait = 1000; check(); });
      later();
    })();</script>`;
const OFFLINE_WORDS = {
  en: { dir: 'ltr', site: 'Beirut Time', title: "You're offline", line: 'Purchases and bids have not been confirmed.', retry: 'Try again' },
  ar: { dir: 'rtl', site: 'بيروت تايم', title: 'أنت غير متصل', line: 'لم يتم تأكيد المشتريات والمزايدات.', retry: 'حاول مجدداً' },
};
/** The offline page for one language and theme. */
const offlinePage = (locale, theme) => {
  const words = OFFLINE_WORDS[locale] ?? OFFLINE_WORDS.en, colours = OFFLINE_THEMES[theme] ?? OFFLINE_THEMES.light;
  return `<!doctype html>
<html lang="${OFFLINE_WORDS[locale] ? locale : 'en'}" dir="${words.dir}" data-theme="${colours.scheme}">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
    <meta name="theme-color" content="${colours.page}">
    <title>${words.title} · ${words.site}</title>
    <style>
      :root { color-scheme: ${colours.scheme}; }
      * { box-sizing: border-box; }
      body {
        min-height: 100vh;
        margin: 0;
        display: grid;
        place-items: center;
        padding: max(16px, env(safe-area-inset-top)) max(16px, env(safe-area-inset-right)) max(16px, env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left));
        background: ${colours.page};
        color: ${colours.ink};
        font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans Arabic", sans-serif;
      }
      main {
        display: flex;
        width: min(100%, 24rem);
        flex-direction: column;
        align-items: center;
        padding: 40px 32px 32px;
        border: 1px solid ${colours.edge};
        border-radius: 12px;
        background: ${colours.card};
        box-shadow: 0 2px 4px oklch(0% 0 0 / 4%), 0 6px 12px -3px oklch(0% 0 0 / 6%);
        text-align: center;
      }
      .icon {
        display: grid;
        width: 56px;
        height: 56px;
        margin-bottom: 16px;
        place-items: center;
        border-radius: 12px;
        background: ${colours.well};
        color: ${colours.muted};
      }
      h1 { margin: 0; font-size: 1.25rem; font-weight: 700; line-height: 1.3; }
      p { margin: 8px 0 0; color: ${colours.muted}; font-size: 0.875rem; line-height: 1.5; }
      form { align-self: stretch; margin-top: 24px; }
      button {
        width: 100%;
        min-height: 44px;
        padding: 0 20px;
        border: 0;
        border-radius: 8px;
        background: ${colours.action};
        color: ${colours.onAction};
        font: inherit;
        font-size: 0.875rem;
        font-weight: 600;
        cursor: pointer;
      }
      button:focus-visible { outline: 2px solid ${colours.action}; outline-offset: 2px; }
    </style>
    ${OFFLINE_RETURN}
  </head>
  <body>
    <main role="status">
      <div class="icon" aria-hidden="true">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h.01"/><path d="M8.5 16.429a5 5 0 0 1 7 0"/><path d="M5 12.859a10 10 0 0 1 5.17-2.69"/><path d="M19 12.859a10 10 0 0 0-2.007-1.523"/><path d="M2 8.82a15 15 0 0 1 4.177-2.643"/><path d="M22 8.82a15 15 0 0 0-11.288-3.764"/><path d="m2 2 20 20"/></svg>
      </div>
      <h1>${words.title}</h1>
      <p>${words.line}</p>
      <form method="get" action="">
        <button type="submit">${words.retry}</button>
      </form>
    </main>
  </body>
</html>`;
};
/** The visitor's saved theme, where the browser lets a worker read it; otherwise the site's default. */
const savedTheme = async () => {
  try { return (await self.cookieStore?.get('bt-theme'))?.value === 'dark' ? 'dark' : 'light'; }
  catch { return 'light'; }
};
const offlineReply = async url => {
  const locale = url.pathname.split('/')[1] === 'ar' ? 'ar' : 'en';
  return new Response(offlinePage(locale, await savedTheme()), { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Language': locale } });
};
self.addEventListener('install', () => {}); // No unsolicited skipWaiting.
self.addEventListener('activate', event => event.waitUntil((async () => {
  for (const name of await caches.keys()) if (name.startsWith('bt-public-') && name !== CACHE) await caches.delete(name);
  await self.clients.claim();
})()));
self.addEventListener('message', event => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
  if (event.data === 'PURGE_PUBLIC_CACHE') event.waitUntil(caches.delete(CACHE).then(() => event.ports[0]?.postMessage('purged')));
});
self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(() => offlineReply(url)));
    return;
  }
  if (!url.pathname.startsWith('/_next/static/') && !/^\/icons\/bt-[\w-]+\.png$/.test(url.pathname)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(request);
    if (hit) return hit;
    const response = await fetch(request);
    if (response.ok && response.type === 'basic') {
      const copy = response.clone();
      void cache.put(request, copy).then(async () => {
        const keys = await cache.keys();
        for (const key of keys.slice(0, Math.max(0, keys.length - LIMIT))) await cache.delete(key);
      }).catch(() => {});
    }
    return response;
  })());
});
