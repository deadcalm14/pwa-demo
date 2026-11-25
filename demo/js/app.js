// @ts-check
/*
 * Логика интерфейса: форма, чек, итоги по категориям, курсы валют и совет дня.
 * О PWA здесь ничего нет — это обычное веб-приложение. Офлайн-режим и установку
 * добавляют manifest.webmanifest, sw.js и pwa.js, не меняя этот код.
 */
import { addExpense, deleteExpense, getExpenses } from './db.js';
import { $, h } from './dom.js';
import { formatConverted, formatRub, parseKopecks, sumKopecks } from './money.js';

/** @typedef {import('./db.js').Expense} Expense */

const CATEGORIES = [
  { id: 'food', label: 'Еда', icon: '🍔', color: '#e07a2f' },
  { id: 'transport', label: 'Транспорт', icon: '🚌', color: '#2f7fe0' },
  { id: 'home', label: 'Дом', icon: '🏠', color: '#6a4fd1' },
  { id: 'fun', label: 'Досуг', icon: '🎬', color: '#d13f7a' },
  { id: 'health', label: 'Здоровье', icon: '💊', color: '#1f9a6b' },
  { id: 'other', label: 'Другое', icon: '📦', color: '#7a8696' },
];
const categoryById = new Map(CATEGORIES.map((c) => [c.id, c]));
const dayFormat = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long' });

const form = /** @type {HTMLFormElement} */ ($('#expense-form'));
const titleInput = /** @type {HTMLInputElement} */ ($('#title'));
const amountInput = /** @type {HTMLInputElement} */ ($('#amount'));
const dateInput = /** @type {HTMLInputElement} */ ($('#date'));

/** @type {{ updated: string, rates: Record<string, number> } | null} */
let rates = null;
let totalKopecks = 0;

/*
 * Синхронизация вкладок: приложение может быть открыто в браузере и в окне
 * установленного PWA одновременно. Изменили данные в одной — остальные перерисуются.
 */
const channel = 'BroadcastChannel' in window ? new BroadcastChannel('moi-rashody') : null;
channel?.addEventListener('message', (e) => e.data === 'expenses-changed' && render());
const notifyOtherTabs = () => channel?.postMessage('expenses-changed');

/* ------------------------------------------------------------- сообщения */

let noticeTimer = 0;
/**
 * Короткое сообщение под формой. Ошибки объявляются скринридером сразу (role=alert).
 * @param {string} text
 * @param {'info' | 'error'} [kind]
 */
function notify(text, kind = 'info') {
  const el = $('#notice');
  el.textContent = text;
  el.dataset.kind = kind;
  el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  clearTimeout(noticeTimer);
  if (kind === 'info') noticeTimer = window.setTimeout(() => { el.textContent = ''; }, 4000);
}

/** @param {unknown} error */
function describeError(error) {
  if (error instanceof DOMException && error.name === 'QuotaExceededError') {
    return 'На устройстве закончилось место для данных браузера.';
  }
  return error instanceof Error ? error.message : String(error);
}

/* ------------------------------------------------------------- отрисовка */

function renderCategoryPicker() {
  const fieldset = $('#categories');
  CATEGORIES.forEach((c, i) =>
    fieldset.append(
      h('label', { class: 'chip', '--chip': c.color },
        h('input', { type: 'radio', name: 'category', value: c.id, checked: i === 0 }),
        h('span', {}, `${c.icon} ${c.label}`)
      )
    )
  );
}

async function render() {
  /** @type {Expense[]} */
  let items;
  try {
    items = await getExpenses();
  } catch (error) {
    notify(`Не удалось прочитать траты: ${describeError(error)}`, 'error');
    return;
  }

  const list = $('#expense-list');
  list.replaceChildren();
  $('#empty').hidden = items.length > 0;

  let lastDate = '';
  for (const item of items) {
    // Разделитель по дням, как на длинном чеке.
    if (item.date !== lastDate) {
      list.append(h('li', { class: 'line-day' }, dayFormat.format(new Date(`${item.date}T00:00`))));
      lastDate = item.date;
    }
    const c = categoryById.get(item.category) ?? CATEGORIES[CATEGORIES.length - 1];
    list.append(
      h('li', { class: 'line' },
        h('span', { class: 'line-icon', title: c.label, 'aria-label': c.label, role: 'img' }, c.icon),
        h('span', { class: 'line-title' }, item.title),
        h('span', { class: 'line-dots', 'aria-hidden': 'true' }),
        h('span', { class: 'line-amount' }, formatRub(item.amountKopecks)),
        h('button', {
          class: 'line-del',
          type: 'button',
          'aria-label': `Удалить «${item.title}»`,
          onclick: () => remove(item),
        }, '×')
      )
    );
  }

  totalKopecks = sumKopecks(items);
  $('#total').textContent = formatRub(totalKopecks);
  renderBreakdown(items);
  renderFx();
}

/** @param {Expense[]} items */
function renderBreakdown(items) {
  /** @type {Map<string, number>} */
  const sums = new Map();
  for (const i of items) sums.set(i.category, (sums.get(i.category) ?? 0) + i.amountKopecks);
  const max = Math.max(1, ...sums.values());

  const list = $('#breakdown');
  list.replaceChildren();
  const used = CATEGORIES.filter((c) => sums.has(c.id)).sort((a, b) => (sums.get(b.id) ?? 0) - (sums.get(a.id) ?? 0));
  if (!used.length) {
    list.append(h('li', { class: 'muted' }, 'Здесь появится распределение трат.'));
    return;
  }
  for (const c of used) {
    const sum = sums.get(c.id) ?? 0;
    list.append(
      h('li', {},
        h('span', { class: 'bar-label' }, `${c.icon} ${c.label}`),
        h('span', { class: 'bar', 'aria-hidden': 'true' },
          h('span', { style: { width: `${(sum / max) * 100}%`, background: c.color } })
        ),
        h('span', { class: 'bar-sum' }, formatRub(sum))
      )
    );
  }
}

/* --------------------------------------------- данные «с сервера» (JSON) */

// Курсы: Service Worker отдаёт их по стратегии Network First.
async function loadRates() {
  try {
    const res = await fetch('data/rates.json');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    rates = await res.json();
  } catch {
    // Нет сети и нет сохранённой копии — оставляем прошлые курсы, если они были.
  }
  renderFx();
}

function renderFx() {
  const el = $('#fx');
  if (!rates) {
    el.textContent = 'Курсы недоступны: нет сети и сохранённой копии.';
    return;
  }
  const parts = Object.entries(rates.rates).map(([code, perRub]) => formatConverted(totalKopecks, code, perRub));
  const date = new Date(rates.updated).toLocaleDateString('ru-RU');
  el.textContent = `≈ ${parts.join(', ')}. Курсы от ${date}, демо-данные.`;
}

// Совет дня: Service Worker отдаёт его по стратегии Stale-While-Revalidate.
async function loadTip() {
  const el = $('#tip-text');
  try {
    const res = await fetch('data/tips.json');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { tips } = await res.json();
    const start = new Date(new Date().getFullYear(), 0, 0).getTime();
    const dayOfYear = Math.floor((Date.now() - start) / 864e5);
    el.textContent = tips[dayOfYear % tips.length];
  } catch {
    el.textContent = 'Совет появится, когда будет сеть.';
  }
}

/* ------------------------------------------------------------ изменения */

let persistRequested = false;
/**
 * Данные существуют только на устройстве, поэтому после первой записи просим
 * браузер не удалять их при нехватке места (navigator.storage.persist).
 * Chrome решает сам по «вовлечённости», Firefox спросит пользователя.
 */
function requestPersistence() {
  if (persistRequested || !navigator.storage?.persist) return;
  persistRequested = true;
  navigator.storage.persisted().then((done) => done || navigator.storage.persist());
}

/** @param {Expense} item */
async function remove(item) {
  if (item.id == null) return;
  try {
    await deleteExpense(item.id);
    notify(`Удалено: ${item.title}`);
    notifyOtherTabs();
    await render();
  } catch (error) {
    notify(`Не удалось удалить: ${describeError(error)}`, 'error');
  }
}

amountInput.addEventListener('input', () => amountInput.setCustomValidity(''));

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const amountKopecks = parseKopecks(amountInput.value);
  if (amountKopecks === null) {
    amountInput.setCustomValidity('Введите сумму больше нуля, например 350 или 99,90');
    amountInput.reportValidity();
    return;
  }
  const data = new FormData(form);
  /** @type {Expense} */
  const expense = {
    title: titleInput.value.trim(),
    amountKopecks,
    category: String(data.get('category') ?? 'other'),
    date: dateInput.value,
    createdAt: Date.now(),
  };
  if (!expense.title) {
    titleInput.setCustomValidity('Укажите, на что потрачено');
    titleInput.reportValidity();
    titleInput.setCustomValidity('');
    return;
  }

  try {
    await addExpense(expense);
  } catch (error) {
    notify(`Не удалось сохранить: ${describeError(error)}`, 'error');
    return;
  }
  notify(`Добавлено: ${expense.title}, ${formatRub(amountKopecks)}`);
  titleInput.value = '';
  amountInput.value = '';
  titleInput.focus();
  notifyOtherTabs();
  requestPersistence();
  await render();
});

function today() {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); // локальная дата, а не UTC
  return d.toISOString().slice(0, 10);
}

/* ------------------------------------------------------------------ старт */

dateInput.value = today();
dateInput.max = today();
renderCategoryPicker();
render();
loadRates();
loadTip();

// Сеть вернулась — обновляем курсы.
window.addEventListener('online', loadRates);
