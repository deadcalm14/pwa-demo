// @ts-check
/*
 * Всё, что относится к PWA на стороне страницы:
 *  1. регистрация Service Worker и обновление версии;
 *  2. установка приложения (beforeinstallprompt);
 *  3. индикатор сети;
 *  4. панель «Под капотом» для демонстрации.
 */
import { DB_NAME } from './db.js';
import { $, h } from './dom.js';

/**
 * Событие beforeinstallprompt есть только в Chromium и не входит в стандартные типы DOM.
 * @typedef {Event & { prompt(): Promise<void>, userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> }} BeforeInstallPromptEvent
 */

/**
 * Минимальное описание window.trustedTypes (есть пока только в Chromium).
 * @typedef {{ createPolicy(name: string, rules: { createScriptURL(url: string): string }): { createScriptURL(url: string): string } }} TrustedTypePolicyFactoryLike
 */

const swContainer = 'serviceWorker' in navigator ? navigator.serviceWorker : null;

/* ------------------------------------------------------------ плашки */

/**
 * @param {string} text
 * @param {string} actionLabel
 * @param {() => void} onAction
 */
function showToast(text, actionLabel, onAction) {
  const toast = $('#toast');
  const button = /** @type {HTMLButtonElement} */ ($('#toast-action'));
  $('#toast-text').textContent = text;
  button.textContent = actionLabel;
  button.disabled = false;
  button.onclick = () => {
    button.disabled = true;
    onAction();
  };
  toast.hidden = false;
}

/* ------------------------------------------- 1. Регистрация Service Worker */

/** @type {ServiceWorkerRegistration | null} */
let registration = null;

/*
 * Trusted Types (CSP require-trusted-types-for 'script'): браузер не принимает
 * обычные строки в «опасных» API — innerHTML, eval и URL скриптов, включая
 * serviceWorker.register(). Политика «pwa» пропускает ровно один адрес — наш воркер.
 * В браузерах без Trusted Types используется обычная строка.
 */
const SW_URL = './sw.js';
const trustedTypes = /** @type {{ trustedTypes?: TrustedTypePolicyFactoryLike }} */ (/** @type {unknown} */ (window)).trustedTypes;
const swScriptURL = trustedTypes
  ? trustedTypes.createPolicy('pwa', {
      /** @param {string} url */
      createScriptURL(url) {
        if (url !== SW_URL) throw new TypeError(`Запрещённый URL скрипта: ${url}`);
        return url;
      },
    }).createScriptURL(SW_URL)
  : SW_URL;

// Прогрессивное улучшение: без поддержки SW приложение работает как обычный сайт.
if (swContainer) {
  window.addEventListener('load', registerSW);
} else {
  $('#sw-state').textContent = 'не поддерживается браузером';
}

async function registerSW() {
  if (!swContainer) return;
  try {
    // scope по умолчанию — папка, где лежит sw.js. Поэтому sw.js кладут в корень приложения.
    // updateViaCache: 'none' — при проверке обновлений не брать sw.js из HTTP-кэша.
    registration = await swContainer.register(swScriptURL, { updateViaCache: 'none' });
  } catch (error) {
    $('#sw-state').textContent = `ошибка регистрации: ${error instanceof Error ? error.message : error}`;
    return;
  }
  const reg = registration;

  // Новая версия уже скачана и ждёт (например, пользователь закрыл вкладку, не нажав «Обновить»).
  if (reg.waiting && swContainer.controller) offerUpdate(reg.waiting);

  // Браузер нашёл изменённый sw.js и начал установку новой версии.
  reg.addEventListener('updatefound', () => {
    const worker = reg.installing;
    worker?.addEventListener('statechange', () => {
      // installed + есть активный воркер = это обновление, а не первая установка.
      if (worker.state === 'installed' && swContainer.controller) offerUpdate(worker);
      updateDebug();
    });
  });

  scheduleUpdateChecks(reg);
  updateDebug();
}

/** @param {ServiceWorker} worker */
function offerUpdate(worker) {
  showToast('Доступна новая версия приложения.', 'Обновить', () => {
    reloadRequested = true;
    worker.postMessage({ type: 'SKIP_WAITING' });
  });
}

/*
 * controllerchange срабатывает в двух разных ситуациях:
 *  — первая установка: воркер вызвал clients.claim() и взял под контроль страницу,
 *    которая и так загружена из сети. Перезагружать нельзя — пользователь мог уже
 *    начать вводить трату (это была ошибка в первой версии демо);
 *  — обновление: новая версия активирована. Если пользователь нажал «Обновить» в этой
 *    вкладке — перезагружаем; если в другой — предлагаем, а не перезагружаем молча.
 */
let wasControlled = Boolean(swContainer?.controller);
let reloadRequested = false;
swContainer?.addEventListener('controllerchange', () => {
  if (!wasControlled) {
    wasControlled = true;
    updateDebug();
    return;
  }
  if (reloadRequested) location.reload();
  else showToast('Приложение обновилось в другой вкладке.', 'Перезагрузить', () => location.reload());
});

/**
 * Установленное приложение может неделями висеть открытым в своём окне,
 * а браузер сам проверяет обновления только при переходах между страницами.
 * Поэтому проверяем при возвращении в приложение и раз в час.
 * @param {ServiceWorkerRegistration} reg
 */
function scheduleUpdateChecks(reg) {
  const HOUR = 60 * 60 * 1000;
  let lastCheck = Date.now();
  const check = () => {
    if (!navigator.onLine || Date.now() - lastCheck < 5 * 60 * 1000) return;
    lastCheck = Date.now();
    reg.update().catch(() => undefined); // без сети — просто попробуем позже
  };
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && check());
  setInterval(check, HOUR);
}

/* ------------------------------------------------------- 2. Установка */

/** @type {BeforeInstallPromptEvent | null} */
let deferredPrompt = null;
const installButton = /** @type {HTMLButtonElement} */ ($('#install-btn'));

// Chromium-браузеры присылают это событие, когда приложение можно установить.
// Отменяем стандартную мини-подсказку и показываем свою кнопку.
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  deferredPrompt = /** @type {BeforeInstallPromptEvent} */ (event);
  installButton.hidden = false;
});

installButton.addEventListener('click', async () => {
  if (!deferredPrompt) return;
  const prompt = deferredPrompt;
  deferredPrompt = null; // событие можно использовать только один раз
  installButton.hidden = true;
  await prompt.prompt(); // системный диалог установки
  const { outcome } = await prompt.userChoice; // accepted | dismissed
  console.info('Ответ пользователя на установку:', outcome);
});

window.addEventListener('appinstalled', () => {
  installButton.hidden = true;
  deferredPrompt = null;
});

const installDialog = /** @type {HTMLDialogElement} */ ($('#install-dialog'));
$('#install-help-btn').addEventListener('click', () => installDialog.showModal());

// Как запущено приложение: во вкладке браузера или в собственном окне.
const standalone = window.matchMedia('(display-mode: standalone)');
function updateDisplayMode() {
  // navigator.standalone — нестандартное свойство Safari на iOS.
  const isApp = standalone.matches || /** @type {{ standalone?: boolean }} */ (navigator).standalone === true;
  $('#mode-badge').hidden = !isApp;
  $('#install-help-btn').hidden = isApp;
  $('#display-mode').textContent = isApp ? 'отдельное окно (standalone)' : 'вкладка браузера';
}
standalone.addEventListener('change', updateDisplayMode);
updateDisplayMode();

/* --------------------------------------------------- 3. Индикатор сети */

/*
 * navigator.onLine === false означает «сети точно нет».
 * true — только «есть подключение» (например, к Wi-Fi), но не гарантия, что интернет
 * работает. Поэтому учитываем и второй сигнал: удался ли последний запрос в сеть
 * по стратегии Network First (воркер сообщает об этом в журнале).
 */
let lastRequestFailed = false;

function updateNetwork() {
  const online = navigator.onLine && !lastRequestFailed;
  const status = $('#net-status');
  status.textContent = online ? 'В сети' : 'Без сети';
  status.classList.toggle('is-offline', !online);
  document.body.classList.toggle('offline', !online);
}
window.addEventListener('online', () => {
  lastRequestFailed = false;
  updateNetwork();
});
window.addEventListener('offline', updateNetwork);
updateNetwork();

/* ---------------------------------------------- 4. Панель «Под капотом» */

/** @typedef {{ time: string, path: string, strategy: string, source: string, ms: number }} LogEntry */

/** @type {Record<string, string>} */
const STATE_RU = {
  parsed: 'загружен',
  installing: 'устанавливается',
  installed: 'установлен, ждёт активации',
  activating: 'активируется',
  activated: 'активен',
  redundant: 'заменён',
};

/**
 * Запрос → ответ через MessageChannel: у каждого запроса свой канал для ответа.
 * @param {ServiceWorker} worker
 * @returns {Promise<{ version: string, log: LogEntry[] } | null>}
 */
function askWorker(worker) {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(null), 1000);
    channel.port1.onmessage = (e) => {
      clearTimeout(timer);
      resolve(e.data);
    };
    worker.postMessage({ type: 'GET_INFO' }, [channel.port2]);
  });
}

async function updateDebug() {
  const reg = registration ?? (await swContainer?.getRegistration()) ?? null;
  const active = reg?.active;

  $('#sw-state').textContent = active
    ? STATE_RU[active.state] + (reg?.waiting ? ', новая версия ждёт' : '')
    : reg?.installing ? STATE_RU.installing : 'не зарегистрирован';

  if (active) {
    const info = await askWorker(active);
    if (info) {
      $('#sw-version').textContent = info.version;
      renderLog(info.log);
    }
  }

  // Cache Storage доступен и со страницы, не только из воркера.
  const names = (await caches.keys()).sort();
  const cacheList = $('#cache-list');
  cacheList.replaceChildren();
  for (const name of names) {
    const keys = await (await caches.open(name)).keys();
    const files = keys.map((r) => decodeURIComponent(new URL(r.url).pathname.split('/').pop() || '/'));
    cacheList.append(
      h('li', {},
        h('strong', {}, name), ' ', h('span', { class: 'muted' }, `${keys.length} шт.`),
        h('br'), h('small', {}, files.join(', '))
      )
    );
  }
  if (!names.length) cacheList.append(h('li', { class: 'muted' }, 'Кэш пуст'));

  // Сколько места занимает приложение, сколько разрешено и защищены ли данные от удаления.
  if (navigator.storage?.estimate) {
    const { usage = 0, quota = 0 } = await navigator.storage.estimate();
    const persisted = await navigator.storage.persisted?.();
    const mb = (/** @type {number} */ b) => (b / 1024 / 1024).toFixed(1);
    $('#storage').textContent = `${mb(usage)} МБ из ${mb(quota)} МБ` + (persisted ? ', постоянное' : '');
  }
}

/** @param {LogEntry} e */
function logRow(e) {
  const kind = e.source.startsWith('сеть') ? 'src-net' : e.source.startsWith('кэш') ? 'src-cache' : 'src-fallback';
  return h('tr', {},
    h('td', {}, e.time), h('td', {}, e.path), h('td', {}, e.strategy),
    h('td', { class: kind }, e.source), h('td', {}, e.ms)
  );
}

/** @param {LogEntry[]} entries */
function renderLog(entries) {
  if (!entries.length) return;
  $('#fetch-log').replaceChildren(...entries.map(logRow));
}

// Воркер присылает каждую новую запись журнала.
swContainer?.addEventListener('message', (event) => {
  if (event.data?.type !== 'FETCH_LOG') return;
  /** @type {LogEntry} */
  const entry = event.data.entry;

  // Запросы по стратегии Network First показывают, есть ли на самом деле интернет.
  if (entry.strategy.startsWith('Network First')) {
    lastRequestFailed = entry.source !== 'сеть';
    updateNetwork();
  }

  const body = $('#fetch-log');
  body.querySelector('.log-empty')?.remove();
  body.prepend(logRow(entry));
  while (body.children.length > 40) body.lastElementChild?.remove();
});

$('#debug').addEventListener('toggle', (e) => /** @type {HTMLDetailsElement} */ (e.target).open && updateDebug());
$('#refresh-debug').addEventListener('click', updateDebug);

$('#check-update').addEventListener('click', async () => {
  // Просим браузер сравнить sw.js на сервере с установленным (побайтово).
  // Браузер и сам делает это при каждом переходе; кнопка — чтобы не перезагружать страницу.
  try {
    await registration?.update();
  } catch {
    $('#sw-state').textContent = 'не удалось проверить обновление: нет сети';
    return;
  }
  updateDebug();
});

const resetDialog = /** @type {HTMLDialogElement} */ ($('#reset-dialog'));
$('#reset-all').addEventListener('click', () => resetDialog.showModal());
resetDialog.addEventListener('close', async () => {
  if (resetDialog.returnValue !== 'confirm') return;
  // getRegistration() без аргументов — регистрация, управляющая этой страницей.
  // getRegistrations() вернул бы и воркеры других приложений на этом origin.
  await (await swContainer?.getRegistration())?.unregister();
  // Удаляем только свои кэши: на общем origin могут быть кэши других приложений.
  const names = await caches.keys();
  await Promise.all(names.filter((n) => n.startsWith('moi-rashody-')).map((n) => caches.delete(n)));
  indexedDB.deleteDatabase(DB_NAME); // удалится, когда страница закроет соединение при перезагрузке
  location.reload();
});
