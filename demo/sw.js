// @ts-check

// self в воркере — ServiceWorkerGlobalScope (приведение типа для tsc)
const sw = /** @type {ServiceWorkerGlobalScope} */ (/** @type {unknown} */ (self));

// <precache> — генерируется `npm run build`, не редактируйте вручную
const VERSION = '0114e57c';
/** @type {{ url: string, revision: string }[]} */
const PRECACHE = [
  { url: './', revision: '758625c6377c0bd0' },
  { url: './index.html', revision: '758625c6377c0bd0' },
  { url: './offline.html', revision: '175afeefeaa19810' },
  { url: './manifest.webmanifest', revision: '317db6494d62bbe7' },
  { url: './css/styles.css', revision: 'e67b3916b6c6f541' },
  { url: './js/app.js', revision: 'cf95a5fea5c756f9' },
  { url: './js/db.js', revision: 'f5ff36e52da42eb3' },
  { url: './js/dom.js', revision: 'e3ca1822be3aa49c' },
  { url: './js/money.js', revision: '0d32c559b4b78ca8' },
  { url: './js/pwa.js', revision: '5147be03015424b6' },
  { url: './icons/favicon.svg', revision: '58d588092ad130c0' },
  { url: './icons/icon-192.png', revision: 'd7167a0a973dce35' },
  { url: './icons/icon-512.png', revision: 'd2de80c21bb9012f' },
];
// </precache>

// префикс, чтобы не трогать кэши других приложений на том же домене
const APP = 'moi-rashody';
const SHELL_CACHE = `${APP}-shell-${VERSION}`;
const PAGES_CACHE = `${APP}-pages-${VERSION}`;
const DATA_CACHE = `${APP}-data`;
const KEEP = new Set([SHELL_CACHE, PAGES_CACHE, DATA_CACHE]);

const DATA_URLS = ['./data/rates.json', './data/tips.json'];
const REVISION_HEADER = 'x-precache-revision';
const NETWORK_TIMEOUT_MS = 3000;
const PRECACHE_URLS = new Set(PRECACHE.map((e) => new URL(e.url, sw.location.href).href));

sw.addEventListener('install', (event) => {
  event.waitUntil(Promise.all([precache(), warmDataCache()]));
});

async function precache() {
  const cache = await caches.open(SHELL_CACHE);
  await Promise.all(
    PRECACHE.map(async ({ url, revision }) => {
      // файл не изменился — берём из кэша прошлой версии
      const previous = await findPrecached(url, revision);
      if (previous) return cache.put(url, previous);

      // cache: 'reload' — мимо HTTP-кэша браузера
      const response = await fetch(new Request(url, { cache: 'reload' }));
      if (!response.ok) throw new Error(`precache: ${url} → HTTP ${response.status}`);
      const body = await response.arrayBuffer();

      // содержимое должно совпасть с хэшем из build-скрипта
      const actual = (await sha256(body)).slice(0, 16);
      if (actual !== revision) {
        throw new Error(`precache: ${url} — ожидалась ревизия ${revision}, получена ${actual}`);
      }

      const headers = new Headers(response.headers);
      headers.set(REVISION_HEADER, revision);
      return cache.put(url, new Response(body, { status: 200, headers }));
    })
  );
}

// курсы и советы в кэш сразу при установке, ошибки не критичны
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

sw.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      await sw.registration.navigationPreload?.enable();

      // удаляем только свои кэши старых версий
      const names = await caches.keys();
      await Promise.all(
        names.filter((n) => n.startsWith(`${APP}-`) && !KEEP.has(n)).map((n) => caches.delete(n))
      );
      await sw.clients.claim();
    })()
  );
});

sw.addEventListener('message', (event) => {
  const type = event.data?.type;
  if (type === 'SKIP_WAITING') {
    sw.skipWaiting();
  }
  if (type === 'GET_INFO') {
    event.ports[0]?.postMessage({ version: VERSION, log: fetchLog });
  }
});

sw.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  if (request.method !== 'GET' || url.origin !== sw.location.origin) return;

  // HTML-страницы
  if (request.mode === 'navigate') {
    event.respondWith(pageStrategy(event));
    return;
  }
  // курсы: сначала сеть
  if (url.pathname.endsWith('/data/rates.json')) {
    event.respondWith(networkFirst(event, DATA_CACHE));
    return;
  }
  // советы: сразу из кэша, обновление в фоне
  if (url.pathname.endsWith('/data/tips.json')) {
    event.respondWith(staleWhileRevalidate(event, DATA_CACHE));
    return;
  }
  // файлы приложения: сначала кэш
  if (PRECACHE_URLS.has(url.href)) {
    event.respondWith(cacheFirst(event));
  }
});

/** @param {FetchEvent} event */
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
    event.waitUntil(update);
    report(event, 'Stale-While-Revalidate', 'кэш + фоновое обновление', started);
    return cached;
  }
  const response = await update;
  report(event, 'Stale-While-Revalidate', response ? 'сеть' : 'ошибка', started);
  return response ?? Response.error();
}

/** @param {FetchEvent} event */
async function pageStrategy(event) {
  const started = performance.now();
  const strategy = 'Network First (страница)';
  try {
    const network = Promise.resolve(event.preloadResponse).then((r) => r ?? fetch(event.request));
    const response = await withTimeout(network, NETWORK_TIMEOUT_MS);
    if (response.ok) {
      const copy = response.clone(); // клонируем до return, тело читается один раз
      event.waitUntil(caches.open(PAGES_CACHE).then((c) => c.put(event.request, copy)));
    }
    report(event, strategy, 'сеть', started);
    return response;
  } catch {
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

/** @type {{ time: string, path: string, strategy: string, source: string, ms: number }[]} */
const fetchLog = []; // журнал для панели «Под капотом»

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

  event.waitUntil(
    sw.clients.matchAll({ type: 'window' }).then((windows) =>
      windows.forEach((client) => client.postMessage({ type: 'FETCH_LOG', entry }))
    )
  );
}
