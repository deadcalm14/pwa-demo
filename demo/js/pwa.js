// @ts-check
import { DB_NAME } from './db.js';
import { $, h } from './dom.js';

/** @typedef {Event & { prompt(): Promise<void>, userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> }} BeforeInstallPromptEvent */

/** @typedef {{ createPolicy(name: string, rules: { createScriptURL(url: string): string }): { createScriptURL(url: string): string } }} TrustedTypePolicyFactoryLike */

const swContainer = 'serviceWorker' in navigator ? navigator.serviceWorker : null;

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

/** @type {ServiceWorkerRegistration | null} */
let registration = null;

// Trusted Types: регистрировать разрешено только ./sw.js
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

if (swContainer) {
  window.addEventListener('load', registerSW);
} else {
  $('#sw-state').textContent = 'не поддерживается браузером';
}

async function registerSW() {
  if (!swContainer) return;
  try {
    registration = await swContainer.register(swScriptURL, { updateViaCache: 'none' });
  } catch (error) {
    $('#sw-state').textContent = `ошибка регистрации: ${error instanceof Error ? error.message : error}`;
    return;
  }
  const reg = registration;

  if (reg.waiting && swContainer.controller) offerUpdate(reg.waiting);

  reg.addEventListener('updatefound', () => {
    const worker = reg.installing;
    worker?.addEventListener('statechange', () => {
      // installed + есть контроллер = это обновление, а не первая установка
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

// При первой установке controllerchange тоже срабатывает (из-за clients.claim),
// поэтому перезагружаем страницу только при настоящем обновлении.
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

/** @param {ServiceWorkerRegistration} reg */
// установленное приложение может долго не перезагружаться — проверяем обновления сами
function scheduleUpdateChecks(reg) {
  const HOUR = 60 * 60 * 1000;
  let lastCheck = Date.now();
  const check = () => {
    if (!navigator.onLine || Date.now() - lastCheck < 5 * 60 * 1000) return;
    lastCheck = Date.now();
    reg.update().catch(() => undefined);
  };
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && check());
  setInterval(check, HOUR);
}

/** @type {BeforeInstallPromptEvent | null} */
let deferredPrompt = null;
const installButton = /** @type {HTMLButtonElement} */ ($('#install-btn'));

// только Chromium: прячем стандартную подсказку и показываем свою кнопку
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  deferredPrompt = /** @type {BeforeInstallPromptEvent} */ (event);
  installButton.hidden = false;
});

installButton.addEventListener('click', async () => {
  if (!deferredPrompt) return;
  const prompt = deferredPrompt;
  deferredPrompt = null;
  installButton.hidden = true;
  await prompt.prompt();
  const { outcome } = await prompt.userChoice;
  console.info('Ответ пользователя на установку:', outcome);
});

window.addEventListener('appinstalled', () => {
  installButton.hidden = true;
  deferredPrompt = null;
});

const installDialog = /** @type {HTMLDialogElement} */ ($('#install-dialog'));
$('#install-help-btn').addEventListener('click', () => installDialog.showModal());

const standalone = window.matchMedia('(display-mode: standalone)');
function updateDisplayMode() {
  const isApp = standalone.matches || /** @type {{ standalone?: boolean }} */ (navigator).standalone === true;
  $('#mode-badge').hidden = !isApp;
  $('#install-help-btn').hidden = isApp;
  $('#display-mode').textContent = isApp ? 'отдельное окно (standalone)' : 'вкладка браузера';
}
standalone.addEventListener('change', updateDisplayMode);
updateDisplayMode();

// navigator.onLine не гарантирует интернет, поэтому учитываем и неудачные запросы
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

swContainer?.addEventListener('message', (event) => {
  if (event.data?.type !== 'FETCH_LOG') return;
  /** @type {LogEntry} */
  const entry = event.data.entry;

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
  await (await swContainer?.getRegistration())?.unregister();
  const names = await caches.keys();
  await Promise.all(names.filter((n) => n.startsWith('moi-rashody-')).map((n) => caches.delete(n)));
  indexedDB.deleteDatabase(DB_NAME);
  location.reload();
});
