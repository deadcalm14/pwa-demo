/*
 * Всё, что относится к PWA на стороне страницы:
 *  1. регистрация Service Worker и обновление версии;
 *  2. установка приложения (beforeinstallprompt);
 *  3. индикатор сети;
 *  4. панель «Под капотом» для демонстрации.
 */

const $ = (s) => document.querySelector(s);

/* ------------------------------------------- 1. Регистрация Service Worker */

let registration = null;

// Прогрессивное улучшение: если браузер не поддерживает SW, приложение
// просто работает как обычный сайт, только без офлайн-режима.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', registerSW);
} else {
  $('#sw-state').textContent = 'не поддерживается браузером';
}

async function registerSW() {
  try {
    // scope по умолчанию — папка, где лежит sw.js. Поэтому sw.js кладут в корень приложения.
    registration = await navigator.serviceWorker.register('./sw.js');
  } catch (err) {
    $('#sw-state').textContent = `ошибка регистрации: ${err.message}`;
    return;
  }

  // Новая версия уже скачана и ждёт (например, пользователь закрыл плашку в прошлый раз).
  if (registration.waiting && navigator.serviceWorker.controller) {
    showUpdateToast(registration.waiting);
  }

  // Браузер нашёл изменённый sw.js и начал установку новой версии.
  registration.addEventListener('updatefound', () => {
    const worker = registration.installing;
    worker.addEventListener('statechange', () => {
      // installed + есть активный контроллер = это обновление, а не первая установка.
      if (worker.state === 'installed' && navigator.serviceWorker.controller) {
        showUpdateToast(worker);
      }
      updateDebug();
    });
  });

  updateDebug();
}

// Новый воркер взял управление (после skipWaiting) — перезагружаем страницу,
// чтобы она загрузилась с новыми файлами. Флаг защищает от двойной перезагрузки.
let reloading = false;
navigator.serviceWorker?.addEventListener('controllerchange', () => {
  if (reloading) return;
  reloading = true;
  location.reload();
});

function showUpdateToast(worker) {
  const toast = $('#update-toast');
  toast.hidden = false;
  $('#update-btn').onclick = () => {
    $('#update-btn').disabled = true;
    worker.postMessage({ type: 'SKIP_WAITING' });
  };
}

/* ------------------------------------------------------- 2. Установка */

let deferredPrompt = null;

// Chromium-браузеры присылают это событие, когда приложение можно установить.
// Отменяем стандартную мини-подсказку и показываем свою кнопку.
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  deferredPrompt = event;
  $('#install-btn').hidden = false;
});

$('#install-btn').addEventListener('click', async () => {
  if (!deferredPrompt) return;
  deferredPrompt.prompt();                        // системный диалог установки
  const { outcome } = await deferredPrompt.userChoice;
  console.info('Ответ пользователя на установку:', outcome); // accepted | dismissed
  deferredPrompt = null;                          // событие можно использовать только один раз
  $('#install-btn').hidden = true;
});

window.addEventListener('appinstalled', () => {
  $('#install-btn').hidden = true;
  deferredPrompt = null;
});

$('#install-help-btn').addEventListener('click', () => $('#install-dialog').showModal());

// Как запущено приложение: во вкладке браузера или в собственном окне.
const standalone = window.matchMedia('(display-mode: standalone)');
function updateDisplayMode() {
  const isApp = standalone.matches || navigator.standalone === true; // navigator.standalone — iOS
  $('#mode-badge').hidden = !isApp;
  $('#install-help-btn').hidden = isApp;
  $('#display-mode').textContent = isApp ? 'отдельное окно (standalone)' : 'вкладка браузера';
}
standalone.addEventListener('change', updateDisplayMode);
updateDisplayMode();

/* --------------------------------------------------- 3. Индикатор сети */

// navigator.onLine === false означает «сети точно нет».
// true — только «есть подключение к сети» (например, к Wi-Fi), но не гарантия,
// что интернет работает. Поэтому учитываем и второй сигнал: Service Worker
// сообщает, удался ли последний запрос в сеть (см. обработчик FETCH_LOG ниже).
let lastRequestFailed = false;

function updateNetwork() {
  const online = navigator.onLine && !lastRequestFailed;
  $('#net-status').textContent = online ? 'В сети' : 'Без сети';
  $('#net-status').classList.toggle('is-offline', !online);
  document.body.classList.toggle('offline', !online);
}
window.addEventListener('online', () => { lastRequestFailed = false; updateNetwork(); });
window.addEventListener('offline', updateNetwork);
updateNetwork();

/* ---------------------------------------------- 4. Панель «Под капотом» */

const STATE_RU = {
  installing: 'устанавливается',
  installed: 'установлен, ждёт активации',
  activating: 'активируется',
  activated: 'активен',
  redundant: 'заменён',
};

/** Спрашиваем у воркера версию и журнал через MessageChannel (запрос → ответ). */
function askWorker(worker) {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = (e) => resolve(e.data);
    worker.postMessage({ type: 'GET_INFO' }, [channel.port2]);
    setTimeout(() => resolve(null), 1000);
  });
}

async function updateDebug() {
  const reg = registration || (await navigator.serviceWorker?.getRegistration());
  const active = reg?.active;
  const waiting = reg?.waiting;

  $('#sw-state').textContent = active
    ? STATE_RU[active.state] + (waiting ? ' · новая версия ждёт' : '')
    : reg?.installing ? STATE_RU.installing : 'не зарегистрирован';

  if (active) {
    const info = await askWorker(active);
    if (info) {
      $('#sw-version').textContent = info.version;
      renderLog(info.log);
    }
  }

  // Cache Storage доступен и со страницы, не только из воркера.
  const names = await caches.keys();
  const rows = await Promise.all(names.map(async (name) => {
    const keys = await (await caches.open(name)).keys();
    const files = keys.map((r) => new URL(r.url).pathname.split('/').pop() || '/');
    return `<li><strong>${name}</strong> <span class="muted">${keys.length} шт.</span><br><small>${files.join(', ')}</small></li>`;
  }));
  $('#cache-list').innerHTML = rows.join('') || '<li class="muted">Кэш пуст</li>';

  // Сколько места занимает приложение и сколько ему разрешено.
  if (navigator.storage?.estimate) {
    const { usage, quota } = await navigator.storage.estimate();
    const mb = (b) => (b / 1024 / 1024).toFixed(1);
    $('#storage').textContent = `${mb(usage)} МБ из ${mb(quota)} МБ`;
  }
}

function renderLog(entries) {
  const body = $('#fetch-log');
  if (!entries?.length) return;
  body.innerHTML = entries.map(rowHtml).join('');
}
function rowHtml(e) {
  const cls = e.source.startsWith('сеть') ? 'src-net' : e.source.startsWith('кэш') ? 'src-cache' : 'src-fallback';
  return `<tr><td>${e.time}</td><td>${e.path}</td><td>${e.strategy}</td><td class="${cls}">${e.source}</td><td>${e.ms}</td></tr>`;
}

// Воркер присылает каждую новую запись журнала.
navigator.serviceWorker?.addEventListener('message', (event) => {
  if (event.data?.type !== 'FETCH_LOG') return;
  const { strategy, source } = event.data.entry;

  // Запросы по стратегиям Network First показывают, есть ли на самом деле интернет.
  if (strategy.startsWith('Network First')) {
    lastRequestFailed = source !== 'сеть';
    updateNetwork();
  }

  const body = $('#fetch-log');
  if (body.querySelector('td[colspan]')) body.innerHTML = '';
  body.insertAdjacentHTML('afterbegin', rowHtml(event.data.entry));
  while (body.rows.length > 40) body.deleteRow(-1);
});

$('#debug').addEventListener('toggle', (e) => e.target.open && updateDebug());
$('#refresh-debug').addEventListener('click', updateDebug);

$('#check-update').addEventListener('click', async () => {
  // Вручную просим браузер сравнить sw.js на сервере с установленным (побайтово).
  // Браузер и сам делает эту проверку при каждом открытии страницы,
  // кнопка нужна, чтобы проверить без перезагрузки.
  await registration?.update();
  updateDebug();
});

$('#reset-all').addEventListener('click', async () => {
  if (!confirm('Удалить Service Worker, весь кэш и все траты?')) return;
  const regs = await navigator.serviceWorker.getRegistrations();
  await Promise.all(regs.map((r) => r.unregister()));
  await Promise.all((await caches.keys()).map((n) => caches.delete(n)));
  indexedDB.deleteDatabase('expenses-db');
  location.reload();
});
