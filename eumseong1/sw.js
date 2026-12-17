/* 통신이 안 되는 곳에서도 앱이 열리도록 화면 파일을 폰에 보관한다.
 * 파일을 고쳐 올릴 때마다 VERSION 을 바꾸면 폰이 새 파일을 받는다. 구글 시트 주소(다른 사이트)는 건드리지 않는다.
 * 캐시 이름 앞부분(rm-)은 공장마다 다르다 (음성1공장 폴더는 ys1-). 지울 때는 자기 앞부분 캐시만 지운다 (2026-12-17) */
const VERSION = "ys1-2026-12-17-11";
const SHELL = ["./", "index.html", "config.js", "manifest.webmanifest", "catalogs.json", "wip.html", "wip-catalog.json", "../app.css", "../app.js", "../print.js", "../verify.js", "../xlsx.js", "../wip.js", "../icon-192.png", "../icon-512.png"];

/* GitHub Pages는 파일을 브라우저에 10분간 보관하게 해서, 그냥 받으면 올린 직후에도 옛 파일이 나온다. 항상 서버에 새로 물어본다 */
self.addEventListener("install", e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: "reload" })))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  const pre = VERSION.split("-")[0] + "-";
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION && k.startsWith(pre)).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
/* 먼저 새로 받아 보고, 안 되면 보관본을 낸다 */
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
