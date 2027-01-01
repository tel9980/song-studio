/* 一语成歌 · 离线缓存（只缓存本页面壳，联网优先，断网回退）
   版本号取自注册时的 sw.js?v=__BUILD__，发布脚本自动替换，无需手改这里 */
const BUILD = new URL(self.location.href).searchParams.get('v') || 'dev';
const CACHE = 'song-studio-' + BUILD;
const ASSETS = ['./', './index.html?v=' + BUILD, './app.js?v=' + BUILD, './vendor/ccapture.umd.min.js', './og.png'];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE).then(c => c.addAll(ASSETS).catch(() => {}))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  e.respondWith(
    fetch(req).then(res => {
      const copy = res.clone();
      if (res.ok) caches.open(CACHE).then(c => c.put(req, copy)).catch(() => {});
      return res;
    }).catch(() => caches.match(req).then(r => r || caches.match('./index.html?v=' + BUILD) || caches.match('./index.html')))
  );
});
