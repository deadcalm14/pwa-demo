// @ts-check

/**
 * @typedef {object} Expense
 * @property {number} [id]           ключ, назначается базой
 * @property {string} title
 * @property {number} amountKopecks  целое число копеек
 * @property {string} category
 * @property {string} date           YYYY-MM-DD
 * @property {number} createdAt      мс с 1970 года
 */

export const DB_NAME = 'moi-rashody';
const DB_VERSION = 1;
const STORE = 'expenses';

/** @type {Promise<IDBDatabase> | null} */
let dbPromise = null;

/** @returns {Promise<IDBDatabase>} */
function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
        store.createIndex('date', 'date');
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      // другая вкладка обновляет схему — освобождаем базу
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => {
      dbPromise = null;
      reject(request.error);
    };
    request.onblocked = () => {
      dbPromise = null;
      reject(new Error('База занята другой вкладкой. Закройте старые вкладки приложения.'));
    };
  });
  return dbPromise;
}

/**
 * @template T
 * @param {IDBTransactionMode} mode
 * @param {(store: IDBObjectStore) => IDBRequest<T>} action
 * @returns {Promise<T>}
 */
// промис завершается после фиксации транзакции, чтобы не потерять ошибки записи
async function withStore(mode, action) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const request = action(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(request.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Транзакция отменена'));
  });
}

/** @param {Expense} expense */
export const addExpense = (expense) => withStore('readwrite', (s) => s.add(expense));

/** @param {number} id */
export const deleteExpense = (id) => withStore('readwrite', (s) => s.delete(id));

/** @returns {Promise<Expense[]>} траты, новые сверху */
export async function getExpenses() {
  const items = await withStore('readonly', (s) => s.index('date').getAll());
  return /** @type {Expense[]} */ (items).reverse();
}
