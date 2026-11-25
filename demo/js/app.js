/*
 * Логика интерфейса: форма, чек, итоги по категориям, курсы валют и совет дня.
 * О PWA здесь ничего нет — это обычное веб-приложение. Офлайн-режим и установку
 * добавляют manifest.webmanifest, sw.js и pwa.js, не меняя этот код.
 */
import { addExpense, deleteExpense, getExpenses } from './db.js';

const CATEGORIES = [
  { id: 'food', label: 'Еда', icon: '🍔', color: '#e07a2f' },
  { id: 'transport', label: 'Транспорт', icon: '🚌', color: '#2f7fe0' },
  { id: 'home', label: 'Дом', icon: '🏠', color: '#6a4fd1' },
  { id: 'fun', label: 'Досуг', icon: '🎬', color: '#d13f7a' },
  { id: 'health', label: 'Здоровье', icon: '💊', color: '#1f9a6b' },
  { id: 'other', label: 'Другое', icon: '📦', color: '#7a8696' },
];
const byId = Object.fromEntries(CATEGORIES.map((c) => [c.id, c]));

const rub = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', maximumFractionDigits: 2 });
const dayFormat = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long' });

const form = document.querySelector('#expense-form');
const list = document.querySelector('#expense-list');
const empty = document.querySelector('#empty');
const totalEl = document.querySelector('#total');
const breakdown = document.querySelector('#breakdown');
const fxEl = document.querySelector('#fx');

let rates = null;      // курсы валют из data/rates.json
let lastTotal = 0;

/* ------------------------------------------------------------- категории */

function renderCategoryPicker() {
  const fieldset = form.querySelector('.categories');
  CATEGORIES.forEach((c, i) => {
    const label = document.createElement('label');
    label.className = 'chip';
    label.style.setProperty('--chip', c.color);
    label.innerHTML = `<input type="radio" name="category" value="${c.id}" ${i === 0 ? 'checked' : ''}>
      <span>${c.icon} ${c.label}</span>`;
    fieldset.append(label);
  });
}

/* ------------------------------------------------------------- отрисовка */

async function render() {
  const items = await getExpenses();
  list.replaceChildren();
  empty.hidden = items.length > 0;

  let lastDate = null;
  for (const item of items) {
    // Разделитель по дням, как на длинном чеке.
    if (item.date !== lastDate) {
      const day = document.createElement('li');
      day.className = 'line-day';
      day.textContent = dayFormat.format(new Date(item.date + 'T00:00'));
      list.append(day);
      lastDate = item.date;
    }
    const c = byId[item.category] || byId.other;
    const li = document.createElement('li');
    li.className = 'line';
    li.innerHTML = `
      <span class="line-icon" title="${c.label}">${c.icon}</span>
      <span class="line-title"></span>
      <span class="line-dots" aria-hidden="true"></span>
      <span class="line-amount">${rub.format(item.amount)}</span>
      <button class="line-del" aria-label="Удалить">×</button>`;
    li.querySelector('.line-title').textContent = item.title; // textContent — защита от XSS
    li.querySelector('.line-del').addEventListener('click', async () => {
      await deleteExpense(item.id);
      render();
    });
    list.append(li);
  }

  lastTotal = items.reduce((sum, i) => sum + i.amount, 0);
  totalEl.textContent = rub.format(lastTotal);
  renderBreakdown(items);
  renderFx();
}

function renderBreakdown(items) {
  const sums = {};
  items.forEach((i) => { sums[i.category] = (sums[i.category] || 0) + i.amount; });
  const max = Math.max(1, ...Object.values(sums));

  breakdown.replaceChildren();
  const sorted = CATEGORIES.filter((c) => sums[c.id]).sort((a, b) => sums[b.id] - sums[a.id]);
  if (!sorted.length) {
    breakdown.innerHTML = '<li class="muted">Здесь появится распределение трат.</li>';
    return;
  }
  for (const c of sorted) {
    const li = document.createElement('li');
    li.innerHTML = `
      <span class="bar-label">${c.icon} ${c.label}</span>
      <span class="bar"><span style="width:${(sums[c.id] / max) * 100}%; background:${c.color}"></span></span>
      <span class="bar-sum">${rub.format(sums[c.id])}</span>`;
    breakdown.append(li);
  }
}

/* --------------------------------------------- данные «с сервера» (JSON) */

// Курсы: Service Worker отдаёт их по стратегии Network First.
async function loadRates() {
  try {
    const res = await fetch('data/rates.json');
    if (!res.ok) throw new Error(res.status);
    rates = await res.json();
  } catch {
    rates = null;
  }
  renderFx();
}

function renderFx() {
  if (!rates) {
    fxEl.textContent = 'Курсы недоступны: нет сети и сохранённой копии.';
    return;
  }
  const parts = Object.entries(rates.rates).map(([code, perRub]) =>
    new Intl.NumberFormat('ru-RU', { style: 'currency', currency: code, maximumFractionDigits: 0 })
      .format(lastTotal * perRub)
  );
  const date = new Date(rates.updated).toLocaleDateString('ru-RU');
  fxEl.textContent = `≈ ${parts.join(', ')}. Курсы от ${date}, демо-данные.`;
}

// Совет дня: Service Worker отдаёт его по стратегии Stale-While-Revalidate.
async function loadTip() {
  const el = document.querySelector('#tip-text');
  try {
    const { tips } = await (await fetch('data/tips.json')).json();
    const dayOfYear = Math.floor((Date.now() - new Date(new Date().getFullYear(), 0, 0)) / 864e5);
    el.textContent = tips[dayOfYear % tips.length];
  } catch {
    el.textContent = 'Совет появится, когда будет сеть.';
  }
}

/* ------------------------------------------------------------------ форма */

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const data = new FormData(form);
  const amount = Number(String(data.get('amount')).replace(',', '.'));
  if (!(amount > 0)) return;

  await addExpense({
    title: data.get('title').trim(),
    amount,
    category: data.get('category'),
    date: data.get('date'),
    createdAt: Date.now(),
  });

  form.title.value = '';
  form.amount.value = '';
  form.title.focus();
  render();
});

function today() {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); // локальная дата, а не UTC
  return d.toISOString().slice(0, 10);
}

/* ------------------------------------------------------------------ старт */

form.date.value = today();
renderCategoryPicker();
render();
loadRates();
loadTip();

// Когда сеть вернулась — пробуем обновить курсы.
window.addEventListener('online', loadRates);
