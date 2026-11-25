// Решение практического задания: Service Worker для «Цитатника».

// Шаг 3. Версия кэша: меняйте при каждом изменении файлов оболочки.
// Префикс «quotes-» нужен, чтобы при очистке удалять только свои кэши:
// Cache Storage общий для всего сайта (origin), там могут быть кэши других приложений.
const PREFIX = 'quotes-';
const CACHE = `${PREFIX}v1`;

const APP_SHELL = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './offline.html',
  './manifest.webmanifest',
  './icons/favicon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  // Цитаты тоже кладём при установке. При первом визите страница запрашивает их
  // раньше, чем воркер начинает её контролировать, и без этой строки
  // кэш с цитатами появился бы только со второго визита.
  './data/quotes.json',
];

// Установка: заранее скачиваем оболочку приложения.
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(APP_SHELL)));
  // В решении сразу активируем новую версию, чтобы не усложнять задание.
  // В реальном приложении лучше спросить пользователя (см. демо «Мои расходы»).
  self.skipWaiting();
});

// Активация: удаляем кэши старых версий и берём открытые вкладки под контроль.
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

// Шаг 4. Перехват запросов.
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin) return;

  // Цитаты — Network First: свежие из сети, без сети — сохранённые.
  if (url.pathname.endsWith('/data/quotes.json')) {
    event.respondWith(networkFirst(request));
    return;
  }

  // Переходы по страницам: сеть → кэш → offline.html.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(async () =>
        (await caches.match(request)) || caches.match('./offline.html')
      )
    );
    return;
  }

  // Всё остальное (CSS, JS, иконки) — Cache First.
  event.respondWith(
    caches.match(request).then((cached) => cached || fetch(request))
  );
});

async function networkFirst(request) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    if (response.ok) cache.put(request, response.clone()); // clone: тело ответа читается один раз
    return response;
  } catch {
    const cached = await cache.match(request);
    return cached || new Response('{"quotes":[]}', { headers: { 'Content-Type': 'application/json' } });
  }
}
