// Цитатник: показывает случайную цитату из data/quotes.json
// и хранит избранное в localStorage.

let quotes = [];
let current = null;

const $ = (s) => document.querySelector(s);

async function loadQuotes() {
  try {
    const res = await fetch('data/quotes.json');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    quotes = (await res.json()).quotes;
    showRandom();
  } catch (err) {
    $('#quote-text').textContent = 'Не удалось загрузить цитаты. Проверьте подключение.';
    console.error(err);
  }
}

function showRandom() {
  if (!quotes.length) return;
  let next;
  do { next = quotes[Math.floor(Math.random() * quotes.length)]; }
  while (quotes.length > 1 && next === current);
  current = next;
  $('#quote-text').textContent = current.text;
  $('#quote-author').textContent = `— ${current.author}`;
}

function getFavorites() {
  return JSON.parse(localStorage.getItem('favorites') || '[]');
}

function renderFavorites() {
  const list = $('#favorites');
  const favorites = getFavorites();
  list.replaceChildren();
  if (!favorites.length) {
    list.innerHTML = '<li class="muted">Здесь появятся сохранённые цитаты.</li>';
    return;
  }
  for (const q of favorites) {
    const li = document.createElement('li');
    li.textContent = `«${q.text}» — ${q.author}`;
    list.append(li);
  }
}

$('#next').addEventListener('click', showRandom);
$('#save').addEventListener('click', () => {
  if (!current) return;
  const favorites = getFavorites();
  if (!favorites.some((q) => q.text === current.text)) {
    favorites.push(current);
    localStorage.setItem('favorites', JSON.stringify(favorites));
    renderFavorites();
  }
});

loadQuotes();
renderFavorites();

// Шаг 2: регистрация Service Worker.
// Проверка 'serviceWorker' in navigator — прогрессивное улучшение:
// в старом браузере приложение просто работает как обычный сайт.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('./sw.js')
      .then((reg) => console.log('Service Worker зарегистрирован, scope:', reg.scope))
      .catch((err) => console.error('Не удалось зарегистрировать Service Worker:', err));
  });
}

// Задание со звёздочкой: показываем, что приложение работает без сети.
function updateStatus() {
  $('#status').textContent = navigator.onLine ? '' : 'Нет сети — показываю сохранённые цитаты';
}
window.addEventListener('online', updateStatus);
window.addEventListener('offline', updateStatus);
updateStatus();
