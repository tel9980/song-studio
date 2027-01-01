/* 一语成歌 · 离线缓存（只缓存本页面壳，联网优先，断网回退）
   版本号取自注册时的 sw.js?v=__BUILD__，发布脚本自动替换，无需手改这里 */
const BUILD = new URL(self.location.href).searchParams.get('v') || 'dev';
const CACHE = 'song-studio-' + BUILD;
// ccapture（114KB）不预缓存：只有点「导出 MP4」时才按需加载，不该占用首屏和缓存配额
// 首次真正用到时会被下面的 fetch 处理器按「联网优先」顺手存进缓存，第二次离线也能导出
const ASSETS = ['./', './index.html?v=' + BUILD, './app.js?v=' + BUILD, './lib/song-utils.js?v=' + BUILD,
  './manifest.json', './icons/icon-192.png', './og.png'];

self.addEventListener('install', e => {
  e.waitUntil(
    // 逐个缓存：哪一个 404 都不至于整包预缓存失败
    caches.open(CACHE).then(c => Promise.allSettled(ASSETS.map(u => c.add(u))))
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
