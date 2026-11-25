// @ts-check
/*
 * Service Worker демо-приложения «Мои расходы».
 *
 * Service Worker — скрипт, который браузер запускает отдельно от страницы
 * (в своём потоке, без доступа к DOM). Он стоит между страницей и сетью
 * и перехватывает запросы страниц из своей области (scope).
 *
 * Жизненный цикл:  install  →  (waiting)  →  activate  →  fetch / message
 *
 * Новая версия выпускается автоматически: `npm run build` пересчитывает хэши
 * файлов оболочки в блоке <precache> ниже. Изменился хоть один файл —
 * изменился sw.js — браузер устанавливает новую версию.
 */

/** `self` в файле воркера — это ServiceWorkerGlobalScope (приведение типа для проверки tsc). */
const sw = /** @type {ServiceWorkerGlobalScope} */ (/** @type {unknown} */ (self));

// <precache> — генерируется `npm run build`, не редактируйте вручную
const VERSION = 'a72277a2';
/** @type {{ url: string, revision: string }[]} */
const PRECACHE = [
  { url: './', revision: '8ffdedb08569fbe6' },
  { url: './index.html', revision: '8ffdedb08569fbe6' },
  { url: './offline.html', revision: '765bc956797faf80' },
  { url: './manifest.webmanifest', revision: '317db6494d62bbe7' },
  { url: './css/styles.css', revision: '30595450cd887d6e' },
  { url: './js/app.js', revision: 'b848522ddebee6dc' },
  { url: './js/db.js', revision: 'a1a23624e0f65ea9' },
  { url: './js/dom.js', revision: '9f318efc2b608d46' },
  { url: './js/money.js', revision: '446233c5587b5030' },
  { url: './js/pwa.js', revision: 'c598114e160cfeb5' },
  { url: './icons/favicon.svg', revision: '58d588092ad130c0' },
  { url: './icons/icon-192.png', revision: 'd7167a0a973dce35' },
  { url: './icons/icon-512.png', revision: 'd2de80c21bb9012f' },
];
// </precache>

/*
 * Имена кэшей начинаются с идентификатора приложения. Cache Storage общий
 * для всего origin: на GitHub Pages все проекты вида login.github.io/* живут
 * на одном origin, и удалять «все кэши, кроме своих» нельзя — снесём чужие.
 */
const APP = 'moi-rashody';
const SHELL_CACHE = `${APP}-shell-${VERSION}`; // оболочка, привязана к версии
const PAGES_CACHE = `${APP}-pages-${VERSION}`; // HTML ссылается на файлы оболочки той же версии
const DATA_CACHE = `${APP}-data`;              // данные не зависят от версии кода: переживают обновления
const KEEP = new Set([SHELL_CACHE, PAGES_CACHE, DATA_CACHE]);

const DATA_URLS = ['./data/rates.json', './data/tips.json'];
const REVISION_HEADER = 'x-precache-revision';
const NETWORK_TIMEOUT_MS = 3000;
const PRECACHE_URLS = new Set(PRECACHE.map((e) => new URL(e.url, sw.location.href).href));

/* ---------------------------------------------------------------- install */

sw.addEventListener('install', (event) => {
  // waitUntil не даёт браузеру считать установку завершённой, пока промис не выполнится.
  // Если precache() отклонится — установка провалится, браузер повторит её позже,
  // а пользователи продолжат работать со старой, целостной версией.
  event.waitUntil(Promise.all([precache(), warmDataCache()]));
  // skipWaiting() здесь специально НЕ вызываем: новая версия ждёт,
  // пока пользователь сам нажмёт «Обновить» (см. обработчик message).
});

async function precache() {
  const cache = await caches.open(SHELL_CACHE);
  await Promise.all(
    PRECACHE.map(async ({ url, revision }) => {
      // 1. Файл не менялся с прошлой версии — копируем из старого кэша без сети.
      const previous = await findPrecached(url, revision);
      if (previous) return cache.put(url, previous);

      // 2. cache: 'reload' — в обход HTTP-кэша браузера. Иначе addAll() мог бы взять
      //    файл, закэшированный сервером (GitHub Pages: max-age=600), и в кэш попала бы
      //    смесь старых и новых файлов.
      const response = await fetch(new Request(url, { cache: 'reload' }));
      if (!response.ok) throw new Error(`precache: ${url} → HTTP ${response.status}`);
      const body = await response.arrayBuffer();

      // 3. Проверка целостности: содержимое должно совпасть с ревизией из build-скрипта.
      //    Не совпало — CDN ещё раздаёт старую копию: прерываем установку.
      const actual = (await sha256(body)).slice(0, 16);
      if (actual !== revision) {
        throw new Error(`precache: ${url} — ожидалась ревизия ${revision}, получена ${actual}`);
      }

      // Пересоздаём ответ: так в кэш не попадёт «redirected»-ответ (Safari откажется
      // отдавать его на навигацию), а заодно сохраняем ревизию в заголовке.
      const headers = new Headers(response.headers);
      headers.set(REVISION_HEADER, revision);
      return cache.put(url, new Response(body, { status: 200, headers }));
    })
  );
}

/**
 * Прогрев кэша данных («on install, not as a dependency» из Offline Cookbook).
 * При первом визите страница запрашивает курсы раньше, чем воркер начинает её
 * контролировать, и без прогрева данные появились бы в кэше только со второго визита.
 * Ошибки не прерывают установку: данные — не часть оболочки.
 */
async function warmDataCache() {
  const cache = await caches.open(DATA_CACHE);
  await Promise.all(
    DATA_URLS.map((url) =>
      fetch(new Request(url, { cache: 'reload' }))
        .then((response) => (response.ok ? cache.put(url, response) : undefined))
        .catch(() => undefined)
    )
  );
}

/**
 * Ищет файл с той же ревизией в кэшах оболочки прошлых версий.
 * @param {string} url
 * @param {string} revision
 */
async function findPrecached(url, revision) {
  for (const name of await caches.keys()) {
    if (!name.startsWith(`${APP}-shell-`) || name === SHELL_CACHE) continue;
    const cached = await (await caches.open(name)).match(url);
    if (cached?.headers.get(REVISION_HEADER) === revision) return cached;
  }
  return undefined;
}

/** @param {ArrayBuffer} data */
async function sha256(data) {
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/* --------------------------------------------------------------- activate */

sw.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // Navigation preload: браузер начинает загрузку HTML параллельно с запуском
      // воркера, а не после него. Экономит время холодного старта воркера.
      await sw.registration.navigationPreload?.enable();

      // Удаляем только СВОИ кэши прошлых версий.
      const names = await caches.keys();
      await Promise.all(
        names.filter((n) => n.startsWith(`${APP}-`) && !KEEP.has(n)).map((n) => caches.delete(n))
      );
      // Берём под контроль уже открытые вкладки без перезагрузки.
      await sw.clients.claim();
    })()
  );
});

/* ---------------------------------------------------------------- message */

sw.addEventListener('message', (event) => {
  const type = event.data?.type;
  if (type === 'SKIP_WAITING') {
    // Пользователь согласился обновиться: новая версия сразу становится активной.
    sw.skipWaiting();
  }
  if (type === 'GET_INFO') {
    // Страница спрашивает версию и журнал (для панели «Под капотом»).
    event.ports[0]?.postMessage({ version: VERSION, log: fetchLog });
  }
});

/* ------------------------------------------------------------------ fetch */

sw.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Кэшировать можно только GET. Чужие домены не трогаем — пусть идут в сеть как обычно.
  if (request.method !== 'GET' || url.origin !== sw.location.origin) return;

  // 1. Переходы между страницами → Network First + офлайн-страница.
  if (request.mode === 'navigate') {
    event.respondWith(pageStrategy(event));
    return;
  }
  // 2. Курсы валют: важна свежесть → Network First.
  if (url.pathname.endsWith('/data/rates.json')) {
    event.respondWith(networkFirst(event, DATA_CACHE));
    return;
  }
  // 3. Советы дня: важна скорость, свежесть не критична → Stale-While-Revalidate.
  if (url.pathname.endsWith('/data/tips.json')) {
    event.respondWith(staleWhileRevalidate(event, DATA_CACHE));
    return;
  }
  // 4. Файлы оболочки → Cache First.
  if (PRECACHE_URLS.has(url.href)) {
    event.respondWith(cacheFirst(event));
  }
  // Остальное (скриншоты из манифеста и т. п.) браузер загрузит сам.
});

/* ------------------------------------------------------------- стратегии */

/**
 * Cache First: ответ из кэша оболочки; в сеть — только если файла там нет.
 * @param {FetchEvent} event
 */
async function cacheFirst(event) {
  const started = performance.now();
  const cached = await (await caches.open(SHELL_CACHE)).match(event.request);
  if (cached) {
    report(event, 'Cache First', 'кэш', started);
    return cached;
  }
  report(event, 'Cache First', 'сеть', started);
  return fetch(event.request);
}

/**
 * Network First: свежий ответ из сети; нет сети или она молчит дольше таймаута —
 * последняя сохранённая копия. Запрос в сеть при этом не отменяется: если ответ
 * придёт позже, он обновит кэш к следующему разу.
 * @param {FetchEvent} event
 * @param {string} cacheName
 */
async function networkFirst(event, cacheName) {
  const started = performance.now();
  const cache = await caches.open(cacheName);
  const network = fetch(event.request).then((response) => {
    if (response.ok) event.waitUntil(cache.put(event.request, response.clone()));
    return response;
  });
  event.waitUntil(network.catch(() => undefined));

  try {
    const response = await withTimeout(network, NETWORK_TIMEOUT_MS);
    report(event, 'Network First', 'сеть', started);
    return response;
  } catch {
    const cached = await cache.match(event.request);
    if (cached) {
      report(event, 'Network First', 'кэш (нет сети)', started);
      return cached;
    }
    report(event, 'Network First', 'ошибка', started);
    return new Response(JSON.stringify({ error: 'offline' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

/**
 * Stale-While-Revalidate: сразу отдаём копию из кэша (пусть и устаревшую),
 * а параллельно скачиваем свежую и кладём в кэш — к следующему разу.
 * @param {FetchEvent} event
 * @param {string} cacheName
 */
async function staleWhileRevalidate(event, cacheName) {
  const started = performance.now();
  const cache = await caches.open(cacheName);
  const cached = await cache.match(event.request);
  const update = fetch(event.request)
    .then(async (response) => {
      if (response.ok) await cache.put(event.request, response.clone());
      return response;
    })
    .catch(() => undefined);

  if (cached) {
    event.waitUntil(update); // не даём браузеру остановить воркер до конца обновления
    report(event, 'Stale-While-Revalidate', 'кэш + фоновое обновление', started);
    return cached;
  }
  const response = await update;
  report(event, 'Stale-While-Revalidate', response ? 'сеть' : 'ошибка', started);
  return response ?? Response.error();
}

/**
 * HTML-страницы: сеть (через navigation preload) → сохранённая копия → офлайн-страница.
 * @param {FetchEvent} event
 */
async function pageStrategy(event) {
  const started = performance.now();
  const strategy = 'Network First (страница)';
  try {
    // preloadResponse — запрос, который браузер начал ещё до запуска воркера.
    const network = Promise.resolve(event.preloadResponse).then((r) => r ?? fetch(event.request));
    const response = await withTimeout(network, NETWORK_TIMEOUT_MS);
    if (response.ok) {
      // Копию делаем сразу: после return браузер начнёт читать тело ответа,
      // и clone() внутри асинхронного .then() упал бы с «body already used».
      const copy = response.clone();
      event.waitUntil(caches.open(PAGES_CACHE).then((c) => c.put(event.request, copy)));
    }
    report(event, strategy, 'сеть', started);
    return response;
  } catch {
    // ignoreSearch: «./?source=pwa» (start_url) и «./» — одна и та же страница.
    const options = { ignoreSearch: true };
    const cached =
      (await (await caches.open(PAGES_CACHE)).match(event.request, options)) ??
      (await (await caches.open(SHELL_CACHE)).match(event.request, options));
    if (cached) {
      report(event, strategy, 'кэш (нет сети)', started);
      return cached;
    }
    report(event, strategy, 'офлайн-страница', started);
    return (await (await caches.open(SHELL_CACHE)).match('./offline.html')) ?? Response.error();
  }
}

/**
 * @template T
 * @param {Promise<T>} promise
 * @param {number} ms
 * @returns {Promise<T>}
 */
function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); }
    );
  });
}

/* ---------------------------------------------- журнал для панели отладки */

/**
 * Хранится в памяти воркера: браузер может остановить воркер в простое,
 * и журнал начнётся заново. Для демонстрации этого достаточно.
 * @type {{ time: string, path: string, strategy: string, source: string, ms: number }[]}
 */
const fetchLog = [];

/**
 * @param {FetchEvent} event
 * @param {string} strategy
 * @param {string} source
 * @param {number} started
 */
function report(event, strategy, source, started) {
  const entry = {
    time: new Date().toLocaleTimeString('ru-RU'),
    path: decodeURIComponent(new URL(event.request.url).pathname.split('/').pop() || '/'),
    strategy,
    source,
    ms: Math.round(performance.now() - started),
  };
  fetchLog.unshift(entry);
  fetchLog.length = Math.min(fetchLog.length, 40);

  // Сообщаем открытым вкладкам: панель «Под капотом» обновится сразу.
  event.waitUntil(
    sw.clients.matchAll({ type: 'window' }).then((windows) =>
      windows.forEach((client) => client.postMessage({ type: 'FETCH_LOG', entry }))
    )
  );
}
