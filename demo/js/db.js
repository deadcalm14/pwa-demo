/*
 * Хранилище трат на IndexedDB.
 *
 * Почему не localStorage: он синхронный (блокирует интерфейс), хранит только строки
 * и недоступен из Service Worker. IndexedDB асинхронная, хранит объекты,
 * поддерживает индексы и транзакции, а её квота — сотни мегабайт и больше.
 *
 * API IndexedDB построено на событиях, поэтому оборачиваем его в промисы.
 */

const DB_NAME = 'expenses-db';
const DB_VERSION = 1;
const STORE = 'expenses';

let dbPromise;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    // Вызывается при первом открытии и при увеличении DB_VERSION — здесь создаётся схема.
    request.onupgradeneeded = () => {
      const db = request.result;
      const store = db.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
      store.createIndex('date', 'date');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
}

/** Выполняет действие в транзакции и возвращает результат запроса. */
async function withStore(mode, action) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const request = action(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(request?.result);
    tx.onerror = () => reject(tx.error);
  });
}

export const addExpense = (expense) => withStore('readwrite', (s) => s.add(expense));
export const deleteExpense = (id) => withStore('readwrite', (s) => s.delete(id));
export const clearExpenses = () => withStore('readwrite', (s) => s.clear());

/** Все траты, новые сверху. */
export async function getExpenses() {
  const items = await withStore('readonly', (s) => s.index('date').getAll());
  return items.reverse();
}
