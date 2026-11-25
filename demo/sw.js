/*
 * Service Worker демо-приложения «Мои расходы».
 *
 * Service Worker — это скрипт, который браузер запускает отдельно от страницы
 * (в своём потоке, без доступа к DOM). Он стоит между страницей и сетью
 * и перехватывает все запросы страниц из своей области (scope).
 *
 * Жизненный цикл:  install  →  (waiting)  →  activate  →  fetch / message
 *
 * Чтобы выпустить новую версию приложения, достаточно поменять VERSION:
 * браузер увидит, что sw.js изменился, установит новый воркер, а страница
 * покажет плашку «Доступна новая версия».
 */

const VERSION = 'v1';

// Отдельные кэши под разные типы ресурсов — их проще чистить и показывать в отладке.
const SHELL_CACHE = `shell-${VERSION}`;   // оболочка приложения (precache)
const PAGES_CACHE = `pages-${VERSION}`;   // HTML-страницы, которые пользователь открывал
const DATA_CACHE = `data-${VERSION}`;     // JSON-данные
const CURRENT_CACHES = [SHELL_CACHE, PAGES_CACHE, DATA_CACHE];

// App Shell — всё, без чего интерфейс не откроется. Скачиваем заранее, при установке.
// Пути относительные: так приложение работает и на localhost, и в подпапке GitHub Pages.
const SHELL_FILES = [
  './',
  './index.html',
  './offline.html',
  './manifest.webmanifest',
  './css/styles.css',
  './js/app.js',
  './js/db.js',
  './js/pwa.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/favicon.svg',
];

// Абсолютные URL оболочки — чтобы быстро проверять «это файл оболочки?»
const SHELL_URLS = new Set(SHELL_FILES.map((p) => new URL(p, self.location).href));

/* ---------------------------------------------------------------- install */

self.addEventListener('install', (event) => {
  // waitUntil не даёт браузеру считать установку завершённой, пока промис не выполнится.
  // Если хотя бы один файл не скачается — addAll отклонится и установка провалится:
  // браузер попробует снова позже, а старая версия продолжит работать.
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL_FILES))
  );
  // self.skipWaiting() здесь специально НЕ вызываем: новая версия ждёт,
  // пока пользователь сам нажмёт «Обновить» (см. обработчик message).
});

/* --------------------------------------------------------------- activate */

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // Удаляем кэши прошлых версий: shell-v0, data-v0 и т. д.
      const names = await caches.keys();
      await Promise.all(
        names.filter((n) => !CURRENT_CACHES.includes(n)).map((n) => caches.delete(n))
      );
      // Берём под контроль уже открытые вкладки без перезагрузки.
      await self.clients.claim();
    })()
  );
});

/* ---------------------------------------------------------------- message */

self.addEventListener('message', (event) => {
  const { type } = event.data || {};
  if (type === 'SKIP_WAITING') {
    // Пользователь согласился обновиться: новая версия сразу становится активной.
    self.skipWaiting();
  }
  if (type === 'GET_INFO') {
    // Страница спрашивает версию и журнал запросов (для панели «Под капотом»).
    event.ports[0]?.postMessage({ version: VERSION, log: fetchLog });
  }
});

/* ------------------------------------------------------------------ fetch */

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Кэшировать можно только GET. Чужие домены не трогаем — пусть идут в сеть как обычно.
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;

  // 1. Переходы между страницами (HTML) → Network First + офлайн-страница.
  if (request.mode === 'navigate') {
    event.respondWith(pageStrategy(request));
    return;
  }

  // 2. Курсы валют: важна свежесть → Network First.
  if (url.pathname.endsWith('/data/rates.json')) {
    event.respondWith(networkFirst(request, DATA_CACHE));
    return;
  }

  // 3. Советы дня: важна скорость, свежесть не критична → Stale-While-Revalidate.
  if (url.pathname.endsWith('/data/tips.json')) {
    event.respondWith(staleWhileRevalidate(request, DATA_CACHE, event));
    return;
  }

  // 4. Файлы оболочки (CSS, JS, иконки) → Cache First.
  if (SHELL_URLS.has(url.href)) {
    event.respondWith(cacheFirst(request, SHELL_CACHE));
  }
  // Остальное (например, скриншоты из манифеста) обрабатывает браузер без нас.
});

/* ------------------------------------------------------------- стратегии */

/** Cache First: сначала кэш, в сеть — только если в кэше нет. Быстро и офлайн. */
async function cacheFirst(request, cacheName) {
  const started = performance.now();
  const cached = await caches.match(request);
  if (cached) {
    log(request, 'Cache First', 'кэш', started);
    return cached;
  }
  const response = await fetch(request);
  if (response.ok) (await caches.open(cacheName)).put(request, response.clone());
  log(request, 'Cache First', 'сеть', started);
  return response;
}

/**
 * Network First: сначала сеть, а если её нет (или она тормозит дольше timeoutMs) —
 * последняя сохранённая копия из кэша. Данные свежие, когда это возможно.
 */
async function networkFirst(request, cacheName, timeoutMs = 3000) {
  const started = performance.now();
  const cache = await caches.open(cacheName);
  try {
    const response = await fetchWithTimeout(request, timeoutMs);
    if (response.ok) cache.put(request, response.clone());
    log(request, 'Network First', 'сеть', started);
    return response;
  } catch {
    const cached = await cache.match(request);
    if (cached) {
      log(request, 'Network First', 'кэш (нет сети)', started);
      return cached;
    }
    log(request, 'Network First', 'ошибка', started);
    return new Response(JSON.stringify({ error: 'offline' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

/**
 * Stale-While-Revalidate: сразу отдаём то, что есть в кэше (пусть и устаревшее),
 * а параллельно скачиваем новую версию и кладём её в кэш — к следующему разу.
 */
async function staleWhileRevalidate(request, cacheName, event) {
  const started = performance.now();
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);

  const update = fetch(request)
    .then((response) => {
      if (response.ok) cache.put(request, response.clone());
      return response;
    })
    .catch(() => undefined);

  if (cached) {
    // Не даём браузеру «усыпить» воркер, пока фоновое обновление не закончится.
    event.waitUntil(update);
    log(request, 'Stale-While-Revalidate', 'кэш + фоновое обновление', started);
    return cached;
  }
  const response = await update;
  log(request, 'Stale-While-Revalidate', response ? 'сеть' : 'ошибка', started);
  return response || Response.error();
}

/** HTML-страницы: сеть → сохранённая копия → общая офлайн-страница. */
async function pageStrategy(request) {
  const started = performance.now();
  try {
    const response = await fetchWithTimeout(request, 3000);
    if (response.ok) (await caches.open(PAGES_CACHE)).put(request, response.clone());
    log(request, 'Network First (страница)', 'сеть', started);
    return response;
  } catch {
    // ignoreSearch: «index.html?source=pwa» и «index.html» — одна и та же страница.
    const cached = await caches.match(request, { ignoreSearch: true });
    if (cached) {
      log(request, 'Network First (страница)', 'кэш (нет сети)', started);
      return cached;
    }
    log(request, 'Network First (страница)', 'офлайн-страница', started);
    return caches.match('./offline.html');
  }
}

function fetchWithTimeout(request, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    fetch(request).then(
      (res) => { clearTimeout(timer); resolve(res); },
      (err) => { clearTimeout(timer); reject(err); }
    );
  });
}

/* ---------------------------------------------- журнал для панели отладки */

// Хранится в памяти воркера: браузер может остановить воркер в простое,
// и тогда журнал начнётся заново. Для демонстрации этого достаточно.
const fetchLog = [];

async function log(request, strategy, source, started) {
  const entry = {
    time: new Date().toLocaleTimeString('ru-RU'),
    path: new URL(request.url).pathname.split('/').pop() || '/',
    strategy,
    source,
    ms: Math.round(performance.now() - started),
  };
  fetchLog.unshift(entry);
  fetchLog.length = Math.min(fetchLog.length, 40);

  // Сообщаем открытым вкладкам — панель «Под капотом» обновится сразу.
  const windows = await self.clients.matchAll({ type: 'window' });
  windows.forEach((client) => client.postMessage({ type: 'FETCH_LOG', entry }));
}
