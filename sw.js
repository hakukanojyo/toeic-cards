// 改了任何檔案就把版本號加 1，手機才會拿到新版（下次打開生效）
const CACHE = 'toeic-cards-v32';
const FILES = [
  './', './index.html', './style.css', './app.js', './schedule.js', './transfer.js', './crypt.js',
  './manifest.webmanifest', './icons/icon-180.png', './icons/icon-192.png', './icons/icon-512.png', './icons/icon-maskable.png',
];

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))));
});

self.addEventListener('activate', (e) => {
  // 同一個 github.io 網域可能有別的專案，只清自己的舊快取
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('toeic-cards-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || !e.request.url.startsWith(self.registration.scope)) return;
  if (e.request.url.endsWith('/words.locked.json')) return; // 單字表一律拿最新的
  e.respondWith(caches.open(CACHE)
    .then((c) => c.match(e.request, { ignoreSearch: true }))
    .then((hit) => hit ?? fetch(e.request)));
});

// 晚上提醒：iPhone 規定收到就一定要顯示
self.addEventListener('push', (e) => {
  const { title = '曲線複習', body = '今天還沒翻卡 來看幾張吧' } = e.data?.json() ?? {};
  e.waitUntil(self.registration.showNotification(title, { body, icon: './icons/icon-192.png', tag: 'daily' }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then((list) => {
    const open = list.find((c) => c.url.startsWith(self.registration.scope));
    if (open) return open.focus().then(() => open.postMessage('from-push'));
    return self.clients.openWindow(`${self.registration.scope}?from=push`);
  }));
});
