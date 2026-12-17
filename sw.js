/* ?듭떊?????섎뒗 怨녹뿉?쒕룄 ?깆씠 ?대━?꾨줉 ?붾㈃ ?뚯씪???곗뿉 蹂닿??쒕떎.
 * ?뚯씪??怨좎퀜 ?щ┫ ?뚮쭏??VERSION ??諛붽씀硫??곗씠 ???뚯씪??諛쏅뒗?? 援ш? ?쒗듃 二쇱냼(?ㅻⅨ ?ъ씠????嫄대뱶由ъ? ?딅뒗?? */
const VERSION = "rm-2026-12-17-8";
const SHELL = ["./", "index.html", "app.css", "app.js", "config.js", "manifest.webmanifest", "icon-192.png", "icon-512.png", "catalogs.json",
  "wip.html", "wip.js", "wip-catalog.json", "print.js", "verify.js"];

/* GitHub Pages???뚯씪??釉뚮씪?곗???10遺꾧컙 蹂닿??섍쾶 ?댁꽌, 洹몃깷 諛쏆쑝硫??щ┛ 吏곹썑?먮룄 ???뚯씪???섏삩?? ??긽 ?쒕쾭???덈줈 臾쇱뼱蹂몃떎 */
self.addEventListener("install", e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: "reload" })))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
/* 癒쇱? ?덈줈 諛쏆븘 蹂닿퀬, ???섎㈃ 蹂닿?蹂몄쓣 ?대떎 */
self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  e.respondWith(
    fetch(e.request, { cache: "no-cache" }).then(res => {
      const copy = res.clone();
      caches.open(VERSION).then(c => c.put(e.request, copy));
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
