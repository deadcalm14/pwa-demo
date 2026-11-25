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

// TODO (шаг 2): зарегистрируйте Service Worker
